# ClassTime 2.0 온라인 워크스페이스·저장소 API 계약 (Phase 4A)

> 상태: **설계 확정** (2026-12-08) · 기계 판독 계약: [openapi.yaml](openapi.yaml) · 공통 규격: [API_CONTRACT.md](API_CONTRACT.md)
> 대상: Phase 4A(백엔드 API·DB), Phase 4B(데스크톱 클라우드 저장·동기화 엔진), Phase 4C(교사 프로그램 UI/UX)

이 문서는 Phase 4B(동기화 엔진)와 Phase 4C(교사 UI)가 백엔드 구현과 독립적으로 개발할 수 있도록 워크스페이스·수업·문제·버전·휴지통·저장소 API 계약을 고정한다.

---

## 1. 엔드포인트 및 HTTP 메서드

모든 경로는 `/v1/...`이며 인증(`Authorization: Bearer <access token>`)과 살아 있는 세션(`verify_live_session`)이 필수다.

### 1.1 워크스페이스·초안·버전·휴지통 (12개)

| 메서드·경로 | 목적 | 필요 권한 | 주요 헤더 | 응답 |
|---|---|---|---|---|
| `GET /v1/workspaces` | 내 클라우드 워크스페이스 목록(페이지네이션·검색·기관 필터) | 교사(`teacher`) | `Authorization` | `200 WorkspacePage` |
| `POST /v1/workspaces` | 클라우드 워크스페이스 생성(로컬 `localWorkspaceId` 연결 포함) | 교사(`teacher`, 기관 시 기관 좌석 교사) | `Idempotency-Key` | `201 Workspace` + `ETag` |
| `GET /v1/workspaces/trash` | 휴지통 워크스페이스 목록(보존 만료·복구 가능 여부 포함) | 교사(`teacher`, 소유자/기관 관리자) | `Authorization` | `200 WorkspaceTrashPage` |
| `GET /v1/workspaces/{wsId}` | 워크스페이스 상세 메타데이터 + `draftRevision` | 읽기(`owner`/`edit`/`grade`/`clone`) | `Authorization` | `200 WorkspaceDetail` + `ETag` |
| `PATCH /v1/workspaces/{wsId}` | 이름·설명·설정·`sourceSchemaVersion`·`localWorkspaceId` 수정 | 편집(`owner`/`edit`) | `If-Match` | `200 WorkspaceDetail` + `ETag` |
| `POST /v1/workspaces/{wsId}:clone` | 워크스페이스 복제(수업·문제·메타데이터 포함, 저장 객체 제외 안내) | 읽기(`owner`/`edit`/`grade`/`clone`) + 대상 계정 쓰기 | `Idempotency-Key` | `201 WorkspaceCloneResult` + `ETag` |
| `DELETE /v1/workspaces/{wsId}` | 소프트 삭제(휴지통 이동, 게시 중이면 자동 `offline`) | 소유자(개인 소유자 또는 기관 관리자/생성자) | `If-Match`(선택) | `200 WorkspaceTrashEntry` |
| `POST /v1/workspaces/{wsId}:restore` | 휴지통에서 복구(보존 기간 내) | 소유자 | `Idempotency-Key` | `200 WorkspaceDetail` + `ETag` |
| `POST /v1/workspaces/{wsId}:purge` | 휴지통의 워크스페이스 영구 삭제(아래 설명) | 소유자 | `Idempotency-Key` | `200 WorkspacePurgeResult` |
| `GET /v1/workspaces/{wsId}/draft` | 초안 전체 조회(수업·문제·노드·테스트·라이브러리·교사 비공개 자료) | 읽기(`owner`/`edit`/`grade`/`clone`) | `If-None-Match`(선택) | `200 WorkspaceDraft` + `ETag` / `304` |
| `PATCH /v1/workspaces/{wsId}/draft` | 초안 변경 묶음 원자적 적용(최대 1 MiB, 500개 변경) | 편집(`owner`/`edit`) | `If-Match`, `Idempotency-Key` | `200 DraftSyncResult` + `ETag` |
| `GET /v1/workspaces/{wsId}/versions` | 초안 버전 스냅샷 목록(페이지네이션) | 읽기(`owner`/`edit`/`grade`/`clone`) | `Authorization` | `200 WorkspaceVersionPage` |
| `POST /v1/workspaces/{wsId}/versions` | 현재 `draftRevision`의 버전 스냅샷 저장 | 편집(`owner`/`edit`) | `If-Match`, `Idempotency-Key` | `201 WorkspaceVersion` |

