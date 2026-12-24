/**
 * Shared constants, default settings, message types, and DOM protection rules.
 */

export const STORAGE_KEY_SETTINGS = 'ghko_settings_v1';
export const STORAGE_KEY_CACHE_PREFIX = 'ghko_tc_';
export const STORAGE_KEY_CACHE_INDEX = 'ghko_tc_index_v1';

export const DEFAULT_SETTINGS = Object.freeze({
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

export const MSG_TYPES = Object.freeze({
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
export const SKIP_TAGS = new Set([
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
export const UI_IGNORE_SELECTORS = [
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

export const UI_IGNORE_SELECTOR = UI_IGNORE_SELECTORS.join(',');

/**
 * Attributes translated safely in Tier 1 (only on non-ignored elements).
 */
export const TRANSLATABLE_ATTRS = ['placeholder', 'aria-label', 'title'];

/**
 * Routes where GitHub shows code or diffs as the primary artifact.
 * Tier 1 UI translation still works on chrome/headers, while Tier 2 auto-prose
 * skips raw code views automatically.
 */
export function classifyGitHubRoute(pathname) {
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
