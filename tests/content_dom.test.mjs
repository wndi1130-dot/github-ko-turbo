import test from 'node:test';
import assert from 'node:assert/strict';
import { DomUiTranslator, isEditableRegion } from '../src/content/dom_translator.js';
import { SmartContentTranslator, isPrivateOrNonPublicPage } from '../src/content/content_translator.js';
import { PageControllerFSM } from '../src/content/page_fsm.js';
import { UI_IGNORE_SELECTOR } from '../src/shared/constants.js';
import { hashTextKey } from '../src/shared/text_guard.js';

/* ------------------------------------------------------------------ */
/* Minimal fake DOM (no jsdom dependency)                              */
/* ------------------------------------------------------------------ */

class FakeText {
  constructor(value) {
    this.nodeType = 3;
    this.nodeValue = value;
    this.isConnected = true;
    this.parentElement = null;
    this.parentNode = null;
  }
  get textContent() {
    return this.nodeValue;
  }
  get nextSibling() {
    const p = this.parentNode;
    if (!p) return null;
    const i = p.childNodes.indexOf(this);
    return i >= 0 ? p.childNodes[i + 1] || null : null;
  }
  remove() {
    const p = this.parentNode;
    if (p) {
      const i = p.childNodes.indexOf(this);
      if (i >= 0) p.childNodes.splice(i, 1);
    }
    this.parentElement = null;
    this.parentNode = null;
  }
  cloneNode() {
    return new FakeText(this.nodeValue);
  }
}

/* ------------------------------------------------------------------ */
/* Minimal CSS selector engine for FakeEl.matches() / closest()        */
/* Supports: tag, #id, .class, [attr], [attr=..], [attr*=..],          */
/* [attr^=..], [attr$=..], [attr~=..], [attr|=..] (+ `i` flag),        */
/* comma-separated lists, descendant (' ') and child ('>') combinators. */
/* ------------------------------------------------------------------ */

