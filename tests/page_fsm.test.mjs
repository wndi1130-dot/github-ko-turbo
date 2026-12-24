import test from 'node:test';
import assert from 'node:assert/strict';
import { PageControllerFSM, PAGE_STATE } from '../src/content/page_fsm.js';
import { DomUiTranslator } from '../src/content/dom_translator.js';
import { isTranslatableUiSentence } from '../src/content/content_translator.js';

test('PageControllerFSM enforces generation monotonicity, idempotency, and clean destroy', () => {
  const events = [];
  const fsm = new PageControllerFSM({
    onActivate: (gen, url, reason) => events.push(['activate', gen, url, reason]),
    onRouteActivated: (gen, url) => events.push(['route', gen, url]),
    onPause: (gen) => events.push(['pause', gen]),
    onRetranslate: (gen, reason) => events.push(['retranslate', gen, reason]),
    onDestroy: (gen) => events.push(['destroy', gen]),
  });

  assert.equal(fsm.state, PAGE_STATE.IDLE);
  const g1 = fsm.start('https://github.com/facebook/react', true);
  assert.equal(fsm.state, PAGE_STATE.ACTIVE);
  assert.equal(fsm.isGenerationCurrent(g1), true);

  // Idempotent double start on same URL must NOT bump generation!
  const g1Dup = fsm.start('https://github.com/facebook/react', true);
  assert.equal(g1Dup, g1);

  // Route change bumps generation and invalidates g1
  assert.equal(fsm.onRouteChange('https://github.com/facebook/react/issues'), true);
  const g2 = fsm.generation;
  assert.ok(g2 > g1);
  assert.equal(fsm.isGenerationCurrent(g1), false);
  assert.equal(fsm.isGenerationCurrent(g2), true);

  // Duplicate route change to same URL is a no-op
  assert.equal(fsm.onRouteChange('https://github.com/facebook/react/issues'), false);
  assert.equal(fsm.generation, g2);

  // Pause invalidates active generation
  fsm.pause();
  assert.equal(fsm.state, PAGE_STATE.PAUSED);
  assert.equal(fsm.isGenerationCurrent(g2), false);

  // Retranslate while paused is a no-op
  const gPaused = fsm.generation;
  fsm.retranslate('noop');
  assert.equal(fsm.generation, gPaused);

  // Resume returns to ACTIVE with a new generation
  fsm.resume();
  assert.equal(fsm.state, PAGE_STATE.ACTIVE);
  assert.ok(fsm.generation > gPaused);

  // Guarded mutation re-entrancy counter handles nested calls and exceptions
  assert.equal(fsm.isMutating, false);
  assert.throws(() => {
    fsm.runGuardedMutation(() => {
      assert.equal(fsm.isMutating, true);
      fsm.runGuardedMutation(() => {
        assert.equal(fsm.isMutating, true);
      });
      assert.equal(fsm.isMutating, true);
      throw new Error('boom');
    });
  }, /boom/);
  assert.equal(fsm.isMutating, false);

  // Destroy is permanent and idempotent
  fsm.destroy();
  const gDead = fsm.generation;
  assert.equal(fsm.state, PAGE_STATE.DESTROYED);
  fsm.resume();
  fsm.onRouteChange('https://github.com/other');
  fsm.destroy();
  assert.equal(fsm.state, PAGE_STATE.DESTROYED);
  assert.equal(fsm.generation, gDead);
});

test('DomUiTranslator tracks React text updates without reverting to stale English', () => {
  const translator = new DomUiTranslator();

  // Minimal fake DOM element & text node mimicking a React <button><span>Star</span></button>
  const parentEl = {
    nodeType: 1,
    tagName: 'SPAN',
    closest: () => null,
  };
  const textNode = {
    nodeType: 3,
    nodeValue: 'Star',
    parentElement: parentEl,
    isConnected: true,
  };

  // 1. Initial translate in 'dev' mode
  assert.equal(translator.translateTextNode(textNode, 'dev'), true);
  assert.equal(textNode.nodeValue, '스타');

  // 2. Switch glossary mode to 'easy' -> re-translates from original 'Star' -> '즐겨찾기'
  assert.equal(translator.translateTextNode(textNode, 'easy'), true);
  assert.equal(textNode.nodeValue, '즐겨찾기');

  // 3. Simulate user clicking Star so React mutates nodeValue directly to 'Starred'!
  textNode.nodeValue = 'Starred';
  assert.equal(translator.translateTextNode(textNode, 'dev'), true);
  assert.equal(textNode.nodeValue, '스타됨');

  // 4. User toggles Original English (restoreAll) -> MUST restore 'Starred', NOT stale 'Star'!
  translator.restoreAll();
  assert.equal(textNode.nodeValue, 'Starred');
});

test('DomUiTranslator protects code/filename elements and restores <relative-time> lang', () => {
  const translator = new DomUiTranslator();

  // Protected <code> parent
  const codeNode = {
    nodeType: 3,
    nodeValue: 'Pull requests',
    parentElement: { nodeType: 1, tagName: 'CODE', closest: () => ({}) },
    isConnected: true,
  };
  assert.equal(translator.translateTextNode(codeNode, 'dev'), false);
  assert.equal(codeNode.nodeValue, 'Pull requests');

  // <relative-time> with no initial lang
  const attrs = new Map();
  const relEl = {
    nodeType: 1,
    tagName: 'RELATIVE-TIME',
    isConnected: true,
    hasAttribute: (k) => attrs.has(k),
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    setAttribute: (k, v) => attrs.set(k, v),
    removeAttribute: (k) => attrs.delete(k),
  };

  assert.equal(translator.localizeRelativeTime(relEl), true);
  assert.equal(relEl.getAttribute('lang'), 'ko');

  translator.restoreAll();
  assert.equal(relEl.hasAttribute('lang'), false);
});

