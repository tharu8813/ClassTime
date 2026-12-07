# Phase 1 — Worker 기반·인증 계약

당신은 ClassTime 2.0 **Phase 1** 담당이다. 목표: 모든 API가 올라탈 Cloudflare Worker 뼈대와 공통 규격을 코드로 확정한다.

## 먼저 읽을 것
`docs/backend/BACKEND_ARCHITECTURE.md`, `docs/backend/API_CONTRACT.md` 1장, `docs/backend/AUTH_ARCHITECTURE.md` 5장, ADR 0001·0002·0003·0004, Skills `classtime-backend`, `classtime-security`, 공식 `wrangler`, `workers-best-practices`, `workers-development`.

## 담당 범위 (이 밖은 수정 금지)
`workers/api/**`(신규), `packages/api-contract/**`(신규), `.github/workflows/worker-api.yml`(신규), `docs/backend/openapi.yaml`의 components·system 경로·`/v1/me`, `.gitignore`(`.dev.vars`, `.wrangler/`), `.agents/skills/classtime-backend/**`·`classtime-architecture/assets/survey.json`(상태 갱신).

## 세부 과제
1. `workers/api` 독립 npm 프로젝트: TypeScript strict, Hono, Zod, jose, Vitest + `@cloudflare/vitest-pool-workers`. 정확한 버전 고정, 루트 `package.json` 변경 금지.
2. `wrangler.jsonc`: 이름 `classtime-api-dev`, 원격과 같은 바인딩 4개(`CLASSTIME_STORAGE` R2 → `classtime-dev`, `RESEND_API_KEY` secret, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` vars), Rate Limiting 바인딩, `observability`. `.dev.vars.example`에는 이름만.
3. 미들웨어: request-id(`X-Request-Id`), 공통 오류 형식·한국어 메시지·DB/외부 원문 숨김, 본문 크기 제한(413), `ClassTime-Client` 판정(426), rate limit(429 + `Retry-After`), 인증(JWKS 검증: 서명·iss·aud·exp·sub·session_id, 키 캐시). `verify_live_session` 호출은 인터페이스만 두고 Phase 3에서 연결.
4. 라우트: `GET /v1/health`(바인딩 존재만), `/v1/version`, `/v1/client-compat`(vars), `/v1/me`(사용자 토큰으로 `public.profiles`·`public.user_roles` 읽기 — RLS 경로, secret 키 사용 금지).
5. `packages/api-contract`: 오류 코드 enum, 공통 응답·페이지 스키마(Zod). YAML과 일치.
6. 계약 테스트: 등록 라우트 ↔ `openapi.yaml`(경로·메서드·x-status), Redocly lint, 응답 스키마 검증.
7. CI `worker-api.yml`: `npm ci --prefix workers/api`, 타입 검사, 테스트, 번들 크기 출력. 원격 자격 증명 없음.

## 테스트·완료 조건
- 인증 실패(무토큰·서명 틀림·iss/aud 틀림·만료·sub/session_id 없음) 401, 오류 형식, 요청 ID 전파, 413·426·429, 계약 테스트.
- `wrangler dev`: health 200, `/v1/me` 무토큰 401, 로컬 테스트 키로 서명한 토큰 200(JWKS Mock).
- 인증 경로 CPU 측정 보고(목표 p95 < 5 ms), 번들 크기 보고.
- 구현한 4개 경로 `x-status: implemented`, Skills 상태 갱신, `agent:check` 통과.

## 하지 말 것 (이 Phase 특유)
배포·secret 등록, Supabase secret 키 코드, 데스크톱·`electron/`·`core/` 수정, 다른 영역 라우트 구현.

## 공통 규칙 (모든 Phase 공통 — 그대로 지킬 것)
- 저장소: ClassTime. 먼저 `AGENTS.md`를 읽고 그 규칙이 이 프롬프트보다 우선한다. 설계 기준은 `docs/backend/BACKEND_ARCHITECTURE.md`, ADR(`docs/backend/adr/`), 로드맵 `docs/roadmaps/CLASSTIME_2_DEVELOPMENT.md`.
- 최신 `origin/main`에서 새 worktree·브랜치를 만든다. `main`에 직접 커밋·병합하지 않는다. 커밋·푸시·PR은 사용자가 요청했을 때만.
- **담당 범위 밖의 기능을 만들지 않는다.** 다른 Phase의 API·화면·마이그레이션이 필요하면 직접 만들지 말고 가짜(Mock)로 대신한 뒤 보고서에 "필요한 선행 작업"으로 적는다. 이미 있는 헬퍼·모듈을 찾은 뒤에 새로 만든다.
- 공유 파일은 로드맵 2.1 표의 규칙만 따른다(소유 Phase가 아니면 항목 추가만).
- API 계약은 `docs/backend/openapi.yaml`이 기준이다. 계약을 바꿔야 하면 같은 PR에서 YAML·`docs/backend/API_CONTRACT.md`를 고치고 이유를 적는다. 구현한 경로만 `x-status: implemented`.
- 금지(원격): 원격 Supabase 쓰기·마이그레이션 적용, secret 생성·등록, Worker 배포, R2 객체 쓰기·삭제·설정 변경, Resend 발송·도메인·API 키, DNS, 결제 서비스 가입, Codex 실행. 필요하면 멈추고 요청 내용을 정리해 보고한다.
- 금지(로컬): 오프라인 기능 제거·변경, 렌더러 네트워크 허용·CSP 완화, IPC 역할 경계 완화, `core/` 이동·대규모 리팩터링, 비밀값 출력·커밋, 학생 개인정보를 로그·테스트 픽스처에 실명으로.
- Supabase 사실은 MCP 읽기 전용 SELECT로 재확인한 것만 쓴다(`classtime-database` Skill). 원격 dev DB를 테스트 대상으로 쓰지 않는다.
- 검증: 변경 범위 테스트 + `npm test`(데스크톱을 건드렸으면) + `npm test --prefix workers/api`(Worker를 건드렸으면) + `npm.cmd run agent:check` + `npm.cmd run agent:sync`. 실행 못 한 검증은 이유와 함께 보고.
- 완료 보고: `AGENTS.md` 10장 형식(한국어).
