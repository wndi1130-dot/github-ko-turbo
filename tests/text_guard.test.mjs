import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isMostlyKorean,
  isCodeOrIdentifierLike,
  containsObviousSecret,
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

test('isCodeOrIdentifierLike blocks git SHAs, multi-segment paths, and dotted filenames', () => {
  assert.equal(isCodeOrIdentifierLike('3f9a1c2b7e'), true);
  assert.equal(isCodeOrIdentifierLike('a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0'), true);
  assert.equal(isCodeOrIdentifierLike('src/content/dom_translator.js'), true);
  assert.equal(isCodeOrIdentifierLike('package.json'), true);
  assert.equal(isCodeOrIdentifierLike('tsconfig.build.json'), true);
  // Real sentences containing paths are still prose
  assert.equal(isCodeOrIdentifierLike('Update src/content/dom_translator.js to fix crashes'), false);
});

test('containsObviousSecret detects GitHub PATs, AWS keys, private keys, and bearer tokens', () => {
  assert.equal(containsObviousSecret('token: ghp_abcdefghijklmnopqrstuvwxyz0123456789'), true);
  assert.equal(containsObviousSecret('github_pat_11ABCDEFG0123456789_abcdefghijklmnop'), true);
  assert.equal(containsObviousSecret('AKIAIOSFODNN7EXAMPLE'), true);
  assert.equal(containsObviousSecret('-----BEGIN RSA PRIVATE KEY-----'), true);
  assert.equal(containsObviousSecret('BEGIN OPENSSH PRIVATE KEY'), true);
  assert.equal(containsObviousSecret('Authorization: Bearer abcdefghijklmnopqrstuvwx'), true);
  assert.equal(containsObviousSecret('This is a normal sentence about React.'), false);
  assert.equal(containsObviousSecret(''), false);
  assert.equal(containsObviousSecret(null), false);
});

test('unmaskProtectedTokens falls back to fallbackText when a placeholder is mangled/dropped', () => {
  const input = 'Run `npm install` then see https://react.dev and @acdlite for details.';
  const { masked, tokens } = maskProtectedTokens(input);
  assert.equal(tokens.length, 3);

  // 1. Placeholder fully dropped by MT -> fail safe to original
  const dropped = masked.replace('[[GHKO_1]]', '');
  assert.equal(unmaskProtectedTokens(dropped, tokens, input), input);

  // 2. Placeholder mangled into an unrecognizable token -> leftover detected -> fallback
  const mangled = masked.replace('[[GHKO_2]]', '[[GHKO-]]');
  assert.equal(unmaskProtectedTokens(mangled, tokens, input), input);

  // 3. Clean translation keeps every token and does not fall back
  const clean = masked.replace('Run', '실행:').replace('then see', '그리고 참조:');
  const restored = unmaskProtectedTokens(clean, tokens, input);
  assert.notEqual(restored, input);
  assert.ok(restored.includes('`npm install`'));
  assert.ok(restored.includes('https://react.dev'));
  assert.ok(restored.includes('@acdlite'));

  // 4. Without fallbackText, best-effort restoration keeps the tokens that DID survive
  const bestEffort = unmaskProtectedTokens(dropped, tokens);
  assert.ok(bestEffort.includes('`npm install`'));
  assert.ok(bestEffort.includes('@acdlite'));
});

test('P2-03: unmaskProtectedTokens fails safe when a placeholder is duplicated', () => {
  const original = 'Run `npm i` before you start.';
  const { tokens } = maskProtectedTokens(original);
  assert.deepEqual(tokens, ['`npm i`']);

  // MT duplicated the placeholder -> counts[0] === 2 -> fail safe to original.
  const duplicated = unmaskProtectedTokens('[[GHKO_0]] [[GHKO_0]]', tokens, original);
  assert.equal(duplicated, original);

  // Sanity: the single-occurrence translation does NOT fall back.
  const clean = unmaskProtectedTokens('시작 전에 [[GHKO_0]] 실행', tokens, original);
  assert.notEqual(clean, original);
  assert.ok(clean.includes('`npm i`'));

  // Duplication is also rejected without fallbackText (leftover count is not checked,
  // best-effort replacement still occurs) -- but with fallbackText it is strict.
  assert.equal(unmaskProtectedTokens('[[GHKO_0]] [[GHKO_0]]', tokens), '`npm i` `npm i`');
});

test('P2-03: maskProtectedTokens protects camelCase and snake_case identifiers', () => {
  const input = 'Call myHelperFn then read snake_case_var for details.';
  const { masked, tokens } = maskProtectedTokens(input);

  assert.ok(tokens.includes('myHelperFn'), 'camelCase identifier must be protected');
  assert.ok(tokens.includes('snake_case_var'), 'snake_case identifier must be protected');
  assert.ok(!masked.includes('myHelperFn'));
  assert.ok(!masked.includes('snake_case_var'));
  assert.ok(masked.includes('[[GHKO_'));

  const restored = unmaskProtectedTokens(
    masked.replace('Call', '호출:').replace('then read', '그리고 읽기'),
    tokens,
    input
  );
  assert.ok(restored.includes('myHelperFn'));
  assert.ok(restored.includes('snake_case_var'));
  assert.notEqual(restored, input);
});

test('hashTextKey is deterministic and collision-resistant across similar strings', () => {
  const a = hashTextKey('Pull requests');
  const b = hashTextKey('Pull requests');
  const c = hashTextKey('Pull request');
  assert.equal(a, b);
  assert.notEqual(a, c);
});