**영구 삭제(`:purge`, 20261215090002, 원격 미적용)**: 휴지통에 있는 워크스페이스만 지울 수 있고 되돌릴 수 없다. 수업·문제·비공개 자료, 게시본, 수강·진행·제출·채점·성적·피드백, 버전·백업 기록을 한 트랜잭션에서 삭제한다. `workspaces` 행은 제목·설명·설정을 비운 채 남는다(`storage_objects`가 참조). R2 파일은 참조가 없어져 기존 보존 정리의 대상이 되며, `automatic_storage_cleanup` 플래그가 꺼져 있으면 파일과 사용량은 줄지 않는다. 휴지통에 없거나 이미 지운 워크스페이스는 `404`다.

**목록의 `languages`(20261215090003, 원격 미적용)**: `GET /v1/workspaces`의 각 항목에 언어별 코드 문제 수 `[{ language, problems }]`가 많은 순으로 붙는다. 읽지 못하면 필드를 빼고 목록은 그대로 응답한다.

### 1.2 저장소·사용량 (5개)

| 메서드·경로 | 목적 | 필요 권한 | 주요 헤더 | 응답 |
|---|---|---|---|---|
| `POST /v1/storage/uploads` | 객체 업로드 예약(용량·권한 검사, 동일 해시 중복 제거) | 용도·범위별 쓰기 권한 | `Idempotency-Key` | `201 UploadReservation` |
| `PUT /v1/storage/uploads/{uploadId}` | 바이너리 본문 업로드(R2 `sha256` 검증, 최대 25 MB) | 예약한 사용자 | `Content-Type: application/octet-stream` | `200 StoredObject` |
| `GET /v1/storage/objects/{objectId}` | 객체 다운로드 스트리밍(`ETag: "<sha256>"`) | 용도·범위별 읽기 권한 | `If-None-Match`(선택) | `200 octet-stream` / `304` |
| `DELETE /v1/storage/objects/{objectId}` | 객체 삭제 요청(`delete_pending`) | 소유 범위 쓰기 권한 | `Authorization` | `200 StoredObject` |
| `GET /v1/storage/usage` | 결제 계정 저장 용량·요금제 한도 조회 | 개인 교사 또는 기관 staff | `Authorization` | `200 StorageUsage` |

---

## 2. 워크스페이스 식별자 및 오프라인 호환성

- **클라우드 식별자 (`id`)**: 서버가 생성하는 UUID v4(`public.workspaces.id`).
- **로컬 호환 식별자 (`localWorkspaceId`)**: `.classworkspace` SQLite의 `revisions.workspace_id`에 대응하는 문자열(`^[A-Za-z0-9_-]{1,100}$`, DB `legacy_id` 열).
  - 수업(`lessons`), 문제(`problems`), 프로젝트 노드(`problem_project_nodes`), 테스트(`problem_tests`), 라이브러리(`workspace_libraries`) 모두 선택적 `legacyId`를 가질 수 있다.
  - `legacyId`는 워크스페이스 안에서 엔티티 유형별로 대소문자 구분 없이 유일하다.
- **오프라인 우선 원칙**: 기존 `.classworkspace` (`user_version = 4`) 파일 형식은 그대로 유지된다. Phase 4B에서 로컬 연결 메타데이터(`cloud_link`)만 추가하며, 클라우드는 선택 기능이다.
- **`sourceSchemaVersion`**: 로컬 `.classworkspace` 문서 스키마 버전(1~3, 선택).

---

## 3. 소유권 및 접근 권한 모델

1. **신뢰 경계**: 클라이언트가 보낸 `userId`, `ownerId`, `createdBy`, `billingAccountId`, `role`은 **절대 신뢰하지 않는다**(Zod `strictObject`로 거부). 행위자 ID는 오직 검증된 JWT `sub` + `verify_live_session`에서만 온다.
2. **학생 차단**: 전역 역할 `teacher`가 없는 사용자(학생 전용 계정)가 교사용 워크스페이스 API를 호출하면 `403 role_required`를 반환한다.
3. **개인 vs 기관 소유**:
   - `organizationId`가 `null`이면 개인 소유 워크스페이스다(`billing_accounts.scope = 'individual'`, `owner_user_id = actorId`).
   - `organizationId`가 지정되면 기관 소유 워크스페이스다(`organizations.billing_account_id`). 생성자는 해당 기관의 활성 `teacher` 구성원이고 활성 좌석(`licenses`)을 보유해야 한다.
