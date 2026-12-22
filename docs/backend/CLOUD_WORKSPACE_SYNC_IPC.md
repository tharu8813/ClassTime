# ClassTime 2.0 클라우드 워크스페이스 저장·동기화 IPC 계약 (Phase 4B → Phase 4C)

> 상태: **Phase 4D 통합 완료(원격 dev E2E 검증)** · UI(Phase 4C) ↔ 동기화 엔진(Phase 4B) ↔ 백엔드(Phase 4A) 통합 기준 문서
> 구현 위치: `electron/cloud/sync/*`, `electron/preload.cjs`, `core/workspace-store.cjs` (`user_version = 5`, `cloud_link`)

## 1. 보안 및 역할 경계
- 모든 `cloud:workspace-*` 채널은 `electron/ipc-security.cjs`의 교사 경계(`teacherChannel`)로 보호됩니다.
  - 학생 앱(`--student`), 교사 학생 미리보기(`--classtime-preview`), AI 튜터 창, iframe에서는 호출이 거부됩니다.
- 응답, 이벤트, 로그에는 **액세스 토큰, 리프레시 토큰, 비밀번호, 사용자 ID(`userId`)**가 포함되지 않습니다.
- 로컬 `.classworkspace`가 항상 기준 원본이며, 충돌 시 자동으로 덮어쓰지 않습니다.

## 2. IPC 채널 (`window.classTime.invoke(channel, payload)`)

모든 채널은 성공 시 `{ ok: true, ... }`, 실패 시 `{ ok: false, error: { code, message, requestId? } }`를 반환합니다.

| 채널 | 요청 `payload` | 주요 응답 필드 | 설명 |
|---|---|---|---|
| `cloud:workspace-status` | `{}` (생략 가능) | `status: { linked, cloudWorkspaceId, lastSyncedRevision, lastSyncedAt, localRevision, hasLocalChanges, accountMismatch, hasConflict, conflict, autoSync, queue }` | 현재 열린 워크스페이스의 클라우드 연결·동기화 상태 |
| `cloud:workspace-list` | `{ cursor?, limit? }` | `items, page, cached, updatedAt?` | 클라우드 워크스페이스 목록(오프라인 시 계정 캐시 반환) |
| `cloud:workspace-upload` | `{ title?, organizationId?, transferId? }` | `status: 'synced' \| 'conflict', cloudWorkspaceId, draftRevision, link` | 현재 열린 `.classworkspace`를 클라우드로 최초 업로드 및 연결 |
| `cloud:workspace-sync` | `{ force?, transferId? }` | `status: 'synced' \| 'up_to_date' \| 'remote_newer' \| 'conflict', ...` | 증분 동기화(변경 엔티티·새 블롭만 전송). 열린 파일을 서버본으로 바꾸지 않고 `remote_newer`로 알리며, 화면은 교사가 동의하면 `cloud:workspace-open`으로 불러온다 |
| `cloud:workspace-pull` | `{ transferId? }` | `status: 'pulled' \| 'up_to_date' \| 'conflict', backupPath?, ...` | 원격 변경 가져오기(적용 전 자동 로컬 백업 생성) |
| `cloud:workspace-download` | `{ cloudWorkspaceId, targetPath?, title?, transferId? }` | `status: 'downloaded', targetPath, cloudWorkspaceId, draftRevision, link` | 클라우드 워크스페이스를 새 `.classworkspace`로 내려받고 연결 |
| `cloud:workspace-export` | `{ cloudWorkspaceId, targetPath?, title?, transferId? }` | `status: 'downloaded', targetPath, link: null` | 연결 없는 순수 오프라인 `.classworkspace`로 내보내기 |
| `cloud:workspace-conflict-resolve` | `{ strategy, copyTargetPath?, transferId? }` | `status: 'resolved', strategy, ...`, 로컬 파일이 바뀌었으면 `workspace`, `revision`, `cloud` 포함 | 충돌 해결 (`keep_local_save_remote_copy`, `replace_local_with_remote`, `force_push_local_over_remote`, `save_local_copy_and_pull`) |
| `cloud:workspace-cancel` | `{ transferId }` | `cancelled: boolean` | 진행 중인 업로드/다운로드/동기화 취소 (`sync_cancelled`) |
| `cloud:workspace-unlink` | `{}` | `unlinked: boolean` | 로컬 워크스페이스 보존한 채 클라우드 연결만 해제 |
| `cloud:workspace-delete` | `{ cloudWorkspaceId }` | `data` | 클라우드 워크스페이스 휴지통 이동 |
| `cloud:workspace-restore` | `{ cloudWorkspaceId }` | `data` | 클라우드 휴지통 복원 |
| `cloud:workspace-purge` | `{ cloudWorkspaceId }` | `data` | 휴지통의 클라우드 워크스페이스 영구 삭제(되돌릴 수 없음). 이 PC의 파일은 지우지 않음 |
| `cloud:workspace-versions` | `{ cloudWorkspaceId, cursor?, limit? }` | `items, page` | 클라우드 초안 버전 목록 |
| `cloud:workspace-version-create` | `{ cloudWorkspaceId, label? }` | `data` | 현재 초안 버전 스냅샷 생성 |
| `cloud:workspace-backups` | `{ cloudWorkspaceId, cursor?, limit? }` | `items, page` | 클라우드 백업 목록 |
| `cloud:workspace-backup-create` | `{ cloudWorkspaceId }` | `data` | 클라우드 백업 생성 |
| `cloud:workspace-storage-usage` | `{}` | `usage: { limitBytes, usedBytes, reservedBytes, pendingDeleteBytes, overBytes }` | 계정 저장 용량 조회 |
| `cloud:workspace-queue-state` | `{}` | `items, pending` | 현재 계정의 오프라인 동기화 대기열 상태 |
| `cloud:workspace-queue-retry` | `{ id? }` | `retried` | 보류·실패된 대기열 항목 재시도 |
| `cloud:workspace-queue-flush` | `{}` | `processed` | 대기열 즉시 전송 |
| `cloud:workspace-auto-sync` | `{ enabled?, debounceMs? }` | `autoSync: { enabled, debounceMs }` | 자동 동기화 설정 조회·변경(교사 앱은 켠 채로 시작, 공동 관리 검토 모드는 꺼짐) |
| `cloud:workspace-sync-status` | `{ workspaceId? }` | `status` | `cloud:workspace-status` 별칭(4C UI용) |
| `cloud:workspace-trash` | `{ cursor?, limit? }` | `items, page` | 휴지통 워크스페이스 목록 조회 |
| `cloud:workspace-create` | `{ title, description?, settings?, organizationId? }` | `filename, workspace, revision, cloud` | 새 클라우드 워크스페이스 생성 후 로컬 캐시 연결·열기 |
| `cloud:workspace-open` | `{ workspaceId \| cloudWorkspaceId }` | `filename, workspace, revision, cloud` | 클라우드 워크스페이스 다운로드·최신화 후 열기 |
| `cloud:workspace-rename` | `{ workspaceId \| cloudWorkspaceId, title }` | `workspace` | 클라우드 워크스페이스 이름 변경 |
| `cloud:workspace-duplicate` | `{ workspaceId \| cloudWorkspaceId, title? }` | `workspace, skippedObjectCount` | 클라우드 워크스페이스 복제 |
| `cloud:workspace-import-local` | `{ step: 'pick' }` 또는 `{ path, title?, organizationId?, duplicateMode?, transferId? }` | 선택 정보 또는 `cloudWorkspaceId, targetPath, sourcePreserved` | 로컬 `.classworkspace` 선택·업로드(원본 파일 불변) |
| `cloud:workspace-export-local` | `{ workspaceId \| cloudWorkspaceId, targetPath?, title?, transferId? }` | `path, targetPath, cloudWorkspaceId` | 클라우드 워크스페이스를 새 `.classworkspace`로 내보내기 |
| `cloud:workspace-conflict-detail` | `{ workspaceId \| cloudWorkspaceId }` | `conflict: { workspaceId, local, cloud, diffs, conflict }` | 4C 충돌 해결 대화상자용 로컬/클라우드 비교 정보 |
| `cloud:workspace-quota` | `{}` (생략 가능) | `usage` | `cloud:workspace-storage-usage` 별칭(4C UI용) |

