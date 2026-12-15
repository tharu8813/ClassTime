# ClassTime 2.0 온라인 게시·입장 코드·수강 API 계약 (Phase 5)

> 상태: **설계 확정** (2026-12-09) · 기계 판독 계약: [openapi.yaml](openapi.yaml) · 공통 규격: [API_CONTRACT.md](API_CONTRACT.md) · 저장소 계약: [STORAGE_ARCHITECTURE.md](STORAGE_ARCHITECTURE.md)
> 대상: Phase 5A(백엔드 API·DB·R2), Phase 5B(교사 Editor 게시 UI), Phase 5C(학생 Student 수강 UI), Phase 5D(통합·E2E)

이 문서는 Phase 5A·5B·5C가 병렬로 개발할 수 있도록 온라인 게시, 스냅샷 봉인, 입장 코드, 수강 신청/승인, 학생 수업 다운로드 API 계약을 고정한다.

---

## 1. 엔드포인트 및 HTTP 메서드 (16개)

모든 경로는 `/v1/...`이며 `Authorization: Bearer <access token>` 및 `verify_live_session`이 필수다.

### 1.1 교사 게시·스냅샷·입장 코드·수강생 관리 (12개)

| 메서드·경로 | 목적 | 필요 권한 | 주요 헤더 | 응답 |
|---|---|---|---|---|
| `POST /v1/workspaces/{wsId}/snapshots` | 현재 초안에서 불변 게시 스냅샷 생성·봉인 | 편집(`owner`/`edit`) | `If-Match`, `Idempotency-Key` | `201 PublicationSnapshot` |
| `GET /v1/workspaces/{wsId}/snapshots` | 게시 스냅샷 버전 목록 | 읽기(`owner`/`edit`/`grade`) | `Authorization` | `200 PublicationSnapshotPage` |
| `GET /v1/workspaces/{wsId}/publication` | 현재 게시 상태·스냅샷·활성 코드 메타·학생 수 요약 | 읽기(`owner`/`edit`/`grade`) | `Authorization` | `200 PublicationDetail` + `ETag` |
| `PATCH /v1/workspaces/{wsId}/publication` | 승인 필요·참여 허용·예약 시각 변경 | 편집(`owner`/`edit`) | `If-Match` | `200 PublicationDetail` + `ETag` |
| `POST /v1/workspaces/{wsId}/publication:publish` | 지정 스냅샷으로 게시(`published`/`scheduled`) | 편집(`owner`/`edit`) | `Idempotency-Key` | `200 PublicationDetail` + `ETag` |
| `POST /v1/workspaces/{wsId}/publication:unpublish` | 게시 종료(`offline`) | 편집(`owner`/`edit`) | `Idempotency-Key` | `200 PublicationDetail` + `ETag` |
| `POST /v1/workspaces/{wsId}/publication/join-codes` | 6자리 숫자 입장 코드 발급(원문 1회 반환, 기존 코드 선택적 폐기) | 편집(`owner`/`edit`) | `Idempotency-Key` | `201 JoinCodeIssued` |
| `DELETE /v1/workspaces/{wsId}/publication/join-codes/{joinCodeId}` | 입장 코드 즉시 폐기(`revoked_at`) | 편집(`owner`/`edit`) | `Authorization` | `200 JoinCodeRevoked` |
| `GET /v1/workspaces/{wsId}/enrollments` | 수강생·승인 대기 목록(표시 이름·상태만, 이메일 미노출) | 채점(`owner`/`edit`/`grade`) | `Authorization` | `200 WorkspaceEnrollmentPage` |
| `PATCH /v1/workspaces/{wsId}/enrollments/{enrollmentId}` | 수강 상태 변경(`active` 승인, `rejected` 거절, `blocked` 차단) | 편집(`owner`/`edit`) | `If-Match`(선택) | `200 WorkspaceEnrollment` |
| `PUT /v1/workspaces/{wsId}/enrollments/{enrollmentId}/visibility/{problemId}` | 학생별 문제 공개/숨김 설정 | 편집(`owner`/`edit`) | `Authorization` | `200 ProblemVisibility` |
| `PUT /v1/workspaces/{wsId}/publication/deadlines/{problemId}` | 문제별 마감 시각 설정/해제 | 편집(`owner`/`edit`) | `Authorization` | `200 ProblemDeadline` |

