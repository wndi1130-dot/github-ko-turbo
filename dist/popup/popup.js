import { DEFAULT_SETTINGS, MSG_TYPES, STORAGE_KEY_SETTINGS } from '../shared/constants.js';

const els = {
  enabled: document.getElementById('opt-enabled'),
  ui: document.getElementById('opt-ui'),
  uiSentences: document.getElementById('opt-ui-sentences'),
  reltime: document.getElementById('opt-reltime'),
  about: document.getElementById('opt-about'),
  readme: document.getElementById('opt-readme'),
  issues: document.getElementById('opt-issues'),
  issueList: document.getElementById('opt-issue-list'),
  bilingual: document.getElementById('opt-bilingual'),
  hud: document.getElementById('opt-hud'),
  remote: document.getElementById('opt-remote'),
  remotePrivate: document.getElementById('opt-remote-private'),
  segBtns: Array.from(document.querySelectorAll('.seg-btn')),
  statScan: document.getElementById('stat-scan'),
  statCounts: document.getElementById('stat-counts'),
  statCache: document.getElementById('stat-cache'),
  statOnDevice: document.getElementById('stat-ondevice'),
  btnRetranslate: document.getElementById('btn-retranslate'),
  btnClearCache: document.getElementById('btn-clear-cache'),
  btnDownloadOnDevice: document.getElementById('btn-download-ondevice'),
  statusMsg: document.getElementById('status-msg'),
};

let currentSettings = { ...DEFAULT_SETTINGS };

function renderSettings(s) {
  els.enabled.checked = Boolean(s.enabled);
  els.ui.checked = Boolean(s.translateUI);
  els.uiSentences.checked = Boolean(s.translateUiSentences);
  els.reltime.checked = Boolean(s.translateRelativeTime);
  els.about.checked = Boolean(s.translateAbout);
  els.readme.checked = Boolean(s.translateReadme);
  els.issues.checked = Boolean(s.translateDiscussionsAndIssues);
  els.issueList.checked = Boolean(s.translateIssueListTitles);
  els.bilingual.checked = Boolean(s.bilingualMode);
  els.hud.checked = Boolean(s.showFloatingHud);
  els.remote.checked = s.allowRemoteTranslation !== false;
  els.remotePrivate.checked = s.allowPrivateRepoRemoteTranslation === true;
  // Private-repo opt-in is meaningless (and confusing) when remote translation is off.
  els.remotePrivate.disabled = s.allowRemoteTranslation === false;

  for (const btn of els.segBtns) {
    btn.classList.toggle('active', btn.dataset.mode === s.glossaryMode);
  }
}

async function savePatch(patch) {
  currentSettings = { ...currentSettings, ...patch };
  renderSettings(currentSettings);
  await chrome.storage.sync.set({ [STORAGE_KEY_SETTINGS]: currentSettings });
}

async function getActiveGitHubTab() {
  const activeTabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const active = activeTabs[0];
  if (active && typeof active.id === 'number' && active.url && active.url.startsWith('https://github.com/')) {
    return active;
  }
  // Fallback: when popup is opened in its own tab/window (e.g., debugging or detached),
  // find the most recent GitHub tab in the current window.
  const ghTabs = await chrome.tabs.query({ url: 'https://github.com/*', currentWindow: true });
  return ghTabs[0] || null;
}

async function refreshStats() {
  // 1. Service Worker cache stats
  try {
    const cacheResp = await chrome.runtime.sendMessage({ type: MSG_TYPES.GET_CACHE_STATS });
    if (cacheResp && cacheResp.ok) {
      els.statCache.textContent = `${cacheResp.persistentEntries}건 (${cacheResp.breakerState})`;
    }
  } catch {
    els.statCache.textContent = '-';
  }

  // 2. Active GitHub tab stats
  const tab = await getActiveGitHubTab();
  if (tab) {
    try {
      const pageResp = await chrome.tabs.sendMessage(tab.id, { type: MSG_TYPES.GET_PAGE_STATS });
      if (pageResp && pageResp.ok) {
        els.statScan.textContent = `${pageResp.ui.lastScanMs}ms`;
        els.statCounts.textContent = `UI ${pageResp.ui.translatedTextNodes} · 본문 ${pageResp.content.translatedBlocks}`;
      }
    } catch {
      els.statScan.textContent = '새로고침 필요';
    }
  } else {
    els.statScan.textContent = 'GitHub 탭 아님';
    els.statCounts.textContent = '-';
  }

  // 3. Chrome Built-in On-Device Translator availability
  try {
    if ('Translator' in self && typeof self.Translator.availability === 'function') {
      const st = await self.Translator.availability({ sourceLanguage: 'en', targetLanguage: 'ko' });
      const labels = {
        available: '사용 가능 (로컬)',
        readily: '사용 가능 (로컬)',
        downloadable: '다운로드 가능',
        downloading: '다운로드 중...',
        unavailable: '미지원 (자동 폴백)',
      };
      els.statOnDevice.textContent = labels[st] || st;
      els.btnDownloadOnDevice.classList.toggle('hidden', st !== 'downloadable');
    } else {
      els.statOnDevice.textContent = '미지원 (자동 폴백)';
    }
  } catch {
    els.statOnDevice.textContent = '자동 폴백';
  }
}

