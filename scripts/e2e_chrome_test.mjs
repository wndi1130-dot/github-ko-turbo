/**
 * Live Chrome Extension E2E Verification on real github.com
 * Loads `dist/` into Playwright Chromium via `--load-extension`, navigates real pages,
 * verifies Tier 1 UI speed & coverage, Turbo/React SPA transitions, code protection,
 * Tier 2 README/About/Issue translation, Alt+K / Alt+B toggles, popup live sync,
 * and collects untranslated UI strings & UX audit diagnostics.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const SHOT_DIR = process.env.GHKO_SHOT_DIR || path.join(os.tmpdir(), 'github-ko-turbo-e2e-shots');

function findPlaywright() {
  if (process.env.PLAYWRIGHT_PATH && fs.existsSync(process.env.PLAYWRIGHT_PATH)) {
    return require(process.env.PLAYWRIGHT_PATH);
  }
  try {
    return require('playwright');
  } catch {
    // Fallback: locate cached playwright installed via `npx playwright`
    const npxCacheDir = path.join(process.env.LOCALAPPDATA || '', 'npm-cache', '_npx');
    if (fs.existsSync(npxCacheDir)) {
      for (const entry of fs.readdirSync(npxCacheDir)) {
        const candidate = path.join(npxCacheDir, entry, 'node_modules', 'playwright');
        if (fs.existsSync(candidate)) return require(candidate);
      }
    }
    throw new Error('Playwright not found. Install playwright or set PLAYWRIGHT_PATH.');
  }
}

function findChromiumExe() {
  if (process.env.CHROMIUM_EXE && fs.existsSync(process.env.CHROMIUM_EXE)) {
    return process.env.CHROMIUM_EXE;
  }
  const pwCache = path.join(process.env.LOCALAPPDATA || '', 'ms-playwright');
  if (fs.existsSync(pwCache)) {
    const dirs = fs
      .readdirSync(pwCache)
      .filter((d) => d.startsWith('chromium-'))
      .sort()
      .reverse();
    for (const dir of dirs) {
      const exe = path.join(pwCache, dir, 'chrome-win64', 'chrome.exe');
      if (fs.existsSync(exe)) return exe;
    }
  }
  return undefined;
}

const { chromium } = findPlaywright();

async function collectUntranslatedUiSample(page) {
  return page.evaluate(() => {
    const out = new Set();
    const selectors = [
      'header a, header button, header span',
      'nav a, nav button, nav span',
      '[role="tab"], [role="button"], button, summary',
      '.Layout-sidebar h2, .Layout-sidebar a, .Layout-sidebar span',
      '[class*="sidebarSection__"] h2, [class*="sidebarSection__"] a, [class*="sidebarSection__"] span',
      'table thead th',
    ];
    for (const sel of selectors) {
      document.querySelectorAll(sel).forEach((el) => {
        if (
          el.closest(
            '.markdown-body, pre, code, .react-directory-filename-column, .react-directory-commit-message, .ghko-hud, .ghko-section-bar, [data-hovercard-type="user"], [data-hovercard-type="repository"], .topic-tag'
          )
        ) {
          return;
        }
        for (const n of el.childNodes) {
          if (n.nodeType === 3) {
            const t = n.nodeValue.trim().replace(/\s+/g, ' ');
            if (t && t.length >= 2 && t.length <= 55 && /[A-Za-z]{2,}/.test(t) && !/[\uAC00-\uD7A3]/.test(t)) {
              // Exclude pure numbers/versions/repo names like react
              if (!/^(react|facebook|GitHub|Copilot|Codespaces|CodeQL|MIT|README|main|v?\d[\d.a-z-]*|[\d.,]+[kKmM]?)$/i.test(t)) {
                out.add(t);
              }
            }
          }
        }
      });
    }
    return Array.from(out).slice(0, 60);
  });
}

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ghko-e2e-'));
  const report = {
    startedAt: new Date().toISOString(),
    checks: {},
    pageErrors: [],
    consoleErrors: [],
    untranslatedAudit: {},
  };

  let context;
  try {
    context = await chromium.launchPersistentContext(userDataDir, {
      headless: false, // Full extension support; use headless=new via arg below
      executablePath: findChromiumExe(),
      viewport: { width: 1440, height: 900 },
      locale: 'en-US',
      args: [
        '--headless=new',
        `--disable-extensions-except=${DIST}`,
        `--load-extension=${DIST}`,
        '--no-sandbox',
      ],
    });

    // Wait for MV3 service worker to register and extract extensionId
    let [sw] = context.serviceWorkers();
    if (!sw) {
      sw = await context.waitForEvent('serviceworker', { timeout: 15000 });
    }
    const extId = new URL(sw.url()).host;
    report.extensionId = extId;
    report.checks.serviceWorkerLoaded = Boolean(extId);

    const page = await context.newPage();
    page.on('pageerror', (err) => {
      report.pageErrors.push({ url: page.url(), message: err.message });
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text();
        if (!text.includes('ERR_BLOCKED_BY_CLIENT')) {
          report.consoleErrors.push({ url: page.url(), text: text.slice(0, 200) });
        }
      }
    });

    // === 1. Repo Home ===
    await page.goto('https://github.com/facebook/react', { waitUntil: 'domcontentloaded', timeout: 35000 });
    await page.waitForTimeout(3500);

    const homeData = await page.evaluate(() => {
      const repoTabText = Array.from(document.querySelectorAll('nav[aria-label*="리포지토리"] a, nav[aria-label*="Repository"] a, [data-tab-item], [role="tab"]'))
        .map((e) => e.textContent.trim().replace(/\s+/g, ' '))
        .filter(Boolean);
      const allNavText = Array.from(document.querySelectorAll('nav a, nav span'))
        .map((e) => e.textContent.trim().replace(/\s+/g, ' '))
        .filter(Boolean);
      const hudEl = document.querySelector('.ghko-hud');
      const secBar = document.querySelector('.ghko-section-bar');
      const relTimes = Array.from(document.querySelectorAll('relative-time')).slice(0, 6).map((rt) => ({
        lang: rt.getAttribute('lang'),
        shadow: rt.shadowRoot?.textContent?.trim(),
        title: rt.getAttribute('title'),
      }));
      const aboutEl = document.querySelector('[class*="sidebarSection__"] p[class*="description__"]');
      const readmeParas = Array.from(document.querySelectorAll('.markdown-body p'))
        .slice(0, 6)
        .map((p) => ({
          translatedAttr: p.getAttribute('data-ghko-translated'),
          text: p.textContent.trim().slice(0, 120),
        }));
      const codeBlocks = Array.from(document.querySelectorAll('.markdown-body pre code'))
        .slice(0, 3)
        .map((c) => c.textContent.trim().slice(0, 80));
      const filenames = Array.from(document.querySelectorAll('.react-directory-filename-column a'))
        .slice(0, 10)
        .map((a) => a.textContent.trim());

      return {
        repoTabText: [...new Set(repoTabText)],
        navSample: [...new Set(allNavText)],
        hasHud: Boolean(hudEl),
        hudText: hudEl?.textContent?.trim(),
        hasSectionBar: Boolean(secBar),
        relTimes,
        aboutText: aboutEl?.textContent?.trim(),
        aboutTranslated: aboutEl?.getAttribute('data-ghko-translated'),
        readmeParas,
        codeBlocks,
        filenames,
      };
    });

    report.home = homeData;
    report.untranslatedAudit.repo_home = await collectUntranslatedUiSample(page);
    await page.screenshot({ path: path.join(SHOT_DIR, '01_repo_home_ko.png') });

    // Also scroll down to README and take screenshot so we visually inspect README translation!
    await page.evaluate(() => {
      document.querySelector('.markdown-body')?.scrollIntoView({ behavior: 'instant', block: 'start' });
    });
    await page.waitForTimeout(1200);
    const readmeHeadingAudit = await page.evaluate(() => {
      const h1 = document.querySelector('.markdown-body h1')?.textContent?.trim() || '';
      const h2s = Array.from(document.querySelectorAll('.markdown-body h2')).map((e) => e.textContent.trim());
      return { h1, h2s };
    });
    report.readmeHeadingAudit = readmeHeadingAudit;
    report.checks.readmeBrandNotMistranslated = !readmeHeadingAudit.h1.includes('반응');
    report.checks.readmeDocsHeadingAccurate =
      readmeHeadingAudit.h2s.includes('문서') && !readmeHeadingAudit.h2s.some((t) => t.includes('선적 서류'));
    await page.screenshot({ path: path.join(SHOT_DIR, '01b_readme_ko.png') });
    await page.evaluate(() => window.scrollTo(0, 0));

    // Verify key assertions on repo_home
    report.checks.homeNavTranslated =
      homeData.navSample.some((t) => t === '코드' || t.startsWith('코드')) &&
      homeData.navSample.some((t) => t === '이슈' || t.startsWith('이슈')) &&
      homeData.navSample.some((t) => t === '풀 리퀘스트' || t.startsWith('풀 리퀘스트'));
    report.checks.allRelativeTimesKorean =
      homeData.relTimes.length >= 4 &&
      homeData.relTimes.every((r) => r.lang === 'ko' && /전|어제|작년|지난|방금|월|일/.test(r.shadow || ''));
    report.checks.filenamesUntouched = homeData.filenames.some(
      (f) => f === 'packages' || f === 'package.json' || f === 'compiler' || f === 'README.md'
    );
    report.checks.aboutTranslated = /[\uAC00-\uD7A3]/.test(homeData.aboutText || '');
    report.checks.readmeTranslated = homeData.readmeParas.some((p) => /[\uAC00-\uD7A3]/.test(p.text));
    report.checks.codeBlocksProtected = homeData.codeBlocks.every((c) => !/[\uAC00-\uD7A3]/.test(c));

    // === 2. SPA Click Transition -> Issues ===
    const issuesLink = page.locator('a[href$="/issues"]').first();
    await issuesLink.click();
    await page.waitForURL(/\/issues/, { timeout: 15000 });
    await page.waitForTimeout(2200);

    const issuesData = await page.evaluate(() => {
      const searchBarText =
        document.querySelector('[class*="QueryBuilder"], [class*="SearchBar"], [data-testid="search-bar"], input[placeholder*="이슈"]')?.parentElement?.textContent || '';
      return {
        url: location.href,
        placeholders: Array.from(document.querySelectorAll('input[placeholder]')).map((i) => i.placeholder),
        buttons: Array.from(document.querySelectorAll('button, a'))
          .map((e) => e.textContent.trim().replace(/\s+/g, ' '))
          .filter((t) => ['라벨', '마일스톤', '작성자', '담당자', '최신순', '보기', '이슈', '다음', '이전', '나에게 할당됨', '내가 작성함'].includes(t)),
        searchQueryClean: !searchBarText.includes('state:열림') && !searchBarText.includes('is:이슈'),
        relSample: document.querySelector('relative-time')?.shadowRoot?.textContent?.trim(),
        hasHud: Boolean(document.querySelector('.ghko-hud')),
      };
    });
    report.issues = issuesData;
    report.untranslatedAudit.repo_issues = await collectUntranslatedUiSample(page);
    report.checks.spaIssuesTranslated = issuesData.buttons.length >= 4 && issuesData.hasHud;
    report.checks.searchQueryOperatorsProtected = issuesData.searchQueryClean;
    await page.screenshot({ path: path.join(SHOT_DIR, '02_issues_spa.png') });

    // === 3. Issue Detail (verify single section bar & translated sidebar) ===
    const issueHref = await page.evaluate(() => {
      const links = Array.from(document.querySelectorAll('a[href]'));
      const found = links.find((a) => /\/issues\/\d+$/.test(new URL(a.href, location.origin).pathname));
      return found ? found.href : null;
    });
    if (issueHref) {
      await page.goto(issueHref, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForTimeout(3000);
      const issueDetailData = await page.evaluate(() => ({
        url: location.href,
        titleText: document.querySelector('[data-testid="issue-title"], h1')?.textContent?.trim()?.slice(0, 120),
        sectionBars: document.querySelectorAll('.ghko-section-bar').length,
        markdownTopLevelBodies: Array.from(document.querySelectorAll('.markdown-body')).filter(
          (md) => !(md.parentElement && md.parentElement.closest('.markdown-body')) && md.textContent.trim().length >= 16
        ).length,
        sidebarHasKoreanEmptyStates:
          document.body.innerText.includes('담당자 없음') || document.body.innerText.includes('마일스톤 없음'),
        translatedMdBlocks: document.querySelectorAll('.markdown-body [data-ghko-translated="1"]').length,
        codeUnmodified: Array.from(document.querySelectorAll('.markdown-body pre code')).every(
          (c) => !/[\uAC00-\uD7A3]{4,}/.test(c.textContent)
        ),
      }));
      report.issueDetail = issueDetailData;
      report.checks.noDuplicateSectionBars =
        issueDetailData.sectionBars === issueDetailData.markdownTopLevelBodies && issueDetailData.sectionBars >= 1;
      report.checks.issueSidebarTranslated = issueDetailData.sidebarHasKoreanEmptyStates;
      report.untranslatedAudit.issue_detail = await collectUntranslatedUiSample(page);
      await page.screenshot({ path: path.join(SHOT_DIR, '03_issue_detail.png') });
    }

    // === 4. SPA Click -> Pull Requests ===
    await page.locator('a[href$="/pulls"]').first().click();
    await page.waitForURL(/\/pulls/, { timeout: 15000 });
    await page.waitForTimeout(2000);
    report.untranslatedAudit.repo_pulls = await collectUntranslatedUiSample(page);
    await page.screenshot({ path: path.join(SHOT_DIR, '04_pulls_spa.png') });

    // === 5. Code Blob View Protection (with retry if GitHub transiently returns 503) ===
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const resp = await page.goto('https://github.com/facebook/react/blob/main/package.json', {
        waitUntil: 'domcontentloaded',
        timeout: 30000,
      });
      await page.waitForTimeout(2200);
      if (resp && resp.status() < 500) break;
      await page.waitForTimeout(1500);
    }
    const blobData = await page.evaluate(() => {
      const codeArea = document.querySelector('#read-only-cursor-text-area, .react-code-lines, table.highlight');
      const codeText = codeArea ? (codeArea.value || codeArea.textContent || '') : '';
      const rawBtn = Array.from(document.querySelectorAll('a, button')).find((e) =>
        ['원본', 'Raw'].includes(e.textContent.trim())
      );
      const lineMeta = Array.from(document.querySelectorAll('div, span')).find((e) =>
        /줄 \(코드 \d+줄\)/.test(e.textContent)
      );
      return {
        rawBtnText: rawBtn?.textContent?.trim(),
        lineMetaText: lineMeta?.textContent?.trim()?.slice(0, 60),
        codeHasJsonName: codeText.includes('"name"') || codeText.includes('dependencies') || codeText.includes('scripts'),
        codeHasZeroKorean: !/[\uAC00-\uD7A3]/.test(codeText),
        hasSectionBar: document.querySelectorAll('.ghko-section-bar').length,
      };
    });
    report.blob = blobData;
    report.untranslatedAudit.repo_blob = await collectUntranslatedUiSample(page);
    report.checks.blobCodeProtected = blobData.codeHasJsonName && blobData.codeHasZeroKorean && blobData.hasSectionBar === 0;
    report.checks.blobUiTranslated = blobData.rawBtnText === '원본';
    await page.screenshot({ path: path.join(SHOT_DIR, '05_blob_code_safe.png') });

    // === 6. Back to Repo Home -> Test Alt+K Toggle Off -> On -> Alt+B Bilingual ===
    await page.goto('https://github.com/facebook/react', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(2200);

    // Press Alt+K to restore English
    await page.keyboard.press('Alt+KeyK');
    await page.waitForTimeout(500);
    const afterPause = await page.evaluate(() => ({
      hudLabel: document.querySelector('.ghko-hud-label')?.textContent?.trim(),
      navHasEnglishPR: Array.from(document.querySelectorAll('nav a, nav span')).some(
        (e) => e.textContent.trim() === 'Pull requests'
      ),
      relTimeLang: document.querySelector('relative-time')?.getAttribute('lang'),
      sectionBars: document.querySelectorAll('.ghko-section-bar').length,
      aboutText: document.querySelector('[class*="sidebarSection__"] p[class*="description__"]')?.textContent?.trim(),
    }));
    report.afterPause = afterPause;
    report.checks.toggleOffRestoresEnglish =
      afterPause.hudLabel === 'EN' &&
      afterPause.navHasEnglishPR &&
      afterPause.relTimeLang === null &&
      afterPause.sectionBars === 0 &&
      /library for web/i.test(afterPause.aboutText || '');

    // Toggle back ON via Alt+K
    await page.keyboard.press('Alt+KeyK');
    await page.waitForTimeout(1200);
    const afterResume = await page.evaluate(() => ({
      hudLabel: document.querySelector('.ghko-hud-label')?.textContent?.trim(),
      navHasKoreanPR: Array.from(document.querySelectorAll('nav a, nav span')).some(
        (e) => e.textContent.trim() === '풀 리퀘스트'
      ),
      aboutText: document.querySelector('[class*="sidebarSection__"] p[class*="description__"]')?.textContent?.trim(),
    }));
    report.afterResume = afterResume;
    report.checks.toggleOnRestoresKorean =
      afterResume.hudLabel === '한글' &&
      afterResume.navHasKoreanPR &&
      /[\uAC00-\uD7A3]/.test(afterResume.aboutText || '');

    // Toggle Bilingual mode via Alt+B and scroll to README to inspect visually!
    await page.keyboard.press('Alt+KeyB');
    await page.evaluate(() => {
      document.querySelector('.markdown-body')?.scrollIntoView({ behavior: 'instant', block: 'start' });
    });
    await page.waitForTimeout(2200);
    const afterBilingual = await page.evaluate(() => ({
      bilingualBlocks: document.querySelectorAll('.ghko-bilingual-block').length,
      hudBiActive: document.querySelector('.ghko-hud-sub')?.classList.contains('is-active'),
    }));
    report.afterBilingual = afterBilingual;
    report.checks.bilingualModeWorks = afterBilingual.bilingualBlocks > 0 && afterBilingual.hudBiActive;
    await page.screenshot({ path: path.join(SHOT_DIR, '06_bilingual_mode.png') });

    // Turn bilingual back off so default setting stays clean
    await page.keyboard.press('Alt+KeyB');
    await page.waitForTimeout(800);

    // === 7. Popup UI & Live Glossary Mode Switch ===
    const popupPage = await context.newPage();
    await popupPage.goto(`chrome-extension://${extId}/popup/popup.html`, { waitUntil: 'domcontentloaded' });
    await popupPage.waitForTimeout(800);
    await popupPage.screenshot({ path: path.join(SHOT_DIR, '07_popup_ui.png') });

    // Click 'easy' glossary mode in popup -> verify GitHub tab updates live!
    await popupPage.click('.seg-btn[data-mode="easy"]');
    await page.waitForTimeout(900);
    const easyCheck = await page.evaluate(() =>
      Array.from(document.querySelectorAll('nav a, nav span')).some((e) => e.textContent.trim() === '병합 요청(PR)')
    );
    report.checks.popupLiveEasyModeSync = easyCheck;

    // Restore back to 'dev' mode
    await popupPage.click('.seg-btn[data-mode="dev"]');
    await page.waitForTimeout(500);
    const popupStats = await popupPage.evaluate(() => ({
      scan: document.getElementById('stat-scan')?.textContent,
      counts: document.getElementById('stat-counts')?.textContent,
      cache: document.getElementById('stat-cache')?.textContent,
      ondevice: document.getElementById('stat-ondevice')?.textContent,
    }));
    report.popupStats = popupStats;
    report.checks.popupShowsLiveTabMetrics =
      Boolean(popupStats.scan) && popupStats.scan.endsWith('ms') && popupStats.counts.includes('UI');

    // === 8. Simulated Logged-in 2026 Dashboard Fixture (intercepted on github.com) ===
    // Verifies all user-reported dashboard items: 2FA alert banner, "Type / to search",
    // "New" badge vs button, Copilot prompt placeholder, changelog entries, and PR meta lines!
    await page.route('https://github.com/?ghko_dashboard_fixture=1', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><html lang="en" data-color-mode="dark" data-dark-theme="dark"><head><title>GitHub</title>
        <style>body{background:#0d1117;color:#e6edf3;font-family:system-ui,sans-serif;padding:24px;}
        .flash{background:#2d2209;border:1px solid #9e6a03;padding:12px 16px;border-radius:6px;margin-bottom:16px;display:flex;justify-content:space-between;align-items:center;}
        .card{background:#161b22;border:1px solid #30363d;padding:16px;border-radius:8px;margin-bottom:16px;}
        .Label{display:inline-block;padding:2px 8px;border:1px solid #238636;border-radius:999px;font-size:12px;color:#3fb950;}
        button{background:#21262d;color:#e6edf3;border:1px solid #30363d;padding:6px 12px;border-radius:6px;}
        textarea{width:100%;background:#0d1117;color:#e6edf3;border:1px solid #30363d;padding:10px;border-radius:6px;}
        .grid{display:grid;grid-template-columns:2fr 1fr;gap:16px;}</style></head>
        <body>
          <header class="card" style="display:flex;justify-content:space-between;align-items:center;">
            <strong>Dashboard</strong>
            <button type="button" id="search-btn"><span>Type </span><kbd>/</kbd><span> to search</span></button>
          </header>
          <div class="flash" role="alert" id="banner-2fa">
            <span>Please configure another 2FA method to reduce your risk of permanent account lockout. If you use SMS for 2FA, we strongly recommend against SMS as it is prone to fraud and delivery may be unreliable depending on your region.</span>
            <a href="/settings/security"><button>View 2FA settings</button></a>
          </div>
          <div class="grid">
            <main>
              <div class="card">
                <h1 id="greeting">Good evening, wndi1130-dot!</h1>
                <textarea id="copilot-input" placeholder="Ask anything or type @ to add context"></textarea>
                <div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap;">
                  <button>Ask</button><button>All repositories</button><button>Auto</button>
                  <span>Optimized for: Balance</span>
                  <button>Debug</button><button>Agent</button><button>Create issue</button><button>Write code</button>
                </div>
              </div>
              <div class="card" id="promo-card">
                <strong>The GitHub Copilot app</strong> <span class="Label" id="new-badge">New</span>
                <p id="promo-desc">An agent-driven desktop experience built natively on GitHub.</p>
                <button>Download for Windows</button>
              </div>
              <div class="card">
                <h2>Pull requests</h2>
                <div id="pr-meta">wndi1130-dot/gwjjebi-quantum#1 · Opened by wndi1130-dot · Updated <relative-time datetime="2026-11-28T13:00:00Z">6 hours ago</relative-time></div>
              </div>
            </main>
            <aside class="card dashboard-changelog">
              <h3>Latest from our changelog</h3>
              <ul>
                <li><a href="https://github.blog/changelog/1" id="cl-1">Copilot code review billing will default to the organization</a></li>
                <li><a href="https://github.blog/changelog/2" id="cl-2">More predictable notifications on GitHub.com</a></li>
                <li><a href="https://github.blog/changelog/3" id="cl-3">Issue statuses and repository boards are now in public preview</a></li>
                <li><a href="https://github.blog/changelog/4" id="cl-4">Secret scanning reduces false positives for Slack</a></li>
              </ul>
              <a href="https://github.blog/changelog">View changelog →</a>
            </aside>
          </div>
        </body></html>`,
      });
    });

    await page.goto('https://github.com/?ghko_dashboard_fixture=1', { waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.waitForTimeout(2600);
    const dashData = await page.evaluate(() => ({
      searchBtn: document.getElementById('search-btn')?.textContent?.trim(),
      greeting: document.getElementById('greeting')?.textContent?.trim(),
      placeholder: document.getElementById('copilot-input')?.getAttribute('placeholder'),
      newBadge: document.getElementById('new-badge')?.textContent?.trim(),
      banner2fa: document.querySelector('#banner-2fa span')?.textContent?.trim(),
      promoDesc: document.getElementById('promo-desc')?.textContent?.trim(),
      prMeta: document.getElementById('pr-meta')?.textContent?.trim(),
      changelogs: ['cl-1', 'cl-2', 'cl-3', 'cl-4'].map((id) => document.getElementById(id)?.textContent?.trim()),
    }));
    report.dashboardFixture = dashData;
    report.checks.dashboardSearchNoMistranslation =
      !dashData.searchBtn.includes('유형') && dashData.searchBtn.includes('키로 검색');
    report.checks.dashboardNewBadgeAccurate = dashData.newBadge === '신규';
    report.checks.dashboardGreetingAndPlaceholder =
      dashData.greeting.includes('좋은 저녁이에요') && dashData.placeholder.includes('컨텍스트');
    report.checks.dashboardBannerAndChangelogTranslated =
      /[\uAC00-\uD7A3]/.test(dashData.banner2fa || '') &&
      /[\uAC00-\uD7A3]/.test(dashData.promoDesc || '') &&
      dashData.changelogs.every((c) => /[\uAC00-\uD7A3]/.test(c || ''));
    report.checks.dashboardPrMetaTranslated =
      dashData.prMeta.includes('열음:') && dashData.prMeta.includes('업데이트');
    await page.screenshot({ path: path.join(SHOT_DIR, '08_dashboard_fixture_ko.png') });
    await page.unroute('https://github.com/?ghko_dashboard_fixture=1');

    // === 9. Live GitHub Trending & Profile Verification (Tier 1 + Tier 1.5) ===
    await page.goto('https://github.com/trending', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(2500);
    await page.screenshot({ path: path.join(SHOT_DIR, '09_trending_ko.png') });

    report.checks.zeroPageErrors = report.pageErrors.length === 0;
  } finally {
    if (context) await context.close().catch(() => {});
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }

  const outFile = path.join(SHOT_DIR, 'e2e_report.json');
  fs.writeFileSync(outFile, JSON.stringify(report, null, 2), 'utf8');
  console.log(JSON.stringify({ checks: report.checks, pageErrors: report.pageErrors, popupStats: report.popupStats, outFile }, null, 2));

  const failed = Object.entries(report.checks).filter(([, ok]) => !ok);
  if (failed.length > 0) {
    console.error('FAILED CHECKS:', failed.map(([k]) => k));
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
