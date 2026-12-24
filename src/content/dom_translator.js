/**
 * Tier 1: React-Safe 0ms Local UI DOM Translator
 *
 * Design guarantees:
 * 1. Never inserts wrapper elements (<font>, <span>) around text nodes -> zero React removeChild/insertBefore crashes.
 * 2. Tracks original & translated values in WeakMaps (plus a Set of live references for instant restore).
 * 3. Detects React state updates: if a tracked TextNode's current value differs from our last `translated`
 *    value, React overwrote it with fresh English text (e.g., "Star" -> "Starred"). We update `original`
 *    to the new React value before translating again, so toggling back to English NEVER reverts stale React state!
 * 4. Localizes GitHub <relative-time> custom elements via native `lang="ko"` (Shadow DOM + tooltip localized natively).
 */

import {
  SKIP_TAGS,
  TRANSLATABLE_ATTRS,
  UI_IGNORE_SELECTOR,
} from '../shared/constants.js';
import { translateUiText } from '../shared/dictionary.js';
import { isCodeOrIdentifierLike, isMostlyKorean } from '../shared/text_guard.js';

// Short dictionary labels whose meaning flips between UI chrome and user data
// ("Star" button vs. a repo/branch literally named "star"). Never translated when
// they sit inside an identifier context (usernames, repo names, branches, refs).
const AMBIGUOUS_UI_LABELS = new Set([
  'star',
  'stars',
  'fork',
  'forks',
  'watch',
  'watching',
  'default',
  'starred',
  'unstar',
  'unwatch',
]);

// Regions that represent author/repository/branch identifiers rather than UI labels.
const IDENTIFIER_CONTEXT_SELECTOR = [
  '.author',
  '.commit-ref',
  '.branch-name',
  '.Truncate-text',
  '[data-hovercard-type="user"]',
  '[data-hovercard-type="organization"]',
  '[data-hovercard-type="repository"]',
].join(',');

// Clear UI affordances where an ambiguous label IS chrome (counts, tabs, buttons, headings).
const CLEAR_UI_CONTEXT_SELECTOR = [
  'button',
  '[role="button"]',
  '[role="tab"]',
  'a.btn',
  '[role="heading"]',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  '.Counter',
  '[class*="counter" i]',
  '[class*="count" i]',
].join(',');

/**
 * True ONLY for user-editable regions (form controls + contenteditable), or for
 * invalid/null non-element nodes (fail closed).
 *
 * Tier 2 must use this instead of `isProtectedElement()`: `.markdown-body` is ignored by
 * Tier 1 (blind UI translation) but is the PRIMARY Tier 2 target, so treating it as
 * "editable" silently skipped every README/issue body (N-01 regression).
 */
export function isEditableRegion(el) {
  if (!el || el.nodeType !== 1) return true;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'OPTION') {
    return true;
  }
  if (el.isContentEditable) return true;
  if (typeof el.closest === 'function' && el.closest('[contenteditable]')) return true;
  return false;
}

export class DomUiTranslator {
  constructor() {
    // WeakMap<Text, { original: string, translated: string }>
    this.textRecords = new WeakMap();
    this.trackedTextNodes = new Set();

    // WeakMap<Element, Map<string, { original: string, translated: string }>>
    this.attrRecords = new WeakMap();
    this.trackedAttrElements = new Set();

    // WeakMap<Element, string | null> (original lang attr of <relative-time>)
    this.relTimeRecords = new WeakMap();
    this.trackedRelTimes = new Set();

    this.metrics = {
      translatedTextNodes: 0,
      translatedAttrs: 0,
      localizedRelTimes: 0,
      lastScanMs: 0,
      scanCount: 0,
    };
  }

  /**
   * Tier 1 protection predicate: skip tags, editable regions, AND Tier-1-ignore UI zones
   * (including `.markdown-body`, which Tier 2 handles selectively). Never use this as the
   * Tier 2 "editable" check — use the exported `isEditableRegion()` there.
   */
  isProtectedElement(el) {
    if (!el || el.nodeType !== 1) return true;
    if (SKIP_TAGS.has(el.tagName)) return true;
    // Every editable region (including `plaintext-only` and inherited `contenteditable`)
    // must stay untouched so React/ProseMirror never fights our TextNode writes.
    if (isEditableRegion(el)) return true;
    if (typeof el.closest === 'function' && el.closest(UI_IGNORE_SELECTOR)) {
      return true;
    }
    return false;
  }