4. **권한 축 (`permissions`: `('owner' | 'edit' | 'grade' | 'clone')[]`)**:
   - `owner`: 개인 소유자, 기관 워크스페이스의 생성자(`created_by`), 또는 기관 `owner`/`admin`.
   - `edit`: `owner` 권한자(쓰기 가능 시) 또는 `workspace_shares(permission='edit')`가 부여된 교육기관 활성 좌석 교사.
   - `grade`: `edit` 권한자 또는 `workspace_shares(permission='grade')`가 부여된 교사.
   - `clone`: `edit`/`grade` 권한자 또는 `workspace_shares(permission='clone')`가 부여된 교사.
5. **교차 계정 격리**: 타인의 워크스페이스·저장 객체에 접근하면 존재 여부를 숨기기 위해 **`404 not_found`**를 반환한다.
6. **교사 비공개 자료 보호**: `problem_private_materials`는 `owner` 또는 `edit` 권한이 있을 때만 `GET /v1/workspaces/{wsId}/draft`에 포함된다. `grade` 또는 `clone` 권한만 있는 경우 빈 배열 `[]`을 반환한다.
7. **공동 제작 확장성**: `workspace_shares` 기반 권한(`edit`, `grade`, `clone`)과 `draftRevision` 낙관적 잠금을 통해 향후 다중 교사 공동 제작을 지원할 수 있도록 설계되어 있다.

---

## 4. 버전, Revision, ETag 및 동시 수정 충돌

- **Revision (`draftRevision`)**: 양의 정수(`bigint >= 1`). 워크스페이스 헤더나 하위 엔티티(`lessons`, `problems`, `problem_project_nodes`, `problem_tests`, `workspace_libraries`, `problem_libraries`, `problem_private_materials`)가 변경될 때마다 DB 트리거가 자동으로 증가시킨다.
- **ETag 헤더**:
  - 워크스페이스 조회·생성·수정·복원·초안 조회·초안 동기화 응답은 `ETag: "<draftRevision>"`을 반환한다(예: `ETag: "12"`).
  - 객체 다운로드 응답은 `ETag: "<sha256>"`을 반환한다.
- **`If-Match` 동시 수정 방지**:
  - `PATCH /v1/workspaces/{wsId}`, `PATCH /v1/workspaces/{wsId}/draft`, `POST /v1/workspaces/{wsId}/versions`는 `If-Match: "<revision>"` 헤더가 필수다.
  - 누락 시 `412 precondition_failed`, 형식 오류 시 `400 invalid_request`.
  - 서버의 현재 `draftRevision`과 다르면 **`409 revision_conflict`**를 반환하며 `error.details[0].currentRevision`에 서버 최신 리비전을 포함한다(충돌 시 자동 덮어쓰기 금지).
- **`If-None-Match` 중복 전송 방지**:
  - `GET /v1/workspaces/{wsId}/draft` 및 `GET /v1/storage/objects/{objectId}`는 `If-None-Match`가 현재 `ETag`와 일치하면 본문 없이 **`304 Not Modified`**를 반환한다.
- **버전 스냅샷 (`workspace_versions`)**:
  - `POST /v1/workspaces/{wsId}/versions`는 현재 `draftRevision`과 일치하는 `If-Match` 및 `ready` 상태의 `workspace_version` 저장 객체(`objectId`)를 받아 버전 기록을 생성한다.

---

## 5. 페이지네이션, 검색, 필터

- **커서 페이지네이션**: `?limit=50&cursor=<opaque>` (`limit` 범위 `1..200`, 기본 `50`).
  - 응답 형식: `{ "data": [...], "page": { "nextCursor": "<opaque>" | null } }`.
  - 커서는 정렬 키 + UUID를 base64url로 인코딩한 불투명 문자열이며 클라이언트가 해석하지 않는다.
- **지원 필터**:
  - `GET /v1/workspaces`: `?organizationId=<uuid>&q=<검색어(최대 100자)>`
  - `GET /v1/workspaces/trash`: `?limit=&cursor=`
  - `GET /v1/workspaces/{wsId}/versions`: `?limit=&cursor=`

---

## 6. 오류 코드 및 멱등성·재시도

### 6.1 주요 오류 코드