async function init() {
  const data = await chrome.storage.sync.get([STORAGE_KEY_SETTINGS]);
  currentSettings = { ...DEFAULT_SETTINGS, ...(data[STORAGE_KEY_SETTINGS] || {}) };
  renderSettings(currentSettings);
  await refreshStats();

  els.enabled.addEventListener('change', () => savePatch({ enabled: els.enabled.checked }));
  els.ui.addEventListener('change', () => savePatch({ translateUI: els.ui.checked }));
  els.uiSentences.addEventListener('change', () => savePatch({ translateUiSentences: els.uiSentences.checked }));
  els.reltime.addEventListener('change', () => savePatch({ translateRelativeTime: els.reltime.checked }));
  els.about.addEventListener('change', () => savePatch({ translateAbout: els.about.checked }));
  els.readme.addEventListener('change', () => savePatch({ translateReadme: els.readme.checked }));
  els.issues.addEventListener('change', () => savePatch({ translateDiscussionsAndIssues: els.issues.checked }));
  els.issueList.addEventListener('change', () => savePatch({ translateIssueListTitles: els.issueList.checked }));
  els.bilingual.addEventListener('change', () => savePatch({ bilingualMode: els.bilingual.checked }));
  els.hud.addEventListener('change', () => savePatch({ showFloatingHud: els.hud.checked }));
  els.remote.addEventListener('change', () => savePatch({ allowRemoteTranslation: els.remote.checked }));
  els.remotePrivate.addEventListener('change', () =>
    savePatch({ allowPrivateRepoRemoteTranslation: els.remotePrivate.checked })
  );

  for (const btn of els.segBtns) {
    btn.addEventListener('click', () => savePatch({ glossaryMode: btn.dataset.mode }));
  }

  els.btnRetranslate.addEventListener('click', async () => {
    const tab = await getActiveGitHubTab();
    if (!tab) {
      els.statusMsg.textContent = '현재 활성 탭이 GitHub 페이지가 아닙니다.';
      return;
    }
    try {
      await chrome.tabs.sendMessage(tab.id, { type: MSG_TYPES.RETRANSLATE_PAGE });
      els.statusMsg.textContent = '현재 탭을 다시 번역했어요.';
      setTimeout(refreshStats, 250);
    } catch {
      els.statusMsg.textContent = '페이지를 새로고침한 뒤 다시 시도해 주세요.';
    }
  });

  els.btnClearCache.addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: MSG_TYPES.CLEAR_CACHE });
    els.statusMsg.textContent = '영구 번역 캐시를 비웠습니다.';
    await refreshStats();
  });

  els.btnDownloadOnDevice.addEventListener('click', async () => {
    if (!('Translator' in self)) return;
    els.btnDownloadOnDevice.disabled = true;
    els.btnDownloadOnDevice.textContent = '온디바이스 모델 준비 중...';
    try {
      await self.Translator.create({
        sourceLanguage: 'en',
        targetLanguage: 'ko',
        monitor(m) {
          m.addEventListener('downloadprogress', (e) => {
            const pct = Math.round((e.loaded || 0) * 100);
            els.btnDownloadOnDevice.textContent = `모델 다운로드 중 (${pct}%)`;
          });
        },
      });
      els.statusMsg.textContent = '온디바이스 번역 모델 준비 완료!';
      els.btnDownloadOnDevice.classList.add('hidden');
      await refreshStats();
    } catch (err) {
      els.btnDownloadOnDevice.disabled = false;
      els.btnDownloadOnDevice.textContent = 'Chrome 온디바이스 한/영 모델 받기';
      els.statusMsg.textContent = `모델 준비 실패(자동 폴백 유지): ${err?.message || '오류'}`;
    }
  });
}

init();
