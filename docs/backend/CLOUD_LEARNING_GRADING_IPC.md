# ClassTime 2.0 온라인 학습·제출·재채점 IPC 계약 (Phase 6B · 6C)

> 상태: **설계 확정** (2026-12-09) · 백엔드 계약: [LEARNING_SUBMISSION_API_CONTRACT.md](LEARNING_SUBMISSION_API_CONTRACT.md) · 채점 설계: [ONLINE_GRADING_ARCHITECTURE.md](ONLINE_GRADING_ARCHITECTURE.md)
> 목적: 학생 Student 온라인 학습·제출(Phase 6B)과 교사 Editor 제출 관리·재채점(Phase 6C)의 Main 프로세스 IPC 채널·이벤트·로컬 큐/캐시 계약을 고정한다.

---

## 1. 보안, 역할 경계 및 Preload Sandbox 제약

1. **교사 전용 채점 채널 (`cloud:grading-*`)**:
   - `electron/ipc-security.cjs`의 `teacherChannel` 정규식에 `cloud:grading-` 접두사를 추가한다.
   - 학생 앱(`--student`), 교사 학생 미리보기(`--classtime-preview`), AI 튜터 창, iframe에서는 호출이 거부된다.
2. **학생 전용 학습·제출 채널 (`cloud:learning-*`)**:
   - `electron/ipc-security.cjs`의 `assertAppChannel` 학생 전용 정규식에 `cloud:learning-` 접두사를 추가한다.
   - `page !== 'student'`(교사 Editor 및 학생 미리보기 포함)에서 호출을 거부한다.
3. **`electron/preload.cjs` Sandbox 제약 (`sandbox: true`)**:
   - `preload.cjs`는 Electron 샌드박스에서 실행되므로 로컬 `.cjs` 모듈을 `require`할 수 없다.
   - 따라서 `allow` Set과 이벤트 구독자(`onCloudLearningEvent`, `onCloudGradingEvent`)를 `preload.cjs` 내 **지정된 비인접 블록**에 명시 선언한다(Phase 6B는 `cloud:learning-*` 영역만, Phase 6C는 `cloud:grading-*` 영역만 추가).
4. **민감 정보 비노출**:
   - IPC 응답·이벤트·로그에 액세스 토큰, 리프레시 토큰, 학생 이메일, 타 학생 정보, 비공개 테스트 상세(`visibility === 'hidden'`)를 절대 포함하지 않는다.

---

## 2. 학생 전용 IPC (`cloud:learning-*`, Phase 6B)

모든 채널은 성공 시 `{ ok: true, ... }`, 실패 시 `{ ok: false, error: { code, message, issue?, requestId? } }`를 반환한다.