### 1.2 학생 참여·수강·수업 다운로드 (4개)

| 메서드·경로 | 목적 | 필요 권한 | 주요 헤더 | 응답 |
|---|---|---|---|---|
| `POST /v1/enrollments:join` | 6자리 입장 코드로 수업 참여 | 학생(`student`) | `Idempotency-Key` | `200/201 Enrollment` |
| `GET /v1/enrollments` | 내 수강 목록(게시 상태·최신 `snapshotId`/`versionNumber`·`isLive` 포함) | 학생(`student`) | `Authorization` | `200 EnrollmentPage` |
| `POST /v1/enrollments/{enrollmentId}:withdraw` | 수강 취소(`withdrawn`) | 본인 학생(`student`) | `Idempotency-Key` | `200 Enrollment` |
| `GET /v1/enrollments/{enrollmentId}/lesson` | 활성 수강생용 게시 수업 매니페스트 및 공개 문제/마감 정보 | 본인 활성 학생(`active`) | `If-None-Match`(선택) | `200 StudentLesson` |

> **참고**: `POST /v1/workspaces/{wsId}/publication/announcements` 등 수업 공지 API는 `API_CONTRACT.md` 2.5 기준 Phase 6 범위이므로 Phase 5 필수 계약에 포함하지 않는다.

---

## 2. R2 객체 키 정렬 및 스냅샷 매니페스트 분리

### 2.1 DB CHECK 제약과의 키 접두사 정렬 (중요)

`supabase/migrations/20261207150002_classtime_publication_enrollment_schema.sql`의 `public.publication_snapshots` CHECK 제약은 다음 접두사를 강제한다:
- `student_manifest_key`: `published/{workspace_id}/{snapshot_id}/student/...`
- `private_manifest_key`: `published/{workspace_id}/{snapshot_id}/private/...`

기존 `workers/api/src/storage/keys.ts`, `workers/api/test/unit/storage-keys.test.ts`, 그리고 `docs/backend/STORAGE_ARCHITECTURE.md`에 `publications/{ws}/{snap}/...`로 표기된 부분을 Phase 5A에서 **`published/{ws}/{snap}/student/{oid}`** 및 **`published/{ws}/{snap}/private/{oid}`**로 반드시 정렬한다.

### 2.2 학생 매니페스트 vs 교사 비공개 매니페스트

스냅샷 생성(`POST /v1/workspaces/{wsId}/snapshots`) 시 서버(Worker)는 DB 초안(`workspaces`, `lessons`, `problems`, `problem_project_nodes`, `problem_tests`, `problem_private_materials`, `workspace_libraries`, `problem_libraries`)을 읽어 두 개의 매니페스트를 R2에 업로드하고 `public.publication_snapshots`를 생성·봉인(`sealed_at`)한다.

1. **학생 매니페스트 (`publication_student`)**:
   - `format: 'classtime.manifest'`, `version: 1`, `kind: 'publication_student'`
   - 포함 항목: 워크스페이스/수업/문제 메타데이터, 문제 설명, `language`, `problemType`, `assessmentMode`, `points`, `attemptLimit`, `exhaustionAction`, 공개 파일 참조(`workspace_file`, `library` `objectId`), **공개 테스트(`is_hidden = false` 및 `assessmentMode !== 'assessment'`)** 메타/참조.
   - **절대 제외 항목 (서버 강제 검증)**:
     - `problem_private_materials` (교사 메모, `reference_code`, 비공개 채점 설정)
     - `is_hidden = true` 테스트케이스 (`officialOnly`)
     - `assessment` 모드 문제의 로컬 테스트 전체
     - `private_material`, `test`, `publication_private` 목적의 `objectId`/키
2. **비공개 매니페스트 (`publication_private`)**:
   - `format: 'classtime.manifest'`, `version: 1`, `kind: 'publication_private'`
   - 포함 항목: `problem_private_materials`, `referenceCode`, `officialOnly` 테스트 참조, 교사 채점용 전체 스냅샷 정보.
   - **학생 접근 차단**: `GET /v1/storage/objects/{objectId}` 및 모든 학생 경로에서 `publication_private`, `private_material`, `test`는 교사 편집/채점 권한이 없으면 `404 not_found` 또는 `403 forbidden`으로 차단한다.

### 2.3 학생의 게시본 파일 다운로드 권한 (`GET /v1/storage/objects/{objectId}`)

