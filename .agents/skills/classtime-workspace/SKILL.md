---
name: classtime-workspace
description: ClassTime 워크스페이스·수업·문제와 수업 파일 작업 안내. 교사 .classworkspace(SQLite), 학생 .classtime, 제출 .classresult 형식과 배포(workspace:publish는 파일 내보내기)·학생 열기·제출·가져오기 흐름, 문제 형식과 평가 모드, 그리고 Supabase에 구축만 된 클라우드 초안(workspaces·lessons·problems·tests·project nodes)·불변 게시 스냅샷·게시·입장 코드·수강·공유 구조와 아직 없는 온라인 게시·참여·동기화 연동 규칙을 다룬다. 수업·문제 모델, 배포, 파일 형식, 수업 참여, 동기화 작업에 사용한다. Use for ClassTime workspace, lessons, problems, .classtime/.classworkspace/.classresult, publishing, sync.
metadata:
  owner: classtime
  surveyed: "2026-12-08"
  supabase-migration: "20261209140000"
  status: "local files & cloud workspace sync (Phase 4D) and online publish/enrollment (Phase 5D) deployed to dev; Phase 6 student autosave/multi-PC sync/submission deployed to dev and verified by remote E2E 18/18"
---

# ClassTime 워크스페이스와 수업

## 언제 사용하나

- 수업·문제·테스트 모델(`core/workspace.cjs`, `core/course-v2.cjs`, `core/quiz.cjs`)을 바꿀 때
- 배포·학생 파일·제출 파일 흐름이나 형식을 고칠 때
- 온라인 게시, 수업 참여(코드로 입장 등), 클라우드 동기화를 설계할 때

## 현재 상태 (2026-12-08 조사)

상태 표기: **[구현]** 데스크톱에서 동작 · **[DB만]** Supabase에 구축됨, 프로그램 연동 없음 · **[미구현]**

- **설계 확정(STEP 10):** 로컬 파일이 기준 원본, 클라우드 초안은 `draft_revision` 낙관적 동시성, 충돌 시 자동 덮어쓰기 금지, 온라인 수업도 로컬 `.classtime`으로 받는다: [docs/backend/OFFLINE_SYNC.md](../../../docs/backend/OFFLINE_SYNC.md), ADR-0007.
- **[구현] 파일 기반 수업 흐름 전체:** [references/file-flow.md](references/file-flow.md). "배포"(`workspace:publish`)는 학생용 `.classtime` 파일을 **디스크에 저장**하는 기능이고, 전달은 USB·학교 파일 공유다. 렌더러는 네트워크가 막혀 있다.
- **[DB만] 클라우드 초안:** `public.workspaces`(결제 계정·기관 소유, `draft_revision`), `public.lessons`, `public.problems`(유형 7종, 평가 모드 learning·assignment·assessment), `public.problem_private_materials`(교사 전용), `public.problem_project_nodes`, `public.problem_tests`(public·hidden), `public.workspace_libraries`, `public.problem_libraries`, `public.workspace_shares`(clone·edit·grade). 하위 표 변경 시 트리거가 `draft_revision`을 올린다. 로컬 ID용 `legacy_id` 열이 있다.
- **[DB만] 게시·수강:** 불변 `public.publication_snapshots`(학생용·비공개 매니페스트 분리, 봉인 후 불변)와 `public.publication_snapshot_problems`(시도 한도 기본 10), 워크스페이스당 하나인 `public.publications`(offline·scheduled·published), `public.join_codes`(6자리 코드 HMAC만), `public.enrollments`(pending·active·blocked·withdrawn·rejected), 공개 범위·마감·공지·접속 표. 상태 뷰 `public.publication_status`.
- **[구현·미배포] 클라우드 워크스페이스 API(Phase 4A):** `workers/api/src/routes/workspaces.ts`, `db/workspaces.ts`, 계약 [WORKSPACE_API_CONTRACT.md](../../../docs/backend/WORKSPACE_API_CONTRACT.md), 마이그레이션 `20261208130100`(저장소 `pending_migrations`).
- **[구현, Mock API 검증] 데스크톱 클라우드 저장·동기화 엔진(Phase 4B):** `core/workspace-store.cjs` `user_version 5`(`cloud_link`), `electron/cloud/sync/*`(R2 저장소 클라이언트, 증분 diff·중복 방지, 오프라인 대기열 `cloud-queue.sqlite`, 계정별 캐시 격리, 409 충돌 감지·해결, `cloud:workspace-*` 교사 IPC). IPC 계약: `docs/backend/CLOUD_WORKSPACE_SYNC_IPC.md`.
- **[구현] 교사 Editor 온라인 워크스페이스 UI/UX (Phase 4C):** 시작 화면 클라우드 관리·휴지통·가져오기/내보내기·새 워크스페이스 저장 방식 선택·저장/동기화 상태 표시·오프라인/충돌 해결 UI·저장 용량/구독 카드(`src/shared/cloud-workspace-client.mjs`, `src/shared/cloud-workspace-ui.mjs`, `src/teacher-workspace.mjs`, `electron/preload.cjs`의 `cloud:workspace-*`·`cloud:entitlements` 경계).
- **[구현·dev 배포·원격 E2E] 학생 온라인 학습 동기화 (Phase 6A~6D, 6E 통합 2026-12-09):** 자동 저장(변경 파일만 업로드, `PUT /v1/enrollments/{id}/progress/{problemId}` + `If-Match` 초안 리비전), 다중 PC 이어가기, 409 충돌 시 로컬 유지/클라우드 적용(스냅샷 백업), 오프라인 큐, 문제별·수업 전체 제출과 `.classresult` 로컬 백업: `electron/cloud/learning/*`, `src/shared/cloud-learning-*.mjs`. 학생 .classtime의 로컬 문제 ID는 클라우드 UUID로 바꿔 보낸다(`withCloudProblemIds`). 원격 E2E 18/18([docs/backend/REMOTE_DEPLOYMENT_PHASE_6E.md](../../../docs/backend/REMOTE_DEPLOYMENT_PHASE_6E.md)). 남은 한계: 충돌 대화 상자는 첫 충돌 문제만 처리한다.
- **[미구현]:** 게시·입장 코드 API, 예약 게시 시작 작업자, 학생 온라인 학습 화면(Phase 5). R2 원격 버킷은 비어 있다.
- 문서: `docs/backend/DATABASE_SCHEMA.md` 3.5–3.6, 관계는 `docs/backend/DATABASE_RELATIONSHIPS.md` 4–5장.

