/**
 * Tier 2: Smart Content Translator (About, README, Issues, PRs, Releases, Discussions)
 *
 * Key engineering invariants:
 * 1. React-managed single text blocks (About description, Issue/PR titles) ONLY mutate
 *    `TextNode.nodeValue` in-place (zero child node insertion/removal -> zero React crashes).
 * 2. Static Markdown blocks (`.markdown-body` paragraphs, list items, headings, table cells)
 *    preserve inline `<code>`, `<kbd>`, `<a>`, `<img>` elements intact by replacing them with
 *    numbered slot tokens before translation and re-inserting the original live DOM elements.
 * 3. Uses IntersectionObserver for viewport-first lazy batching so huge READMEs never lag.
 * 4. Every async write checks `fsm.isGenerationCurrent(gen)` before touching the DOM.
 * 5. Prefers Chrome Built-in On-Device `self.Translator` when already `'available'`,
 *    falling back seamlessly to the MV3 Service Worker cached batch translator.
 */

import { MSG_TYPES, SKIP_TAGS, UI_IGNORE_SELECTOR, classifyGitHubRoute } from '../shared/constants.js';
import { translateMarkdownHeading } from '../shared/dictionary.js';
import {
  hashTextKey,
  isCodeOrIdentifierLike,
  isMostlyKorean,
  maskProtectedTokens,
  shouldTranslateProse,
  unmaskProtectedTokens,
} from '../shared/text_guard.js';

const INLINE_PROTECTED_TAGS = new Set(['CODE', 'KBD', 'SAMP', 'VAR', 'PRE', 'SCRIPT', 'STYLE', 'SVG', 'IMG', 'MATH']);
const MARKDOWN_BLOCK_SELECTOR = 'p, li, h1, h2, h3, h4, h5, h6, blockquote > p, td, th, dt, dd, summary';

// Hash-independent selectors for 2026 GitHub React CSS Modules + legacy markup
const ABOUT_SELECTORS = [
  '[class*="sidebarSection__"] p[class*="description__"]',
  'p[class*="description__"]',
  '.BorderGrid-cell p.f4',
  '.Layout-sidebar p.f4',
];

const TITLE_SELECTORS = [
  '[data-testid="issue-title"]',
  'h1 .js-issue-title',
  'bdi.js-issue-title',
];

// Additional selectors excluded from Tier 1.5 auto UI-sentence fallback so user-authored
// titles, workflow names, branch refs, and repo/PR links are never unexpectedly altered.
const UI_PROSE_EXTRA_EXCLUDE = [
  '[data-testid="issue-pr-title-link"]',
  '.js-navigation-open.markdown-title',
  '[itemprop="name codeRepository"]',
  'a[href*="/actions/workflows/"]',
  'a[href*="/actions/runs/"]',
  'a[href*="/commit/"]',
  'a[href*="/pull/"]',
  'a[href*="/issues/"]',
  'a[href*="/discussions/"]',
  '.js-issue-row a.Link--primary',
  'relative-time',
  'time',
  'kbd',
].join(',');

const BANNER_OR_FEED_SELECTOR =
  '.flash, [role="alert"], [class*="Banner"], [class*="banner"], .js-notice, [class*="Notice"], [class*="changelog"], [class*="Changelog"], aside, [class*="promo"], [class*="Promo"]';

/**
 * Pure predicate deciding whether an unmatched UI TextNode is a genuine natural-language
 * English UI sentence (e.g. 2FA alert banner, changelog entry, Copilot card subtitle,
 * settings help text) safe to translate in-place with caching.
 */
