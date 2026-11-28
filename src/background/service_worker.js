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
import { hashTextKey, maskProtectedTokens, unmaskProtectedTokens } from '../shared/text_guard.js';

const PERSISTENT_MAX_ENTRIES = 500;
const PERSISTENT_TTL_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * Calls Google Translate free gtx endpoint with protected token masking.
 */
async function fetchGoogleTranslateKo(rawText) {
  const { masked, tokens } = maskProtectedTokens(rawText);
  const url =
    'https://translate.googleapis.com/translate_a/single' +
    `?client=gtx&sl=auto&tl=ko&dt=t&q=${encodeURIComponent(masked)}`;

  const res = await fetch(url, {
    method: 'GET',
    headers: { Accept: 'application/json' },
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
  return unmaskProtectedTokens(joined.trim(), tokens);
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

// Serialize persistent index updates to avoid concurrent storage race conditions
let persistChain = Promise.resolve();

async function getPersistentCachedMap(keys) {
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
        translatorClient.cache.set(k, entry.v);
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

async function handleTranslateBatch(texts) {
  if (!Array.isArray(texts) || texts.length === 0) {
    return { ok: true, results: [] };
  }

  const capped = texts.slice(0, 24).map((t) => (typeof t === 'string' ? t : ''));
  const keys = capped.map((t) => hashTextKey(t));

  // Fast path: check memory + persistent cache first
  const uncachedKeys = [];
  for (let i = 0; i < capped.length; i += 1) {
    if (!capped[i]) continue;
    if (!translatorClient.cache.has(keys[i])) {
      uncachedKeys.push(keys[i]);
    }
  }

  if (uncachedKeys.length > 0) {
    await getPersistentCachedMap([...new Set(uncachedKeys)]);
  }

  const newPersistEntries = [];
  const results = await Promise.all(
    capped.map(async (text, idx) => {
      if (!text.trim()) return { ok: true, text, source: 'empty' };
      const res = await translatorClient.translate(text);
      if (res.ok && res.source === 'remote') {
        newPersistEntries.push({ key: keys[idx], value: res.text });
      }
      return res;
    })
  );

  if (newPersistEntries.length > 0) {
    enqueuePersistentWrites(newPersistEntries);
  }

  return {
    ok: true,
    results,
    breakerState: translatorClient.breaker.getState(),
  };
}

async function handleGetCacheStats() {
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
  translatorClient.cache.clear();
  translatorClient.breaker.reset();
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

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || !message.type) return false;

  if (message.type === MSG_TYPES.TRANSLATE_BATCH) {
    handleTranslateBatch(message.texts)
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