## 관련 시스템

- 교사: `electron/workspace-ipc.cjs`, `src/teacher-workspace.mjs`, `core/workspace-store.cjs`, `core/package-engine.cjs`
- 학생: `electron/learning-ipc.cjs`, `src/student-workspace.mjs`, `core/classtime-file.cjs`, `core/student-files.cjs`
- [DB만]: 위 Supabase 표 (`classtime-database`), 파일 본문은 R2(`classtime-storage`), 기관 소속(`classtime-education`), 게시 한도(`classtime-license`)

## 작업 절차

1. `docs/FILE_FORMAT.md`와 [references/file-flow.md](references/file-flow.md)를 읽는다.
2. 형식을 바꾸면 **읽기 호환**을 먼저 설계한다: 이전 파일 읽기, 새 필드 기본값, 버전 번호(`SCHEMA_VERSION`, `.classtime` 형식 2/3, SQLite `user_version`).
3. 학생에게 가는 데이터는 반드시 `core/assessment-policy.cjs`의 `projectPublicProblem`/`assertPublicProblem`을 거친다.
4. 쓰기는 `core/atomic-file.cjs`/`core/publish-new-file.cjs`를 쓴다(임시 파일 → fsync → 이름 바꾸기, 기존 파일 덮어쓰기 방지).
5. 온라인 기능은 로컬 흐름을 그대로 두고 추가한다. 먼저 `classtime-database` 재검증으로 표를 확인하고, 로컬 문서 ↔ 클라우드 표 매핑(`legacy_id`, 문제 유형·평가 모드 값)과 충돌 해결 규칙을 문서화한 뒤 `classtime-storage`, `classtime-backend` 절차로 구현한다.
6. 학생에게 가는 매니페스트(`student_manifest_key`)와 교사 전용 매니페스트(`private_manifest_key`)를 섞지 않는다. 숨은 테스트·교사 메모·정답은 비공개 쪽에만.

## 개발 규칙

