# 기능 자세히 보기

[README로 돌아가기](../README.md)

v1.2.0 README에 있던 기능 설명과 구조 그림을 여기로 옮겨 왔음. 내용은 그때 적은 그대로고, 머리말 모양과 말투만 조금 손봤음.

## 1. Tier 1: 0ms 로컬 UI & 네이티브 상대시간 번역
- **네트워크 0ms**: 메뉴, 탭, 버튼, 사이드바, 필터, 툴팁, 입력창 placeholder를 로컬 사전 + 리터럴 프리체크 정규식으로 즉시 치환
- **React-Safe 제자리 치환**: 래퍼 태그를 넣지 않고 `TextNode.nodeValue`만 원자적으로 수정하며, React가 상태를 갱신(`Star` → `Starred`)해도 원복 시 최신 원문을 보존
- **네이티브 `<relative-time lang="ko">`**: GitHub의 커스텀 상대시간 컴포넌트 Shadow DOM(`3일 전`, `작년`)과 날짜 툴팁까지 브라우저 네이티브 `Intl`로 현지화
- **용어 스타일 2종 실시간 전환**:
  - **개발자 용어** (기본): 리포지토리 · 풀 리퀘스트 · 브랜치 · 커밋 · 스타
  - **쉬운 한글**: 저장소 · 병합 요청(PR) · 분기 · 변경 기록 · 즐겨찾기
- **SPA 화면 전환 무지연 대응**: Chrome `navigation` API + `turbo:render`/`turbo:load`/`turbo:frame-load` + rAF 배칭 `MutationObserver`

## 2. Tier 1.5: 미등록 UI 배너 · 체인지로그 · 안내문 자동 캐시 번역
- 고정 사전에 없는 **2FA 경고 배너, 최신 변경 로그(Changelog), Copilot 카드 설명, 트렌딩·마켓플레이스·검색 설명, 설정 안내문**까지 코드·파일명·리포명·유저명을 제외한 자연어 문장만 자동 감지해 `TextNode` 제자리 치환 + 14일 영구 캐시

## 3. Tier 2: 코드 보호 스마트 본문 번역
- **대상**: 리포지토리 소개(About), README, 이슈·PR 제목 및 본문, 릴리스 노트, (선택) 이슈/PR 목록 제목
- **보호 구역**: `<pre>`, `<code>`, 인라인 코드, 링크 `href`, 파일 트리/파일명, 커밋 메시지, GitHub QueryBuilder 검색 연산자(`is:issue state:open`), 리포지토리 브랜드 `<h1>` 제목
- **README 표준 헤딩 0ms 로컬 사전**: `Documentation`(문서), `Installation`(설치), `Getting Started`(시작하기), `Usage`(사용법) 등 자주 오역되는 40+ 개발 섹션 제목을 로컬에서 즉시 처리
- **빠른 체감 & 회복 탄력성**:
  - README 상단 10블록 선번역(eager prefetch) + 하단 `IntersectionObserver` 지연 번역
  - 14일 영구 캐시(`chrome.storage.local`) + 메모리 LRU + 동시 요청 중복 병합 + 서킷 브레이커(`CLOSED → OPEN → HALF_OPEN`)
  - Chrome 138+ 온디바이스 `Translator` API 우선 지원 (팝업에서 원클릭 모델 다운로드 가능) + 무키 MV3 Service Worker 자동 폴백

## 4. 단축키 & UI 컨트롤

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

