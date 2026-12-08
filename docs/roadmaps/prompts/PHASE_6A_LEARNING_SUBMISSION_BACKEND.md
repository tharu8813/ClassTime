# Phase 6A — 온라인 학습·제출·채점 백엔드

당신은 **Phase 6A(백엔드)** 담당이다. 목표: 온라인 수강 학생의 학습 진도·정답 확인 시도·공식 제출과 교사의 제출 목록/상세 열람·채점 실행·공식 성적·피드백·재제출 요청·성적표·공지사항을 처리하는 Supabase 마이그레이션(M-06A/B/C), R2 스코프 확장, Cloudflare Worker API 20개를 구현한다.

## 먼저 읽을 것
1. `AGENTS.md`, `docs/roadmaps/PHASE_6_DEVELOPMENT_PLAN.md`
2. `docs/backend/LEARNING_SUBMISSION_API_CONTRACT.md` (필수 API·매니페스트 JSON 계약)
3. `docs/backend/PHASE_6_DATABASE_STORAGE_PLAN.md` (DB RPC·R2 스코프·플랜 게이트 계획)
4. `docs/backend/ONLINE_GRADING_ARCHITECTURE.md`, `docs/backend/STORAGE_ARCHITECTURE.md`, `docs/backend/openapi.yaml`
5. Skills: `classtime-database`, `classtime-backend`, `classtime-storage`, `classtime-grading`, `classtime-license`, `classtime-security`

## 담당 범위 (이 밖의 파일 수정 금지)
- `supabase/migrations/` (M-06A `classtime_storage_phase6_scope_rpcs.sql`, M-06B `classtime_learning_submission_rpcs.sql`, M-06C `classtime_grading_gradebook_rpcs.sql` 새 파일만 추가, 기존 마이그레이션 수정 금지)
- `supabase/tests/` (Phase 6 RPC·격리·멱등·마감·hidden 테스트 필터링 SQL 회귀 테스트 추가)
- `workers/api/src/routes/{progress,submissions,grading,announcements}.ts`, `workers/api/src/services/{progress,submissions,grading,announcements}.ts`, `workers/api/src/db/{progress,submissions,grading,announcements}.ts`
- `workers/api/src/routes/storage.ts` (`ALLOWED_PURPOSES`에 `student_draft`, `student_version`, `submission`, `grading` 추가 및 scope 필드 처리)
- `workers/api/src/storage/keys.ts` (`grading` 키 접두사를 `grading/{submissionId}/{gradingRunId}/private/{oid}`로 DB CHECK와 일치)
- `workers/api/src/db/storage.ts`, `workers/api/src/db/errors.ts` (가드 예외 매핑 추가만)
- `workers/api/src/app.ts` (신규 라우트 등록 줄만 추가)
- `workers/api/test/**`, `packages/api-contract/**`
- `docs/backend/openapi.yaml` (20개 경로 및 Storage scope 추가, 구현 경로 `x-status: implemented`), `docs/backend/API_CONTRACT.md`, `docs/backend/STORAGE_ARCHITECTURE.md` (`grading` 키 접두사 정렬)

## 핵심 구현 요구사항
1. **R2 스코프·키 정렬 및 중복 생략 격리 (M-06A)**:
   - `private.can_access_storage_scope`, `api.reserve_storage_object`, `api.complete_storage_object`, `api.get_storage_object_for_actor`를 확장해 학생(`student_draft`, `student_version`, `submission`)과 채점자(`grading` 쓰기/읽기 및 학생 제출물 읽기)를 지원한다.
   - **보안 필수**: `student_draft`·`student_version`의 SHA-256 중복 생략(`already_stored`)은 반드시 동일 `(enrollment_id, problem_id)` 경로 접두사 내로 제한하고, `submission` 매니페스트는 중복 생략을 끈다(타 학생 객체 교차 참조 방지).
   - 학생 업로드 용량은 `enrollments -> workspaces.billing_account_id`에서 차감한다.
   - `workers/api/src/storage/keys.ts`의 `grading` 키 접두사를 DB CHECK(`grading/{submissionId}/{gradingRunId}/private/{oid}`)와 일치시킨다.
2. **학생 학습·시도·제출 RPC 및 API (M-06B)**:
   - `GET/PUT /v1/enrollments/{enrollmentId}/progress`, `GET/PUT .../progress/{problemId}` (`If-Match` 낙관적 동시성, 409 시 서버 최신 `draftRevision`/`draftObjectId`/`updatedAt` 반환, `student_history_days > 0` 플랜 시 `student_code_versions` 선택 기록).
   - `POST /v1/enrollments/{enrollmentId}/attempts` (`Idempotency-Key`, `student_progress` 자동 초기화/갱신 후 `(enrollment_id, request_id)` 멱등 삽입, 잔여 횟수 반환).
   - `POST /v1/enrollments/{enrollmentId}/submissions` (`Idempotency-Key`, `storage_object_dependencies` 원자 등록 후 `submissions` 삽입, 마감/재제출 요청/가시성 자동 검증).
   - `GET /v1/enrollments/{enrollmentId}/submissions` 및 `GET .../submissions/{submissionId}`: `grading_test_results.visibility = 'hidden'` 완전 제외, 공식 성적·피드백·재제출 요청 포함.
3. **교사 제출 관리·채점·성적표·공지 (M-06C)**:
   - `GET /v1/workspaces/{wsId}/submissions` (문제/학생/상태 필터·검색·정렬·커서), `GET .../submissions/{submissionId}`, `GET .../manifest`.
   - `POST .../grading-runs` (`source='teacher_local'`, `recordAsOfficialGrade: true` 시 `grades(verified_run)` 단일 트랜잭션 기록) 및 `POST /v1/workspaces/{wsId}/grading-runs:batch` (최대 25건).
   - `POST .../grades` (`source='manual'`, `reason` 필수), `POST .../feedback`, `POST/DELETE .../resubmission-requests`, `GET /v1/workspaces/{wsId}/gradebook`.
   - `GET/POST/DELETE /v1/workspaces/{wsId}/publication/announcements`.
4. **신규 테이블/유료 인프라 금지**: 기존 45개 마이그레이션의 테이블·트리거·뷰만 재사용하며, 서버에서 학생 코드를 실행하지 않는다.

## 금지 사항
- 데스크톱(`electron/`, `src/`, `core/`) 파일 수정 금지
- 원격 Supabase 마이그레이션 적용, 원격 Worker 배포, Secret 원문 출력/커밋 금지 (원격 dev 적용은 Phase 6E에서 수행)

## 검증 및 보고
- `npm test --prefix workers/api` (신규 단위·통합·계약·보안 테스트 포함)
- `npm.cmd run agent:check` 및 `node scripts/classtime-skills.cjs sync`
- 완료 보고는 `AGENTS.md` 10장 형식(한국어)으로 작성.
