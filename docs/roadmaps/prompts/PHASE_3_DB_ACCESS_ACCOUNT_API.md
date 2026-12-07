# Phase 3 — DB 접근 계층·계정/권한 API

당신은 **Phase 3** 담당이다. 목표: ADR-0005의 등급 S/R 접근 계층과 계정·권한·카탈로그 API를 만든다. Phase 1이 병합된 뒤 시작한다.

## 먼저 읽을 것
`docs/backend/DATABASE_ACCESS.md`(전체), `docs/backend/API_CONTRACT.md` 2.2·2.3, ADR-0005, `docs/backend/DATABASE_SECURITY.md`, `DATABASE_FUNCTIONS.md`, Skills `classtime-database`, `classtime-security`, `classtime-license`, 공식 `supabase`, `supabase-postgres-best-practices`.

## 담당 범위
`workers/api/src/db/**`(소유), `workers/api/src/routes/{me,catalog,billing-trial}.ts`와 서비스, `supabase/migrations/`(새 파일: M-01 뷰 권한 정리, M-02 프로필 열 권한 결정 반영, M-03 `api` 스키마·기본 권한, M-09 `api.list_my_sessions`, M-11 FK 인덱스), `supabase/tests/`(새 SQL), `.github/workflows/`(Worker+DB 통합 작업 추가, `cloud-database-replay.yml` 목록 추가), `docs/backend/DATABASE_*.md`·`supabase-snapshot.json`(스키마 변경 반영), 관련 Skills.

## 세부 과제
1. `db/privileged.ts` 단일 모듈(secret 키 `SUPABASE_SECRET_KEY` 바인딩 이름만, 값 없음), 라우트에서 직접 import 금지(테스트로 강제).
2. 저장소 함수 규칙 `(ctx: { actorId, requestId }, …)`, 사용자 열에는 `ctx.actorId`만.
3. DB 가드 예외 → 오류 코드 매핑 표(`db/errors.ts`).
4. 인증 미들웨어에 `public.verify_live_session` 연결(쓰기·민감 조회).
5. API: `PATCH /v1/me/profile`, `GET /v1/me/entitlements`, `GET /v1/me/sessions`, `POST /v1/me/sessions:revoke-all`, `GET /v1/catalog/{plans,features,addons}`(Cache API 5분), `POST /v1/billing/trial:claim`(`public.claim_pro_trial`), `POST /v1/me/roles:request-teacher`(승인 방식 결정 전에는 비활성), client-compat 유지보수 플래그.
6. 기기별 세션 개별 폐기가 Auth Admin API로 가능한지 공식 문서로 확인하고 결과를 `AUTH_ARCHITECTURE.md` 7장에 반영.

## 테스트·완료 조건
- 권한·격리·권한 상승(TEST_STRATEGY 2.2·2.3), SQL 회귀(트랜잭션 롤백), CI 일회용 Supabase 통합 테스트 통과.
- `node scripts/classtime-skills.cjs` 통과(DB 문서·snapshot 갱신 포함).
- 원격 적용이 필요한 마이그레이션 목록과 secret 등록 요청서를 보고서에 포함(직접 적용·등록 금지).

## 하지 말 것
원격 마이그레이션 적용·secret 등록, 클라이언트용 RLS 정책 임의 추가, 기관·워크스페이스·저장소·메일 API(다른 Phase).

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
