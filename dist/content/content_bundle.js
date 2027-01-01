/* Built by scripts/build.mjs — GitHub KO Turbo */
(function () {
'use strict';

/* ===== shared/constants.js ===== */
/**
 * Shared constants, default settings, message types, and DOM protection rules.
 */

const STORAGE_KEY_SETTINGS = 'ghko_settings_v1';
const STORAGE_KEY_CACHE_PREFIX = 'ghko_tc_';
const STORAGE_KEY_CACHE_INDEX = 'ghko_tc_index_v1';

const DEFAULT_SETTINGS = Object.freeze({
  enabled: true,
  glossaryMode: 'dev', // 'dev' | 'easy'
  translateUI: true,
  translateUiSentences: true, // Tier 1.5: auto-translate unmatched UI banners, changelogs, notices
  translateRelativeTime: true,
  translateAbout: true,
  translateReadme: true,
  translateDiscussionsAndIssues: true,
  translateIssueListTitles: false,
  bilingualMode: false, // false: in-place replace, true: show Korean under original in markdown
  showFloatingHud: true,
  preferOnDeviceTranslator: true,
  // Privacy: remote (Google Translate) calls are only safe for public GitHub content.
  // Private repos, GitHub Enterprise and unknown hosts never auto-leave the device.
  allowRemoteTranslation: true,
  allowPrivateRepoRemoteTranslation: false,
});

const MSG_TYPES = Object.freeze({
  TRANSLATE_BATCH: 'GHKO_TRANSLATE_BATCH',
  GET_CACHE_STATS: 'GHKO_GET_CACHE_STATS',
  CLEAR_CACHE: 'GHKO_CLEAR_CACHE',
  GET_PAGE_STATS: 'GHKO_GET_PAGE_STATS',
  TOGGLE_PAGE_ENABLED: 'GHKO_TOGGLE_PAGE_ENABLED',
  RETRANSLATE_PAGE: 'GHKO_RETRANSLATE_PAGE',
  SETTINGS_UPDATED: 'GHKO_SETTINGS_UPDATED',
});

/**
 * Tags that must NEVER be entered during UI or content translation.
 */
const SKIP_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'SVG',
  'PATH',
  'CODE',
  'PRE',
  'KBD',
  'SAMP',
  'VAR',
  'TEXTAREA',
  'INPUT',
  'SELECT',
  'OPTION',
  'CANVAS',
  'IFRAME',
  'OBJECT',
  'EMBED',
  'AUDIO',
  'VIDEO',
  'MATH',
  'TEMPLATE',
]);

/**
 * CSS selectors whose entire subtrees are protected from UI local translation.
 * Prevents translating source code, filenames, commit messages, user markdown,
 * branch/tag names, usernames, and user-editable regions.
 */
const UI_IGNORE_SELECTORS = [
  '[translate="no"]',
  '.notranslate',
  '[contenteditable="true"]',
  '[contenteditable=""]',
  '[contenteditable="plaintext-only"]',
  '[data-ghko-ignore="true"]',
  '.ghko-hud',
  '.ghko-section-bar',
  '.ghko-bilingual-block',
  // Code viewers & diffs
  'pre',
  'code',
  '.highlight',
  '.blob-code',
  '.blob-code-inner',
  '.blob-wrapper',
  '.react-code-lines',
  '.react-blob-print-hide',
  '[data-testid="code-cell"]',
  '[data-testid="read-only-cursor-text-area"]',
  '.diff-table',
  '.file-diff-split',
  // Markdown & user prose (handled selectively by Tier 2, never blindly by Tier 1)
  '.markdown-body',
  '.comment-body',
  '.js-comment-body',
  // File tree, filenames, commit messages, repository/user identifiers
  '.react-directory-filename-column',
  '.react-directory-commit-message',
  '.react-directory-truncate',
  '[data-testid="file-tree"]',
  '[data-testid="repos-file-tree-container"]',
  '[data-testid="commit-row-item"]',
  '[data-testid="latest-commit-details"]',
  '.commit-title',
  '.commit-desc',
  '.author',
  '[data-hovercard-type="user"]',
  '[data-hovercard-type="organization"]',
  '[data-hovercard-type="repository"]',
  '[data-testid="issue-pr-title-link"]',
  '.js-navigation-open.markdown-title',
  // Repo owner/name header breadcrumb
  '[itemprop="author"]',
  '[itemprop="name"]',
  // Branch / ref / code search query chips & GitHub QueryBuilder filter overlays
  '.ref-selector-button-text-container',
  '[data-testid="anchor-button"] .prc-Button-Label-pTQ3x',
  'query-builder',
  '.QueryBuilder',
  '[class*="QueryBuilder"]',
  '[class*="SearchBar"]',
  '[class*="FilterInput"]',
  '[class*="styled-input"]',
  '[data-testid="search-bar"]',
  '[data-testid="list-view-search-input"]',
  '[role="combobox"]',
  // Topic tags & language/branch chips (leave tech names untouched)
  '.topic-tag',
  '[itemprop="programmingLanguage"]',
  '.branch-name',
  '.commit-ref',
  '.head-ref',
  '.base-ref',
  '.css-truncate-target.user',
  '.file-header .file-info a',
  '.ActionListItem-label code',
];

const UI_IGNORE_SELECTOR = UI_IGNORE_SELECTORS.join(',');

/**
 * Attributes translated safely in Tier 1 (only on non-ignored elements).
 */
const TRANSLATABLE_ATTRS = ['placeholder', 'aria-label', 'title'];

/**
 * Routes where GitHub shows code or diffs as the primary artifact.
 * Tier 1 UI translation still works on chrome/headers, while Tier 2 auto-prose
 * skips raw code views automatically.
 */
