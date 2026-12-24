import test from 'node:test';
import assert from 'node:assert/strict';
import { translateUiText, translateMarkdownHeading, getDictionaryStats } from '../src/shared/dictionary.js';
import { classifyGitHubRoute } from '../src/shared/constants.js';

test('dictionary translates core GitHub UI in dev and easy modes', () => {
  assert.equal(translateUiText('Pull requests', 'dev'), '풀 리퀘스트');
  assert.equal(translateUiText('Pull requests', 'easy'), '병합 요청(PR)');
  assert.equal(translateUiText('Repositories', 'dev'), '리포지토리');
  assert.equal(translateUiText('Repositories', 'easy'), '저장소');
  assert.equal(translateUiText('Security and quality', 'dev'), '보안 및 품질');
  assert.equal(translateUiText('Last commit message', 'dev'), '최근 커밋 메시지');
  assert.equal(translateUiText('Star', 'dev'), '스타');
  assert.equal(translateUiText('Star', 'easy'), '즐겨찾기');
});

test('dictionary preserves leading and trailing whitespace', () => {
  assert.equal(translateUiText('  Pull requests \n', 'dev'), '  풀 리퀘스트 \n');
  assert.equal(translateUiText('\tSettings ', 'dev'), '\t설정 ');
});

test('dynamic regex rules translate variable GitHub labels accurately', () => {
  assert.equal(
    translateUiText('165 lines (165 loc) · 8.44 KB', 'dev'),
    '165줄 (코드 165줄) · 8.44 KB'
  );
  assert.equal(translateUiText('2500+ workflow runs', 'dev'), '워크플로 실행 2500+회');
  assert.equal(translateUiText('7/7 checks passing', 'dev'), '7/7 검사 통과');
  assert.equal(translateUiText('3 linked pull requests', 'dev'), '연결된 풀 리퀘스트 3개');
  assert.equal(translateUiText('3 linked pull requests', 'easy'), '연결된 병합 요청 3개');
  assert.equal(
    translateUiText('This branch is 5 commits ahead, 2 commits behind main.', 'dev'),
    '이 브랜치는 main.보다 5개 커밋 앞섬, 2개 커밋 뒤처짐'
  );
  assert.equal(translateUiText('Filter by author acdlite', 'dev'), '작성자 acdlite(으)로 필터링');
  assert.equal(translateUiText('3 days ago', 'dev'), '3일 전');
  assert.equal(translateUiText('9h ago', 'dev'), '9시간 전');
  assert.equal(translateUiText('last year', 'dev'), '작년');
});

test('unknown strings, identifiers, search operators, and empty inputs return null safely', () => {
  assert.equal(translateUiText('', 'dev'), null);
  assert.equal(translateUiText('   ', 'dev'), null);
  assert.equal(translateUiText('react-dom', 'dev'), null);
  assert.equal(translateUiText('edae846', 'dev'), null);
  assert.equal(translateUiText('이미 한글임', 'dev'), null);
  // Regression: lowercase GitHub search query operators must NOT be translated!
  assert.equal(translateUiText('open', 'dev'), null);
  assert.equal(translateUiText('state', 'dev'), null);
  assert.equal(translateUiText('pr', 'dev'), null);
  assert.equal(translateUiText('is', 'dev'), null);
  // Regression: 2026 live GitHub UI labels discovered during E2E
  assert.equal(translateUiText('Assigned to me', 'dev'), '나에게 할당됨');
  assert.equal(translateUiText('No one assigned', 'dev'), '담당자 없음');
  assert.equal(translateUiText('Last edited by phibr0', 'dev'), 'phibr0님이 마지막으로 수정함');
  assert.equal(translateUiText('Last edited by', 'dev'), '마지막 수정:');
  assert.equal(translateUiText('+ 136 releases', 'dev'), '+ 릴리스 136개 더보기');
  assert.equal(translateUiText('+ 1,776 contributors', 'dev'), '+ 기여자 1,776명 더보기');
  assert.equal(translateMarkdownHeading('Documentation'), '문서');
  assert.equal(translateMarkdownHeading('Getting Started'), '시작하기');
  assert.equal(translateMarkdownHeading('Installation'), '설치');
  assert.equal(translateMarkdownHeading('React'), null);
  assert.ok(getDictionaryStats().commonCount > 220);
});

