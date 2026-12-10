# ClassTime 2.0 온라인 학습·제출·재채점 API 계약 (Phase 6)

> 상태: **설계 확정** (2026-12-09) · 기계 판독 계약(구현 시 갱신): [openapi.yaml](openapi.yaml) · 공통 규격: [API_CONTRACT.md](API_CONTRACT.md) · 저장소: [STORAGE_ARCHITECTURE.md](STORAGE_ARCHITECTURE.md)
> 대상: Phase 6A(백엔드 API·DB·R2), Phase 6B(Student 온라인 학습/제출), Phase 6C(Editor 제출 관리/재채점), Phase 6D(무결성/보안 검증), Phase 6E(통합·E2E)

이 문서는 Phase 6A·6B·6C·6D가 병렬로 개발할 수 있도록 온라인 학습 진도, 시도, 제출, 교사 재채점, 성적표, 피드백, 재제출 요청, 공지 API 계약을 고정한다.

---

## 1. 엔드포인트 및 HTTP 메서드 (20개 + Storage 확장)

모든 경로는 `/v1/...`이며 `Authorization: Bearer <access token>` 및 `verify_live_session`이 필수다. 모든 타임스탬프는 ISO-8601 UTC(`YYYY-MM-DDTHH:mm:ss.sssZ`)로 직렬화한다.

### 1.1 학생 온라인 학습·제출 (7개 + 선택 1개)

| 메서드·경로 | 목적 | 필요 권한 | 주요 헤더 | 응답 |
|---|---|---|---|---|
| `GET /v1/enrollments/{enrollmentId}/progress` | 수강 내 전체 문제 진도·최신 `draftRevision`·`draftObjectId` 목록 (다중 PC 동기화) | 본인 활성/종료 수강생 | `Authorization` | `200 EnrollmentProgressList` |
| `GET /v1/enrollments/{enrollmentId}/progress/{problemId}` | 단일 문제 진도·최신 초안 포인터·시도 요약 | 본인 수강생 | `Authorization` | `200 StudentProgressDetail` |
| `PUT /v1/enrollments/{enrollmentId}/progress/{problemId}` | 진도·초안 매니페스트 보고(낙관적 동시성) | 본인 활성 수강생 | `If-Match: "<draftRevision>"` | `200 StudentProgress` / `409 RevisionConflict` |
| `POST /v1/enrollments/{enrollmentId}/attempts` | 정답 확인 시도 기록(학습용) | 본인 활성 수강생 | `Idempotency-Key` (UUID) | `201/200 ProblemAttempt` |
| `POST /v1/enrollments/{enrollmentId}/submissions` | 문제 단위 공식 제출 생성(멱등) | 본인 활성 수강생 | `Idempotency-Key` (UUID) | `201/200 Submission` |
| `GET /v1/enrollments/{enrollmentId}/submissions` | 내 제출 목록 (`?problemId=&limit=&cursor=`, hidden 테스트 제외) | 본인 수강생 | `Authorization` | `200 StudentSubmissionPage` |
| `GET /v1/enrollments/{enrollmentId}/submissions/{submissionId}` | 내 제출 상세(제출 매니페스트 `objectId`, 공식 성적, `public` 테스트 결과, 피드백, 재제출 요청) | 본인 수강생 | `Authorization` | `200 StudentSubmissionDetail` |
| `GET /v1/enrollments/{enrollmentId}/progress/{problemId}/versions` | 학생 코드 이력 목록 (`history.student_history` 플랜 게이트, 선택) | 본인 수강생 (Pro+) | `Authorization` | `200 StudentCodeVersionPage` |

### 1.2 교사 제출 관리·채점·성적표 (10개)