function classifyGitHubRoute(pathname) {
  const path = String(pathname || '/');
  if (path === '/' || path === '') return 'home';
  if (/^\/(explore|trending|topics|collections|events|sponsors)(\/|$)/.test(path)) return 'explore';
  if (/^\/search(\/|$)/.test(path)) return 'search';
  if (/^\/notifications(\/|$)/.test(path)) return 'notifications';
  if (/^\/settings(\/|$)/.test(path)) return 'settings';
  if (/^\/[^/]+\/[^/]+\/blob\//.test(path)) return 'repo_blob';
  if (/^\/[^/]+\/[^/]+\/tree\//.test(path)) return 'repo_tree';
  if (/^\/[^/]+\/[^/]+\/issues\/\d+/.test(path)) return 'issue_detail';
  if (/^\/[^/]+\/[^/]+\/issues(\/|$)/.test(path)) return 'repo_issues';
  if (/^\/[^/]+\/[^/]+\/pull\/\d+/.test(path)) return 'pr_detail';
  if (/^\/[^/]+\/[^/]+\/pulls(\/|$)/.test(path)) return 'repo_pulls';
  if (/^\/[^/]+\/[^/]+\/discussions(\/|$)/.test(path)) return 'repo_discussions';
  if (/^\/[^/]+\/[^/]+\/releases(\/|$)/.test(path)) return 'repo_releases';
  if (/^\/[^/]+\/[^/]+\/actions(\/|$)/.test(path)) return 'repo_actions';
  if (/^\/[^/]+\/[^/]+\/commits(\/|$)/.test(path)) return 'repo_commits';
  if (/^\/[^/]+\/[^/]+\/commit\//.test(path)) return 'commit_detail';
  if (/^\/[^/]+\/[^/]+\/settings(\/|$)/.test(path)) return 'repo_settings';
  if (/^\/[^/]+\/[^/]+\/?$/.test(path)) return 'repo_home';
  if (/^\/[^/]+\/?$/.test(path)) return 'profile';
  return 'other';
}


/* ===== shared/text_guard.js ===== */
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
function isMostlyKorean(text) {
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
function isCodeOrIdentifierLike(text) {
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
function shouldTranslateProse(text) {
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

function containsObviousSecret(text) {
  if (typeof text !== 'string' || !text) return false;
  return OBVIOUS_SECRET_RE.test(text);
}

function maskProtectedTokens(text) {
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
function unmaskProtectedTokens(translated, tokens, fallbackText) {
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
function hashTextKey(text) {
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


/* ===== shared/dictionary.js ===== */
/**
 * 2026 GitHub UI Korean Dictionary & Pre-checked Regex Pattern Engine.
 * Supports two terminology presets:
 *  - 'dev'  : Natural Korean developer terminology (리포지토리, 브랜치, 풀 리퀘스트, 커밋)
 *  - 'easy' : Beginner-friendly Korean terminology (저장소, 분기, 병합 요청, 변경 기록)
 */

const COMMON_UI = {
  // Global header & marketing nav (verified from live github.com 2026 DOM)
  'Sign in': '로그인',
  'Sign up': '회원가입',
  'Sign out': '로그아웃',
  'Skip to content': '본문으로 건너뛰기',
  'Reload': '새로고침',
  'Dashboard': '대시보드',
  'Home': '홈',
  'Homepage': '홈페이지',
  'GitHub Homepage': 'GitHub 홈페이지',
  'Navigation Menu': '탐색 메뉴',
  'Close navigation menu': '탐색 메뉴 닫기',
  'Toggle navigation': '탐색 토글',
  'Open navigation menu': '탐색 메뉴 열기',
  'Products': '제품',
  'Platform': '플랫폼',
  'Solutions': '솔루션',
  'Developers': '개발자',
  'Businesses': '비즈니스',
  'Resources': '리소스',
  'Open Source': '오픈소스',
  'Enterprise': '엔터프라이즈',
  'Enterprises': '엔터프라이즈',
  'Pricing': '요금제',
  'Marketplace': '마켓플레이스',
  'Search': '검색',
  'Search or jump to...': '검색 또는 이동...',
  'Search or jump to, type / to search': '검색 또는 이동 (/ 키로 검색)',
  'Type / to search': '/ 키로 검색',
  'to search': '키로 검색',
  'Create new...': '새로 만들기...',
  'Create new': '새로 만들기',
  'New': '새로 만들기',
  'New repository': '새 리포지토리',
  'Import repository': '리포지토리 가져오기',
  'New codespace': '새 Codespace',
  'New gist': '새 Gist',
  'New organization': '새 조직',
  'New project': '새 프로젝트',
  'Set status': '상태 설정',
  'Your Copilot': '내 Copilot',
  'GitHub Docs': 'GitHub 문서',
  'GitHub Support': 'GitHub 지원',
  'GitHub Community': 'GitHub 커뮤니티',
  'Notifications': '알림',
  'Unread': '읽지 않음',
  'Inbox': '받은 편지함',
  'Saved': '저장됨',
  'Done': '완료',
  'All': '전체',
  'Participating': '참여 중',
  'Mentions': '멘션',
  'Your profile': '내 프로필',
  'Your repositories': '내 리포지토리',
  'Your projects': '내 프로젝트',
  'Your stars': '내 스타',
  'Your gists': '내 Gist',
  'Your organizations': '내 조직',
  'Your enterprises': '내 엔터프라이즈',
  'Your sponsors': '내 스폰서',
  'Try Enterprise': '엔터프라이즈 체험',
  'Feature preview': '기능 미리보기',
  'Appearance': '테마 및 모양',
  'Accessibility': '접근성',
  'Upgrade': '업그레이드',
  'Help': '도움말',
  'Support': '지원',
  'Customer support': '고객 지원',
  'Build & Ship': '빌드 및 배포',
  'CI/CD and automation': 'CI/CD 및 자동화',
  'Code Quality': '코드 품질',
  'Quality analysis, fixes, and enforcement': '품질 분석, 수정 및 규칙 적용',
  'Cloud development environments': '클라우드 개발 환경',
  'Secure': '보안',
  'Code Security': '코드 보안',
  'Vulnerability detection and remediation': '취약점 탐지 및 조치',
  'Secret Protection': '시크릿 보호',
  'Secret scanning and leak prevention': '시크릿 스캔 및 유출 방지',
  'All Features': '모든 기능',
  'Learn': '학습',
  'Documentation': '문서',
  'Training': '교육',
  'Certifications': '자격증',
  'Build': '빌드',
  'Build with Copilot': 'Copilot으로 개발하기',
  'Customize Copilot': 'Copilot 맞춤 설정',
  'Integrations': '연동 앱',
  'Explore': '탐색',
  'Trending': '트렌딩',
  'Trending repos': '인기 리포지토리',
  'Topics': '토픽',
  'Collections': '컬렉션',
  'Events': '이벤트',
  'GitHub Sponsors': 'GitHub 스폰서',
  'Developer articles': '개발자 아티클',
  'Changelog': '변경 로그',
  'By Stage': '단계별',
  'Team': '팀',
  'Startups': '스타트업',
  'Nonprofits': '비영리 단체',
  'By Industry': '산업별',
  'Healthcare': '헬스케어',
  'Financial services': '금융 서비스',
  'Manufacturing': '제조',
  'Government': '정부·공공',
  'See all industries': '모든 산업 보기',
  'Evaluate GitHub': 'GitHub 살펴보기',
  'Why GitHub': '왜 GitHub인가',
  'Customer Stories': '고객 사례',
  'Business insights': '비즈니스 인사이트',
  'Trust Center': '신뢰 센터',
  'Add-ons': '부가 기능',
  'Learn & Connect': '학습 및 소통',
  'Resource center': '리소스 센터',
  'Blog': '블로그',
  'Events & webinars': '이벤트 및 웨비나',
  'Community Forum': '커뮤니티 포럼',
  'GitHub Status': 'GitHub 상태',
  'Company': '회사',
  'Partners': '파트너',
  'Repository hosting, code review, and collaboration': '리포지토리 호스팅, 코드 리뷰 및 협업',
  'AI coding agent for tasks, projects, and automated work': '작업·프로젝트·자동화를 돕는 AI 코딩 에이전트',
  'Enterprise-grade code security': '엔터프라이즈급 코드 보안',
  'Enterprise-grade AI features': '엔터프라이즈급 AI 기능',
  'Enterprise-grade 24/7 support': '엔터프라이즈급 24/7 지원',
  'Premium Support': '프리미엄 지원',
  'Copilot for business': '비즈니스용 Copilot',
  'GitHub Advanced Security': 'GitHub 고급 보안',

  // Repository navigation tabs & chrome
  'Repository navigation': '리포지토리 탐색',
  'Repository files navigation': '리포지토리 파일 탐색',
  'Code': '코드',
  'Issues': '이슈',
  'Pull requests': '풀 리퀘스트',
  'Discussions': '토론',
  'Actions': '액션',
  'Projects': '프로젝트',
  'Wiki': '위키',
  'Security': '보안',
  'Security and quality': '보안 및 품질',
  'Insights': '인사이트',
  'Settings': '설정',
  'Models': '모델',
  'More': '더보기',
  'Overview': '개요',
  'Repositories': '리포지토리',
  'Packages': '패키지',
  'Stars': '스타',
  'People': '구성원',
  'Teams': '팀',
  'Sponsoring': '후원 중',
  'Sponsors': '스폰서',

  // Repo header badges & actions
  'Public': '공개',
  'Private': '비공개',
  'Internal': '내부 전용',
  'Public template': '공개 템플릿',
  'Public archive': '공개 보관됨',
  'Private archive': '비공개 보관됨',
  'Pin': '고정',
  'Unpin': '고정 해제',
  'Watch': '구독',
  'Unwatch': '구독 해제',
  'Watching': '구독 중',
  'Fork': '포크',
  'Forks': '포크',
  'forks': '포크',
  'Star': '스타',
  'Starred': '스타됨',
  'Unstar': '스타 해제',
  'stars': '스타',
  'Watchers': '구독자',
  'watching': '구독 중',
  'Sponsor': '후원',
  'Use this template': '이 템플릿 사용',
  'Create a new repository': '새 리포지토리 만들기',
  'You must be signed in to change notification settings': '알림 설정을 변경하려면 로그인해야 합니다',
  'You must be signed in to star a repository': '스타를 누르려면 로그인해야 합니다',
  'You must be signed in to fork a repository': '포크하려면 로그인해야 합니다',
  'You must be signed in to watch a repository': '구독하려면 로그인해야 합니다',

  // Code view / file tree / blob controls
  'Go to file': '파일 찾기',
  'Add file': '파일 추가',
  'Create new file': '새 파일 만들기',
  'Upload files': '파일 업로드',
  'Local': '로컬',
  'Clone': '복제(Clone)',
  'Clone using the web URL.': '웹 URL을 사용하여 복제하세요.',
  'Clone with HTTPS url': 'HTTPS URL로 복제',
  'Clone using a password-protected SSH key.': 'SSH 키를 사용하여 복제하세요.',
  'Work fast with our official CLI.': '공식 GitHub CLI로 빠르게 작업하세요.',
  'Open in GitHub Copilot app': 'GitHub Copilot 앱에서 열기',
  'Open with GitHub Desktop': 'GitHub Desktop으로 열기',
  'Download ZIP': 'ZIP 다운로드',
  'Branches': '브랜치',
  'Branch': '브랜치',
  'Tags': '태그',
  'Tag': '태그',
  'Commits': '커밋',
  'Commit': '커밋',
  'Latest commit': '최신 커밋',
  'Open commit details': '커밋 상세 열기',
  'View commit history for this file.': '이 파일의 커밋 기록 보기',
  'Browse files': '파일 찾아보기',
  'File tree': '파일 트리',
  'commit comments': '커밋 댓글',
  'Comments': '댓글',
  'History': '기록',
  'Files': '파일',
  'Breadcrumbs': '경로 탐색',
  'File metadata and controls': '파일 메타데이터 및 제어',
  'Name': '이름',
  'Last commit message': '최근 커밋 메시지',
  'Last commit date': '최근 커밋 날짜',
  'View all files': '모든 파일 보기',
  'Go to Branches page': '브랜치 페이지로 이동',
  'Go to Tags page': '태그 페이지로 이동',
  'Switch branches/tags': '브랜치/태그 전환',
  'Find a branch...': '브랜치 찾기...',
  'Find or create a branch...': '브랜치 찾기 또는 생성...',
  'Find a tag': '태그 찾기',
  'View all branches': '모든 브랜치 보기',
  'View all tags': '모든 태그 보기',
  'Default': '기본',
  'default': '기본',
  'Raw': '원본',
  'Blame': '작성자 추적(Blame)',
  'Copy raw file': '원본 파일 복사',
  'Copy raw contents': '원본 내용 복사',
  'Download raw file': '원본 파일 다운로드',
  'Edit this file': '이 파일 편집',
  'Edit file': '파일 편집',
  'Delete this file': '이 파일 삭제',
  'Copy path': '경로 복사',
  'Copy permalink': '고유 링크 복사',
  'Preview': '미리보기',
  'Outline': '개요',
  'Symbols': '심볼',
  'Collapse sidebar': '사이드바 접기',
  'Expand sidebar': '사이드바 펼치기',
  'Collapse file tree': '파일 트리 접기',
  'Expand file tree': '파일 트리 펼치기',
  'Find in file': '파일 내 검색',
  'No results found': '검색 결과가 없습니다',
  'View code': '코드 보기',
  'View file': '파일 보기',
  'Compare': '비교',
  'Contribute': '기여하기',
  'Open pull request': '풀 리퀘스트 열기',
  'Sync fork': '포크 동기화',
  'Update branch': '브랜치 업데이트',
  'Default branch': '기본 브랜치',
  'Delete branch': '브랜치 삭제',
  'Restore branch': '브랜치 복원',
  'Create branch': '브랜치 만들기',
  'Discard commits': '커밋 되돌리기',

  // Sidebar About / Metadata
  'About': '소개',
  'Readme': '리드미',
  'README': 'README',
  'License': '라이선스',
  'MIT license': 'MIT 라이선스',
  'Apache-2.0 license': 'Apache-2.0 라이선스',
  'GPL-3.0 license': 'GPL-3.0 라이선스',
  'BSD-3-Clause license': 'BSD-3-Clause 라이선스',
  'View license': '라이선스 보기',
  'Code of conduct': '행동 강령',
  'Contributing': '기여 안내',
  'Security policy': '보안 정책',
  'Activity': '활동',
  'Custom properties': '사용자 지정 속성',
  'Report repository': '리포지토리 신고',
  'Releases': '릴리스',
  'Latest': '최신',
  'Pre-release': '사전 릴리스',
  'Draft': '임시 저장',
  'Create a new release': '새 릴리스 만들기',
  'No releases published': '게시된 릴리스가 없습니다',
  'No packages published': '게시된 패키지가 없습니다',
  'Publish your first package': '첫 패키지 게시하기',
  'Used by': '사용 중인 프로젝트',
  'Contributors': '기여자',
  'Languages': '사용 언어',
  'Deployments': '배포',
  'Environments': '환경',
  'Sponsor this project': '이 프로젝트 후원하기',
  'Website': '웹사이트',

  // Issues & Pull Requests list / detail
  'New issue': '새 이슈',
  'New pull request': '새 풀 리퀘스트',
  'Search issues': '이슈 검색',
  'Search pull requests': '풀 리퀘스트 검색',
  'Search all issues': '모든 이슈 검색',
  'Filters': '필터',
  'Filter': '필터',
  'Clear filter': '필터 초기화',
  'Clear current search query, filters, and sorts': '현재 검색어, 필터 및 정렬 초기화',
  'Views': '보기',
  'Assigned to me': '나에게 할당됨',
  'Created by me': '내가 작성함',
  'Mentioned': '멘션됨',
  'Active': '진행 중',
  'Backlog': '백로그',
  'No one assigned': '담당자 없음',
  'No type': '유형 없음',
  'No projects': '프로젝트 없음',
  'No milestone': '마일스톤 없음',
  'None yet': '아직 없음',
  'No branches or pull requests': '연결된 브랜치/PR 없음',
  'No labels': '라벨 없음',
  'No reviewers': '리뷰어 없음',
  'Labels': '라벨',
  'Label': '라벨',
  'Milestones': '마일스톤',
  'Milestone': '마일스톤',
  'Author': '작성자',
  'Authors': '작성자',
  'Assignees': '담당자',
  'Assignee': '담당자',
  'Reviewers': '리뷰어',
  'Reviews': '리뷰',
  'Types': '유형',
  'Type': '유형',
  'Sort': '정렬',
  'Sort by': '정렬 기준',
  'Newest': '최신순',
  'Oldest': '오래된순',
  'Most commented': '댓글 많은순',
  'Least commented': '댓글 적은순',
  'Recently updated': '최근 업데이트순',
  'Least recently updated': '오래전 업데이트순',
  'Most reactions': '반응 많은순',
  'Best match': '관련도순',
  'Open': '열림',
  'Closed': '닫힘',
  'Merged': '병합됨',
  'Draft pull request': '초안 풀 리퀘스트',
  'All pull requests': '모든 풀 리퀘스트',
  'All issues': '모든 이슈',
  'Filter by author': '작성자로 필터링',
  'Filter by label': '라벨로 필터링',
  'Filter by labels': '라벨로 필터링',
  'Filter by projects': '프로젝트로 필터링',
  'Filter by milestones': '마일스톤으로 필터링',
  'Filter by assignees': '담당자로 필터링',
  'Filter by assignee': '담당자로 필터링',
  'Filter by reviews': '리뷰 상태로 필터링',
  'Filter by issue type': '이슈 유형으로 필터링',
  'Sort by Newest descending': '최신순(내림차순) 정렬',
  'Comfortable display density': '여유로운 보기 밀도',
  'Compact display density': '조밀한 보기 밀도',
  'Review required': '리뷰 필요',
  'Review required before merging': '병합 전 리뷰가 필요합니다',
  'Approved': '승인됨',
  'Changes requested': '변경 요청됨',
  'Conversation': '대화',
  'Checks': '검사',
  'Files changed': '변경된 파일',
  'Add a comment': '댓글 작성',
  'Leave a comment': '댓글을 남겨주세요',
  'Comment': '댓글 등록',
  'Close issue': '이슈 닫기',
  'Reopen issue': '이슈 다시 열기',
  'Close pull request': '풀 리퀘스트 닫기',
  'Reopen pull request': '풀 리퀘스트 다시 열기',
  'Merge pull request': '풀 리퀘스트 병합',
  'Squash and merge': '스쿼시 후 병합',
  'Create a merge commit': '병합 커밋 만들기',
  'Ready for review': '리뷰 준비 완료',
  'This branch has no conflicts with the base branch': '기준 브랜치와 충돌이 없습니다',
  'This branch has conflicts that must be resolved': '해결해야 할 충돌이 있습니다',
  'Rebase and merge': '리베이스 후 병합',
  'Confirm merge': '병합 확인',
  'Add your review': '리뷰 추가',
  'Review changes': '변경 사항 리뷰',
  'Submit review': '리뷰 제출',
  'Subscribe': '구독하기',
  'Unsubscribe': '구독 취소',
  'Customize': '맞춤 설정',
  'Development': '연결된 개발 항목',
  'Relationships': '관계',
  'Participants': '참여자',
  'Lock conversation': '대화 잠그기',
  'Pin issue': '이슈 고정',
  'Transfer issue': '이슈 이전',
  'Delete issue': '이슈 삭제',
  'Copy link': '링크 복사',
  'Quote reply': '인용 답글',
  'Reference in new issue': '새 이슈에서 참조',
  'Edit': '편집',
  'Delete': '삭제',
  'Save': '저장',
  'Cancel': '취소',
  'Close': '닫기',
  'Apply': '적용',
  'Reset': '초기화',
  'Confirm': '확인',
  'Continue': '계속',
  'Submit': '제출',
  'Create': '생성',
  'Update': '업데이트',
  'Remove': '제거',
  'Copy': '복사',
  'Copied!': '복사됨!',
  'Share': '공유',
  'Report': '신고',
  'Hide': '숨기기',
  'Show': '표시',
  'Show more': '더 보기',
  'Show less': '간략히 보기',
  'Load more': '더 불러오기',
  'View more': '더 보기',
  'View all': '모두 보기',
  'Previous': '이전',
  'Next': '다음',
  'Next Page': '다음 페이지',
  'Previous Page': '이전 페이지',
  'Write': '작성',
  'Attach files by dragging & dropping, selecting or pasting them.': '파일을 끌어다 놓거나 선택·붙여넣어 첨부하세요.',
  'opened': '열음',
  'closed': '닫음',
  'merged': '병합함',
  'commented': '댓글 작성',
  'authored': '작성',
  'committed': '커밋함',
  'edited': '편집됨',
  'Last edited by': '마지막 수정:',
  'Verified': '인증됨',
  'Unverified': '미인증',

  // Releases & Actions
  'Open Releases and tags navigation': '릴리스 및 태그 탐색 열기',
  'On this page': '이 페이지 목차',
  'Choose a tag to compare': '비교할 태그 선택',
  'Find a release': '릴리스 찾기',
  'Assets': '첨부 파일(Assets)',
  'Source code': '소스 코드',
  'Source code (zip)': '소스 코드 (zip)',
  'Source code (tar.gz)': '소스 코드 (tar.gz)',
  'released this': '릴리스 배포:',
  'Read more': '더 읽기',
  'Open Actions': '액션 메뉴 열기',
  'Showing runs from all workflows': '모든 워크플로 실행 목록 표시 중',
  'All workflows': '모든 워크플로',
  'Workflows': '워크플로',
  'Workflow runs': '워크플로 실행',
  'Search runs': '실행 기록 검색',
  'Management': '관리',
  'Caches': '캐시',
  'Runners': '러너',
  'Usage metrics': '사용량 지표',
  'Performance metrics': '성능 지표',
  'Re-run jobs': '작업 다시 실행',
  'Re-run all jobs': '모든 작업 다시 실행',
  'Re-run failed jobs': '실패한 작업 다시 실행',
  'Cancel workflow': '워크플로 취소',
  'Summary': '요약',
  'Jobs': '작업(Jobs)',
  'Artifacts': '아티팩트',
  'Annotations': '주석(Annotations)',
  'Status': '상태',
  'Event': '이벤트',
  'Actor': '실행자',
  'Queued': '대기 중',
  'In progress': '진행 중',
  'Completed': '완료됨',
  'Success': '성공',
  'Failure': '실패',
  'Cancelled': '취소됨',
  'Skipped': '건너뜀',
  'Timed out': '시간 초과',

  // Insights & Settings
  'Pulse': '활동 요약(Pulse)',
  'Community Standards': '커뮤니티 표준',
  'Traffic': '트래픽',
  'Code frequency': '코드 변경 빈도',
  'Dependency graph': '의존성 그래프',
  'Network': '네트워크',
  'General': '일반',
  'Access': '접근 권한',
  'Collaborators': '협업자',
  'Collaborators and teams': '협업자 및 팀',
  'Moderation options': '관리 옵션',
  'Code and automation': '코드 및 자동화',
  'Rules': '규칙',
  'Rulesets': '규칙 세트',
  'Webhooks': '웹훅',
  'Pages': 'Pages',
  'Secrets and variables': '시크릿 및 변수',
  'Code security': '코드 보안',
  'Deploy keys': '배포 키',
  'Danger Zone': '위험 구역',
  'Change repository visibility': '리포지토리 공개 범위 변경',
  'Transfer ownership': '소유권 이전',
  'Archive this repository': '이 리포지토리 보관(아카이브)',
  'Delete this repository': '이 리포지토리 삭제',

  // Profile & Dashboard (including 2026 logged-in dashboard & Copilot workspace)
  'Ask anything or type @ to add context': '무엇이든 물어보거나 @를 입력해 컨텍스트를 추가하세요',
  'Ask': '질문',
  'All repositories': '모든 리포지토리',
  'Auto': '자동',
  'Debug': '디버그',
  'Agent': '에이전트',
  'Create issue': '이슈 생성',
  'Write code': '코드 작성',
  'The GitHub Copilot app': 'GitHub Copilot 앱',
  'Download for Windows': 'Windows용 다운로드',
  'Download for macOS': 'macOS용 다운로드',
  'Download for Linux': 'Linux용 다운로드',
  'View 2FA settings': '2단계 인증(2FA) 설정 보기',
  'Latest from our changelog': '최신 변경 로그(Changelog)',
  'View changelog': '변경 로그 보기',
  'View changelog →': '변경 로그 보기 →',
  'Recent repositories': '최근 리포지토리',
  'Your teams': '내 팀',
  'Opened by': '열음:',
  'Created by': '작성:',
  'Closed by': '닫음:',
  'Merged by': '병합:',
  'Assigned to': '담당:',
  'Reviewed by': '리뷰:',
  'Updated': '업데이트:',
  'Created': '생성:',
  'Follow': '팔로우',
  'Unfollow': '언팔로우',
  'follower': '팔로워',
  'followers': '팔로워',
  'following': '팔로잉',
  'Block or report user': '사용자 차단 또는 신고',
  'Block user': '사용자 차단',
  'Report abuse': '악용 사례 신고',
  'Add an optional note': '선택 메모 추가',
  'Contribution Graph': '기여 그래프',
  'Day of Week': '요일',
  'Learn how we count contributions': '기여도 집계 방식 알아보기',
  'Less': '적음',
  'No contributions.': '기여 없음',
  'Low contributions.': '기여 적음',
  'Medium-low contributions.': '기여 다소 적음',
  'Medium-high contributions.': '기여 다소 많음',
  'High contributions.': '기여 많음',
  'Select type': '유형 선택',
  'Sources': '직접 만든 항목',
  'Archived': '보관됨',
  'Can be sponsored': '후원 가능',
  'Mirrors': '미러',
  'Templates': '템플릿',
  'Select language': '언어 선택',
  'Select order': '정렬 선택',
  'Last updated': '최근 업데이트순',
  'Achievements': '업적',
  'Organizations': '조직',
  'Pinned': '고정된 리포지토리',
  'Popular repositories': '인기 리포지토리',
  'Contribution activity': '기여 활동',
  'Show more activity': '활동 더 보기',
  'Top repositories': '주요 리포지토리',
  'Recent activity': '최근 활동',
  'Feed': '피드',
  'For you': '추천',
  'Following': '팔로잉',
  'Latest changes': '최신 변경 사항',
  'Explore repositories': '리포지토리 탐색',
  'Find a repository...': '리포지토리 찾기...',
  'Language': '언어',
  'Language:': '언어:',
  'All languages': '모든 언어',
  'More languages...': '더 많은 언어...',
  'Date range': '기간',
  'Date range:': '기간:',
  'Built by': '제작:',
  'Today': '오늘',
  'This week': '이번 주',
  'This month': '이번 달',
  'Spoken Language': '사용 언어',
  'Spoken Language:': '사용 언어:',
  'Any': '전체',
  'Select a spoken language': '사용 언어 선택',
  'Filter spoken languages': '사용 언어 필터링',
  'Filter languages': '프로그래밍 언어 필터링',

  // Commits, Branches, Tags, Security, Pulse, Actions, PR Files Changed
  'Branch selector': '브랜치 선택',
  'User selector': '작성자 선택',
  'All users': '모든 작성자',
  'Datepicker': '날짜 선택',
  'All time': '전체 기간',
  'Commit history': '커밋 기록',
  'Stale': '오래됨',
  'Check status': '검사 상태',
  'Behind': '뒤처짐',
  'Ahead': '앞섬',
  'Pull request': '풀 리퀘스트',
  'Action menu': '작업 메뉴',
  'Active branches': '활성 브랜치',
  'View more branches': '브랜치 더 보기',
  'Search branches...': '브랜치 검색...',
  'Partially verified': '부분 인증됨',
  'verified signature': '인증된 서명',
  'Notes': '노트',
  'Learn about vigilant mode': '엄격 서명 모드 알아보기',
  'Report a vulnerability': '취약점 제보',
  'Critical': '치명적',
  'High': '높음',
  'Moderate': '보통',
  'Low': '낮음',
  'Repository insights': '리포지토리 인사이트',
  'Period:': '기간:',
  '24 hours': '24시간',
  '3 days': '3일',
  '1 week': '1주',
  '1 month': '1개월',
  'Active pull requests': '활성 풀 리퀘스트',
  'Active issues': '활성 이슈',
  'Merged pull requests': '병합된 풀 리퀘스트',
  'Open pull requests': '열린 풀 리퀘스트',
  'Closed issues': '닫힌 이슈',
  'New issues': '새 이슈',
  'Top committers': '주요 커미터',
  'Filter workflow runs': '워크플로 실행 필터링',
  'Workflow': '워크플로',
  'Scheduled': '예약 실행',
  'Action required': '조치 필요',
  'completed': '완료됨',
  'completed successfully:': '성공적으로 완료:',
  'Copy Markdown': '마크다운 복사',
  'All reactions': '모든 반응',
  'Loading status checks...': '상태 검사 불러오는 중...',
  'wants to merge': '병합 요청:',
  'commit into': '커밋 →',
  'commits into': '커밋 →',
  'Bot': '봇',
  'added the': '라벨 추가:',
  'This branch has not been deployed': '이 브랜치는 아직 배포되지 않았습니다',
  'No deployments': '배포 없음',
  'No reviews': '리뷰 없음',
  'Sign up for free': '무료 회원가입',
  'Sign in to comment': '로그인하여 댓글 작성',
  'Already on GitHub?': '이미 GitHub 계정이 있나요?',
  'Quick search': '빠른 검색',
  'Search syntax tips': '검색 문법 팁',
  'Pinned Discussions': '고정된 토론',
  'Search all discussions': '모든 토론 검색',
  'Clear': '초기화',
  'Latest activity': '최근 활동순',
  'Filter: Open': '필터: 열림',
  'Filter: Closed': '필터: 닫힘',
  'Filter: Answered': '필터: 답변됨',
  'Filter: Unanswered': '필터: 미답변',
  'Categories': '카테고리',
  'Show and tell': '자랑 및 공유',
  'Ask for help': '도움 요청',
  'Report a problem': '문제 제보',
  'Feedback': '피드백',
  'Ideas': '아이디어',
  'Polls': '투표',
  'Announcements': '공지사항',
  'Q&A': '질문 및 답변',
  'Most helpful': '도움이 많이 된 사용자',
  'Last 30 days': '최근 30일',
  'Community links': '커뮤니티 링크',
  'asked': '질문함',
  'started': '시작함',
  '· Unanswered': '· 미답변',
  '· Answered': '· 답변됨',
  'Unanswered': '미답변',
  'Answered': '답변됨',
  'Skip to contributions year list': '연도별 기여 목록으로 건너뛰기',
  'Created a pull request in': '풀 리퀘스트 생성:',
  'lines changed': '줄 변경됨',
  'Some pull requests not shown.': '일부 풀 리퀘스트는 표시되지 않았습니다.',
  'Top': '맨 위로',
  'Original file line number': '원본 파일 줄 번호',
  'Diff line number': 'Diff 줄 번호',
  'Diff line change': 'Diff 변경 내용',
  'Changes from': '변경 범위:',
  'all commits': '모든 커밋',
  'Show all changes': '모든 변경 사항 보기',
  'Select commit': '커밋 선택',
  'File filter': '파일 필터',
  'Filter by extension': '확장자로 필터링',
  'Viewed files': '확인한 파일',
  'Viewed': '확인함',
  'Clear filters': '필터 초기화',
  'Conversations': '대화',
  'Retry': '다시 시도',
  'Jump to': '이동',
  'Jump to file': '파일로 이동',
  'Diff view': 'Diff 보기 방식',
  'Unified': '통합 보기',
  'Split': '분할 보기',
  'Hide whitespace': '공백 변경 숨기기',
  'Apply and reload': '적용 및 새로고침',
  'Show comments': '댓글 표시',
  'Delete file': '파일 삭제',
  'Open in desktop': '데스크톱에서 열기',
  'Filter changed files': '변경된 파일 검색',
  'Approve': '승인',
  'Request changes': '변경 요청',
  'Pending': '대기 중',
  'Start a review': '리뷰 시작',
  'Finish your review': '리뷰 완료',
  'Add single comment': '단일 댓글 추가',
  'Resolve conversation': '대화 해결됨으로 표시',
  'Outdated': '이전 변경 사항',
  'All checks have passed': '모든 검사를 통과했습니다',
  'Some checks were not successful': '일부 검사가 실패했습니다',
  'Merging is blocked': '병합이 차단되었습니다',

  // Search, Marketplace, Account Settings
  'Featured': '추천',
  'Apps': '앱',
  'All apps': '모든 앱',
  'All actions': '모든 액션',
  'Agent apps': '에이전트 앱',
  'AI Assisted': 'AI 지원',
  'Code review': '코드 리뷰',
  'Code search': '코드 검색',
  'Continuous integration': '지속적 통합(CI)',
  'Dependency management': '의존성 관리',
  'Deployment': '배포',
  'Monitoring': '모니터링',
  'Project management': '프로젝트 관리',
  'Publishing': '배포/게시',
  'Recently added': '최근 추가됨',
  'Testing': '테스트',
  'Utilities': '유틸리티',
  'Recommended': '추천',
  'Create extension': '확장 만들기',
  'Search Marketplace': '마켓플레이스 검색',
  'Search for apps and actions': '앱 및 액션 검색',
  'Filter by': '필터 기준',
  'Filter:': '필터:',
  'Sort by:': '정렬 기준:',
  'Advanced': '고급',
  'Advanced search': '고급 검색',
  'Owner': '소유자',
  'Size': '크기',
  'Number of followers': '팔로워 수',
  'Number of forks': '포크 수',
  'Number of stars': '스타 수',
  'Date created': '생성 날짜',
  'Date pushed': '최근 푸시 날짜',
  'Topic': '토픽',
  'View topic': '토픽 보기',
  'AI resources': 'AI 리소스',
  'Public profile': '공개 프로필',
  'Account': '계정',
  'Billing and plans': '결제 및 요금제',
  'Emails': '이메일',
  'Password and authentication': '비밀번호 및 인증',
  'Sessions': '세션',
  'SSH and GPG keys': 'SSH 및 GPG 키',
  'Moderation': '관리',
  'Saved replies': '저장된 답글',
  'Scheduled reminders': '예약 알림',
  'Applications': '애플리케이션',
  'Developer settings': '개발자 설정',
  'Personal access tokens': '개인 액세스 토큰',
  'OAuth Apps': 'OAuth 앱',
  'GitHub Apps': 'GitHub 앱',

  // Months & Weekdays (Contribution graph / calendars)
  'January': '1월',
  'February': '2월',
  'March': '3월',
  'April': '4월',
  'May': '5월',
  'June': '6월',
  'July': '7월',
  'August': '8월',
  'September': '9월',
  'October': '10월',
  'November': '11월',
  'December': '12월',
  'Jan': '1월',
  'Feb': '2월',
  'Mar': '3월',
  'Apr': '4월',
  'Jun': '6월',
  'Jul': '7월',
  'Aug': '8월',
  'Sep': '9월',
  'Oct': '10월',
  'Nov': '11월',
  'Dec': '12월',
  'Sunday': '일요일',
  'Monday': '월요일',
  'Tuesday': '화요일',
  'Wednesday': '수요일',
  'Thursday': '목요일',
  'Friday': '금요일',
  'Saturday': '토요일',
  'Sun': '일',
  'Mon': '월',
  'Tue': '화',
  'Wed': '수',
  'Thu': '목',
  'Fri': '금',
  'Sat': '토',

  // Footer & Misc errors
  'Footer': '푸터',
  'Footer navigation': '푸터 탐색',
  'Terms': '이용약관',
  'Privacy': '개인정보처리방침',
  'Community': '커뮤니티',
  'Docs': '문서',
  'Contact': '문의하기',
  'Contact Support': '고객 지원 문의',
  'Manage cookies': '쿠키 관리',
  'Do not share my personal information': '개인정보 공유 거부',
  'Sorry, something went wrong.': '죄송합니다. 오류가 발생했습니다.',
  'Uh oh!': '앗!',
  'Please reload this page': '이 페이지를 새로고침해 주세요',
  'Dismiss': '닫기',
  'Dismiss error': '오류 닫기',
  'Loading...': '불러오는 중...',
  'Loading': '불러오는 중',
  'items': '항목',
  'Select all': '모두 선택',
  'Deselect all': '모두 선택 해제',
};

/**
 * Overrides for 'easy' (beginner-friendly) mode.
 */
const EASY_MODE_OVERRIDES = {
  'Repositories': '저장소',
  'Your repositories': '내 저장소',
  'Popular repositories': '인기 저장소',
  'Top repositories': '주요 저장소',
  'Explore repositories': '저장소 탐색',
  'Find a repository...': '저장소 찾기...',
  'Create a new repository': '새 저장소 만들기',
  'Report repository': '저장소 신고',
  'Repository navigation': '저장소 탐색',
  'Repository files navigation': '저장소 파일 탐색',
  'Trending repos': '인기 저장소',
  'Pull requests': '병합 요청(PR)',
  'New pull request': '새 병합 요청(PR)',
  'Open pull request': '병합 요청(PR) 열기',
  'All pull requests': '모든 병합 요청(PR)',
  'Search pull requests': '병합 요청(PR) 검색',
  'Close pull request': '병합 요청 닫기',
  'Reopen pull request': '병합 요청 다시 열기',
  'Merge pull request': '병합 요청 승인·합치기',
  'Draft pull request': '임시 병합 요청',
  'Branch': '분기(브랜치)',
  'Branches': '분기(브랜치)',
  'Switch branches/tags': '분기/태그 전환',
  'Go to Branches page': '분기(브랜치) 페이지로 이동',
  'View all branches': '모든 분기 보기',
  'Update branch': '분기 업데이트',
  'Default branch': '기본 분기',
  'Delete branch': '분기 삭제',
  'Restore branch': '분기 복원',
  'Create branch': '분기 만들기',
  'Create a merge commit': '병합 기록 만들기',
  'This branch has no conflicts with the base branch': '기준 분기와 충돌이 없습니다',
  'Commit': '변경 기록(커밋)',
  'Commits': '변경 기록(커밋)',
  'Latest commit': '최신 변경 기록',
  'Open commit details': '변경 기록 상세 열기',
  'Last commit message': '최근 변경 설명',
  'Last commit date': '최근 변경 날짜',
  'Fork': '복제(포크)',
  'Forks': '복제(포크)',
  'forks': '복제',
  'Sync fork': '복제본 동기화',
  'Star': '즐겨찾기',
  'Starred': '즐겨찾기됨',
  'Unstar': '즐겨찾기 해제',
  'Stars': '즐겨찾기',
  'stars': '즐겨찾기',
  'Your stars': '내 즐겨찾기',
  'Releases': '배포 버전',
  'Find a release': '배포 버전 찾기',
  'Actions': '자동화(Actions)',
  'Clone': '내 PC로 복제(Clone)',
  'Blame': '줄별 작성자 보기',
  'Watch': '알림 구독',
  'Watchers': '알림 구독자',
};

const DEV_MAP = new Map(Object.entries(COMMON_UI));
const EASY_MAP = new Map(Object.entries({ ...COMMON_UI, ...EASY_MODE_OVERRIDES }));

// Case-insensitive lookup fallback for lowercase/title-case UI labels
const DEV_LOWER_MAP = new Map();
const EASY_LOWER_MAP = new Map();
for (const [k, v] of DEV_MAP.entries()) {
  const lk = k.toLowerCase();
  if (!DEV_LOWER_MAP.has(lk)) DEV_LOWER_MAP.set(lk, v);
}
for (const [k, v] of EASY_MAP.entries()) {
  const lk = k.toLowerCase();
  if (!EASY_LOWER_MAP.has(lk)) EASY_LOWER_MAP.set(lk, v);
}

// Words GitHub puts before "branch" that are not branch names ("Delete branch", "this branch").
const NOT_BRANCH_NAMES = new Set(
  (
    'a an the this that your each every any another other no one all new current base head target source ' +
    'protected selected compare create delete restore update rename switch choose select change find view ' +
    'publish push merge rebase checkout protect edit add remove open close default'
  ).split(' ')
);

/**
 * Dynamic regex rules with fast literal pre-checks (inspired by github-chinese).
 * Each rule only executes its regex if `hint` substring exists (case-insensitive).
 */
const DYNAMIC_RULES = [
  {
    hint: 'Good ',
    re: /^Good (morning|afternoon|evening),\s*(.+)!$/i,
    fn: (_, part, user) => {
      const greeting = { morning: '좋은 아침이에요', afternoon: '좋은 오후예요', evening: '좋은 저녁이에요' }[
        part.toLowerCase()
      ];
      return `${greeting}, ${user}님!`;
    },
  },
  {
    hint: 'Optimized for:',
    re: /^Optimized for:\s*(.+)$/i,
    fn: (_, mode) => {
      const m = { balance: '균형', speed: '속도', quality: '품질', accuracy: '정확도' }[mode.trim().toLowerCase()];
      return `최적화: ${m || mode.trim()}`;
    },
  },
  {
    hint: 'Auto-refresh:',
    re: /^Auto-refresh:\s*(.+)$/i,
    fn: (_, interval) => `자동 새로고침: ${interval}`,
  },
  {
    hint: 'Lines changed:',
    re: /^Lines changed:\s*([\d,]+)\s+additions?\s*&\s*([\d,]+)\s+deletions?$/i,
    fn: (_, add, del) => `변경된 줄: +${add} 추가 · -${del} 삭제`,
  },
  {
    hint: 'changes:',
    re: /^([\d,]+)\s+changes?:\s*([\d,]+)\s+additions?\s*&\s*([\d,]+)\s+deletions?$/i,
    fn: (_, total, add, del) => `${total}줄 변경: +${add} 추가 · -${del} 삭제`,
  },
  {
    hint: 'wants to merge',
    re: /^wants to merge\s+([\d,]+)\s+commits?\s+into$/i,
    fn: (_, n) => `${n}개 커밋을 다음 브랜치로 병합 요청:`,
  },
  {
    hint: 'reacted',
    re: /^([\d,]+)\s+(?:person|people)\s+reacted$/i,
    fn: (_, n) => `반응 ${n}명`,
  },
  {
    hint: 'other contributor',
    re: /^(.+),\s+and\s+([\d,]+)\s+other contributors?$/i,
    fn: (_, names, n) => `${names} 외 기여자 ${n}명`,
  },
  {
    hint: 'changed',
    re: /^([\d,]+)\s+files?\s+changed$/i,
    fn: (_, n) => `변경된 파일 ${n}개`,
  },
  {
    hint: 'remain',
    re: /^([\d,]+)\s+files?\s+remains?$/i,
    fn: (_, n) => `남은 파일 ${n}개`,
  },
  {
    hint: 'parent',
    re: /^([\d,]+)\s+parents?$/i,
    fn: (_, n) => `부모 커밋 ${n}개`,
  },
  {
    hint: 'comment',
    re: /^([\d,]+)\s+comments?$/i,
    fn: (_, n) => `댓글 ${n}개`,
  },
  {
    hint: 'other pull request',
    re: /^Opened\s+([\d,]+)\s+other pull requests?\s+in\s+([\d,]+)\s+repositor(?:y|ies)$/i,
    fn: (_, n, r, mode) =>
      mode === 'easy'
        ? `저장소 ${r}곳에 기타 병합 요청 ${n}건 열음`
        : `리포지토리 ${r}곳에 기타 풀 리퀘스트 ${n}건 열음`,
  },
  {
    hint: 'participant',
    re: /^([\d,]+)\s+participants?$/i,
    fn: (_, n) => `참여자 ${n}명`,
  },
  {
    hint: 'file type',
    re: /^All\s+(\d+)\s+file types?\s+selected$/i,
    fn: (_, n) => `파일 유형 ${n}개 모두 선택됨`,
  },
  {
    hint: 'Created ',
    re: /^Created\s+([\d,]+)\s+commits?\s+in\s+([\d,]+)\s+repositor(?:y|ies)$/i,
    fn: (_, c, r, mode) =>
      mode === 'easy' ? `저장소 ${r}곳에 변경 기록 ${c}개 작성` : `리포지토리 ${r}곳에 커밋 ${c}개 작성`,
  },
  {
    hint: 'Created ',
    re: /^Created\s+([\d,]+)\s+repositor(?:y|ies)$/i,
    fn: (_, r, mode) => (mode === 'easy' ? `저장소 ${r}개 생성` : `리포지토리 ${r}개 생성`),
  },
  {
    hint: 'that received ',
    re: /^that received\s+([\d,]+)\s+comments?$/i,
    fn: (_, n) => `(댓글 ${n}개)`,
  },
  {
    hint: 'This contribution was made on ',
    re: /^This contribution was made on\s+([A-Z][a-z]{2})\s+(\d{1,2})$/,
    fn: (_, mon, day) => `${MONTH_MAP[mon] || mon} ${day}일에 기록된 기여`,
  },
  {
    hint: 'Block or report ',
    re: /^Block or report (.+)$/,
    fn: (_, user) => `${user} 차단 또는 신고`,
  },
  {
    hint: ' today',
    re: /^([\d,]+)\s+stars?\s+today$/i,
    fn: (_, n, mode) => (mode === 'easy' ? `오늘 즐겨찾기 ${n}개` : `오늘 스타 ${n}개`),
  },
  {
    hint: ' this ',
    re: /^([\d,]+)\s+stars?\s+this\s+(week|month)$/i,
    fn: (_, n, unit, mode) => {
      const p = unit.toLowerCase() === 'week' ? '이번 주' : '이번 달';
      return mode === 'easy' ? `${p} 즐겨찾기 ${n}개` : `${p} 스타 ${n}개`;
    },
  },
  {
    hint: ' loc)',
    re: /^([\d,]+)\s+lines?\s*\(([\d,]+)\s+loc\)\s*·\s*(.+)$/i,
    fn: (_, lines, loc, size) => `${lines}줄 (코드 ${loc}줄) · ${size}`,
  },
  {
    hint: 'workflow run',
    re: /^([\d,]+\+?)\s+workflow runs?$/i,
    fn: (_, n) => `워크플로 실행 ${n}회`,
  },
  {
    hint: 'linked pull request',
    re: /^(\d+)\s+linked pull requests?$/i,
    fn: (_, n, mode) => (mode === 'easy' ? `연결된 병합 요청 ${n}개` : `연결된 풀 리퀘스트 ${n}개`),
  },
  {
    hint: ' passing',
    re: /^(\d+)\/(\d+)\s+checks?\s+passing$/i,
    fn: (_, a, b) => `${a}/${b} 검사 통과`,
  },
  {
    hint: ' failing',
    re: /^(\d+)\/(\d+)\s+checks?\s+failing$/i,
    fn: (_, a, b) => `${a}/${b} 검사 실패`,
  },
  {
    hint: ' pending',
    re: /^(\d+)\/(\d+)\s+checks?\s+pending$/i,
    fn: (_, a, b) => `${a}/${b} 검사 진행 중`,
  },
  {
    hint: 'Commits on ',
    re: /^Commits on ([A-Z][a-z]{2})\s+(\d{1,2}),\s+(\d{4})$/,
    fn: (_, mon, day, yr) => `${yr}년 ${MONTH_MAP[mon] || mon} ${day}일 커밋`,
  },
  {
    hint: 'commit',
    re: /^([\d,]+)\s+Commits?$/i,
    fn: (_, n, mode) => (mode === 'easy' ? `변경 기록 ${n}개` : `커밋 ${n}개`),
  },
  {
    hint: 'branch',
    // Singular counts only 1: "2025 branch" is a branch named 2025.
    re: /^([\d,]+(?=\s+Branches$)|1(?=\s+Branch$))\s+Branch(?:es)?$/i,
    fn: (_, n, mode) => (mode === 'easy' ? `분기 ${n}개` : `브랜치 ${n}개`),
  },
  {
    hint: 'tag',
    // Singular counts only 1: "20241224 tag" is a tag named 20241224.
    re: /^([\d,]+(?=\s+Tags$)|1(?=\s+Tag$))\s+Tags?$/i,
    fn: (_, n) => `태그 ${n}개`,
  },
  {
    hint: 'ahead',
    re: /^This branch is (\d+) commits? ahead(?:,\s*(\d+) commits? behind)?\s*(.*)$/i,
    fn: (_, ahead, behind, tail) =>
      behind
        ? `이 브랜치는 ${tail ? `${tail}보다 ` : ''}${ahead}개 커밋 앞섬, ${behind}개 커밋 뒤처짐`
        : `이 브랜치는 ${tail ? `${tail}보다 ` : ''}${ahead}개 커밋 앞섬`,
  },
  {
    hint: 'behind',
    re: /^This branch is (\d+) commits? behind\s*(.*)$/i,
    fn: (_, behind, tail) => `이 브랜치는 ${tail ? `${tail}보다 ` : ''}${behind}개 커밋 뒤처짐`,
  },
  {
    hint: 'up to date',
    re: /^This branch is up to date with (.+)\.?$/i,
    fn: (_, base) => `이 브랜치는 ${base}과(와) 최신 상태입니다.`,
  },
  {
    hint: 'open',
    re: /^([\d,]+)\s+Open$/i,
    fn: (_, n) => `열림 ${n}`,
  },
  {
    hint: 'closed',
    re: /^([\d,]+)\s+Closed$/i,
    fn: (_, n) => `닫힘 ${n}`,
  },
  {
    hint: 'result',
    re: /^([\d,]+(?:\.\d+)?[kKmM]?)\s+results?$/i,
    fn: (_, n) => `검색 결과 ${n}개`,
  },
  {
    hint: 'repositor',
    re: /^([\d,]+)\s+repositor(?:y|ies)$/i,
    fn: (_, n, mode) => (mode === 'easy' ? `저장소 ${n}개` : `리포지토리 ${n}개`),
  },
  {
    hint: 'Page ',
    re: /^Page (\d+)(\.\.\.)?$/,
    fn: (_, n, dots) => `${n}페이지${dots || ''}`,
  },
  {
    hint: 'Filter by author ',
    re: /^Filter by author (.+)$/,
    fn: (_, user) => `작성자 ${user}(으)로 필터링`,
  },
  {
    hint: 'Filter by label ',
    re: /^Filter by label (.+)$/,
    fn: (_, label) => `라벨 '${label}'(으)로 필터링`,
  },
  {
    hint: 'Filter by review: ',
    re: /^Filter by review:\s*(.+)$/,
    fn: (_, status) => `리뷰 상태로 필터링: ${translateUiText(status) || status}`,
  },
  {
    hint: 'branch',
    // One branch-name token only: a phrase here would leave the rest of the sentence in English.
    re: /^(\S+)\s+branch$/,
    fn: (_, name, mode) => {
      if (NOT_BRANCH_NAMES.has(name.toLowerCase())) return null;
      return mode === 'easy' ? `${name} 분기` : `${name} 브랜치`;
    },
  },
  {
    hint: 'Last edited by ',
    re: /^Last edited by (.+)$/,
    fn: (_, user) => `${user}님이 마지막으로 수정함`,
  },
  {
    hint: 'release',
    re: /^\+\s*([\d,]+)\s+releases?$/i,
    fn: (_, n, mode) => (mode === 'easy' ? `+ 배포 버전 ${n}개 더보기` : `+ 릴리스 ${n}개 더보기`),
  },
  {
    hint: 'contributor',
    re: /^\+\s*([\d,]+)\s+contributors?$/i,
    fn: (_, n) => `+ 기여자 ${n}명 더보기`,
  },
  {
    hint: 'commits by ',
    re: /^commits by (.+)$/i,
    fn: (_, author) => `${author}의 커밋`,
  },
  {
    hint: 'in the last year',
    re: /^([\d,]+)\s+contributions? in the last year$/i,
    fn: (_, n) => `최근 1년간 기여 ${n}회`,
  },
  {
    hint: 'contribution',
    re: /^([\d,]+)\s+contributions? in (\d{4})$/i,
    fn: (_, n, yr) => `${yr}년 기여 ${n}회`,
  },
  {
    hint: 'Updated ',
    re: /^Updated\s+(\d+)\s+(seconds?|minutes?|hours?|days?|weeks?|months?|years?)\s+ago$/i,
    fn: (_, n, unit) => `${n}${UNIT_MAP[unit.toLowerCase()] || unit} 전 업데이트됨`,
  },
  {
    hint: 'ago',
    re: /^(\d+)\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|wk|wks|week|weeks|mo|month|months|y|yr|yrs|year|years)\s+ago$/i,
    fn: (_, n, unit) => `${n}${UNIT_MAP[unit.toLowerCase()] || unit} 전`,
  },
  {
    hint: 'yesterday',
    re: /^yesterday$/i,
    fn: () => '어제',
  },
  {
    hint: 'last ',
    re: /^last (week|month|year)$/i,
    fn: (_, u) => ({ week: '지난주', month: '지난달', year: '작년' }[u.toLowerCase()]),
  },
  {
    hint: 'just now',
    re: /^(just now|now)$/i,
    fn: () => '방금',
  },
  // Date formats: "Nov 28, 2026", "on Feb 6, 2024", "on Sep 10", "Nov 28"
  {
    hint: ' ',
    re: /^(?:on\s+)?(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2}),\s+(\d{4})$/,
    fn: (_, mon, day, yr) => `${yr}년 ${MONTH_MAP[mon] || mon} ${day}일`,
  },
  {
    hint: ' ',
    re: /^(?:on\s+)?(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2})$/,
    fn: (_, mon, day) => `${MONTH_MAP[mon] || mon} ${day}일`,
  },
  {
    hint: ' – ',
    re: /^(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2}),\s+(\d{4})\s*–\s*(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2}),\s+(\d{4})$/,
    fn: (_, m1, d1, y1, m2, d2, y2) =>
      `${y1}년 ${FULL_MONTH_MAP[m1] || m1} ${d1}일 – ${y2}년 ${FULL_MONTH_MAP[m2] || m2} ${d2}일`,
  },
];

const FULL_MONTH_MAP = {
  January: '1월',
  February: '2월',
  March: '3월',
  April: '4월',
  May: '5월',
  June: '6월',
  July: '7월',
  August: '8월',
  September: '9월',
  October: '10월',
  November: '11월',
  December: '12월',
};

const MONTH_MAP = {
  Jan: '1월',
  Feb: '2월',
  Mar: '3월',
  Apr: '4월',
  May: '5월',
  Jun: '6월',
  Jul: '7월',
  Aug: '8월',
  Sep: '9월',
  Oct: '10월',
  Nov: '11월',
  Dec: '12월',
};

const UNIT_MAP = {
  s: '초',
  sec: '초',
  secs: '초',
  second: '초',
  seconds: '초',
  m: '분',
  min: '분',
  mins: '분',
  minute: '분',
  minutes: '분',
  h: '시간',
  hr: '시간',
  hrs: '시간',
  hour: '시간',
  hours: '시간',
  d: '일',
  day: '일',
  days: '일',
  w: '주',
  wk: '주',
  wks: '주',
  week: '주',
  weeks: '주',
  mo: '개월',
  month: '개월',
  months: '개월',
  y: '년',
  yr: '년',
  yrs: '년',
  year: '년',
  years: '년',
};

// Safe single-word lowercase UI tokens allowed for case-insensitive lookup.
// Prevents search query operators (`open`, `closed`, `is`, `pr`, `state`, `author`)
// from ever being mis-translated inside styled search boxes.
const SAFE_LOWERCASE_SINGLE_WORDS = new Set([
  'stars',
  'forks',
  'watching',
  'followers',
  'following',
  'items',
  'opened',
  'merged',
  'commented',
  'authored',
  'committed',
  'edited',
  'yesterday',
  'default',
  'asked',
  'started',
]);

/**
 * Translates a single UI string using O(1) dictionary lookup + pre-checked regex fallback.
 * Preserves leading/trailing whitespace so inline DOM spacing never collapses.
 * Returns null if no translation rule matches.
 */
function translateUiText(rawText, glossaryMode = 'dev') {
  if (typeof rawText !== 'string' || !rawText) return null;

  const match = rawText.match(/^(\s*)(.*?)(\s*)$/s);
  if (!match) return null;
  const [, lead, coreRaw, trail] = match;
  if (!coreRaw) return null;

  // Normalize internal newlines/multiple spaces and Unicode ellipsis (… -> ...) for lookup
  const core = coreRaw.replace(/\s+/g, ' ').replace(/…/g, '...');
  if (core.length > 140) return null;

  const exactMap = glossaryMode === 'easy' ? EASY_MAP : DEV_MAP;
  let translated = exactMap.get(core);

  if (!translated && core.length <= 48) {
    const lowerMap = glossaryMode === 'easy' ? EASY_LOWER_MAP : DEV_LOWER_MAP;
    const lowerCore = core.toLowerCase();
    // Only allow case-insensitive match for multi-word phrases or explicitly safe lowercase UI words
    if (core.includes(' ') || SAFE_LOWERCASE_SINGLE_WORDS.has(lowerCore)) {
      translated = lowerMap.get(lowerCore);
    }
  }

  if (!translated) {
    const lower = core.toLowerCase();
    for (let i = 0; i < DYNAMIC_RULES.length; i += 1) {
      const rule = DYNAMIC_RULES[i];
      if (!lower.includes(rule.hint.toLowerCase())) continue;
      const m = core.match(rule.re);
      if (m) {
        const res = rule.fn(...m, glossaryMode);
        if (res) {
          translated = res;
          break;
        }
      }
    }
  }

  if (!translated || translated === core) return null;
  return `${lead}${translated}${trail}`;
}

/**
 * Common technical README / documentation section headings translated locally (0ms)
 * to prevent notorious machine-translation mistranslations (e.g., "Documentation" -> "선적 서류 비치").
 */
const MARKDOWN_HEADING_MAP = new Map(
  Object.entries({
    documentation: '문서',
    docs: '문서',
    installation: '설치',
    install: '설치',
    'getting started': '시작하기',
    'quick start': '빠른 시작',
    quickstart: '빠른 시작',
    usage: '사용법',
    features: '주요 기능',
    'key features': '핵심 기능',
    examples: '예제',
    example: '예제',
    overview: '개요',
    introduction: '소개',
    about: '소개',
    prerequisites: '사전 요구사항',
    requirements: '요구사항',
    configuration: '설정',
    options: '옵션',
    'api reference': 'API 레퍼런스',
    api: 'API',
    architecture: '아키텍처',
    contributing: '기여하기',
    contribution: '기여하기',
    development: '개발 가이드',
    testing: '테스트',
    tests: '테스트',
    deployment: '배포',
    troubleshooting: '문제 해결',
    faq: '자주 묻는 질문(FAQ)',
    roadmap: '로드맵',
    changelog: '변경 이력',
    benchmarks: '벤치마크',
    performance: '성능',
    security: '보안',
    support: '지원',
    community: '커뮤니티',
    license: '라이선스',
    acknowledgments: '감사의 글',
    acknowledgements: '감사의 글',
    credits: '크레딧',
    references: '참고 자료',
    'table of contents': '목차',
    'what is this?': '소개',
  })
);

function translateMarkdownHeading(rawText) {
  if (typeof rawText !== 'string') return null;
  const cleaned = rawText.replace(/\s+/g, ' ').trim();
  if (!cleaned || cleaned.length > 60) return null;
  return MARKDOWN_HEADING_MAP.get(cleaned.toLowerCase()) || null;
}

function getDictionaryStats() {
  return {
    commonCount: DEV_MAP.size,
    easyOverridesCount: Object.keys(EASY_MODE_OVERRIDES).length,
    dynamicRuleCount: DYNAMIC_RULES.length,
    headingCount: MARKDOWN_HEADING_MAP.size,
  };
}


/* ===== content/page_fsm.js ===== */
/**
 * PageController Virtual Finite State Machine (FSM)
 *
 * States:
 *   IDLE      -> Initial state before boot
 *   ACTIVE    -> Translating UI/content and observing DOM/route transitions
 *   PAUSED    -> User toggled original English view (restored cleanly, observer idle)
 *   DESTROYED -> Permanently torn down (idempotent cleanup)
 *
 * Key invariants:
 *   1. Every route transition, toggle, or settings reload monotonically bumps `generation`.
 *      Any async Tier 2 translation resolving for an older generation is dropped.
 *   2. Self-induced DOM writes happen inside `runGuardedMutation()` which sets `isMutating`
 *      depth counter so MutationObserver never re-enters an infinite loop.
 *   3. Repeated start/pause/route events are idempotent and never leak timers/observers.
 */

const PAGE_STATE = Object.freeze({
  IDLE: 'IDLE',
  ACTIVE: 'ACTIVE',
  PAUSED: 'PAUSED',
  DESTROYED: 'DESTROYED',
});

class PageControllerFSM {
  constructor(hooks = {}) {
    this.state = PAGE_STATE.IDLE;
    this.generation = 0;
    this.currentUrl = '';
    this.mutationDepth = 0;
    this.hooks = hooks;
    this.transitionLog = [];
  }

  get isMutating() {
    return this.mutationDepth > 0;
  }

  isGenerationCurrent(gen) {
    return this.state === PAGE_STATE.ACTIVE && gen === this.generation;
  }

  runGuardedMutation(fn) {
    this.mutationDepth += 1;
    try {
      return fn();
    } finally {
      this.mutationDepth -= 1;
    }
  }

  _record(from, to, reason) {
    this.transitionLog.push({ from, to, reason, gen: this.generation });
    if (this.transitionLog.length > 50) this.transitionLog.shift();
  }

  start(url, enabled = true) {
    if (this.state === PAGE_STATE.DESTROYED) return this.generation;
    // Idempotent guard: if already started on the same URL with same enabled state, do not bump generation
    if (this.state !== PAGE_STATE.IDLE) {
      if (url && url !== this.currentUrl) {
        this.onRouteChange(url);
      }
      if (enabled && this.state === PAGE_STATE.PAUSED) this.resume();
      else if (!enabled && this.state === PAGE_STATE.ACTIVE) this.pause();
      return this.generation;
    }
    this.currentUrl = url || '';
    const prev = this.state;

    if (!enabled) {
      this.generation += 1;
      this.state = PAGE_STATE.PAUSED;
      this._record(prev, this.state, 'start_paused');
      this.hooks.onPause?.(this.generation);
      return this.generation;
    }

    this.generation += 1;
    this.state = PAGE_STATE.ACTIVE;
    this._record(prev, this.state, 'start_active');
    this.hooks.onActivate?.(this.generation, this.currentUrl, 'initial');
    return this.generation;
  }

  onRouteChange(newUrl) {
    if (this.state === PAGE_STATE.DESTROYED) return false;
    const normalized = newUrl || '';
    if (normalized === this.currentUrl && this.state !== PAGE_STATE.IDLE) {
      return false;
    }
    this.currentUrl = normalized;
    this.generation += 1;
    this._record(this.state, this.state, 'route_change');
    if (this.state === PAGE_STATE.ACTIVE) {
      this.hooks.onRouteActivated?.(this.generation, normalized);
    } else {
      this.hooks.onRouteWhilePaused?.(this.generation, normalized);
    }
    return true;
  }

  /**
   * Turbo can replace `document.body` for a render on the SAME url. Existing observers
   * and translated nodes are detached, but `onRouteChange` treats a same-URL change as a
   * no-op. This forces a fresh generation + re-activation even when the url is unchanged.
   */
  forceResetForBodySwap(newUrl) {
    if (this.state === PAGE_STATE.DESTROYED) return this.generation;
    const normalized = newUrl || this.currentUrl;
    this.currentUrl = normalized;
    this.generation += 1;
    const prev = this.state;
    if (this.state === PAGE_STATE.ACTIVE) {
      this._record(prev, this.state, 'body_swap');
      this.hooks.onRouteActivated?.(this.generation, normalized);
    } else {
      this._record(prev, this.state, 'body_swap');
      this.hooks.onRouteWhilePaused?.(this.generation, normalized);
    }
    return this.generation;
  }

  pause() {
    if (this.state === PAGE_STATE.DESTROYED || this.state === PAGE_STATE.PAUSED) {
      return this.generation;
    }
    const prev = this.state;
    this.generation += 1;
    this.state = PAGE_STATE.PAUSED;
    this._record(prev, this.state, 'pause');
    this.hooks.onPause?.(this.generation);
    return this.generation;
  }

  resume() {
    if (this.state === PAGE_STATE.DESTROYED || this.state === PAGE_STATE.ACTIVE) {
      return this.generation;
    }
    const prev = this.state;
    this.generation += 1;
    this.state = PAGE_STATE.ACTIVE;
    this._record(prev, this.state, 'resume');
    this.hooks.onActivate?.(this.generation, this.currentUrl, 'resume');
    return this.generation;
  }

  toggle() {
    if (this.state === PAGE_STATE.ACTIVE) {
      this.pause();
      return false;
    }
    if (this.state === PAGE_STATE.PAUSED || this.state === PAGE_STATE.IDLE) {
      this.resume();
      return true;
    }
    return false;
  }

  retranslate(reason = 'settings_changed') {
    if (this.state !== PAGE_STATE.ACTIVE) return this.generation;
    this.generation += 1;
    this._record(this.state, this.state, reason);
    this.hooks.onRetranslate?.(this.generation, reason);
    return this.generation;
  }

  destroy() {
    if (this.state === PAGE_STATE.DESTROYED) return;
    const prev = this.state;
    this.generation += 1;
    this.state = PAGE_STATE.DESTROYED;
    this._record(prev, this.state, 'destroy');
    this.hooks.onDestroy?.(this.generation);
  }
}


/* ===== content/dom_translator.js ===== */
/**
 * Tier 1: React-Safe 0ms Local UI DOM Translator
 *
 * Design guarantees:
 * 1. Never inserts wrapper elements (<font>, <span>) around text nodes -> zero React removeChild/insertBefore crashes.
 * 2. Tracks original & translated values in WeakMaps (plus a Set of live references for instant restore).
 * 3. Detects React state updates: if a tracked TextNode's current value differs from our last `translated`
 *    value, React overwrote it with fresh English text (e.g., "Star" -> "Starred"). We update `original`
 *    to the new React value before translating again, so toggling back to English NEVER reverts stale React state!
 * 4. Localizes GitHub <relative-time> custom elements via native `lang="ko"` (Shadow DOM + tooltip localized natively).
 */
// Short dictionary labels whose meaning flips between UI chrome and user data
// ("Star" button vs. a repo/branch literally named "star"). Never translated when
// they sit inside an identifier context (usernames, repo names, branches, refs).
const AMBIGUOUS_UI_LABELS = new Set([
  'star',
  'stars',
  'fork',
  'forks',
  'watch',
  'watching',
  'default',
  'starred',
  'unstar',
  'unwatch',
]);

// Regions that represent author/repository/branch identifiers rather than UI labels.
const IDENTIFIER_CONTEXT_SELECTOR = [
  '.author',
  '.commit-ref',
  '.branch-name',
  '.Truncate-text',
  '[data-hovercard-type="user"]',
  '[data-hovercard-type="organization"]',
  '[data-hovercard-type="repository"]',
].join(',');

// Clear UI affordances where an ambiguous label IS chrome (counts, tabs, buttons, headings).
const CLEAR_UI_CONTEXT_SELECTOR = [
  'button',
  '[role="button"]',
  '[role="tab"]',
  'a.btn',
  '[role="heading"]',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  '.Counter',
  '[class*="counter" i]',
  '[class*="count" i]',
].join(',');

/**
 * True ONLY for user-editable regions (form controls + contenteditable), or for
 * invalid/null non-element nodes (fail closed).
 *
 * Tier 2 must use this instead of `isProtectedElement()`: `.markdown-body` is ignored by
 * Tier 1 (blind UI translation) but is the PRIMARY Tier 2 target, so treating it as
 * "editable" silently skipped every README/issue body (N-01 regression).
 */
function isEditableRegion(el) {
  if (!el || el.nodeType !== 1) return true;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'OPTION') {
    return true;
  }
  if (el.isContentEditable) return true;
  if (typeof el.closest === 'function' && el.closest('[contenteditable]')) return true;
  return false;
}

class DomUiTranslator {
  constructor() {
    // WeakMap<Text, { original: string, translated: string }>
    this.textRecords = new WeakMap();
    this.trackedTextNodes = new Set();

    // WeakMap<Element, Map<string, { original: string, translated: string }>>
    this.attrRecords = new WeakMap();
    this.trackedAttrElements = new Set();

    // WeakMap<Element, string | null> (original lang attr of <relative-time>)
    this.relTimeRecords = new WeakMap();
    this.trackedRelTimes = new Set();

    this.metrics = {
      translatedTextNodes: 0,
      translatedAttrs: 0,
      localizedRelTimes: 0,
      lastScanMs: 0,
      scanCount: 0,
    };
  }

  /**
   * Tier 1 protection predicate: skip tags, editable regions, AND Tier-1-ignore UI zones
   * (including `.markdown-body`, which Tier 2 handles selectively). Never use this as the
   * Tier 2 "editable" check — use the exported `isEditableRegion()` there.
   */
  isProtectedElement(el) {
    if (!el || el.nodeType !== 1) return true;
    if (SKIP_TAGS.has(el.tagName)) return true;
    // Every editable region (including `plaintext-only` and inherited `contenteditable`)
    // must stay untouched so React/ProseMirror never fights our TextNode writes.
    if (isEditableRegion(el)) return true;
    if (typeof el.closest === 'function' && el.closest(UI_IGNORE_SELECTOR)) {
      return true;
    }
    return false;
  }

  /**
   * True when a TextNode currently holds the exact value WE wrote for it. Used by the
   * MutationObserver to filter out our own `characterData` mutations (React/Turbo updates
   * arrive with a different value and are therefore NOT filtered).
   */
  isKnownSelfMutation(node) {
    if (!node) return false;
    if (node.nodeType === 3) {
      const rec = this.textRecords.get(node);
      return Boolean(rec && rec.translated === node.nodeValue);
    }
    // Element fallback: any tracked translated attribute currently matches our record.
    if (node.nodeType === 1) {
      const map = this.attrRecords.get(node);
      if (!map || typeof node.getAttribute !== 'function') return false;
      for (const [attr, rec] of map.entries()) {
        if (node.getAttribute(attr) === rec.translated) return true;
      }
    }
    return false;
  }

  /**
   * Ambiguous short labels ("Star", "Fork", "watch", "default"...) must only be translated
   * in genuine UI chrome. Inside author/repository/branch identifier regions they are data.
   */
  _isAmbiguousIdentifierContext(trimmed, parent) {
    if (!parent || !AMBIGUOUS_UI_LABELS.has(trimmed.toLowerCase())) return false;
    if (typeof parent.closest !== 'function') return false;
    if (!parent.closest(IDENTIFIER_CONTEXT_SELECTOR)) return false;
    // Explicit identifier ancestors (author, branch ref, breadcrumb repo/owner link, hovercard)
    // take precedence over generic heading/button/count chrome unless this really is a
    // genuine action button/count inside the chrome.
    const clearUi = parent.closest(CLEAR_UI_CONTEXT_SELECTOR);
    if (!clearUi) return true;
    const isActionButton =
      typeof clearUi.matches === 'function' && clearUi.matches('button, [role="button"], a.btn');
    const isCounter =
      typeof clearUi.matches === 'function' &&
      clearUi.matches('.Counter, [class*="counter" i], [class*="count" i]');
    return !(isActionButton || isCounter);
  }

  /**
   * Context-sensitive UI translation override for ambiguous short English labels:
   * - "Type" next to <kbd>/</kbd> ("Type / to search") -> "" (paired with "to search" -> "키로 검색")
   * - "New" inside a badge/label (non-button/non-link span) -> "신규" instead of "새로 만들기"
   */
  _translateWithContext(node, sourceText, glossaryMode) {
    const trimmed = sourceText.trim();
    const parent = node.parentElement;

    // Guard: "star"/"fork"/"watch"/"default" as repo owner, username, branch or tag name
    // must stay verbatim even though the dictionary knows them as UI buttons.
    if (this._isAmbiguousIdentifierContext(trimmed, parent)) {
      return null;
    }

    if (trimmed === 'Type' && parent) {
      const nextEl = node.nextSibling?.nodeType === 1 ? node.nextSibling : parent.nextElementSibling;
      const parentText = (parent.closest?.('button, a, div, span')?.textContent || '').toLowerCase();
      if (
        nextEl?.tagName === 'KBD' ||
        parent.querySelector?.('kbd') ||
        parentText.includes('to search') ||
        parentText.includes('키로 검색')
      ) {
        // Turn "Type [/] to search" cleanly into "[/] 키로 검색"
        return '';
      }
    }

    if (trimmed === 'New' && parent) {
      const cls = typeof parent.className === 'string' ? parent.className : '';
      const isBadge =
        /label|badge|pill|counter|tag/i.test(cls) ||
        (parent.tagName === 'SPAN' && !parent.closest?.('button, a'));
      if (isBadge) {
        const m = sourceText.match(/^(\s*)(.*?)(\s*)$/s);
        return `${m ? m[1] : ''}신규${m ? m[3] : ''}`;
      }
    }

    // Branch/tag switcher footer: "View all " + <span>branches</span> -> "모든 브랜치 보기" style
    if ((trimmed === 'branches' || trimmed === 'tags') && parent) {
      const linkText = (parent.closest?.('a, button')?.textContent || '').toLowerCase();
      if (linkText.includes('모두 보기') || linkText.includes('view all')) {
        const m = sourceText.match(/^(\s*)(.*?)(\s*)$/s);
        const ko = trimmed === 'branches' ? (glossaryMode === 'easy' ? '분기' : '브랜치') : '태그';
        return `${m ? m[1] : ''}${ko}${m ? m[3] : ''}`;
      }
    }

    // PR merge header: `react:main` "from" `user:branch` -> "←"
    if (trimmed === 'from' && parent) {
      const prevText = parent.textContent || '';
      if (prevText.includes('병합') || prevText.includes('into') || prevText.includes('commit')) {
        const m = sourceText.match(/^(\s*)(.*?)(\s*)$/s);
        return `${m ? m[1] : ''}←${m ? m[3] : ''}`;
      }
    }

    // Compound metadata lines like "wndi1130-dot/repo#1 · Opened by wndi1130-dot · Updated "
    if (
      trimmed.length <= 140 &&
      /\b(Opened by|Created by|Closed by|Merged by)\b|(?:^|·\s*)(Updated|Created)\b/.test(trimmed)
    ) {
      const replaced = sourceText
        .replace(/\bOpened by\b/g, '열음:')
        .replace(/\bCreated by\b/g, '작성:')
        .replace(/\bClosed by\b/g, '닫음:')
        .replace(/\bMerged by\b/g, '병합:')
        .replace(/(^|[·•]\s*)Updated\b/g, '$1업데이트')
        .replace(/(^|[·•]\s*)Created\b/g, '$1생성');
      if (replaced !== sourceText) return replaced;
    }

    return translateUiText(sourceText, glossaryMode);
  }

  /**
   * Translates a single TextNode in-place if it matches our UI dictionary.
   */
  translateTextNode(node, glossaryMode) {
    if (!node || node.nodeType !== 3) return false;
    const parent = node.parentElement;
    if (!parent || this.isProtectedElement(parent)) return false;

    const current = node.nodeValue;
    if (!current || !current.trim()) return false;

    const rec = this.textRecords.get(node);
    let sourceText = current;

    if (rec) {
      if (current === rec.translated) {
        // Already translated with current or previous mode; re-evaluate from `rec.original`
        // in case glossaryMode changed!
        sourceText = rec.original;
      } else {
        // React or GitHub updated the node to a new value (e.g. "Star" -> "Starred").
        // Treat the new value as the authoritative original.
        sourceText = current;
      }
    }

    if (isMostlyKorean(sourceText)) {
      // If React updated it to Korean itself, drop stale record
      if (rec && current !== rec.translated) {
        this.textRecords.delete(node);
        this.trackedTextNodes.delete(node);
      }
      return false;
    }

    if (isCodeOrIdentifierLike(sourceText)) {
      // Exception: single-word known UI words like "Code", "Fork", "Star", "Tags" are handled
      // only if dictionary explicitly has them; otherwise skip identifiers.
      const exactHit = this._translateWithContext(node, sourceText, glossaryMode);
      if (exactHit === null || exactHit === undefined) return false;
      return this._applyTextTranslation(node, sourceText, exactHit);
    }

    const translated = this._translateWithContext(node, sourceText, glossaryMode);
    if (translated === null || translated === undefined) {
      // If mode switched and no longer translates, ensure original is shown
      if (rec && current === rec.translated) {
        node.nodeValue = rec.original;
        this.textRecords.delete(node);
        this.trackedTextNodes.delete(node);
      }
      return false;
    }

    return this._applyTextTranslation(node, sourceText, translated);
  }

  _applyTextTranslation(node, original, translated) {
    if (node.nodeValue !== translated) {
      node.nodeValue = translated;
    }
    this.textRecords.set(node, { original, translated });
    this.trackedTextNodes.add(node);
    return true;
  }

  /**
   * Translates safe UI attributes (`placeholder`, `aria-label`, `title`) on an element.
   */
  translateElementAttrs(el, glossaryMode) {
    if (!el || el.nodeType !== 1) return 0;
    // Editable regions (contenteditable / plaintext-only) must never be mutated anywhere.
    if (el.isContentEditable) return 0;
    if (typeof el.closest === 'function' && el.closest('[contenteditable]')) return 0;
    // Placeholders of form controls are safe even though INPUT/TEXTAREA are SKIP_TAGS for text.
    const isFormControl = el.tagName === 'INPUT' || el.tagName === 'TEXTAREA';
    if (SKIP_TAGS.has(el.tagName) && !isFormControl) {
      return 0;
    }
    if (typeof el.closest === 'function' && el.closest('.markdown-body, pre, code, .ghko-hud, .ghko-section-bar')) {
      return 0;
    }

    let changed = 0;
    let map = this.attrRecords.get(el);

    for (const attr of TRANSLATABLE_ATTRS) {
      if (!el.hasAttribute(attr)) continue;
      // Do not touch title on <relative-time> (handled natively by lang="ko")
      if (attr === 'title' && el.tagName === 'RELATIVE-TIME') continue;

      const current = el.getAttribute(attr);
      if (!current || !current.trim()) continue;

      const rec = map ? map.get(attr) : null;
      const sourceText = rec && current === rec.translated ? rec.original : current;

      if (isMostlyKorean(sourceText)) continue;
      const translated = translateUiText(sourceText, glossaryMode);
      if (!translated) continue;

      if (current !== translated) {
        el.setAttribute(attr, translated);
      }
      if (!map) {
        map = new Map();
        this.attrRecords.set(el, map);
        this.trackedAttrElements.add(el);
      }
      map.set(attr, { original: sourceText, translated });
      changed += 1;
    }
    return changed;
  }

  /**
   * Localizes <relative-time> elements natively using `lang="ko"`.
   * Runs even inside commit rows where commit messages themselves are protected,
   * while still avoiding raw code blocks and extension HUD elements.
   */
  localizeRelativeTime(el) {
    if (!el || el.nodeType !== 1 || el.tagName !== 'RELATIVE-TIME') return false;
    if (typeof el.closest === 'function' && el.closest('pre, code, .markdown-body, .ghko-hud')) {
      return false;
    }
    // Respect editable regions even for relative-time localization.
    if (el.isContentEditable) return false;
    if (typeof el.closest === 'function' && el.closest('[contenteditable]')) return false;
    if (!this.relTimeRecords.has(el)) {
      const prevLang = el.hasAttribute('lang') ? el.getAttribute('lang') : null;
      this.relTimeRecords.set(el, prevLang);
      this.trackedRelTimes.add(el);
    }
    if (el.getAttribute('lang') !== 'ko') {
      el.setAttribute('lang', 'ko');
      return true;
    }
    return false;
  }

  /**
   * Translates a DOM subtree (document.body or a newly added MutationObserver node).
   */
  translateSubtree(root, options = {}) {
    if (!root) return { textCount: 0, attrCount: 0, relTimeCount: 0, elapsedMs: 0 };
    const {
      glossaryMode = 'dev',
      translateUI = true,
      translateRelativeTime = true,
    } = options;

    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    let textCount = 0;
    let attrCount = 0;
    let relTimeCount = 0;

    if (root.nodeType === 3) {
      if (translateUI && this.translateTextNode(root, glossaryMode)) {
        textCount += 1;
      }
    } else if (root.nodeType === 1 || root.nodeType === 9 || root.nodeType === 11) {
      const container = root.nodeType === 9 ? root.body : root;
      if (!container) return { textCount: 0, attrCount: 0, relTimeCount: 0, elapsedMs: 0 };

      // Always localize <relative-time> inside the subtree (including latest-commit rows!)
      if (translateRelativeTime) {
        if (container.tagName === 'RELATIVE-TIME') {
          if (this.localizeRelativeTime(container)) relTimeCount += 1;
        }
        if (typeof container.querySelectorAll === 'function') {
          const rels = container.querySelectorAll('relative-time');
          for (let i = 0; i < rels.length; i += 1) {
            if (this.localizeRelativeTime(rels[i])) relTimeCount += 1;
          }
        }
      }

      // Skip UI text walking if the root element itself is inside a protected zone
      if (container.nodeType === 1 && this.isProtectedElement(container)) {
        if (translateUI && (container.tagName === 'INPUT' || container.tagName === 'TEXTAREA')) {
          attrCount += this.translateElementAttrs(container, glossaryMode);
        }
      } else if (translateUI) {
        // 1. Walk text nodes efficiently with TreeWalker, rejecting protected subtrees early
        const doc = container.ownerDocument || (root.nodeType === 9 ? root : document);
        const walker = doc.createTreeWalker(container, 4 /* NodeFilter.SHOW_TEXT */, {
          acceptNode: (textNode) => {
            const p = textNode.parentElement;
            if (!p) return 2; // FILTER_REJECT
            if (SKIP_TAGS.has(p.tagName)) return 2;
            if (!textNode.nodeValue || !textNode.nodeValue.trim()) return 2;
            if (typeof p.closest === 'function' && p.closest(UI_IGNORE_SELECTOR)) {
              return 2;
            }
            return 1; // FILTER_ACCEPT
          },
        });

        let curr = walker.nextNode();
        while (curr) {
          if (this.translateTextNode(curr, glossaryMode)) {
            textCount += 1;
          }
          curr = walker.nextNode();
        }

        // 2. Translate safe attributes on interactive UI elements
        if (container.nodeType === 1) {
          attrCount += this.translateElementAttrs(container, glossaryMode);
        }
        if (typeof container.querySelectorAll === 'function') {
          const attrEls = container.querySelectorAll('[placeholder], [aria-label], button[title], a[title]');
          for (let i = 0; i < attrEls.length; i += 1) {
            attrCount += this.translateElementAttrs(attrEls[i], glossaryMode);
          }
        }
      }
    }

    this._pruneDetached();
    const elapsedMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
    this.metrics.lastScanMs = Math.round(elapsedMs * 100) / 100;
    this.metrics.scanCount += 1;
    this.metrics.translatedTextNodes = this.trackedTextNodes.size;
    this.metrics.translatedAttrs = this.trackedAttrElements.size;
    this.metrics.localizedRelTimes = this.trackedRelTimes.size;

    return { textCount, attrCount, relTimeCount, elapsedMs };
  }

  /**
   * Restores every translated TextNode, attribute, and <relative-time> back to original English.
   * Respects any fresh React updates made since our translation!
   */
  restoreAll() {
    for (const node of this.trackedTextNodes) {
      const rec = this.textRecords.get(node);
      if (rec && node.isConnected && node.nodeValue === rec.translated) {
        node.nodeValue = rec.original;
      }
      this.textRecords.delete(node);
    }
    this.trackedTextNodes.clear();

    for (const el of this.trackedAttrElements) {
      const map = this.attrRecords.get(el);
      if (map && el.isConnected) {
        for (const [attr, rec] of map.entries()) {
          if (el.getAttribute(attr) === rec.translated) {
            el.setAttribute(attr, rec.original);
          }
        }
      }
      this.attrRecords.delete(el);
    }
    this.trackedAttrElements.clear();

    for (const el of this.trackedRelTimes) {
      const prevLang = this.relTimeRecords.get(el);
      if (el.isConnected) {
        if (prevLang === null || prevLang === undefined) {
          el.removeAttribute('lang');
        } else {
          el.setAttribute('lang', prevLang);
        }
      }
      this.relTimeRecords.delete(el);
    }
    this.trackedRelTimes.clear();

    this.metrics.translatedTextNodes = 0;
    this.metrics.translatedAttrs = 0;
    this.metrics.localizedRelTimes = 0;
  }

  _pruneDetached() {
    if (this.trackedTextNodes.size > 4000) {
      for (const n of this.trackedTextNodes) {
        if (!n.isConnected) this.trackedTextNodes.delete(n);
      }
    }
    if (this.trackedAttrElements.size > 2000) {
      for (const el of this.trackedAttrElements) {
        if (!el.isConnected) this.trackedAttrElements.delete(el);
      }
    }
    if (this.trackedRelTimes.size > 1000) {
      for (const el of this.trackedRelTimes) {
        if (!el.isConnected) this.trackedRelTimes.delete(el);
      }
    }
  }

  getMetrics() {
    return { ...this.metrics };
  }
}


/* ===== content/content_translator.js ===== */
/**
 * Tier 2: Smart Content Translator (About, README, Issues, PRs, Releases, Discussions)
 *
 * Key engineering invariants:
 * 1. React-managed single text blocks (About description, Issue/PR titles) ONLY mutate
 *    `TextNode.nodeValue` in-place (zero child node insertion/removal -> zero React crashes).
 * 2. Static Markdown blocks (`.markdown-body` paragraphs, list items, headings, table cells)
 *    preserve inline `<code>`, `<kbd>`, `<a>`, `<img>` elements intact by replacing them with
 *    numbered slot tokens before translation and re-inserting the original live DOM elements.
 * 3. Uses IntersectionObserver for viewport-first lazy batching so huge READMEs never lag.
 * 4. Every async write checks `fsm.isGenerationCurrent(gen)` before touching the DOM.
 * 5. Prefers Chrome Built-in On-Device `self.Translator` when already `'available'`,
 *    falling back seamlessly to the MV3 Service Worker cached batch translator.
 */




const INLINE_PROTECTED_TAGS = new Set(['CODE', 'KBD', 'SAMP', 'VAR', 'PRE', 'SCRIPT', 'STYLE', 'SVG', 'IMG', 'MATH']);
const INLINE_ATOMIC_TAGS = new Set([...INLINE_PROTECTED_TAGS, 'A', 'BR']);
const FORMATTING_TAGS = new Set(['STRONG', 'EM', 'B', 'I', 'DEL', 'SUB', 'SUP']);
const PROTECTED_DESCENDANT_SELECTOR = 'code,kbd,samp,var,img,br,a';
// Maximum text length for treating a formatting wrapper with protected descendants
// as a single atomic slot instead of degrading to non-destructive bilingual mode.
const MAX_ATOMIC_WRAPPER_TEXT = 200;

const MARKDOWN_BLOCK_SELECTOR = 'p, li, h1, h2, h3, h4, h5, h6, blockquote > p, td, th, dt, dd, summary';

/**
 * Tier 2 editable guard. MUST be the narrow `isEditableRegion()` (form controls +
 * contenteditable) and NOT `DomUiTranslator.isProtectedElement()`, which also ignores
 * `.markdown-body` for Tier 1. Using the Tier 1 predicate here skipped every README /
 * issue body and broke all markdown translation (N-01).
 */
function isInsideEditable(el) {
  try {
    return isEditableRegion(el);
  } catch {
    return true; // fail closed
  }
}

/**
 * Detects pages whose content must never be sent to a remote (Google Translate) endpoint:
 * GitHub Enterprise / custom hosts, private repositories, and anything GitHub marks private.
 * Pure and dependency-light so it can be unit tested.
 */
/**
 * Routes that are GitHub-owned public chrome (explore/trending/topics/features/pricing)
 * and therefore have no repository scope to leak. The root "/" is not one of them: when signed
 * in it is a dashboard that can show private activity.
 */
function isKnownPublicNonRepoRoute(pathname) {
  const path = String(pathname || '/');
  return /^\/(explore|trending|topics|features|pricing)(\/|$)/.test(path);
}

/**
 * True when a visibility badge sits inside a genuine repository header container, so a
 * stray page-level "Public" label elsewhere can never be mistaken for a public repo.
 */
const REPO_HEADER_SELECTOR =
  '#repository-container-header, [data-testid="repo-title"], .AppHeader-context-full, [itemtype*="SoftwareSourceCode"], main .pagehead';

function isInRepoHeaderContainer(el) {
  if (!el || typeof el.closest !== 'function') return false;
  try {
    return Boolean(el.closest(REPO_HEADER_SELECTOR));
  } catch {
    return false;
  }
}

function isPrivateOrNonPublicPage(doc, loc) {
  try {
    const locationObj = loc || (typeof location !== 'undefined' ? location : null);
    if (!locationObj || !locationObj.hostname) return true;
    // Non-github.com hosts (Enterprise, GHE custom domains, other sites) are blocked.
    if (locationObj.hostname !== 'github.com') return true;

    const d = doc || (typeof document !== 'undefined' ? document : null);
    if (!d) return true; // fail closed: cannot inspect metadata -> never leak remotely

    // Only an affirmative `repository_public="true"` meta tag may confirm public on its own.
    // (`is_private="false"` is NOT sufficient: absence/oddity must never be read as public.)
    let publicConfirmed = false;
    let repoScopedPublicBadge = false;

    // GitHub embeds repository visibility in octolytics meta tags.
    const metaEls = d.querySelectorAll?.('meta[name^="octolytics-dimension-repository"]') || [];
    for (const meta of metaEls) {
      const name = (meta.getAttribute?.('name') || '').toLowerCase();
      const content = (meta.getAttribute?.('content') || '').toLowerCase();
      if (name === 'octolytics-dimension-repository_public') {
        if (content === 'true') publicConfirmed = true;
        else if (content === 'false') return true;
      }
      if (name === 'octolytics-dimension-repository_is_private' && content === 'true') return true;
      if (name === 'octolytics-dimension-repository_is_internal' && content === 'true') return true;
    }

    // Visibility labels: ANY "Private"/"Internal" anywhere blocks (fail closed). A "Public"
    // badge only counts when it sits inside a genuine repository header container, so a
    // stray non-repo "Public" label can never unlock remote translation.
    const badgeEls =
      d.querySelectorAll?.('[data-testid*="visibility"], .repo-visibility, .Label--secondary') || [];
    for (const badge of badgeEls) {
      const text = (badge.textContent || '').trim();
      if (/^private$/i.test(text) || /\bprivate repository\b/i.test(text)) return true;
      if (/^internal$/i.test(text) || /\binternal repository\b/i.test(text)) return true;
      if (
        (/^public$/i.test(text) || /\bpublic repository\b/i.test(text)) &&
        isInRepoHeaderContainer(badge)
      ) {
        repoScopedPublicBadge = true;
      }
    }

    if (publicConfirmed || repoScopedPublicBadge) return false;

    // No positive public signal available yet. GitHub-owned non-repo chrome pages are
    // safe; every other route (repo/issue/PR/etc.) fails closed until visibility appears.
    const pathname = locationObj.pathname || '/';
    if (isKnownPublicNonRepoRoute(pathname)) return false;
    return true;
  } catch {
    // Fail closed: if we cannot determine visibility, never leak remotely.
    return true;
  }
}

// Hash-independent selectors for 2026 GitHub React CSS Modules + legacy markup
const ABOUT_SELECTORS = [
  '[class*="sidebarSection__"] p[class*="description__"]',
  'p[class*="description__"]',
  '.BorderGrid-cell p.f4',
  '.Layout-sidebar p.f4',
];

const TITLE_SELECTORS = [
  '[data-testid="issue-title"]',
  'h1 .js-issue-title',
  'bdi.js-issue-title',
];

// Additional selectors excluded from Tier 1.5 auto UI-sentence fallback so user-authored
// titles, workflow names, branch refs, and repo/PR links are never unexpectedly altered.
const UI_PROSE_EXTRA_EXCLUDE = [
  '[data-testid="issue-pr-title-link"]',
  '.js-navigation-open.markdown-title',
  '[itemprop="name codeRepository"]',
  'a[href*="/actions/workflows/"]',
  'a[href*="/actions/runs/"]',
  'a[href*="/commit/"]',
  'a[href*="/pull/"]',
  'a[href*="/issues/"]',
  'a[href*="/discussions/"]',
  '.js-issue-row a.Link--primary',
  'relative-time',
  'time',
  'kbd',
].join(',');

const BANNER_OR_FEED_SELECTOR =
  '.flash, [role="alert"], [class*="Banner"], [class*="banner"], .js-notice, [class*="Notice"], [class*="changelog"], [class*="Changelog"], aside, [class*="promo"], [class*="Promo"]';

/**
 * Pure predicate deciding whether an unmatched UI TextNode is a genuine natural-language
 * English UI sentence (e.g. 2FA alert banner, changelog entry, Copilot card subtitle,
 * settings help text) safe to translate in-place with caching.
 */
function isTranslatableUiSentence(rawText, inHighSignalContainer = false) {
  if (typeof rawText !== 'string') return false;
  const t = rawText.replace(/\s+/g, ' ').trim();
  const minLen = inHighSignalContainer ? 10 : 16;
  if (t.length < minLen || t.length > 520) return false;
  if (isMostlyKorean(t)) return false;
  if (isCodeOrIdentifierLike(t)) return false;
  if (/^©\s*\d{4}\s+GitHub/i.test(t)) return false;
  if (/^GHSA-[a-z0-9-]+$/i.test(t)) return false;
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(#\d+)?$/.test(t)) return false;
  if (!shouldTranslateProse(t)) return false;

  // Require enough English words so proper nouns / brand names are skipped
  const words = t.match(/[A-Za-z][A-Za-z'-]{1,}/g) || [];
  const minWords = inHighSignalContainer ? 2 : 3;
  if (words.length < minWords) return false;

  return true;
}

class SmartContentTranslator {
  constructor(fsm) {
    this.fsm = fsm;
    this.settings = null;
    this.localMemoryCache = new Map();

    // Active translated markdown blocks & UI prose nodes for instant restore
    // Map<Node, { mode: 'replace'|'bilingual'|'textnode'|'attr', ... }>
    this.translatedBlocks = new Map();
    // Elements/TextNodes queued or currently translating: WeakMap<node, jobToken>.
    // Storing the owning job token lets a stale (old-generation) job NEVER clear the
    // pending mark belonging to a newer job for the same element.
    this.pendingElements = new WeakMap();
    this.jobSeq = 0;
    // Section control bars inserted above .markdown-body
    this.sectionBars = new Map(); // Map<Element (markdownBody), Element (bar)>
    this.sectionPaused = new WeakSet(); // Per-section manual "show original"
    // Per-section bilingual override (does not mutate global `this.settings`, which is
    // overwritten by the next `scanPage(settings)` call).
    this.sectionBilingual = new WeakMap(); // WeakMap<Element, boolean>
    // Per-section epoch: bumped on toggle-section / toggle-bilingual so in-flight
    // results captured under the old section state are discarded.
    this.sectionEpochs = new WeakMap();
    // Known values we wrote into Tier 2 textnode/attr jobs (for mutation self-filtering).
    this.selfMutationValues = new WeakMap(); // WeakMap<Node, Set<string>>

    this.intersectionObserver = null;
    this.batchQueue = [];
    this.batchTimer = null;

    // Circuit cooldown bookkeeping (CIRCUIT_OPEN retryAfterMs)
    this.cooldownUntil = 0;
    this.cooldownTimer = null;
    this.cooldownAttempts = 0;

    // Whether the current page is private / non-github.com (remote MT forbidden)
    this.remoteAllowed = true;
    this.pageIsPrivate = false;

    // Chrome Built-in on-device Translator instance (if already downloaded/available)
    this.onDeviceTranslator = null;
    this.onDeviceChecked = false;
    this.onDeviceStatus = 'unknown'; // 'available' | 'downloadable' | 'unavailable' | 'unknown'
    // Monotonic probe sequence so a stale late probe never overwrites newer state.
    this.probeSeq = 0;

    this.metrics = {
      translatedBlocks: 0,
      cacheHits: 0,
      onDeviceHits: 0,
      remoteHits: 0,
      errors: 0,
      backend: 'auto',
    };
  }

  async probeOnDeviceTranslator() {
    if (this.onDeviceChecked) return this.onDeviceStatus;
    this.onDeviceChecked = true;
    const mySeq = ++this.probeSeq;
    try {
      if (typeof self !== 'undefined' && 'Translator' in self && typeof self.Translator.availability === 'function') {
        const status = await self.Translator.availability({
          sourceLanguage: 'en',
          targetLanguage: 'ko',
        });
        // A newer probe or an invalidation happened while we were awaiting -> discard.
        if (mySeq !== this.probeSeq) return this.onDeviceStatus;
        this.onDeviceStatus = status;
        if (status === 'available' || status === 'readily') {
          const translator = await self.Translator.create({
            sourceLanguage: 'en',
            targetLanguage: 'ko',
          });
          if (mySeq !== this.probeSeq) {
            // Stale late creation: release the redundant translator.
            try {
              translator?.destroy?.();
            } catch {
              // ignore
            }
            return this.onDeviceStatus;
          }
          this.onDeviceTranslator = translator;
          this.metrics.backend = 'on-device';
        }
      } else {
        this.onDeviceStatus = 'unavailable';
      }
    } catch {
      if (mySeq !== this.probeSeq) return this.onDeviceStatus;
      this.onDeviceStatus = 'unavailable';
      this.onDeviceTranslator = null;
    }
    return this.onDeviceStatus;
  }

  /**
   * Invalidates the cached on-device probe so a newly downloaded Chrome translator is
   * discovered without a page reload (retranslate / settings update / route change paths).
   */
  invalidateOnDeviceProbe() {
    // Bump the probe sequence so any in-flight probe discards its late result.
    this.probeSeq += 1;
    const old = this.onDeviceTranslator;
    this.onDeviceTranslator = null;
    if (old && typeof old.destroy === 'function') {
      try {
        old.destroy();
      } catch {
        // ignore translator teardown errors
      }
    }
    this.onDeviceChecked = false;
    this.onDeviceStatus = 'unknown';
  }

  /**
   * Resets queue & observer for a new route/generation without losing cached translations.
   */
  resetForRoute() {
    if (this.batchTimer) {
      clearTimeout(this.batchTimer);
      this.batchTimer = null;
    }
    if (this.cooldownTimer) {
      clearTimeout(this.cooldownTimer);
      this.cooldownTimer = null;
    }
    this.cooldownUntil = 0;
    this.cooldownAttempts = 0;
    this.batchQueue = [];
    if (this.intersectionObserver) {
      this.intersectionObserver.disconnect();
      this.intersectionObserver = null;
    }
    this.pendingElements = new WeakMap();
    this._pruneDetached();
  }

  _getSectionEpoch(sectionEl) {
    if (!sectionEl) return 0;
    return this.sectionEpochs.get(sectionEl) || 0;
  }

  _bumpSectionEpoch(sectionEl) {
    if (!sectionEl) return;
    this.sectionEpochs.set(sectionEl, this._getSectionEpoch(sectionEl) + 1);
  }

  /**
   * Re-evaluates page privacy. When remote translation is not permitted (private repo,
   * enterprise/custom host, or user opt-out), the content translator degrades to
   * local dictionaries + on-device translator only.
   */
  _refreshRemotePolicy() {
    const privatePage = isPrivateOrNonPublicPage(
      typeof document !== 'undefined' ? document : null,
      typeof location !== 'undefined' ? location : null
    );
    const settings = this.settings || {};
    const allowRemote = settings.allowRemoteTranslation !== false;
    const allowPrivate = settings.allowPrivateRepoRemoteTranslation === true;
    this.remoteAllowed = allowRemote && (!privatePage || allowPrivate);
    this.pageIsPrivate = privatePage;
    return this.remoteAllowed;
  }

  /**
   * Restores all translated Tier 2 blocks and removes our section bars.
   */
  restoreAll() {
    this.resetForRoute();
    this.sectionPaused = new WeakSet();

    this.fsm.runGuardedMutation(() => {
      for (const [el, rec] of this.translatedBlocks.entries()) {
        this._restoreSingleElement(el, rec);
      }
      this.translatedBlocks.clear();

      for (const [, bar] of this.sectionBars.entries()) {
        if (bar && bar.isConnected) bar.remove();
      }
      this.sectionBars.clear();
    });

    this.metrics.translatedBlocks = 0;
  }

  /**
   * Shared structural & live DOM node identity verifier for `replace`-mode blocks.
   * Returns `{ ok, liveSlots }` when `node`'s direct children and live inline slots match
   * the exact recorded DOM node references, childCount, and textContent.
   */
  _matchesDomStructure(el, ts, requireSnapshotRefs = false) {
    if (!el || !ts) return { ok: false, liveSlots: [] };
    if ((el.childNodes ? el.childNodes.length : 0) !== ts.childCount) {
      return { ok: false, liveSlots: [] };
    }
    if ((el.textContent || '') !== ts.textContent) {
      return { ok: false, liveSlots: [] };
    }
    const hasChildSnap = Array.isArray(ts.childNodesSnapshot);
    const hasSlotNodes = Array.isArray(ts.slotNodes);
    if (requireSnapshotRefs && (!hasChildSnap || !hasSlotNodes)) {
      return { ok: false, liveSlots: [] };
    }
    if (hasChildSnap) {
      const liveChildren = el.childNodes ? Array.from(el.childNodes) : [];
      if (liveChildren.length !== ts.childNodesSnapshot.length) {
        return { ok: false, liveSlots: [] };
      }
      for (let i = 0; i < liveChildren.length; i += 1) {
        if (liveChildren[i] !== ts.childNodesSnapshot[i]) {
          return { ok: false, liveSlots: [] };
        }
      }
    }
    let live = null;
    try {
      live = this._serializeBlockWithSlots(el, true);
    } catch {
      return { ok: false, liveSlots: [] };
    }
    const liveSlots = (live && live.slots) || [];
    if (hasSlotNodes) {
      if (liveSlots.length !== ts.slotNodes.length) {
        return { ok: false, liveSlots: [] };
      }
      for (let i = 0; i < liveSlots.length; i += 1) {
        if (liveSlots[i] !== ts.slotNodes[i]) {
          return { ok: false, liveSlots: [] };
        }
      }
    }
    return { ok: true, liveSlots };
  }

  /**
   * Verifies the live block still has our exact DOM structure (and live slot/child node
   * identities when recorded; falling back to slotSignatures for legacy synthetic structures).
   * In-place attribute changes (`href`, `src`) on surviving slot DOM nodes remain restorable
   * even before MutationObserver delivers its batch.
   */
  _structureStillMatches(el, structure, allowLiveAttrMutation = false) {
    if (!el || !structure) return true;
    const { ok, liveSlots } = this._matchesDomStructure(el, structure, false);
    if (!ok) return false;
    if (
      allowLiveAttrMutation &&
      Array.isArray(structure.slotNodes) &&
      Array.isArray(structure.childNodesSnapshot)
    ) {
      return true;
    }
    const liveSig = this._computeSlotSignatures(liveSlots);
    if (liveSig.length !== structure.slotSignatures.length) return false;
    for (let i = 0; i < liveSig.length; i += 1) {
      if (liveSig[i] !== structure.slotSignatures[i]) return false;
    }
    return true;
  }

  /**
   * Checks whether a `childList` MutationRecord targeting a `replace`-mode block (or a nested
   * wrapper whose slot was detached into our `DocumentFragment`) matches ONLY our own
   * `_fillWithSlots` / `replaceChildren` write.
   */
  isKnownSelfChildList(node, record) {
    if (!node || node.nodeType !== 1) return false;
    const tb = this.translatedBlocks.get(node);
    if (tb && tb.mode === 'replace' && tb.translatedStructure) {
      const ts = tb.translatedStructure;
      const { ok } = this._matchesDomStructure(node, ts, true);
      if (!ok) return false;
      if (record) {
        const snapSet = new Set(ts.childNodesSnapshot);
        const ownedBeforeSet = new Set([
          ...(Array.isArray(tb.originalNodes) ? tb.originalNodes : []),
          ...(Array.isArray(ts.slotNodes) ? ts.slotNodes : []),
        ]);
        for (const added of record.addedNodes || []) {
          if (!snapSet.has(added)) return false;
        }
        for (const removed of record.removedNodes || []) {
          if (!ownedBeforeSet.has(removed)) return false;
        }
      }
      return true;
    }
    // Nested wrapper case: `_fillWithSlots` or `node.remove()` moves an inline slot out of an
    // inner original wrapper (`<strong><a>...</a></strong>`) into the enclosing translated block's
    // fragment, emitting `{ target: strong, addedNodes: [], removedNodes: [link] }`.
    if (!record) return false;
    const added = record.addedNodes ? Array.from(record.addedNodes) : [];
    const removed = record.removedNodes ? Array.from(record.removedNodes) : [];
    if (added.length > 0 || removed.length === 0) return false;
    for (const [owner, rec] of this.translatedBlocks.entries()) {
      if (!rec || rec.mode !== 'replace' || !rec.translatedStructure) continue;
      const ts = rec.translatedStructure;
      if (!Array.isArray(ts.slotNodes) || ts.slotNodes.length === 0) continue;
      const belongsToOrigWrapper =
        Array.isArray(rec.restorations) &&
        rec.restorations.some((r) => r && r.origParent === node && r.origParent !== owner);
      if (!belongsToOrigWrapper) continue;
      const slotSet = new Set(ts.slotNodes);
      if (removed.every((n) => slotSet.has(n))) {
        return this._matchesDomStructure(owner, ts, true).ok;
      }
    }
    return false;
  }

  _restoreSingleElement(el, rec) {
    if (!rec) return;
    if (rec.bilingualEl && rec.bilingualEl.isConnected) {
      rec.bilingualEl.remove();
    }
    if (rec.mode === 'attr' && el && el.isConnected && rec.attrName) {
      if (el.getAttribute(rec.attrName) === rec.translatedText) {
        el.setAttribute(rec.attrName, rec.originalText);
      }
    } else if (rec.mode === 'textnode' && rec.textNode && rec.textNode.isConnected) {
      if (rec.textNode.nodeValue === rec.translatedText) {
        rec.textNode.nodeValue = rec.originalText;
      }
    } else if (rec.mode === 'replace' && el && el.isConnected && rec.originalNodes) {
      // Skip restoring if React/Turbo has already rewritten the block since our write,
      // so we never clobber fresh English content with a stale snapshot.
      const unchanged = rec.translatedSnapshot === undefined || (el.textContent || '') === rec.translatedSnapshot;
      // Strict structural verification: child count, live slot signatures, and textContent
      // must ALL still be exactly what we wrote. React adding/removing a child (e.g. a fresh
      // <a href="/new">) short-circuits the restore instead of overwriting fresh content.
      const structureOk =
        rec.translatedStructure === undefined ||
        this._structureStillMatches(el, rec.translatedStructure, true);
      if (unchanged && structureOk) {
        // Restore captured slots back into their original parent/sibling position FIRST
        // (their true parent may be nested inside `el`, not `el` itself).
        if (rec.restorations) {
          // Reverse order: restore the LAST nested slot first so that when two slots sit
          // back-to-back inside a wrapper (`<span><code/><a/></span>`), slot 0's captured
          // origNextSibling (slot 1) is already back inside the wrapper before slot 0's
          // insertBefore runs -> never throws NotFoundError.
          for (let i = rec.restorations.length - 1; i >= 0; i -= 1) {
            const r = rec.restorations[i];
            if (!r || !r.node || !r.origParent) continue;
            if (r.origParent === el) continue; // replaceChildren below handles direct children
            const nextSibling =
              r.origNextSibling && r.origNextSibling.parentNode === r.origParent
                ? r.origNextSibling
                : null;
            try {
              r.origParent.insertBefore(r.node, nextSibling);
            } catch {
              // parent might have been detached; fall back to el below
            }
          }
        }
        const nodes = rec.originalNodes.filter((n) => !n.parentElement || n.parentElement === el);
        el.replaceChildren(...nodes);
      }
    }
    if (el && el.removeAttribute) {
      el.removeAttribute('data-ghko-translated');
    }
  }

  /**
   * Scans the current page for Tier 2 targets according to route and user settings.
   */
  scanPage(settings, gen) {
    this.settings = settings;
    if (!this.fsm.isGenerationCurrent(gen)) return;
    this._refreshRemotePolicy();

    const route = classifyGitHubRoute(location.pathname);
    // Never auto-translate prose inside raw source blob viewer
    if (route === 'repo_blob' || route === 'commit_detail') return;

    if (settings.preferOnDeviceTranslator && !this.onDeviceChecked) {
      this.probeOnDeviceTranslator().catch(() => {});
    }

    // 1. Repository About description (React-safe single TextNode replacement)
    if (settings.translateAbout && (route === 'repo_home' || route === 'repo_tree')) {
      this._scanAbout(gen);
    }

    // 2. Issue / PR main title (React-safe single TextNode replacement)
    if (settings.translateDiscussionsAndIssues && (route === 'issue_detail' || route === 'pr_detail')) {
      this._scanTitles(gen);
    }

    // 2-b. Optional Issue / PR list titles translation
    if (settings.translateIssueListTitles && (route === 'repo_issues' || route === 'repo_pulls')) {
      this._scanIssueListTitles(gen);
    }

    // 3. Markdown sections (README, Issues, PRs, Releases, Discussions)
    const allowReadme = settings.translateReadme && (route === 'repo_home' || route === 'repo_tree' || route === 'profile');
    const allowDocs =
      settings.translateDiscussionsAndIssues &&
      (route === 'issue_detail' || route === 'pr_detail' || route === 'repo_releases' || route === 'repo_discussions');

    if (allowReadme || allowDocs) {
      this._scanMarkdownSections(gen, route);
    }

    // 4. Tier 1.5: Smart fallback for unmatched UI banners, changelogs, notices, card descriptions & placeholders
    if (settings.translateUiSentences) {
      this._scanUiSentences(gen);
    }
  }

  _scanUiSentences(gen) {
    if (!document.body) return;
    const candidates = [];

    // 4-a. Unmatched natural-language placeholders on inputs/textareas (e.g. Copilot prompt box)
    const inputs = document.querySelectorAll('input[placeholder], textarea[placeholder]');
    for (const el of inputs) {
      if (this.translatedBlocks.has(el) || this.pendingElements.has(el)) continue;
      if (el.closest?.('.ghko-hud, .ghko-section-bar, pre, code')) continue;
      // INPUT/TEXTAREA placeholders ARE translatable; only true contenteditable editors are not.
      if (el.isContentEditable || el.closest?.('[contenteditable]')) continue;
      const ph = el.getAttribute('placeholder');
      if (!isTranslatableUiSentence(ph, true)) continue;
      this._enqueueJob({
        el,
        kind: 'attr',
        attrName: 'placeholder',
        sourceText: ph.trim(),
        rawOriginal: ph,
        gen,
        priority: 1,
      });
    }

    // 4-b. Unmatched UI prose TextNodes (alerts, 2FA banners, changelog entries, card subtitles, help texts)
    const walker = document.createTreeWalker(document.body, 4 /* SHOW_TEXT */, {
      acceptNode: (textNode) => {
        const p = textNode.parentElement;
        if (!p) return 2;
        if (SKIP_TAGS.has(p.tagName)) return 2;
        if (p.closest(UI_IGNORE_SELECTOR)) return 2;
        if (p.closest(UI_PROSE_EXTRA_EXCLUDE)) return 2;
        if (isInsideEditable(p)) return 2;
        if (this.translatedBlocks.has(textNode) || this.pendingElements.has(textNode)) return 2;
        const val = textNode.nodeValue;
        if (!val || val.trim().length < 10) return 2;
        return 1;
      },
    });

    const vh = window.innerHeight || 900;
    let node = walker.nextNode();
    while (node) {
      const parent = node.parentElement;
      if (parent && parent.isConnected) {
        const inBannerOrFeed = Boolean(parent.closest(BANNER_OR_FEED_SELECTOR));
        if (isTranslatableUiSentence(node.nodeValue, inBannerOrFeed)) {
          // Skip completely hidden elements (e.g. collapsed modals/sr-only chart narration)
          const rect = parent.getBoundingClientRect ? parent.getBoundingClientRect() : null;
          if (!rect || (rect.width > 0 && rect.height > 0)) {
            const inViewport = rect ? rect.top >= -120 && rect.top <= vh + 500 : true;
            candidates.push({
              textNode: node,
              parent,
              rawOriginal: node.nodeValue,
              sourceText: node.nodeValue.replace(/\s+/g, ' ').trim(),
              priority: inBannerOrFeed ? 1 : inViewport ? 2 : 3,
            });
          }
        }
      }
      node = walker.nextNode();
      if (candidates.length >= 60) break;
    }

    candidates.sort((a, b) => a.priority - b.priority);
    for (const c of candidates.slice(0, 45)) {
      if (this.translatedBlocks.has(c.textNode) || this.pendingElements.has(c.textNode)) continue;
      this._enqueueJob({
        el: c.textNode,
        kind: 'textnode',
        textNode: c.textNode,
        sourceText: c.sourceText,
        rawOriginal: c.rawOriginal,
        gen,
        priority: c.priority,
      });
    }
  }

  _scanIssueListTitles(gen) {
    const links = document.querySelectorAll(
      '[data-testid="issue-pr-title-link"], a.js-navigation-open.markdown-title'
    );
    let queued = 0;
    for (const el of links) {
      if (queued >= 25) break;
      if (this.translatedBlocks.has(el) || this.pendingElements.has(el)) continue;
      if (isInsideEditable(el)) continue;
      const textNode = this._findSingleTextNode(el);
      if (!textNode) continue;
      const orig = textNode.nodeValue;
      if (!shouldTranslateProse(orig)) continue;
      this._enqueueJob({
        el,
        kind: 'textnode',
        textNode,
        sourceText: orig.trim(),
        rawOriginal: orig,
        gen,
        priority: 3,
      });
      queued += 1;
    }
  }

  _scanAbout(gen) {
    const seen = new Set();
    for (const sel of ABOUT_SELECTORS) {
      const els = document.querySelectorAll(sel);
      for (const el of els) {
        if (seen.has(el) || this.translatedBlocks.has(el) || this.pendingElements.has(el)) continue;
        seen.add(el);
        if (isInsideEditable(el)) continue;
        const textNode = this._findSingleTextNode(el);
        if (!textNode) continue;
        const orig = textNode.nodeValue;
        if (!shouldTranslateProse(orig)) continue;

        this._enqueueJob({
          el,
          kind: 'textnode',
          textNode,
          sourceText: orig.trim(),
          rawOriginal: orig,
          gen,
          priority: 1,
        });
      }
    }
  }

  _scanTitles(gen) {
    for (const sel of TITLE_SELECTORS) {
      const els = document.querySelectorAll(sel);
      for (const el of els) {
        if (this.translatedBlocks.has(el) || this.pendingElements.has(el)) continue;
        if (isInsideEditable(el)) continue;
        const textNode = this._findSingleTextNode(el);
        if (!textNode) continue;
        const orig = textNode.nodeValue;
        if (!shouldTranslateProse(orig)) continue;

        this._enqueueJob({
          el,
          kind: 'textnode',
          textNode,
          sourceText: orig.trim(),
          rawOriginal: orig,
          gen,
          priority: 1,
        });
      }
    }
  }

  _findSingleTextNode(el) {
    if (!el) return null;
    let found = null;
    for (const child of el.childNodes) {
      if (child.nodeType === 3 && child.nodeValue.trim()) {
        if (found) return null; // Multiple text nodes -> skip to stay React-safe
        found = child;
      } else if (child.nodeType === 1) {
        return null; // Has nested child elements -> skip single-text-node fast path
      }
    }
    return found;
  }

  /**
   * Resolves the controlled top-level `.markdown-body` that owns an element (or null),
   * so nested `.markdown-body` wrappers consistently map to the same section owner
   * (pausing the outer section therefore stops inner tasks too).
   */
  _owningMarkdownSection(el) {
    if (!el || typeof el.closest !== 'function') return null;
    let md = null;
    try {
      md = el.closest('.markdown-body');
    } catch {
      return null;
    }
    // Walk up to the outermost controlled container (handles nested `.markdown-body`).
    while (md && md.parentElement) {
      const parentMd = md.parentElement.closest?.('.markdown-body');
      if (!parentMd) break;
      md = parentMd;
    }
    return md || null;
  }

  _sectionPrefersBilingual(md) {
    if (!md) return Boolean(this.settings?.bilingualMode);
    const override = this.sectionBilingual.get(md);
    return override === undefined ? Boolean(this.settings?.bilingualMode) : override;
  }

  _scanMarkdownSections(gen, route) {
    const bodies = Array.from(document.querySelectorAll('.markdown-body')).filter((md) => {
      if (!md.isConnected) return false;
      if (isInsideEditable(md)) return false;
      // Prevent duplicate section bars on nested .markdown-body wrappers (e.g. GitHub 2026 React issues)
      if (md.parentElement && md.parentElement.closest('.markdown-body')) return false;
      // Ignore editor preview tabs or tiny reaction popovers
      if (md.closest('.preview-content, [role="dialog"], .ghko-hud')) return false;
      const textLen = (md.textContent || '').trim().length;
      return textLen >= 16;
    });

    if (bodies.length === 0) return;
    this._ensureIntersectionObserver(gen);

    for (const md of bodies) {
      this._ensureSectionBar(md, route);
      if (this.sectionPaused.has(md)) continue;
      this._observeMarkdownBlocks(md, gen, route);
    }
  }

  _ensureSectionBar(md, route) {
    const existing = this.sectionBars.get(md);
    if (existing && existing.isConnected) return existing;
    // Defensive guard against duplicate adjacent bars if DOM wrapped/moved
    if (md.previousElementSibling?.classList?.contains('ghko-section-bar')) {
      this.sectionBars.set(md, md.previousElementSibling);
      return md.previousElementSibling;
    }

    // Attach cleanly right before the markdown container (outside markdown-body itself so
    // markdown heading/table CSS rules stay unaffected, yet inside its wrapper box).
    const bar = document.createElement('div');
    bar.className = 'ghko-section-bar';
    bar.setAttribute('data-ghko-ignore', 'true');

    const label = route === 'repo_home' || route === 'repo_tree' ? 'README' : '본문';
    bar.innerHTML = `
      <span class="ghko-sec-badge">⚡ ${label} 자동 한글</span>
      <button type="button" class="ghko-sec-btn" data-action="toggle-section">원문 보기</button>
      <button type="button" class="ghko-sec-btn" data-action="toggle-bilingual">${
        this._sectionPrefersBilingual(md) ? '교체 모드로' : '원문+한글 병기'
      }</button>
    `;

    bar.addEventListener('click', (ev) => {
      const btn = ev.target.closest('button[data-action]');
      if (!btn) return;
      ev.preventDefault();
      ev.stopPropagation();

      const action = btn.getAttribute('data-action');
      if (action === 'toggle-section') {
        this._bumpSectionEpoch(md);
        if (this.sectionPaused.has(md)) {
          this.sectionPaused.delete(md);
          btn.textContent = '원문 보기';
          bar.querySelector('.ghko-sec-badge').textContent = `⚡ ${label} 자동 한글`;
          this._observeMarkdownBlocks(md, this.fsm.generation, route);
        } else {
          this.sectionPaused.add(md);
          btn.textContent = '한글 번역';
          bar.querySelector('.ghko-sec-badge').textContent = `${label} 원문 표시 중`;
          this._restoreSection(md);
        }
      } else if (action === 'toggle-bilingual') {
        // Per-section override (never mutate global settings, which scanPage overwrites).
        const nextBilingual = !this._sectionPrefersBilingual(md);
        this.sectionBilingual.set(md, nextBilingual);
        btn.textContent = nextBilingual ? '교체 모드로' : '원문+한글 병기';
        this._bumpSectionEpoch(md);
        this._restoreSection(md);
        if (!this.sectionPaused.has(md)) {
          this._observeMarkdownBlocks(md, this.fsm.generation, route);
        }
      }
    });

    this.fsm.runGuardedMutation(() => {
      if (md.parentNode) {
        md.parentNode.insertBefore(bar, md);
      }
    });
    this.sectionBars.set(md, bar);
    return bar;
  }

  _restoreSection(md) {
    // Invalidate every in-flight/queued job for this section FIRST (bump epoch, release
    // pending tokens, drop queued items) so switching back to "한글 번역" immediately
    // queues FRESH jobs instead of being blocked by stale pending marks.
    this._bumpSectionEpoch(md);
    this._purgeSectionQueue(md);
    this.fsm.runGuardedMutation(() => {
      for (const [el, rec] of Array.from(this.translatedBlocks.entries())) {
        if (md.contains(el)) {
          this._restoreSingleElement(el, rec);
          this.translatedBlocks.delete(el);
          this._clearPending(el);
        }
      }
    });
    this.metrics.translatedBlocks = this.translatedBlocks.size;
  }

  /**
   * Drops every queued/pending mark for blocks inside `md` without touching the DOM, so a
   * section mode toggle can immediately re-enqueue fresh translations.
   */
  _purgeSectionQueue(md) {
    if (!md) return 0;
    let purged = 0;
    const remaining = [];
    for (const job of this.batchQueue) {
      const el = job && job.el;
      if (el && typeof md.contains === 'function' && md.contains(el)) {
        this._clearPending(el, job.jobToken);
        purged += 1;
      } else {
        remaining.push(job);
      }
    }
    this.batchQueue = remaining;
    if (typeof md.querySelectorAll === 'function') {
      let blocks = [];
      try {
        blocks = Array.from(md.querySelectorAll(MARKDOWN_BLOCK_SELECTOR));
      } catch {
        blocks = [];
      }
      for (const block of blocks) {
        if (this.pendingElements.has(block)) {
          this.pendingElements.delete(block);
          purged += 1;
        }
      }
    }
    if (this.batchQueue.length === 0 && this.batchTimer) {
      clearTimeout(this.batchTimer);
      this.batchTimer = null;
    }
    return purged;
  }

  /**
   * Drops a stale translation record after React/Turbo has rewritten the live content in
   * place, so the next scan (`_scanAbout` / `_scanTitles` / `_scanMarkdownSections`) treats
   * the element as untranslated and ACTUALLY re-translates the fresh React text.
   */
  invalidateElement(node) {
    if (!node) return false;
    const rec = this.translatedBlocks.get(node);
    if (rec && rec.bilingualEl && rec.bilingualEl.isConnected) {
      try {
        rec.bilingualEl.remove();
      } catch {
        // ignore detached-block removal errors
      }
    }
    this.selfMutationValues.delete(node);
    if (rec && rec.textNode) this.selfMutationValues.delete(rec.textNode);
    if (node.nodeType === 1 && node.removeAttribute) {
      node.removeAttribute('data-ghko-translated');
    }
    if (node.nodeType === 3 && node.parentElement?.removeAttribute) {
      // TextNode-keyed jobs: the translated flag lives on the owning element.
      node.parentElement.removeAttribute('data-ghko-translated');
    }
    this.pendingElements.delete(node);
    const had = this.translatedBlocks.delete(node);
    this.metrics.translatedBlocks = this.translatedBlocks.size;
    return Boolean(had || rec);
  }

  /**
   * Preserves a `replace`-mode translation record (including `originalNodes` and
   * `restorations` for Alt+K restore) when ONLY protected attributes (`href`, `src`) on
   * existing live child slots mutated without changing the translated text, child count,
   * or slot DOM node identities.
   */
  refreshAttributeStructure(node) {
    if (!node) return false;
    const rec = this.translatedBlocks.get(node);
    if (!rec || rec.mode !== 'replace' || !rec.originalNodes || !rec.translatedStructure) {
      return false;
    }
    const ts = rec.translatedStructure;
    const { ok, liveSlots } = this._matchesDomStructure(node, ts, true);
    if (!ok) return false;
    ts.slotSignatures = this._computeSlotSignatures(liveSlots);
    ts.slotNodes = liveSlots;
    return true;
  }

  _ensureIntersectionObserver(gen) {
    if (this.intersectionObserver) return;
    if (typeof IntersectionObserver !== 'function') return;

    this.intersectionObserver = new IntersectionObserver(
      (entries) => {
        if (!this.fsm.isGenerationCurrent(gen)) return;
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const el = entry.target;
          this.intersectionObserver?.unobserve(el);
          this._queueMarkdownBlock(el, gen);
        }
      },
      {
        rootMargin: '800px 0px 1000px 0px',
        threshold: 0.01,
      }
    );
  }

  _observeMarkdownBlocks(md, gen, route = '') {
    const blocks = md.querySelectorAll(MARKDOWN_BLOCK_SELECTOR);
    // Eagerly prefetch the first 10 prose blocks of README/main body so scrolling down feels instant!
    const eagerBudget = route === 'repo_home' || route === 'repo_tree' || route === 'issue_detail' ? 10 : 4;
    let eagerUsed = 0;

    for (const block of blocks) {
      if (this.translatedBlocks.has(block) || this.pendingElements.has(block)) continue;
      if (isInsideEditable(block)) continue;
      if (block.closest('pre, code, .highlight, .ghko-bilingual-block, [translate="no"]')) continue;
      // Avoid double-translating parent <li> that contains nested <p> or nested <ul>/<ol>
      if (block.tagName === 'LI' && block.querySelector('p, ul, ol, pre, table')) continue;
      // Avoid badge-only image paragraphs (common at top of READMEs!)
      if (!this._hasMeaningfulProse(block)) continue;

      if (eagerUsed < eagerBudget || !this.intersectionObserver) {
        eagerUsed += 1;
        this._queueMarkdownBlock(block, gen);
      } else {
        this.intersectionObserver.observe(block);
      }
    }
  }

  _hasMeaningfulProse(block) {
    // Exclude text inside <code>/<pre>/<kbd> when measuring natural prose
    let prose = '';
    const walker = document.createTreeWalker(block, 4);
    let node = walker.nextNode();
    while (node) {
      const p = node.parentElement;
      if (p && !p.closest('code, pre, kbd, samp, var, svg')) {
        prose += ' ' + node.nodeValue;
      }
      node = walker.nextNode();
    }
    return shouldTranslateProse(prose);
  }

  /**
   * True if a formatting wrapper has any protected descendant (`<code>`, `<a>`, ...).
   * Uses `querySelector` when available and falls back to a recursive walk.
   */
  _hasProtectedDescendant(el) {
    if (!el || el.nodeType !== 1) return false;
    if (typeof el.querySelector === 'function') {
      try {
        if (el.querySelector(PROTECTED_DESCENDANT_SELECTOR)) return true;
      } catch {
        // fall through to manual walk
      }
    }
    const children = el.children || [];
    for (const child of children) {
      if (INLINE_ATOMIC_TAGS.has(child.tagName)) return true;
      if (this._hasProtectedDescendant(child)) return true;
    }
    return false;
  }

  /**
   * Serializes a Markdown block into translatable text while protecting inline elements
   * (`<code>`, `<kbd>`, `<a>`, `<img>`, `<br>`, ...) as numbered `[[E{n}]]` placeholders.
   *
   * Recursive by design so arbitrary nesting (`<strong><code>npm i</code></strong>`,
   * `<strong><a href="...">Issue</a></strong>`) is preserved: atomic nodes are pushed as
   * opaque slots and recursion STOPS there, keeping their children inside the slot.
   *
   * Formatting wrappers that contain protected descendants are treated atomically when
   * small; otherwise `canReplaceInline` is forced false so translation falls back to a
   * non-destructive bilingual block below the original.
   */
  _serializeBlockWithSlots(block, collectRawSlots = false) {
    const slots = [];
    let text = '';
    let canReplaceInline = true;
    // Highest formatting wrapper that still contains a protected descendant. When it is
    // a direct child of the block itself, rebuilding is safe (the block owns it). When it
    // is nested under an arbitrary wrapper (`<span><a/></span>`), destructive re-insertion
    // would DETACH the wrapper's sibling text, so we degrade to bilingual mode.
    let protectedWrapper = null;

    const walk = (node) => {
      if (node.nodeType === 3) {
        text += node.nodeValue;
        return;
      }
      if (node.nodeType !== 1) return;
      const tag = node.tagName;

      // Atomic protected nodes: become a slot and stop recursion (children stay inside).
      if (INLINE_ATOMIC_TAGS.has(tag)) {
        const idx = slots.length;
        slots.push(node);
        text += `[[E${idx}]]`;
        return;
      }

      if (FORMATTING_TAGS.has(tag) && this._hasProtectedDescendant(node)) {
        if (!protectedWrapper) protectedWrapper = node;
        const wrapperTextLen = (node.textContent || '').length;
        if (collectRawSlots || wrapperTextLen <= MAX_ATOMIC_WRAPPER_TEXT) {
          // Small wrapper with protected inline content (or raw structural audit) -> keep whole subtree intact.
          const idx = slots.length;
          slots.push(node);
          text += `[[E${idx}]]`;
          return;
        }
        // Too large to treat atomically: cannot rebuild nested formatting safely.
        canReplaceInline = false;
        text += node.textContent || '';
        return;
      }

      // Plain formatting wrapper (bold/emphasis without code/links) -> recurse for prose.
      for (const child of node.childNodes) walk(child);
    };

    walk(block);

    // Parent-integrity guard: a protected formatting wrapper must be a direct child of the
    // block, otherwise rebuilding the block would orphan the wrapper from its siblings.
    if (protectedWrapper && protectedWrapper.parentElement !== block) {
      canReplaceInline = false;
    }

    const strippedProse = text.replace(/\[\[E\d+\]\]/g, '').trim();
    if (!collectRawSlots && (!canReplaceInline || !shouldTranslateProse(strippedProse))) {
      // Fallback: whole block plain text for bilingual insertion (leaves all links/formatting untouched!)
      const plain = (block.textContent || '').replace(/\s+/g, ' ').trim();
      return { text: plain, slots: [], canReplaceInline: false };
    }

    return { text: text.replace(/\s+/g, ' ').trim(), slots, canReplaceInline: true };
  }

  _isRepoBrandHeading(block, plainText) {
    if (!/^H[1-3]$/.test(block.tagName)) return false;
    const cleaned = plainText.replace(/[·•\-–—|:/]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
    if (!cleaned) return true;
    // Extract owner and repo name from current pathname (e.g. /facebook/react)
    const parts = (location.pathname || '').split('/').filter(Boolean);
    const repoName = (parts[1] || '').toLowerCase();
    const ownerName = (parts[0] || '').toLowerCase();
    if (repoName && (cleaned === repoName || cleaned === repoName.replace(/[-_]/g, ' '))) {
      return true;
    }
    if (ownerName && repoName && cleaned === `${ownerName} ${repoName}`) {
      return true;
    }
    // Single-word H1 title without matching standard heading dictionary (likely project brand name)
    if (block.tagName === 'H1' && !cleaned.includes(' ') && !translateMarkdownHeading(cleaned)) {
      return true;
    }
    return false;
  }

  _queueMarkdownBlock(block, gen) {
    if (!block.isConnected || this.translatedBlocks.has(block) || this.pendingElements.has(block)) return;
    const md = block.closest('.markdown-body');
    if (md && this.sectionPaused.has(md)) return;

    const { text, slots, canReplaceInline } = this._serializeBlockWithSlots(block);
    const plainForCheck = text.replace(/\[\[E\d+\]\]/g, '').trim();
    if (!shouldTranslateProse(plainForCheck)) return;

    // 1. Protect repository / brand name headings (e.g., <h1>React</h1> != "반응")
    if (this._isRepoBrandHeading(block, plainForCheck)) return;

    // 2. Instant 0ms local dictionary for standard README section headings (e.g. Documentation -> 문서)
    // Applies ONLY on the slot-free, replace-safe fast path. Never override a block that
    // serialization marked `canReplaceInline === false` (nested wrapper text would be lost).
    if (/^H[1-6]$/.test(block.tagName) && canReplaceInline && slots.length === 0) {
      const localHeading = translateMarkdownHeading(plainForCheck);
      if (localHeading) {
        // Enrich FIRST so blockSnapshot is captured; otherwise _isJobStale would reject.
        const job = this._enrichJob({
          el: block,
          kind: 'markdown',
          sourceText: plainForCheck,
          slots: [],
          canReplaceInline: true,
          gen,
          priority: 1,
        });
        this._applyTranslatedJob(job, localHeading);
        return;
      }
    }

    this._enqueueJob({
      el: block,
      kind: 'markdown',
      sourceText: text,
      slots,
      canReplaceInline,
      gen,
      priority: 2,
    });
  }

  /**
   * Captures the freshness metadata required to reject stale async results:
   * owning markdown section + its epoch, current URL, and a text snapshot.
   */
  _enrichJob(job) {
    const el = job.el;
    const sectionEl = el ? this._owningMarkdownSection(el) : null;
    const isBlock = job.kind === 'markdown';
    // Slot identity + structural digest captured at queue time. `_isJobStale` re-serializes
    // the LIVE block and compares both, so React swapping an inline target with identical
    // text (e.g. <a href="/new">same text</a>) invalidates the job.
    let capturedSlots = job.slots || null;
    let slotSignatures = isBlock ? this._computeSlotSignatures(job.slots) : null;
    let rawSlotSignatures = null;
    if (isBlock && el && el.isConnected) {
      try {
        const live = this._serializeBlockWithSlots(el);
        if (live && Array.isArray(live.slots)) {
          capturedSlots = live.slots;
          slotSignatures = this._computeSlotSignatures(live.slots);
        }
        const liveRaw = this._serializeBlockWithSlots(el, true);
        if (liveRaw && Array.isArray(liveRaw.slots)) {
          rawSlotSignatures = this._computeSlotSignatures(liveRaw.slots);
        }
      } catch {
        // keep the caller-provided slots on serialization failure
      }
    }
    return {
      ...job,
      slots: capturedSlots,
      jobToken: ++this.jobSeq,
      sectionEl,
      sectionEpoch: this._getSectionEpoch(sectionEl),
      url: location.href,
      blockSnapshot: isBlock && el ? el.textContent || '' : null,
      slotSignatures,
      rawSlotSignatures,
    };
  }

  _computeNodeSignature(node) {
    if (!node || node.nodeType !== 1) return 'txt';
    const attrs = [node.tagName || ''];
    for (const attr of ['href', 'src', 'id', 'data-testid']) {
      const v = node.getAttribute?.(attr);
      if (v) attrs.push(`${attr}=${v}`);
    }
    const childSigs = [];
    for (const child of node.childNodes || []) {
      if (child && child.nodeType === 1) {
        childSigs.push(this._computeNodeSignature(child));
      }
    }
    const head = attrs.join('|');
    return childSigs.length > 0 ? `${head}>[${childSigs.join(',')}]` : head;
  }

  _computeSlotSignatures(slots) {
    if (!slots || slots.length === 0) return [];
    return slots.map((node) => this._computeNodeSignature(node));
  }

  _markPending(el, token) {
    if (el) this.pendingElements.set(el, token);
  }

  _recordSelfMutationValue(node, value) {
    if (!node || typeof value !== 'string') return;
    let set = this.selfMutationValues.get(node);
    if (!set) {
      set = new Set();
      this.selfMutationValues.set(node, set);
    }
    if (set.size > 8) set.clear();
    set.add(value);
  }

  /**
   * True when a node's CURRENT value is exactly a Tier 2 value WE wrote (textnode value or
   * translated attribute). React updating an already-translated element to fresh English is
   * therefore NOT suppressed, unlike the blanket `[data-ghko-translated]` ancestor check.
   */
  isKnownSelfMutation(node) {
    if (!node) return false;
    if (node.nodeType === 3) {
      const set = this.selfMutationValues.get(node);
      return Boolean(set && set.has(node.nodeValue));
    }
    if (node.nodeType === 1) {
      const tb = this.translatedBlocks.get(node);
      if (tb) {
        if (tb.mode === 'replace' && tb.translatedStructure) {
          return this._structureStillMatches(node, tb.translatedStructure);
        }
        if (tb.mode === 'bilingual' && tb.translatedSnapshot !== undefined) {
          const count = node.childNodes ? node.childNodes.length : 0;
          if (
            (node.textContent || '') !== tb.translatedSnapshot ||
            count !== tb.childCount ||
            !tb.bilingualEl ||
            tb.bilingualEl.parentElement !== node
          ) {
            return false;
          }
          return (
            tb.translatedStructure === undefined ||
            this._structureStillMatches(node, tb.translatedStructure)
          );
        }
      }
      const set = this.selfMutationValues.get(node);
      if (set && node.textContent !== undefined && set.has(node.textContent)) return true;
      for (const attr of ['placeholder', 'aria-label', 'title']) {
        const v = node.getAttribute?.(attr);
        if (v && set && set.has(v)) return true;
      }
    }
    return false;
  }

  /**
   * Clears a pending mark ONLY when it still belongs to the given job token, so an
   * old-generation stale job can never clear a newer generation's pending mark.
   */
  _clearPending(el, token) {
    if (!el) return;
    if (token === undefined) {
      this.pendingElements.delete(el);
      return;
    }
    if (this.pendingElements.get(el) === token) this.pendingElements.delete(el);
  }

  _enqueueJob(job) {
    const enriched = this._enrichJob(job);
    this._markPending(enriched.el, enriched.jobToken);
    // Immediate local memory cache hit -> zero delay!
    const key = hashTextKey(enriched.sourceText);
    const cached = this.localMemoryCache.get(key);
    if (cached !== undefined) {
      this.metrics.cacheHits += 1;
      // A cache hit must ALWAYS release its pending token, even if the apply throws or the
      // job is stale — otherwise the element stays permanently un-scannable.
      try {
        this._applyTranslatedJob(enriched, cached);
      } finally {
        this._clearPending(enriched.el, enriched.jobToken);
      }
      return;
    }

    this.batchQueue.push({ ...enriched, cacheKey: key });
    if (this.batchQueue.length >= 12) {
      this._flushBatch();
    } else if (!this.batchTimer) {
      this.batchTimer = setTimeout(() => this._flushBatch(), 35);
    }
  }

  /**
   * Returns true when a job's captured snapshot no longer matches the live DOM
   * (React/Turbo rewrote it, section toggled, URL changed, or stale generation).
   */
  /**
   * True when applying `job` would mutate a region that has become user-editable since the
   * job was queued (React may swap a paragraph for a composer mid-flight). Placeholder
   * (`attr`) targets are form controls by design, so only contenteditable ancestors matter.
   */
  _targetBecameEditable(job) {
    if (!job) return true;
    const raw = job.kind === 'textnode' ? (job.textNode || job.el) : job.el;
    const target = raw && raw.nodeType === 3 ? raw.parentElement : raw;
    if (!target || target.nodeType !== 1) return false;
    const isContentEditable =
      Boolean(target.isContentEditable) ||
      (typeof target.closest === 'function' && Boolean(target.closest('[contenteditable]')));
    if (isContentEditable) return true;
    if (job.kind === 'attr') return false; // INPUT/TEXTAREA placeholders are expected targets
    return isEditableRegion(target);
  }

  _isJobStale(job, checkSnapshot = true) {
    if (!job || !job.el) return true;
    if (job.url && location.href !== job.url) return true;
    if (!this.fsm.isGenerationCurrent(job.gen)) return true;
    if (!job.el.isConnected) return true;
    // Became editable mid-flight -> fail safely, never write into an editor.
    if (this._targetBecameEditable(job)) return true;

    if (job.sectionEl) {
      if (this.sectionPaused.has(job.sectionEl)) return true;
      if (this._getSectionEpoch(job.sectionEl) !== job.sectionEpoch) return true;
    }

    if (!checkSnapshot) return false;

    if (job.kind === 'attr') {
      return !job.el.getAttribute || job.el.getAttribute(job.attrName) !== job.rawOriginal;
    }
    if (job.kind === 'textnode') {
      const tn = job.textNode;
      return !tn || tn.nodeValue !== job.rawOriginal;
    }
    // markdown replace/bilingual blocks
    if (this.translatedBlocks.has(job.el)) return true;
    if ((job.el.textContent || '') !== job.blockSnapshot) return true;

    // Structural check MUST run against the LIVE DOM: React may have swapped an inline slot
    // (e.g. `<a href="/old">` -> `<a href="/new">`) while the captured node references and
    // `job.slots` still point at the detached OLD array (re-computing those signatures
    // would always match itself and never detect the swap).
    if (job.slots) {
      let live = null;
      try {
        live = this._serializeBlockWithSlots(job.el);
      } catch {
        return true;
      }
      const liveSlots = (live && live.slots) || [];
      const expectedSlots = job.slots || [];
      if (liveSlots.length !== expectedSlots.length) return true;
      for (let i = 0; i < liveSlots.length; i += 1) {
        if (liveSlots[i] !== expectedSlots[i]) return true;
      }
      // Enriched jobs always carry `slotSignatures` captured at queue time. Legacy/manual
      // jobs without it fall back to signatures derived from their own slot references.
      const expectedSig = Array.isArray(job.slotSignatures)
        ? job.slotSignatures
        : this._computeSlotSignatures(expectedSlots);
      const liveSig = this._computeSlotSignatures(liveSlots).join('\u0000');
      if (liveSig !== expectedSig.join('\u0000')) return true;
    }
    if (Array.isArray(job.rawSlotSignatures)) {
      let liveRaw = null;
      try {
        liveRaw = this._serializeBlockWithSlots(job.el, true);
      } catch {
        return true;
      }
      const liveRawSig = this._computeSlotSignatures((liveRaw && liveRaw.slots) || []).join('\u0000');
      if (liveRawSig !== job.rawSlotSignatures.join('\u0000')) return true;
    }
    return false;
  }

  _dropPending(jobs) {
    for (const job of jobs) {
      if (job && job.el) this._clearPending(job.el, job.jobToken);
    }
  }

  _scheduleCooldownRetry(retryAfterMs, gen) {
    if (!Number.isFinite(retryAfterMs) || retryAfterMs <= 0) return;
    const deadline = Date.now() + retryAfterMs;
    if (this.cooldownTimer && this.cooldownUntil >= deadline) return; // existing timer is sufficient

    if (this.cooldownTimer) clearTimeout(this.cooldownTimer);
    this.cooldownUntil = deadline;
    this.cooldownAttempts += 1;

    // Bounded exponential backoff with jitter so we never hammer an open circuit.
    const attempt = Math.min(this.cooldownAttempts, 4);
    const jitter = Math.floor(Math.random() * 250);
    const delay = retryAfterMs + jitter + (attempt - 1) * 500;

    this.cooldownTimer = setTimeout(() => {
      this.cooldownTimer = null;
      this.cooldownUntil = 0;
      if (!this.fsm.isGenerationCurrent(gen)) return;
      // Re-scan so pending content is retried after the circuit closes.
      this.scanPage(this.settings, gen);
    }, delay);
  }

  async _flushBatch() {
    if (this.batchTimer) {
      clearTimeout(this.batchTimer);
      this.batchTimer = null;
    }
    if (this.batchQueue.length === 0) return;

    // Sort high-priority items (About, Titles) ahead of Markdown paragraphs
    this.batchQueue.sort((a, b) => a.priority - b.priority);
    const batch = this.batchQueue.splice(0, 16);
    if (this.batchQueue.length > 0) {
      this.batchTimer = setTimeout(() => this._flushBatch(), 40);
    }

    // Drop stale items before hitting any translator
    const activeBatch = [];
    for (const job of batch) {
      if (this._isJobStale(job)) {
        this._clearPending(job.el, job.jobToken);
      } else {
        activeBatch.push(job);
      }
    }
    if (activeBatch.length === 0) return;

    // Deduplicate texts within batch
    const uniqueTexts = [];
    const textToIndex = new Map();
    for (const job of activeBatch) {
      if (!textToIndex.has(job.sourceText)) {
        textToIndex.set(job.sourceText, uniqueTexts.length);
        uniqueTexts.push(job.sourceText);
      }
    }

    // Capture the generation/url BEFORE awaiting the translator so a route change during
    // the await aborts the whole batch before any stale text reaches a remote backend.
    const batchGen = activeBatch[0]?.gen;
    const batchUrl = activeBatch[0]?.url;

    // Every item must belong to the same URL/generation; otherwise a mixed batch could be
    // sent under one URL's privacy policy while containing another page's text.
    const mixedBatch =
      batchUrl !== undefined &&
      activeBatch.some((job) => job.url !== batchUrl || job.gen !== batchGen);
    if (mixedBatch) {
      this._dropPending(activeBatch);
      return;
    }

    // Re-verify route/generation boundary immediately before hitting translator.
    if (
      (batchGen !== undefined && !this.fsm.isGenerationCurrent(batchGen)) ||
      (batchUrl !== undefined && location.href !== batchUrl)
    ) {
      this._dropPending(activeBatch);
      return;
    }

    let translatedResults;
    try {
      translatedResults = await this._translateTexts(uniqueTexts, { gen: batchGen, url: batchUrl });
    } catch {
      translatedResults = null;
    }

    // Route/generation/URL changed while awaiting -> do not apply or leak anything.
    if (batchGen !== undefined && !this.fsm.isGenerationCurrent(batchGen)) {
      this._dropPending(activeBatch);
      return;
    }
    if (batchUrl !== undefined && location.href !== batchUrl) {
      this._dropPending(activeBatch);
      return;
    }

    if (!translatedResults) {
      // SW down / extension context invalidated / unexpected error: never leak elements.
      this.metrics.errors += 1;
      this._dropPending(activeBatch);
      return;
    }

    for (const job of activeBatch) {
      // Per-job isolation: one DOM failure must never abort the remaining batch jobs.
      try {
        if (this._isJobStale(job)) {
          this._clearPending(job.el, job.jobToken);
          continue;
        }
        const idx = textToIndex.get(job.sourceText);
        const res = translatedResults[idx];
        if (res && res.ok && typeof res.text === 'string' && res.text.trim()) {
          if (this.localMemoryCache.size >= 600) {
            const oldest = this.localMemoryCache.keys().next().value;
            if (oldest !== undefined) this.localMemoryCache.delete(oldest);
          }
          this.localMemoryCache.set(job.cacheKey, res.text);
          if (res.source === 'cache') this.metrics.cacheHits += 1;
          else if (res.source === 'on-device') this.metrics.onDeviceHits += 1;
          else this.metrics.remoteHits += 1;
          this._applyTranslatedJob(job, res.text);
        } else {
          this.metrics.errors += 1;
          // Batch failure that just tripped the breaker OPEN -> schedule a cooldown retry.
          if (res && (res.state === 'OPEN' || res.error === 'CIRCUIT_OPEN')) {
            this._scheduleCooldownRetry(Number(res.retryAfterMs) || 30_000, job.gen);
          }
        }
      } catch {
        this.metrics.errors += 1;
      } finally {
        this._clearPending(job.el, job.jobToken);
      }
    }
  }

  async _translateTexts(texts, context = {}) {
    // Text blocks containing obvious credentials are never sent anywhere (local or remote).
    const secretMasked = texts.map((t) => containsObviousSecret(t));

    // Capture the ACTIVE on-device translator identity + probe sequence BEFORE awaiting, so
    // a failure of an old translator can never null out a newer instance installed by an
    // invalidation/re-probe that completed while we were awaiting.
    const activeTranslator = this.onDeviceTranslator;
    const activeSeq = this.probeSeq;

    // 1. Try Chrome Built-in On-Device Translator if already available
    if (this.settings?.preferOnDeviceTranslator && activeTranslator) {
      try {
        const out = [];
        for (let i = 0; i < texts.length; i += 1) {
          if (secretMasked[i]) {
            out.push({ ok: false, error: 'SECRET_SKIPPED', text: texts[i] });
            continue;
          }
          const translator = this.onDeviceTranslator;
          if (!translator) break; // invalidated mid-batch -> fall through to remote
          const { masked, tokens } = maskProtectedTokens(texts[i]);
          const ko = await translator.translate(masked);
          out.push({
            ok: true,
            text: unmaskProtectedTokens(ko.trim(), tokens, texts[i]),
            source: 'on-device',
          });
          // Abandon the rest of the batch if the page navigated/generation moved while
          // the on-device translator was running.
          if (context.gen !== undefined && !this.fsm.isGenerationCurrent(context.gen)) {
            return null;
          }
          if (context.url !== undefined && location.href !== context.url) return null;
        }
        return out;
      } catch {
        // Fall Back to Service Worker — but ONLY tear down the translator we actually used.
        if (this.onDeviceTranslator === activeTranslator && this.probeSeq === activeSeq) {
          this.onDeviceTranslator = null;
        }
      }
    }

    // 2. Remote gate: re-evaluate RIGHT BEFORE the remote call (the URL or page privacy may
    // have changed while the on-device fallback was awaiting). Private repos / enterprise
    // hosts / unknown visibility never leave the device unless the user opted in.
    const remoteAllowedNow = this._refreshRemotePolicy();
    if (!remoteAllowedNow || (context.gen !== undefined && !this.fsm.isGenerationCurrent(context.gen))) {
      return texts.map((text, i) =>
        secretMasked[i] ? { ok: false, error: 'SECRET_SKIPPED', text } : { ok: false, error: 'REMOTE_BLOCKED' }
      );
    }

    const sendable = [];
    const sendableIndex = [];
    for (let i = 0; i < texts.length; i += 1) {
      if (!secretMasked[i]) {
        sendable.push(texts[i]);
        sendableIndex.push(i);
      }
    }
    if (sendable.length === 0) {
      return texts.map((text) => ({ ok: false, error: 'SECRET_SKIPPED', text }));
    }

    // 3. MV3 Background Service Worker (cached + circuit-breaker + Google Translate gtx)
    // FINAL gate immediately before the message: the page may have navigated to a private
    // repo or the generation may have moved while masking/deduplicating above. Never send
    // text that belongs to a different URL/policy than the one we just validated.
    const policyBeforeSend = this._refreshRemotePolicy();
    if (
      !policyBeforeSend ||
      (context.url !== undefined && location.href !== context.url) ||
      (context.gen !== undefined && !this.fsm.isGenerationCurrent(context.gen))
    ) {
      return null;
    }
    try {
      const resp = await chrome.runtime.sendMessage({
        type: MSG_TYPES.TRANSLATE_BATCH,
        texts: sendable,
      });
      if (resp && resp.ok && Array.isArray(resp.results)) {
        this.metrics.backend = 'service-worker';
        if (sendable.length === texts.length) return resp.results;

        const merged = new Array(texts.length);
        for (let k = 0; k < sendableIndex.length; k += 1) {
          merged[sendableIndex[k]] = resp.results[k];
        }
        for (let i = 0; i < texts.length; i += 1) {
          if (!merged[i]) merged[i] = { ok: false, error: 'SECRET_SKIPPED', text: texts[i] };
        }
        return merged;
      }
    } catch {
      // Extension context invalidated or SW sleeping
    }
    return null;
  }

  /**
   * Verifies that every expected `[[E0]]..[[E{n-1}]]` placeholder survived machine
   * translation. Returns false (=> use bilingual fallback) if any slot is missing,
   * duplicated, or an unexpected out-of-range index appeared.
   */
  _allSlotsSurvived(translatedText, slotCount) {
    if (!slotCount) return true;
    if (typeof translatedText !== 'string') return false;
    const tokenRe = /\[\s*\[\s*E\s*(\d+)\s*\]\s*\]/gi;
    const seen = new Set();
    let match;
    while ((match = tokenRe.exec(translatedText)) !== null) {
      const idx = Number(match[1]);
      if (!Number.isInteger(idx) || idx < 0 || idx >= slotCount) return false;
      if (seen.has(idx)) return false;
      seen.add(idx);
    }
    for (let i = 0; i < slotCount; i += 1) {
      if (!seen.has(i)) return false;
    }
    return true;
  }

  _applyTranslatedJob(job, translatedText) {
    // Full freshness re-check (URL/generation/connection/section epoch/content snapshot) right
    // before touching the DOM; snapshot mismatch means React/Turbo rewrote the block in flight.
    if (this._isJobStale(job)) {
      this._clearPending(job.el, job.jobToken);
      return;
    }
    // The target may have become a user editor AFTER the staleness snapshot; never write into
    // a contenteditable region (React swaps a paragraph for a composer mid-flight).
    if (job.kind !== 'attr' && this._targetBecameEditable(job)) {
      this._clearPending(job.el, job.jobToken);
      return;
    }
    if (isMostlyKorean(job.sourceText)) return;

    this.fsm.runGuardedMutation(() => {
      if (job.kind === 'attr') {
        if (!job.el || !job.el.isConnected) return;
        job.el.setAttribute(job.attrName, translatedText);
        job.el.setAttribute('data-ghko-translated', '1');
        this._recordSelfMutationValue(job.el, translatedText);
        this.translatedBlocks.set(job.el, {
          mode: 'attr',
          attrName: job.attrName,
          originalText: job.rawOriginal,
          translatedText,
        });
        this.metrics.translatedBlocks = this.translatedBlocks.size;
        return;
      }

      if (job.kind === 'textnode') {
        const tn = job.textNode;
        if (!tn || !tn.isConnected) return;
        // Preserve leading/trailing whitespace
        const m = job.rawOriginal.match(/^(\s*)(.*?)(\s*)$/s);
        const lead = m ? m[1] : '';
        const trail = m ? m[3] : '';
        const finalStr = `${lead}${translatedText}${trail}`;
        tn.nodeValue = finalStr;
        this._recordSelfMutationValue(tn, finalStr);
        if (job.el && job.el.setAttribute) {
          job.el.setAttribute('data-ghko-translated', '1');
        }
        this.translatedBlocks.set(job.el, {
          mode: 'textnode',
          textNode: tn,
          originalText: job.rawOriginal,
          translatedText: finalStr,
        });
        this.metrics.translatedBlocks = this.translatedBlocks.size;
        return;
      }

      // Markdown block: either Bilingual (non-destructive below block) or Replace (slot-preserving)
      const bilingualForced = this._sectionPrefersBilingual(job.sectionEl);
      // CRITICAL safety guard: if machine translation dropped/corrupted any inline slot,
      // never destructively replace children — fall back to a bilingual block so
      // links/code survive. (In explicit bilingual mode there is nothing to lose.)
      if (!bilingualForced && job.canReplaceInline && !this._allSlotsSurvived(translatedText, job.slots?.length || 0)) {
        this.metrics.errors += 1;
        const bi = document.createElement('div');
        bi.className = 'ghko-bilingual-block';
        bi.setAttribute('data-ghko-ignore', 'true');
        bi.textContent = translatedText;
        job.el.appendChild(bi);
        job.el.setAttribute('data-ghko-translated', '1');
        let liveSlotsFallback = [];
        try {
          liveSlotsFallback = this._serializeBlockWithSlots(job.el, true).slots || [];
        } catch {
          liveSlotsFallback = [];
        }
        this.translatedBlocks.set(job.el, {
          mode: 'bilingual',
          bilingualEl: bi,
          childCount: job.el.childNodes ? job.el.childNodes.length : 0,
          translatedSnapshot: job.el.textContent || '',
          translatedStructure: {
            childCount: job.el.childNodes ? job.el.childNodes.length : 0,
            slotSignatures: this._computeSlotSignatures(liveSlotsFallback),
            textContent: job.el.textContent || '',
          },
        });
        this.metrics.translatedBlocks = this.translatedBlocks.size;
        return;
      }
      const useBilingual = bilingualForced || !job.canReplaceInline;
      if (useBilingual) {
        const bi = document.createElement('div');
        bi.className = 'ghko-bilingual-block';
        bi.setAttribute('data-ghko-ignore', 'true');
        this._fillWithSlots(bi, translatedText, job.slots, true);
        job.el.appendChild(bi);
        job.el.setAttribute('data-ghko-translated', '1');
        let liveSlotsBi = [];
        try {
          liveSlotsBi = this._serializeBlockWithSlots(job.el, true).slots || [];
        } catch {
          liveSlotsBi = [];
        }
        this.translatedBlocks.set(job.el, {
          mode: 'bilingual',
          bilingualEl: bi,
          childCount: job.el.childNodes ? job.el.childNodes.length : 0,
          translatedSnapshot: job.el.textContent || '',
          translatedStructure: {
            childCount: job.el.childNodes ? job.el.childNodes.length : 0,
            slotSignatures: this._computeSlotSignatures(liveSlotsBi),
            slotNodes: liveSlotsBi,
            textContent: job.el.textContent || '',
          },
        });
      } else {
        // Capture exact restoration descriptors for every slot BEFORE detaching them, so
        // nested wrappers (`<span><a/></span>`) are put back into their true parent.
        const originalNodes = Array.from(job.el.childNodes);
        const restorations = (job.slots || []).map((node) => ({
          node,
          origParent: node.parentElement || node.parentNode || null,
          origNextSibling: node.nextSibling || null,
        }));
        // Detach any nested slot from an inner wrapper before replaceChildren moves the
        // wrapper; otherwise the wrapper would render the slot twice.
        if (typeof job.el.querySelectorAll === 'function') {
          for (const node of job.slots || []) {
            if (node && node.parentElement && node.parentElement !== job.el && node.remove) {
              try {
                node.remove();
              } catch {
                // ignore
              }
            }
          }
        }
        const frag = document.createDocumentFragment();
        this._fillWithSlots(frag, translatedText, job.slots, false);
        job.el.replaceChildren(frag);
        job.el.setAttribute('data-ghko-translated', '1');
        // Structural fingerprint of what we just wrote: restore is refused unless every
        // field still matches exactly (React may swap a child in place).
        let liveSlots = [];
        try {
          liveSlots = this._serializeBlockWithSlots(job.el, true).slots || [];
        } catch {
          liveSlots = [];
        }
        this.translatedBlocks.set(job.el, {
          mode: 'replace',
          originalNodes,
          restorations,
          translatedSnapshot: job.el.textContent || '',
          translatedStructure: {
            childCount: job.el.childNodes ? job.el.childNodes.length : 0,
            childNodesSnapshot: Array.from(job.el.childNodes || []),
            slotSignatures: this._computeSlotSignatures(liveSlots),
            slotNodes: liveSlots,
            textContent: job.el.textContent || '',
          },
        });
      }
      this.metrics.translatedBlocks = this.translatedBlocks.size;
    });
  }

  /**
   * Re-hydrates `[[E0]]` placeholders back into live (or cloned, in bilingual mode) DOM elements.
   */
  _fillWithSlots(container, translatedText, slots, cloneNodes) {
    if (!slots || slots.length === 0) {
      container.appendChild(document.createTextNode(translatedText));
      return;
    }

    const tokenRe = /\[\s*\[\s*E\s*(\d+)\s*\]\s*\]/gi;
    let lastIndex = 0;
    const used = new Set();
    let match;

    while ((match = tokenRe.exec(translatedText)) !== null) {
      if (match.index > lastIndex) {
        container.appendChild(document.createTextNode(translatedText.slice(lastIndex, match.index)));
      }
      const idx = Number(match[1]);
      if (idx >= 0 && idx < slots.length && !used.has(idx)) {
        used.add(idx);
        const node = cloneNodes ? slots[idx].cloneNode(true) : slots[idx];
        container.appendChild(node);
      }
      lastIndex = tokenRe.lastIndex;
    }

    if (lastIndex < translatedText.length) {
      container.appendChild(document.createTextNode(translatedText.slice(lastIndex)));
    }

    // Safety net: never silently lose an inline <code> or <a> if MT dropped a placeholder
    for (let i = 0; i < slots.length; i += 1) {
      if (!used.has(i)) {
        container.appendChild(document.createTextNode(' '));
        const node = cloneNodes ? slots[i].cloneNode(true) : slots[i];
        container.appendChild(node);
      }
    }
  }

  _pruneDetached() {
    for (const [el] of Array.from(this.translatedBlocks.entries())) {
      if (!el.isConnected) this.translatedBlocks.delete(el);
    }
    for (const [md, bar] of Array.from(this.sectionBars.entries())) {
      if (!md.isConnected) {
        if (bar && bar.isConnected) bar.remove();
        this.sectionBars.delete(md);
      }
    }
    this.metrics.translatedBlocks = this.translatedBlocks.size;
  }

  getMetrics() {
    return {
      ...this.metrics,
      onDeviceStatus: this.onDeviceStatus,
    };
  }
}


/* ===== content/floating_hud.js ===== */
/**
 * Compact, unobtrusive floating toggle HUD + safe keyboard shortcuts (Alt+K, Alt+B).
 * Adapts automatically to GitHub's native Light/Dark color tokens.
 */

class FloatingHud {
  constructor(callbacks) {
    this.callbacks = callbacks;
    this.root = null;
    this.statusBtn = null;
    this.bilingualBtn = null;
    this.isEnabled = true;
    this.isBilingual = false;
    this.visible = true;
    this._onKeyDown = this._handleKeyDown.bind(this);
  }

  mount() {
    if (this.root && this.root.isConnected) return;
    if (!document.body) return;

    const root = document.createElement('div');
    root.className = 'ghko-hud';
    root.setAttribute('data-ghko-ignore', 'true');
    root.setAttribute('role', 'region');
    root.setAttribute('aria-label', 'GitHub 한글 터보 컨트롤');

    root.innerHTML = `
      <button type="button" class="ghko-hud-main" data-action="toggle" title="한글/원문 즉시 전환 (Alt+K)">
        <span class="ghko-hud-dot"></span>
        <span class="ghko-hud-label">한글</span>
      </button>
      <button type="button" class="ghko-hud-sub" data-action="bilingual" title="본문 병기 모드 전환 (Alt+B)">병기</button>
    `;

    root.addEventListener('click', (ev) => {
      const btn = ev.target.closest('button[data-action]');
      if (!btn) return;
      ev.preventDefault();
      ev.stopPropagation();
      const action = btn.getAttribute('data-action');
      if (action === 'toggle') {
        this.callbacks.onToggleEnabled?.();
      } else if (action === 'bilingual') {
        this.callbacks.onToggleBilingual?.();
      }
    });

    this.root = root;
    this.statusBtn = root.querySelector('.ghko-hud-main');
    this.bilingualBtn = root.querySelector('.ghko-hud-sub');
    document.body.appendChild(root);
    this.update({ enabled: this.isEnabled, bilingual: this.isBilingual, visible: this.visible });
    window.addEventListener('keydown', this._onKeyDown, false);
  }

  update({ enabled, bilingual, visible }) {
    if (typeof enabled === 'boolean') this.isEnabled = enabled;
    if (typeof bilingual === 'boolean') this.isBilingual = bilingual;
    if (typeof visible === 'boolean') this.visible = visible;

    if (!this.root) return;
    this.root.style.display = this.visible ? 'inline-flex' : 'none';
    this.root.classList.toggle('is-paused', !this.isEnabled);

    const label = this.root.querySelector('.ghko-hud-label');
    if (label) {
      label.textContent = this.isEnabled ? '한글' : 'EN';
    }
    if (this.bilingualBtn) {
      this.bilingualBtn.classList.toggle('is-active', this.isBilingual);
      this.bilingualBtn.style.display = this.isEnabled ? 'inline-flex' : 'none';
    }
  }

  _handleKeyDown(ev) {
    // Never hijack typing inside inputs, textareas, or contenteditable editors!
    const target = ev.target;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable)
    ) {
      return;
    }

    if (ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey) {
      const code = ev.code;
      if (code === 'KeyK') {
        ev.preventDefault();
        this.callbacks.onToggleEnabled?.();
      } else if (code === 'KeyB') {
        ev.preventDefault();
        this.callbacks.onToggleBilingual?.();
      }
    }
  }

  destroy() {
    window.removeEventListener('keydown', this._onKeyDown, false);
    if (this.root && this.root.isConnected) {
      this.root.remove();
    }
    this.root = null;
  }
}


/* ===== content/index.js ===== */
/**
 * Content Script Main Entry Point
 * Orchestrates:
 * - PageControllerFSM lifecycle
 * - Tier 1 (0ms local UI + relative-time) via DomUiTranslator
 * - Tier 2 (viewport-first cached prose) via SmartContentTranslator
 * - Turbo + Navigation API + popstate + MutationObserver (rAF batched)
 * - Floating HUD + Popup message bridge + Settings live sync
 */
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

})();