- 교사 전용 데이터(교사 메모, `referenceCode`, 비공개 테스트, 퀴즈 원본 정답, 전교생 제출)는 학생 파일·업로드 대상에 들어가지 않는다.
- 기존 학생 코드를 수업 업데이트·복원·충돌 해결로 지우지 않는다(스냅샷 유지).
- 확인 횟수는 되돌리기로 줄지 않는다(`docs/FILE_FORMAT.md` 부정행위 완화).
- 동기화를 만들 때 로컬 파일이 원본이다. 서버 사본과 충돌하면 사용자에게 선택을 맡기고 자동 덮어쓰기하지 않는다.
- 문서 모델 변경은 학생·교사·미리보기 세 호출 경로 모두 테스트한다(`docs/SHARED_ENGINE.md`).

## 금지 사항

- `workspace:publish`를 온라인 게시로 설명하거나 서버 업로드를 끼워 넣기(별도 기능으로 설계)
- 교사 원본 `.classworkspace` 전체를 클라우드에 업로드
- 이전 형식 읽기 지원 제거
- 학생 파일 헤더(평문)에 학생 이름 등 개인정보 추가
- 존재하지 않는 게시·참여 API를 코드에서 호출, DB 표가 있다고 온라인 게시를 [구현]으로 기록
- 봉인된 게시 스냅샷을 고치는 흐름(새 스냅샷을 만들고 `public.publications`의 포인터만 바꾼다)

## 검증 절차

- `node --test tests/workspace.test.cjs tests/workspace-store.test.cjs tests/classtime-file.test.cjs tests/package-engine.test.cjs tests/offline-workflow.test.cjs tests/publish-new-file.test.cjs tests/teacher-workspace.test.cjs`
- 샘플 열기: `samples/*.classtime`
- 형식 변경 시 이전 버전 픽스처(`tests/fixtures`)로 읽기 테스트 추가

## 관련 Skills와 문서

- ClassTime: `classtime-grading`, `classtime-storage`, `classtime-database`, `classtime-education`, `classtime-security`
- 문서: `docs/FILE_FORMAT.md`, `docs/SHARED_ENGINE.md`, `docs/PRODUCT_SPEC.md`(v0.2, 오래됨)

## 참조 파일

- `references/file-flow.md`
- `core/workspace.cjs`, `core/course-v2.cjs`, `core/quiz.cjs`, `core/assessment-policy.cjs`, `core/package-engine.cjs`, `core/classtime-file.cjs`, `core/submission.cjs`
- `electron/workspace-ipc.cjs`, `electron/learning-ipc.cjs`
- `docs/backend/DATABASE_SCHEMA.md`(3.5–3.6), `docs/backend/DATABASE_RELATIONSHIPS.md`

