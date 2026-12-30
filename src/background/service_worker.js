/**
 * MV3 Background Service Worker
 * - Runs free Google Translate endpoint outside GitHub CSP
 * - Protects requests with CircuitBreaker + In-Flight Deduplication + Bounded LRU
 * - Persists translated chunks in chrome.storage.local with bounded eviction + TTL
 */

import {
  DEFAULT_SETTINGS,
  MSG_TYPES,
  STORAGE_KEY_CACHE_INDEX,
  STORAGE_KEY_CACHE_PREFIX,
  STORAGE_KEY_SETTINGS,
} from '../shared/constants.js';
import { ResilientTranslatorClient } from '../shared/circuit_breaker.js';
import {
  containsObviousSecret,
  hashTextKey,
  maskProtectedTokens,
  unmaskProtectedTokens,
} from '../shared/text_guard.js';

const PERSISTENT_MAX_ENTRIES = 500;
const PERSISTENT_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const MAX_BATCH_ITEMS = 24;
const MAX_TEXT_CHARS = 8000;
const MAX_BATCH_CHARS = 40000;
const STORAGE_KEY_BREAKER = 'ghko_breaker_state_v1';

/**
 * Calls Google Translate free gtx endpoint with protected token masking.
 * Honors an AbortSignal so timeout cancellation really tears down the socket.
 */
async function fetchGoogleTranslateKo(rawText, signal) {
  // Independent defense-in-depth layer: even if the content script's own secret filter
  // is bypassed, credential-shaped text must never reach the network.
  if (containsObviousSecret(rawText)) {
    throw new Error('SECRET_SKIPPED');
  }
  const { masked, tokens } = maskProtectedTokens(rawText);
  const url =
    'https://translate.googleapis.com/translate_a/single' +
    `?client=gtx&sl=auto&tl=ko&dt=t&q=${encodeURIComponent(masked)}`;

  const res = await fetch(url, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal,
  });

  if (!res.ok) {
    throw new Error(`HTTP_${res.status}`);
  }

  const data = await res.json();
  if (!Array.isArray(data) || !Array.isArray(data[0])) {
    throw new Error('INVALID_RESPONSE_SHAPE');
  }

  let joined = '';
  for (const seg of data[0]) {
    if (Array.isArray(seg) && typeof seg[0] === 'string') {
      joined += seg[0];
    }
  }
  // Fail safe to original text if MT mangled any protected placeholder.
  return unmaskProtectedTokens(joined.trim(), tokens, rawText);
}

const translatorClient = new ResilientTranslatorClient({
  fetchTranslate: fetchGoogleTranslateKo,
  keyFn: (text) => hashTextKey(text),
  timeoutMs: 9000,
  maxConcurrency: 4,
  breakerOptions: {
    failureThreshold: 3,
    cooldownMs: 30_000,
  },
  cacheOptions: {
    maxEntries: 1500,
    ttlMs: PERSISTENT_TTL_MS,
  },
});

// Barrier for async breaker-state restoration before the first backend call.
const restorePromise = restoreBreakerState();

// Serialize persistent index updates to avoid concurrent storage race conditions
let persistChain = Promise.resolve();
// Monotonic cache epoch: bumped by cache clear so in-flight translations that
// resolve afterwards never re-insert entries the user just deleted.
let cacheEpoch = 0;

function hasSessionStorage() {
  try {
    return Boolean(chrome?.storage?.session);
  } catch {
    return false;
  }
}

/**
 * Persist circuit-breaker state across MV3 worker sleep/wake so a cooldown survives.
 * Silently no-ops where `chrome.storage.session` is unavailable (e.g. Node tests).
 */
function persistBreakerState() {
  if (!hasSessionStorage()) return;
  try {
    const snapshot = translatorClient.breaker.serialize();
    chrome.storage.session
      .set({ [STORAGE_KEY_BREAKER]: snapshot })
      .catch(() => {});
  } catch {
    // ignore
  }
}

async function restoreBreakerState() {
  if (!hasSessionStorage()) return;
  try {
    const data = await chrome.storage.session.get([STORAGE_KEY_BREAKER]);
    const snapshot = data?.[STORAGE_KEY_BREAKER];
    if (snapshot) translatorClient.breaker.restore(snapshot);
  } catch {
    // ignore
  }
}

async function getPersistentCachedMap(keys, expectedEpoch) {
  if (!keys.length || !chrome?.storage?.local) return new Map();
  const storageKeys = keys.map((k) => STORAGE_KEY_CACHE_PREFIX + k);
  try {
    const raw = await chrome.storage.local.get(storageKeys);
    const now = Date.now();
    const hits = new Map();
    for (const k of keys) {
      const entry = raw[STORAGE_KEY_CACHE_PREFIX + k];
      if (entry && typeof entry.v === 'string' && entry.exp > now) {
        hits.set(k, entry.v);
        // Never re-populate memory from a snapshot read before a concurrent clear.
        if (expectedEpoch === undefined || expectedEpoch === cacheEpoch) {
          translatorClient.cache.set(k, entry.v);
        }
      }
    }
    return hits;
  } catch {
    return new Map();
  }
}