function splitSelectorList(selector) {
  const out = [];
  let depth = 0;
  let inQuote = null;
  let cur = '';
  for (const ch of String(selector)) {
    if (inQuote) {
      cur += ch;
      if (ch === inQuote) inQuote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch;
      cur += ch;
      continue;
    }
    if (ch === '[' || ch === '(') depth += 1;
    else if (ch === ']' || ch === ')') depth -= 1;
    if (ch === ',' && depth === 0) {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function parseAttrExpr(inner) {
  const m = /^\s*([\w-]+)\s*(?:([*^$~|]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+))\s*(i|s)?)?\s*$/.exec(
    inner
  );
  if (!m) return { name: String(inner).trim(), op: null, value: '', ci: false };
  const value = m[3] !== undefined ? m[3] : m[4] !== undefined ? m[4] : m[5];
  return { name: m[1], op: m[2] || null, value: value === undefined ? '' : value, ci: m[6] === 'i' };
}

function parseCompoundSelector(sel) {
  const out = { tag: null, ids: [], classes: [], attrs: [] };
  let i = 0;
  const tagMatch = /^([A-Za-z][\w-]*|\*)/.exec(sel);
  if (tagMatch) {
    if (tagMatch[1] !== '*') out.tag = tagMatch[1].toUpperCase();
    i = tagMatch[1].length;
  }
  while (i < sel.length) {
    const ch = sel[i];
    if (ch === '.') {
      const m = /^\.([\w-]+)/.exec(sel.slice(i));
      if (!m) {
        i += 1;
        continue;
      }
      out.classes.push(m[1]);
      i += m[0].length;
    } else if (ch === '#') {
      const m = /^#([\w-]+)/.exec(sel.slice(i));
      if (!m) {
        i += 1;
        continue;
      }
      out.ids.push(m[1]);
      i += m[0].length;
    } else if (ch === '[') {
      let depth = 0;
      let inQuote = null;
      let j = i;
      for (; j < sel.length; j += 1) {
        const c = sel[j];
        if (inQuote) {
          if (c === inQuote) inQuote = null;
        } else if (c === '"' || c === "'") inQuote = c;
        else if (c === '[') depth += 1;
        else if (c === ']') {
          depth -= 1;
          if (depth === 0) break;
        }
      }
      out.attrs.push(parseAttrExpr(sel.slice(i + 1, j)));
      i = j + 1;
    } else if (ch === ':') {
      // Pseudo-classes are not used for element matching here; consume them so the
      // remainder of the compound selector still parses.
      let j = i + 1;
      while (j < sel.length && /[\w-]/.test(sel[j])) j += 1;
      if (sel[j] === '(') {
        let depth = 0;
        let inQuote = null;
        for (; j < sel.length; j += 1) {
          const c = sel[j];
          if (inQuote) {
            if (c === inQuote) inQuote = null;
          } else if (c === '"' || c === "'") inQuote = c;
          else if (c === '(') depth += 1;
          else if (c === ')') {
            depth -= 1;
            if (depth === 0) {
              j += 1;
              break;
            }
          }
        }
      }
      i = j;
    } else {
      i += 1;
    }
  }
  return out;
}

function tokenizeComplexSelector(sel) {
  const parts = [];
  let cur = '';
  let depth = 0;
  let inQuote = null;
  let combinator = null;
  const flush = () => {
    if (cur.trim()) {
      parts.push({ sel: cur.trim(), combinator });
      cur = '';
      combinator = null;
    }
  };
  for (const ch of sel) {
    if (inQuote) {
      cur += ch;
      if (ch === inQuote) inQuote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch;
      cur += ch;
      continue;
    }
    if (ch === '[' || ch === '(') depth += 1;
    else if (ch === ']' || ch === ')') depth -= 1;

    if (depth === 0 && ch === '>') {
      flush();
      combinator = '>';
      continue;
    }
    if (depth === 0 && /\s/.test(ch)) {
      flush();
      if (!cur && parts.length > 0 && combinator === null) combinator = ' ';
      continue;
    }
    cur += ch;
  }
  flush();
  if (parts.length > 1) {
    for (let i = 1; i < parts.length; i += 1) {
      if (!parts[i].combinator) parts[i].combinator = ' ';
    }
  }
  return parts;
}

function attrMatches(el, attr) {
  const raw = el.getAttribute ? el.getAttribute(attr.name) : null;
  if (raw === null || raw === undefined) return false;
  if (!attr.op) return true;
  let actual = String(raw);
  let expected = attr.value;
  if (attr.ci) {
    actual = actual.toLowerCase();
    expected = expected.toLowerCase();
  }
  switch (attr.op) {
    case '=':
      return actual === expected;
    case '*=':
      return expected !== '' && actual.includes(expected);
    case '^=':
      return expected !== '' && actual.startsWith(expected);
    case '$=':
      return expected !== '' && actual.endsWith(expected);
    case '~=':
      return actual.split(/\s+/).includes(expected);
    case '|=':
      return actual === expected || actual.startsWith(`${expected}-`);
    default:
      return false;
  }
}

function compoundMatches(el, compound) {
  if (!el || el.nodeType !== 1) return false;
  const parsed = typeof compound === 'string' ? parseCompoundSelector(compound) : compound;
  if (parsed.tag && String(el.tagName).toUpperCase() !== parsed.tag) return false;
  for (const id of parsed.ids) {
    const elId = el.id !== undefined && el.id !== null ? el.id : el.getAttribute?.('id');
    if (elId !== id) return false;
  }
  if (parsed.classes.length > 0) {
    const classes = new Set(String(el.className || '').split(/\s+/).filter(Boolean));
    for (const cls of parsed.classes) if (!classes.has(cls)) return false;
  }
  for (const attr of parsed.attrs) if (!attrMatches(el, attr)) return false;
  return true;
}

function complexMatches(el, parts) {
  let idx = parts.length - 1;
  let node = el;
  if (!compoundMatches(node, parts[idx].sel)) return false;
  idx -= 1;
  while (idx >= 0) {
    const combinator = parts[idx + 1].combinator || ' ';
    let parent = node.parentElement;
    if (combinator === '>') {
      if (!parent || !compoundMatches(parent, parts[idx].sel)) return false;
      node = parent;
    } else {
      let found = null;
      while (parent) {
        if (compoundMatches(parent, parts[idx].sel)) {
          found = parent;
          break;
        }
        parent = parent.parentElement;
      }
      if (!found) return false;
      node = found;
    }
    idx -= 1;
  }
  return true;
}

function selectorMatches(el, selector) {
  if (!el || el.nodeType !== 1) return false;
  return splitSelectorList(selector).some((complex) =>
    complexMatches(el, tokenizeComplexSelector(complex))
  );
}

function collectDescendants(root, out = []) {
  for (const child of root.childNodes || []) {
    if (child.nodeType === 1) {
      out.push(child);
      collectDescendants(child, out);
    }
  }
  return out;
}

function makeTreeWalker(root, _whatToShow = 4, filter = null) {
  const accept =
    typeof filter === 'function'
      ? filter
      : filter && typeof filter.acceptNode === 'function'
        ? filter.acceptNode.bind(filter)
        : null;
  const nodes = [];
  const visit = (n) => {
    for (const child of n.childNodes || []) {
      if (child.nodeType === 3) {
        let code = 1;
        if (accept) code = accept(child);
        if (code === 1) nodes.push(child);
      } else if (child.nodeType === 1) {
        visit(child);
      }
    }
  };
  visit(root);
  let i = 0;
  return {
    nextNode() {
      return i < nodes.length ? nodes[(i += 1) - 1] : null;
    },
    get currentNode() {
      return i > 0 ? nodes[i - 1] : root;
    },
  };
}

class FakeEl {
  constructor(tag, className = '') {
    this.nodeType = 1;
    this.tagName = tag;
    this.className = className;
    this.childNodes = [];
    this.isConnected = true;
    this.attrs = {};
    this.parentElement = null;
    this.parentNode = null;
  }
  get children() {
    return this.childNodes.filter((c) => c.nodeType === 1);
  }
  get textContent() {
    return this.childNodes.map((c) => c.textContent || '').join('');
  }
  set textContent(v) {
    this._detachAll();
    this.appendChild(new FakeText(v));
  }
  get nextSibling() {
    const p = this.parentNode;
    if (!p) return null;
    const i = p.childNodes.indexOf(this);
    return i >= 0 ? p.childNodes[i + 1] || null : null;
  }
  _detachAll() {
    for (const c of this.childNodes) {
      c.parentElement = null;
      c.parentNode = null;
    }
    this.childNodes = [];
  }
  _adopt(node) {
    // Real appendChild/insertBefore semantics: a node moves out of its previous parent.
    const prev = node.parentNode || node.parentElement;
    if (prev && prev.childNodes) {
      const i = prev.childNodes.indexOf(node);
      if (i >= 0) prev.childNodes.splice(i, 1);
    }
    node.parentElement = this;
    node.parentNode = this;
  }
  appendChild(node) {
    if (node && node.nodeType === 11) {
      const kids = node.childNodes.slice();
      node.childNodes = [];
      for (const k of kids) {
        this._adopt(k);
        this.childNodes.push(k);
      }
      return node;
    }
    this._adopt(node);
    this.childNodes.push(node);
    return node;
  }
  insertBefore(node, ref) {
    if (ref === null || ref === undefined) return this.appendChild(node);
    this._adopt(node);
    const i = this.childNodes.indexOf(ref);
    if (i < 0) this.childNodes.push(node);
    else this.childNodes.splice(i, 0, node);
    return node;
  }
  removeChild(node) {
    const i = this.childNodes.indexOf(node);
    if (i >= 0) this.childNodes.splice(i, 1);
    node.parentElement = null;
    node.parentNode = null;
    return node;
  }
  replaceChildren(...nodes) {
    this._detachAll();
    for (const n of nodes) {
      if (!n) continue;
      if (n.nodeType === 11) {
        const kids = n.childNodes.slice();
        n.childNodes = [];
        for (const k of kids) {
          this._adopt(k);
          this.childNodes.push(k);
        }
      } else {
        this._adopt(n);
        this.childNodes.push(n);
      }
    }
  }
  remove() {
    const p = this.parentNode;
    if (p) {
      const i = p.childNodes.indexOf(this);
      if (i >= 0) p.childNodes.splice(i, 1);
    }
    this.parentElement = null;
    this.parentNode = null;
  }
  setAttribute(k, v) {
    this.attrs[k] = v;
  }
  getAttribute(k) {
    return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
  }
  hasAttribute(k) {
    return Object.prototype.hasOwnProperty.call(this.attrs, k);
  }
  removeAttribute(k) {
    delete this.attrs[k];
  }
  matches(selector) {
    return selectorMatches(this, selector);
  }
  closest(selector) {
    // Walk this -> .parentElement chain, exactly like the real DOM API.
    const selectors = splitSelectorList(selector);
    let node = this;
    while (node && node.nodeType === 1) {
      if (selectors.some((s) => complexMatches(node, tokenizeComplexSelector(s)))) return node;
      node = node.parentElement;
    }
    return null;
  }
  querySelector(selector) {
    const selectors = splitSelectorList(selector);
    for (const child of collectDescendants(this)) {
      if (selectors.some((s) => complexMatches(child, tokenizeComplexSelector(s)))) return child;
    }
    return null;
  }
  querySelectorAll(selector) {
    const selectors = splitSelectorList(selector);
    return collectDescendants(this).filter((child) =>
      selectors.some((s) => complexMatches(child, tokenizeComplexSelector(s)))
    );
  }
  contains(node) {
    if (!node) return false;
    if (node === this) return true;
    let p = node.parentElement || node.parentNode;
    while (p) {
      if (p === this) return true;
      p = p.parentElement || p.parentNode;
    }
    return false;
  }
  get id() {
    return this.getAttribute('id') || '';
  }
  set id(v) {
    this.setAttribute('id', String(v));
  }
  cloneNode(deep = false) {
    const copy = new FakeEl(this.tagName);
    copy.nodeType = this.nodeType;
    copy.attrs = { ...this.attrs };
    if (deep) {
      for (const c of this.childNodes) {
        copy.appendChild(c.cloneNode ? c.cloneNode(true) : c);
      }
    }
    return copy;
  }
}

function withDocumentStub(fn) {
  const original = globalThis.document;
  globalThis.document = {
    createTextNode: (v) => new FakeText(v),
    createElement: (tag) => new FakeEl(String(tag).toUpperCase()),
    createDocumentFragment: () => {
      const frag = new FakeEl('#FRAGMENT');
      frag.nodeType = 11;
      return frag;
    },
  };
  try {
    return fn();
  } finally {
    if (original === undefined) delete globalThis.document;
    else globalThis.document = original;
  }
}

function makeTranslator() {
  const fsm = {
    generation: 1,
    isGenerationCurrent: () => true,
    runGuardedMutation: (fn) => fn(),
  };
  return new SmartContentTranslator(fsm);
}

/* ------------------------------------------------------------------ */
/* DomUiTranslator                                                     */
/* ------------------------------------------------------------------ */

test('DomUiTranslator.isKnownSelfMutation distinguishes our writes from React updates', () => {
  const t = new DomUiTranslator();

  const parent = { nodeType: 1, tagName: 'SPAN', closest: () => null };
  const textNode = { nodeType: 3, nodeValue: 'Star', parentElement: parent, isConnected: true };

  assert.equal(t.isKnownSelfMutation(textNode), false);
  assert.equal(t.translateTextNode(textNode, 'dev'), true);
  assert.equal(textNode.nodeValue, '스타');
  // Our own write -> filtered as self mutation
  assert.equal(t.isKnownSelfMutation(textNode), true);

  // React overwrites with fresh English -> NOT a self mutation
  textNode.nodeValue = 'Starred';
  assert.equal(t.isKnownSelfMutation(textNode), false);

  assert.equal(t.isKnownSelfMutation(null), false);
  const stray = { nodeType: 3, nodeValue: '코드', parentElement: parent, isConnected: true };
  assert.equal(t.isKnownSelfMutation(stray), false);

  // Element attribute records are also recognized
  const btn = new FakeEl('BUTTON');
  btn.setAttribute('title', 'Settings');
  assert.equal(t.translateElementAttrs(btn, 'dev'), 1);
  assert.equal(btn.getAttribute('title'), '설정');
  assert.equal(t.isKnownSelfMutation(btn), true);
  btn.setAttribute('title', 'Closed');
  assert.equal(t.isKnownSelfMutation(btn), false);
});

test('DomUiTranslator protects contenteditable and plaintext-only editable regions', () => {
  const t = new DomUiTranslator();

  const editable = { nodeType: 1, tagName: 'DIV', isContentEditable: true, closest: () => null };
  assert.equal(t.isProtectedElement(editable), true);

  const plaintextOnly = {
    nodeType: 1,
    tagName: 'DIV',
    isContentEditable: false,
    closest: (sel) => (sel === '[contenteditable]' ? {} : null),
  };
  assert.equal(t.isProtectedElement(plaintextOnly), true);

  const textNode = {
    nodeType: 3,
    nodeValue: 'Pull requests',
    parentElement: editable,
    isConnected: true,
  };
  assert.equal(t.translateTextNode(textNode, 'dev'), false);
  assert.equal(textNode.nodeValue, 'Pull requests');

  // A normal non-editable region is still translatable
  const normal = { nodeType: 1, tagName: 'SPAN', isContentEditable: false, closest: () => null };
  assert.equal(t.isProtectedElement(normal), false);
});

test('DomUiTranslator skips ambiguous labels inside username/branch identifiers but translates buttons', () => {
  const t = new DomUiTranslator();

  // 1. Branch name literally called "Star" inside `.branch-name` -> must NOT be translated
  const branchName = { nodeType: 1, tagName: 'SPAN' };
  branchName.closest = (sel) => {
    if (sel === UI_IGNORE_SELECTOR) return null; // simulate a wrapper not in the ignore list
    if (sel.includes('.branch-name')) return branchName;
    return null; // no clear UI context
  };
  const branchText = {
    nodeType: 3,
    nodeValue: 'Star',
    parentElement: branchName,
    isConnected: true,
  };
  assert.equal(t.translateTextNode(branchText, 'dev'), false);
  assert.equal(branchText.nodeValue, 'Star');

  // 2. Same label inside an actual UI button -> translated normally
  const button = { nodeType: 1, tagName: 'BUTTON' };
  button.closest = (sel) => {
    if (sel === UI_IGNORE_SELECTOR) return null;
    if (sel.includes('.branch-name')) return null;
    if (sel.includes('button')) return button;
    return null;
  };
  const buttonText = {
    nodeType: 3,
    nodeValue: 'Star',
    parentElement: button,
    isConnected: true,
  };
  assert.equal(t.translateTextNode(buttonText, 'dev'), true);
  assert.equal(buttonText.nodeValue, '스타');
});

/* ------------------------------------------------------------------ */
/* SmartContentTranslator serialization / slot preservation            */
/* ------------------------------------------------------------------ */

test('SmartContentTranslator preserves nested <strong><code> slots through serialization', () => {
  const t = makeTranslator();

  const strong = new FakeEl('STRONG');
  const code = new FakeEl('CODE');
  code.appendChild(new FakeText('npm i'));
  strong.appendChild(code);
  strong.querySelector = (sel) => (String(sel).includes('code') ? code : null);

  const p = new FakeEl('P');
  p.appendChild(new FakeText('Install '));
  p.appendChild(strong);
  p.appendChild(new FakeText(' then read the docs.'));

  const { text, slots, canReplaceInline } = t._serializeBlockWithSlots(p);
  assert.equal(canReplaceInline, true);
  assert.equal(slots.length, 1);
  assert.equal(slots[0], strong);
  assert.ok(text.includes('[[E0]]'));
  assert.equal(text.replace(/\[\[E\d+\]\]/g, '').replace(/\s+/g, ' ').trim(), 'Install then read the docs.');
});

test('SmartContentTranslator falls back to bilingual when a slot placeholder is stripped', () =>
  withDocumentStub(() => {
    const t = makeTranslator();

    const p = new FakeEl('P');
    const code = new FakeEl('CODE');
    code.appendChild(new FakeText('npm i'));
    const strong = new FakeEl('STRONG');
    strong.appendChild(code);
    p.appendChild(new FakeText('Install '));
    p.appendChild(strong);
    p.appendChild(new FakeText(' then read the docs.'));

    const job = {
      el: p,
      kind: 'markdown',
      gen: 1,
      sourceText: 'Install [[E0]] then read the docs.',
      slots: [strong],
      canReplaceInline: true,
      blockSnapshot: p.textContent,
    };

    // MT dropped [[E0]] -> destructive replacement forbidden
    t._applyTranslatedJob(job, '설치 후 문서를 읽으세요.');

    const rec = t.translatedBlocks.get(p);
    assert.ok(rec, 'block should be recorded');
    assert.equal(rec.mode, 'bilingual');
    // Original live <strong><code> children must remain untouched
    assert.ok(p.childNodes.includes(strong));
    assert.ok(strong.childNodes.includes(code));
    // Bilingual block appended below
    const bi = p.childNodes.find((c) => c.nodeType === 1 && c.className === 'ghko-bilingual-block');
    assert.ok(bi);
    assert.equal(bi.textContent, '설치 후 문서를 읽으세요.');
  }));

test('SmartContentTranslator re-hydrates surviving slots into live elements', () =>
  withDocumentStub(() => {
    const t = makeTranslator();

    const container = new FakeEl('DIV');
    const code = new FakeEl('CODE');
    code.appendChild(new FakeText('npm i'));
    t._fillWithSlots(container, '실행: [[E0]] 후 읽기', [code], false);

    assert.equal(container.childNodes.length, 3);
    assert.equal(container.childNodes[1], code);
    assert.equal(container.childNodes[0].nodeValue, '실행: ');
  }));

test('SmartContentTranslator cleans up pendingElements when _translateTexts returns null', async () => {
  const t = makeTranslator();
  t._translateTexts = async () => null;

  const p = new FakeEl('P');
  p.appendChild(new FakeText('Some English prose here.'));

  const job = {
    el: p,
    kind: 'markdown',
    gen: 1,
    sourceText: 'Some English prose here.',
    priority: 2,
    blockSnapshot: p.textContent,
    slots: [],
    canReplaceInline: false,
  };
  t._markPending(p, 77);
  t.batchQueue.push(job);

  await t._flushBatch();

  assert.equal(t.pendingElements.has(p), false);
  assert.equal(t.metrics.errors, 1);
  assert.equal(t.translatedBlocks.has(p), false);
});

/* ------------------------------------------------------------------ */
/* Privacy gating                                                      */
/* ------------------------------------------------------------------ */

function fakeDoc(meta = [], badges = []) {
  return {
    querySelectorAll(sel) {
      if (sel.includes('octolytics-dimension-repository')) return meta;
      if (sel.includes('visibility')) return badges;
      return [];
    },
  };
}

test('isPrivateOrNonPublicPage blocks non-github.com hosts and private repositories', () => {
  const publicDoc = fakeDoc();
  const gh = { hostname: 'github.com' };
  // Root '/' can be an authenticated dashboard with private feed/PRs -> fail closed unless on public browse routes.
  assert.equal(isPrivateOrNonPublicPage(publicDoc, { hostname: 'github.com', pathname: '/' }), true);
  assert.equal(
    isPrivateOrNonPublicPage(publicDoc, { hostname: 'github.com', pathname: '/explore' }),
    false
  );

  // Explicit repo route with NO public signal -> fail closed (never leak remotely).
  assert.equal(
    isPrivateOrNonPublicPage(publicDoc, { hostname: 'github.com', pathname: '/owner/private-repo' }),
    true
  );
  assert.equal(
    isPrivateOrNonPublicPage(publicDoc, { hostname: 'github.com', pathname: '/owner/repo/issues/1' }),
    true
  );

  // Confirmed public via octolytics meta -> safe even on a repo route.
  const confirmedPublicMeta = fakeDoc([
    {
      getAttribute: (k) =>
        k === 'name' ? 'octolytics-dimension-repository_public' : k === 'content' ? 'true' : null,
    },
  ]);
  assert.equal(
    isPrivateOrNonPublicPage(confirmedPublicMeta, {
      hostname: 'github.com',
      pathname: '/owner/private-repo',
    }),
    false
  );

  // Internal repository meta / badge -> always blocked.
  const internalMeta = fakeDoc([
    {
      getAttribute: (k) =>
        k === 'name' ? 'octolytics-dimension-repository_is_internal' : k === 'content' ? 'true' : null,
    },
  ]);
  assert.equal(isPrivateOrNonPublicPage(internalMeta, gh), true);
  const internalBadge = fakeDoc([], [{ textContent: 'Internal' }]);
  assert.equal(isPrivateOrNonPublicPage(internalBadge, gh), true);

  // GitHub Enterprise / custom host -> never remote
  assert.equal(isPrivateOrNonPublicPage(publicDoc, { hostname: 'github.mycompany.com' }), true);
  assert.equal(isPrivateOrNonPublicPage(publicDoc, { hostname: 'gitlab.com' }), true);

  // octolytics meta says private
  const privateMeta = fakeDoc([
    {
      getAttribute: (k) =>
        k === 'name' ? 'octolytics-dimension-repository_public' : k === 'content' ? 'false' : null,
    },
  ]);
  assert.equal(isPrivateOrNonPublicPage(privateMeta, gh), true);

  const explicitPrivate = fakeDoc([
    {
      getAttribute: (k) =>
        k === 'name' ? 'octolytics-dimension-repository_is_private' : k === 'content' ? 'true' : null,
    },
  ]);
  assert.equal(isPrivateOrNonPublicPage(explicitPrivate, gh), true);

  // Visibility badge
  const privateBadge = fakeDoc([], [{ textContent: 'Private' }]);
  assert.equal(isPrivateOrNonPublicPage(privateBadge, gh), true);

  // Fail closed when location is unknown
  assert.equal(isPrivateOrNonPublicPage(publicDoc, null), true);
});

test('SmartContentTranslator._refreshRemotePolicy honours privacy toggles', () => {
  const t = makeTranslator();
  t.settings = { allowRemoteTranslation: true, allowPrivateRepoRemoteTranslation: false };
  const originalDoc = globalThis.document;
  const originalLoc = globalThis.location;
  globalThis.document = fakeDoc();
  globalThis.location = { hostname: 'github.com', pathname: '/explore' };
  try {
    assert.equal(t._refreshRemotePolicy(), true);

    // Logged-in/root '/' must fail closed unless allowPrivateRepoRemoteTranslation is enabled.
    globalThis.location = { hostname: 'github.com', pathname: '/' };
    assert.equal(t._refreshRemotePolicy(), false);
    globalThis.location = { hostname: 'github.com', pathname: '/explore' };

    t.settings = { allowRemoteTranslation: false, allowPrivateRepoRemoteTranslation: true };
    assert.equal(t._refreshRemotePolicy(), false);

    // Private page without explicit opt-in -> blocked
    globalThis.document = fakeDoc([], [{ textContent: 'Private' }]);
    t.settings = { allowRemoteTranslation: true, allowPrivateRepoRemoteTranslation: false };
    assert.equal(t._refreshRemotePolicy(), false);

    // Private page WITH explicit opt-in -> allowed
    t.settings = { allowRemoteTranslation: true, allowPrivateRepoRemoteTranslation: true };
    assert.equal(t._refreshRemotePolicy(), true);
  } finally {
    if (originalDoc === undefined) delete globalThis.document;
    else globalThis.document = originalDoc;
    if (originalLoc === undefined) delete globalThis.location;
    else globalThis.location = originalLoc;
  }
});

/* ------------------------------------------------------------------ */
/* Slot survival helper                                                */
/* ------------------------------------------------------------------ */

test('SmartContentTranslator._allSlotsSurvived detects dropped, duplicated, and out-of-range slots', () => {
  const t = makeTranslator();
  assert.equal(t._allSlotsSurvived('no slots needed', 0), true);
  assert.equal(t._allSlotsSurvived('[[E0]] and [[E1]]', 2), true);
  assert.equal(t._allSlotsSurvived('[ [ e0 ] ] and [[E1]]', 2), true);
  assert.equal(t._allSlotsSurvived('[[E0]] only', 2), false); // dropped
  assert.equal(t._allSlotsSurvived('[[E0]] [[E0]]', 2), false); // duplicated / missing E1
  assert.equal(t._allSlotsSurvived('[[E0]] [[E5]]', 2), false); // out of range
  assert.equal(t._allSlotsSurvived(null, 1), false);
});

/* ------------------------------------------------------------------ */
/* Round 2 regression cases                                            */
/* ------------------------------------------------------------------ */

function withGlobals(stubs, fn) {
  const originals = new Map();
  for (const [k, v] of Object.entries(stubs)) {
    originals.set(k, Object.prototype.hasOwnProperty.call(globalThis, k) ? globalThis[k] : undefined);
    globalThis[k] = v;
  }
  try {
    return fn();
  } finally {
    for (const [k, orig] of originals.entries()) {
      if (orig === undefined) delete globalThis[k];
      else globalThis[k] = orig;
    }
  }
}

function withBrowserStubs(loc, fn) {
  return withGlobals(
    {
      location: loc,
      document: {
        createTextNode: (v) => new FakeText(v),
        createElement: (tag) => new FakeEl(String(tag).toUpperCase()),
        createDocumentFragment: () => {
          const frag = new FakeEl('#FRAGMENT');
          frag.nodeType = 11;
          return frag;
        },
      },
    },
    fn
  );
}

test('R-01: _queueMarkdownBlock enriches blockSnapshot and applies local heading dictionary', () =>
  withBrowserStubs({ hostname: 'github.com', pathname: '/owner/repo', href: 'https://github.com/owner/repo' }, () => {
    const t = makeTranslator();
    const h2 = new FakeEl('H2');
    h2.appendChild(new FakeText('Documentation'));

    // Capture the enriched job so we can prove blockSnapshot was populated BEFORE apply.
    let captured = null;
    const originEnrich = t._enrichJob.bind(t);
    t._enrichJob = (job) => {
      captured = originEnrich(job);
      return captured;
    };

    t._queueMarkdownBlock(h2, 1);

    assert.ok(captured, 'a job must be enriched for the heading');
    assert.equal(captured.blockSnapshot, 'Documentation');
    assert.equal(captured.sourceText, 'Documentation');
    assert.deepEqual(captured.slots, []);

    const rec = t.translatedBlocks.get(h2);
    assert.ok(rec, 'heading should be recorded as translated');
    assert.equal(rec.mode, 'replace');
    assert.equal(h2.textContent, '문서');
    assert.equal(h2.getAttribute('data-ghko-translated'), '1');
  }));

test('P1-02: adjacent nested slots restore into their wrapper in original order', () =>
  withBrowserStubs({ hostname: 'github.com', pathname: '/owner/repo', href: 'https://github.com/owner/repo' }, () => {
    const t = makeTranslator();

    // <p>Install <span><code>npm i</code><a href="/docs">docs</a></span> now.</p>
    const code = new FakeEl('CODE');
    code.appendChild(new FakeText('npm i'));
    const link = new FakeEl('A');
    link.setAttribute('href', '/docs');
    link.appendChild(new FakeText('docs'));
    const span = new FakeEl('SPAN');
    span.appendChild(code);
    span.appendChild(link);

    const p = new FakeEl('P');
    p.appendChild(new FakeText('Install '));
    p.appendChild(span);
    p.appendChild(new FakeText(' now.'));

    const { text, slots, canReplaceInline } = t._serializeBlockWithSlots(p);
    assert.equal(canReplaceInline, true);
    assert.equal(slots.length, 2);
    assert.equal(slots[0], code);
    assert.equal(slots[1], link);
    assert.ok(text.includes('[[E0]]') && text.includes('[[E1]]'));

    const job = t._enrichJob({
      el: p,
      kind: 'markdown',
      sourceText: text,
      slots,
      canReplaceInline,
      gen: 1,
      priority: 1,
    });

    t._applyTranslatedJob(job, '설치 [[E0]] [[E1]] 완료');

    // Destructive replace detached BOTH slots from the span and dropped the empty wrapper.
    assert.equal(span.childNodes.length, 0);
    assert.ok(!p.childNodes.includes(span));
    assert.ok(p.childNodes.includes(code));
    assert.ok(p.childNodes.includes(link));
    assert.equal(t.translatedBlocks.get(p).mode, 'replace');

    // restoreAll must put BOTH nodes back inside the span, in original order.
    t.restoreAll();

    assert.ok(p.childNodes.includes(span), 'span wrapper must be restored into <p>');
    assert.equal(span.childNodes.length, 2);
    assert.equal(span.childNodes[0], code);
    assert.equal(span.childNodes[1], link);
    assert.equal(span.childNodes[0].textContent, 'npm i');
    assert.equal(span.childNodes[1].textContent, 'docs');
    assert.equal(p.textContent, 'Install npm idocs now.');
    assert.equal(t.translatedBlocks.size, 0);
    assert.equal(p.hasAttribute('data-ghko-translated'), false);
  }));

test('R-02: stale generation failure never clears a newer generation pending token', () => {
  const t = makeTranslator();
  const el = new FakeEl('P');

  // Old generation job marks the element, then a newer job re-marks the same element.
  t._markPending(el, 10);
  t._markPending(el, 20);
  assert.equal(t.pendingElements.get(el), 20);

  // The stale old-generation job fails / is dropped -> must NOT delete token 20.
  t._dropPending([{ el, jobToken: 10 }]);
  assert.equal(t.pendingElements.get(el), 20);

  // Direct stale clear is also a no-op.
  t._clearPending(el, 10);
  assert.equal(t.pendingElements.get(el), 20);

  // Only the owning generation may clear it.
  t._clearPending(el, 20);
  assert.equal(t.pendingElements.has(el), false);
});

test('N-01 + P2-02: input/textarea placeholders translate safely while contenteditable aborts mid-flight', () => {
  assert.equal(isEditableRegion(new FakeEl('DIV')), false);
  assert.equal(isEditableRegion(new FakeEl('INPUT')), true);
  assert.equal(isEditableRegion(new FakeEl('TEXTAREA')), true);

  withBrowserStubs({ hostname: 'github.com', pathname: '/owner/repo', href: 'https://github.com/owner/repo' }, () => {
    const t = makeTranslator();
    const form = new FakeEl('FORM');
    const input = new FakeEl('INPUT');
    input.setAttribute('placeholder', 'Search issues');
    form.appendChild(input);

    const attrJob = t._enrichJob({
      el: input,
      kind: 'attr',
      attrName: 'placeholder',
      rawOriginal: 'Search issues',
      sourceText: 'Search issues',
      gen: 1,
      priority: 1,
    });
    assert.equal(t._isJobStale(attrJob), false);
    t._applyTranslatedJob(attrJob, '이슈 검색');
    assert.equal(input.getAttribute('placeholder'), '이슈 검색');

    // Placeholder re-queued after form turns [contenteditable] aborts safely
    const attrJob2 = t._enrichJob({
      el: input,
      kind: 'attr',
      attrName: 'placeholder',
      rawOriginal: '이슈 검색',
      sourceText: 'Search issues 2',
      gen: 1,
      priority: 1,
    });
    form.setAttribute('contenteditable', 'true');
    assert.equal(t._isJobStale(attrJob2), true);

    // P2-02: TextNode job whose parentElement becomes [contenteditable] mid-flight MUST abort
    const box = new FakeEl('DIV');
    const span = new FakeEl('SPAN');
    const tn = new FakeText('Submit Issue');
    span.appendChild(tn);
    box.appendChild(span);
    const textJob = t._enrichJob({
      el: tn,
      textNode: tn,
      kind: 'textnode',
      rawOriginal: 'Submit Issue',
      sourceText: 'Submit Issue',
      gen: 1,
      priority: 1,
    });
    assert.equal(t._isJobStale(textJob), false);
    box.setAttribute('contenteditable', 'true');
    assert.equal(t._isJobStale(textJob), true);
    t._applyTranslatedJob(textJob, '이슈 제출');
    assert.equal(tn.nodeValue, 'Submit Issue');
  });
});

test('P1-01 + R-04: stray Public badge outside repo header fails closed and URL switch aborts _flushBatch', async () => {
  const strayBadge = new FakeEl('SPAN');
  strayBadge.className = 'Label--secondary';
  strayBadge.textContent = 'Public';
  const outsideWrapper = new FakeEl('DIV');
  outsideWrapper.appendChild(strayBadge);

  const strayDoc = {
    querySelectorAll(sel) {
      if (sel.includes('Label--secondary')) return [strayBadge];
      return [];
    },
  };
  assert.equal(
    isPrivateOrNonPublicPage(strayDoc, { hostname: 'github.com', pathname: '/owner/repo' }),
    true
  );

  const header = new FakeEl('DIV');
  header.id = 'repository-container-header';
  const headerBadge = new FakeEl('SPAN');
  headerBadge.className = 'Label--secondary';
  headerBadge.textContent = 'Public';
  header.appendChild(headerBadge);
  const headerDoc = {
    querySelectorAll(sel) {
      if (sel.includes('Label--secondary')) return [headerBadge];
      return [];
    },
  };
  assert.equal(
    isPrivateOrNonPublicPage(headerDoc, { hostname: 'github.com', pathname: '/owner/repo' }),
    false
  );

  // R-04: _flushBatch drops jobs captured before a location.href switch without calling translator
  const loc = { hostname: 'github.com', pathname: '/owner/repo-a', href: 'https://github.com/owner/repo-a' };
  const docStub = {
    createTextNode: (v) => new FakeText(v),
    createElement: (tag) => new FakeEl(String(tag).toUpperCase()),
    createDocumentFragment: () => new FakeEl('#FRAGMENT'),
    querySelectorAll: () => [],
  };
  const origLoc = Object.prototype.hasOwnProperty.call(globalThis, 'location') ? globalThis.location : undefined;
  const origDoc = Object.prototype.hasOwnProperty.call(globalThis, 'document') ? globalThis.document : undefined;
  globalThis.location = loc;
  globalThis.document = docStub;
  try {
    const t = makeTranslator();
    let calls = 0;
    t._translateTexts = async () => {
      calls += 1;
      return [{ ok: true, text: '번역됨', source: 'remote' }];
    };
    const p = new FakeEl('P');
    p.appendChild(new FakeText('First repo paragraph.'));
    const job = t._enrichJob({
      el: p,
      kind: 'markdown',
      sourceText: 'First repo paragraph.',
      slots: [],
      canReplaceInline: true,
      gen: 1,
      priority: 2,
    });
    t._markPending(p, job.jobToken);
    t.batchQueue.push(job);
    loc.href = 'https://github.com/owner/repo-b';
    await t._flushBatch();
    assert.equal(calls, 0);
    assert.equal(t.pendingElements.has(p), false);

    // Explicit boundary guard right before _translateTexts() stops URL switch mid-flush
    loc.href = 'https://github.com/owner/repo-a';
    const p2 = new FakeEl('P');
    p2.appendChild(new FakeText('Second paragraph.'));
    const job2 = t._enrichJob({
      el: p2,
      kind: 'markdown',
      sourceText: 'Second paragraph.',
      slots: [],
      canReplaceInline: true,
      gen: 1,
      priority: 2,
    });
    t._markPending(p2, job2.jobToken);
    t.batchQueue.push(job2);
    const origIsStale = t._isJobStale.bind(t);
    t._isJobStale = (j) => {
      const res = origIsStale(j);
      loc.href = 'https://github.com/owner/repo-c';
      return res;
    };
    await t._flushBatch();
    assert.equal(calls, 0);
    assert.equal(t.pendingElements.has(p2), false);
  } finally {
    if (origLoc === undefined) delete globalThis.location;
    else globalThis.location = origLoc;
    if (origDoc === undefined) delete globalThis.document;
    else globalThis.document = origDoc;
  }
});

test('P1-03 + R-01 + R-05: live slot swap invalidates job/restore, non-inline H2 queues, and probeSeq shields new translator', async () => {
  const originals = {
    location: globalThis.location,
    document: globalThis.document,
  };
  globalThis.location = { hostname: 'github.com', pathname: '/owner/repo', href: 'https://github.com/owner/repo' };
  globalThis.document = {
    createTextNode: (v) => new FakeText(v),
    createElement: (tag) => new FakeEl(String(tag).toUpperCase()),
    createDocumentFragment: () => {
      const frag = new FakeEl('#FRAGMENT');
      frag.nodeType = 11;
      return frag;
    },
  };
  const t = makeTranslator();
  try {
    // P1-03: React swaps <a href="/old"> -> <a href="/new"> with identical text
    const p = new FakeEl('P');
    const link = new FakeEl('A');
    link.setAttribute('href', '/old');
    link.appendChild(new FakeText('docs'));
    p.appendChild(new FakeText('Read '));
    p.appendChild(link);

    const { text, slots, canReplaceInline } = t._serializeBlockWithSlots(p);
    const job = t._enrichJob({
      el: p,
      kind: 'markdown',
      sourceText: text,
      slots,
      canReplaceInline,
      gen: 1,
      priority: 2,
    });
    assert.equal(t._isJobStale(job), false);
    link.setAttribute('href', '/new');
    assert.equal(t._isJobStale(job), true);

    // P1-03 nested atomic wrapper: <strong><a href="/old"> -> <a href="/new">
    const nestedWrap = new FakeEl('P');
    const strong = new FakeEl('STRONG');
    const nestedLink = new FakeEl('A');
    nestedLink.setAttribute('href', '/nested-old');
    nestedLink.appendChild(new FakeText('docs'));
    strong.appendChild(nestedLink);
    nestedWrap.appendChild(new FakeText('Read '));
    nestedWrap.appendChild(strong);
    const nestedSer = t._serializeBlockWithSlots(nestedWrap);
    const nestedJob = t._enrichJob({
      el: nestedWrap,
      kind: 'markdown',
      sourceText: nestedSer.text,
      slots: nestedSer.slots,
      canReplaceInline: nestedSer.canReplaceInline,
      gen: 1,
      priority: 2,
    });
    assert.equal(t._isJobStale(nestedJob), false);
    nestedLink.setAttribute('href', '/nested-new');
    assert.equal(t._isJobStale(nestedJob), true);
    const oldSig = 'STRONG>[A|href=/nested-old]';
    nestedWrap.setAttribute('data-ghko-translated', '1');
    t._restoreSingleElement(nestedWrap, {
      mode: 'replace',
      originalNodes: [new FakeText('orig')],
      translatedSnapshot: nestedWrap.textContent,
      translatedStructure: {
        childCount: nestedWrap.childNodes.length,
        slotSignatures: [oldSig],
        textContent: nestedWrap.textContent,
      },
    });
    assert.ok(nestedWrap.childNodes.includes(strong), 'nested wrapper link swap must block stale restore');

    // _restoreSingleElement guard catches identical-text slot href swap even on Korean prose
    // (same childCount=2 and same textContent, only slot href changed!)
    const wrap = new FakeEl('P');
    wrap.appendChild(new FakeText('참고 '));
    const swappedHref = new FakeEl('A');
    swappedHref.setAttribute('href', '/new-url');
    swappedHref.appendChild(new FakeText('문서'));
    wrap.appendChild(swappedHref);
    const snapText = wrap.textContent;
    t._restoreSingleElement(wrap, {
      mode: 'replace',
      originalNodes: [new FakeText('old')],
      translatedSnapshot: snapText,
      translatedStructure: { childCount: 2, slotSignatures: ['A|href=/old-url'], textContent: snapText },
    });
    assert.ok(wrap.childNodes.includes(swappedHref), 'swapped link with same childCount and Korean text must not be overwritten');

    // R-01: heading ("Documentation" IS in heading dict) containing oversized nested <strong><a/></strong>
    // (> MAX_ATOMIC_WRAPPER_TEXT = 200 -> canReplaceInline === false) skips local inline overwrite
    const h2 = new FakeEl('H2');
    const bigWrap = new FakeEl('STRONG');
    const bigLink = new FakeEl('A');
    bigLink.setAttribute('href', '#doc');
    bigLink.appendChild(new FakeText('Read complete installation guide and troubleshooting reference manual '.repeat(4)));
    bigWrap.appendChild(bigLink);
    h2.appendChild(bigWrap);
    h2.appendChild(new FakeText(' Documentation'));
    t._queueMarkdownBlock(h2, 1);
    assert.equal(t.translatedBlocks.has(h2), false);
    assert.ok(t.batchQueue.some((q) => q.el === h2 && q.canReplaceInline === false));
    if (t.batchTimer) {
      clearTimeout(t.batchTimer);
      t.batchTimer = null;
    }

    // R-05: stale failing translator must not clear newer probe translator
    const oldTrans = { translate: async () => { throw new Error('old failed'); } };
    const newTrans = { translate: async () => '새 번역' };
    t.settings = { preferOnDeviceTranslator: true, allowRemoteTranslation: false };
    t.onDeviceTranslator = oldTrans;
    const oldSeq = t.probeSeq;
    let bumpedNew = false;
    t._refreshRemotePolicy = () => false;
    oldTrans.translate = async () => {
      t.probeSeq = oldSeq + 1;
      t.onDeviceTranslator = newTrans;
      bumpedNew = true;
      throw new Error('stale fail');
    };
    await t._translateTexts(['hello'], { gen: 1, url: 'https://github.com/owner/repo' });
    assert.equal(bumpedNew, true);
    assert.equal(t.onDeviceTranslator, newTrans);
  } finally {
    if (t.batchTimer) {
      clearTimeout(t.batchTimer);
      t.batchTimer = null;
    }
    if (originals.location === undefined) delete globalThis.location;
    else globalThis.location = originals.location;
    if (originals.document === undefined) delete globalThis.document;
    else globalThis.document = originals.document;
  }
});

test('P1-04 + P1-08: cache hit clears pending token, _restoreSection prunes queue/epoch, and invalidateElement enables re-translate', () =>
  withBrowserStubs({ hostname: 'github.com', pathname: '/owner/repo', href: 'https://github.com/owner/repo' }, () => {
    const t = makeTranslator();
    const md = new FakeEl('DIV');
    md.className = 'markdown-body';
    const p = new FakeEl('P');
    p.appendChild(new FakeText('Cached paragraph'));
    md.appendChild(p);

    // Cache hit still releases pending token even if _applyTranslatedJob throws
    const key = hashTextKey('Cached paragraph');
    t.localMemoryCache.set(key, '캐시된 문단');
    const origApply = t._applyTranslatedJob.bind(t);
    t._applyTranslatedJob = () => { throw new Error('dom boom'); };
    assert.throws(
      () => t._enqueueJob({ el: p, kind: 'markdown', sourceText: 'Cached paragraph', slots: [], gen: 1, priority: 2 }),
      /dom boom/
    );
    assert.equal(t.pendingElements.has(p), false);
    t._applyTranslatedJob = origApply;

    // _restoreSection bumps epoch & purges queued/pending items inside md
    t._enqueueJob({ el: p, kind: 'markdown', sourceText: 'Uncached item', slots: [], gen: 1, priority: 2 });
    assert.equal(t.batchQueue.length, 1);
    const epochBefore = t._getSectionEpoch(md);
    t._restoreSection(md);
    assert.equal(t._getSectionEpoch(md), epochBefore + 1);
    assert.equal(t.batchQueue.length, 0);
    assert.equal(t.pendingElements.has(p), false);

    // R-07 + P1-08: isKnownSelfMutation matches our own replace/bilingual writes (surviving async
    // MutationObserver delivery), but rejects React text edits OR identical-text link swaps
    const selfBlock = new FakeEl('P');
    const selfLink = new FakeEl('A');
    selfLink.setAttribute('href', '/self-old');
    selfLink.appendChild(new FakeText('docs'));
    selfBlock.appendChild(new FakeText('Read the complete installation guide in '));
    selfBlock.appendChild(selfLink);
    const ser = t._serializeBlockWithSlots(selfBlock);
    assert.equal(ser.canReplaceInline, true);
    assert.equal(ser.slots.length, 1);
    const selfJob = t._enrichJob({
      el: selfBlock,
      kind: 'markdown',
      sourceText: ser.text,
      slots: ser.slots,
      canReplaceInline: true,
      gen: 1,
      priority: 2,
    });
    t._applyTranslatedJob(selfJob, '자세한 설치 가이드를 [[E0]] 에서 읽으세요');
    assert.equal(t.isKnownSelfMutation(selfBlock), true);
    selfLink.setAttribute('href', '/react-new');
    assert.equal(t.isKnownSelfMutation(selfBlock), false);

    // P1-08 bilingual mode: identical-text link swap inside bilingual block must return false
    const biBlock = new FakeEl('P');
    const biSpan = new FakeEl('SPAN');
    const biLink = new FakeEl('A');
    biLink.setAttribute('href', '/bi-old');
    biLink.appendChild(new FakeText('guide'));
    biSpan.appendChild(biLink);
    biBlock.appendChild(new FakeText('Read '));
    biBlock.appendChild(biSpan);
    const biJob = {
      el: biBlock,
      kind: 'markdown',
      sourceText: biBlock.textContent,
      slots: [biLink],
      canReplaceInline: false,
      gen: 1,
      priority: 2,
      blockSnapshot: biBlock.textContent,
    };
    t._applyTranslatedJob(biJob, '이중언어 번역 [[E0]]');
    const biRec = t.translatedBlocks.get(biBlock);
    assert.equal(biRec?.mode, 'bilingual');
    assert.equal(t.isKnownSelfMutation(biBlock), true);
    biLink.setAttribute('href', '/bi-new');
    assert.equal(t.isKnownSelfMutation(biBlock), false);

    // invalidateElement drops record & data-ghko-translated attribute
    p.setAttribute('data-ghko-translated', '1');
    t.translatedBlocks.set(p, { mode: 'replace' });
    assert.equal(t.invalidateElement(p), true);
    assert.equal(t.translatedBlocks.has(p), false);
    assert.equal(p.hasAttribute('data-ghko-translated'), false);

    // P1-08 (R6): >200-char formatting wrapper with nested link is STILL captured in
    // rawSlotSignatures / translatedStructure so both in-flight & bilingual self-mutation detect swaps.
    const bigBlock = new FakeEl('P');
    const bigStrong = new FakeEl('STRONG');
    const bigLink = new FakeEl('A');
    bigLink.setAttribute('href', '/big-old');
    bigLink.appendChild(new FakeText('Reference Link'));
    bigStrong.appendChild(new FakeText('A'.repeat(220) + ' '));
    bigStrong.appendChild(bigLink);
    bigBlock.appendChild(bigStrong);
    const bigJob = t._enrichJob({
      el: bigBlock,
      kind: 'markdown',
      sourceText: bigBlock.textContent,
      slots: [],
      canReplaceInline: false,
      gen: 1,
      priority: 2,
    });
    assert.ok(Array.isArray(bigJob.rawSlotSignatures));
    assert.ok(bigJob.rawSlotSignatures.some((s) => s.includes('href=/big-old')));
    bigLink.setAttribute('href', '/big-inflight');
    assert.equal(t._isJobStale(bigJob, true), true);
    bigLink.setAttribute('href', '/big-old');
    assert.equal(t._isJobStale(bigJob, true), false);
    t._applyTranslatedJob(bigJob, '긴 래퍼 문단 번역');
    assert.equal(t.translatedBlocks.get(bigBlock)?.mode, 'bilingual');
    assert.equal(t.isKnownSelfMutation(bigBlock), true);
    bigLink.setAttribute('href', '/big-new');
    assert.equal(t.isKnownSelfMutation(bigBlock), false);
    // Bilingual attribute-only change cannot reuse replace-only refresh -> must fall back to invalidation.
    assert.equal(t.refreshAttributeStructure(bigBlock), false);

    // P1-08 (R6): replace-mode attribute-only update preserves originalNodes for Alt+K restore
    // while updating slotSignatures, yet still rejects swapped slot DOM elements.
    const repBlock = new FakeEl('P');
    const repLink = new FakeEl('A');
    repLink.setAttribute('href', '/rep-old');
    repLink.appendChild(new FakeText('guide'));
    repBlock.appendChild(new FakeText('Read the '));
    repBlock.appendChild(repLink);
    repBlock.appendChild(new FakeText(' carefully.'));
    const repSer = t._serializeBlockWithSlots(repBlock);
    const repJob = t._enrichJob({
      el: repBlock,
      kind: 'markdown',
      sourceText: repSer.text,
      slots: repSer.slots,
      canReplaceInline: repSer.canReplaceInline,
      gen: 1,
      priority: 2,
    });
    t._applyTranslatedJob(repJob, '[[E0]] 를 주의 깊게 읽으세요.');
    assert.equal(t.translatedBlocks.get(repBlock)?.mode, 'replace');
    repLink.setAttribute('href', '/rep-new');
    assert.equal(t.refreshAttributeStructure(repBlock), true);
    assert.equal(repBlock.getAttribute('data-ghko-translated'), '1');
    assert.equal(t.isKnownSelfMutation(repBlock), true);
    // Swapping the DOM slot node instead of updating attribute in place refuses preservation.
    const swappedLink = new FakeEl('A');
    swappedLink.setAttribute('href', '/rep-swapped');
    swappedLink.appendChild(new FakeText('guide'));
    repBlock.replaceChildren(swappedLink, new FakeText(' 를 주의 깊게 읽으세요.'));
    assert.equal(t.refreshAttributeStructure(repBlock), false);

    // P1-08 (R7 Defect B-1): Identical-signature clone node replacement MUST STILL fail
    // _structureStillMatches & isKnownSelfMutation & refuse overwriting during restoreAll!
    const cloneLink = new FakeEl('A');
    cloneLink.setAttribute('href', '/rep-new');
    cloneLink.appendChild(new FakeText('guide'));
    repBlock.replaceChildren(cloneLink, new FakeText(' 를 주의 깊게 읽으세요.'));
    assert.equal(t.isKnownSelfMutation(repBlock), false);
    assert.equal(t.refreshAttributeStructure(repBlock), false);
    t.restoreAll();
    assert.equal(repBlock.childNodes[0], cloneLink, 'restoreAll must NOT clobber identical-signature React replacement');

    // P1-08 (R7 Defect B-2 + R8): Self slot-detach/replaceChildren childList batch + simultaneous href
    // attr change preserves originalNodes, rejects identical-text TextNode swaps in refreshAttributeStructure,
    // and supports observer-free restoreAll() after protected href updates.
    const combBlock = new FakeEl('P');
    const combLink = new FakeEl('A');
    combLink.setAttribute('href', '/comb-old');
    combLink.appendChild(new FakeText('docs'));
    const combOrigLead = new FakeText('See ');
    const combOrigTail = new FakeText(' now.');
    combBlock.appendChild(combOrigLead);
    combBlock.appendChild(combLink);
    combBlock.appendChild(combOrigTail);
    const combSer = t._serializeBlockWithSlots(combBlock);
    const combJob = t._enrichJob({
      el: combBlock,
      kind: 'markdown',
      sourceText: combSer.text,
      slots: combSer.slots,
      canReplaceInline: combSer.canReplaceInline,
      gen: t.fsm.generation,
      priority: 2,
    });
    t._applyTranslatedJob(combJob, '[[E0]] 참고');
    assert.equal(t.translatedBlocks.get(combBlock)?.mode, 'replace');
    // Real browser MutationObserver sequence: _fillWithSlots moves combLink into fragment first
    // (removedNodes: [combLink]), then replaceChildren removes remaining original direct children and
    // inserts translated children, then href updates in place.
    const slotMoveRec = { addedNodes: [], removedNodes: [combLink] };
    const replaceRec = {
      addedNodes: Array.from(combBlock.childNodes),
      removedNodes: [combOrigLead, combOrigTail],
    };
    combLink.setAttribute('href', '/comb-new');
    assert.equal(t.isKnownSelfChildList(combBlock, slotMoveRec), true);
    assert.equal(t.isKnownSelfChildList(combBlock, replaceRec), true);
    assert.equal(t.refreshAttributeStructure(combBlock), true);
    assert.equal(combBlock.getAttribute('data-ghko-translated'), '1');
    // External node added or removed is rejected cleanly even if attributes also changed.
    const foreignNode = new FakeEl('SPAN');
    assert.equal(t.isKnownSelfChildList(combBlock, { addedNodes: [foreignNode], removedNodes: [] }), false);
    assert.equal(t.isKnownSelfChildList(combBlock, { addedNodes: [], removedNodes: [foreignNode] }), false);
    // Swapping a direct TextNode with an identical-text clone MUST fail BOTH _structureStillMatches
    // and refreshAttributeStructure (unified childNodesSnapshot identity check).
    const cloneTextBlock = new FakeEl('P');
    const ctLink = new FakeEl('A');
    ctLink.setAttribute('href', '/ct-old');
    ctLink.appendChild(new FakeText('ref'));
    cloneTextBlock.appendChild(new FakeText('Read '));
    cloneTextBlock.appendChild(ctLink);
    cloneTextBlock.appendChild(new FakeText(' guide.'));
    const ctSer = t._serializeBlockWithSlots(cloneTextBlock);
    t._applyTranslatedJob(
      t._enrichJob({
        el: cloneTextBlock,
        kind: 'markdown',
        sourceText: ctSer.text,
        slots: ctSer.slots,
        canReplaceInline: ctSer.canReplaceInline,
        gen: t.fsm.generation,
        priority: 2,
      }),
      '[[E0]] 안내'
    );
    const clonedTxt = new FakeText(' 안내');
    cloneTextBlock.replaceChildren(ctLink, clonedTxt);
    assert.equal(t.isKnownSelfMutation(cloneTextBlock), false);
    assert.equal(t.refreshAttributeStructure(cloneTextBlock), false);
    // Nested wrapper slot detach: moving <a> out of <span> into fragment marks span's removal record self-owned.
    const nestParent = new FakeEl('P');
    const nestSpan = new FakeEl('SPAN');
    const nestLink = new FakeEl('A');
    nestLink.setAttribute('href', '/nest-old');
    nestLink.appendChild(new FakeText('nested'));
    nestSpan.appendChild(new FakeText('bold '));
    nestSpan.appendChild(nestLink);
    nestParent.appendChild(new FakeText('Open '));
    nestParent.appendChild(nestSpan);
    nestParent.appendChild(new FakeText(' page.'));
    const nSer = t._serializeBlockWithSlots(nestParent);
    t._applyTranslatedJob(
      t._enrichJob({
        el: nestParent,
        kind: 'markdown',
        sourceText: nSer.text,
        slots: nSer.slots,
        canReplaceInline: nSer.canReplaceInline,
        gen: t.fsm.generation,
        priority: 2,
      }),
      '[[E0]] 열기'
    );
    assert.equal(t.isKnownSelfChildList(nestSpan, { addedNodes: [], removedNodes: [nestLink] }), true);
    assert.equal(t.isKnownSelfChildList(nestSpan, { addedNodes: [], removedNodes: [foreignNode] }), false);
    // R8: href change immediately followed by restoreAll() WITHOUT observer/refreshAttributeStructure
    // still restores English text cleanly while keeping the new href!
    combLink.setAttribute('href', '/comb-before-observer');
    t.restoreAll();
    assert.equal(combBlock.textContent, 'See docs now.');
    assert.equal(combLink.getAttribute('href'), '/comb-before-observer');
    assert.equal(nestParent.textContent, 'Open bold nested page.');

    // Original repBlock restore flow with same DOM slot node still restores cleanly:
    const rep2Block = new FakeEl('P');
    const rep2Link = new FakeEl('A');
    rep2Link.setAttribute('href', '/rep2-old');
    rep2Link.appendChild(new FakeText('manual'));
    rep2Block.appendChild(new FakeText('Read the '));
    rep2Block.appendChild(rep2Link);
    const rep2Ser = t._serializeBlockWithSlots(rep2Block);
    const rep2Job = t._enrichJob({
      el: rep2Block,
      kind: 'markdown',
      sourceText: rep2Ser.text,
      slots: rep2Ser.slots,
      canReplaceInline: rep2Ser.canReplaceInline,
      gen: t.fsm.generation,
      priority: 2,
    });
    t._applyTranslatedJob(rep2Job, '[[E0]] 읽으세요.');
    rep2Link.setAttribute('href', '/rep2-new');
    assert.equal(t.refreshAttributeStructure(rep2Block), true);
    t.restoreAll();
    assert.equal(rep2Block.textContent, 'Read the manual');
    assert.equal(rep2Link.getAttribute('href'), '/rep2-new');
    if (t.batchTimer) {
      clearTimeout(t.batchTimer);
      t.batchTimer = null;
    }
  }));
