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
import { isEditableRegion } from './dom_translator.js';
import {
  containsObviousSecret,
  hashTextKey,
  isCodeOrIdentifierLike,
  isMostlyKorean,
  maskProtectedTokens,
  shouldTranslateProse,
  unmaskProtectedTokens,
} from '../shared/text_guard.js';

const INLINE_PROTECTED_TAGS = new Set(['CODE', 'KBD', 'SAMP', 'VAR', 'PRE', 'SCRIPT', 'STYLE', 'SVG', 'IMG', 'MATH']);
const INLINE_ATOMIC_TAGS = new Set([...INLINE_PROTECTED_TAGS, 'A', 'BR']);
const FORMATTING_TAGS = new Set(['STRONG', 'EM', 'B', 'I', 'DEL', 'SUB', 'SUP']);
const PROTECTED_DESCENDANT_SELECTOR = 'code,kbd,samp,var,img,br,a';
// Maximum text length for treating a formatting wrapper with protected descendants
// as a single atomic slot instead of degrading to non-destructive bilingual mode.
const MAX_ATOMIC_WRAPPER_TEXT = 200;

const MARKDOWN_BLOCK_SELECTOR = 'p, li, h1, h2, h3, h4, h5, h6, blockquote > p, td, th, dt, dd, summary';

/**
 * Tier 2 editable guard. MUST be the narrow `isEditableRegion()` (form controls +
 * contenteditable) and NOT `DomUiTranslator.isProtectedElement()`, which also ignores
 * `.markdown-body` for Tier 1. Using the Tier 1 predicate here skipped every README /
 * issue body and broke all markdown translation (N-01).
 */
function isInsideEditable(el) {
  try {
    return isEditableRegion(el);
  } catch {
    return true; // fail closed
  }
}

/**
 * Detects pages whose content must never be sent to a remote (Google Translate) endpoint:
 * GitHub Enterprise / custom hosts, private repositories, and anything GitHub marks private.
 * Pure and dependency-light so it can be unit tested.
 */
/**
 * Routes that are GitHub-owned public chrome (explore/trending/topics/features/pricing)
 * and therefore have no repository scope to leak. The root "/" is not one of them: when signed
 * in it is a dashboard that can show private activity.
 */
function isKnownPublicNonRepoRoute(pathname) {
  const path = String(pathname || '/');
  return /^\/(explore|trending|topics|features|pricing)(\/|$)/.test(path);
}

/**
 * True when a visibility badge sits inside a genuine repository header container, so a
 * stray page-level "Public" label elsewhere can never be mistaken for a public repo.
 */
const REPO_HEADER_SELECTOR =
  '#repository-container-header, [data-testid="repo-title"], .AppHeader-context-full, [itemtype*="SoftwareSourceCode"], main .pagehead';

function isInRepoHeaderContainer(el) {
  if (!el || typeof el.closest !== 'function') return false;
  try {
    return Boolean(el.closest(REPO_HEADER_SELECTOR));
  } catch {
    return false;
  }
}