function enqueuePersistentWrites(entries) {
  if (!entries.length || !chrome?.storage?.local) return;
  persistChain = persistChain
    .then(async () => {
      const now = Date.now();
      const idxData = await chrome.storage.local.get([STORAGE_KEY_CACHE_INDEX]);
      let index = Array.isArray(idxData[STORAGE_KEY_CACHE_INDEX])
        ? idxData[STORAGE_KEY_CACHE_INDEX]
        : [];

      const existingSet = new Set(index);
      const payload = {};
      for (const { key, value } of entries) {
        payload[STORAGE_KEY_CACHE_PREFIX + key] = {
          v: value,
          exp: now + PERSISTENT_TTL_MS,
        };
        if (existingSet.has(key)) {
          index = index.filter((x) => x !== key);
        }
        index.push(key);
        existingSet.add(key);
      }

      const toRemove = [];
      while (index.length > PERSISTENT_MAX_ENTRIES) {
        const evicted = index.shift();
        if (evicted) toRemove.push(STORAGE_KEY_CACHE_PREFIX + evicted);
      }

      payload[STORAGE_KEY_CACHE_INDEX] = index;
      if (toRemove.length) {
        await chrome.storage.local.remove(toRemove);
      }
      await chrome.storage.local.set(payload);
    })
    .catch(() => {
      // Ignore quota or transient storage errors gracefully
    });
}

/**
 * Enforces hard payload caps. Entries beyond the per-text / total-budget limits are
 * passed through untouched (never forwarded to the remote endpoint), so a single huge
 * string cannot block translation of the rest of the batch.
 */
function sanitizeBatch(texts) {
  const capped = texts.slice(0, MAX_BATCH_ITEMS).map((t) => (typeof t === 'string' ? t : ''));
  let totalChars = 0;
  return capped.map((t) => {
    if (!t) return { text: t, translate: false };
    if (t.length > MAX_TEXT_CHARS) return { text: t, translate: false };
    if (totalChars + t.length > MAX_BATCH_CHARS) return { text: t, translate: false };
    totalChars += t.length;
    return { text: t, translate: true };
  });
}

/**
 * Strict batch size gate. NEVER silently truncate: dropping items past the cap would leave
 * the content script's per-item result array misaligned with its request. Reject the whole
 * oversized batch explicitly so the caller can split and retry.
 */
function isOversizedBatch(texts) {
  return Array.isArray(texts) && texts.length > MAX_BATCH_ITEMS;
}

async function handleTranslateBatch(texts) {
  if (!Array.isArray(texts) || texts.length === 0) {
    return { ok: true, results: [] };
  }

  // Wait for persisted breaker cooldown to load before trusting breaker state.
  await restorePromise;

  if (isOversizedBatch(texts)) {
    return {
      ok: false,
      error: 'BATCH_TOO_LARGE',
      maxBatchItems: MAX_BATCH_ITEMS,
      requested: texts.length,
      breakerState: translatorClient.breaker.getState(),
    };
  }

  const sanitized = sanitizeBatch(texts);
  const capped = sanitized.map((e) => e.text);

  // Size-cap early exit: rejected/oversized entries are never hashed, never looked up
  // in the persistent cache, and never echoed back unbounded.
  const keys = capped.map((t, i) => (sanitized[i].translate ? hashTextKey(t) : null));

  // Fast path: check memory + persistent cache first
  const uncachedKeys = [];
  for (let i = 0; i < capped.length; i += 1) {
    if (!sanitized[i].translate) continue;
    if (!translatorClient.cache.has(keys[i])) {
      uncachedKeys.push(keys[i]);
    }
  }

  const startEpoch = cacheEpoch;
  if (uncachedKeys.length > 0) {
    await getPersistentCachedMap([...new Set(uncachedKeys)], startEpoch);
  }

  const newPersistEntries = [];
  try {
    const results = await Promise.all(
      capped.map(async (text, idx) => {
        if (!sanitized[idx].translate) {
          // Oversized entry: reject without echoing the unbounded payload back.
          if (!text) return { ok: true, text, source: 'empty' };
          return { ok: false, error: 'PAYLOAD_TOO_LARGE', source: 'rejected' };
        }
        if (!text.trim()) return { ok: true, text, source: 'empty' };
        const res = await translatorClient.translate(text);
        if (res.ok && res.source === 'remote') {
          newPersistEntries.push({ key: keys[idx], value: res.text });
        }
        return res;
      })
    );

    // A concurrent CLEAR_CACHE during flight must not resurrect deleted entries. Memory is
    // already protected by the client's own per-call generation guard; here we protect the
    // PERSISTENT layer only, and never blindly delete a key that a post-clear call just wrote.
    if (newPersistEntries.length > 0 && startEpoch === cacheEpoch) {
      enqueuePersistentWrites(newPersistEntries);
    }

    return {
      ok: true,
      results,
      breakerState: translatorClient.breaker.getState(),
    };
  } finally {
    // Persist breaker state after EVERY batch, including 100%-failure batches that
    // just transitioned to OPEN (so the cooldown survives worker sleep).
    persistBreakerState();
  }
}

