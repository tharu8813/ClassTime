# Phase 5A — 온라인 게시·입장 코드·수강 백엔드

당신은 **Phase 5A(백엔드)** 담당이다. 목표: 교사가 클라우드 초안을 불변 스냅샷으로 게시하고, 6자리 입장 코드를 발급하며, 학생이 입장 코드로 참여해 비공개 자료가 제외된 수업을 내려받을 수 있도록 Supabase 마이그레이션(M-04, M-05)과 Cloudflare Worker API를 구현한다.

## 먼저 읽을 것
1. `AGENTS.md`, `docs/roadmaps/PHASE_5_DEVELOPMENT_PLAN.md`
2. `docs/backend/PUBLICATION_ENROLLMENT_API_CONTRACT.md` (필수 API 계약)
3. `docs/backend/STORAGE_ARCHITECTURE.md`, `docs/backend/openapi.yaml`
4. Skills: `classtime-workspace`, `classtime-database`, `classtime-backend`, `classtime-security`

## 담당 범위 (이 밖의 파일 수정 금지)
- `supabase/migrations/` (M-04 `join_code_attempt_guards` + `api.join_publication`, M-05 게시·스냅샷·수강 RPC 및 `api.get_storage_object_for_actor` 읽기 권한 확장 새 파일)
- `supabase/tests/` (격리·권한 상승·매니페스트 비공개 차단 회귀 SQL)
- `workers/api/src/storage/keys.ts` (`publication_student`/`publication_private` 접두사를 `published/`로 DB CHECK와 일치)
- `workers/api/src/routes/storage.ts` (`GET /v1/storage/objects/{objectId}`에 활성 수강생 `publication_student`·`workspace_file`·`library` 읽기 권한 추가, 비공개 차단)
- `workers/api/src/routes/{publications,enrollments}.ts`, `workers/api/src/services/{publications,enrollments}.ts`, `workers/api/src/db/{publications,enrollments}.ts`
- `workers/api/src/db/errors.ts` (가드 예외 매핑 추가만)
- `workers/api/src/app.ts` (라우트 등록 2줄 추가만)
- `workers/api/src/deps.ts`, `workers/api/src/middleware/rate-limit.ts` (`RATE_LIMIT_JOIN` 10 req/60s 지원 추가)
- `workers/api/wrangler.jsonc` (`RATE_LIMIT_JOIN` 10 req/60s 바인딩 추가)
- `workers/api/src/env.d.ts` (`JOIN_CODE_HMAC_SECRET?: string` 선언 추가)
- `packages/api-contract/**`, `docs/backend/openapi.yaml` (구현 경로 `x-status: implemented`), `docs/backend/STORAGE_ARCHITECTURE.md` (`publications/`→`published/` 정렬), `workers/api/test/**` (`workers/api/test/unit/storage-keys.test.ts` 포함)

## 핵심 구현 요구사항
1. **R2 키 정렬**: `workers/api/src/storage/keys.ts`, `workers/api/test/unit/storage-keys.test.ts`, `docs/backend/STORAGE_ARCHITECTURE.md`에서 `publication_student` → `published/{ws}/{snap}/student/{oid}`, `publication_private` → `published/{ws}/{snap}/private/{oid}`로 정렬.
2. **스냅샷 생성·봉인**: `POST /v1/workspaces/{wsId}/snapshots` 시 학생 매니페스트(`publication_student`)에 `problem_private_materials`, `referenceCode`, `is_hidden=true` 테스트, `assessment` 모드 테스트가 절대 포함되지 않도록 검증·필터링하고 `publication_private`와 분리 저장한다.
3. **입장 코드(HMAC-SHA256)**: `crypto.getRandomValues`로 6자리 숫자 생성, `JOIN_CODE_HMAC_SECRET`으로 HMAC-SHA256 계산, 원문은 발급 응답(`201`)에서 1회만 반환. 충돌 시 최대 5회 재시도.
4. **무차별 대입 방지 및 오류 통일**: `RATE_LIMIT_JOIN`(10회/60초) + DB 연속 10회 실패 1시간 잠금(`429`). 틀린 코드·없는 코드·만료/폐기 코드·비게시 상태 모두 동일한 `404 not_found` 반환.
5. **중복 참여·정원·플랜 제한**: `active`/`pending` 중복 참여 시 기존 행 `200` 반환, `blocked` 시 `403`, 정원/게시 한도 초과 시 `422 limit_exceeded`, 예약 게시 플랜 미달 시 `403 plan_required`.

## 금지 사항
- 데스크톱(`electron/`, `src/`, `core/`) 파일 수정 금지
- 원격 Supabase 마이그레이션 적용, 원격 Worker 배포, Secret 원문 출력/커밋 금지 (원격 dev 적용은 Phase 5D에서 수행)
- `JOIN_CODE_HMAC_SECRET` 값을 테스트 픽스처 외 실제 환경 값으로 하드코딩 금지

## 검증 및 보고
- `npm test --prefix workers/api` (신규 단위·통합·계약 테스트 포함)
- `npm run lint:openapi` 또는 Redocly lint (있을 경우)
- `npm.cmd run agent:check` 및 `node scripts/classtime-skills.cjs sync`
- 완료 보고는 `AGENTS.md` 10장 형식(한국어)으로 작성.