export function isPrivateOrNonPublicPage(doc, loc) {
  try {
    const locationObj = loc || (typeof location !== 'undefined' ? location : null);
    if (!locationObj || !locationObj.hostname) return true;
    // Non-github.com hosts (Enterprise, GHE custom domains, other sites) are blocked.
    if (locationObj.hostname !== 'github.com') return true;

    const d = doc || (typeof document !== 'undefined' ? document : null);
    if (!d) return true; // fail closed: cannot inspect metadata -> never leak remotely

    // Only an affirmative `repository_public="true"` meta tag may confirm public on its own.
    // (`is_private="false"` is NOT sufficient: absence/oddity must never be read as public.)
    let publicConfirmed = false;
    let repoScopedPublicBadge = false;

    // GitHub embeds repository visibility in octolytics meta tags.
    const metaEls = d.querySelectorAll?.('meta[name^="octolytics-dimension-repository"]') || [];
    for (const meta of metaEls) {
      const name = (meta.getAttribute?.('name') || '').toLowerCase();
      const content = (meta.getAttribute?.('content') || '').toLowerCase();
      if (name === 'octolytics-dimension-repository_public') {
        if (content === 'true') publicConfirmed = true;
        else if (content === 'false') return true;
      }
      if (name === 'octolytics-dimension-repository_is_private' && content === 'true') return true;
      if (name === 'octolytics-dimension-repository_is_internal' && content === 'true') return true;
    }

    // Visibility labels: ANY "Private"/"Internal" anywhere blocks (fail closed). A "Public"
    // badge only counts when it sits inside a genuine repository header container, so a
    // stray non-repo "Public" label can never unlock remote translation.
    const badgeEls =
      d.querySelectorAll?.('[data-testid*="visibility"], .repo-visibility, .Label--secondary') || [];
    for (const badge of badgeEls) {
      const text = (badge.textContent || '').trim();
      if (/^private$/i.test(text) || /\bprivate repository\b/i.test(text)) return true;
      if (/^internal$/i.test(text) || /\binternal repository\b/i.test(text)) return true;
      if (
        (/^public$/i.test(text) || /\bpublic repository\b/i.test(text)) &&
        isInRepoHeaderContainer(badge)
      ) {
        repoScopedPublicBadge = true;
      }
    }

    if (publicConfirmed || repoScopedPublicBadge) return false;

    // No positive public signal available yet. GitHub-owned non-repo chrome pages are
    // safe; every other route (repo/issue/PR/etc.) fails closed until visibility appears.
    const pathname = locationObj.pathname || '/';
    if (isKnownPublicNonRepoRoute(pathname)) return false;
    return true;
  } catch {
    // Fail closed: if we cannot determine visibility, never leak remotely.
    return true;
  }
}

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
    // Elements/TextNodes queued or currently translating: WeakMap<node, jobToken>.
    // Storing the owning job token lets a stale (old-generation) job NEVER clear the
    // pending mark belonging to a newer job for the same element.
    this.pendingElements = new WeakMap();
    this.jobSeq = 0;
    // Section control bars inserted above .markdown-body
    this.sectionBars = new Map(); // Map<Element (markdownBody), Element (bar)>
    this.sectionPaused = new WeakSet(); // Per-section manual "show original"
    // Per-section bilingual override (does not mutate global `this.settings`, which is
    // overwritten by the next `scanPage(settings)` call).
    this.sectionBilingual = new WeakMap(); // WeakMap<Element, boolean>
    // Per-section epoch: bumped on toggle-section / toggle-bilingual so in-flight
    // results captured under the old section state are discarded.
    this.sectionEpochs = new WeakMap();
    // Known values we wrote into Tier 2 textnode/attr jobs (for mutation self-filtering).
    this.selfMutationValues = new WeakMap(); // WeakMap<Node, Set<string>>

    this.intersectionObserver = null;
    this.batchQueue = [];
    this.batchTimer = null;

    // Circuit cooldown bookkeeping (CIRCUIT_OPEN retryAfterMs)
    this.cooldownUntil = 0;
    this.cooldownTimer = null;
    this.cooldownAttempts = 0;

    // Whether the current page is private / non-github.com (remote MT forbidden)
    this.remoteAllowed = true;
    this.pageIsPrivate = false;

    // Chrome Built-in on-device Translator instance (if already downloaded/available)
    this.onDeviceTranslator = null;
    this.onDeviceChecked = false;
    this.onDeviceStatus = 'unknown'; // 'available' | 'downloadable' | 'unavailable' | 'unknown'
    // Monotonic probe sequence so a stale late probe never overwrites newer state.
    this.probeSeq = 0;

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
    const mySeq = ++this.probeSeq;
    try {
      if (typeof self !== 'undefined' && 'Translator' in self && typeof self.Translator.availability === 'function') {
        const status = await self.Translator.availability({
          sourceLanguage: 'en',
          targetLanguage: 'ko',
        });
        // A newer probe or an invalidation happened while we were awaiting -> discard.
        if (mySeq !== this.probeSeq) return this.onDeviceStatus;
        this.onDeviceStatus = status;
        if (status === 'available' || status === 'readily') {
          const translator = await self.Translator.create({
            sourceLanguage: 'en',
            targetLanguage: 'ko',
          });
          if (mySeq !== this.probeSeq) {
            // Stale late creation: release the redundant translator.
            try {
              translator?.destroy?.();
            } catch {
              // ignore
            }
            return this.onDeviceStatus;
          }
          this.onDeviceTranslator = translator;
          this.metrics.backend = 'on-device';
        }
      } else {
        this.onDeviceStatus = 'unavailable';
      }
    } catch {
      if (mySeq !== this.probeSeq) return this.onDeviceStatus;
      this.onDeviceStatus = 'unavailable';
      this.onDeviceTranslator = null;
    }
    return this.onDeviceStatus;
  }

  /**
   * Invalidates the cached on-device probe so a newly downloaded Chrome translator is
   * discovered without a page reload (retranslate / settings update / route change paths).
   */
  invalidateOnDeviceProbe() {
    // Bump the probe sequence so any in-flight probe discards its late result.
    this.probeSeq += 1;
    const old = this.onDeviceTranslator;
    this.onDeviceTranslator = null;
    if (old && typeof old.destroy === 'function') {
      try {
        old.destroy();
      } catch {
        // ignore translator teardown errors
      }
    }
    this.onDeviceChecked = false;
    this.onDeviceStatus = 'unknown';
  }

  /**
   * Resets queue & observer for a new route/generation without losing cached translations.
   */
  resetForRoute() {
    if (this.batchTimer) {
      clearTimeout(this.batchTimer);
      this.batchTimer = null;
    }
    if (this.cooldownTimer) {
      clearTimeout(this.cooldownTimer);
      this.cooldownTimer = null;
    }
    this.cooldownUntil = 0;
    this.cooldownAttempts = 0;
    this.batchQueue = [];
    if (this.intersectionObserver) {
      this.intersectionObserver.disconnect();
      this.intersectionObserver = null;
    }
    this.pendingElements = new WeakMap();
    this._pruneDetached();
  }

  _getSectionEpoch(sectionEl) {
    if (!sectionEl) return 0;
    return this.sectionEpochs.get(sectionEl) || 0;
  }

  _bumpSectionEpoch(sectionEl) {
    if (!sectionEl) return;
    this.sectionEpochs.set(sectionEl, this._getSectionEpoch(sectionEl) + 1);
  }

  /**
   * Re-evaluates page privacy. When remote translation is not permitted (private repo,
   * enterprise/custom host, or user opt-out), the content translator degrades to
   * local dictionaries + on-device translator only.
   */
  _refreshRemotePolicy() {
    const privatePage = isPrivateOrNonPublicPage(
      typeof document !== 'undefined' ? document : null,
      typeof location !== 'undefined' ? location : null
    );
    const settings = this.settings || {};
    const allowRemote = settings.allowRemoteTranslation !== false;
    const allowPrivate = settings.allowPrivateRepoRemoteTranslation === true;
    this.remoteAllowed = allowRemote && (!privatePage || allowPrivate);
    this.pageIsPrivate = privatePage;
    return this.remoteAllowed;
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

  /**
   * Shared structural & live DOM node identity verifier for `replace`-mode blocks.
   * Returns `{ ok, liveSlots }` when `node`'s direct children and live inline slots match
   * the exact recorded DOM node references, childCount, and textContent.
   */
  _matchesDomStructure(el, ts, requireSnapshotRefs = false) {
    if (!el || !ts) return { ok: false, liveSlots: [] };
    if ((el.childNodes ? el.childNodes.length : 0) !== ts.childCount) {
      return { ok: false, liveSlots: [] };
    }
    if ((el.textContent || '') !== ts.textContent) {
      return { ok: false, liveSlots: [] };
    }
    const hasChildSnap = Array.isArray(ts.childNodesSnapshot);
    const hasSlotNodes = Array.isArray(ts.slotNodes);
    if (requireSnapshotRefs && (!hasChildSnap || !hasSlotNodes)) {
      return { ok: false, liveSlots: [] };
    }
    if (hasChildSnap) {
      const liveChildren = el.childNodes ? Array.from(el.childNodes) : [];
      if (liveChildren.length !== ts.childNodesSnapshot.length) {
        return { ok: false, liveSlots: [] };
      }
      for (let i = 0; i < liveChildren.length; i += 1) {
        if (liveChildren[i] !== ts.childNodesSnapshot[i]) {
          return { ok: false, liveSlots: [] };
        }
      }
    }
    let live = null;
    try {
      live = this._serializeBlockWithSlots(el, true);
    } catch {
      return { ok: false, liveSlots: [] };
    }
    const liveSlots = (live && live.slots) || [];
    if (hasSlotNodes) {
      if (liveSlots.length !== ts.slotNodes.length) {
        return { ok: false, liveSlots: [] };
      }
      for (let i = 0; i < liveSlots.length; i += 1) {
        if (liveSlots[i] !== ts.slotNodes[i]) {
          return { ok: false, liveSlots: [] };
        }
      }
    }
    return { ok: true, liveSlots };
  }

  /**
   * Verifies the live block still has our exact DOM structure (and live slot/child node
   * identities when recorded; falling back to slotSignatures for legacy synthetic structures).
   * In-place attribute changes (`href`, `src`) on surviving slot DOM nodes remain restorable
   * even before MutationObserver delivers its batch.
   */
  _structureStillMatches(el, structure, allowLiveAttrMutation = false) {
    if (!el || !structure) return true;
    const { ok, liveSlots } = this._matchesDomStructure(el, structure, false);
    if (!ok) return false;
    if (
      allowLiveAttrMutation &&
      Array.isArray(structure.slotNodes) &&
      Array.isArray(structure.childNodesSnapshot)
    ) {
      return true;
    }
    const liveSig = this._computeSlotSignatures(liveSlots);
    if (liveSig.length !== structure.slotSignatures.length) return false;
    for (let i = 0; i < liveSig.length; i += 1) {
      if (liveSig[i] !== structure.slotSignatures[i]) return false;
    }
    return true;
  }

  /**
   * Checks whether a `childList` MutationRecord targeting a `replace`-mode block (or a nested
   * wrapper whose slot was detached into our `DocumentFragment`) matches ONLY our own
   * `_fillWithSlots` / `replaceChildren` write.
   */
  isKnownSelfChildList(node, record) {
    if (!node || node.nodeType !== 1) return false;
    const tb = this.translatedBlocks.get(node);
    if (tb && tb.mode === 'replace' && tb.translatedStructure) {
      const ts = tb.translatedStructure;
      const { ok } = this._matchesDomStructure(node, ts, true);
      if (!ok) return false;
      if (record) {
        const snapSet = new Set(ts.childNodesSnapshot);
        const ownedBeforeSet = new Set([
          ...(Array.isArray(tb.originalNodes) ? tb.originalNodes : []),
          ...(Array.isArray(ts.slotNodes) ? ts.slotNodes : []),
        ]);
        for (const added of record.addedNodes || []) {
          if (!snapSet.has(added)) return false;
        }
        for (const removed of record.removedNodes || []) {
          if (!ownedBeforeSet.has(removed)) return false;
        }
      }
      return true;
    }
    // Nested wrapper case: `_fillWithSlots` or `node.remove()` moves an inline slot out of an
    // inner original wrapper (`<strong><a>...</a></strong>`) into the enclosing translated block's
    // fragment, emitting `{ target: strong, addedNodes: [], removedNodes: [link] }`.
    if (!record) return false;
    const added = record.addedNodes ? Array.from(record.addedNodes) : [];
    const removed = record.removedNodes ? Array.from(record.removedNodes) : [];
    if (added.length > 0 || removed.length === 0) return false;
    for (const [owner, rec] of this.translatedBlocks.entries()) {
      if (!rec || rec.mode !== 'replace' || !rec.translatedStructure) continue;
      const ts = rec.translatedStructure;
      if (!Array.isArray(ts.slotNodes) || ts.slotNodes.length === 0) continue;
      const belongsToOrigWrapper =
        Array.isArray(rec.restorations) &&
        rec.restorations.some((r) => r && r.origParent === node && r.origParent !== owner);
      if (!belongsToOrigWrapper) continue;
      const slotSet = new Set(ts.slotNodes);
      if (removed.every((n) => slotSet.has(n))) {
        return this._matchesDomStructure(owner, ts, true).ok;
      }
    }
    return false;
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
      // Skip restoring if React/Turbo has already rewritten the block since our write,
      // so we never clobber fresh English content with a stale snapshot.
      const unchanged = rec.translatedSnapshot === undefined || (el.textContent || '') === rec.translatedSnapshot;
      // Strict structural verification: child count, live slot signatures, and textContent
      // must ALL still be exactly what we wrote. React adding/removing a child (e.g. a fresh
      // <a href="/new">) short-circuits the restore instead of overwriting fresh content.
      const structureOk =
        rec.translatedStructure === undefined ||
        this._structureStillMatches(el, rec.translatedStructure, true);
      if (unchanged && structureOk) {
        // Restore captured slots back into their original parent/sibling position FIRST
        // (their true parent may be nested inside `el`, not `el` itself).
        if (rec.restorations) {
          // Reverse order: restore the LAST nested slot first so that when two slots sit
          // back-to-back inside a wrapper (`<span><code/><a/></span>`), slot 0's captured
          // origNextSibling (slot 1) is already back inside the wrapper before slot 0's
          // insertBefore runs -> never throws NotFoundError.
          for (let i = rec.restorations.length - 1; i >= 0; i -= 1) {
            const r = rec.restorations[i];
            if (!r || !r.node || !r.origParent) continue;
            if (r.origParent === el) continue; // replaceChildren below handles direct children
            const nextSibling =
              r.origNextSibling && r.origNextSibling.parentNode === r.origParent
                ? r.origNextSibling
                : null;
            try {
              r.origParent.insertBefore(r.node, nextSibling);
            } catch {
              // parent might have been detached; fall back to el below
            }
          }
        }
        const nodes = rec.originalNodes.filter((n) => !n.parentElement || n.parentElement === el);
        el.replaceChildren(...nodes);
      }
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
    this._refreshRemotePolicy();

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
      if (el.closest?.('.ghko-hud, .ghko-section-bar, pre, code')) continue;
      // INPUT/TEXTAREA placeholders ARE translatable; only true contenteditable editors are not.
      if (el.isContentEditable || el.closest?.('[contenteditable]')) continue;
      const ph = el.getAttribute('placeholder');
      if (!isTranslatableUiSentence(ph, true)) continue;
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
        if (isInsideEditable(p)) return 2;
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
      if (isInsideEditable(el)) continue;
      const textNode = this._findSingleTextNode(el);
      if (!textNode) continue;
      const orig = textNode.nodeValue;
      if (!shouldTranslateProse(orig)) continue;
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
        if (isInsideEditable(el)) continue;
        const textNode = this._findSingleTextNode(el);
        if (!textNode) continue;
        const orig = textNode.nodeValue;
        if (!shouldTranslateProse(orig)) continue;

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
        if (isInsideEditable(el)) continue;
        const textNode = this._findSingleTextNode(el);
        if (!textNode) continue;
        const orig = textNode.nodeValue;
        if (!shouldTranslateProse(orig)) continue;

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

  /**
   * Resolves the controlled top-level `.markdown-body` that owns an element (or null),
   * so nested `.markdown-body` wrappers consistently map to the same section owner
   * (pausing the outer section therefore stops inner tasks too).
   */
  _owningMarkdownSection(el) {
    if (!el || typeof el.closest !== 'function') return null;
    let md = null;
    try {
      md = el.closest('.markdown-body');
    } catch {
      return null;
    }
    // Walk up to the outermost controlled container (handles nested `.markdown-body`).
    while (md && md.parentElement) {
      const parentMd = md.parentElement.closest?.('.markdown-body');
      if (!parentMd) break;
      md = parentMd;
    }
    return md || null;
  }

  _sectionPrefersBilingual(md) {
    if (!md) return Boolean(this.settings?.bilingualMode);
    const override = this.sectionBilingual.get(md);
    return override === undefined ? Boolean(this.settings?.bilingualMode) : override;
  }

  _scanMarkdownSections(gen, route) {
    const bodies = Array.from(document.querySelectorAll('.markdown-body')).filter((md) => {
      if (!md.isConnected) return false;
      if (isInsideEditable(md)) return false;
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
        this._sectionPrefersBilingual(md) ? '교체 모드로' : '원문+한글 병기'
      }</button>
    `;

    bar.addEventListener('click', (ev) => {
      const btn = ev.target.closest('button[data-action]');
      if (!btn) return;
      ev.preventDefault();
      ev.stopPropagation();

      const action = btn.getAttribute('data-action');
      if (action === 'toggle-section') {
        this._bumpSectionEpoch(md);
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
        // Per-section override (never mutate global settings, which scanPage overwrites).
        const nextBilingual = !this._sectionPrefersBilingual(md);
        this.sectionBilingual.set(md, nextBilingual);
        btn.textContent = nextBilingual ? '교체 모드로' : '원문+한글 병기';
        this._bumpSectionEpoch(md);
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
    // Invalidate every in-flight/queued job for this section FIRST (bump epoch, release
    // pending tokens, drop queued items) so switching back to "한글 번역" immediately
    // queues FRESH jobs instead of being blocked by stale pending marks.
    this._bumpSectionEpoch(md);
    this._purgeSectionQueue(md);
    this.fsm.runGuardedMutation(() => {
      for (const [el, rec] of Array.from(this.translatedBlocks.entries())) {
        if (md.contains(el)) {
          this._restoreSingleElement(el, rec);
          this.translatedBlocks.delete(el);
          this._clearPending(el);
        }
      }
    });
    this.metrics.translatedBlocks = this.translatedBlocks.size;
  }

  /**
   * Drops every queued/pending mark for blocks inside `md` without touching the DOM, so a
   * section mode toggle can immediately re-enqueue fresh translations.
   */
  _purgeSectionQueue(md) {
    if (!md) return 0;
    let purged = 0;
    const remaining = [];
    for (const job of this.batchQueue) {
      const el = job && job.el;
      if (el && typeof md.contains === 'function' && md.contains(el)) {
        this._clearPending(el, job.jobToken);
        purged += 1;
      } else {
        remaining.push(job);
      }
    }
    this.batchQueue = remaining;
    if (typeof md.querySelectorAll === 'function') {
      let blocks = [];
      try {
        blocks = Array.from(md.querySelectorAll(MARKDOWN_BLOCK_SELECTOR));
      } catch {
        blocks = [];
      }
      for (const block of blocks) {
        if (this.pendingElements.has(block)) {
          this.pendingElements.delete(block);
          purged += 1;
        }
      }
    }
    if (this.batchQueue.length === 0 && this.batchTimer) {
      clearTimeout(this.batchTimer);
      this.batchTimer = null;
    }
    return purged;
  }

  /**
   * Drops a stale translation record after React/Turbo has rewritten the live content in
   * place, so the next scan (`_scanAbout` / `_scanTitles` / `_scanMarkdownSections`) treats
   * the element as untranslated and ACTUALLY re-translates the fresh React text.
   */
  invalidateElement(node) {
    if (!node) return false;
    const rec = this.translatedBlocks.get(node);
    if (rec && rec.bilingualEl && rec.bilingualEl.isConnected) {
      try {
        rec.bilingualEl.remove();
      } catch {
        // ignore detached-block removal errors
      }
    }
    this.selfMutationValues.delete(node);
    if (rec && rec.textNode) this.selfMutationValues.delete(rec.textNode);
    if (node.nodeType === 1 && node.removeAttribute) {
      node.removeAttribute('data-ghko-translated');
    }
    if (node.nodeType === 3 && node.parentElement?.removeAttribute) {
      // TextNode-keyed jobs: the translated flag lives on the owning element.
      node.parentElement.removeAttribute('data-ghko-translated');
    }
    this.pendingElements.delete(node);
    const had = this.translatedBlocks.delete(node);
    this.metrics.translatedBlocks = this.translatedBlocks.size;
    return Boolean(had || rec);
  }

  /**
   * Preserves a `replace`-mode translation record (including `originalNodes` and
   * `restorations` for Alt+K restore) when ONLY protected attributes (`href`, `src`) on
   * existing live child slots mutated without changing the translated text, child count,
   * or slot DOM node identities.
   */
  refreshAttributeStructure(node) {
    if (!node) return false;
    const rec = this.translatedBlocks.get(node);
    if (!rec || rec.mode !== 'replace' || !rec.originalNodes || !rec.translatedStructure) {
      return false;
    }
    const ts = rec.translatedStructure;
    const { ok, liveSlots } = this._matchesDomStructure(node, ts, true);
    if (!ok) return false;
    ts.slotSignatures = this._computeSlotSignatures(liveSlots);
    ts.slotNodes = liveSlots;
    return true;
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
      if (isInsideEditable(block)) continue;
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
   * True if a formatting wrapper has any protected descendant (`<code>`, `<a>`, ...).
   * Uses `querySelector` when available and falls back to a recursive walk.
   */
  _hasProtectedDescendant(el) {
    if (!el || el.nodeType !== 1) return false;
    if (typeof el.querySelector === 'function') {
      try {
        if (el.querySelector(PROTECTED_DESCENDANT_SELECTOR)) return true;
      } catch {
        // fall through to manual walk
      }
    }
    const children = el.children || [];
    for (const child of children) {
      if (INLINE_ATOMIC_TAGS.has(child.tagName)) return true;
      if (this._hasProtectedDescendant(child)) return true;
    }
    return false;
  }

  /**
   * Serializes a Markdown block into translatable text while protecting inline elements
   * (`<code>`, `<kbd>`, `<a>`, `<img>`, `<br>`, ...) as numbered `[[E{n}]]` placeholders.
   *
   * Recursive by design so arbitrary nesting (`<strong><code>npm i</code></strong>`,
   * `<strong><a href="...">Issue</a></strong>`) is preserved: atomic nodes are pushed as
   * opaque slots and recursion STOPS there, keeping their children inside the slot.
   *
   * Formatting wrappers that contain protected descendants are treated atomically when
   * small; otherwise `canReplaceInline` is forced false so translation falls back to a
   * non-destructive bilingual block below the original.
   */
  _serializeBlockWithSlots(block, collectRawSlots = false) {
    const slots = [];
    let text = '';
    let canReplaceInline = true;
    // Highest formatting wrapper that still contains a protected descendant. When it is
    // a direct child of the block itself, rebuilding is safe (the block owns it). When it
    // is nested under an arbitrary wrapper (`<span><a/></span>`), destructive re-insertion
    // would DETACH the wrapper's sibling text, so we degrade to bilingual mode.
    let protectedWrapper = null;

    const walk = (node) => {
      if (node.nodeType === 3) {
        text += node.nodeValue;
        return;
      }
      if (node.nodeType !== 1) return;
      const tag = node.tagName;

      // Atomic protected nodes: become a slot and stop recursion (children stay inside).
      if (INLINE_ATOMIC_TAGS.has(tag)) {
        const idx = slots.length;
        slots.push(node);
        text += `[[E${idx}]]`;
        return;
      }

      if (FORMATTING_TAGS.has(tag) && this._hasProtectedDescendant(node)) {
        if (!protectedWrapper) protectedWrapper = node;
        const wrapperTextLen = (node.textContent || '').length;
        if (collectRawSlots || wrapperTextLen <= MAX_ATOMIC_WRAPPER_TEXT) {
          // Small wrapper with protected inline content (or raw structural audit) -> keep whole subtree intact.
          const idx = slots.length;
          slots.push(node);
          text += `[[E${idx}]]`;
          return;
        }
        // Too large to treat atomically: cannot rebuild nested formatting safely.
        canReplaceInline = false;
        text += node.textContent || '';
        return;
      }

      // Plain formatting wrapper (bold/emphasis without code/links) -> recurse for prose.
      for (const child of node.childNodes) walk(child);
    };

    walk(block);

    // Parent-integrity guard: a protected formatting wrapper must be a direct child of the
    // block, otherwise rebuilding the block would orphan the wrapper from its siblings.
    if (protectedWrapper && protectedWrapper.parentElement !== block) {
      canReplaceInline = false;
    }

    const strippedProse = text.replace(/\[\[E\d+\]\]/g, '').trim();
    if (!collectRawSlots && (!canReplaceInline || !shouldTranslateProse(strippedProse))) {
      // Fallback: whole block plain text for bilingual insertion (leaves all links/formatting untouched!)
      const plain = (block.textContent || '').replace(/\s+/g, ' ').trim();
      return { text: plain, slots: [], canReplaceInline: false };
    }

    return { text: text.replace(/\s+/g, ' ').trim(), slots, canReplaceInline: true };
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
    // Applies ONLY on the slot-free, replace-safe fast path. Never override a block that
    // serialization marked `canReplaceInline === false` (nested wrapper text would be lost).
    if (/^H[1-6]$/.test(block.tagName) && canReplaceInline && slots.length === 0) {
      const localHeading = translateMarkdownHeading(plainForCheck);
      if (localHeading) {
        // Enrich FIRST so blockSnapshot is captured; otherwise _isJobStale would reject.
        const job = this._enrichJob({
          el: block,
          kind: 'markdown',
          sourceText: plainForCheck,
          slots: [],
          canReplaceInline: true,
          gen,
          priority: 1,
        });
        this._applyTranslatedJob(job, localHeading);
        return;
      }
    }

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

  /**
   * Captures the freshness metadata required to reject stale async results:
   * owning markdown section + its epoch, current URL, and a text snapshot.
   */
  _enrichJob(job) {
    const el = job.el;
    const sectionEl = el ? this._owningMarkdownSection(el) : null;
    const isBlock = job.kind === 'markdown';
    // Slot identity + structural digest captured at queue time. `_isJobStale` re-serializes
    // the LIVE block and compares both, so React swapping an inline target with identical
    // text (e.g. <a href="/new">same text</a>) invalidates the job.
    let capturedSlots = job.slots || null;
    let slotSignatures = isBlock ? this._computeSlotSignatures(job.slots) : null;
    let rawSlotSignatures = null;
    if (isBlock && el && el.isConnected) {
      try {
        const live = this._serializeBlockWithSlots(el);
        if (live && Array.isArray(live.slots)) {
          capturedSlots = live.slots;
          slotSignatures = this._computeSlotSignatures(live.slots);
        }
        const liveRaw = this._serializeBlockWithSlots(el, true);
        if (liveRaw && Array.isArray(liveRaw.slots)) {
          rawSlotSignatures = this._computeSlotSignatures(liveRaw.slots);
        }
      } catch {
        // keep the caller-provided slots on serialization failure
      }
    }
    return {
      ...job,
      slots: capturedSlots,
      jobToken: ++this.jobSeq,
      sectionEl,
      sectionEpoch: this._getSectionEpoch(sectionEl),
      url: location.href,
      blockSnapshot: isBlock && el ? el.textContent || '' : null,
      slotSignatures,
      rawSlotSignatures,
    };
  }

  _computeNodeSignature(node) {
    if (!node || node.nodeType !== 1) return 'txt';
    const attrs = [node.tagName || ''];
    for (const attr of ['href', 'src', 'id', 'data-testid']) {
      const v = node.getAttribute?.(attr);
      if (v) attrs.push(`${attr}=${v}`);
    }
    const childSigs = [];
    for (const child of node.childNodes || []) {
      if (child && child.nodeType === 1) {
        childSigs.push(this._computeNodeSignature(child));
      }
    }
    const head = attrs.join('|');
    return childSigs.length > 0 ? `${head}>[${childSigs.join(',')}]` : head;
  }

  _computeSlotSignatures(slots) {
    if (!slots || slots.length === 0) return [];
    return slots.map((node) => this._computeNodeSignature(node));
  }

  _markPending(el, token) {
    if (el) this.pendingElements.set(el, token);
  }

  _recordSelfMutationValue(node, value) {
    if (!node || typeof value !== 'string') return;
    let set = this.selfMutationValues.get(node);
    if (!set) {
      set = new Set();
      this.selfMutationValues.set(node, set);
    }
    if (set.size > 8) set.clear();
    set.add(value);
  }

  /**
   * True when a node's CURRENT value is exactly a Tier 2 value WE wrote (textnode value or
   * translated attribute). React updating an already-translated element to fresh English is
   * therefore NOT suppressed, unlike the blanket `[data-ghko-translated]` ancestor check.
   */
  isKnownSelfMutation(node) {
    if (!node) return false;
    if (node.nodeType === 3) {
      const set = this.selfMutationValues.get(node);
      return Boolean(set && set.has(node.nodeValue));
    }
    if (node.nodeType === 1) {
      const tb = this.translatedBlocks.get(node);
      if (tb) {
        if (tb.mode === 'replace' && tb.translatedStructure) {
          return this._structureStillMatches(node, tb.translatedStructure);
        }
        if (tb.mode === 'bilingual' && tb.translatedSnapshot !== undefined) {
          const count = node.childNodes ? node.childNodes.length : 0;
          if (
            (node.textContent || '') !== tb.translatedSnapshot ||
            count !== tb.childCount ||
            !tb.bilingualEl ||
            tb.bilingualEl.parentElement !== node
          ) {
            return false;
          }
          return (
            tb.translatedStructure === undefined ||
            this._structureStillMatches(node, tb.translatedStructure)
          );
        }
      }
      const set = this.selfMutationValues.get(node);
      if (set && node.textContent !== undefined && set.has(node.textContent)) return true;
      for (const attr of ['placeholder', 'aria-label', 'title']) {
        const v = node.getAttribute?.(attr);
        if (v && set && set.has(v)) return true;
      }
    }
    return false;
  }

  /**
   * Clears a pending mark ONLY when it still belongs to the given job token, so an
   * old-generation stale job can never clear a newer generation's pending mark.
   */
  _clearPending(el, token) {
    if (!el) return;
    if (token === undefined) {
      this.pendingElements.delete(el);
      return;
    }
    if (this.pendingElements.get(el) === token) this.pendingElements.delete(el);
  }

  _enqueueJob(job) {
    const enriched = this._enrichJob(job);
    this._markPending(enriched.el, enriched.jobToken);
    // Immediate local memory cache hit -> zero delay!
    const key = hashTextKey(enriched.sourceText);
    const cached = this.localMemoryCache.get(key);
    if (cached !== undefined) {
      this.metrics.cacheHits += 1;
      // A cache hit must ALWAYS release its pending token, even if the apply throws or the
      // job is stale — otherwise the element stays permanently un-scannable.
      try {
        this._applyTranslatedJob(enriched, cached);
      } finally {
        this._clearPending(enriched.el, enriched.jobToken);
      }
      return;
    }

    this.batchQueue.push({ ...enriched, cacheKey: key });
    if (this.batchQueue.length >= 12) {
      this._flushBatch();
    } else if (!this.batchTimer) {
      this.batchTimer = setTimeout(() => this._flushBatch(), 35);
    }
  }

  /**
   * Returns true when a job's captured snapshot no longer matches the live DOM
   * (React/Turbo rewrote it, section toggled, URL changed, or stale generation).
   */
  /**
   * True when applying `job` would mutate a region that has become user-editable since the
   * job was queued (React may swap a paragraph for a composer mid-flight). Placeholder
   * (`attr`) targets are form controls by design, so only contenteditable ancestors matter.
   */
  _targetBecameEditable(job) {
    if (!job) return true;
    const raw = job.kind === 'textnode' ? (job.textNode || job.el) : job.el;
    const target = raw && raw.nodeType === 3 ? raw.parentElement : raw;
    if (!target || target.nodeType !== 1) return false;
    const isContentEditable =
      Boolean(target.isContentEditable) ||
      (typeof target.closest === 'function' && Boolean(target.closest('[contenteditable]')));
    if (isContentEditable) return true;
    if (job.kind === 'attr') return false; // INPUT/TEXTAREA placeholders are expected targets
    return isEditableRegion(target);
  }

  _isJobStale(job, checkSnapshot = true) {
    if (!job || !job.el) return true;
    if (job.url && location.href !== job.url) return true;
    if (!this.fsm.isGenerationCurrent(job.gen)) return true;
    if (!job.el.isConnected) return true;
    // Became editable mid-flight -> fail safely, never write into an editor.
    if (this._targetBecameEditable(job)) return true;

    if (job.sectionEl) {
      if (this.sectionPaused.has(job.sectionEl)) return true;
      if (this._getSectionEpoch(job.sectionEl) !== job.sectionEpoch) return true;
    }

    if (!checkSnapshot) return false;

    if (job.kind === 'attr') {
      return !job.el.getAttribute || job.el.getAttribute(job.attrName) !== job.rawOriginal;
    }
    if (job.kind === 'textnode') {
      const tn = job.textNode;
      return !tn || tn.nodeValue !== job.rawOriginal;
    }
    // markdown replace/bilingual blocks
    if (this.translatedBlocks.has(job.el)) return true;
    if ((job.el.textContent || '') !== job.blockSnapshot) return true;

    // Structural check MUST run against the LIVE DOM: React may have swapped an inline slot
    // (e.g. `<a href="/old">` -> `<a href="/new">`) while the captured node references and
    // `job.slots` still point at the detached OLD array (re-computing those signatures
    // would always match itself and never detect the swap).
    if (job.slots) {
      let live = null;
      try {
        live = this._serializeBlockWithSlots(job.el);
      } catch {
        return true;
      }
      const liveSlots = (live && live.slots) || [];
      const expectedSlots = job.slots || [];
      if (liveSlots.length !== expectedSlots.length) return true;
      for (let i = 0; i < liveSlots.length; i += 1) {
        if (liveSlots[i] !== expectedSlots[i]) return true;
      }
      // Enriched jobs always carry `slotSignatures` captured at queue time. Legacy/manual
      // jobs without it fall back to signatures derived from their own slot references.
      const expectedSig = Array.isArray(job.slotSignatures)
        ? job.slotSignatures
        : this._computeSlotSignatures(expectedSlots);
      const liveSig = this._computeSlotSignatures(liveSlots).join('\u0000');
      if (liveSig !== expectedSig.join('\u0000')) return true;
    }
    if (Array.isArray(job.rawSlotSignatures)) {
      let liveRaw = null;
      try {
        liveRaw = this._serializeBlockWithSlots(job.el, true);
      } catch {
        return true;
      }
      const liveRawSig = this._computeSlotSignatures((liveRaw && liveRaw.slots) || []).join('\u0000');
      if (liveRawSig !== job.rawSlotSignatures.join('\u0000')) return true;
    }
    return false;
  }

  _dropPending(jobs) {
    for (const job of jobs) {
      if (job && job.el) this._clearPending(job.el, job.jobToken);
    }
  }

  _scheduleCooldownRetry(retryAfterMs, gen) {
    if (!Number.isFinite(retryAfterMs) || retryAfterMs <= 0) return;
    const deadline = Date.now() + retryAfterMs;
    if (this.cooldownTimer && this.cooldownUntil >= deadline) return; // existing timer is sufficient

    if (this.cooldownTimer) clearTimeout(this.cooldownTimer);
    this.cooldownUntil = deadline;
    this.cooldownAttempts += 1;

    // Bounded exponential backoff with jitter so we never hammer an open circuit.
    const attempt = Math.min(this.cooldownAttempts, 4);
    const jitter = Math.floor(Math.random() * 250);
    const delay = retryAfterMs + jitter + (attempt - 1) * 500;

    this.cooldownTimer = setTimeout(() => {
      this.cooldownTimer = null;
      this.cooldownUntil = 0;
      if (!this.fsm.isGenerationCurrent(gen)) return;
      // Re-scan so pending content is retried after the circuit closes.
      this.scanPage(this.settings, gen);
    }, delay);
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
    const activeBatch = [];
    for (const job of batch) {
      if (this._isJobStale(job)) {
        this._clearPending(job.el, job.jobToken);
      } else {
        activeBatch.push(job);
      }
    }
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

    // Capture the generation/url BEFORE awaiting the translator so a route change during
    // the await aborts the whole batch before any stale text reaches a remote backend.
    const batchGen = activeBatch[0]?.gen;
    const batchUrl = activeBatch[0]?.url;

    // Every item must belong to the same URL/generation; otherwise a mixed batch could be
    // sent under one URL's privacy policy while containing another page's text.
    const mixedBatch =
      batchUrl !== undefined &&
      activeBatch.some((job) => job.url !== batchUrl || job.gen !== batchGen);
    if (mixedBatch) {
      this._dropPending(activeBatch);
      return;
    }

    // Re-verify route/generation boundary immediately before hitting translator.
    if (
      (batchGen !== undefined && !this.fsm.isGenerationCurrent(batchGen)) ||
      (batchUrl !== undefined && location.href !== batchUrl)
    ) {
      this._dropPending(activeBatch);
      return;
    }

    let translatedResults;
    try {
      translatedResults = await this._translateTexts(uniqueTexts, { gen: batchGen, url: batchUrl });
    } catch {
      translatedResults = null;
    }

    // Route/generation/URL changed while awaiting -> do not apply or leak anything.
    if (batchGen !== undefined && !this.fsm.isGenerationCurrent(batchGen)) {
      this._dropPending(activeBatch);
      return;
    }
    if (batchUrl !== undefined && location.href !== batchUrl) {
      this._dropPending(activeBatch);
      return;
    }

    if (!translatedResults) {
      // SW down / extension context invalidated / unexpected error: never leak elements.
      this.metrics.errors += 1;
      this._dropPending(activeBatch);
      return;
    }

    for (const job of activeBatch) {
      // Per-job isolation: one DOM failure must never abort the remaining batch jobs.
      try {
        if (this._isJobStale(job)) {
          this._clearPending(job.el, job.jobToken);
          continue;
        }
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
          // Batch failure that just tripped the breaker OPEN -> schedule a cooldown retry.
          if (res && (res.state === 'OPEN' || res.error === 'CIRCUIT_OPEN')) {
            this._scheduleCooldownRetry(Number(res.retryAfterMs) || 30_000, job.gen);
          }
        }
      } catch {
        this.metrics.errors += 1;
      } finally {
        this._clearPending(job.el, job.jobToken);
      }
    }
  }

  async _translateTexts(texts, context = {}) {
    // Text blocks containing obvious credentials are never sent anywhere (local or remote).
    const secretMasked = texts.map((t) => containsObviousSecret(t));

    // Capture the ACTIVE on-device translator identity + probe sequence BEFORE awaiting, so
    // a failure of an old translator can never null out a newer instance installed by an
    // invalidation/re-probe that completed while we were awaiting.
    const activeTranslator = this.onDeviceTranslator;
    const activeSeq = this.probeSeq;

    // 1. Try Chrome Built-in On-Device Translator if already available
    if (this.settings?.preferOnDeviceTranslator && activeTranslator) {
      try {
        const out = [];
        for (let i = 0; i < texts.length; i += 1) {
          if (secretMasked[i]) {
            out.push({ ok: false, error: 'SECRET_SKIPPED', text: texts[i] });
            continue;
          }
          const translator = this.onDeviceTranslator;
          if (!translator) break; // invalidated mid-batch -> fall through to remote
          const { masked, tokens } = maskProtectedTokens(texts[i]);
          const ko = await translator.translate(masked);
          out.push({
            ok: true,
            text: unmaskProtectedTokens(ko.trim(), tokens, texts[i]),
            source: 'on-device',
          });
          // Abandon the rest of the batch if the page navigated/generation moved while
          // the on-device translator was running.
          if (context.gen !== undefined && !this.fsm.isGenerationCurrent(context.gen)) {
            return null;
          }
          if (context.url !== undefined && location.href !== context.url) return null;
        }
        return out;
      } catch {
        // Fall Back to Service Worker — but ONLY tear down the translator we actually used.
        if (this.onDeviceTranslator === activeTranslator && this.probeSeq === activeSeq) {
          this.onDeviceTranslator = null;
        }
      }
    }

    // 2. Remote gate: re-evaluate RIGHT BEFORE the remote call (the URL or page privacy may
    // have changed while the on-device fallback was awaiting). Private repos / enterprise
    // hosts / unknown visibility never leave the device unless the user opted in.
    const remoteAllowedNow = this._refreshRemotePolicy();
    if (!remoteAllowedNow || (context.gen !== undefined && !this.fsm.isGenerationCurrent(context.gen))) {
      return texts.map((text, i) =>
        secretMasked[i] ? { ok: false, error: 'SECRET_SKIPPED', text } : { ok: false, error: 'REMOTE_BLOCKED' }
      );
    }

    const sendable = [];
    const sendableIndex = [];
    for (let i = 0; i < texts.length; i += 1) {
      if (!secretMasked[i]) {
        sendable.push(texts[i]);
        sendableIndex.push(i);
      }
    }
    if (sendable.length === 0) {
      return texts.map((text) => ({ ok: false, error: 'SECRET_SKIPPED', text }));
    }

    // 3. MV3 Background Service Worker (cached + circuit-breaker + Google Translate gtx)
    // FINAL gate immediately before the message: the page may have navigated to a private
    // repo or the generation may have moved while masking/deduplicating above. Never send
    // text that belongs to a different URL/policy than the one we just validated.
    const policyBeforeSend = this._refreshRemotePolicy();
    if (
      !policyBeforeSend ||
      (context.url !== undefined && location.href !== context.url) ||
      (context.gen !== undefined && !this.fsm.isGenerationCurrent(context.gen))
    ) {
      return null;
    }
    try {
      const resp = await chrome.runtime.sendMessage({
        type: MSG_TYPES.TRANSLATE_BATCH,
        texts: sendable,
      });
      if (resp && resp.ok && Array.isArray(resp.results)) {
        this.metrics.backend = 'service-worker';
        if (sendable.length === texts.length) return resp.results;

        const merged = new Array(texts.length);
        for (let k = 0; k < sendableIndex.length; k += 1) {
          merged[sendableIndex[k]] = resp.results[k];
        }
        for (let i = 0; i < texts.length; i += 1) {
          if (!merged[i]) merged[i] = { ok: false, error: 'SECRET_SKIPPED', text: texts[i] };
        }
        return merged;
      }
    } catch {
      // Extension context invalidated or SW sleeping
    }
    return null;
  }

  /**
   * Verifies that every expected `[[E0]]..[[E{n-1}]]` placeholder survived machine
   * translation. Returns false (=> use bilingual fallback) if any slot is missing,
   * duplicated, or an unexpected out-of-range index appeared.
   */
  _allSlotsSurvived(translatedText, slotCount) {
    if (!slotCount) return true;
    if (typeof translatedText !== 'string') return false;
    const tokenRe = /\[\s*\[\s*E\s*(\d+)\s*\]\s*\]/gi;
    const seen = new Set();
    let match;
    while ((match = tokenRe.exec(translatedText)) !== null) {
      const idx = Number(match[1]);
      if (!Number.isInteger(idx) || idx < 0 || idx >= slotCount) return false;
      if (seen.has(idx)) return false;
      seen.add(idx);
    }
    for (let i = 0; i < slotCount; i += 1) {
      if (!seen.has(i)) return false;
    }
    return true;
  }

  _applyTranslatedJob(job, translatedText) {
    // Full freshness re-check (URL/generation/connection/section epoch/content snapshot) right
    // before touching the DOM; snapshot mismatch means React/Turbo rewrote the block in flight.
    if (this._isJobStale(job)) {
      this._clearPending(job.el, job.jobToken);
      return;
    }
    // The target may have become a user editor AFTER the staleness snapshot; never write into
    // a contenteditable region (React swaps a paragraph for a composer mid-flight).
    if (job.kind !== 'attr' && this._targetBecameEditable(job)) {
      this._clearPending(job.el, job.jobToken);
      return;
    }
    if (isMostlyKorean(job.sourceText)) return;

    this.fsm.runGuardedMutation(() => {
      if (job.kind === 'attr') {
        if (!job.el || !job.el.isConnected) return;
        job.el.setAttribute(job.attrName, translatedText);
        job.el.setAttribute('data-ghko-translated', '1');
        this._recordSelfMutationValue(job.el, translatedText);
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
        this._recordSelfMutationValue(tn, finalStr);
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
      const bilingualForced = this._sectionPrefersBilingual(job.sectionEl);
      // CRITICAL safety guard: if machine translation dropped/corrupted any inline slot,
      // never destructively replace children — fall back to a bilingual block so
      // links/code survive. (In explicit bilingual mode there is nothing to lose.)
      if (!bilingualForced && job.canReplaceInline && !this._allSlotsSurvived(translatedText, job.slots?.length || 0)) {
        this.metrics.errors += 1;
        const bi = document.createElement('div');
        bi.className = 'ghko-bilingual-block';
        bi.setAttribute('data-ghko-ignore', 'true');
        bi.textContent = translatedText;
        job.el.appendChild(bi);
        job.el.setAttribute('data-ghko-translated', '1');
        let liveSlotsFallback = [];
        try {
          liveSlotsFallback = this._serializeBlockWithSlots(job.el, true).slots || [];
        } catch {
          liveSlotsFallback = [];
        }
        this.translatedBlocks.set(job.el, {
          mode: 'bilingual',
          bilingualEl: bi,
          childCount: job.el.childNodes ? job.el.childNodes.length : 0,
          translatedSnapshot: job.el.textContent || '',
          translatedStructure: {
            childCount: job.el.childNodes ? job.el.childNodes.length : 0,
            slotSignatures: this._computeSlotSignatures(liveSlotsFallback),
            textContent: job.el.textContent || '',
          },
        });
        this.metrics.translatedBlocks = this.translatedBlocks.size;
        return;
      }
      const useBilingual = bilingualForced || !job.canReplaceInline;
      if (useBilingual) {
        const bi = document.createElement('div');
        bi.className = 'ghko-bilingual-block';
        bi.setAttribute('data-ghko-ignore', 'true');
        this._fillWithSlots(bi, translatedText, job.slots, true);
        job.el.appendChild(bi);
        job.el.setAttribute('data-ghko-translated', '1');
        let liveSlotsBi = [];
        try {
          liveSlotsBi = this._serializeBlockWithSlots(job.el, true).slots || [];
        } catch {
          liveSlotsBi = [];
        }
        this.translatedBlocks.set(job.el, {
          mode: 'bilingual',
          bilingualEl: bi,
          childCount: job.el.childNodes ? job.el.childNodes.length : 0,
          translatedSnapshot: job.el.textContent || '',
          translatedStructure: {
            childCount: job.el.childNodes ? job.el.childNodes.length : 0,
            slotSignatures: this._computeSlotSignatures(liveSlotsBi),
            slotNodes: liveSlotsBi,
            textContent: job.el.textContent || '',
          },
        });
      } else {
        // Capture exact restoration descriptors for every slot BEFORE detaching them, so
        // nested wrappers (`<span><a/></span>`) are put back into their true parent.
        const originalNodes = Array.from(job.el.childNodes);
        const restorations = (job.slots || []).map((node) => ({
          node,
          origParent: node.parentElement || node.parentNode || null,
          origNextSibling: node.nextSibling || null,
        }));
        // Detach any nested slot from an inner wrapper before replaceChildren moves the
        // wrapper; otherwise the wrapper would render the slot twice.
        if (typeof job.el.querySelectorAll === 'function') {
          for (const node of job.slots || []) {
            if (node && node.parentElement && node.parentElement !== job.el && node.remove) {
              try {
                node.remove();
              } catch {
                // ignore
              }
            }
          }
        }
        const frag = document.createDocumentFragment();
        this._fillWithSlots(frag, translatedText, job.slots, false);
        job.el.replaceChildren(frag);
        job.el.setAttribute('data-ghko-translated', '1');
        // Structural fingerprint of what we just wrote: restore is refused unless every
        // field still matches exactly (React may swap a child in place).
        let liveSlots = [];
        try {
          liveSlots = this._serializeBlockWithSlots(job.el, true).slots || [];
        } catch {
          liveSlots = [];
        }
        this.translatedBlocks.set(job.el, {
          mode: 'replace',
          originalNodes,
          restorations,
          translatedSnapshot: job.el.textContent || '',
          translatedStructure: {
            childCount: job.el.childNodes ? job.el.childNodes.length : 0,
            childNodesSnapshot: Array.from(job.el.childNodes || []),
            slotSignatures: this._computeSlotSignatures(liveSlots),
            slotNodes: liveSlots,
            textContent: job.el.textContent || '',
          },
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
