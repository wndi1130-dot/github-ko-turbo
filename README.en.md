<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/brand/hero-dark.svg">
  <img src=".github/brand/hero-light.svg" alt="GitHub Korean Turbo. GitHub menus in Korean, code left as it is. The tabs at the top of a GitHub page read Code, Issues and Pull requests in Korean, while the code block below is untouched." width="100%">
</picture>

# GitHub 한글 터보 (GitHub Korean Turbo)

A Chrome extension I built for people who find GitHub's English menus and READMEs hard going. Menus, tabs and buttons switch to Korean straight away from a dictionary that ships with the extension. README, issue and PR text gets machine-translated, but code blocks and file names stay as they are. Chrome's built-in page translation wraps text in extra tags and can break GitHub's layout; this one only swaps the characters, so the page keeps its shape.

[한국어](README.md) · [Download (Releases)](https://github.com/wndi1130-dot/github-ko-turbo/releases) · [Features in detail (Korean)](docs/features.md) · [Development notes (Korean)](docs/development.md)

## At a glance

- Runs on `https://github.com` in Chrome (Manifest V3 extension).
- The built-in dictionary holds 804 menu and button strings plus 44 common README headings (as of `src/shared/dictionary.js` in v1.2.0).
- For body text it uses Chrome's on-device translator when one is available and falls back to Google Translate when it isn't.
- Translations are cached in `chrome.storage.local` for 14 days.
- `Alt + K` flips between Korean and the original. `Alt + B` shows the Korean under the original text instead of replacing it.
- No external npm packages.

You can pick between two sets of terms. The default, developer terms, keeps the loanwords Korean developers actually say (리포지토리, 풀 리퀘스트, 브랜치). Plain Korean swaps in native words instead (저장소, 병합 요청(PR), 분기).

## Install

### From Releases (recommended)

1. Download the latest `github-ko-turbo-v1.2.0.zip` from [Releases](https://github.com/wndi1130-dot/github-ko-turbo/releases) and unzip it.
2. Type `chrome://extensions` into Chrome's address bar.
3. Turn on **Developer mode** in the top-right corner.
4. Click "Load unpacked" and pick the folder you unzipped.
5. Reload (`F5`) any `https://github.com` tab you already had open.

### Straight from the repo

```bash
git clone https://github.com/wndi1130-dot/github-ko-turbo.git
```

In `chrome://extensions`, turn on Developer mode, click "Load unpacked" and pick the `dist` folder inside your clone.

Once it's installed, pin GitHub 한글 터보 from the puzzle-piece icon next to the address bar so the settings popup is one click away.

## How it works

```mermaid
flowchart LR
  DOM["GitHub page"] --> FSM["Page state controller"]
  FSM --> T1["Menus and tabs: local dictionary"]
  FSM --> T2["README, issues, PRs: code-safe translation"]
  T2 -->|available| AI["Chrome on-device translator"]
  T2 -->|not available| SW["Service worker: cache, merges duplicate requests"]
  SW --> GT["Google Translate"]
```

1. Menus, tabs, buttons and tooltips come from the local dictionary, with no network call. Only the value of each text node changes, so GitHub's React UI doesn't get knocked around.
2. Banners and changelog lines that aren't in the dictionary get translated automatically and cached.
3. In README, issue, PR and release text, the extension leaves `<pre>`, `<code>`, link targets, file names, commit messages and search filters like `is:issue state:open` alone and translates only the sentences. On a repo's front page, file listings and issue pages it translates the first 10 blocks right away (4 blocks on other pages), and the rest as you scroll.
4. GitHub often swaps the page content without a full reload, so the extension listens for navigation events (`turbo:render` and friends) and runs again.

The longer write-up and the original architecture diagram are in [docs/features.md](docs/features.md) (Korean).

## Privacy and limits

- Text goes to Google Translate (`translate.googleapis.com`) on public repository pages and on some of GitHub's own pages: Explore, Trending, Topics, Features and Pricing. The home page (`/`) is left out because it can show private activity when you're signed in. Private repos, GitHub Enterprise, hosts other than `github.com`, and repo pages whose visibility it can't confirm yet are kept on your machine. A popup option, 「비공개·GHE 저장소에서도 외부 번역 허용」 ("allow external translation for private and GHE repos too"), lets those through as well; it's off by default. Turning off 「외부 번역 API 사용 (공개 저장소)」 ("use the external translation API on public repos") in the popup limits it to the local dictionary and on-device translation everywhere.
- Google Translate is called through a free endpoint without an official API key. If that endpoint gets blocked or changes, body translation can stop working, and a circuit breaker pauses calls for a while.
- The on-device translator only works in Chrome builds that include it. If the model isn't downloaded yet, you can fetch it from the popup.
- Body text is machine-translated and will sometimes be wrong. Press `Alt + K` to see the original any time.
- When GitHub changes its page structure, some menus may stay in English.
- The only way to install it right now is loading the unzipped folder in Developer mode.

## Building it yourself

All you need is Node.js. There are no external packages.

```bash
npm run build   # bundles src into dist and generates the icons
npm test        # unit tests and state-machine tests
```

`npm run e2e` opens github.com in a real Chromium and needs Playwright. More in [docs/development.md](docs/development.md) (Korean).

## License

[MIT License](./LICENSE). Copyright (c) 2026 wndi1130-dot.

<sub>Made by [Gwijebi](https://wndi1130-dot.github.io/).</sub>