Phase 4A의 `GET /v1/storage/objects/{objectId}`는 교사 편집/채점 권한만 검사한다. Phase 5A에서는 다음 읽기 권한을 추가한다:
- `purpose = 'publication_student'`: 해당 `snapshot_id`가 `public.publication_status.is_live = true`인 게시에 연결되어 있고, 호출자가 `enrollments.status = 'active'`인 활성 수강생이면 스트리밍 허용 (`Cache-Control: private, no-store`, `ETag: "<sha256>"`).
- `purpose IN ('workspace_file', 'library')`: 해당 객체가 `public.publication_snapshots.student_manifest_key`의 `storage_object_dependencies` 또는 활성 스냅샷 문제 노드에 연결되어 있고, 호출자가 `private.learning_context_ok(workspace_id, enrollment_id, problem_id, snapshot_id)`를 만족할 때만 허용.
- `purpose IN ('private_material', 'test', 'publication_private')`: 학생 요청은 예외 없이 거부(`404 not_found`).

---

## 3. 입장 코드·무차별 대입 방지·중복 참여 계약

### 3.1 6자리 입장 코드 생성 및 저장

- **생성**: Web Crypto `crypto.getRandomValues`로 균일 분포 6자리 숫자(`000000`–`999999`, 6자리 zero-pad 문자열) 생성.
- **해시**: `HMAC-SHA256(JOIN_CODE_HMAC_SECRET, code)`를 64자 소문자 hex로 계산해 `public.join_codes.code_digest`에 저장.
- **원문 반환**: `POST /v1/workspaces/{wsId}/publication/join-codes` 응답(`201`)에서 단 한 번만 `code`를 반환한다. `GET /publication`에서는 코드 원문 대신 `{ hasActiveCode, joinCodeId, createdAt, expiresAt }` 메타데이터만 반환한다.
- **충돌 처리**: `join_codes_global_current_digest` 유니크 제약 충돌(`23505`) 시 최대 5회 새 난수로 재시도한다.
- **재발급**: `issue_join_code` 시 기존 활성 코드(`revoked_at is null`)가 있으면 트랜잭션 안에서 `revoked_at = now()` 처리 후 새 코드를 발급한다(`join_codes_one_current` 인덱스 준수).

### 3.2 무차별 대입 방지 및 오류 일관성

- **1차 속도 제한 (Worker)**: `RATE_LIMIT_JOIN` 바인딩(사용자당 10회/60초) — 초과 시 `429 rate_limited` + `Retry-After`.
- **2차 잠금 (DB, M-04)**: `public.join_code_attempt_guards` (또는 동등한 서버 전용 표)에 `user_id`별 실패 횟수·잠금 시각을 기록한다. 연속 10회 실패 시 1시간(`locked_until = now() + interval '1 hour'`) 잠금하며, 잠금 중 시도는 `429 rate_limited`(`details[].issue = 'join_code_locked'`)를 반환한다. 성공 시 실패 카운터를 초기화한다.
- **오류 응답 통일**: 잘못된 형식 외의 모든 존재하지 않는 코드, 만료된 코드(`expires_at <= now()`), 폐기된 코드(`revoked_at is not null`), 비게시(`can_join = false`) 상태는 **모두 동일한 `404 not_found` (`details[].issue = 'join_code_not_found'`)** 를 반환하여 코드 존재 여부를 추측할 수 없게 한다.

### 3.3 중복 참여 및 상태 전이

`POST /v1/enrollments:join` 호출 시 `(publication_id, student_id)` 기존 행이 있는 경우:
- `status = 'active'` 또는 `'pending'`: 중복 행을 만들지 않고 기존 `Enrollment`를 `200 OK`로 반환한다(멱등).
- `status = 'blocked'`: `403 forbidden` (`details[].issue = 'enrollment_blocked'`).
- `status = 'withdrawn'` 또는 `'rejected'`: `can_join = true`이고 정원 여유가 있으면 `approval_required`에 따라 `'pending'` 또는 `'active'`로 재신청 전이한다.

---

## 4. 구독 플랜 제한 및 오류 매핑

### 4.1 플랜 제한 (DB 트리거 + Worker 검증)