| 채널 | 요청 `payload` | 주요 응답 필드 | 설명 |
|---|---|---|---|
| `cloud:learning-sync-progress` | `{ enrollmentId, problemId? }` | `items: Array<{ problemId, state, draftRevision, draftObjectId, activeSeconds, hasConflict, remoteNewer }>`, `syncedAt` | 다중 PC 이어가기용 서버 진도·초안 포인터 조회 및 로컬 상태 비교 |
| `cloud:learning-save-draft` | `{ enrollmentId, problemId, reason?: 'autosave'\|'manual'\|'flush', recordVersion?: boolean }` | `saved: boolean, skipped?: boolean, draftRevision?, conflict?: { serverRevision, serverUpdatedAt }` | 디바운스/수동 초안 R2 업로드(변경 파일만) + `PUT .../progress/{problemId}` |
| `cloud:learning-resolve-conflict` | `{ enrollmentId, problemId, resolution: 'keep-local'\|'use-cloud' }` | `draftRevision, applied: boolean, backupSnapshotCreated: boolean` | 충돌 해결 (`use-cloud` 시 로컬 `.classtime` 스냅샷 자동 백업 후 덮어쓰기, `keep-local` 시 `If-Match` 재업로드) |
| `cloud:learning-compare-conflict` | `{ enrollmentId, problemId }` | `problemTitle, localRevision, localSavedAt, serverRevision, serverUpdatedAt, files, summary` | 읽기 전용 로컬 ↔ 클라우드 파일별 코드 비교(Phase 8B) |
| `cloud:learning-record-attempt` | `{ enrollmentId, problemId, outcome, practice, reportedScore, durationMs }` | `queued: boolean, synced: boolean, remainingAttempts?: number` | 정답 확인 결과 서버 보고(오프라인 시 로컬 큐 적재) |
| `cloud:learning-prepare-submit` | `{ enrollmentId, problemIds?: string[] }` | `problems: Array<{ problemId, title, visible, dueAt, isPastDue, hasOpenResubmission, hasSubmission, hasLocalChanges, canSubmit }>` | 제출 전 문제별 상태·마감·재제출 요청·변경 여부 검토 |
| `cloud:learning-submit-problem` | `{ enrollmentId, problemId, alsoSaveLocalResult?: boolean }` | `submission?: { id, order, submittedAt }, queued?: boolean, localResultPath?` | 단일 문제 온라인 제출(멱등키 고정) + 로컬 `.classresult` 동시 생성 |
| `cloud:learning-submit-lesson` | `{ enrollmentId, problemIds: string[], alsoSaveLocalResult?: boolean }` | `total, succeeded, queued, failed: Array<{ problemId, error }>` | 수업 전체/선택 문제 일괄 제출 오케스트레이션 |
| `cloud:learning-retry-queue` | `{ enrollmentId? }` | `processed, remaining, errors` | 오프라인/실패 대기열 수동 재전송 |
| `cloud:learning-list-submissions` | `{ enrollmentId, problemId? }` | `items: Array<{ id, problemId, order, submittedAt, officialGrade, hasFeedback, openResubmission }>` | 내 제출 이력·공식 성적 요약 조회 |
| `cloud:learning-get-submission-detail` | `{ enrollmentId, submissionId }` | `submission, files, publicTests, feedback, resubmissionRequest` | 제출 시점 코드 열람 및 공개 테스트·피드백 조회(hidden 제외) |
| `cloud:learning-list-announcements` | `{ cloudWorkspaceId }` | `items: Array<{ id, title, body, createdAt }>` | 수업 공지사항 목록 조회 |

### 학생 이벤트 (`cloud:learning-event`)
`window.classTime.onCloudLearningEvent(callback)`로 수신:
- `{ type: 'autosave_status' | 'sync_conflict' | 'submit_progress' | 'queue_updated', enrollmentId, problemId?, ... }`

---

## 3. 교사 전용 IPC (`cloud:grading-*`, Phase 6C)