| 메서드·경로 | 목적 | 필요 권한 | 주요 헤더 | 응답 |
|---|---|---|---|---|
| `GET /v1/workspaces/{wsId}/submissions` | 수업별 제출 목록 (`?problemId=&enrollmentId=&status=&search=&sort=&limit=&cursor=`) | 채점(`owner`/`edit`/`grade`) | `Authorization` | `200 WorkspaceSubmissionPage` |
| `GET /v1/workspaces/{wsId}/submissions/{submissionId}` | 제출 상세(매니페스트 `objectId`, 스냅샷/문제 버전, 채점 실행, hidden 포함 테스트 결과, 성적 이력, 피드백, 재제출 요청) | 채점(`owner`/`edit`/`grade`) | `Authorization` | `200 WorkspaceSubmissionDetail` |
| `GET /v1/workspaces/{wsId}/submissions/{submissionId}/manifest` | 제출 매니페스트 메타·다운로드용 `objectId`·`sha256`·`sizeBytes` | 채점(`owner`/`edit`/`grade`) | `Authorization` | `200 SubmissionManifestRef` |
| `POST /v1/workspaces/{wsId}/submissions/{submissionId}/grading-runs` | 단일 채점 실행 기록 (`recordAsOfficialGrade: true` 시 `grades` 원자 기록) | 채점(`owner`/`edit`/`grade`) | `Idempotency-Key` | `201/200 GradingRun` |
| `POST /v1/workspaces/{wsId}/grading-runs:batch` | 일괄 재채점 결과 기록 (최대 25건/요청, 부분 실패 per-item 응답) | 채점(`owner`/`edit`/`grade`) | `Idempotency-Key` | `200 BatchGradingRunResult` |
| `POST /v1/workspaces/{wsId}/submissions/{submissionId}/grades` | 교사 수동 성적 수정/기록 (`source='manual'`, `reason` 필수) | 채점(`owner`/`edit`/`grade`) | `Idempotency-Key` | `201/200 OfficialGrade` |
| `POST /v1/workspaces/{wsId}/submissions/{submissionId}/feedback` | 제출 피드백 작성 (전체 또는 파일/줄 범위) | 채점(`owner`/`edit`/`grade`) | `Idempotency-Key` | `201/200 StudentFeedback` |
| `POST /v1/workspaces/{wsId}/submissions/{submissionId}/resubmission-requests` | 재제출 요청 생성 (마감 후 예외 허용 포함) | 채점(`owner`/`edit`/`grade`) | `Idempotency-Key` | `201/200 ResubmissionRequest` |
| `DELETE /v1/workspaces/{wsId}/submissions/{submissionId}/resubmission-requests/{requestId}` | 열린 재제출 요청 종료 | 채점(`owner`/`edit`/`grade`) | `Authorization` | `200 ResubmissionRequest` |
| `GET /v1/workspaces/{wsId}/gradebook` | 수업 성적표·학생별 학습/제출 상태·기본 통계 | 채점(`owner`/`edit`/`grade`) | `Authorization` | `200 WorkspaceGradebook` |

### 1.3 수업 공지사항 (Phase 5 이관, 3개)

| 메서드·경로 | 목적 | 필요 권한 | 주요 헤더 | 응답 |
|---|---|---|---|---|
| `GET /v1/workspaces/{wsId}/publication/announcements` | 수업 공지 목록 조회 | 편집/채점/활성 수강생 | `Authorization` | `200 AnnouncementPage` |
| `POST /v1/workspaces/{wsId}/publication/announcements` | 수업 공지 작성 | 편집(`owner`/`edit`) | `Idempotency-Key` | `201/200 Announcement` |
| `DELETE /v1/workspaces/{wsId}/publication/announcements/{announcementId}` | 수업 공지 철회 | 편집(`owner`/`edit`) | `Authorization` | `200 Announcement` |

### 1.4 기존 Storage API 확장 (`POST /v1/storage/uploads`, `GET /v1/storage/objects/{objectId}`)
- `routes/storage.ts`의 허용 목적에 `student_draft`, `student_version`, `submission`, `grading`을 추가한다.
- `UploadReservationCreate.scope`에 `enrollmentId`, `problemId`, `submissionId`, `gradingRunId`를 추가한다:
  - `student_draft`, `student_version`: `{ workspaceId, enrollmentId, problemId }` 필수
  - `submission`: `{ workspaceId, enrollmentId, problemId, submissionId }` 필수
  - `grading`: `{ workspaceId, submissionId, gradingRunId }` 필수 (키 접두사: `grading/{submissionId}/{gradingRunId}/private/{oid}`)

---

## 2. 표준 JSON 페이로드 계약 (매니페스트 · 요청 · 응답)

Phase 5 통합 과정에서 발생한 스키마/타임스탬프 불일치를 방지하기 위해 아래 JSON 구조를 기준으로 구현한다.

### 2.1 학생 초안·제출 매니페스트 (`classtime.manifest` v1)
R2에 `student_draft` 또는 `submission`으로 업로드되는 JSON 매니페스트:
```json
{
  "format": "classtime.manifest",
  "version": 1,
  "kind": "submission",
  "workspaceId": "uuid",
  "enrollmentId": "uuid",
  "problemId": "uuid",
  "snapshotId": "uuid",
  "gradingVersion": 3,
  "createdAt": "2026-12-09T06:00:00.000Z",
  "files": [
    {
      "fileId": "main-py",
      "path": "main.py",
      "origin": "starter",
      "objectId": "opaque-id-or-null-if-inline",
      "sha256": "64-hex",
      "sizeBytes": 412,
      "encoding": "utf-8"
    }
  ],
  "sourceEdits": {},
  "studentProject": { "files": [], "folders": [] },
  "externalProject": null,
  "quizAnswer": null
}
```
- `files[].objectId`로 참조된 R2 객체는 `childObjectIds`로 서버에 전달되어 `storage_object_dependencies`에 고정된다.
- 퀴즈 문제(`choice`, `blank`, `short`, `theory`)는 `quizAnswer: { values: [...] }`를 포함한다.

