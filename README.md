<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/brand/hero-dark.svg">
  <img src=".github/brand/hero-light.svg" alt="GitHub 한글 터보. GitHub 메뉴는 한글로, 코드는 그대로. 위쪽 메뉴 탭은 코드·이슈·풀 리퀘스트로 한글이 되었고, 아래 코드 덩어리는 손대지 않은 그대로인 GitHub 화면." width="100%">
</picture>

# GitHub 한글 터보

GitHub 화면이 영어라 메뉴랑 README 읽기가 버거울 때 쓰려고 만든 Chrome 확장 프로그램임. 메뉴·탭·버튼은 기기 안에 담은 사전으로 바로 한글로 바꾸고, README·이슈·PR 본문은 코드 블록이나 파일 이름을 놔둔 채 문장만 번역함. Chrome 기본 번역은 화면에 태그를 끼워 넣다 보니 GitHub 화면이 깨질 때가 있는데, 이건 글자만 바꿔서 화면 모양이 그대로임.

[English](README.en.md) · [내려받기 (Releases)](https://github.com/wndi1130-dot/github-ko-turbo/releases) · [기능 자세히 보기](docs/features.md) · [개발 안내](docs/development.md)

## 한눈에 보기

- 대상: Chrome에서 여는 `https://github.com` (Manifest V3 확장)
- 메뉴 사전: 메뉴·버튼 문구 804개와 README 제목 44개가 기기 안에 들어 있음 (v1.2.0의 `src/shared/dictionary.js` 기준)
- 본문 번역: Chrome에 온디바이스 번역기가 있으면 그걸 먼저 쓰고, 없으면 Google 번역으로 넘어감
- 캐시: 번역한 결과는 `chrome.storage.local`에 14일 동안 남겨 둠
- 단축키: `Alt + K`로 한글과 원문을 오가고, `Alt + B`로 원문 아래에 한글을 같이 띄움
- 의존성: 외부 npm 패키지 없음

용어는 두 벌 중에 고르면 됨. 기본값인 개발자 용어는 리포지토리·풀 리퀘스트·브랜치처럼 쓰고, 쉬운 한글로 바꾸면 저장소·병합 요청(PR)·분기처럼 나옴.

## 설치하는 법

### Releases에서 받기 (추천)

1. [Releases](https://github.com/wndi1130-dot/github-ko-turbo/releases)에서 최신 `github-ko-turbo-v1.2.0.zip`을 받아서 압축을 풀어 둠
2. Chrome 주소창에 `chrome://extensions`를 입력함
3. 오른쪽 위 **개발자 모드**를 켬
4. 「압축해제된 확장 프로그램을 로드합니다」를 누르고 압축을 푼 폴더를 고름
5. 열려 있던 `https://github.com` 탭을 새로고침(`F5`)함

### 저장소에서 바로 불러오기

```bash
git clone https://github.com/wndi1130-dot/github-ko-turbo.git
```

`chrome://extensions`에서 개발자 모드를 켜고, 「압축해제된 확장 프로그램을 로드합니다」를 눌러 클론한 폴더 안의 `dist` 폴더를 고르면 됨.

설치하고 나서 주소창 오른쪽 퍼즐 아이콘에서 GitHub 한글 터보를 고정해 두면 설정 팝업이 한 번에 열림.

## 어떻게 움직이나

```mermaid
flowchart LR
  DOM["GitHub 화면"] --> FSM["페이지 상태 관리"]
  FSM --> T1["메뉴·탭: 로컬 사전"]
  FSM --> T2["README·이슈·PR: 코드 보호 번역"]
  T2 -->|있으면| AI["Chrome 온디바이스 번역기"]
  T2 -->|없으면| SW["서비스 워커: 캐시·중복 묶기"]
  SW --> GT["Google 번역"]
```

1. 메뉴·탭·버튼·툴팁은 네트워크를 쓰지 않고 로컬 사전으로 바꿈. 글자 노드의 값만 고치니까 GitHub의 React 화면이 흔들리지 않음.
2. 사전에 없는 안내 배너나 변경 로그 문장은 알아서 번역하고 캐시에 넣어 둠.
3. README·이슈·PR·릴리스 본문에서는 `<pre>`, `<code>`, 링크 주소, 파일 이름, 커밋 메시지, `is:issue state:open` 같은 검색 조건은 건드리지 않고 문장만 번역함. 저장소 첫 화면·파일 목록·이슈 화면은 위쪽 10블록, 다른 화면은 위쪽 4블록을 먼저 번역하고 나머지는 스크롤을 내릴 때 번역함.
4. GitHub는 페이지를 새로 불러오지 않고 화면만 갈아 끼우는 일이 많아서, 화면 전환 신호(`turbo:render` 등)가 올 때마다 다시 적용함.

자세한 설명과 원래 구조 그림은 [docs/features.md](docs/features.md)에 있음.

## 개인정보와 한계

- 글을 Google 번역(`translate.googleapis.com`)으로 보내는 곳은 공개 저장소 페이지와 Explore·Trending·Topics·Features·Pricing 같은 GitHub 자체 화면임. GitHub 첫 화면(`/`)은 로그인하면 비공개 소식이 섞여 나올 수 있어서 보내지 않음. 비공개 저장소, GitHub Enterprise, `github.com`이 아닌 주소, 공개인지 아직 알 수 없는 저장소 페이지는 밖으로 보내지 않음. 팝업의 「비공개·GHE 저장소에서도 외부 번역 허용」을 켜야 이런 곳도 보내는데, 처음엔 꺼져 있음. 팝업에서 「외부 번역 API 사용 (공개 저장소)」를 끄면 어디서든 로컬 사전과 온디바이스 번역만 씀.
- Google 번역은 공식 API 키 없이 부르는 무료 주소를 씀. 그쪽 응답이 막히거나 바뀌면 본문 번역이 멈출 수 있고, 그때는 서킷 브레이커가 한동안 호출을 쉼.
- 온디바이스 번역기는 그 기능이 들어 있는 Chrome에서만 돌아감. 모델이 아직 없으면 팝업에서 내려받으면 됨.
- 본문은 기계 번역이라 틀릴 때가 있음. `Alt + K`를 누르면 언제든 원문으로 돌아감.
- GitHub가 화면 구조를 바꾸면 일부 메뉴가 영어로 남을 수 있음.
- 설치는 개발자 모드에서 압축 푼 폴더를 직접 불러오는 방식뿐임.

## 직접 빌드하는 법

외부 패키지 없이 Node.js만 있으면 됨.

```bash
npm run build   # src를 dist로 묶고 아이콘을 만듦
npm test        # 단위 시험과 상태 기계 시험
```

실제 Chromium에서 github.com을 열어 보는 `npm run e2e`는 Playwright가 있어야 돌아감. 자세한 건 [docs/development.md](docs/development.md)에 적어 뒀음.

## 라이선스

[MIT License](./LICENSE). Copyright (c) 2026 wndi1130-dot.

<sub>[귀제비](https://wndi1130-dot.github.io/)가 만들었음</sub>
