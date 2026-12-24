/**
 * Content Script Main Entry Point
 * Orchestrates:
 * - PageControllerFSM lifecycle
 * - Tier 1 (0ms local UI + relative-time) via DomUiTranslator
 * - Tier 2 (viewport-first cached prose) via SmartContentTranslator
 * - Turbo + Navigation API + popstate + MutationObserver (rAF batched)
 * - Floating HUD + Popup message bridge + Settings live sync
 */

import { DEFAULT_SETTINGS, MSG_TYPES, STORAGE_KEY_SETTINGS } from '../shared/constants.js';
import { PageControllerFSM, PAGE_STATE } from './page_fsm.js';
import { DomUiTranslator } from './dom_translator.js';
import { SmartContentTranslator } from './content_translator.js';
import { FloatingHud } from './floating_hud.js';

let settings = { ...DEFAULT_SETTINGS };
const domTranslator = new DomUiTranslator();
let contentTranslator = null;
let hud = null;

let mutationObserver = null;
let pendingRoots = new Set();
let pendingRaf = null;
let contentScanTimer = null;
let urlWatchTimer = null;
let lastKnownHref = location.href;

// Content containers whose late React text updates should trigger a Tier 2 rescan.
const CONTENT_CONTAINER_SELECTOR =
  '.markdown-body, [class*="sidebarSection__"], .flash, [role="alert"], aside, [class*="changelog"], [class*="description__"], [data-testid="issue-title"]';

const fsm = new PageControllerFSM({
  onActivate(gen) {
    runFullPass(gen);
    startObserver();
    syncHud();
  },
  onRouteActivated(gen) {
    contentTranslator.invalidateOnDeviceProbe();
    contentTranslator.resetForRoute();
    // Immediate Tier 1 pass + follow-up passes for late React hydration chunks
    runFullPass(gen);
    schedulePostNavigationPass(gen);
    syncHud();
  },
  onRouteWhilePaused() {
    contentTranslator.resetForRoute();
    syncHud();
  },
  onPause() {
    stopObserver();
    clearPendingTimers();
    contentTranslator.restoreAll();
    fsm.runGuardedMutation(() => {
      domTranslator.restoreAll();
    });
    syncHud();
  },
  onRetranslate(gen) {
    clearPendingTimers();
    contentTranslator.invalidateOnDeviceProbe();
    contentTranslator.restoreAll();
    fsm.runGuardedMutation(() => {
      domTranslator.restoreAll();
    });
    runFullPass(gen);
    syncHud();
  },
  onDestroy() {
    stopObserver();
    clearPendingTimers();
    if (urlWatchTimer) clearInterval(urlWatchTimer);
    contentTranslator.restoreAll();
    fsm.runGuardedMutation(() => {
      domTranslator.restoreAll();
    });
    hud?.destroy();
  },
});

contentTranslator = new SmartContentTranslator(fsm);
hud = new FloatingHud({
  onToggleEnabled: () => toggleEnabled(),
  onToggleBilingual: () => toggleBilingual(),
});

function clearPendingTimers() {
  if (pendingRaf !== null) {
    cancelAnimationFrame(pendingRaf);
    pendingRaf = null;
  }
  pendingRoots.clear();
  if (contentScanTimer) {
    clearTimeout(contentScanTimer);
    contentScanTimer = null;
  }
}

function syncHud() {
  if (!document.body) return;
  hud.mount();
  hud.update({
    enabled: fsm.state === PAGE_STATE.ACTIVE,
    bilingual: Boolean(settings.bilingualMode),
    visible: Boolean(settings.showFloatingHud),
  });
}

function runFullPass(gen) {
  if (!fsm.isGenerationCurrent(gen) || !document.body) return;
  fsm.runGuardedMutation(() => {
    domTranslator.translateSubtree(document.body, settings);
  });
  scheduleContentScan(gen, 60);
}

