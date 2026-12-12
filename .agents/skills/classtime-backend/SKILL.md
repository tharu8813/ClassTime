---
name: classtime-backend
description: ClassTime 백엔드(Cloudflare Workers) 개발 규칙. 배포된 빈 Worker classtime-api-dev와 실제 바인딩(CLASSTIME_STORAGE R2, RESEND_API_KEY, SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY), API 경로·요청·응답·오류 형식, 환경 변수와 시크릿, 그리고 Supabase 스키마가 요구하는 서버 전용 쓰기(service_role, 아직 secret 바인딩 없음)와 결제·체험 RPC 호출 방식을 다룬다. Worker 코드나 wrangler 설정을 만들거나 고칠 때, 데스크톱 앱에서 서버 API를 부를 때 사용한다. Use for ClassTime Worker API design, bindings, error handling, Supabase from Workers.
metadata:
  owner: classtime
  surveyed: "2026-12-08"
  supabase-migration: "20261209140000"
  status: "Phase 1+3+4A+5A+6A Worker deployed to classtime-api-dev; Phase 6 learning/submission/grading/announcement routes verified by remote E2E 18/18 (2026-12-09)"
---

# ClassTime 백엔드 (Cloudflare Workers)

## 언제 사용하나

- ClassTime API Worker 코드, `wrangler.jsonc`, 바인딩, 시크릿을 다룰 때
- 데스크톱 앱(주 프로세스)에서 서버 API를 호출하는 코드를 쓸 때
- Worker에서 Supabase·R2·Resend를 부를 때

## 현재 상태 (2026-12-08 조사)

상태 표기: **[구현]** 데스크톱에서 동작 · **[DB만]** Supabase에 구축됨, 프로그램 연동 없음 · **[미구현]**

- **설계 확정(STEP 10):** 스택은 TypeScript·Hono·Zod·Vitest(ADR-0001), 소스 위치는 계획된 `workers/api/`·`packages/api-contract/`(ADR-0002), 계약은 [docs/backend/openapi.yaml](../../../docs/backend/openapi.yaml)과 [API_CONTRACT.md](../../../docs/backend/API_CONTRACT.md)가 기준이다(아래 `api-conventions.md`보다 우선). DB 접근 등급(U/S/R)은 [DATABASE_ACCESS.md](../../../docs/backend/DATABASE_ACCESS.md).
- **[구현·미배포] Worker 기반(Phase 1·3·4A).** 소스는 [workers/api/](../../../workers/api/README.md), 공통 계약은 [packages/api-contract/](../../../packages/api-contract/README.md), 워크스페이스 계약은 [WORKSPACE_API_CONTRACT.md](../../../docs/backend/WORKSPACE_API_CONTRACT.md). Phase 1 경로 4개, Phase 3 경로 9개, Phase 4A 경로 17개(`workspaces*` 12개, `storage*` 5개) 구현 및 단위·계약 테스트 통과. 원격 배포 및 신규 마이그레이션 적용은 Phase 4D 예정. [references/endpoints.md](references/endpoints.md).
- **[구현·dev 배포] Phase 6A 학습·제출·채점 API (Phase 6A~6D, 6E 통합 2026-12-09):** `workers/api/src/routes/{progress,submissions,grading,announcements}.ts`(+ `services/`·`db/` 같은 이름), 계약 `packages/api-contract/src/learning.ts`와 [LEARNING_SUBMISSION_API_CONTRACT.md](../../../docs/backend/LEARNING_SUBMISSION_API_CONTRACT.md). 요청 스키마는 모두 `strictObject`(모르는 필드는 400)이고, DB 가드 문구는 `db/errors.ts`가 고정 코드로 바꾼다(`Referenced manifest dependencies immutable` → 409 `immutable`). RPC는 마이그레이션 `20261209120000`~`20261209140000`(원격 dev 적용)이다. 교사 제출 목록 `sort`는 `submitted_desc`·`submitted_asc`·`student`·`problem`·`score_desc`·`score_asc`이며 DB가 필터된 **전체 목록**을 정렬하고 정렬 키 커서(`k1`·`t`·`k2`·`k3`·`id`, 최대 2048자)로 페이지를 잇는다. 응답 행은 `isLate`·`feedbackCount`를 준다. Worker 배포는 마이그레이션 적용 **뒤에** 한다(응답 스키마가 새 RPC 열을 요구). 기록: [docs/backend/REMOTE_DEPLOYMENT_PHASE_6E.md](../../../docs/backend/REMOTE_DEPLOYMENT_PHASE_6E.md).
- **[인프라만] 원격.** `classtime-api-dev`는 아직 대시보드 기본 템플릿(`Hello World!`)이다. 배포·secret 등록은 사용자 승인 후 `classtime-deployment` 절차로 한다.
- **[구현] 도구:** `wrangler@4.171.1` 개발 의존성(로그인 전). STEP 7에 임시 Worker로 `wrangler dev` 로컬 실행과 `CLASSTIME_STORAGE` 로컬 R2 put/get을 확인했다(workerd 1.20261203.1). 인증·허용 명령: [../classtime-deployment/references/backend-cli.md](../classtime-deployment/references/backend-cli.md)
- 원격 바인딩 4개(2026-12-08 MCP로 재확인, 변화 없음): [references/worker-state.md](references/worker-state.md). API 규칙만 정해 둠: [references/api-conventions.md](references/api-conventions.md)
- **[DB만] Worker가 할 일을 기다리는 DB.** Supabase 업무 표(워크스페이스·게시·수강·제출·결제·저장소·지원)는 클라이언트 정책이 없고 `service_role`만 쓸 수 있다. 표 주석마다 "trusted backend must …"로 Worker의 책임(권한 확인, 입장 코드 생성·속도 제한, 결제 검증, 예약 게시 시작)을 적어 두었다. `docs/backend/DATABASE_SECURITY.md`
- **간극:** 원격 바인딩은 `SUPABASE_PUBLISHABLE_KEY`(공개 키)뿐이다. 코드는 `SUPABASE_SECRET_KEY`를 `db/privileged.ts`에서만 읽도록 준비되어 있지만 secret은 등록하지 않았다(사용자 승인 필요). 없으면 서버 권한 경로는 503.
- 서버용 RPC(`service_role` 전용): `public.claim_pro_trial`, `public.grant_beta_pro`, `public.fulfill_paid_invoice`, `public.mark_renewal_payment_failed`, `public.verify_live_session`. `docs/backend/DATABASE_FUNCTIONS.md`

