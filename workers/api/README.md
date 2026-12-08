# ClassTime API Worker (`workers/api`)

Cloudflare Worker로 동작하는 ClassTime 2.0 API입니다. TypeScript(strict), Hono, Zod, jose를 쓰고, 테스트는 Vitest와 `@cloudflare/vitest-plugin`(workerd)으로 돌립니다.
루트 Electron 앱과 분리된 **독립 npm 프로젝트**입니다. 루트 `package.json`이나 설치본에는 들어가지 않습니다([ADR-0002](../../docs/backend/adr/0002-repository-layout.md)).

- 계약: [docs/backend/openapi.yaml](../../docs/backend/openapi.yaml)(기준), [API_CONTRACT.md](../../docs/backend/API_CONTRACT.md)
- 구현 경로·공통 동작: [.agents/skills/classtime-backend/references/endpoints.md](../../.agents/skills/classtime-backend/references/endpoints.md)
- 상태: Phase 1(이슈 #96) + Phase 3 DB 접근 계층·계정·권한 API(이슈 #99). **배포 전**이며 `SUPABASE_SECRET_KEY`는 원격에 등록되지 않았습니다(등록 전 서버 권한 경로는 503). 배포와 secret 등록은 사용자 승인이 필요합니다(`classtime-deployment` Skill).

## 명령

Windows PowerShell에서는 `npm` 대신 `npm.cmd`를 씁니다.

| 명령 | 내용 |
|---|---|
| `npm ci --prefix workers/api` | 의존성 설치(정확한 버전, `package-lock.json`) |
| `npm run typecheck --prefix workers/api` | `wrangler types` 후 `tsc --noEmit` |
| `npm test --prefix workers/api` | Redocly lint(`openapi.yaml`) + 단위 테스트(workerd) + 계약 테스트(Node) |
| `npm run test:integration --prefix workers/api` | 일회용 Supabase 스택 통합 테스트. `CLASSTIME_INTEGRATION=1`과 스택 값(`SUPABASE_URL`·`SUPABASE_PUBLISHABLE_KEY`·`SUPABASE_SECRET_KEY`)이 있을 때만 실행(CI `worker-db-integration.yml`) |
| `npm run dev --prefix workers/api` | `wrangler dev`(로컬). `.dev.vars`가 필요합니다(아래) |
| `npm run bundle --prefix workers/api` | `wrangler deploy --dry-run`: 번들 크기만 확인하며 배포하지 않습니다 |
| `npm run measure:auth --prefix workers/api` | 인증 경로 시간 측정 |

## 로컬 실행 (원격 호출 없음)

1. `node workers/api/scripts/local-supabase-mock.mjs` — 로컬 JWKS·PostgREST 가짜 서버를 띄우고, 일회용 ES256 키로 서명한 테스트 토큰을 출력합니다.
2. 출력된 `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `RESEND_API_KEY` 값을 `workers/api/.dev.vars`에 넣습니다. 이 파일은 git에서 제외됩니다. 형식은 `.dev.vars.example`을 참고합니다.
3. `npm run dev --prefix workers/api` 후 다음을 확인합니다.
   - `GET /v1/health`: 200
   - `GET /v1/me`: 토큰 없이 401, `Authorization: Bearer <출력된 토큰>`으로 200

`.dev.vars` 없이 `wrangler dev`를 실행하면 `wrangler.jsonc`의 실제 dev Supabase URL을 씁니다. 테스트 목적으로 원격 dev DB를 부르지 않습니다.

## 구조

```
src/
  index.ts            Worker 진입점
  app.ts              createApp(): 미들웨어 순서와 라우트 등록(다른 Phase는 한 줄만 추가)
  middleware/         request-id, errors, body-limit, client-version, rate-limit, auth (Phase 1 소유)
  auth/               JWT(JWKS) 검증, 세션 생존 인터페이스
  db/                 DB 접근 계층(Phase 3): user-client(P·U), privileged(S·R, secret을 읽는 유일한 모듈),
                      errors(DB 오류 → 공통 코드), upstream, context(검증된 actorId), 영역별 저장소 함수
  services/           권한 계산, 카탈로그 캐시, idempotency, 유지보수 플래그, 교사 역할 정책(비활성)
  http/body.ts        JSON 본문 읽기·검증(크기 상한, strict 스키마)
  routes/             system.ts, me.ts, catalog.ts, billing-trial.ts
test/unit/            workerd 안에서 실행. JWKS·PostgREST·Rate Limit는 createApp(overrides)로 교체
test/contract/        라우트·x-status·Zod 스키마 ↔ openapi.yaml, DB 경계(db-boundary)
test/integration/     일회용 Supabase 스택 통합(CI에서만)
scripts/              로컬 Supabase 가짜 서버, 인증 측정, Node용 zod 해석 훅
```

`packages/api-contract`에는 `node_modules`가 없습니다. 그래서 그 안의 `zod` import는 이 프로젝트의 사본으로 해석됩니다. 이 설정은 세 곳에 있습니다: `wrangler.jsonc`의 `alias`, `vitest.config.ts`, `tsconfig.json`의 `paths`.