## 3. 실시간 이벤트 (`onCloudWorkspaceEvent` / `onCloudWorkspaceChange`)

`window.classTime.onCloudWorkspaceEvent(callback)` (`cloud:workspace-event`) 및 `window.classTime.onCloudWorkspaceChange(callback)` (`cloud:workspace-changed`)로 동일 페이로드를 수신합니다. `callback`은 구독 해제 함수를 반환합니다. 이벤트 페이로드 공통 필드: `{ type, at, queue, cloudWorkspaceId?, ... }`.

- `transfer_progress`: `{ transferId, phase, step?, totalSteps?, blobIndex?, blobTotal?, loaded?, total?, blobsCompleted?, bytesTotal?, bytesCompleted?, bytesUploaded?, deduplicatedCount? }`
- `synced`: `{ transferId, draftRevision, backupPath? }`
- `downloaded`: `{ transferId, draftRevision, linked }`
- `conflict_detected`: `{ conflict: { cloudWorkspaceId, localRevision, baseDraftRevision, remoteDraftRevision, remoteEtag, detectedAt, summary, items } }`
- `conflict_resolved`: `{ strategy, draftRevision? }`
- `transfer_cancelled`: `{ transferId }`
- `queue_updated`: `{}`
- `sync_error`: `{ transferId, code }`

## 4. 충돌 해결 전략 (`strategy`)

1. `keep_local_save_remote_copy`: 로컬 파일은 한 바이트도 건드리지 않고, 서버본을 `copyTargetPath`에 새 `.classworkspace`로 저장합니다.
2. `replace_local_with_remote` (4C 별칭: `use_cloud`): 현재 로컬 파일의 자동 백업을 먼저 생성한 뒤, 서버본을 새 로컬 리비전(`cloud-pull`)으로 적용합니다.
3. `save_local_copy_and_pull` (4C 별칭: `save_copy`): 로컬 사본을 `copyTargetPath`에 저장하고 자동 백업을 만든 뒤, 서버본을 현재 파일에 적용합니다.
4. `force_push_local_over_remote` (4C 별칭: `keep_local`): 현재 로컬 상태를 원격 최신 `remoteDraftRevision` 위에 강제 반영합니다.

가져오기 UI는 호출마다 생성한 UUID `transferId`로 진행 이벤트를 구분한다. `blobsCompleted`와 `bytesCompleted`는 서버 저장 확인 후 누적하며 중복 재사용을 포함한다. `bytesUploaded`는 중복 재사용을 제외한 신규 저장 용량이다. 파일 처리 완료 뒤 초안 메타데이터 저장이 별도로 진행된다. 기존 파일별 `loaded`/`total` 이벤트는 전송 시도 상태이며 누적 완료량으로 간주하지 않는다.