function schedulePostNavigationPass(gen) {
  // React/Turbo pages often stream secondary panels 120~500ms after URL changes
  for (const delay of [140, 450, 1000]) {
    setTimeout(() => {
      if (!fsm.isGenerationCurrent(gen) || !document.body) return;
      fsm.runGuardedMutation(() => {
        domTranslator.translateSubtree(document.body, settings);
      });
      contentTranslator.scanPage(settings, gen);
    }, delay);
  }
}

function scheduleContentScan(gen, delayMs = 80) {
  if (contentScanTimer) clearTimeout(contentScanTimer);
  contentScanTimer = setTimeout(() => {
    contentScanTimer = null;
    if (!fsm.isGenerationCurrent(gen)) return;
    contentTranslator.scanPage(settings, gen);
  }, delayMs);
}

// Body identity guard: Turbo replaces document.body even for same-URL renders,
// which silently detaches our observer if we only compare href.
let observedBody = null;

function startObserver() {
  if (mutationObserver || !document.body) return;
  observedBody = document.body;

  mutationObserver = new MutationObserver((records) => {
    if (fsm.state !== PAGE_STATE.ACTIVE) return;
    // Turbo body identity swap: same URL but new <body> detaches our observer. Delegate to
    // the SAME route helper the URL timer/turbo hooks use so the generation ALWAYS bumps
    // exactly once regardless of which path observes the swap first.
    if (document.body && observedBody && document.body !== observedBody) {
      notifyRouteMaybeChanged();
      // notifyRouteMaybeChanged only acts when it detects the swap; if observedBody was
      // already re-pointed, still re-attach + run a full pass safely.
      if (!mutationObserver) {
        startObserver();
        runFullPass(fsm.generation);
      }
      return;
    }
    // During our own guarded writes we can skip work, but we intentionally still
    // record nothing below in that case (self-mutations must be filtered exactly).
    if (fsm.isMutating) {
      pendingRoots.clear();
      return;
    }

    let hasAdded = false;
    let sawContentMutation = false;
    const accepted = [];
    const invalidateCandidates = new Set();
    const attrInvalidateCandidates = new Set();
    for (let i = 0; i < records.length; i += 1) {
      const rec = records[i];
      if (rec.type === 'childList') {
        // Check self-mutation FIRST before registering invalidation candidates so our own
        // bilingual block appends or inline replacements never invalidate themselves.
        if (isSelfMutationNode(rec.target)) continue;
        if (contentTranslator?.isKnownSelfChildList?.(rec.target, rec)) continue;
        collectInvalidation(rec.target, invalidateCandidates);
        for (let j = 0; j < rec.addedNodes.length; j += 1) {
          const n = rec.addedNodes[j];
          if (n.nodeType === 1) {
            if (isSelfMutationNode(n)) continue;
            // Only ignore EXTENSION-OWNED UI nodes or matching self-writes; a React-added
            // element that still carries our data-ghko-translated marker is fresh content.
            collectInvalidation(n, invalidateCandidates);
            accepted.push(n);
          } else if (n.nodeType === 3 && n.nodeValue && n.nodeValue.trim() && !isSelfMutationNode(n.parentElement)) {
            accepted.push(n);
          }
        }
      } else if (rec.type === 'characterData') {
        // Catch React in-place TextNode updates (e.g. "Star" -> "Starred") while
        // ignoring our own Tier 2 textnode writes.
        const target = rec.target;
        if (!target || target.nodeType !== 3) continue;
        if (!target.nodeValue || !target.nodeValue.trim()) continue;
        if (isSelfMutationNode(target)) continue;
        collectInvalidation(target, invalidateCandidates);
        // React updated text inside a content container -> real content arrived.
        const p = target.parentElement;
        if (p && p.closest && p.closest(CONTENT_CONTAINER_SELECTOR)) {
          sawContentMutation = true;
        }
        accepted.push(target);
      } else if (rec.type === 'attributes') {
        const target = rec.target;
        if (!target || target.nodeType !== 1) continue;
        if (isSelfMutationNode(target)) continue;
        collectInvalidation(target, attrInvalidateCandidates);
        accepted.push(target);
      }
    }

    // Invalidate stale translated records BEFORE scheduling the rescan (the rAF callback
    // below runs later; invalidation must be synchronous with the observed mutation).
    if ((invalidateCandidates.size > 0 || attrInvalidateCandidates.size > 0) && contentTranslator) {
      const affected = new Set();
      let invalidatedAny = false;
      for (const node of invalidateCandidates) {
        let owner = node;
        while (owner && !affected.has(owner)) {
          if (contentTranslator.translatedBlocks.has(owner)) {
            contentTranslator.invalidateElement(owner);
            affected.add(owner);
            invalidatedAny = true;
            sawContentMutation = true;
          }
          owner = owner.parentElement;
        }
      }
      for (const node of attrInvalidateCandidates) {
        let owner = node;
        while (owner && !affected.has(owner)) {
          if (contentTranslator.translatedBlocks.has(owner)) {
            const preserved =
              typeof contentTranslator.refreshAttributeStructure === 'function' &&
              contentTranslator.refreshAttributeStructure(owner);
            if (!preserved) {
              contentTranslator.invalidateElement(owner);
              invalidatedAny = true;
              sawContentMutation = true;
            }
            affected.add(owner);
          }
          owner = owner.parentElement;
        }
      }
      if (invalidatedAny) {
        sawContentMutation = true;
        scheduleContentScan(fsm.generation, 60);
      }
    }

    // Deduplicate child/ancestor pairs so we never translate the same subtree twice.
    const roots = [];
    for (const node of accepted) {
      if (roots.some((r) => r !== node && typeof r.contains === 'function' && r.contains(node))) continue;
      for (let k = roots.length - 1; k >= 0; k -= 1) {
        const r = roots[k];
        if (node !== r && typeof node.contains === 'function' && node.contains(r)) roots.splice(k, 1);
      }
      roots.push(node);
    }
    for (const node of roots) {
      pendingRoots.add(node);
      hasAdded = true;
    }

    if (hasAdded && pendingRaf === null) {
      const gen = fsm.generation;
      pendingRaf = requestAnimationFrame(() => {
        pendingRaf = null;
        if (!fsm.isGenerationCurrent(gen)) {
          pendingRoots.clear();
          return;
        }
        const nodes = Array.from(pendingRoots);
        pendingRoots.clear();

        let sawContentCandidate = sawContentMutation;
        fsm.runGuardedMutation(() => {
          for (let i = 0; i < nodes.length; i += 1) {
            const node = nodes[i];
            if (!node.isConnected) continue;
            domTranslator.translateSubtree(node, settings);
            if (!sawContentCandidate && node.nodeType === 1) {
              if (
                node.matches?.(
                  '.markdown-body, [class*="sidebarSection__"], .flash, [role="alert"], aside, [class*="changelog"], [role="dialog"]'
                ) ||
                node.querySelector?.(
                  '.markdown-body, [class*="description__"], [data-testid="issue-title"], .flash, [role="alert"], textarea[placeholder], [data-testid="results-list"]'
                ) ||
                (node.textContent && node.textContent.trim().length >= 40)
              ) {
                sawContentCandidate = true;
              }
            }
          }
        });

        // Re-ensure HUD survives full body replacements by Turbo
        if (!document.querySelector('.ghko-hud')) {
          syncHud();
        }
        if (sawContentCandidate) {
          scheduleContentScan(gen, 220);
        }
      });
    }
  });

  mutationObserver.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['href', 'src'],
  });
}