## 관련 시스템

- 데스크톱 주 프로세스 → (HTTPS) → Worker → Supabase(PostgREST/Auth, 서버 키), R2(`CLASSTIME_STORAGE`), Resend
- 렌더러는 직접 호출하지 않는다.

## 작업 절차

1. `worker-state.md`의 원격 상태를 MCP GET으로 다시 확인한다.
2. 소스는 `workers/api/`(독립 npm 프로젝트, ADR-0002)다. 새 영역은 `workers/api/src/routes/<영역>.ts`를 만들고 `workers/api/src/app.ts`에 **한 줄만** 등록한다. `workers/api/src/middleware/*`와 `wrangler.jsonc` 바인딩은 Phase 1 소유(로드맵 2.1) — 바꿀 일이 있으면 요청한다.
3. 공식 `wrangler`, `workers-best-practices`를 읽고 그 규칙을 따른다. 로컬 실행은 `workers-development`.
4. `openapi.yaml`이 기준이다. 경로를 구현하면 그 operation의 `x-status`를 `implemented`로 바꾸고 `references/endpoints.md` 표에 추가한다. 계약 테스트(`workers/api/test/contract/`)가 등록 라우트와 `implemented` 목록이 정확히 같은지 검사한다.
5. Supabase 호출 방식(현재 스키마 기준):
   - 카탈로그·자기 프로필·역할 읽기 → 요청자 access token(RLS 적용).
   - 업무 표 쓰기·조회 → JWT 서명·만료 검증 후 `public.verify_live_session(sub, session_id)`로 세션 확인, 검증된 `sub`만 행의 사용자 열(`created_by`, `student_id`, `issued_by` 등)에 넣어 서버 키로 호출. DB 가드 트리거가 그 사용자 ID로 권한(`private.can_edit_workspace` 등)을 다시 검사한다.
   - 서버 secret 키(`SUPABASE_SECRET_KEY`)는 `db/privileged.ts`만 읽는다. 라우트·서비스에서 직접 import하지 않는다(계약 테스트가 막음). 새 저장소 함수는 `DbContext`의 검증된 `actorId`로만 범위를 좁힌다.
   - 가드 트리거 예외(영어)는 사용자용 한국어 오류 코드로 바꾼다.
6. 로컬 테스트(`npx.cmd wrangler dev`, `.dev.vars`, R2는 로컬 에뮬레이션, Supabase는 로컬 스택 `http://127.0.0.1:54321`) 후 배포는 `classtime-deployment` 절차와 사용자 승인으로만 한다.

## 개발 규칙

- 비밀값은 `wrangler secret`/대시보드 secret, 로컬은 `.dev.vars`(git 제외). `vars`에는 공개 값만.
- 코드에서 바인딩 이름은 원격과 같게: `env.CLASSTIME_STORAGE`, `env.RESEND_API_KEY`, `env.SUPABASE_URL`, `env.SUPABASE_PUBLISHABLE_KEY`.
- 입력 검증, 크기 제한, 일관된 오류 형식, `requestId`, 한국어 사용자 메시지.
- 로그에 토큰·학생 이름·코드 본문을 남기지 않는다. 쿼리 문자열에 민감한 값을 넣지 않는다(현재 `redact_query_string: false`).
- 외부 호출에는 타임아웃과 재시도 한도를 둔다. 메일 발송은 재시도 시 idempotency key(`classtime-email`).
- 계정 웹 CORS는 `account-cors.ts`의 정확한 두 Origin(`https://account-dev.class-time.app`, `https://classtime-account-dev.pages.dev`)에만 허용한다. 와일드카드·credentials 금지, API 인증·인가 유지, 데스크톱은 Origin 없이 호출한다. 회귀 검사는 `workers/api/test/unit/account-cors.test.ts`.
- dev 맞춤 도메인 route와 `workers_dev: true`를 함께 유지한다. 실제 연결·배포 상태는 [DEV_EXTERNAL_INTEGRATION_RUNBOOK.md](../../../docs/backend/DEV_EXTERNAL_INTEGRATION_RUNBOOK.md) 및 별도 원격 검증으로 확인한다.

## 금지 사항

- 사용자 요청 없는 `wrangler deploy`, `wrangler secret put`, 바인딩 변경(AGENTS.md)
- Worker 코드·응답·로그에 시크릿 값 출력
- `service_role`/secret 키를 데스크톱 앱이나 응답에 포함
- 서버 키로 조회한 사용자 데이터를 권한 검사 없이 반환하거나, 클라이언트가 보낸 사용자 ID·역할을 행에 그대로 넣기
- 재검증 없이 `docs/backend`의 표·RPC 이름으로 엔드포인트를 만들기(스키마가 바뀌는 중)
- 존재하지 않는 엔드포인트를 앱 코드에서 호출하거나 문서에 사실처럼 기록

## 검증 절차