test('v1.1.0 dashboard, dates, PR files, and Unicode ellipsis translate accurately', () => {
  assert.equal(translateUiText('Good evening, wndi1130-dot!', 'dev'), '좋은 저녁이에요, wndi1130-dot님!');
  assert.equal(translateUiText('Good morning, alice!', 'dev'), '좋은 아침이에요, alice님!');
  assert.equal(translateUiText('Optimized for: Balance', 'dev'), '최적화: 균형');
  assert.equal(
    translateUiText('Ask anything or type @ to add context', 'dev'),
    '무엇이든 물어보거나 @를 입력해 컨텍스트를 추가하세요'
  );
  assert.equal(translateUiText('Download for Windows', 'dev'), 'Windows용 다운로드');
  assert.equal(translateUiText('View 2FA settings', 'dev'), '2단계 인증(2FA) 설정 보기');
  assert.equal(translateUiText('Latest from our changelog', 'dev'), '최신 변경 로그(Changelog)');
  assert.equal(translateUiText('View changelog →', 'dev'), '변경 로그 보기 →');
  assert.equal(translateUiText('Find a repository…', 'dev'), '리포지토리 찾기...');
  assert.equal(translateUiText('Loading status checks…', 'dev'), '상태 검사 불러오는 중...');
  assert.equal(translateUiText('Nov 28, 2026', 'dev'), '2026년 11월 28일');
  assert.equal(translateUiText('on Sep 10', 'dev'), '9월 10일');
  assert.equal(translateUiText('on Feb 6, 2024', 'dev'), '2024년 2월 6일');
  assert.equal(
    translateUiText('Lines changed: 28 additions & 1 deletion', 'dev'),
    '변경된 줄: +28 추가 · -1 삭제'
  );
  assert.equal(
    translateUiText('14 changes: 14 additions & 0 deletions', 'dev'),
    '14줄 변경: +14 추가 · -0 삭제'
  );
  assert.equal(translateUiText('Created 761 commits in 1 repository', 'dev'), '리포지토리 1곳에 커밋 761개 작성');
  assert.equal(translateUiText('Diff view', 'dev'), 'Diff 보기 방식');
  assert.equal(translateUiText('Hide whitespace', 'dev'), '공백 변경 숨기기');
  // v1.2.0 deep-audit additions (dropdowns, releases, discussions, commits, profile)
  assert.equal(translateUiText('Clone using the web URL.', 'dev'), '웹 URL을 사용하여 복제하세요.');
  assert.equal(translateUiText('Open in GitHub Copilot app', 'dev'), 'GitHub Copilot 앱에서 열기');
  assert.equal(translateUiText('Find a branch...', 'dev'), '브랜치 찾기...');
  assert.equal(translateUiText('default', 'dev'), '기본');
  assert.equal(translateUiText('Browse files', 'dev'), '파일 찾아보기');
  assert.equal(translateUiText('4 files changed', 'dev'), '변경된 파일 4개');
  assert.equal(translateUiText('1 parent', 'dev'), '부모 커밋 1개');
  assert.equal(translateUiText('41 people reacted', 'dev'), '반응 41명');
  assert.equal(translateUiText('1,372 stars today', 'dev'), '오늘 스타 1,372개');
  assert.equal(translateUiText('Filter: Open', 'dev'), '필터: 열림');
  assert.equal(translateUiText('Latest activity', 'dev'), '최근 활동순');
  assert.equal(translateUiText('Search syntax tips', 'dev'), '검색 문법 팁');
  assert.equal(
    translateUiText('Opened 290 other pull requests in 1 repository', 'dev'),
    '리포지토리 1곳에 기타 풀 리퀘스트 290건 열음'
  );
});