  /**
   * True when a TextNode currently holds the exact value WE wrote for it. Used by the
   * MutationObserver to filter out our own `characterData` mutations (React/Turbo updates
   * arrive with a different value and are therefore NOT filtered).
   */
  isKnownSelfMutation(node) {
    if (!node) return false;
    if (node.nodeType === 3) {
      const rec = this.textRecords.get(node);
      return Boolean(rec && rec.translated === node.nodeValue);
    }
    // Element fallback: any tracked translated attribute currently matches our record.
    if (node.nodeType === 1) {
      const map = this.attrRecords.get(node);
      if (!map || typeof node.getAttribute !== 'function') return false;
      for (const [attr, rec] of map.entries()) {
        if (node.getAttribute(attr) === rec.translated) return true;
      }
    }
    return false;
  }

  /**
   * Ambiguous short labels ("Star", "Fork", "watch", "default"...) must only be translated
   * in genuine UI chrome. Inside author/repository/branch identifier regions they are data.
   */
  _isAmbiguousIdentifierContext(trimmed, parent) {
    if (!parent || !AMBIGUOUS_UI_LABELS.has(trimmed.toLowerCase())) return false;
    if (typeof parent.closest !== 'function') return false;
    if (!parent.closest(IDENTIFIER_CONTEXT_SELECTOR)) return false;
    // Explicit identifier ancestors (author, branch ref, breadcrumb repo/owner link, hovercard)
    // take precedence over generic heading/button/count chrome unless this really is a
    // genuine action button/count inside the chrome.
    const clearUi = parent.closest(CLEAR_UI_CONTEXT_SELECTOR);
    if (!clearUi) return true;
    const isActionButton =
      typeof clearUi.matches === 'function' && clearUi.matches('button, [role="button"], a.btn');
    const isCounter =
      typeof clearUi.matches === 'function' &&
      clearUi.matches('.Counter, [class*="counter" i], [class*="count" i]');
    return !(isActionButton || isCounter);
  }

  /**
   * Context-sensitive UI translation override for ambiguous short English labels:
   * - "Type" next to <kbd>/</kbd> ("Type / to search") -> "" (paired with "to search" -> "키로 검색")
   * - "New" inside a badge/label (non-button/non-link span) -> "신규" instead of "새로 만들기"
   */
  _translateWithContext(node, sourceText, glossaryMode) {
    const trimmed = sourceText.trim();
    const parent = node.parentElement;

    // Guard: "star"/"fork"/"watch"/"default" as repo owner, username, branch or tag name
    // must stay verbatim even though the dictionary knows them as UI buttons.
    if (this._isAmbiguousIdentifierContext(trimmed, parent)) {
      return null;
    }

    if (trimmed === 'Type' && parent) {
      const nextEl = node.nextSibling?.nodeType === 1 ? node.nextSibling : parent.nextElementSibling;
      const parentText = (parent.closest?.('button, a, div, span')?.textContent || '').toLowerCase();
      if (
        nextEl?.tagName === 'KBD' ||
        parent.querySelector?.('kbd') ||
        parentText.includes('to search') ||
        parentText.includes('키로 검색')
      ) {
        // Turn "Type [/] to search" cleanly into "[/] 키로 검색"
        return '';
      }
    }

    if (trimmed === 'New' && parent) {
      const cls = typeof parent.className === 'string' ? parent.className : '';
      const isBadge =
        /label|badge|pill|counter|tag/i.test(cls) ||
        (parent.tagName === 'SPAN' && !parent.closest?.('button, a'));
      if (isBadge) {
        const m = sourceText.match(/^(\s*)(.*?)(\s*)$/s);
        return `${m ? m[1] : ''}신규${m ? m[3] : ''}`;
      }
    }

    // Branch/tag switcher footer: "View all " + <span>branches</span> -> "모든 브랜치 보기" style
    if ((trimmed === 'branches' || trimmed === 'tags') && parent) {
      const linkText = (parent.closest?.('a, button')?.textContent || '').toLowerCase();
      if (linkText.includes('모두 보기') || linkText.includes('view all')) {
        const m = sourceText.match(/^(\s*)(.*?)(\s*)$/s);
        const ko = trimmed === 'branches' ? (glossaryMode === 'easy' ? '분기' : '브랜치') : '태그';
        return `${m ? m[1] : ''}${ko}${m ? m[3] : ''}`;
      }
    }

    // PR merge header: `react:main` "from" `user:branch` -> "←"
    if (trimmed === 'from' && parent) {
      const prevText = parent.textContent || '';
      if (prevText.includes('병합') || prevText.includes('into') || prevText.includes('commit')) {
        const m = sourceText.match(/^(\s*)(.*?)(\s*)$/s);
        return `${m ? m[1] : ''}←${m ? m[3] : ''}`;
      }
    }

    // Compound metadata lines like "wndi1130-dot/repo#1 · Opened by wndi1130-dot · Updated "
    if (
      trimmed.length <= 140 &&
      /\b(Opened by|Created by|Closed by|Merged by)\b|(?:^|·\s*)(Updated|Created)\b/.test(trimmed)
    ) {
      const replaced = sourceText
        .replace(/\bOpened by\b/g, '열음:')
        .replace(/\bCreated by\b/g, '작성:')
        .replace(/\bClosed by\b/g, '닫음:')
        .replace(/\bMerged by\b/g, '병합:')
        .replace(/(^|[·•]\s*)Updated\b/g, '$1업데이트')
        .replace(/(^|[·•]\s*)Created\b/g, '$1생성');
      if (replaced !== sourceText) return replaced;
    }

    return translateUiText(sourceText, glossaryMode);
  }