- 전체: `npm.cmd test --prefix workers/api`(Redocly lint + Vitest `workers`·`contract` 프로젝트), `npm.cmd run typecheck --prefix workers/api`
- 단위: `createApp(overrides)`로 JWKS·PostgREST·Rate Limit를 바꿔 끼운다(`workers/api/test/helpers/`). 원격 Supabase를 부르지 않는다(테스트 바인딩 `SUPABASE_URL=http://supabase.test`).
- 로컬: `node workers/api/scripts/local-supabase-mock.mjs`가 로컬 JWKS·PostgREST와 서명된 테스트 토큰을 만든다. 출력 값을 `workers/api/.dev.vars`에 넣고 `npm.cmd run dev --prefix workers/api` 후 health 200, `/v1/me` 무토큰 401, 토큰 200 확인
- 성능: `npm.cmd run measure:auth --prefix workers/api`(인증 경로), `npm.cmd run bundle --prefix workers/api`(번들 크기, 배포 안 함)
- 바인딩: `wrangler.jsonc`와 `worker-state.md` 표 일치
- DB 사용 전: `node scripts/classtime-skills.cjs docs`, 원격 비교는 `classtime-database`
- 배포 전: `classtime-deployment` 점검표

## 관련 Skills와 문서

- 공식: `wrangler`, `workers-best-practices`, `workers-development`, `cloudflare-app-bootstrap`, `workers-profiling`, `supabase`
- ClassTime: `classtime-auth`, `classtime-storage`, `classtime-email`, `classtime-security`, `classtime-deployment`

## 참조 파일

- `references/worker-state.md`, `references/endpoints.md`, `references/api-conventions.md`
- `workers/api/README.md`, `packages/api-contract/README.md`
- `docs/backend/DATABASE_SECURITY.md`, `docs/backend/DATABASE_FUNCTIONS.md`
- `electron/main.cjs` (`configureOffline`), `electron/ipc-security.cjs`
- `../classtime-architecture/assets/survey.json`

- 개별 수업 게시 기반: snapshot POST의 선택적 `lessonIds`는 전체 공개 수업 UUID 집합이다. 선택 필터는 공개 테스트 R2 hydration/manifest/의존성 생성 이전에 적용한다. 생략은 기존 전체 초안 호환; 빈/중복/미존재/문제 없는 수업 선택은 거부. 교사 UI·선택 복원·실제 통합 검증은 후속이며 기존 수강 기록을 삭제하지 않는다.

- 명시적 선택 스냅샷의 201 응답 `lessonIds`는 봉인에 사용된 UUID 집합(정렬/소문자) 확인용이다. 선택 게시 클라이언트는 누락/불일치 응답에서 게시 포인터를 변경하지 않는다. 기존 전체 초안 생성 및 이력 조회는 필드를 생략한다.

- 게시 포인터 변경의 `expectedSettingsRevision`은 기존 `api.set_publication_state` 행 잠금 및 `p_expected_revision`으로 원자 검사한다. JSON body에 포함해 구버전 strict 서버의 묵시적 무시 방지 및 멱등성 범위에 포함한다. 409 시 포인터 유지, 기존 전체 게시 호환 경로는 별도.

- 현재 게시 수업 복원은 `GET /v1/workspaces/{wsId}/publication/lessons`로 봉인 학생 매니페스트의 UUID만 읽는다. R 권한 검사 후 S 조회는 actor(created_by)/workspace/snapshot/sealed 조건을 모두 적용한다. R2 키·해시·스냅샷 리비전 검증 실패는 502, 포인터 부재만 빈 배열이다. 전체 초안 대체 금지, 원격 적용 검증 및 UI는 후속.

- 비공개 staff API는 검증된 JWT subject와 Worker owner binding 일치 이후 DB service-role-only boolean `api.classroom_owner_matches` true가 필요하다. 기존 role/ownership/live session은 유지한다. mixed storage/announcement read는 DB owner와 Worker 불일치 시 staff fallback을 차단하고 일반 학생의 DB enrollment 검사를 유지한다. 미배포/비정상 RPC 응답은 fail-closed, 요청 간 캐시 금지. 실제 원격 migration/owner/배포 승인 전 배포하지 않는다.

- 비공개 수강 join의 멱등성 캐시는 이전 응답을 권한으로 사용하지 않는다. 동일 본문 replay 시 기존 actor-scoped list RPC로 현재 상태를 다시 조회하며 blocked는 403, withdrawn/rejected는 현재 상태만 반환한다. 재가입 mutation 없음. 읽기 실패/탐색 상한 초과 시 stale 성공 금지. API_CONTRACT 1.11 참고.

- 수강 취소 멱등성 replay도 현재 actor-scoped 수강 상태를 재조회한다. withdrawn만 현재 200; 재참여 등 상태 변경은 409, blocked 403, missing 404. 캐시 hit에서 재취소 mutation 없음. 새 의도는 새 키. 캐시 miss/만료는 기존 DB 정책으로 별도 영구 멱등성 보장 없음.

- F3e 관리자 교사 명단·상세·이메일 증명 만료 조회는 `createMultiTeacherReviewRoutes`의 루프백 검토 계약이다. 기존 단일 운영자, 현재 Auth 세션, DB 추가 인증 검사를 모두 적용한다. 공개 API 마운트와 운영 OpenAPI 승격은 별도 검토를 거친다.


- #201 review-only grading contract: the reviewed teacher submission detail includes gradeRevision and gradeCellOfficial from a single DB snapshot; reviewed manual grade POST requires expectedRevision as a decimal bigint string and maps stale writes to revision_conflict. Keep the existing deployed API unchanged until separately approved promotion. See [promotion gates](../../../docs/backend/MULTI_TEACHER_PROMOTION_GATES.md).

- #201 review-only verified grading single/batch endpoints use the session-scoped revision RPC and durable per-item request identities, not Worker Cache. Review schemas require decimal expectedRevision; stale single requests return revision_conflict and stale batch items return per-item failures. The batch envelope key is validated but not a durable whole-batch receipt. Deployed legacy contracts remain unchanged. DEVFLOW_STOP.