| 채널 | 요청 `payload` | 주요 응답 필드 | 설명 |
|---|---|---|---|
| `cloud:grading-list-submissions` | `{ cloudWorkspaceId, problemId?, enrollmentId?, status?, search?, sort?, cursor?, limit? }` | `items: Array<{ id, enrollmentId, studentName, problemId, problemTitle, order, submittedAt, status, officialScore, maxPoints, passed, isLate, hasFeedback, openResubmission }>`, `page` | 수업별·문제별 제출 목록 및 검색/필터/정렬. `sort`는 `submitted_desc`·`submitted_asc`·`student`(학생 이름 순)·`problem`(문제 순)·`score_desc`·`score_asc`이며, 서버(`api.list_workspace_submissions`)가 **필터된 전체 목록**을 정렬하고 정렬 키를 담은 커서로 다음 페이지를 이어 준다(한 페이지 안에서만 정렬하지 않는다). `status`(`not_submitted`·`submitted`·`pending`·`graded`)는 API 값(`unsubmitted`·`submitted`·`pending_grading`·`graded`)으로 바꿔 보낸다. `problemTitle`은 API에 없으므로 교사 초안(`GET /draft`)에서 채우고, `isLate`(문제의 현재 마감 이후 제출)·`hasFeedback`(`feedbackCount > 0`)은 API 필드로 만든다(M-06F). |
| `cloud:grading-get-submission-detail` | `{ cloudWorkspaceId, submissionId }` | `submission`(`isLate` 포함), `snapshotId, gradingVersion, dueAt, gradingRuns, testResults, grades, feedback, resubmissionRequests` | 제출 상세(hidden 포함 테스트 결과·성적 이력) |
| `cloud:grading-load-submission-code` | `{ cloudWorkspaceId, submissionId }` | `manifest, files: Array<{ path, content, sha256, origin }>` | R2 제출 매니페스트 및 소스 파일 다운로드·SHA-256 검증·열람 |
| `cloud:grading-grade-submission` | `{ cloudWorkspaceId, submissionId, recordAsOfficialGrade?: boolean, confirmLimitedExternal?: boolean }` | `gradingRun, officialGrade?, requiresLimitedConfirm?: boolean` | 제출본 다운로드 → `withOfficialGrading` + `core/gradebook.cjs` `verifySubmission` 실행 → 결과 업로드 |
| `cloud:grading-grade-batch` | `{ cloudWorkspaceId, submissionIds: string[], recordAsOfficialGrade?: boolean, confirmLimitedExternal?: boolean }` | `jobId, total, completed, failed, skippedLimited: string[]` | 선택/전체 제출본 일괄 재채점 + `grading-runs:batch` 업로드 |
| `cloud:grading-cancel-batch` | `{ jobId }` | `cancelled: boolean` | 진행 중인 일괄 재채점 취소(`AbortSignal`) |
| `cloud:grading-record-manual-grade` | `{ cloudWorkspaceId, submissionId, score, passed, reason }` | `officialGrade` | 교사 수동 성적 수정(사유 필수) |
| `cloud:grading-add-feedback` | `{ cloudWorkspaceId, submissionId, body, filePath?, lineStart?, lineEnd? }` | `feedback` | 제출 피드백 작성 |
| `cloud:grading-request-resubmission` | `{ cloudWorkspaceId, submissionId, message, expiresAt? }` | `resubmissionRequest` | 재제출 요청 생성 |
| `cloud:grading-close-resubmission` | `{ cloudWorkspaceId, submissionId, requestId }` | `resubmissionRequest` | 열린 재제출 요청 종료 |
| `cloud:grading-get-gradebook` | `{ cloudWorkspaceId }` | `problems, students: Array<{ enrollmentId, displayName, officialScoreTotal, gradedMaxPointsTotal, problems: Array<{ problemId, status, officialScore, maxPoints, submissionId, isLate, hasFeedback }> }>, problemStats, stats` | 온라인 성적표 조회(기존 로컬 `Gradebook` 성적표·CSV 내보내기와 통합 표시) |
| `cloud:grading-list-announcements` | `{ cloudWorkspaceId, cursor?, limit? }` | `items: Array<{ id, title, body, createdAt, withdrawnAt }>`, `page` | 교사 수업 공지 목록 조회(Phase 8B) |
| `cloud:grading-create-announcement` | `{ cloudWorkspaceId, title, body }` | `announcement` | 교사 수업 공지 작성(Phase 8B) |
| `cloud:grading-update-announcement` | `{ cloudWorkspaceId, announcementId, title, body }` | `announcement, replacedId, withdrawWarning?` | 교사 수업 공지 수정 — 새 공지 작성 후 이전 공지 철회(Phase 8B) |
| `cloud:grading-withdraw-announcement` | `{ cloudWorkspaceId, announcementId }` | `announcement` | 교사 수업 공지 삭제/철회(Phase 8B) |

### 교사 이벤트 (`cloud:grading-event`)
`window.classTime.onCloudGradingEvent(callback)`로 수신:
- `{ type: 'batch_progress' | 'limited_external_confirm' | 'queue_updated', cloudWorkspaceId, jobId?, ... }`

---

## 4. 로컬 오프라인 큐·코드 보존 및 상태 표시 통합

1. **학생 오프라인 큐 (`<userData>/cloud-learning/<accountIdHash>/queue.json`)**:
   - `core/atomic-file.cjs`로 원자적 저장한다.
   - 각 항목은 생성 시점의 `Idempotency-Key` (`requestId` UUID)를 영구 보관해 재시도 시 중복 제출·중복 시도 기록을 원천 방지한다.
2. **상태 표시 통합 (`electron/cloud/status.cjs`)**:
   - 기존 `setQueueProvider` 단일 콜백이 Phase 4B 워크스페이스 동기화 큐와 충돌하지 않도록 다중 큐 프로바이더(`addQueueProvider(name, fn)`) 또는 통합 어댑터로 확장한다.
