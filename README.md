# GitHub 한글 터보 (GitHub KO Turbo)

GitHub(`github.com`)의 UI를 **0ms 로컬 사전**으로 즉시 한글화하고, README · 리포지토리 소개(About) · 이슈 · PR · 릴리스 본문은 **코드 보호 + 영구 캐시**로 빠르게 번역하는 Chrome Manifest V3 확장 프로그램입니다.

> 일반 웹 번역기(Chrome 기본 번역 등)처럼 `<font>` 태그를 DOM에 주입해 React 화면을 깨트리거나, 코드·파일명·검색 쿼리(`state:open`)까지 망가뜨리지 않고, Turbo/React SPA 화면 전환에서도 지연 없이 동작하도록 설계했습니다.

## 10초 설치 방법

### 방법 A. Releases에서 바로 받기 (추천)
1. [Releases](https://github.com/wndi1130-dot/github-ko-turbo/releases)에서 최신 `github-ko-turbo-v1.1.0.zip` 다운로드 후 압축 해제
2. Chrome 주소창에 `chrome://extensions` 입력
3. 우측 상단 **개발자 모드** 켜기
4. **압축해제된 확장 프로그램을 로드합니다** 클릭 → 압축 푼 폴더 선택
5. 열려 있는 `https://github.com` 탭 새로고침 (`F5`)

### 방법 B. 저장소 클론 후 로드
```bash
git clone https://github.com/wndi1130-dot/github-ko-turbo.git
```
Chrome `chrome://extensions` → 개발자 모드 ON → **압축해제된 확장 프로그램을 로드합니다** → 클론한 폴더 안의 **`dist`** 폴더 선택!

> **팁**: 설치 후 크롬 주소창 오른쪽 퍼즐(🧩) 아이콘을 눌러 **GitHub 한글 터보** 옆 핀(📌)을 고정하면 팝업 메뉴를 바로 열 수 있습니다.

## 주요 기능

### 1. Tier 1 — 0ms 로컬 UI & 네이티브 상대시간 번역
- **네트워크 0ms**: 메뉴, 탭, 버튼, 사이드바, 필터, 툴팁, 입력창 placeholder를 로컬 사전 + 리터럴 프리체크 정규식으로 즉시 치환
- **React-Safe 제자리 치환**: 래퍼 태그를 넣지 않고 `TextNode.nodeValue`만 원자적으로 수정하며, React가 상태를 갱신(`Star` → `Starred`)해도 원복 시 최신 원문을 보존
- **네이티브 `<relative-time lang="ko">`**: GitHub의 커스텀 상대시간 컴포넌트 Shadow DOM(`3일 전`, `작년`)과 날짜 툴팁까지 브라우저 네이티브 `Intl`로 현지화
- **용어 스타일 2종 실시간 전환**:
  - **개발자 용어** (기본): 리포지토리 · 풀 리퀘스트 · 브랜치 · 커밋 · 스타
  - **쉬운 한글**: 저장소 · 병합 요청(PR) · 분기 · 변경 기록 · 즐겨찾기
- **SPA 화면 전환 무지연 대응**: Chrome `navigation` API + `turbo:render`/`turbo:load`/`turbo:frame-load` + rAF 배칭 `MutationObserver`

### 2. Tier 1.5 — 미등록 UI 배너 · 체인지로그 · 안내문 자동 캐시 번역
- 고정 사전에 없는 **2FA 경고 배너, 최신 변경 로그(Changelog), Copilot 카드 설명, 트렌딩·마켓플레이스·검색 설명, 설정 안내문**까지 코드·파일명·리포명·유저명을 제외한 자연어 문장만 자동 감지해 `TextNode` 제자리 치환 + 14일 영구 캐시

### 3. Tier 2 — 코드 보호 스마트 본문 번역
- **대상**: 리포지토리 소개(About), README, 이슈·PR 제목 및 본문, 릴리스 노트, (선택) 이슈/PR 목록 제목
- **강력한 보호 구역**: `<pre>`, `<code>`, 인라인 코드, 링크 `href`, 파일 트리/파일명, 커밋 메시지, GitHub QueryBuilder 검색 연산자(`is:issue state:open`), 리포지토리 브랜드 `<h1>` 제목
- **README 표준 헤딩 0ms 로컬 사전**: `Documentation`(문서), `Installation`(설치), `Getting Started`(시작하기), `Usage`(사용법) 등 자주 오역되는 40+ 개발 섹션 제목을 로컬에서 즉시 처리
- **빠른 체감 & 회복 탄력성**:
  - README 상단 10블록 선번역(eager prefetch) + 하단 `IntersectionObserver` 지연 번역
  - 14일 영구 캐시(`chrome.storage.local`) + 메모리 LRU + 동시 요청 중복 병합 + 서킷 브레이커(`CLOSED → OPEN → HALF_OPEN`)
  - Chrome 138+ 온디바이스 `Translator` API 우선 지원 (팝업에서 원클릭 모델 다운로드 가능) + 무키 MV3 Service Worker 자동 폴백

### 4. 단축키 & UI 컨트롤

| 조작 | 동작 |
|---|---|
| `Alt + K` | 현재 페이지 한글 ↔ 원문 영어 즉시 전환 (입력창 포커스 중에는 미간섭) |
| `Alt + B` | 본문 교체 모드 ↔ 원문+한글 병기 모드 전환 |
| 화면 우하단 미니 토글 | 클릭으로 한글/원문·병기 즉시 전환 (GitHub 라이트/다크 테마 자동 적응) |
| 각 README/이슈 상단 바 | 섹션별 개별 원문 보기 / 병기 전환 |

## 아키텍처 개요

```mermaid
flowchart LR
  DOM["GitHub DOM (React + Turbo)"] --> FSM["PageController FSM (generation / re-entrancy guard)"]
  FSM --> T1["Tier 1: DomUiTranslator (0ms local dict + relative-time lang=ko)"]
  FSM --> T2["Tier 2: SmartContentTranslator (code/slot guard + eager prefetch + IO)"]
  T2 -->|"available"| AI["Chrome Built-in Translator (On-Device)"]
  T2 -->|"fallback"| SW["MV3 Service Worker (CircuitBreaker + Dedup + 14d Cache)"]
  SW --> GT["Free Translate Endpoint"]
```

## 개발 · 빌드 · 테스트

외부 npm 의존성이 전혀 없는 **Zero-Dependency** 프로젝트입니다(`node_modules` 없음, Node.js 20+ 권장).

```bash
# 확장 빌드 (src -> dist 번들링 + PNG 아이콘 생성 + node --check 검증)
npm run build

# 단위 테스트 & 가상 상태 머신(FSM) 테스트
npm test

# 실제 Chromium에 dist/ 확장 로드 후 라이브 github.com E2E 테스트 (Playwright 필요)
npm run e2e
```

## 라이선스

[MIT License](./LICENSE)
