import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isMostlyKorean,
  isCodeOrIdentifierLike,
  shouldTranslateProse,
  maskProtectedTokens,
  unmaskProtectedTokens,
  hashTextKey,
} from '../src/shared/text_guard.js';

test('isMostlyKorean distinguishes Korean prose from English prose', () => {
  assert.equal(isMostlyKorean('리액트는 UI 라이브러리입니다'), true);
  assert.equal(isMostlyKorean('React를 사용한 웹 개발 가이드'), true);
  assert.equal(isMostlyKorean('The library for web and native user interfaces.'), false);
  assert.equal(isMostlyKorean('한'), false);
  assert.equal(isMostlyKorean(''), true);
});

test('isCodeOrIdentifierLike blocks filenames, hashes, CLI commands, and identifiers', () => {
  assert.equal(isCodeOrIdentifierLike('package.json'), true);
  assert.equal(isCodeOrIdentifierLike('edae846'), true);
  assert.equal(isCodeOrIdentifierLike('v19.3.1'), true);
  assert.equal(isCodeOrIdentifierLike('useEffectEvent'), true);
  assert.equal(isCodeOrIdentifierLike('snake_case_var'), true);
  assert.equal(isCodeOrIdentifierLike('npm install react'), true);
  assert.equal(isCodeOrIdentifierLike('git rebase --onto main'), true);
  assert.equal(isCodeOrIdentifierLike('https://react.dev/learn'), true);
  assert.equal(isCodeOrIdentifierLike('@acdlite'), true);
  assert.equal(isCodeOrIdentifierLike('The library for web and native user interfaces.'), false);
});

test('shouldTranslateProse filters out code-heavy strings and Korean text', () => {
  assert.equal(shouldTranslateProse('The library for web and native user interfaces.'), true);
  assert.equal(shouldTranslateProse('{"name": "react", "private": true, "scripts": {}}'), false);
  assert.equal(shouldTranslateProse('이미 한국어로 작성된 리드미 문단입니다.'), false);
  assert.equal(shouldTranslateProse('npm run build'), false);
  assert.equal(shouldTranslateProse('12345'), false);
});

test('maskProtectedTokens and unmaskProtectedTokens preserve code, URLs, mentions, and refs', () => {
  const input =
    'See `useState()` in facebook/react#12345 by @acdlite at https://react.dev/reference and #99.';
  const { masked, tokens } = maskProtectedTokens(input);

  assert.equal(tokens.length, 5);
  assert.ok(!masked.includes('useState()'));
  assert.ok(!masked.includes('https://react.dev/reference'));
  assert.ok(!masked.includes('@acdlite'));

  // Simulate machine translation distorting spacing/casing around placeholders
  const simulatedMt = masked
    .replace('[[GHKO_0]]', '[ [ ghko_0 ] ]')
    .replace('[[GHKO_2]]', '[[GHKO-2]]')
    .replace('See', '참조:');

  const restored = unmaskProtectedTokens(simulatedMt, tokens);
  assert.ok(restored.includes('`useState()`'));
  assert.ok(restored.includes('facebook/react#12345'));
  assert.ok(restored.includes('@acdlite'));
  assert.ok(restored.includes('https://react.dev/reference'));
  assert.ok(restored.includes('#99'));
});

test('maskProtectedTokens protects technical proper nouns like React Server Components and Next.js', () => {
  const { masked, tokens } = maskProtectedTokens('Fix React Server Components streaming in Next.js');
  assert.ok(tokens.includes('React Server Components'));
  assert.ok(tokens.includes('Next.js'));
  assert.ok(!masked.includes('React'));
  const restored = unmaskProtectedTokens(masked.replace('Fix', '수정:').replace('streaming in', '스트리밍 -'), tokens);
  assert.ok(restored.includes('React Server Components'));
  assert.ok(restored.includes('Next.js'));
});

test('hashTextKey is deterministic and collision-resistant across similar strings', () => {
  const a = hashTextKey('Pull requests');
  const b = hashTextKey('Pull requests');
  const c = hashTextKey('Pull request');
  assert.equal(a, b);
  assert.notEqual(a, c);
});