  /**
   * Translates a single TextNode in-place if it matches our UI dictionary.
   */
  translateTextNode(node, glossaryMode) {
    if (!node || node.nodeType !== 3) return false;
    const parent = node.parentElement;
    if (!parent || this.isProtectedElement(parent)) return false;

    const current = node.nodeValue;
    if (!current || !current.trim()) return false;

    const rec = this.textRecords.get(node);
    let sourceText = current;

    if (rec) {
      if (current === rec.translated) {
        // Already translated with current or previous mode; re-evaluate from `rec.original`
        // in case glossaryMode changed!
        sourceText = rec.original;
      } else {
        // React or GitHub updated the node to a new value (e.g. "Star" -> "Starred").
        // Treat the new value as the authoritative original.
        sourceText = current;
      }
    }

    if (isMostlyKorean(sourceText)) {
      // If React updated it to Korean itself, drop stale record
      if (rec && current !== rec.translated) {
        this.textRecords.delete(node);
        this.trackedTextNodes.delete(node);
      }
      return false;
    }

    if (isCodeOrIdentifierLike(sourceText)) {
      // Exception: single-word known UI words like "Code", "Fork", "Star", "Tags" are handled
      // only if dictionary explicitly has them; otherwise skip identifiers.
      const exactHit = this._translateWithContext(node, sourceText, glossaryMode);
      if (exactHit === null || exactHit === undefined) return false;
      return this._applyTextTranslation(node, sourceText, exactHit);
    }

    const translated = this._translateWithContext(node, sourceText, glossaryMode);
    if (translated === null || translated === undefined) {
      // If mode switched and no longer translates, ensure original is shown
      if (rec && current === rec.translated) {
        node.nodeValue = rec.original;
        this.textRecords.delete(node);
        this.trackedTextNodes.delete(node);
      }
      return false;
    }

    return this._applyTextTranslation(node, sourceText, translated);
  }

  _applyTextTranslation(node, original, translated) {
    if (node.nodeValue !== translated) {
      node.nodeValue = translated;
    }
    this.textRecords.set(node, { original, translated });
    this.trackedTextNodes.add(node);
    return true;
  }