- #201 reviewed single grading-run response adds the exact officialGrade (or null) for the returned run, preserving the existing non-review response. The Editor verifies grade/run identity and captures the revision before execution; see [promotion gates](../../../docs/backend/MULTI_TEACHER_PROMOTION_GATES.md).

- #201 review backup list is owner/session scoped, paginated by workspace-bound timestamp/id, with no storage identifiers and explicit unverified/non-restorable state. Review backup creation remains blocked until full archive support. See [promotion gates](../../../docs/backend/MULTI_TEACHER_PROMOTION_GATES.md). DEVFLOW_STOP.

- #201 review-only backup source capture RPC is internal and service-role only, scoped to the current owner/edit/session. Do not expose source DTO or raw keys through HTTP; verify bytes and build consistent archive provenance before enabling creation. See [promotion gates](../../../docs/backend/MULTI_TEACHER_PROMOTION_GATES.md). DEVFLOW_STOP.

- #201 internal learning-source RPC uses the existing owner/edit/live-session gate and 17 explicitly scoped relations; no HTTP exposure, account credentials or receipt export. Keep backup POST blocked pending object closure, archive provenance and restore validation. See [promotion gates](../../../docs/backend/MULTI_TEACHER_PROMOTION_GATES.md). DEVFLOW_STOP.

- #201 internal backup closure RPC (`review_capture_backup_closure_source`) reuses `review_capture_backup_learning_source`, traverses `storage_object_dependencies` recursively with cycle/workspace-scope/budget guards, and `verifyReviewBackupClosureSource` verifies all R2 stream bytes and SHA-256 digests before any future archive packaging. Keep backup POST blocked. DEVFLOW_STOP.

- Closure capture edge budget is 20,000, distinct object budget 5,000. These are capture ceilings, not a Worker single-request subrequest allowance. Keep internal-only verification and no archive registration until manifest reconciliation, bounded execution and restore gates pass. DEVFLOW_STOP.

- Student manifest reconciliation is internal-only: exact edge inventory plus verified R2 bytes, no external payload or raw diagnostic keys. Keep backup POST blocked until other formats, restore mapping, and bounded archival copy are verified. DEVFLOW_STOP.

- Internal publication verifier checks sealed identity, problem grading revisions, public/private references and edge completeness. Legacy format and missing private pins are rejected; no new route or archival success claim. Review publication producer pin registration separately. DEVFLOW_STOP.

- Isolated publication review calls review_create_publication_snapshot with verified session and separate private IDs. Legacy RPC shape remains unchanged. New RPC checks current edit scope and selected draft revision; all edges and seal succeed or roll back together. No deployment or historical rewrite. DEVFLOW_STOP.

- Student history backup review: preserve each decimal bigint history revision; capture actual draft root, validate history-only manifests and exact dependencies, deduplicate reads for consistent shared roots. Separate workspace-version and grading payload/restore gates remain. CI pending. DEVFLOW_STOP.

- Review version POST is owner-only, accepts label and safe server If-Match; legacy request schema unchanged. Editor review path must not upload a metadata stub. SQL capture/seal checks exact source digest and pins before retention insert. One version per revision; cache replay is not durable; canRestore remains false. CI pending. DEVFLOW_STOP.

- Grading detail backup verifier is internal only. Existing Editor writes detailsObjectId=null; never fabricate an optional file. Review v1 normalized details are tested with synthetic RPC/R2 data, not a deployed producer; preserve hidden visibility and exact duration strings. CI pending. DEVFLOW_STOP.

- Review backup draft identity closure: explicit draft_lessons/draft_problems allowlists in the stable learning source, exact grading revision strings, independent parent/child deletion state and snapshot membership checks. No live permissions or restore mapping generated. CI pending. DEVFLOW_STOP.

- Review learning relation preflight validates all captured relation names, row counts, historical scope and unique keys, including grade-to-run and resubmission cell/order bindings. Account references never grant authority. Typed ID mapping and restore execution remain separate. CI pending. DEVFLOW_STOP.

- Internal restore allocation candidate validates learning relations and closure metadata; no live writes or authority. Account references remain unresolved; numeric submission/grade identities preserve source ordering for future DB allocation. Target DB collision checks, authenticated archive binding and durable replay are required before restore. CI pending. DEVFLOW_STOP.

- Internal starter-only student rewrite returns an allocation plan and separate rewritten root bytes/hashes; not a durable executable restore plan. Historical publication rewrite, complex local student metadata, account resolution, DB reference rewrites and actual restore remain blocked. CI pending. DEVFLOW_STOP.

- Review student structure rewrite uses historical publication permissions, not current draft; preserves local IDs and validates normalized project metadata. Quiz keys bind the local problem ID and need separate handling. Full cross-problem identity checks, publication/DB rewrite and actual restore remain blocked. CI pending. DEVFLOW_STOP.

- Quiz backup rewrite is limited to safe sealed/withheld forms. Existing builder copies quizPrompt before desktop redaction; producer/private answer retention security gate remains open. Preserve legacy quiz ID, reject unsafe sources and never infer teacher answers. CI pending. DEVFLOW_STOP.

- Server quiz publication projection is shared by both route modes and fails closed on incomplete/ambiguous/pre-sealed teacher prompts. Learning hashes match core local-ID digest; assessment removes keys and AI guidance. Private quiz originals are not yet consumed by historical grading. Audit historical public objects before promotion. CI pending. DEVFLOW_STOP.

- Review enrollment lesson metadata and storage download both use the public quiz read gate before 304. Explicit review router injection; default deployment unchanged. Existing account/enrollment authorization remains mandatory. CI pending; production exposure assessment and cached-client behavior remain gated. DEVFLOW_STOP.

- Review external project rewrite derives language and IDE layout from historical public settings, not student claims. Verify inline extra-file bytes against pinned SHA-256/size; preserve raw files and remap opaque references. Build execution safety and actual restore remain separate gates. CI pending. DEVFLOW_STOP.