| 항목 | 제한 근거 | 위반 시 HTTP / `code` / `issue` |
|---|---|---|
| 게시 중 워크스페이스 수 | `billing_entitlements.max_published_workspaces` | `422 limit_exceeded` / `published_workspace_limit` |
| 워크스페이스당 활성 학생 수 | `billing_entitlements.max_students_per_workspace` | `422 limit_exceeded` / `student_limit` |
| 예약 게시 시작 (`scheduled`) | `plan_features` `cloud.schedule_publish` | `403 plan_required` / `plan_required` |
| 예약 게시 종료 (`scheduled_end_at`) | `plan_features` `cloud.schedule_unpublish` | `403 plan_required` / `plan_required` |
| 읽기 전용 계정 (`can_write = false`) | `billing_entitlements.can_write` | `403 read_only_account` / `read_only_account` |

### 4.2 `workers/api/src/db/errors.ts` 추가 매핑 목록

Phase 5A 구현 시 아래 `P0001` 가드 예외 매핑을 `DB_GUARD_ERRORS`에 추가한다:
- `/^Joining disabled$/` → `403 forbidden` (`joining_disabled`)
- `/^Publication required for join code$/` → `409 state_conflict` (`publication_required`)
- `/^Deleted workspace cannot be published$/` → `409 state_conflict` (`workspace_deleted`)
- `/^Sealed snapshot required$/` → `409 state_conflict` (`sealed_snapshot_required`)
- `/^Schedule must start in future$/` → `400 invalid_request` (`invalid_schedule`)
- `/^(Published timestamp cannot be in future|Scheduled start not reached|Publication end already passed)$/` → `400 invalid_request` (`invalid_schedule`)
- `/^Snapshot requires at least one problem$/` → `400 invalid_request` (`empty_snapshot`)
- `/^Join code rate limit exceeded$/` → `429 rate_limited` (`join_code_locked`)

---

## 5. Supabase RPC 계약 (M-04, M-05)

모든 RPC는 `api` 스키마에 `security definer`, `set search_path = ''`, `service_role` 전용 `EXECUTE` 권한으로 작성한다.

- **M-04 (`api.join_publication`)**: `(p_actor_id uuid, p_code_digest text) → jsonb` (무차별 대입 잠금 확인, 코드 조회, 중복 참여 처리, 정원·역할·`can_join` 검사, 성공 시 실패 카운터 초기화).
- **M-05 (게시·스냅샷·수강 관리)**:
  - `api.create_publication_snapshot(p_actor_id, p_workspace_id, p_expected_draft_revision, p_student_manifest_key, p_student_manifest_sha256, p_private_manifest_key, p_private_manifest_sha256, p_problems jsonb)`
  - `api.list_publication_snapshots(p_actor_id, p_workspace_id, p_limit, p_cursor)`
  - `api.get_publication_detail(p_actor_id, p_workspace_id)`
  - `api.set_publication_state(p_actor_id, p_workspace_id, p_action, p_snapshot_id, p_approval_required, p_join_enabled, p_scheduled_start_at, p_scheduled_end_at, p_expected_revision)`
  - `api.issue_join_code(p_actor_id, p_workspace_id, p_code_digest, p_expires_at, p_revoke_existing)`
  - `api.revoke_join_code(p_actor_id, p_workspace_id, p_join_code_id)`
  - `api.list_workspace_enrollments(p_actor_id, p_workspace_id, p_status, p_limit, p_cursor)`
  - `api.update_enrollment_status(p_actor_id, p_workspace_id, p_enrollment_id, p_status)`
  - `api.set_enrollment_visibility(p_actor_id, p_workspace_id, p_enrollment_id, p_problem_id, p_visible)`
  - `api.set_problem_deadline(p_actor_id, p_workspace_id, p_publication_id, p_problem_id, p_due_at)`
  - `api.list_my_enrollments(p_actor_id, p_limit, p_cursor)`
  - `api.list_enrollment_languages(p_actor_id, p_enrollment_ids)`: 목록의 `languages`. 본인의 승인·대기 수강에서 게시되고 숨기지 않은 코드 문제만 센다(20261215090003, 원격 미적용)
  - `api.withdraw_enrollment(p_actor_id, p_enrollment_id)`
  - `api.get_student_lesson(p_actor_id, p_enrollment_id)`
  - `api.get_storage_object_for_actor(p_actor_id, p_request_id, p_require_write)` (기존 Storage RPC 갱신: 활성 수강생의 `publication_student`·`workspace_file`·`library` 읽기 허용, `private_material`·`test`·`publication_private` 차단)

