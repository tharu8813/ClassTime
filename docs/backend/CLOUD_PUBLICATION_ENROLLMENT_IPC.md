# ClassTime 2.0 온라인 게시·수강 IPC 계약 (Phase 5B · 5C)

> 상태: **설계 확정** (2026-12-09) · 백엔드 계약: [PUBLICATION_ENROLLMENT_API_CONTRACT.md](PUBLICATION_ENROLLMENT_API_CONTRACT.md)
> 목적: 교사 Editor 게시/수강생 관리 UI(Phase 5B)와 학생 Student 참여/수업 동기화 UI(Phase 5C)의 Main 프로세스 IPC 채널·이벤트·캐시 계약을 고정한다.

---

## 1. 보안 및 역할 경계 (`electron/ipc-security.cjs`, `electron/preload.cjs`)

1. **교사 전용 게시 채널 (`cloud:publish-*`)**:
   - `electron/ipc-security.cjs`의 `teacherChannel(channel, role)`이 이미 `/^(...|cloud:publish-)/`를 포함하고 있다.
   - 학생 앱(`--student`), 교사 학생 미리보기(`--classtime-preview`), AI 튜터 창, iframe에서는 호출이 거부된다.
2. **학생 전용 수강 채널 (`cloud:enrollment-*`)**:
   - `electron/ipc-security.cjs`에 학생 전용 경계 규칙을 추가한다:
     - `page !== 'student'`(교사 Editor 및 학생 미리보기 포함)에서 `cloud:enrollment-*` 호출을 거부한다.
     - `preload.cjs`의 `allow` Set에 모든 `cloud:publish-*`와 `cloud:enrollment-*` 채널을 명시 등록한다.
3. **토큰 및 개인정보 보호**:
   - 모든 IPC 응답·이벤트·로그에는 액세스 토큰, 리프레시 토큰, 사용자 ID(`userId`), 이메일을 포함하지 않는다.
   - 학생에게 내려주는 `.classtime` 및 `cloud:enrollment-*` 응답에는 `teacherNotes`, `referenceCode`, `officialOnly` 테스트, `private_material`이 절대 포함되지 않는다.

---

## 2. 교사 전용 IPC (`cloud:publish-*`, Phase 5B)

모든 채널은 성공 시 `{ ok: true, ... }`, 실패 시 `{ ok: false, error: { code, message, issue?, requestId? } }`를 반환한다.

| 채널 | 요청 `payload` | 주요 응답 필드 | 설명 |
|---|---|---|---|
| `cloud:publish-status` | `{ cloudWorkspaceId }` | `publication: { workspaceId, status, snapshotId, isLive, canJoin, approvalRequired, joinEnabled, scheduledStartAt, scheduledEndAt, activeStudents, pendingStudents, studentLimit, activeJoinCode, currentDraftRevision, publishedDraftRevision, hasUnpublishedChanges }` | 현재 게시 상태·미게시 변경 여부·활성 코드 메타 조회 |
| `cloud:publish-lesson-selection` | `{ cloudWorkspaceId }` | `selection: { workspaceId, snapshotId, sourceDraftRevision, settingsRevision, lessonIds, draftRevision, localRevision, localIds, missingCloudIds, complete }` | 봉인 게시 목록을 동기화된 로컬 수업 ID로 복원 (읽기 전용) |
| `cloud:publish-local-selection` | `{ cloudWorkspaceId, localLessonIds, expectedDraftRevision, expectedLocalRevision, expectedSettingsRevision }` | `publication, snapshot` | 동기화된 로컬 수업 선택을 안전하게 즉시 게시 |
| `cloud:publish-validate` | `{ cloudWorkspaceId? }` | `valid: boolean, issues: Array<{ level: 'error'\|'warning', message, lessonId?, problemId? }>, summary: { lessonsCount, problemsCount, hiddenTestsCount }` | 게시 전 로컬/클라우드 초안 유효성 검사(빈 문제, 평가 모드 충돌 등) |
| `cloud:publish-publish` | `{ cloudWorkspaceId, createSnapshot?: boolean, snapshotId?, lessonIds?: string[], expectedSettingsRevision?: number, approvalRequired?, joinEnabled?, scheduledStartAt?, scheduledEndAt? }` | `publication, snapshot?` | (필요 시 동기화 + 스냅샷 생성 후) 온라인 게시 또는 예약 게시 |
| `cloud:publish-unpublish` | `{ cloudWorkspaceId }` | `publication` | 게시 종료(`offline`) |
| `cloud:publish-settings` | `{ cloudWorkspaceId, approvalRequired?, joinEnabled?, scheduledStartAt?, scheduledEndAt? }` | `publication` | 참여 허용·예약 시각 수정. 비공개 운영에서는 교사 승인 필수, 기존 호환용 approvalRequired 값은 서버에서 true로 강제 |
| `cloud:publish-snapshots` | `{ cloudWorkspaceId, cursor?, limit? }` | `items, page` | 게시 스냅샷 버전 이력 조회 |
| `cloud:publish-join-code-issue` | `{ cloudWorkspaceId, expiresAt?, revokeExisting?: boolean }` | `joinCode: { id, code, expiresAt, createdAt }` | 6자리 입장 코드 발급/재발급(`code` 원문 1회 반환) |
| `cloud:publish-join-code-revoke` | `{ cloudWorkspaceId, joinCodeId }` | `revoked: true` | 활성 입장 코드 폐기 |
| `cloud:publish-enrollments` | `{ cloudWorkspaceId, status?, cursor?, limit? }` | `items: Array<{ id, displayName, status, requestedAt, approvedAt }>, page` | 수강생·승인 대기 목록 조회 |
| `cloud:publish-enrollment-update` | `{ cloudWorkspaceId, enrollmentId, status: 'active'\|'rejected'\|'blocked' }` | `enrollment` | 수강 승인·거절·차단 |
| `cloud:publish-visibility-set` | `{ cloudWorkspaceId, enrollmentId, problemId, visible: boolean }` | `visibility` | 학생별 문제 공개/숨김 설정 |
| `cloud:publish-deadline-set` | `{ cloudWorkspaceId, problemId, dueAt: string \| null }` | `deadline` | 문제별 마감 시각 설정/해제 |