- Review publication and student root rewrites share one plan. Verify public safety, typed references and per-snapshot local ID uniqueness; retain private quiz materials and map known referenceCode keys. No arbitrary text replacement or R2/DB writes. CI pending, canRestore=false. DEVFLOW_STOP.

- F3f-2a-2b-3g-6: `prepareReviewWorkspaceVersionManifestRewrites` reuses the publication/student plan, validates historical version roots and remaps explicit draft and leaf references, then checks the target manifest. Unknown embedded IDs, institution authority and missing historical identities block. No route, DB writes, account resolution or actual restore. CI pending; DEVFLOW_STOP.

- F3f-2a-2b-3g-7: `prepareReviewGradingDetailManifestRewrites` uses verified private grading detail v1 and the shared restore plan; maps workspace/submission/run and checks the new private object key. Preserve test_ref as an exact historical label, not a test FK; DB-only runs remain valid. No account/DB writes, archive, route or restore. CI pending; DEVFLOW_STOP.

- F3f-2a-2b-3h-1: `prepareReviewRestoreTargetPreflight` is an internal evidence-consumer contract for same-account personal courses. Only a server-owned current DB reader may supply evidence; never client/archive data or JWT roles. Require exact coverage and current actor/source/target scope; no role/grant activation. Synthetic reader only; live SQL and transactional recheck remain blocked. CI pending; DEVFLOW_STOP.

- F3f-2a-2b-3h-2: `api.review_restore_target_evidence` and `readReviewRestoreTargetEvidence` collect current DB evidence only in review; bind verified actor/session, require current owner/edit and personal billing, service_role only. Disposable integration coverage; no client-facing route or restore writes. CI pending; transactional recheck and full preflight composition remain gated. DEVFLOW_STOP.

- F3f-2a-2b-3h-3: target evidence quota fields are exact integer strings; compare with BigInt, mirror current reservation guard (ready/reserved/delete_pending, including expired reservations), free-launch workspace/file limits. No source deletion credit. This is not a reservation or service-wide budget guarantee; CI pending. DEVFLOW_STOP.

- F3f-2a-2b-3i-1: `prepareReviewBackupIntegrityBundle` accepts server-captured closure only, checks learning relations/direct draft refs/all known roots and returns internal exact serialized metadata bytes/hash and verified objects. Never expose this data via HTTP or treat it as archive authenticity or restoration permission. CI pending; DEVFLOW_STOP.

- F3f-2a-2b-3i-2: server-only `createReviewBackupArchive` and `verifyReviewBackupArchive`
  encode and independently inspect the bounded v1 course archive. Feed the inspected
  closure and in-memory reader into the existing review plan with a separate current
  target evidence reader. Never use SHA-256 as provenance or authorization. Keep backup
  POST and restore gated. See [backup recovery](../../../docs/backend/PRIVATE_CLASSROOM_BACKUP_RECOVERY.md). DEVFLOW_STOP.

- F3f-2a-2b-3i-3: `prepareReviewArchiveRestorePreflight` takes a server-owned sealed
  catalog reader and a separate current target evidence reader. Validate the owner,
  session, environment and bound checksum before interpreting archive metadata.
  Legacy catalog rows and client evidence cannot establish provenance. DEVFLOW_STOP.

- 복구 예약 재생은 신뢰된 DB의 기존 ID 할당 순서/계정/아카이브/관계/객체 증적을 사용한다. 다른 계획과 만료·해제된 예약을 거부하고 관계 해시를 재검증한다. 내부 검토 전용, HTTP 노출 및 쓰기 권한 부여 금지. CI 대기. DEVFLOW_STOP.

- 내부 복구 쓰기 의도 RPC는 잠금 아래 현재 계정·카탈로그·대상·용량 및 예약 해시를 대조한다. 기존 작업에는 동일 소유권 토큰을 사용한다. 클라이언트 노출 금지, 실제 쓰기/보상/최종 트랜잭션은 후속 게이트. CI 대기, DEVFLOW_STOP.

- 내부 `stageReviewRestoreObjects`는 봉인 아카이브/예약을 재현하고 각 조건부 PUT 직전 및 전체 읽기 검증 후 DB 증적을 재검사한다. 현재 격리 검토용이며 HTTP/UI/스케줄 연결 및 실제 복구 활성화 금지. 쓰기 종료/보상 및 관계 트랜잭션 미구현. CI 대기, DEVFLOW_STOP.

- 복구 쓰기 종료 검토 RPC는 작업 행 잠금 아래 시도 시작과 만료 동결을 직렬화한다. 내부 서비스 역할 전용, 종료는 기존 작업/토큰/세션/시도와 결합한다. 신규 쓰기/삭제/예약 해제는 별도 게이트. CI 대기, DEVFLOW_STOP.

- 복구 보상 RPC는 정리 토큰을 재발급하지 않고 정확한 부재 키 집합과 현재 충돌/종료 증적을 대조하여 예약을 해제한다. 완료 영수증 재조회는 삭제 허가가 아니다. 최종 트랜잭션과 외부 쓰기 fence, 미확정 정리 복구는 별도 게이트. CI 대기, DEVFLOW_STOP.

- 복구 최종 준비는 고정된 객체 증적, 현재 권한 및 용량, 쓰기 종료를 대조하고 동결한다. private 레지스트리 전환은 공개 RPC가 아니며 후속 전체 관계 트랜잭션에만 포함한다. 현재는 격리 롤백 검증만 제공, 최종 커밋 및 완료 영수증은 별도 게이트. CI 대기, DEVFLOW_STOP.

- 비공개 review_insert_restore_draft는 정확한 계획 해시 및 예약 증적, 고정 열 목록과 대상 범위를 확인하고 기존 가드로 초안 행을 삽입한다. 격리 롤백 검증만 제공하며 역사적 관계 및 최종 완료 영수증은 후속 게이트. CI 대기, DEVFLOW_STOP.