## 비공개 강의의 수업 선택 스냅샷 (서버 기반)

`POST /v1/workspaces/{wsId}/snapshots`는 선택적으로 `{ "lessonIds": ["<cloud-lesson-uuid>"] }`를 받는다. 이 배열은 새 게시 버전에 포함할 **전체** 수업 집합이며 추가분만 보내는 API가 아니다. 누락/빈 body/`{}`는 구버전의 전체 초안 게시 호환 동작이다. 빈 배열, 중복, 다른 워크스페이스/삭제된 수업 ID, 문제가 없는 선택 수업은 400이며 파일 예약 이전에 거부한다. 선택은 DB 초안의 UUID를 기준으로 하고 원래 순서를 유지한다. 선택한 문제에 연결된 노드·공개/비공개 테스트·비공개 자료·라이브러리 관계 및 해당 라이브러리만 스냅샷에 포함한다. If-Match와 Idempotency-Key 유지, 선택 집합도 멱등성 해시에 포함한다. 동일 publication의 스냅샷 교체를 재사용하므로 강의 코드와 등록 ID를 바꿀 필요는 없다. 이 PR은 서버 기반 기능이며 교사 UI/IPC, 기존 공개 수업 선택 복원 및 재게시 UX, 실제 DB/다중 PC 검증은 후속 작업이다. 선택하지 않은 수업의 기존 학습 기록은 삭제하지 않는다.

명시적 `lessonIds` 선택으로 생성한 스냅샷의 201 응답 `data.lessonIds`는 실제로 봉인한 수업 UUID 집합(소문자, 정렬)을 확인하는 값이다. 전체 초안 호환 생성과 스냅샷 이력 조회에서는 이 필드를 생략한다. 선택 게시를 구현하는 클라이언트는 응답의 집합 및 리비전이 요청과 일치할 때만 게시 포인터 변경을 요청해야 한다. 구버전 서버가 선택을 무시하거나 확인 필드를 반환하지 않으면 게시를 중단한다. 이 확인 필드는 기존 게시 수업 집합 복원 API를 대신하지 않는다.

### 게시 포인터의 동시성 보호

`POST /v1/workspaces/{wsId}/publication:publish` 요청에 선택적 `expectedSettingsRevision`을 추가한다. 선택 게시의 데스크톱 IPC에서는 필수이며 선택 편집 전에 조회한 값을 전달한다. 엄격한 JSON body의 일부로 보내므로 필드를 모르는 구버전 Worker는 거부하며, 요청 멱등성 해시에도 포함된다. 기존 `api.set_publication_state`의 `p_expected_revision`을 재사용한다. DB는 publication 행 잠금 후 `settings_revision` 불일치 시 `Current workspace revision required`를 발생시키며 Worker는 409 `revision_conflict`로 매핑한다. 기존 무조건 게시 호출은 호환용으로 유지한다. 새 UI를 활성화하기 전에 서버/데스크톱 통합과 원격 검증이 필요하며, 구버전 클라이언트의 무조건 게시까지 강제 차단하는 정책 전환은 별도 작업이다.

### 현재 게시 집합 복원

`GET /v1/workspaces/{wsId}/publication/lessons`는 교사 전용 읽기 경로다. 기존 권한 검사 RPC로 현재 게시 포인터를 읽고, 해당 workspace/snapshot/verified actor(created_by)/sealed 조건으로 학생용 매니페스트 키와 해시만 조회한다. 키는 학생용 접두사를 검증하고 R2 객체 크기 제한, SHA-256, 매니페스트 형식 및 workspace/snapshot/초안 리비전 일치, UUID 중복을 확인한다. 응답은 `workspaceId`, `snapshotId`, `sourceDraftRevision`, `settingsRevision`, `lessonIds`만 포함한다. 게시를 중지했더라도 포인터가 있으면 복원하고, 포인터가 없을 때만 빈 배열을 반환한다. 객체가 없거나 검증에 실패하거나 과거 다른 교사가 만든 봉인본이면 502이며 전체 초안으로 대체하지 않는다. 응답은 no-store. 원격 스키마 변경 없이 기존 읽기 권한을 사용하며 원격 적용 검증은 후속이다. 조회 후 동시 게시 충돌 방지와 로컬 UUID 매핑은 별도 과제다.