### 2.2 `PUT /v1/enrollments/{enrollmentId}/progress/{problemId}`
- **헤더**: `If-Match: "1"` (신규 생성 시 `"0"` 또는 생략 가능)
- **요청**:
```json
{
  "snapshotId": "uuid",
  "state": "in_progress",
  "activeSeconds": 180,
  "draftObjectId": "opaque-id-or-null",
  "childObjectIds": ["opaque-id"],
  "recordVersion": false
}
```
- **응답 (`200`)**: `{ "data": { "enrollmentId": "uuid", "problemId": "uuid", "snapshotId": "uuid", "state": "in_progress", "draftRevision": 2, "draftObjectId": "opaque-id", "draftSha256": "64-hex", "draftSizeBytes": 512, "activeSeconds": 180, "updatedAt": "2026-12-09T06:00:00.000Z" } }`
- **충돌 (`409 revision_conflict`)**: `error.details` 또는 `data`에 서버 최신 `{ draftRevision, draftObjectId, updatedAt }`을 포함해 클라이언트가 충돌 UI를 띄울 수 있게 한다.

### 2.3 `POST /v1/enrollments/{enrollmentId}/submissions`
- **헤더**: `Idempotency-Key: <requestId uuid>`
- **요청**:
```json
{
  "problemId": "uuid",
  "snapshotId": "uuid",
  "manifestObjectId": "opaque-id",
  "sha256": "64-hex",
  "sizeBytes": 1024,
  "childObjectIds": ["opaque-id-1", "opaque-id-2"]
}
```
- **응답 (`201` 또는 멱등 재시도 `200`)**:
```json
{
  "data": {
    "id": "uuid",
    "problemId": "uuid",
    "snapshotId": "uuid",
    "submittedAt": "2026-12-09T06:01:00.000Z",
    "order": 1,
    "manifestObjectId": "opaque-id",
    "officialGrade": null
  }
}
```

### 2.4 `POST /v1/workspaces/{wsId}/submissions/{submissionId}/grading-runs` 및 `:batch`
- **단일 요청**:
```json
{
  "outcome": "completed",
  "score": 90,
  "passed": true,
  "engineVersion": "classtime-core/2.0.0",
  "detailsObjectId": null,
  "recordAsOfficialGrade": true,
  "tests": [
    {
      "testRef": "tc-1",
      "visibility": "public",
      "outcome": "passed",
      "earnedPoints": 50,
      "maxPoints": 50,
      "durationMs": 42
    }
  ]
}
```
- **일괄 요청 (`:batch`)**: `{ "items": [ { "submissionId": "uuid", "requestId": "uuid", ...GradingRunCreate } ] }` (최대 25건). 응답은 `{ "data": { "results": [ { "submissionId": "uuid", "ok": true, "gradingRun": {...}, "officialGrade": {...} } | { "submissionId": "uuid", "ok": false, "error": {...} } ] } }`.

---

## 3. DB 가드 오류 매핑 (`workers/api/src/db/errors.ts`)

| DB 오류 메시지 패턴 | HTTP | `error.code` | `issue` |
|---|---|---|---|
| `Revision conflict` / `draft_revision` | `409` | `revision_conflict` | `revision_conflict` |
| `Submission deadline passed` | `403` | `deadline_passed` | `deadline_passed` |
| `Attempt limit exceeded` | `422` | `attempt_limit` | `attempt_limit` |
| `one_open_resubmission_per_submission` | `409` | `resubmission_already_open` | `resubmission_already_open` |
| `Student file scope mismatch` | `403` | `storage_scope_violation` | `storage_scope_violation` |
| `Authorized grader required` / `can_grade_workspace` | `403` | `workspace_permission_required` | `workspace_permission_required` |
| `Plan does not include` / `student_history` | `403` | `plan_required` | `plan_required` |

---

## 4. 정책 결정 기준 (권장안 확정 및 대안)

1. **제출 취소 vs 불변 재제출 덮어쓰기**:
   - **권장안**: `submissions` 테이블의 불변(append-only) 설계를 그대로 유지하고, 마감 전이나 교사의 재제출 요청(`resubmission_requests`)이 열린 상태에서 학생이 다시 제출하면 새 `submission_order`가 부여되며 `current_official_grades`가 최신 채점본을 공식 성적으로 반영한다. ("제출 취소"는 별도 삭제가 아닌 최신 재제출로 대체)
   - **대안**: 명시적 제출 철회(`withdrawn_at`) 컬럼을 추가하는 마이그레이션이 필요하며, 감사 추적 복잡도가 증가한다.