스냅샷 생성은 동기화 성공 응답의 `draftRevision`을 `If-Match`로 전달한다. 동기화하지 않은 경우 연결된 로컬 리비전 또는 원격 게시 상태의 현재 리비전을 사용하며, 유효한 리비전이 없으면 `precondition_failed`로 게시를 중단한다. 동기화 직후 더 최신의 원격 리비전을 다시 가져와 자동 게시하지 않는다.

선택적 `lessonIds`는 새 스냅샷에 포함할 전체 수업의 클라우드 UUID 집합이다(1~500개, 대소문자 무관 중복 불가). 로컬 legacy ID, 빈 배열, 기존 `snapshotId` 또는 `createSnapshot: false`와 동시 지정은 거부한다. 미지정은 기존 전체 초안 게시 방식이다. Main 프로세스는 생성 응답의 `lessonIds`와 `sourceDraftRevision`을 검증하고 일치할 때만 `publication:publish`를 호출한다. 구버전 서버의 확인 누락은 `client_upgrade_required`, 불일치/잘못된 응답은 `invalid_response`로 종료한다. 봉인만 완료된 미게시 스냅샷은 자동 삭제하지 않는다. 이 IPC는 교사 전용이며 기존 채널 경계를 유지한다. 실제 UI의 수업 UUID 매핑, 현재 게시 집합 복원, 동시 게시 및 학생 데이터 보존 검증은 후속이다.

### 교사 이벤트 (`cloud:publish-event`)
`window.classTime.onCloudPublishEvent(callback)`로 수신:
- `{ type: 'published' | 'unpublished' | 'snapshot_created' | 'join_code_issued' | 'join_code_revoked' | 'enrollment_updated' | 'publish_error', cloudWorkspaceId, at, ... }`

---

## 3. 학생 전용 IPC (`cloud:enrollment-*`, Phase 5C)

| 채널 | 요청 `payload` | 주요 응답 필드 | 설명 |
|---|---|---|---|
| `cloud:enrollment-join` | `{ code }` | `enrollment: { id, workspaceId, lessonTitle, status, isLive, approvalRequired, snapshotId, versionNumber }` | 6자리 입장 코드로 수업 참여 신청/즉시 입장 |
| `cloud:enrollment-list` | `{ cursor?, limit? }` | `items, page, cached: boolean, updatedAt?` | 내 참여 수업 목록(오프라인 시 계정 캐시 반환) |
| `cloud:enrollment-withdraw` | `{ enrollmentId }` | `enrollment` | 수강 취소 |
| `cloud:enrollment-open` | `{ enrollmentId, password?, name?, startOver? }` | `opened` (기존 `student:file` (`op: 'open'`) 호환 결과 + `cloud: { enrollmentId, snapshotId, versionNumber, syncedAt }`) | 온라인 수업 다운로드·로컬 `.classtime` 캐시 생성/병합 후 열기. 이 PC에서 바로 열 수 없는 예전 잠금 파일이면 열지 않고 `{ needsPassword: true, title, offline }`를 돌려준다(아래 "계정으로 바로 열기") |
| `cloud:enrollment-sync` | `{ enrollmentId }` | `updated: boolean, previousVersion?, currentVersion?, preservedProblemsCount` | 게시된 수업 변경 사항 확인 및 학생 코드·진도 보존 병합 |
| `cloud:enrollment-status` | `{}` | `activeEnrollment: { enrollmentId, snapshotId, versionNumber, isLive, lastSyncedAt, offlineCached } \| null` | 현재 열린 온라인 수업의 동기화 상태 |