export function isTranslatableUiSentence(rawText, inHighSignalContainer = false) {
  if (typeof rawText !== 'string') return false;
  const t = rawText.replace(/\s+/g, ' ').trim();
  const minLen = inHighSignalContainer ? 10 : 16;
  if (t.length < minLen || t.length > 520) return false;
  if (isMostlyKorean(t)) return false;
  if (isCodeOrIdentifierLike(t)) return false;
  if (/^©\s*\d{4}\s+GitHub/i.test(t)) return false;
  if (/^GHSA-[a-z0-9-]+$/i.test(t)) return false;
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(#\d+)?$/.test(t)) return false;
  if (!shouldTranslateProse(t)) return false;

  // Require enough English words so proper nouns / brand names are skipped
  const words = t.match(/[A-Za-z][A-Za-z'-]{1,}/g) || [];
  const minWords = inHighSignalContainer ? 2 : 3;
  if (words.length < minWords) return false;

  return true;
}

export class SmartContentTranslator {
  constructor(fsm) {
    this.fsm = fsm;
    this.settings = null;
    this.localMemoryCache = new Map();

    // Active translated markdown blocks & UI prose nodes for instant restore
    // Map<Node, { mode: 'replace'|'bilingual'|'textnode'|'attr', ... }>
    this.translatedBlocks = new Map();
    // Elements/TextNodes queued or currently translating in current generation
    this.pendingElements = new WeakSet();
    // Section control bars inserted above .markdown-body
    this.sectionBars = new Map(); // Map<Element (markdownBody), Element (bar)>
    this.sectionPaused = new WeakSet(); // Per-section manual "show original"

    this.intersectionObserver = null;
    this.batchQueue = [];
    this.batchTimer = null;

    // Chrome Built-in on-device Translator instance (if already downloaded/available)
    this.onDeviceTranslator = null;
    this.onDeviceChecked = false;
    this.onDeviceStatus = 'unknown'; // 'available' | 'downloadable' | 'unavailable' | 'unknown'

    this.metrics = {
      translatedBlocks: 0,
      cacheHits: 0,
      onDeviceHits: 0,
      remoteHits: 0,
      errors: 0,
      backend: 'auto',
    };
  }

  async probeOnDeviceTranslator() {
    if (this.onDeviceChecked) return this.onDeviceStatus;
    this.onDeviceChecked = true;
    try {
      if (typeof self !== 'undefined' && 'Translator' in self && typeof self.Translator.availability === 'function') {
        const status = await self.Translator.availability({
          sourceLanguage: 'en',
          targetLanguage: 'ko',
        });
        this.onDeviceStatus = status;
        if (status === 'available' || status === 'readily') {
          this.onDeviceTranslator = await self.Translator.create({
            sourceLanguage: 'en',
            targetLanguage: 'ko',
          });
          this.metrics.backend = 'on-device';
        }
      } else {
        this.onDeviceStatus = 'unavailable';
      }
    } catch {
      this.onDeviceStatus = 'unavailable';
      this.onDeviceTranslator = null;
    }
    return this.onDeviceStatus;
  }

  /**
   * Resets queue & observer for a new route/generation without losing cached translations.
   */
  resetForRoute() {
    if (this.batchTimer) {
      clearTimeout(this.batchTimer);
      this.batchTimer = null;
    }
    this.batchQueue = [];
    if (this.intersectionObserver) {
      this.intersectionObserver.disconnect();
      this.intersectionObserver = null;
    }
    this.pendingElements = new WeakSet();
    this._pruneDetached();
  }

  /**
   * Restores all translated Tier 2 blocks and removes our section bars.
   */
  restoreAll() {
    this.resetForRoute();
    this.sectionPaused = new WeakSet();

    this.fsm.runGuardedMutation(() => {
      for (const [el, rec] of this.translatedBlocks.entries()) {
        this._restoreSingleElement(el, rec);
      }
      this.translatedBlocks.clear();

      for (const [, bar] of this.sectionBars.entries()) {
        if (bar && bar.isConnected) bar.remove();
      }
      this.sectionBars.clear();
    });

    this.metrics.translatedBlocks = 0;
  }

  _restoreSingleElement(el, rec) {
    if (!rec) return;
    if (rec.bilingualEl && rec.bilingualEl.isConnected) {
      rec.bilingualEl.remove();
    }
    if (rec.mode === 'attr' && el && el.isConnected && rec.attrName) {
      if (el.getAttribute(rec.attrName) === rec.translatedText) {
        el.setAttribute(rec.attrName, rec.originalText);
      }
    } else if (rec.mode === 'textnode' && rec.textNode && rec.textNode.isConnected) {
      if (rec.textNode.nodeValue === rec.translatedText) {
        rec.textNode.nodeValue = rec.originalText;
      }
    } else if (rec.mode === 'replace' && el && el.isConnected && rec.originalNodes) {
      el.replaceChildren(...rec.originalNodes);
    }
    if (el && el.removeAttribute) {
      el.removeAttribute('data-ghko-translated');
    }
  }

  /**
   * Scans the current page for Tier 2 targets according to route and user settings.
   */
  scanPage(settings, gen) {
    this.settings = settings;
    if (!this.fsm.isGenerationCurrent(gen)) return;

    const route = classifyGitHubRoute(location.pathname);
    // Never auto-translate prose inside raw source blob viewer
    if (route === 'repo_blob' || route === 'commit_detail') return;

    if (settings.preferOnDeviceTranslator && !this.onDeviceChecked) {
      this.probeOnDeviceTranslator().catch(() => {});
    }

    // 1. Repository About description (React-safe single TextNode replacement)
    if (settings.translateAbout && (route === 'repo_home' || route === 'repo_tree')) {
      this._scanAbout(gen);
    }

    // 2. Issue / PR main title (React-safe single TextNode replacement)
    if (settings.translateDiscussionsAndIssues && (route === 'issue_detail' || route === 'pr_detail')) {
      this._scanTitles(gen);
    }

    // 2-b. Optional Issue / PR list titles translation
    if (settings.translateIssueListTitles && (route === 'repo_issues' || route === 'repo_pulls')) {
      this._scanIssueListTitles(gen);
    }

    // 3. Markdown sections (README, Issues, PRs, Releases, Discussions)
    const allowReadme = settings.translateReadme && (route === 'repo_home' || route === 'repo_tree' || route === 'profile');
    const allowDocs =
      settings.translateDiscussionsAndIssues &&
      (route === 'issue_detail' || route === 'pr_detail' || route === 'repo_releases' || route === 'repo_discussions');

    if (allowReadme || allowDocs) {
      this._scanMarkdownSections(gen, route);
    }

    // 4. Tier 1.5: Smart fallback for unmatched UI banners, changelogs, notices, card descriptions & placeholders
    if (settings.translateUiSentences) {
      this._scanUiSentences(gen);
    }
  }

  _scanUiSentences(gen) {
    if (!document.body) return;
    const candidates = [];

    // 4-a. Unmatched natural-language placeholders on inputs/textareas (e.g. Copilot prompt box)
    const inputs = document.querySelectorAll('input[placeholder], textarea[placeholder]');
    for (const el of inputs) {
      if (this.translatedBlocks.has(el) || this.pendingElements.has(el)) continue;
      if (el.closest('.ghko-hud, .ghko-section-bar, pre, code')) continue;
      const ph = el.getAttribute('placeholder');
      if (!isTranslatableUiSentence(ph, true)) continue;
      this.pendingElements.add(el);
      this._enqueueJob({
        el,
        kind: 'attr',
        attrName: 'placeholder',
        sourceText: ph.trim(),
        rawOriginal: ph,
        gen,
        priority: 1,
      });
    }

    // 4-b. Unmatched UI prose TextNodes (alerts, 2FA banners, changelog entries, card subtitles, help texts)
    const walker = document.createTreeWalker(document.body, 4 /* SHOW_TEXT */, {
      acceptNode: (textNode) => {
        const p = textNode.parentElement;
        if (!p) return 2;
        if (SKIP_TAGS.has(p.tagName)) return 2;
        if (p.closest(UI_IGNORE_SELECTOR)) return 2;
        if (p.closest(UI_PROSE_EXTRA_EXCLUDE)) return 2;
        if (this.translatedBlocks.has(textNode) || this.pendingElements.has(textNode)) return 2;
        const val = textNode.nodeValue;
        if (!val || val.trim().length < 10) return 2;
        return 1;
      },
    });

    const vh = window.innerHeight || 900;
    let node = walker.nextNode();
    while (node) {
      const parent = node.parentElement;
      if (parent && parent.isConnected) {
        const inBannerOrFeed = Boolean(parent.closest(BANNER_OR_FEED_SELECTOR));
        if (isTranslatableUiSentence(node.nodeValue, inBannerOrFeed)) {
          // Skip completely hidden elements (e.g. collapsed modals/sr-only chart narration)
          const rect = parent.getBoundingClientRect ? parent.getBoundingClientRect() : null;
          if (!rect || (rect.width > 0 && rect.height > 0)) {
            const inViewport = rect ? rect.top >= -120 && rect.top <= vh + 500 : true;
            candidates.push({
              textNode: node,
              parent,
              rawOriginal: node.nodeValue,
              sourceText: node.nodeValue.replace(/\s+/g, ' ').trim(),
              priority: inBannerOrFeed ? 1 : inViewport ? 2 : 3,
            });
          }
        }
      }
      node = walker.nextNode();
      if (candidates.length >= 60) break;
    }

    candidates.sort((a, b) => a.priority - b.priority);
    for (const c of candidates.slice(0, 45)) {
      if (this.translatedBlocks.has(c.textNode) || this.pendingElements.has(c.textNode)) continue;
      this.pendingElements.add(c.textNode);
      this._enqueueJob({
        el: c.textNode,
        kind: 'textnode',
        textNode: c.textNode,
        sourceText: c.sourceText,
        rawOriginal: c.rawOriginal,
        gen,
        priority: c.priority,
      });
    }
  }

  _scanIssueListTitles(gen) {
    const links = document.querySelectorAll(
      '[data-testid="issue-pr-title-link"], a.js-navigation-open.markdown-title'
    );
    let queued = 0;
    for (const el of links) {
      if (queued >= 25) break;
      if (this.translatedBlocks.has(el) || this.pendingElements.has(el)) continue;
      const textNode = this._findSingleTextNode(el);
      if (!textNode) continue;
      const orig = textNode.nodeValue;
      if (!shouldTranslateProse(orig)) continue;
      this.pendingElements.add(el);
      this._enqueueJob({
        el,
        kind: 'textnode',
        textNode,
        sourceText: orig.trim(),
        rawOriginal: orig,
        gen,
        priority: 3,
      });
      queued += 1;
    }
  }

  _scanAbout(gen) {
    const seen = new Set();
    for (const sel of ABOUT_SELECTORS) {
      const els = document.querySelectorAll(sel);
      for (const el of els) {
        if (seen.has(el) || this.translatedBlocks.has(el) || this.pendingElements.has(el)) continue;
        seen.add(el);
        const textNode = this._findSingleTextNode(el);
        if (!textNode) continue;
        const orig = textNode.nodeValue;
        if (!shouldTranslateProse(orig)) continue;

        this.pendingElements.add(el);
        this._enqueueJob({
          el,
          kind: 'textnode',
          textNode,
          sourceText: orig.trim(),
          rawOriginal: orig,
          gen,
          priority: 1,
        });
      }
    }
  }

  _scanTitles(gen) {
    for (const sel of TITLE_SELECTORS) {
      const els = document.querySelectorAll(sel);
      for (const el of els) {
        if (this.translatedBlocks.has(el) || this.pendingElements.has(el)) continue;
        const textNode = this._findSingleTextNode(el);
        if (!textNode) continue;
        const orig = textNode.nodeValue;
        if (!shouldTranslateProse(orig)) continue;

        this.pendingElements.add(el);
        this._enqueueJob({
          el,
          kind: 'textnode',
          textNode,
          sourceText: orig.trim(),
          rawOriginal: orig,
          gen,
          priority: 1,
        });
      }
    }
  }

  _findSingleTextNode(el) {
    if (!el) return null;
    let found = null;
    for (const child of el.childNodes) {
      if (child.nodeType === 3 && child.nodeValue.trim()) {
        if (found) return null; // Multiple text nodes -> skip to stay React-safe
        found = child;
      } else if (child.nodeType === 1) {
        return null; // Has nested child elements -> skip single-text-node fast path
      }
    }
    return found;
  }

  _scanMarkdownSections(gen, route) {
    const bodies = Array.from(document.querySelectorAll('.markdown-body')).filter((md) => {
      if (!md.isConnected) return false;
      // Prevent duplicate section bars on nested .markdown-body wrappers (e.g. GitHub 2026 React issues)
      if (md.parentElement && md.parentElement.closest('.markdown-body')) return false;
      // Ignore editor preview tabs or tiny reaction popovers
      if (md.closest('.preview-content, [role="dialog"], .ghko-hud')) return false;
      const textLen = (md.textContent || '').trim().length;
      return textLen >= 16;
    });

    if (bodies.length === 0) return;
    this._ensureIntersectionObserver(gen);

    for (const md of bodies) {
      this._ensureSectionBar(md, route);
      if (this.sectionPaused.has(md)) continue;
      this._observeMarkdownBlocks(md, gen, route);
    }
  }

  _ensureSectionBar(md, route) {
    const existing = this.sectionBars.get(md);
    if (existing && existing.isConnected) return existing;
    // Defensive guard against duplicate adjacent bars if DOM wrapped/moved
    if (md.previousElementSibling?.classList?.contains('ghko-section-bar')) {
      this.sectionBars.set(md, md.previousElementSibling);
      return md.previousElementSibling;
    }

    // Attach cleanly right before the markdown container (outside markdown-body itself so
    // markdown heading/table CSS rules stay unaffected, yet inside its wrapper box).
    const bar = document.createElement('div');
    bar.className = 'ghko-section-bar';
    bar.setAttribute('data-ghko-ignore', 'true');

    const label = route === 'repo_home' || route === 'repo_tree' ? 'README' : '본문';
    bar.innerHTML = `
      <span class="ghko-sec-badge">⚡ ${label} 자동 한글</span>
      <button type="button" class="ghko-sec-btn" data-action="toggle-section">원문 보기</button>
      <button type="button" class="ghko-sec-btn" data-action="toggle-bilingual">${
        this.settings?.bilingualMode ? '교체 모드로' : '원문+한글 병기'
      }</button>
    `;

    bar.addEventListener('click', (ev) => {
      const btn = ev.target.closest('button[data-action]');
      if (!btn) return;
      ev.preventDefault();
      ev.stopPropagation();

      const action = btn.getAttribute('data-action');
      if (action === 'toggle-section') {
        if (this.sectionPaused.has(md)) {
          this.sectionPaused.delete(md);
          btn.textContent = '원문 보기';
          bar.querySelector('.ghko-sec-badge').textContent = `⚡ ${label} 자동 한글`;
          this._observeMarkdownBlocks(md, this.fsm.generation, route);
        } else {
          this.sectionPaused.add(md);
          btn.textContent = '한글 번역';
          bar.querySelector('.ghko-sec-badge').textContent = `${label} 원문 표시 중`;
          this._restoreSection(md);
        }
      } else if (action === 'toggle-bilingual') {
        const nextBilingual = !this.settings.bilingualMode;
        this.settings = { ...this.settings, bilingualMode: nextBilingual };
        btn.textContent = nextBilingual ? '교체 모드로' : '원문+한글 병기';
        this._restoreSection(md);
        if (!this.sectionPaused.has(md)) {
          this._observeMarkdownBlocks(md, this.fsm.generation, route);
        }
      }
    });

    this.fsm.runGuardedMutation(() => {
      if (md.parentNode) {
        md.parentNode.insertBefore(bar, md);
      }
    });
    this.sectionBars.set(md, bar);
    return bar;
  }

  _restoreSection(md) {
    this.fsm.runGuardedMutation(() => {
      for (const [el, rec] of Array.from(this.translatedBlocks.entries())) {
        if (md.contains(el)) {
          this._restoreSingleElement(el, rec);
          this.translatedBlocks.delete(el);
          this.pendingElements.delete(el);
        }
      }
    });
    this.metrics.translatedBlocks = this.translatedBlocks.size;
  }

  _ensureIntersectionObserver(gen) {
    if (this.intersectionObserver) return;
    if (typeof IntersectionObserver !== 'function') return;

    this.intersectionObserver = new IntersectionObserver(
      (entries) => {
        if (!this.fsm.isGenerationCurrent(gen)) return;
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const el = entry.target;
          this.intersectionObserver?.unobserve(el);
          this._queueMarkdownBlock(el, gen);
        }
      },
      {
        rootMargin: '800px 0px 1000px 0px',
        threshold: 0.01,
      }
    );
  }

  _observeMarkdownBlocks(md, gen, route = '') {
    const blocks = md.querySelectorAll(MARKDOWN_BLOCK_SELECTOR);
    // Eagerly prefetch the first 10 prose blocks of README/main body so scrolling down feels instant!
    const eagerBudget = route === 'repo_home' || route === 'repo_tree' || route === 'issue_detail' ? 10 : 4;
    let eagerUsed = 0;

    for (const block of blocks) {
      if (this.translatedBlocks.has(block) || this.pendingElements.has(block)) continue;
      if (block.closest('pre, code, .highlight, .ghko-bilingual-block, [translate="no"]')) continue;
      // Avoid double-translating parent <li> that contains nested <p> or nested <ul>/<ol>
      if (block.tagName === 'LI' && block.querySelector('p, ul, ol, pre, table')) continue;
      // Avoid badge-only image paragraphs (common at top of READMEs!)
      if (!this._hasMeaningfulProse(block)) continue;

      if (eagerUsed < eagerBudget || !this.intersectionObserver) {
        eagerUsed += 1;
        this._queueMarkdownBlock(block, gen);
      } else {
        this.intersectionObserver.observe(block);
      }
    }
  }

  _hasMeaningfulProse(block) {
    // Exclude text inside <code>/<pre>/<kbd> when measuring natural prose
    let prose = '';
    const walker = document.createTreeWalker(block, 4);
    let node = walker.nextNode();
    while (node) {
      const p = node.parentElement;
      if (p && !p.closest('code, pre, kbd, samp, var, svg')) {
        prose += ' ' + node.nodeValue;
      }
      node = walker.nextNode();
    }
    return shouldTranslateProse(prose);
  }

  /**
   * Serializes a Markdown block into translatable text while protecting inline elements
   * (`<code>`, `<kbd>`, `<a>` with code/url, `<img>`, `<svg>`, etc.) as numbered placeholders.
   */
  _serializeBlockWithSlots(block) {
    const slots = [];
    let text = '';

    // Check if block has only text + atomic protected tags (code/kbd/img/br)
    const hasOnlyDirectOrProtected = Array.from(block.childNodes).every(
      (n) =>
        n.nodeType === 3 ||
        (n.nodeType === 1 && (INLINE_PROTECTED_TAGS.has(n.tagName) || n.tagName === 'BR'))
    );

    if (hasOnlyDirectOrProtected) {
      for (const child of block.childNodes) {
        if (child.nodeType === 3) {
          text += child.nodeValue;
        } else if (child.nodeType === 1) {
          const idx = slots.length;
          slots.push(child);
          text += `[[E${idx}]]`;
        }
      }
      return { text: text.replace(/\s+/g, ' ').trim(), slots, canReplaceInline: true };
    }

    // For rich blocks containing <a>, <strong>, <em>, etc.:
    // Keep atomic code/img/a nodes as live slots so hrefs and code stay intact.
    let slotProse = '';
    const richSlots = [];
    for (const child of block.childNodes) {
      if (child.nodeType === 3) {
        slotProse += child.nodeValue;
      } else if (child.nodeType === 1) {
        const tag = child.tagName;
        if (INLINE_PROTECTED_TAGS.has(tag) || tag === 'BR' || tag === 'A') {
          const idx = richSlots.length;
          richSlots.push(child);
          slotProse += `[[E${idx}]]`;
        } else {
          // Inline formatting like <strong>/<em> -> keep text for fluent translation
          slotProse += child.textContent;
        }
      }
    }

    const strippedProse = slotProse.replace(/\[\[E\d+\]\]/g, '').trim();
    if (shouldTranslateProse(strippedProse)) {
      return { text: slotProse.replace(/\s+/g, ' ').trim(), slots: richSlots, canReplaceInline: true };
    }

    // Fallback: whole block plain text for bilingual insertion (leaves all links/formatting untouched!)
    const plain = (block.textContent || '').replace(/\s+/g, ' ').trim();
    return { text: plain, slots: [], canReplaceInline: false };
  }

  _isRepoBrandHeading(block, plainText) {
    if (!/^H[1-3]$/.test(block.tagName)) return false;
    const cleaned = plainText.replace(/[·•\-–—|:/]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
    if (!cleaned) return true;
    // Extract owner and repo name from current pathname (e.g. /facebook/react)
    const parts = (location.pathname || '').split('/').filter(Boolean);
    const repoName = (parts[1] || '').toLowerCase();
    const ownerName = (parts[0] || '').toLowerCase();
    if (repoName && (cleaned === repoName || cleaned === repoName.replace(/[-_]/g, ' '))) {
      return true;
    }
    if (ownerName && repoName && cleaned === `${ownerName} ${repoName}`) {
      return true;
    }
    // Single-word H1 title without matching standard heading dictionary (likely project brand name)
    if (block.tagName === 'H1' && !cleaned.includes(' ') && !translateMarkdownHeading(cleaned)) {
      return true;
    }
    return false;
  }

  _queueMarkdownBlock(block, gen) {
    if (!block.isConnected || this.translatedBlocks.has(block) || this.pendingElements.has(block)) return;
    const md = block.closest('.markdown-body');
    if (md && this.sectionPaused.has(md)) return;

    const { text, slots, canReplaceInline } = this._serializeBlockWithSlots(block);
    const plainForCheck = text.replace(/\[\[E\d+\]\]/g, '').trim();
    if (!shouldTranslateProse(plainForCheck)) return;

    // 1. Protect repository / brand name headings (e.g., <h1>React</h1> != "반응")
    if (this._isRepoBrandHeading(block, plainForCheck)) return;

    // 2. Instant 0ms local dictionary for standard README section headings (e.g. Documentation -> 문서)
    if (/^H[1-6]$/.test(block.tagName)) {
      const localHeading = translateMarkdownHeading(plainForCheck);
      if (localHeading) {
        this.pendingElements.add(block);
        this._applyTranslatedJob(
          {
            el: block,
            kind: 'markdown',
            sourceText: plainForCheck,
            slots: [],
            canReplaceInline: slots.length === 0,
            gen,
            priority: 1,
          },
          localHeading
        );
        return;
      }
    }

    this.pendingElements.add(block);
    this._enqueueJob({
      el: block,
      kind: 'markdown',
      sourceText: text,
      slots,
      canReplaceInline,
      gen,
      priority: 2,
    });
  }

  _enqueueJob(job) {
    // Immediate local memory cache hit -> zero delay!
    const key = hashTextKey(job.sourceText);
    const cached = this.localMemoryCache.get(key);
    if (cached !== undefined) {
      this.metrics.cacheHits += 1;
      this._applyTranslatedJob(job, cached);
      return;
    }

    this.batchQueue.push({ ...job, cacheKey: key });
    if (this.batchQueue.length >= 12) {
      this._flushBatch();
    } else if (!this.batchTimer) {
      this.batchTimer = setTimeout(() => this._flushBatch(), 35);
    }
  }

  async _flushBatch() {
    if (this.batchTimer) {
      clearTimeout(this.batchTimer);
      this.batchTimer = null;
    }
    if (this.batchQueue.length === 0) return;

    // Sort high-priority items (About, Titles) ahead of Markdown paragraphs
    this.batchQueue.sort((a, b) => a.priority - b.priority);
    const batch = this.batchQueue.splice(0, 16);
    if (this.batchQueue.length > 0) {
      this.batchTimer = setTimeout(() => this._flushBatch(), 40);
    }

    // Drop stale items before hitting any translator
    const activeBatch = batch.filter(
      (job) => this.fsm.isGenerationCurrent(job.gen) && job.el && job.el.isConnected
    );
    if (activeBatch.length === 0) return;

    // Deduplicate texts within batch
    const uniqueTexts = [];
    const textToIndex = new Map();
    for (const job of activeBatch) {
      if (!textToIndex.has(job.sourceText)) {
        textToIndex.set(job.sourceText, uniqueTexts.length);
        uniqueTexts.push(job.sourceText);
      }
    }

    const translatedResults = await this._translateTexts(uniqueTexts);
    if (!translatedResults) return;

    for (const job of activeBatch) {
      if (!this.fsm.isGenerationCurrent(job.gen) || !job.el.isConnected) continue;
      const idx = textToIndex.get(job.sourceText);
      const res = translatedResults[idx];
      if (res && res.ok && typeof res.text === 'string' && res.text.trim()) {
        if (this.localMemoryCache.size >= 600) {
          const oldest = this.localMemoryCache.keys().next().value;
          if (oldest !== undefined) this.localMemoryCache.delete(oldest);
        }
        this.localMemoryCache.set(job.cacheKey, res.text);
        if (res.source === 'cache') this.metrics.cacheHits += 1;
        else if (res.source === 'on-device') this.metrics.onDeviceHits += 1;
        else this.metrics.remoteHits += 1;
        this._applyTranslatedJob(job, res.text);
      } else {
        this.metrics.errors += 1;
        this.pendingElements.delete(job.el);
      }
    }
  }

  async _translateTexts(texts) {
    // 1. Try Chrome Built-in On-Device Translator if already available
    if (this.settings?.preferOnDeviceTranslator && this.onDeviceTranslator) {
      try {
        const out = [];
        for (const text of texts) {
          const { masked, tokens } = maskProtectedTokens(text);
          const ko = await this.onDeviceTranslator.translate(masked);
          out.push({ ok: true, text: unmaskProtectedTokens(ko.trim(), tokens), source: 'on-device' });
        }
        return out;
      } catch {
        // Fall back to Service Worker
        this.onDeviceTranslator = null;
      }
    }

    // 2. MV3 Background Service Worker (cached + circuit-breaker + Google Translate gtx)
    try {
      const resp = await chrome.runtime.sendMessage({
        type: MSG_TYPES.TRANSLATE_BATCH,
        texts,
      });
      if (resp && resp.ok && Array.isArray(resp.results)) {
        this.metrics.backend = 'service-worker';
        return resp.results;
      }
    } catch {
      // Extension context invalidated or SW sleeping
    }
    return null;
  }

  _applyTranslatedJob(job, translatedText) {
    if (!this.fsm.isGenerationCurrent(job.gen) || !job.el.isConnected) return;
    if (isMostlyKorean(job.sourceText)) return;

    this.fsm.runGuardedMutation(() => {
      if (job.kind === 'attr') {
        if (!job.el || !job.el.isConnected) return;
        job.el.setAttribute(job.attrName, translatedText);
        job.el.setAttribute('data-ghko-translated', '1');
        this.translatedBlocks.set(job.el, {
          mode: 'attr',
          attrName: job.attrName,
          originalText: job.rawOriginal,
          translatedText,
        });
        this.metrics.translatedBlocks = this.translatedBlocks.size;
        return;
      }

      if (job.kind === 'textnode') {
        const tn = job.textNode;
        if (!tn || !tn.isConnected) return;
        // Preserve leading/trailing whitespace
        const m = job.rawOriginal.match(/^(\s*)(.*?)(\s*)$/s);
        const lead = m ? m[1] : '';
        const trail = m ? m[3] : '';
        const finalStr = `${lead}${translatedText}${trail}`;
        tn.nodeValue = finalStr;
        if (job.el && job.el.setAttribute) {
          job.el.setAttribute('data-ghko-translated', '1');
        }
        this.translatedBlocks.set(job.el, {
          mode: 'textnode',
          textNode: tn,
          originalText: job.rawOriginal,
          translatedText: finalStr,
        });
        this.metrics.translatedBlocks = this.translatedBlocks.size;
        return;
      }

      // Markdown block: either Bilingual (non-destructive below block) or Replace (slot-preserving)
      const useBilingual = Boolean(this.settings?.bilingualMode) || !job.canReplaceInline;
      if (useBilingual) {
        const bi = document.createElement('div');
        bi.className = 'ghko-bilingual-block';
        bi.setAttribute('data-ghko-ignore', 'true');
        this._fillWithSlots(bi, translatedText, job.slots, true);
        job.el.appendChild(bi);
        job.el.setAttribute('data-ghko-translated', '1');
        this.translatedBlocks.set(job.el, {
          mode: 'bilingual',
          bilingualEl: bi,
        });
      } else {
        const originalNodes = Array.from(job.el.childNodes);
        const frag = document.createDocumentFragment();
        this._fillWithSlots(frag, translatedText, job.slots, false);
        job.el.replaceChildren(frag);
        job.el.setAttribute('data-ghko-translated', '1');
        this.translatedBlocks.set(job.el, {
          mode: 'replace',
          originalNodes,
        });
      }
      this.metrics.translatedBlocks = this.translatedBlocks.size;
    });
  }

  /**
   * Re-hydrates `[[E0]]` placeholders back into live (or cloned, in bilingual mode) DOM elements.
   */
  _fillWithSlots(container, translatedText, slots, cloneNodes) {
    if (!slots || slots.length === 0) {
      container.appendChild(document.createTextNode(translatedText));
      return;
    }

    const tokenRe = /\[\s*\[\s*E\s*(\d+)\s*\]\s*\]/gi;
    let lastIndex = 0;
    const used = new Set();
    let match;

    while ((match = tokenRe.exec(translatedText)) !== null) {
      if (match.index > lastIndex) {
        container.appendChild(document.createTextNode(translatedText.slice(lastIndex, match.index)));
      }
      const idx = Number(match[1]);
      if (idx >= 0 && idx < slots.length && !used.has(idx)) {
        used.add(idx);
        const node = cloneNodes ? slots[idx].cloneNode(true) : slots[idx];
        container.appendChild(node);
      }
      lastIndex = tokenRe.lastIndex;
    }

    if (lastIndex < translatedText.length) {
      container.appendChild(document.createTextNode(translatedText.slice(lastIndex)));
    }

    // Safety net: never silently lose an inline <code> or <a> if MT dropped a placeholder
    for (let i = 0; i < slots.length; i += 1) {
      if (!used.has(i)) {
        container.appendChild(document.createTextNode(' '));
        const node = cloneNodes ? slots[i].cloneNode(true) : slots[i];
        container.appendChild(node);
      }
    }
  }

  _pruneDetached() {
    for (const [el] of Array.from(this.translatedBlocks.entries())) {
      if (!el.isConnected) this.translatedBlocks.delete(el);
    }
    for (const [md, bar] of Array.from(this.sectionBars.entries())) {
      if (!md.isConnected) {
        if (bar && bar.isConnected) bar.remove();
        this.sectionBars.delete(md);
      }
    }
    this.metrics.translatedBlocks = this.translatedBlocks.size;
  }

  getMetrics() {
    return {
      ...this.metrics,
      onDeviceStatus: this.onDeviceStatus,
    };
  }
}
