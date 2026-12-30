# 개발 · 빌드 · 테스트

[README로 돌아가기](../README.md)

외부 npm 패키지를 하나도 안 써서(Zero-Dependency) `node_modules`가 없음. Node.js는 20 이상을 권장함.

```bash
# 확장 빌드 (src -> dist 번들링 + PNG 아이콘 생성 + node --check 검증)
npm run build

# 단위 테스트 & 가상 상태 머신(FSM) 테스트
npm test

# 실제 Chromium에 dist/ 확장 로드 후 라이브 github.com E2E 테스트 (Playwright 필요)
npm run e2e
```