test('route classifier identifies all major GitHub page types', () => {
  assert.equal(classifyGitHubRoute('/'), 'home');
  assert.equal(classifyGitHubRoute('/facebook/react'), 'repo_home');
  assert.equal(classifyGitHubRoute('/facebook/react/blob/main/package.json'), 'repo_blob');
  assert.equal(classifyGitHubRoute('/facebook/react/tree/main/packages'), 'repo_tree');
  assert.equal(classifyGitHubRoute('/facebook/react/issues'), 'repo_issues');
  assert.equal(classifyGitHubRoute('/facebook/react/issues/38428'), 'issue_detail');
  assert.equal(classifyGitHubRoute('/facebook/react/pulls'), 'repo_pulls');
  assert.equal(classifyGitHubRoute('/facebook/react/pull/38429'), 'pr_detail');
  assert.equal(classifyGitHubRoute('/facebook/react/releases'), 'repo_releases');
  assert.equal(classifyGitHubRoute('/facebook/react/actions'), 'repo_actions');
  assert.equal(classifyGitHubRoute('/explore'), 'explore');
});

test('counted labels translate the singular the same way as the plural', () => {
  const pairs = [
    ['1 commit', '2 commits'],
    ['1 comment', '2 comments'],
    ['1 file changed', '2 files changed'],
    ['1 branch', '2 branches'],
    ['1 tag', '2 tags'],
    ['1 star today', '2 stars today'],
    ['1 star this week', '2 stars this week'],
    ['1 line (1 loc) · 5 Bytes', '2 lines (2 loc) · 5 Bytes'],
    ['1 workflow run', '2 workflow runs'],
    ['1 result', '2 results'],
    ['1 repository', '2 repositories'],
    ['1 contribution in the last year', '2 contributions in the last year'],
    ['1 contribution in 2025', '2 contributions in 2025'],
    ['+ 1 release', '+ 2 releases'],
    ['+ 1 contributor', '+ 2 contributors'],
  ];
  for (const mode of ['dev', 'easy']) {
    for (const [one, two] of pairs) {
      const plural = translateUiText(two, mode);
      assert.ok(plural, two);
      // "2025" stays intact: only standalone 2s are the count.
      assert.equal(translateUiText(one, mode), plural.replace(/(?<!\d)2(?!\d)/g, '1'), one);
    }
  }
  assert.equal(translateUiText('1/1 check passing', 'dev'), '1/1 검사 통과');
});

test('sentences ending in "branch" are translated whole or left in English', () => {
  assert.equal(translateUiText('Delete branch', 'dev'), '브랜치 삭제');
  assert.equal(translateUiText('Delete branch', 'easy'), '분기 삭제');
  assert.equal(
    translateUiText('This branch has no conflicts with the base branch', 'dev'),
    '기준 브랜치와 충돌이 없습니다'
  );
  for (const text of ['Compare across branch', 'Switch to another branch', 'Protect this branch', 'this branch', 'Rename branch']) {
    assert.equal(translateUiText(text, 'dev'), null, text);
  }
  assert.equal(translateUiText('main branch', 'dev'), 'main 브랜치');
  assert.equal(translateUiText('feature/x branch', 'easy'), 'feature/x 분기');
});

test('numeric branch and tag names are not read as counts', () => {
  for (const mode of ['dev', 'easy']) {
    assert.equal(translateUiText('20241224 tag', mode), null);
    assert.equal(translateUiText('2025 tag', mode), null);
  }
  assert.equal(translateUiText('2025 branch', 'dev'), '2025 브랜치');
  assert.equal(translateUiText('2025 branch', 'easy'), '2025 분기');
  assert.equal(translateUiText('1,024 Branches', 'dev'), '브랜치 1,024개');
  assert.equal(translateUiText('0 tags', 'dev'), '태그 0개');
});