test('DomUiTranslator fixes dashboard context mistranslations (Type / to search, New badge, Opened by)', () => {
  const translator = new DomUiTranslator();

  // 1. "Type <kbd>/</kbd> to search" must NOT become "유형 / to search"
  const kbd = { nodeType: 1, tagName: 'KBD' };
  const searchBox = {
    nodeType: 1,
    tagName: 'SPAN',
    textContent: 'Type / to search',
    closest: (sel) => (sel.includes('button, a, div, span') ? searchBox : null),
    querySelector: (sel) => (sel === 'kbd' ? kbd : null),
  };
  const typeNode = {
    nodeType: 3,
    nodeValue: 'Type ',
    parentElement: searchBox,
    nextSibling: kbd,
    isConnected: true,
  };
  const toSearchNode = {
    nodeType: 3,
    nodeValue: ' to search',
    parentElement: searchBox,
    isConnected: true,
  };
  assert.equal(translator.translateTextNode(typeNode, 'dev'), true);
  assert.equal(typeNode.nodeValue, '');
  assert.equal(translator.translateTextNode(toSearchNode, 'dev'), true);
  assert.equal(toSearchNode.nodeValue, ' 키로 검색');

  // 2. "New" inside a badge span must become "신규", NOT "새로 만들기"
  const badgeSpan = {
    nodeType: 1,
    tagName: 'SPAN',
    className: 'Label Label--success',
    closest: () => null,
  };
  const badgeText = {
    nodeType: 3,
    nodeValue: 'New',
    parentElement: badgeSpan,
    isConnected: true,
  };
  assert.equal(translator.translateTextNode(badgeText, 'dev'), true);
  assert.equal(badgeText.nodeValue, '신규');

  // 3. "New" inside an actual <button> still becomes "새로 만들기"
  const newBtn = {
    nodeType: 1,
    tagName: 'BUTTON',
    className: 'btn',
    closest: (sel) => (sel === 'button, a' ? newBtn : null),
  };
  const btnText = {
    nodeType: 3,
    nodeValue: 'New',
    parentElement: newBtn,
    isConnected: true,
  };
  assert.equal(translator.translateTextNode(btnText, 'dev'), true);
  assert.equal(btnText.nodeValue, '새로 만들기');

  // 4. Compound dashboard PR metadata line
  const metaSpan = { nodeType: 1, tagName: 'SPAN', closest: () => null };
  const metaText = {
    nodeType: 3,
    nodeValue: 'wndi1130-dot/repo#1 · Opened by wndi1130-dot · Updated ',
    parentElement: metaSpan,
    isConnected: true,
  };
  assert.equal(translator.translateTextNode(metaText, 'dev'), true);
  assert.equal(metaText.nodeValue, 'wndi1130-dot/repo#1 · 열음: wndi1130-dot · 업데이트 ');

  // 5. Restore all returns exact original English strings
  translator.restoreAll();
  assert.equal(typeNode.nodeValue, 'Type ');
  assert.equal(toSearchNode.nodeValue, ' to search');
  assert.equal(badgeText.nodeValue, 'New');
  assert.equal(metaText.nodeValue, 'wndi1130-dot/repo#1 · Opened by wndi1130-dot · Updated ');
});

test('Tier 1.5 isTranslatableUiSentence accepts banners/changelogs and rejects repos/codes', () => {
  assert.equal(
    isTranslatableUiSentence(
      'Please configure another 2FA method to reduce your risk of permanent account lockout.',
      true
    ),
    true
  );
  assert.equal(
    isTranslatableUiSentence('Copilot code review billing will default to the organization', true),
    true
  );
  assert.equal(
    isTranslatableUiSentence('An agent-driven desktop experience built natively on GitHub.', false),
    true
  );
  assert.equal(isTranslatableUiSentence('wndi1130-dot/github-ko-turbo', false), false);
  assert.equal(isTranslatableUiSentence('GHSA-xqc2-xf4c-x3h3', false), false);
  assert.equal(isTranslatableUiSentence('© 2026 GitHub, Inc.', false), false);
  assert.equal(isTranslatableUiSentence('React', false), false);
  assert.equal(isTranslatableUiSentence('이미 한글 안내 문구입니다.', true), false);
});

test('P2-07: PageControllerFSM.forceResetForBodySwap bumps generation even on identical URL', () => {
  const events = [];
  const fsm = new PageControllerFSM({
    onRouteActivated: (gen, url) => events.push(['route', gen, url]),
  });
  const g1 = fsm.start('https://github.com/owner/repo', true);
  assert.equal(fsm.onRouteChange('https://github.com/owner/repo'), false);
  assert.equal(fsm.generation, g1);

  const g2 = fsm.forceResetForBodySwap('https://github.com/owner/repo');
  assert.ok(g2 > g1);
  assert.equal(fsm.isGenerationCurrent(g1), false);
  assert.equal(fsm.isGenerationCurrent(g2), true);
  assert.deepEqual(events.at(-1), ['route', g2, 'https://github.com/owner/repo']);
});
