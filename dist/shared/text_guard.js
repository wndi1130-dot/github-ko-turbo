/**
 * Text safety guards and inline code/reference protection for Tier 2 translation.
 * Ensures source code, inline code, URLs, mentions, issue references, and already-Korean
 * text are never corrupted or unnecessarily sent to translation backends.
 */

const HANGUL_RE = /[\uAC00-\uD7A3\u1100-\u11FF\u3130-\u318F]/g;
const LATIN_RE = /[A-Za-z]/g;

/**
 * Returns true if the string already contains substantial Korean text and
 * does not need translation.
 */
export function isMostlyKorean(text) {
  if (!text) return true;
  const trimmed = text.trim();
  if (!trimmed) return true;
  const hangulMatches = trimmed.match(HANGUL_RE);
  if (!hangulMatches) return false;
  const latinMatches = trimmed.match(LATIN_RE);
  const hangulCount = hangulMatches.length;
  const latinCount = latinMatches ? latinMatches.length : 0;
  // Already clearly Korean (allowing embedded English library/brand names)
  if (hangulCount >= 4 && hangulCount * 2 >= latinCount) return true;
  if (hangulCount >= 2 && latinCount === 0) return true;
  return false;
}

/**
 * Returns true if text looks purely like code, symbol, version, hash, filename,
 * URL, number, or identifier that must NOT be translated.
 */
