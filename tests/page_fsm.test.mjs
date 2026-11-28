import test from 'node:test';
import assert from 'node:assert/strict';
import { PageControllerFSM, PAGE_STATE } from '../src/content/page_fsm.js';
import { DomUiTranslator } from '../src/content/dom_translator.js';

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