function stopObserver() {
  if (mutationObserver) {
    mutationObserver.disconnect();
    mutationObserver = null;
  }
  observedBody = null;
}

/**
 * True if the node belongs to extension-owned UI (HUD, section bar, bilingual block)
 * or any element explicitly marked as ignore/translated. Used to filter self-induced
 * mutations out of the observer callback.
 */
function isSelfMutationNode(node) {
  if (!node) return false;
  // Extension-owned containers are always ignored.
  const el = node.nodeType === 1 ? node : node.parentElement;
  if (el && typeof el.closest === 'function' && el.closest('.ghko-hud, .ghko-section-bar, .ghko-bilingual-block, [data-ghko-ignore="true"]')) {
    return true;
  }
  // Value-based check: only suppress writes that still hold OUR exact translated value.
  // React updating an already-translated element to fresh English is NOT suppressed.
  if (domTranslator.isKnownSelfMutation(node)) return true;
  if (contentTranslator && contentTranslator.isKnownSelfMutation(node)) return true;
  return false;
}

function notifyRouteMaybeChanged() {
  const href = location.href;
  const hrefChanged = href !== lastKnownHref;
  const bodySwapped = Boolean(document.body && observedBody && document.body !== observedBody);
  if (!hrefChanged && !bodySwapped) return;

  lastKnownHref = href;
  // If Turbo swapped document.body, re-attach observer cleanly (even for same-URL renders!)
  if (fsm.state === PAGE_STATE.ACTIVE) {
    stopObserver();
    startObserver();
  }
  if (bodySwapped) {
    // Same-URL full-body swap: onRouteChange would no-op, so force a fresh generation.
    fsm.forceResetForBodySwap(href);
  } else {
    fsm.onRouteChange(href);
  }
}