### 학생 이벤트 (`cloud:enrollment-event`)
`window.classTime.onCloudEnrollmentEvent(callback)`로 수신:
- `{ type: 'download_progress' | 'lesson_updated' | 'enrollment_status_changed' | 'sync_error', enrollmentId, at, ... }`

---

### 계정으로 바로 열기 (2026-12-15)

- 온라인 강의 파일은 로그인한 계정의 표시 이름으로 만들고, 비밀번호는 무작위로 정해 이 PC의 Windows 보안 저장소에만 둔다(`setUpForAccount`). 학생에게 이름·비밀번호를 묻지 않는다. 계정 이름이 바뀌면 다음에 열 때 파일의 이름도 맞추며 학생 ID와 서명 키는 그대로다.
- 예전 버전에서 이름·비밀번호를 정했고 이 PC에 로그인이 저장되지 않은 파일은 한 번만 확인한다. `name`+`password`가 맞으면 로그인을 저장해 다음부터 바로 연다.
- 비밀번호를 잊었으면 `startOver: true`(온라인일 때만)로 새 파일을 만들어 온라인에 저장된 답안으로 이어간다. 예전 파일은 지우지 않고 같은 폴더에 `.previous-<시각>.classtime`으로 남기며, 그 수강의 동기화 상태만 초기화한다.
- 계정으로 만든 파일에서는 저장된 로그인 지우기를 거부한다(지우면 열 방법이 없다). Windows 보안 저장소를 쓸 수 없는 PC에서는 예전처럼 이름과 비밀번호를 정한다.
- 이 PC의 같은 Windows 사용자로 ClassTime에 로그인한 상태여야 한다. 다른 계정의 파일은 계정별 폴더로 나뉘어 열리지 않는다.

---

## 4. 학생 로컬 캐시(`.classtime`) 및 진도 보존 정책

1. **캐시 경로**: `app.getPath('userData')/cloud-lessons/<accountIdHash>/<enrollmentId>.classtime`
   - 계정 전환 시 다른 학생의 캐시에 접근하지 않도록 `accountIdHash`(SHA-256 앞 16자)로 디렉터리를 격리한다.
2. **표준 `.classtime` 조립 (`core/classtime-file.cjs`, `core/assessment-policy.cjs` 재사용)**:
   - 서버에서 받은 `student_manifest` 및 파일 객체를 기반으로 `projectPublicProblem` / `assertPublicProblem` 검증을 통과한 워크스페이스 객체를 구성한다.
   - 기존 `core/classtime-file.cjs`의 `encodeFresh` + `lockFresh` 흐름(또는 학생 계정 로컬 잠금 규칙)을 사용해 표준 `.classtime` 파일로 원자적 저장(`core/atomic-file.cjs`)한다.
3. **수업 변경 사항 자동 동기화 및 진도 보존**:
   - 서버의 `snapshotId` 또는 `versionNumber`가 로컬 캐시의 `distribution.metadata.contentVersion`보다 크면 새 게시본을 내려받아 `fresh` `.classtime` 버퍼를 조립한 뒤, 기존 `electron/learning-ipc.cjs`의 `updateLesson` 병합 로직을 재사용한다.
   - 학생이 작성한 풀이 코드, 학습 진도, 정답 확인 횟수(`checkCount`)는 절대 삭제하거나 초기화하지 않으며, 업데이트 전 상태는 로컬 작업 기록(`history`)에 보관한다.
4. **오프라인 호환성**:
   - 온라인 수업 목록에서 한 번 연 수업은 오프라인 상태에서도 로컬 캐시 `.classtime`으로 열기·코드 실행·정답 확인이 가능해야 한다.
   - 기존 로컬 `.classtime` 파일 직접 열기 및 교사 `workspace:publish`(파일 내보내기) 기능은 그대로 유지한다.