| HTTP | `code` | 발생 상황 |
|---|---|---|
| `400` | `invalid_request` | Zod 스키마 위반, 알 수 없는 필드, UUID 형식 오류, 해시/크기 불일치 |
| `401` | `unauthorized` / `token_expired` / `session_revoked` | 토큰 없음·만료·로그아웃/정지 |
| `403` | `role_required` | 교사 역할 없음(학생 접근) |
| `403` | `forbidden` | 용도·범위 권한 부족, 소유자 아님 |
| `403` | `plan_required` | 숨은 테스트·버전 이력 등 플랜 기능 미지원 |
| `403` | `read_only_account` | 다운그레이드/만료로 읽기 전용 상태 |
| `404` | `not_found` | 리소스 없음 또는 접근 권한 없음 |
| `409` | `revision_conflict` | `If-Match` 불일치 (`details[0].currentRevision` 포함) |
| `409` | `idempotency_conflict` | 동일 `Idempotency-Key`로 다른 요청 본문 전송 |
| `409` | `state_conflict` | 이미 삭제됨, 참조 중인 객체 삭제, 복구 불가능 상태 |
| `409` | `conflict` | 경로 충돌(`path_collision`), 중복 `legacyId` 등 유니크 제약 위반 |
| `410` | `gone` | 업로드 예약 만료, 휴지통 보존 기한 만료 |
| `412` | `precondition_failed` | `If-Match` 헤더 누락 |
| `413` | `payload_too_large` | JSON 64 KiB / 초안 동기화 1 MiB / 업로드 25 MB 초과 |
| `422` | `quota_exceeded` | 저장 용량 초과 |
| `429` | `rate_limited` | 요청 한도 초과 (`Retry-After` 포함) |

### 6.2 멱등성 및 재시도 규칙

- **필수 `Idempotency-Key` (UUID v4)**: `POST /v1/workspaces`, `POST /v1/workspaces/{wsId}:clone`, `POST /v1/workspaces/{wsId}:restore`, `PATCH /v1/workspaces/{wsId}/draft`, `POST /v1/workspaces/{wsId}/versions`, `POST /v1/storage/uploads`.
- **저장소 예약 멱등성**: `POST /v1/storage/uploads`의 `Idempotency-Key`는 `public.storage_objects.request_id`에 저장되어 DB 수준에서 멱등성을 보장한다(동일 키 + 동일 매개변수 → 기존 예약 반환, 다른 매개변수 → `409 idempotency_conflict`).
- **업로드 본문 멱등성**: `PUT /v1/storage/uploads/{uploadId}`는 R2 `put` 성공 후 DB 완료가 실패했을 때 재시도하면 `R2.head`로 확인 후 완료 처리만 재실행한다.
- **Worker Cache API 멱등성**: 그 외 POST/PATCH는 `(actorId, operation, key)` 기반 24시간 Cache API 캐시 + `If-Match` 낙관적 잠금으로 안전하게 재시도할 수 있다.

---

## 7. 파일 저장 및 R2 업로드 계약

### 7.1 객체 키 규칙 (DB `CHECK` 제약 일치)

클라이언트에는 원시 R2 키 대신 불투명 ID(`objectId` = `storage_objects.request_id`의 22자 base64url 인코딩)만 노출한다. Worker `storage/keys.ts`가 생성하는 키는 기존 Postgres `CHECK` 제약과 정확히 일치한다.

| `purpose` | R2 `object_key` | 비고 |
|---|---|---|
| `workspace_file` | `workspaces/{ws}/student/files/{oid}` | `problem_project_nodes` (`starts_with(..., 'workspaces/{ws}/student/')`) |
| `private_material` | `workspaces/{ws}/private/materials/{oid}` | `problem_private_materials` (`starts_with(..., 'workspaces/{ws}/private/')`) |
| `test` | `workspaces/{ws}/private/tests/{oid}` | `problem_tests` (`starts_with(..., 'workspaces/{ws}/private/')`) |
| `library` | `workspaces/{ws}/private/libraries/{oid}` | `workspace_libraries` (`starts_with(..., 'workspaces/{ws}/private/')`) |
| `workspace_version` | `workspaces/{ws}/versions/{oid}` | `workspace_versions` |
| `backup` | `workspaces/{ws}/backups/{oid}` | `workspace_backups` |
| `attachment` | `workspaces/{ws}/attachments/{oid}` | 워크스페이스 첨부 |
| `organization_logo` | `organizations/{acct}/logo/{oid}` | `organizations` (`workspace_id is null`) |

### 7.2 업로드·중복 제거·정리 수명주기