export function isCodeOrIdentifierLike(text) {
  if (!text) return true;
  const t = text.trim();
  if (!t || t.length < 2) return true;

  // Must contain at least two Latin letters
  const latinCount = (t.match(LATIN_RE) || []).length;
  if (latinCount < 2) return true;

  // Pure URL / email / path
  if (/^(https?:\/\/|mailto:|ssh:\/\/|git@)[^\s]+$/i.test(t)) return true;
  if (/^[@#][A-Za-z0-9_.-]+$/.test(t)) return true;
  if (/^[\w./-]+\.(js|mjs|cjs|ts|tsx|jsx|py|rs|go|java|cpp|c|h|hpp|rb|php|json|ya?ml|toml|md|lock|sh|bat|ps1|css|scss|html|xml|sql|env|txt|png|jpg|svg|webp)$/i.test(t)) {
    return true;
  }
  // Git SHA, semver, counts like "51.9k", "v19.3.1"
  if (/^[0-9a-f]{7,40}$/i.test(t)) return true;
  if (/^v?\d+\.\d+(\.\d+)?([-+][\w.-]+)?$/i.test(t)) return true;
  if (/^\d+(\.\d+)?[kKmMbB]?\+?$/.test(t)) return true;

  // Single token camelCase / snake_case / kebab-case / dot.path identifier (no spaces)
  if (!/\s/.test(t)) {
    if (/[_./:\\]/.test(t)) return true;
    if (/^[a-z]+[A-Z][A-Za-z0-9]*$/.test(t)) return true; // camelCase
    if (/^[A-Z]{2,}[0-9_]*$/.test(t) && t.length <= 12 && !/^(README|LICENSE|NOTICE|ABOUT|CODE|ISSUES|ACTIONS|TAGS|RAW|NEW|OPEN|ALL|FAQ)$/.test(t)) {
      return true;
    }
  }

  // CLI command snippets
  if (/^(npm|npx|yarn|pnpm|bun|git|docker|kubectl|cargo|pip|python3?|node|curl|wget|brew|apt|choco|winget)\s+/.test(t)) {
    return true;
  }

  return false;
}

/**
 * Decides whether a prose block (About, README paragraph, Issue title/body)
 * should be sent to Tier 2 translation.
 */
export function shouldTranslateProse(text) {
  if (!text) return false;
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length < 4) return false;
  if (isMostlyKorean(normalized)) return false;
  if (isCodeOrIdentifierLike(normalized)) return false;

  // Require enough alphabetic characters to be meaningful natural language
  const latinCount = (normalized.match(LATIN_RE) || []).length;
  if (latinCount < 3) return false;
  // Reject JSON / object / array literals & obvious code statements outside <pre>
  if (/^[\[{].*[\]}]$/.test(normalized) && /["':=]/.test(normalized)) return false;
  if (/^(const|let|var|function|class|import|export|return|async|await)\s+/.test(normalized) && /[=({;]/.test(normalized)) {
    return false;
  }
  // Reject heavy code punctuation density (e.g. JSON/code lines outside <pre>)
  const codeSymbols = (normalized.match(/[{}[\];=<>\\|`]/g) || []).length;
  if (codeSymbols > 0 && codeSymbols / normalized.length > 0.14) return false;

  return true;
}

/**
 * Mask protected inline tokens (backtick code, URLs, @mentions, #issue refs,
 * git SHAs, multi-segment file paths, dotted filenames, and case-sensitive tech brand
 * proper nouns like "React", "Next.js") before sending prose to machine translation,
 * then restore them cleanly afterward.
 *
 * Uses resilient numeric bracket placeholders `[[GHKO_0]]` which machine translators
 * reliably preserve without altering spacing or semantics.
 *
 * Order matters: URLs first, then multi-segment paths (which also cover 2-segment
 * `owner/repo#123` refs), then SHAs, then dotted filenames, then brand names.
 */
const PROTECTED_TOKEN_RE =
  /(`[^`\n]+`|https?:\/\/[^\s<>()]+|@[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?|(?<![A-Za-z0-9_.-])(?:[A-Za-z0-9_.-]+\/){1,}[A-Za-z0-9_.-]+(?:#\d+)?|(?<![A-Za-z0-9])#\d+\b|\b[0-9a-f]{7,40}\b|\b[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+\b|\b(?:React Native|React Compiler|React Server Components|React|Next\.js|TypeScript|JavaScript|Node\.js|GitHub Actions|GitHub Copilot|GitHub|Copilot|GraphQL|Playwright|Tailwind CSS|WebAssembly|Webpack|Turbopack|Vite|Docker|Kubernetes|PostgreSQL|SQLite|ESLint|Prettier|DevTools)\b|(?<![A-Za-z0-9_])(?:[a-z][A-Za-z0-9]*(?:[A-Z][A-Za-z0-9]*)+|[a-z0-9][a-z0-9]*(?:_[a-z0-9]+)+)(?![A-Za-z0-9_]))/g;

/**
 * Obvious credential / secret patterns that must never leave the device,
 * regardless of user privacy settings.
 */
const OBVIOUS_SECRET_RE =
  /(\bghp_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{10,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----|BEGIN [A-Z ]*PRIVATE KEY|\bBearer\s+[A-Za-z0-9._-]{20,})/;

export function containsObviousSecret(text) {
  if (typeof text !== 'string' || !text) return false;
  return OBVIOUS_SECRET_RE.test(text);
}

export function maskProtectedTokens(text) {
  const tokens = [];
  const masked = String(text).replace(PROTECTED_TOKEN_RE, (match) => {
    const idx = tokens.length;
    tokens.push(match);
    return `[[GHKO_${idx}]]`;
  });
  return { masked, tokens };
}

/**
 * Restores placeholders 1:1. If `fallbackText` is supplied and ANY placeholder was
 * dropped/mangled by machine translation, fail safe to the original text instead of
 * emitting partially corrupt prose (e.g. lost code/paths).
 */
export function unmaskProtectedTokens(translated, tokens, fallbackText) {
  if (!tokens || tokens.length === 0) return translated;
  let result = String(translated);
  const counts = new Array(tokens.length).fill(0);
  for (let i = 0; i < tokens.length; i += 1) {
    // Translators sometimes insert spaces around brackets or change casing
    const flexibleRe = new RegExp(`\\[\\s*\\[\\s*GHKO[_\\s-]*${i}\\s*\\]\\s*\\]`, 'gi');
    result = result.replace(flexibleRe, () => {
      counts[i] += 1;
      return tokens[i];
    });
  }

  if (typeof fallbackText === 'string') {
    const leftoverPlaceholder = /\[\s*\[\s*GHKO/i.test(result);
    // Fail safe when ANY placeholder was dropped (count 0) or duplicated (>1):
    // a duplicated `[[GHKO_0]] [[GHKO_0]]` would otherwise silently swallow a token.
    const exactOnce = counts.every((c) => c === 1);
    if (!exactOnce || leftoverPlaceholder) {
      return fallbackText;
    }
  }
  return result;
}

/**
 * Fast, deterministic 64-bit-like hash (two 32-bit FNV-1a lanes) for cache keys.
 */
export function hashTextKey(text) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  const str = String(text);
  for (let i = 0; i < str.length; i += 1) {
    const c = str.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(36)}_${(h2 >>> 0).toString(36)}_${str.length}`;
}
