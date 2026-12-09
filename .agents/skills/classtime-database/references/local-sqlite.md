# 로컬 SQLite 스키마 (구현됨)

출처 코드가 기준이다. 아래는 2026-12-08 시점 요약이며, 다르면 코드를 믿고 이 문서를 고친다.

## `.classworkspace` (교사 워크스페이스)

- 열기: `core/workspace-database.cjs` (`APPLICATION_ID = 0x43545753`)
- 생성·마이그레이션: `core/workspace-store.cjs` `constructor` / `migrate()`
- 현재 `PRAGMA user_version = 5`, 모든 표 `STRICT`

| 표 | 추가된 버전 | 열 | 용도 |
|---|---|---|---|
| `revisions` | 1 (+`outline` 열은 4) | `revision` PK, `workspace_id`, `document`(JSON), `digest`, `created_at`, `reason`, `outline` | 워크스페이스 문서의 저장 이력. 최대 80개 유지(`retainedRevisions`) |
| `current` | 1 | `singleton` PK `CHECK(singleton = 1)`, `revision` → `revisions(revision)` | 현재 리비전 포인터 |
| `deployments` | 2 | `id` PK, `content_hash`, `document`, `digest`, `manifest`, `created_at` | 학생용 배포 이력 |
| `students` | 3 | `id` PK, `document`, `status` | 학생 명단·서명 키 |
| `submissions` | 3 | `id` PK, `profile_id`, `student_id`, `workspace_id`, `document`, `manifest`, `received_at`, `score`, `status` | 가져온 제출 |
| `verifications` | 3 | `id` PK, `submission_id`, `document`, `created_at` | 재채점 결과 이력 |
| `approvals` | 3 | `id` PK, `profile_id`, `target_id`, `action`, `created_at` | 교사 승인 기록 |
| `imports` | 3 | `source` PK | 이전 성적 DB 이관 표시(`legacy-gradebook`) |
| `cloud_link` | 5 | `singleton` PK `CHECK(singleton = 1)`, `cloud_workspace_id`, `account_id_hash`, `last_synced_revision`, `last_synced_digest`, `last_synced_at`, `remote_etag`, `meta` | 클라우드 워크스페이스 연결 상태(`electron/cloud/sync`) |
| `secrets` | 필요 시 생성 | `name` PK, `document` | 복구 키(`recovery`), 교사 비밀번호 검증자. `core/workspace-store.cjs`, `core/workspace-password.cjs` |

규칙(코드에서 확인):
- 스키마 변경과 이관은 `BEGIN IMMEDIATE` 한 트랜잭션으로 커밋하고, 쓰기 잠금을 잡은 뒤 버전을 다시 읽는다.
- 마이그레이션 전후 `validateIntegrity()`로 기록을 검사한다(`core/workspace-integrity.cjs`).
- 이전 DB(`.grades.sqlite`, `learning.sqlite`)에는 절대 쓰지 않는다.
- 롤백 시 이미 끝난 트랜잭션에 `ROLLBACK`을 다시 던지지 않는다(`rollback()` 헬퍼).

## 이전 버전 DB (읽기 전용 이관 대상)

| 파일 | 모듈 | 버전 | 표 |
|---|---|---|---|
| `<워크스페이스>.grades.sqlite` | `core/gradebook.cjs` | 2 | `students`, `submissions`, `verifications`, `approvals` |
| 앱 데이터 `learning.sqlite` | `core/learning-store.cjs`, `core/legacy-progress.cjs` | 1 | `profiles`, `sessions`, `snapshots`, `timeline` |

## 학생 `.classtime`

SQLite가 아니다. 바이너리 헤더 + gzip/AES-GCM 본문. `docs/FILE_FORMAT.md`와 `classtime-workspace` Skill을 본다.

## DB 문제 채점용 MySQL/MSSQL

수업 문제의 채점 대상 DB이며 ClassTime 자체 데이터 저장소가 아니다. `core/db/*`, 테스트 `tests/db-*.test.cjs`, CI `.github/workflows/phase5-db-integration.yml`.