  /**
   * Translates safe UI attributes (`placeholder`, `aria-label`, `title`) on an element.
   */
  translateElementAttrs(el, glossaryMode) {
    if (!el || el.nodeType !== 1) return 0;
    // Editable regions (contenteditable / plaintext-only) must never be mutated anywhere.
    if (el.isContentEditable) return 0;
    if (typeof el.closest === 'function' && el.closest('[contenteditable]')) return 0;
    // Placeholders of form controls are safe even though INPUT/TEXTAREA are SKIP_TAGS for text.
    const isFormControl = el.tagName === 'INPUT' || el.tagName === 'TEXTAREA';
    if (SKIP_TAGS.has(el.tagName) && !isFormControl) {
      return 0;
    }
    if (typeof el.closest === 'function' && el.closest('.markdown-body, pre, code, .ghko-hud, .ghko-section-bar')) {
      return 0;
    }

    let changed = 0;
    let map = this.attrRecords.get(el);

    for (const attr of TRANSLATABLE_ATTRS) {
      if (!el.hasAttribute(attr)) continue;
      // Do not touch title on <relative-time> (handled natively by lang="ko")
      if (attr === 'title' && el.tagName === 'RELATIVE-TIME') continue;

      const current = el.getAttribute(attr);
      if (!current || !current.trim()) continue;

      const rec = map ? map.get(attr) : null;
      const sourceText = rec && current === rec.translated ? rec.original : current;

      if (isMostlyKorean(sourceText)) continue;
      const translated = translateUiText(sourceText, glossaryMode);
      if (!translated) continue;

      if (current !== translated) {
        el.setAttribute(attr, translated);
      }
      if (!map) {
        map = new Map();
        this.attrRecords.set(el, map);
        this.trackedAttrElements.add(el);
      }
      map.set(attr, { original: sourceText, translated });
      changed += 1;
    }
    return changed;
  }

  /**
   * Localizes <relative-time> elements natively using `lang="ko"`.
   * Runs even inside commit rows where commit messages themselves are protected,
   * while still avoiding raw code blocks and extension HUD elements.
   */
  localizeRelativeTime(el) {
    if (!el || el.nodeType !== 1 || el.tagName !== 'RELATIVE-TIME') return false;
    if (typeof el.closest === 'function' && el.closest('pre, code, .markdown-body, .ghko-hud')) {
      return false;
    }
    // Respect editable regions even for relative-time localization.
    if (el.isContentEditable) return false;
    if (typeof el.closest === 'function' && el.closest('[contenteditable]')) return false;
    if (!this.relTimeRecords.has(el)) {
      const prevLang = el.hasAttribute('lang') ? el.getAttribute('lang') : null;
      this.relTimeRecords.set(el, prevLang);
      this.trackedRelTimes.add(el);
    }
    if (el.getAttribute('lang') !== 'ko') {
      el.setAttribute('lang', 'ko');
      return true;
    }
    return false;
  }