1. **예약**: `POST /v1/storage/uploads` (`sizeBytes <= 25_000_000`, `sha256` 소문자 hex 64자).
   - 같은 `(billing_account_id, workspace_id, purpose, sha256)`에 이미 `ready` 객체가 있으면 새 예약을 만들지 않고 `{ uploadId, expiresAt, alreadyStored: true }`를 반환한다(본문 업로드 생략 가능).
   - 새 예약은 `reserved` 상태로 30분 유효하며 `billing_accounts.storage_revision` 잠금 하에 `storage_usage.available_bytes`를 차감·검증한다.
2. **업로드**: `PUT /v1/storage/uploads/{uploadId}` (`Content-Type: application/octet-stream`).
   - Worker가 스트림 바이트 길이(`=== reserved_bytes`)와 SHA-256(`=== sha256`)을 검증한 뒤 `R2.put`을 수행하고 `api.complete_storage_object`로 `ready` 전이한다.
3. **삭제 및 정리**: `DELETE /v1/storage/objects/{objectId}`는 즉시 R2에서 지우지 않고 `delete_pending`으로 전환한다. 활성 참조(`storage_live_references`)가 있거나 24시간 유예 기간 내면 `409 state_conflict`로 거부된다.

### 7.3 워크스페이스 복제(`:clone`)와 저장 객체

- DB 제약상 `storage_objects`와 하위 참조(`problem_tests`, `workspace_libraries`, `problem_project_nodes` 파일)는 `workspace_id`에 귀속된다.
- 따라서 `POST /v1/workspaces/{wsId}:clone`은 워크스페이스 헤더, `lessons`, `problems`, `problem_private_materials`(텍스트 메모·채점 설정), 폴더형 `problem_project_nodes`를 원자적으로 복제하고, 파일 객체가 필요한 항목 수(`skippedObjectCount`)를 함께 반환한다. 파일 본문 복제는 Phase 4B 동기화 엔진이 대상 워크스페이스에 객체를 업로드/참조하여 완료한다.

---

## 8. 구독 플랜 권한 검증 계약

기존 `public.plans`, `public.features`, `public.plan_features`, `public.addons`, `public.billing_entitlements`를 그대로 활용한다.

| 정책 항목 | Free | Pro | Education | 검증 위치 |
|---|---|---|---|---|
| **드래프트 워크스페이스 생성 개수** | **무제한** | **무제한** | **무제한** | `max_published_workspaces`를 생성에 적용하지 않음 |
| **저장 용량 한도 (`storage_bytes`)** | 플랜 기본값 | 플랜 + 애드온 | 기관 플랜 + 애드온 | `private.guard_storage_object()` (`422 quota_exceeded`) |
| **휴지통 보존 기간 (`trash_retention_days`)** | 카탈로그 값 | 카탈로그 값 | 카탈로그 값 | `private.guard_workspace_trash()` (`410 gone`) |
| **초안 버전 보존 기간 (`workspace_history_days`)** | 카탈로그 값(0이면 비활성) | 카탈로그 값 | 카탈로그 값 | `private.guard_version_retention()` (`403 plan_required`) |
| **숨은 테스트 (`grading.hidden_tests`)** | 비활성 | 활성 | 활성 | `private.guard_problem_project_child()` (`403 plan_required`) |
| **다운그레이드/만료 (`can_write = false`)** | 읽기·다운로드 허용, 쓰기/생성/삭제/업로드 차단 | 동일 | 동일 | `403 read_only_account` |

## 개별 게시 수업 ID 매핑 (데스크톱 기반)

`electron/cloud/publish/lesson-index.cjs`는 인증된 워크스페이스 초안의 `workspace.id`, `draftRevision`을 요청 범위와 정확히 비교한다. 로컬 수업 ID는 기존 재구성 규칙의 `legacyId` (없으면 cloud UUID)이며 이름·순서·유사 UUID로 추측하지 않는다. 중복 cloud UUID, 대소문자 무관 중복 legacy ID, 잘못된 응답은 거부한다. 로컬 선택은 명시적인 1~500개 집합을 cloud UUID로 변환한다. 봉인 게시 집합 복원 시 현재 초안에 없는 ID는 `missingCloudIds`에 유지하고 `complete: false`로 반환하므로 UI가 임의로 수업을 내리지 않도록 해야 한다. 이 모듈은 아직 IPC/UI에 연결하지 않았으며, 동기화 완료 리비전과 현재 게시 포인터의 동시성 검증은 후속 단계다.