2. **문제별 제출 vs 수업 전체 제출**:
   - **권장안**: 서버 API는 문제별 `POST /v1/enrollments/{id}/submissions`를 유지하고, 학생 앱(Phase 6B)이 "전체 제출" UX를 오케스트레이션(변경·미제출 문제 일괄 검토 및 순차/병렬 제출, 부분 실패 재시도)한다.

### 오프라인 제출 원본 보존

오프라인 또는 일시 장애로 제출 매니페스트 업로드가 완료되지 않은 경우, 제출 요청 당시 세션을 계정별 `cloud-learning/<accountIdHash>/submissions/pending-<submissionId>.classresult`에 별도로 원자적 저장한다. 선택적 사용자용 제출 파일 저장 여부와 무관하다. 큐에는 원본 SHA-256, 기존 게시 스냅샷 ID, 문제 ID, 코드 fingerprint와 idempotency key를 저장한다. 재전송은 원본 해시와 게시본/코드 fingerprint 일치 검증을 통과해야 하며, 이전 큐 항목은 현재 세션의 게시본 및 fingerprint가 동일할 때만 재구성한다. 원본 누락/훼손/불일치는 실패로 남기며 최신 코드로 대체하지 않는다. 업로드한 매니페스트 ID는 큐 재전송의 제출 API 호출 전에 기록한다. 성공 후 내부 원본 파일만 정리하고 사용자용 백업은 보존한다. 제출 성공은 초안 저장 성공으로 간주하지 않는다. 실제 서버 및 다중 PC 검증은 후속이다.

### 로컬 동기화 기록 동시 저장 안전성

`cloud-learning/<accountIdHash>/queue.json` 및 `state.json`은 파일별로 같은 메인 프로세스 내 읽기-수정-쓰기 전체를 직렬화한다. 동일 경로를 공유하는 여러 store 인스턴스에서도 동작하며 계정별/파일별로 독립적이다. 원자적 교체만으로는 여러 문제의 동시 저장에서 이전 읽기 결과가 최신 기록을 덮어쓸 수 있기 때문이다. 읽기 실패는 파일이 존재하지 않는 경우만 초기 상태로 간주한다. 손상된 JSON, 호환되지 않는 큐 버전 또는 잘못된 구조는 `integrity_mismatch`로 중단하고 원본을 보존한다. 이 보장은 단일 메인 프로세스 내의 파일 트랜잭션에 한정되며, 별도 프로세스 및 네트워크 작업 전체의 동시성 제어는 별도 검증 대상이다.

### 신규 제출과 대기열 재전송의 경합 방지

동일 계정의 신규 제출과 큐 재전송은 메인 프로세스의 공통 순차 실행 경로를 사용한다. 수동 제출의 원본 세션은 요청 시 준비하고, 순차 실행 구간에서 최신 큐를 다시 읽는다. 이미 진행 중인 재전송과 겹친 요청만 동일 수강·문제·게시본·코드 fingerprint의 서버 제출 결과를 재사용한다. 이후 별도로 요청한 의도적인 재제출은 새 요청으로 처리한다. 재전송 single-flight는 계정·계정 세대·수강 범위별로 분리하며, 계정 변경 이전 대기 요청은 실행하지 않는다. 기존 큐 항목의 매니페스트 업로드 정보는 POST 전에 보존한다. 이미 발송된 네트워크 요청의 취소 및 별도 프로세스/PC 사이의 경합은 이 메인 프로세스 내 보장에 포함되지 않는다. 신규 온라인 제출의 POST 직전 강제 종료 내구성은 후속 검증 대상이다.

### 신규 온라인 제출의 중단 복구

신규 제출도 첫 네트워크 업로드 전에 계정별 내부 원본 파일 및 SHA-256과 게시본 ID, 코드 fingerprint, submissionId, idempotency key를 `queue.json`에 기록한다. 서버 제출 POST 전에 업로드된 매니페스트 ID/해시/크기/자식 객체를 같은 큐 항목에 원자적으로 기록한다. 성공 응답 후 큐 항목을 제거하고 내부 원본만 정리한다. 응답 손실, 계정 변경 또는 로컬 완료 처리 실패 시 남아 있는 원래 요청으로 재전송하며 최신 편집 코드로 교체하지 않는다. 신규 요청이 서버에서 명시적인 비재시도 4xx 거부를 받은 경우(멱등성 충돌 제외) 자동 재제출하지 않는다. 강제 종료 모의 테스트는 저장 훅 실패 후 서비스 재생성으로 재현하며, 실제 프로세스 종료/전원 차단 검증과 파일 생성 후 큐 등록 전의 고아 원본 정리는 별도다.