- 복구 초안 리비전은 정상 자식 삽입 증가를 고려하여 초기 리비전을 계산하고 최종값을 확인한다. 게시 복구는 기존 스냅샷 생성·봉인 가드와 offline/join=false/approval=true를 유지한다. 현재와 다른 역사 스냅샷, 과거 봉인/갱신 시각 및 offline pending 수강 복원은 별도 게이트이며 가드 우회 금지. CI 대기, DEVFLOW_STOP.

- 역사적 게시·수강 복원은 비공개 트랜잭션 ID/작업/연산/정확한 전체 행 증적으로만 허용한다. 서비스 역할에 증적 테이블 쓰기 권한을 부여하거나 세션 GUC를 권한으로 사용하지 않는다. 정상 가드 분기 유지, 기존 스냅샷 봉인·FK 및 오프라인/가입 차단/승인 필수, 수강 active 금지. 격리 롤백 전용, CI 대기, DEVFLOW_STOP.

- 학생 역사 복구는 비공개 정확 행 증적과 오프라인/비활성 수강·봉인 스냅샷 범위로 진행/코드 버전/풀이를 삽입한다. 일반 live 가드 및 counted attempt 트리거 유지. 원본에 없는 요청 ID는 새 시도 ID로 대체하고 순서가 가드와 충돌하면 실패한다. 독립 커밋 금지, CI 대기, DEVFLOW_STOP.

- 역사적 제출/채점 복구는 정확한 관계 계획 및 트랜잭션 증적에 한정한다. 제출 순서는 새 identity 순번을 원본 순서로 발급하며 시퀀스를 되감지 않는다. 일반 live/채점 권한 가드 및 배점·FK 유지. 공식 성적·검증 영수증은 후속 단계, 독립 커밋 금지, DEVFLOW_STOP.

- 역사적 공식 성적은 원본 gradeSourceId 순서대로 새 identity ID를 발급하고 정확 행 증적 및 기존 verified_run 점수/통과 일치 가드를 유지한다. 피드백/재제출은 기존 대체 제출 범위 및 제약을 유지한다. 새로운 채점 영수증 발급 금지, 독립 커밋 금지, CI 대기, DEVFLOW_STOP.

- 마감·가시성·공지·워크스페이스 버전 역사 삽입은 정확 행 증적 및 현재 교사/대상 범위를 유지한다. 전체 계획의 관계 테이블별 건수를 양방향 대조하고 임시 증적이 남으면 실패한다. 최종 현재 권한 및 영수증 전 독립 커밋 금지, CI 대기, DEVFLOW_STOP.

- Review-only final restore authority helper rechecks live owner/edit/session/account and sealed archive/plan/object/quota evidence under transaction locks. No reusable permit, no standalone commit, no HTTP exposure. Fresh Worker JWT and R2 byte verification and final durable receipt/concurrency gates remain. CI pending. DEVFLOW_STOP.

- Review-only private historical finalizer composes final authority, registry, all relation inserts and durable receipt in one DB transaction. Exact replay rechecks source/target authorization and session; no new writes or public RPC. Original publication time is receipt evidence, not a live-row override. Actual concurrency, Worker JWT/R2 and receipt-only recovery remain gated; isolated CI pending. DEVFLOW_STOP.

- Review-only historical restore receipt lookup is service-role RPC with strict DB repository parsing. Verified actor/session and current source/target scope plus exact job/environment/backup/billing binding are required. Missing never authorizes a write; no plan, token, R2 or history disclosure. No public route or promotion; CI pending. DEVFLOW_STOP.

- Review-only historical restore execution RPC is service-role only and delegates to the private atomic finalizer after exact scope/plan/evidence checks. Known authority errors roll back nested writes and map to statuses; unknown errors propagate. Repository disables automatic write retries and validates the completion receipt. No HTTP exposure; fresh JWT/R2 verification and race gates remain. CI pending; DEVFLOW_STOP.

- Review-only prepared-to-commit Worker boundary re-verifies the signed access token, exact actor/session, strict expiry and live session before receipt lookup and after fresh physical object reads. Existing receipt returns without R2. The RPC still enforces final DB authority; no public route or automatic write retry. Orchestration/restart and race gates remain; CI pending. DEVFLOW_STOP.

- Review-only historical restore orchestration connects verified identity, receipt lookup, reservation, staging, freeze/prepare and final verified commit. Completed replay does not read R2. Only unclaimed existing holds may resume at this entry; claimed/frozen/expired/released holds fail closed. Never automatically retry ambiguous writes or replace/compensate a job. Entry read is not a lock; concurrency and restart gates remain. CI pending; DEVFLOW_STOP.

- Explicit review-only prepared restart reads service-role-only scoped live frozen evidence, reconstructs the exact held plan, checks two snapshots and final JWT/R2/SQL authority. Existing receipt first. No new claims, reservation, prepare, PUT, expiry extension or cleanup. Ordinary start still rejects claimed/frozen jobs. Unsettled writes remain quarantined; actual races remain gated. CI pending; DEVFLOW_STOP.

- Disposable historical restore concurrency candidate uses two bounded rendezvous gates immediately before real reservation/commit RPCs. Competing allocation candidates for one job must yield one hold and one conflict; independent prepared restarts must produce the same receipt and one target/charge. Do not replace real SQL with mocks or loosen exact counts. CI pending; full ordinary-start, cleanup/policy races remain. DEVFLOW_STOP.

- Review-only commit/compensation race tests overlap real live and expired prepared-job RPCs. Live commit wins with cleanup ineligible and no R2 access. Expired commit must conflict both at concurrent claim and while cleanup owns the job before DELETE; no partial rows/receipt. Preserve exact charge/count assertions and completed replay. Test-only transport gates, not proof of DB lock ordering. CI pending; DEVFLOW_STOP.

