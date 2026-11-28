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

const fsm = new PageControllerFSM({
  onActivate(gen) {
    runFullPass(gen);
    startObserver();
    syncHud();
  },
  onRouteActivated(gen) {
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

function startObserver() {
  if (mutationObserver || !document.body) return;

  mutationObserver = new MutationObserver((records) => {
    if (fsm.isMutating || fsm.state !== PAGE_STATE.ACTIVE) return;

    let hasAdded = false;
    for (let i = 0; i < records.length; i += 1) {
      const rec = records[i];
      if (rec.type === 'childList') {
        for (let j = 0; j < rec.addedNodes.length; j += 1) {
          const n = rec.addedNodes[j];
          if (n.nodeType === 1) {
            if (n.getAttribute?.('data-ghko-ignore') === 'true') continue;
            pendingRoots.add(n);
            hasAdded = true;
          } else if (n.nodeType === 3 && n.nodeValue && n.nodeValue.trim()) {
            pendingRoots.add(n);
            hasAdded = true;
          }
        }
      } else if (rec.type === 'characterData') {
        // Catch React in-place TextNode updates (e.g. "Star" -> "Starred")
        const target = rec.target;
        if (target && target.nodeType === 3 && target.nodeValue && target.nodeValue.trim()) {
          pendingRoots.add(target);
          hasAdded = true;
        }
      }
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

        let sawContentCandidate = false;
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
  });
}

function stopObserver() {
  if (mutationObserver) {
    mutationObserver.disconnect();
    mutationObserver = null;
  }
}

function notifyRouteMaybeChanged() {
  const href = location.href;
  if (href !== lastKnownHref) {
    lastKnownHref = href;
    // If Turbo swapped document.body, re-attach observer cleanly
    if (fsm.state === PAGE_STATE.ACTIVE) {
      stopObserver();
      startObserver();
    }
    fsm.onRouteChange(href);
  }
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
    if (href !== lastKnownHref) {
      lastKnownHref = href;
      if (fsm.state === PAGE_STATE.ACTIVE) {
        stopObserver();
        startObserver();
      }
      fsm.onRouteChange(href);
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

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return false;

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