/**
 * Adds a non-self mutation target (and the element whose child list changed) to the set of
 * elements that must be checked against `translatedBlocks` for stale-record invalidation.
 */
function collectInvalidation(node, set) {
  if (!node || !set) return;
  // Keep the raw node too: textnode-keyed records store the TextNode itself as the key.
  if (node.nodeType === 1 || node.nodeType === 3) set.add(node);
  const el = node.nodeType === 1 ? node : node.parentElement;
  if (el) set.add(el);
}

function attachNavigationHooks() {
  // 1. Official Chrome Navigation API (works across Isolated World for React Router / pushState!)
  if (typeof window.navigation !== 'undefined' && typeof window.navigation.addEventListener === 'function') {
    window.navigation.addEventListener('navigatesuccess', () => {
      notifyRouteMaybeChanged();
    });
  }

  // 2. GitHub Turbo & legacy PJAX lifecycle hooks
  const onTurboEvent = () => {
    const href = location.href;
    const bodySwapped = Boolean(document.body && observedBody && document.body !== observedBody);
    if (href !== lastKnownHref || bodySwapped) {
      lastKnownHref = href;
      if (fsm.state === PAGE_STATE.ACTIVE) {
        stopObserver();
        startObserver();
      }
      if (bodySwapped) {
        // A same-URL body swap must still re-run translation with a new generation.
        fsm.forceResetForBodySwap(href);
      } else {
        fsm.onRouteChange(href);
      }
    } else if (fsm.state === PAGE_STATE.ACTIVE && document.body) {
      // Same-URL turbo:render / turbo:frame-load (e.g., partial tab or frame refresh)
      if (!mutationObserver) startObserver();
      runFullPass(fsm.generation);
    }
  };

  document.addEventListener('turbo:render', onTurboEvent);
  document.addEventListener('turbo:load', onTurboEvent);
  document.addEventListener('turbo:frame-load', onTurboEvent);
  document.addEventListener('pjax:end', onTurboEvent);
  window.addEventListener('popstate', notifyRouteMaybeChanged);

  // 3. Lightweight safety-net URL check (catches edge cases if any SPA transition skips events)
  urlWatchTimer = setInterval(notifyRouteMaybeChanged, 400);
}

async function persistSettingsPatch(patch) {
  settings = { ...settings, ...patch };
  try {
    await chrome.storage.sync.set({ [STORAGE_KEY_SETTINGS]: settings });
  } catch {
    // ignore storage errors
  }
}

function toggleEnabled() {
  const next = fsm.toggle();
  persistSettingsPatch({ enabled: next });
}

function toggleBilingual() {
  const next = !settings.bilingualMode;
  settings = { ...settings, bilingualMode: next };
  persistSettingsPatch({ bilingualMode: next });
  if (fsm.state === PAGE_STATE.ACTIVE) {
    fsm.retranslate('bilingual_toggled');
  } else {
    syncHud();
  }
}