- Fresh ordinary-start concurrency candidate overlaps two complete Worker restore calls at distinct reservation payloads, requiring one success and one conflict, exact charge and no losing target. Pre-execution expiry candidate expires a frozen hold only after all final byte reads; actual commit and restart must fail closed, no partial rows. No production changes; CI pending. Existing shared-reservation starts, expiry during DB lock wait and policy races remain. DEVFLOW_STOP.

- Shared unclaimed reservation ordinary-start candidate tests actual overlapping conditional PUTs and single durable receipt/release/charge. Lock-wait expiry candidate uses an independent disposable psql transaction and observes pg_locks/pg_blocking_pids before and after the hold deadline; final execution must fail closed on rollback/release. Test-only deadline reset, never extend a production hold. CI pending; authority/policy gates remain. DEVFLOW_STOP.

- Final authority boundary candidate changes disposable session, teacher approval, storage policy or backup retention only after final Worker JWT/R2 checks and before real execution RPC. Expect denial/quota and no partial rows/receipt, no automatic retry. Restore fixture policy in finally. CI pending; pre-RPC changes are not proof of all intra-transaction policy races. DEVFLOW_STOP.

- Final restore free-launch policy fence candidate pins both seeded free_launch_mode and free_open_launch rows using FOR SHARE after namespace/account/hold locks, including inactive rows; missing rows conflict. Independent disposable sessions must prove validator-first NOWAIT rejection and writer-first real RPC wait followed by fresh quota denial. CI pending. Paid entitlement inputs and all administrator lock orders remain promotion gates; DEVFLOW_STOP.

- #330 all five workflows passed; STEP 16-6 review-only 12/12 tracked gates complete. STEP 16-7 starts with real recapture of committed target, exact scoped typed row multiset comparisons across the complete restore plan, receipt history for intentional regenerated timestamps and original closure unchanged. CI pending; promotion and paid entitlement writer gates remain. DEVFLOW_STOP.

- #331 passed all four triggered workflows; first-generation persisted round-trip verified. Second-generation candidate must use actual rebackup writer and new sealed archive, distinct ID/byte plan, real orchestration, same scoped typed multiset checks, no activation/join codes, receipt replay and exact usage delta. CI pending; access/use and promotion remain. DEVFLOW_STOP.

- #332 all four triggered workflows passed. Both restored generations now have a read/access candidate through existing isolated HTTP routes: mapped gradebook, historical snapshot/official grade/feedback and own student history; pending lesson denied; uninvited teacher/student staff and cross-generation scopes denied. CI pending; actual writes/reactivation and promotion remain. DEVFLOW_STOP.

- #333 all four triggered workflows passed. Restored write candidate edits only second-generation lesson and appends historical manual grade through actual reviewed HTTP routes with optimistic revisions, idempotency, denied actors/scope, unchanged historical snapshot and restore receipt, previous grades preserved and student-safe reads. CI pending; explicit reactivation/learning continuation remain. DEVFLOW_STOP.

- #334 passed all four triggered workflows. Explicit restored learning continuation candidate requires owner republish of the existing snapshot, separate enrollment approval, visibility/deadline changes and real student progress/submission HTTP writes, checks denial before authorization, stale progress revision and submit replay, historical scoring and preserved grades. CI pending; no production activation. DEVFLOW_STOP.

- #335 all four triggered workflows passed; STEP 16-7 review-only 10/10 tracked gates complete. STEP 16-8 encrypted source fault candidate uses full orchestration and actual DB scope/seal checks; ten failed source/key/stream cases must produce no target HEAD/PUT/write reservation/finalization or DB state/usage delta. CI pending; internal transport exceptions not public HTTP contract. DEVFLOW_STOP.

- #336 passed all four triggered workflows. Scope/catalog candidate adds 12 actual DB authorization cases through ordinary and prepared restart plus 20 mutated real seal responses, asserting no target IO, reservation or commit; valid receipt replay stays storage-free. CI pending; no claim of security against a compromised privileged DB. DEVFLOW_STOP.

- #337 all four triggered workflows passed. Prepared payload tampering candidate adds eight physical GET faults before execution and twelve actual SQL execution-body conflict cases after verified reconstruction, including recomputed forged digest. Full hold/attempt/state unchanged; existing successful same-job restart checks recovery. CI pending. DEVFLOW_STOP.

- #338 passed four triggered workflows. DB transport candidate tests nine frozen-job transport failures with exact read retry/write no-retry boundaries, independent SQL proof of lost-response successful commit, and completed receipt transient retry without storage/extra RPC. CI pending; transport injection only, no hosted outage. DEVFLOW_STOP.

- #339 passed four triggered workflows. R2 partial-write candidate exercises six ordinary restore failures, exact PUT attempt state and absent prepare/execute/receipt, blocks ordinary/prepared retry and retains uncertain holds after expiry. Settled partial cleanup uses real compensator; uncertain fixture deletion is test-only teardown. CI pending. DEVFLOW_STOP.

- #340 passed four triggered workflows after test type fixes. Cleanup transport candidate verifies lost reservation reply reuses exact allocation; lost claim, unsent finish and committed lost finish each preserve appropriate durable state without automatic write retry. Actual SQL rejects forged absence evidence/token/environment. CI pending. DEVFLOW_STOP.

- Resource-limit candidate uses exact ten objects/12M payload/10M leaf and UTF-8 12M metadata boundaries, +1 rejection before storage, archive encoder/decoder caps. Existing limits unchanged; predecessor #341 Worker/DB/runtime pass, Windows shard pending at preparation. CI required; DEVFLOW_STOP.

- Final archive security regression candidate checks effective grants across tracked RPC overloads, private archive table privileges, exact owner catalog projection and disabled public archive restore paths. Internal receipt replay stays storage-free; CI pending. DEVFLOW_STOP, canRestore=false.