3. **수업 업데이트 및 충돌 시 코드 보존**:
   - 게시 버전 업데이트 시 Phase 5C에서 연결된 `core/learning.cjs`의 `updateSession`을 그대로 유지한다.
   - 다중 PC 초안 충돌 시 로컬 `.classtime`을 자동 덮어쓰지 않고, 사용자가 클라우드 버전 적용을 선택한 경우에도 먼저 로컬 스냅샷(`snapshots`)을 백업한 뒤 적용한다.
4. **제출 파일 객체**: 제출 매니페스트만 `purpose = 'submission'`이고 소스 파일은 언제나 `student_draft` 객체로 올린다(`electron/cloud/learning/manifest.cjs`). `private.guard_manifest_scope`가 제출 매니페스트의 자식으로 같은 (수업, 수강, 문제)의 `student_draft`만 허용하기 때문이다(Phase 6E 원격 E2E에서 발견·수정).
5. **제출 후 수정 분리**:
   - 제출 직후 `.classtime` 내 학생의 작업 코드는 자유롭게 계속 수정할 수 있으며, 공식 제출본은 R2 불변 매니페스트(`submissions.manifest_object_key`)로 별도 열람한다.

### 자동 저장 요청 경합 방지

동일 계정·수강·문제의 초안 저장 및 명시적 충돌 해결은 메인 프로세스에서 순차 실행하고, 다음 저장은 선행 작업의 응답 리비전을 읽는다. 기존 미해결 충돌이 있으면 자동/일반 저장으로 다시 쓰지 않는다. 계정 변경 전 대기하던 요청은 실행하지 않는다. 자동 저장 cooldown에 걸린 경우 `skipped: true, retryAfterMs`를 반환해 미변경으로 건너뛴 경우와 구분한다. 학생 UI는 같은 수강/문제 화면에서 재예약하고 오래된 화면의 응답을 적용하지 않는다. 스케줄러는 편집 세대가 저장 시작 이후 바뀌었으면 dirty를 유지하고, 동시에 대기한 flush를 직렬화한다. 네트워크 중 이미 발송된 요청 취소, 별도 프로세스, 제출/큐 재전송 경합 및 강제 종료 후 dirty 복구는 별도 검증 대상이다.

### 재실행·재연결 시 미동기화 초안 복구

`cloud:learning-sync-progress`는 로컬 활성 문제의 저장된 코드 fingerprint와 마지막 성공한 초안 fingerprint(첫 저장 전에는 시작 코드), 서버/로컬 revision을 비교해 `needsUpload`를 반환한다. 이 조회는 코드나 서버 초안을 수정하지 않는다. 제외된 과거 문제, 미해결 충돌, 서버가 더 최신인 문제, 게시본 불일치, revision 불일치는 복구 후보에서 제외한다. UI는 수업 재개 및 연결 복구 시 후보에 대해 `cloud:learning-save-draft`의 `reason: 'recovery'`를 순차 요청한다. 메인 프로세스는 같은 문제의 직렬화된 요청 안에서 내용, 현재 로컬 게시본 및 서버 revision을 다시 검증하고 기존 `If-Match` 조건으로만 저장한다. 최신 서버 코드가 확인되면 충돌 해결을 요청하고 덮어쓰지 않는다. 이미 디스크에 저장된 작업만 복구 가능하며, 실제 프로세스 강제 종료·Windows GUI·원격 통합 검증은 별도로 수행한다.

### 로컬 식별자와 클라우드 식별자 분리

학생 IPC의 문제 ID는 기존 학습 파일에 보존되는 로컬 ID (`[A-Za-z0-9_-]{1,100}`)를 받는다. 수강·제출·클라우드 워크스페이스 ID는 계속 UUID만 받는다. 문제 배열의 중복 및 형식 오류를 거부한다. 메인 프로세스에서 계정별 수강 캐시의 문제 매핑을 사용하며 서버로 보낼 ID는 UUID로 검증한다. 클라우드 저장소 및 제출 매니페스트의 workspaceId는 로컬 학습 파일 ID가 아니라 수강 목록/검증된 학생 매니페스트에서 보존한 클라우드 ID를 사용한다. 두 출처가 불일치하면 중단하며 매핑이 없는 비 UUID 로컬 워크스페이스는 재동기화가 필요하다. 기존 UUID 호환 학습 파일은 유지한다. 로컬 코드와 문제 ID 자체를 변경하지 않는다.