  /**
   * Translates a DOM subtree (document.body or a newly added MutationObserver node).
   */
  translateSubtree(root, options = {}) {
    if (!root) return { textCount: 0, attrCount: 0, relTimeCount: 0, elapsedMs: 0 };
    const {
      glossaryMode = 'dev',
      translateUI = true,
      translateRelativeTime = true,
    } = options;

    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    let textCount = 0;
    let attrCount = 0;
    let relTimeCount = 0;

    if (root.nodeType === 3) {
      if (translateUI && this.translateTextNode(root, glossaryMode)) {
        textCount += 1;
      }
    } else if (root.nodeType === 1 || root.nodeType === 9 || root.nodeType === 11) {
      const container = root.nodeType === 9 ? root.body : root;
      if (!container) return { textCount: 0, attrCount: 0, relTimeCount: 0, elapsedMs: 0 };

      // Always localize <relative-time> inside the subtree (including latest-commit rows!)
      if (translateRelativeTime) {
        if (container.tagName === 'RELATIVE-TIME') {
          if (this.localizeRelativeTime(container)) relTimeCount += 1;
        }
        if (typeof container.querySelectorAll === 'function') {
          const rels = container.querySelectorAll('relative-time');
          for (let i = 0; i < rels.length; i += 1) {
            if (this.localizeRelativeTime(rels[i])) relTimeCount += 1;
          }
        }
      }

      // Skip UI text walking if the root element itself is inside a protected zone
      if (container.nodeType === 1 && this.isProtectedElement(container)) {
        if (translateUI && (container.tagName === 'INPUT' || container.tagName === 'TEXTAREA')) {
          attrCount += this.translateElementAttrs(container, glossaryMode);
        }
      } else if (translateUI) {
        // 1. Walk text nodes efficiently with TreeWalker, rejecting protected subtrees early
        const doc = container.ownerDocument || (root.nodeType === 9 ? root : document);
        const walker = doc.createTreeWalker(container, 4 /* NodeFilter.SHOW_TEXT */, {
          acceptNode: (textNode) => {
            const p = textNode.parentElement;
            if (!p) return 2; // FILTER_REJECT
            if (SKIP_TAGS.has(p.tagName)) return 2;
            if (!textNode.nodeValue || !textNode.nodeValue.trim()) return 2;
            if (typeof p.closest === 'function' && p.closest(UI_IGNORE_SELECTOR)) {
              return 2;
            }
            return 1; // FILTER_ACCEPT
          },
        });

        let curr = walker.nextNode();
        while (curr) {
          if (this.translateTextNode(curr, glossaryMode)) {
            textCount += 1;
          }
          curr = walker.nextNode();
        }

        // 2. Translate safe attributes on interactive UI elements
        if (container.nodeType === 1) {
          attrCount += this.translateElementAttrs(container, glossaryMode);
        }
        if (typeof container.querySelectorAll === 'function') {
          const attrEls = container.querySelectorAll('[placeholder], [aria-label], button[title], a[title]');
          for (let i = 0; i < attrEls.length; i += 1) {
            attrCount += this.translateElementAttrs(attrEls[i], glossaryMode);
          }
        }
      }
    }

    this._pruneDetached();
    const elapsedMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
    this.metrics.lastScanMs = Math.round(elapsedMs * 100) / 100;
    this.metrics.scanCount += 1;
    this.metrics.translatedTextNodes = this.trackedTextNodes.size;
    this.metrics.translatedAttrs = this.trackedAttrElements.size;
    this.metrics.localizedRelTimes = this.trackedRelTimes.size;

    return { textCount, attrCount, relTimeCount, elapsedMs };
  }

  /**
   * Restores every translated TextNode, attribute, and <relative-time> back to original English.
   * Respects any fresh React updates made since our translation!
   */
  restoreAll() {
    for (const node of this.trackedTextNodes) {
      const rec = this.textRecords.get(node);
      if (rec && node.isConnected && node.nodeValue === rec.translated) {
        node.nodeValue = rec.original;
      }
      this.textRecords.delete(node);
    }
    this.trackedTextNodes.clear();

    for (const el of this.trackedAttrElements) {
      const map = this.attrRecords.get(el);
      if (map && el.isConnected) {
        for (const [attr, rec] of map.entries()) {
          if (el.getAttribute(attr) === rec.translated) {
            el.setAttribute(attr, rec.original);
          }
        }
      }
      this.attrRecords.delete(el);
    }
    this.trackedAttrElements.clear();

    for (const el of this.trackedRelTimes) {
      const prevLang = this.relTimeRecords.get(el);
      if (el.isConnected) {
        if (prevLang === null || prevLang === undefined) {
          el.removeAttribute('lang');
        } else {
          el.setAttribute('lang', prevLang);
        }
      }
      this.relTimeRecords.delete(el);
    }
    this.trackedRelTimes.clear();

    this.metrics.translatedTextNodes = 0;
    this.metrics.translatedAttrs = 0;
    this.metrics.localizedRelTimes = 0;
  }

  _pruneDetached() {
    if (this.trackedTextNodes.size > 4000) {
      for (const n of this.trackedTextNodes) {
        if (!n.isConnected) this.trackedTextNodes.delete(n);
      }
    }
    if (this.trackedAttrElements.size > 2000) {
      for (const el of this.trackedAttrElements) {
        if (!el.isConnected) this.trackedAttrElements.delete(el);
      }
    }
    if (this.trackedRelTimes.size > 1000) {
      for (const el of this.trackedRelTimes) {
        if (!el.isConnected) this.trackedRelTimes.delete(el);
      }
    }
  }

  getMetrics() {
    return { ...this.metrics };
  }
}