게시 선택 복원 IPC는 열린 연결 워크스페이스의 계정·충돌·동기화 상태를 확인한다. 로컬 수정이 있으면 먼저 동기화해야 하며, 봉인 게시 집합 → 일치 리비전의 초안 ID 매핑 → 현재 게시 포인터 및 리비전 재확인 순으로 조회한다. 조회 도중 계정/파일/로컬 리비전 변경도 거부한다. 현재 초안에서 삭제된 게시 수업은 `missingCloudIds`, `complete: false`로 명시한다. 조회 실패를 빈 게시 집합으로 바꾸지 않는다. 반환 `settingsRevision`은 추후 선택 게시의 기준으로 사용하며, 실제 쓰기 IPC 통합 및 UI는 #172 이후에 진행한다.

선택 수업 게시에는 `expectedSettingsRevision`(선택 편집 전에 조회한 게시 설정 리비전, 양의 안전한 정수)이 필수다. Main은 값을 자동 갱신하거나 충돌 시 재시도하지 않는다. 스냅샷 생성의 `draftRevision`과 게시 포인터 전환의 `expectedSettingsRevision`은 별개다. 오래된 설정 리비전은 409 `revision_conflict`로 종료하며 봉인된 미게시 스냅샷은 보존한다. 기존 전체 게시 호출은 호환성을 위해 생략 가능하다. UI는 현재 게시 집합 조회와 함께 얻은 설정 리비전을 사용해야 한다.

### 로컬 수업 선택 게시

새 `cloud:publish-local-selection`은 교사 창에서만 호출하며 선택 편집 전에 받은 초안/로컬/게시 설정 리비전을 모두 요구한다. 조회를 반복하여 기존 게시 집합 복원 완전성 및 세 리비전을 비교하고, local ID를 정확히 cloud UUID로 변환한 다음 선택 수업만 로컬에서 검증한다. 다른 미게시 수업의 미완성 문제는 검증 대상이 아니다. 이미 게시된 수업이 현재 초안에서 사라진 상태, 기존 예약 게시 설정, 동기화되지 않은 로컬 변경, 계정/파일 변경은 쓰기를 거부한다. 자동 동기화나 최신 리비전 자동 재시도 대신 동기화 후 다시 선택하도록 한다. 스냅샷의 If-Match와 선택 확인 응답, 포인터 전환의 expectedSettingsRevision을 재사용하며, 스냅샷 생성 후 로컬 상태도 재확인한다. 경합으로 생성만 된 스냅샷은 보존한다. 실제 UI는 선택 제거의 명시적 확인 및 새로고침 UX를 구현해야 한다. 기존 전체 게시 및 오프라인 IPC는 유지한다.

### 교사 개별 수업 게시 UI

게시 관리의 기본 게시 경로는 `cloud:publish-lesson-selection` 조회 후 `cloud:publish-local-selection` 호출이다. 최초에는 아무 수업도 선택하지 않고, 기존 게시본이 있으면 복원된 수업만 선택한다. 전체 선택은 명시적 동작이며 같은 조건부 게시 API를 사용한다. 미게시 수업의 전체 초안 검사는 참고 정보로 분리한다. 제외될 기존 게시 수업 수를 표시하고 게시 전 명시적 확인을 받는다. 불완전한 복원, 예약 게시, 조회 실패, 동기화 필요 상태에서 쓰기를 막고 실패 후에는 수동 새로고침을 요구한다. 기존 전체 게시 IPC는 호환용으로 유지하되 신규 UI에서 자동 호출하지 않는다. 동기화 필요 시 기존 워크스페이스 동기화 UI를 이용한 뒤 게시 관리 화면을 다시 연다. 실제 Electron GUI/원격 검증은 후속이다.

### 개별 게시 수업 제외 및 재포함 시 학습 데이터 보존

현재 게시본에 포함되지 않은 수업의 문제는 학생의 활성 학습 목록에서 제외하지만, 로컬 세션은 문제별 코드, 진도, 확인 횟수, 파일 구조 변경, 학생 추가 파일·폴더 및 외부 프로젝트 스냅샷을 `archived`에 보존한다. 동일 문제 ID가 재포함되면 현재 교사 권한을 다시 검증하여 복원하고, 더 이상 허용되지 않는 파일은 보관 상태로 유지한다. 활성 문제의 이후 업데이트에는 오래된 보관 기록을 임의 적용하지 않는다. 기존 보관 기록의 선택적 필드 누락은 허용한다. 잠금 해제 없이 다운로드한 새 게시본은 기존 파일을 덮어쓰지 않고 스테이징한다. DB 회귀 테스트는 선택 제외 및 재포함 시 동일 수강 관계·입장 코드·초안 객체·시도·제출·공식 성적 및 저장소 참조의 보존과 제외 문제 쓰기 차단을 검증한다. 이 테스트는 폐기 가능한 로컬 DB에서만 실행한다.