async function handleGetCacheStats() {
  await restorePromise;
  let persistentCount = 0;
  try {
    const idxData = await chrome.storage.local.get([STORAGE_KEY_CACHE_INDEX]);
    if (Array.isArray(idxData[STORAGE_KEY_CACHE_INDEX])) {
      persistentCount = idxData[STORAGE_KEY_CACHE_INDEX].length;
    }
  } catch {
    // ignore
  }
  return {
    ok: true,
    memoryEntries: translatorClient.cache.size,
    persistentEntries: persistentCount,
    breakerState: translatorClient.breaker.getState(),
    stats: { ...translatorClient.stats },
  };
}

async function handleClearCache() {
  await restorePromise;
  // Bump immediately (synchronously) so any translation already in flight sees the
  // new epoch and refuses to re-insert deleted cache entries when it resolves.
  // clearCaches() also bumps the client's internal generation so remote calls
  // captured before this clear can't write into the deleted memory cache.
  cacheEpoch += 1;
  translatorClient.clearCaches();
  translatorClient.breaker.reset();
  persistBreakerState();

  // Serialize the storage wipe behind pending persistent writes so ordering is safe.
  await new Promise((resolve) => {
    persistChain = persistChain.then(async () => {
      try {
        const idxData = await chrome.storage.local.get([STORAGE_KEY_CACHE_INDEX]);
        const index = Array.isArray(idxData[STORAGE_KEY_CACHE_INDEX])
          ? idxData[STORAGE_KEY_CACHE_INDEX]
          : [];
        const removeKeys = index.map((k) => STORAGE_KEY_CACHE_PREFIX + k);
        removeKeys.push(STORAGE_KEY_CACHE_INDEX);
        await chrome.storage.local.remove(removeKeys);
      } catch {
        // ignore
      }
    });
    persistChain.then(resolve, resolve);
  });
  return { ok: true };
}

async function updateActionBadge(enabled) {
  try {
    await chrome.action.setBadgeText({ text: enabled ? '한' : 'EN' });
    await chrome.action.setBadgeBackgroundColor({
      color: enabled ? '#1f883d' : '#656d76',
    });
  } catch {
    // ignore in environments where action API is restricted
  }
}

chrome.runtime.onInstalled.addListener(async () => {
  try {
    const existing = await chrome.storage.sync.get([STORAGE_KEY_SETTINGS]);
    if (!existing[STORAGE_KEY_SETTINGS]) {
      await chrome.storage.sync.set({ [STORAGE_KEY_SETTINGS]: DEFAULT_SETTINGS });
      await updateActionBadge(DEFAULT_SETTINGS.enabled);
    } else {
      await updateActionBadge(existing[STORAGE_KEY_SETTINGS].enabled !== false);
    }
  } catch {
    // ignore
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' && changes[STORAGE_KEY_SETTINGS]?.newValue) {
    updateActionBadge(changes[STORAGE_KEY_SETTINGS].newValue.enabled !== false);
  }
});

/**
 * The signed-in root page ("/") is a dashboard that can show private activity, so sending its
 * text to the remote translator needs the same opt-in as a private repository.
 */
async function isDashboardTranslationAllowed() {
  try {
    const data = await chrome.storage.sync.get([STORAGE_KEY_SETTINGS]);
    return data[STORAGE_KEY_SETTINGS]?.allowPrivateRepoRemoteTranslation === true;
  } catch {
    return false;
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.type) return false;

  // Only accept messages originating from our own extension (not web pages / other
  // extensions). Fail closed: when the runtime id is known, a missing sender.id is
  // rejected too (extension pages always carry sender.id).
  const runtimeId = chrome?.runtime?.id;
  // When our runtime id is known (always in a real MV3 worker), missing sender.id is rejected.
  if (runtimeId && (!sender?.id || sender.id !== runtimeId)) return false;
  if (!runtimeId && !sender?.id) return false;

  let fromDashboard = false;
  if (sender?.tab?.url) {
    try {
      const tabUrl = new URL(sender.tab.url);
      if (tabUrl.protocol !== 'https:' || tabUrl.hostname !== 'github.com') return false;
      fromDashboard = tabUrl.pathname === '/';
    } catch {
      return false;
    }
  }

  if (message.type === MSG_TYPES.TRANSLATE_BATCH) {
    const allowed = fromDashboard ? isDashboardTranslationAllowed() : Promise.resolve(true);
    allowed
      .then((ok) => (ok ? handleTranslateBatch(message.texts) : { ok: false, error: 'PRIVATE_OR_ROOT_BLOCKED' }))
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err?.message || 'INTERNAL_ERROR' }));
    return true;
  }

  if (message.type === MSG_TYPES.GET_CACHE_STATS) {
    handleGetCacheStats()
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err?.message || 'INTERNAL_ERROR' }));
    return true;
  }

  if (message.type === MSG_TYPES.CLEAR_CACHE) {
    handleClearCache()
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err?.message || 'INTERNAL_ERROR' }));
    return true;
  }

  return false;
});