- #343 passed all four workflows, completing tracked STEP 16-8 isolated tests. Follow-up staged-object HTTP isolation candidate retains 404 before registry transfer for all three roles. Hosted writer inventory/fencing and uncertain operation policy remain open. CI pending; DEVFLOW_STOP.

- #344 passed 4/4. Review-only same-account registry insert identity guard candidate uses the existing billing lock and idempotency conflict; no hosted migration. Active and expired claimed hold tests plus independent rollback reservation. CI pending; DEVFLOW_STOP.

- Global review registry identity fence candidate: cross-account conflicts denied, busy namespace maps to existing idempotency conflict (including unrelated inserts); no waiting on namespace lock while caller may hold billing/entity locks. CI pending; DEVFLOW_STOP.

- #346 first run 4/5, snapshot POST 409 instead of 201. Parallel manifest reservations can self-conflict under exclusive ordinary try-lock; shared try-lock correction preserves Promise.all and existing success assertion. CI pending.

- #346 corrected head passed 5/5. Follow-up registry-first commit/rollback race uses real PostgREST restore allocation and observed PostgreSQL lock wait, with disposable cleanup only. CI pending; DEVFLOW_STOP.

- #347 passed 4/4. Review-only lesson/problem identity guard candidate denies held UUID collision without a caller-controlled bypass. Other entities and physical R2 fencing remain open. CI pending.

- Draft child identity guard candidate extends shared try-lock fence to project nodes/tests/libraries. Rollback SQL regression and normal edit assertions added. #348 5/5; new CI pending. DEVFLOW_STOP.

- Publication/enrollment UUID guard candidate extends review-only shared namespace fence; full lifecycle and restore regression required. #349 5/5; new CI pending; DEVFLOW_STOP.

- Learning UUID guard candidate includes student versions, attempts and submissions; existing positive learner and restore lifecycle assertions retained, rollback conflict regression added. #350 5/5; new CI pending. DEVFLOW_STOP.

- Grading/feedback/resubmission UUID fence candidate adds rollback collision assertions and preserves official grades. #351 5/5. CI SDK fallback keeps exact version and SRI; fallback path itself unverified. New CI pending; DEVFLOW_STOP.

- Classroom announcement/workspace version identity fence candidate adds rollback collision tests, independent notice and preserved history. #352 5/5; new CI pending; DEVFLOW_STOP.

- Workspace restore INSERT permit candidate is issued only inside validated draft helper; exact row consumed by trigger in same transaction. Isolated rollback fixture and privileges tested by pending CI; #353 5/5. DEVFLOW_STOP.


- #354 (65ad793) passed all five workflows. Application account identity candidate applies the existing review shared try UUID guard to profiles, billing_accounts and organizations INSERT and changed-ID UPDATE. Rollback fixture rejects held IDs and checks ordinary profile edits and unchanged account/hold/usage/inventory evidence. Profile creation is also invoked by Auth signup; contention can fail closed and requires lifecycle regression. Auth users/sessions themselves remain unfenced; provider compatibility, request IDs, higher isolation and physical R2 remain open. Local execution and skills sync not run; CI pending. DEVFLOW_STOP; canRestore=false.


- #355 (c5a2f89) passed all five workflows. Auth boundary candidate tests real disposable Admin create-user under exclusive restore namespace contention (expected fail closed via profile trigger and no partial auth user), existing password login during contention, same-email account creation after release, profile/student role creation, password login, refresh and local logout. Do not modify provider-managed auth.users/auth.sessions in this patch. Session UUID exclusion remains uncertified: final evidence recheck alone cannot serialize an unfenced session writer. Hosted compatibility, supported mitigation or explicit risk/availability policy, public signup variants, higher isolation, request IDs and physical R2 remain gates. See https://supabase.com/docs/guides/auth/managing-user-data and https://supabase.com/kb/troubleshooting/database-error-saving-new-user-RU_EwB. Local execution and skills sync not run; CI pending. DEVFLOW_STOP; canRestore=false.


- #356 (19e4097) passed all four triggered workflows, including disposable Auth lifecycle during restore contention. Session collision evidence candidate checks an existing other-user session UUID, rejects the authorizing session UUID as invalid input, and observes a synthetic session insertion after an earlier available result in a rollback fixture. No provider-managed trigger or hosted Auth changes. Evidence detects already-visible collisions but does not serialize provider session allocation with final restore; this remains a promotion blocker until an approved supported mitigation or namespace policy is certified. Local execution and skills sync not run; CI pending. DEVFLOW_STOP; canRestore=false.


- #357 corrected head 9a159d6 passed all four triggered workflows. Isolation fence candidate requires READ COMMITTED at the three shared namespace guard paths and nine exclusive restore namespace lock sites. Reject transaction-wide snapshots before lock acquisition; retain unchanged-ID update early return. Rollback tests exercise REPEATABLE READ and SERIALIZABLE rejection of independent registry/lesson/workspace creation and reservation/claim, preserving hold/usage/inventory. Existing READ COMMITTED lifecycle remains required. This is not a proof of every mutation path or provider session/R2 serialization; request IDs, higher-isolation availability impact, stale-snapshot interleaving and remaining promotion gates require separate review. Local execution and skills sync not run; CI pending. DEVFLOW_STOP; canRestore=false.


- #358 (1ffe62f) passed all five workflows. Stale snapshot regression candidate establishes REPEATABLE READ and SERIALIZABLE snapshots before separate real PostgREST hold allocation commits; observes backend_xmin, verifies stale invisibility and available shared namespace lock, requires exact conflict on registry and lesson UUID writes, and verifies held state/usage/inventory after rollback and fixture teardown. No SQL changes. This does not certify every writer, provider-managed session allocation or physical R2 concurrency. Local execution and skills sync not run; CI pending. DEVFLOW_STOP; canRestore=false.