async function loadSettings() {
  try {
    const data = await chrome.storage.sync.get([STORAGE_KEY_SETTINGS]);
    if (data && data[STORAGE_KEY_SETTINGS]) {
      settings = { ...DEFAULT_SETTINGS, ...data[STORAGE_KEY_SETTINGS] };
    }
  } catch {
    settings = { ...DEFAULT_SETTINGS };
  }
}

function attachChromeListeners() {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync' || !changes[STORAGE_KEY_SETTINGS]?.newValue) return;
    const prev = settings;
    settings = { ...DEFAULT_SETTINGS, ...changes[STORAGE_KEY_SETTINGS].newValue };

    if (prev.enabled !== settings.enabled) {
      if (settings.enabled) fsm.resume();
      else fsm.pause();
      return;
    }

    if (
      prev.preferOnDeviceTranslator !== settings.preferOnDeviceTranslator ||
      prev.allowRemoteTranslation !== settings.allowRemoteTranslation ||
      prev.allowPrivateRepoRemoteTranslation !== settings.allowPrivateRepoRemoteTranslation ||
      prev.glossaryMode !== settings.glossaryMode ||
      prev.translateUI !== settings.translateUI ||
      prev.translateUiSentences !== settings.translateUiSentences ||
      prev.translateRelativeTime !== settings.translateRelativeTime ||
      prev.translateAbout !== settings.translateAbout ||
      prev.translateReadme !== settings.translateReadme ||
      prev.translateDiscussionsAndIssues !== settings.translateDiscussionsAndIssues ||
      prev.translateIssueListTitles !== settings.translateIssueListTitles ||
      prev.bilingualMode !== settings.bilingualMode
    ) {
      if (fsm.state === PAGE_STATE.ACTIVE) {
        fsm.retranslate('settings_changed');
      } else {
        syncHud();
      }
      return;
    }

    if (prev.showFloatingHud !== settings.showFloatingHud) {
      syncHud();
    }
  });

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || !msg.type) return false;
    // Only accept messages from our own extension background/popup. Fail closed when
    // the runtime id is known and the sender identity is missing or foreign.
    const runtimeId = chrome?.runtime?.id;
    if (runtimeId && (!sender?.id || sender.id !== runtimeId)) return false;
    if (!runtimeId && !sender?.id) return false;

    if (msg.type === MSG_TYPES.GET_PAGE_STATS) {
      sendResponse({
        ok: true,
        state: fsm.state,
        generation: fsm.generation,
        url: location.href,
        ui: domTranslator.getMetrics(),
        content: contentTranslator.getMetrics(),
      });
      return false;
    }

    if (msg.type === MSG_TYPES.TOGGLE_PAGE_ENABLED) {
      toggleEnabled();
      sendResponse({ ok: true, enabled: fsm.state === PAGE_STATE.ACTIVE });
      return false;
    }

    if (msg.type === MSG_TYPES.RETRANSLATE_PAGE) {
      if (fsm.state === PAGE_STATE.ACTIVE) {
        fsm.retranslate('manual_retranslate');
      }
      sendResponse({ ok: true });
      return false;
    }

    return false;
  });
}

async function boot() {
  await loadSettings();
  attachChromeListeners();
  attachNavigationHooks();

  let booted = false;
  const startWhenBodyReady = () => {
    if (!document.body) {
      requestAnimationFrame(startWhenBodyReady);
      return;
    }
    if (booted) return;
    booted = true;
    lastKnownHref = location.href;
    fsm.start(lastKnownHref, settings.enabled);
  };

  if (document.readyState === 'loading') {
    document.addEventListener(
      'DOMContentLoaded',
      () => {
        if (!booted) {
          startWhenBodyReady();
        } else if (fsm.state === PAGE_STATE.ACTIVE) {
          // Supplemental pass once full initial DOM is parsed (without invalidating generation)
          runFullPass(fsm.generation);
        }
      },
      { once: true }
    );
    startWhenBodyReady();
  } else {
    startWhenBodyReady();
  }
}

boot();