- 선택 수업 게시의 교사 IPC는 `cloud:publish-publish`에 선택적 `lessonIds`(전체 공개 대상 cloud UUID 집합)를 받는다. 빈 배열/중복/잘못된 ID/기존 snapshotId와 동시 지정은 거부한다. Main 프로세스는 실제 봉인된 수업 목록 및 초안 리비전 확인이 일치할 때만 게시 포인터를 변경한다. 구버전 서버의 확인 누락은 게시 중단으로 처리하고 기존 전체 게시 호출은 보존한다. 서버 확인 응답(#168), 현재 게시 집합 복원 및 교사 UI는 별도 통합/검증이 필요하다.

- 개별 게시 로컬 ID 매핑: `electron/cloud/publish/lesson-index.cjs`의 초안 범위/리비전 검증, `legacyId` 우선 식별 규칙을 사용한다. 미존재 게시 수업을 `missingCloudIds`로 보존하고 복원 불완전 상태에서 임의 재게시 금지. 아직 UI/IPC 연결 전이다.

- `cloud:publish-lesson-selection`은 승인 교사 창 전용 읽기 IPC다. 깨끗하게 동기화된 연결 워크스페이스에서 봉인 집합과 초안 매핑을 읽고 게시 포인터·설정/초안 리비전 및 로컬 파일/계정 재확인 후 최소 DTO만 반환한다. 불완전 복원은 명시하고 자동 게시하지 않는다. 쓰기 통합 및 UI는 별도.

- 선택 게시 요청에는 선택 편집 전 관측한 `expectedSettingsRevision` 필수. 스냅샷의 초안 리비전과 구분하며, 실패 시 최신 리비전으로 자동 재시도하지 않는다. 기존 전체 게시 호환 경로는 유지한다.

- `cloud:publish-local-selection`은 조회 당시 세 리비전(초안/로컬/게시 설정)과 전체 local ID 집합을 요구한다. 깨끗한 링크 및 복원 완전성을 재확인하고 선택 수업만 검증, 정확한 UUID 매핑 및 봉인 확인 후 조건부 게시한다. 로컬 변경·예약·복원 누락·충돌 시 자동 동기화/재시도/수업 제거 금지. 교사 UI 연결 전이다.

- 교사 게시 UI는 최초 선택 없음, 기존 봉인 집합 복원, 명시적 전체 선택/제외 확인, 정확한 세 리비전 전달을 지킨다. 조회 실패·복원 불완전·예약·로컬 미동기화에서 전체 초안 게시로 자동 폴백 금지. 전체 초안 검사는 참고로만 표시하고 선택 수업 검증은 쓰기 IPC가 담당한다. 실패 후 수동 새로고침 필요.

- 개별 게시에서 빠진 문제는 `core/learning.cjs` updateSession으로 보관한다. 기존 보관 형식에 선택적 sourceEdits/studentProject/deletedCodes/project를 보존하고 동일 문제 ID 재포함 시 현재 교사 정책·파일 ID 충돌·외부 스냅샷 검증 후 활성화한다. 이전 보관을 활성 문제에 임의 재적용하지 않는다. DB의 학습 기록·공식 성적·수강 관계·입장 코드·참조 객체는 게시본 교체로 삭제하지 않는다. 회귀 검증은 폐기 가능한 DB와 synthetic 로컬 파일에서 수행한다.

- 학생 오프라인 제출 큐는 제출 요청 시점 원본을 고정한다. 미업로드 매니페스트 재전송 시 계정별 내부 `.classresult` SHA-256, 게시 스냅샷 ID 및 코드 fingerprint를 검증하고 원본 누락/훼손 시 최신 코드를 대신 제출하지 않는다. 제출 결과는 초안 저장 fingerprint를 갱신하지 않는다. 사용자용 백업과 내부 재전송 원본을 구분한다.

- 학생 learning queue/state 저장은 동일 경로의 메인 프로세스 내 read-modify-write를 직렬화하고, 존재하지 않는 파일만 초기값으로 처리한다. 손상된 로컬 기록을 빈 큐/상태로 대체하거나 덮어쓰지 않는다. 파일 트랜잭션 직렬화와 원격 요청 동시성 제어는 별개다.

- 동일 계정·수강·문제 초안 저장/충돌 해결은 순차 실행한다. cooldown skip은 retryAfterMs로 구분하고 재예약하며, 저장 시작 뒤 새 편집을 완료 처리하지 않는다. 기존 충돌은 명시적 해결 전 일반 저장을 차단하고 대기 작업의 계정/화면 변경을 검증한다.

- 수업 재개/재연결 시 활성 로컬 문제의 저장 코드와 마지막 초안 fingerprint(첫 저장 전 시작 코드)를 비교해 needsUpload를 판단한다. 미해결 충돌/서버 최신/게시본 불일치/제외 문제는 자동 복구 대상에서 제외하고 reason=recovery의 직렬화된 서버 revision 재확인 및 If-Match로만 쓰기한다. 디스크 미저장 내용까지 복구된다고 보장하지 않는다.

- 신규 제출 및 큐 재전송은 계정별 순차 실행을 공유하고 재전송 범위별 single-flight를 사용한다. 겹쳐 요청된 동일 수강/문제/게시본/fingerprint만 성공 receipt를 재사용하며 이후 의도적인 재제출을 차단하지 않는다. 큐 항목의 업로드 정보를 POST 전에 보존하고 대기 요청의 계정 세대를 확인한다.

- 신규 온라인 제출도 네트워크 업로드 전 원본과 멱등성 키를 지속 큐에 기록하고, POST 전 정확한 매니페스트 정보를 저장한다. 응답 후 완료 처리까지 실패하면 같은 요청으로 복구한다. 명시적인 신규 비재시도 4xx 거부를 자동 재제출로 바꾸지 않는다. 실제 전원 차단 내구성을 모의 테스트 결과만으로 단정하지 않는다.

- 기존 로컬 문제 ID는 학생 IPC에서 legacy ID 규칙으로 검증하고 계정별 캐시에서 서버 UUID로 변환한다. 수강/제출 UUID 검증은 유지한다. 클라우드 저장소와 제출 manifest의 workspaceId는 수강 목록/학생 매니페스트의 클라우드 ID를 사용하고 로컬 파일 ID와 구분한다.
