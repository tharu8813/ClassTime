# Phase 6C — ClassTime Editor 온라인 제출 관리·채점·재채점 UI/UX

당신은 **Phase 6C(ClassTime Editor)** 담당이다. 목표: 교사가 온라인 수업의 학생별 학습/제출 현황과 제출 코드를 열람하고, 기존 공통 채점 엔진(`core/gradebook.cjs` + `withOfficialGrading` + `ClassTimeSandbox.exe`)으로 개별·일괄 공식 재채점을 수행한 뒤 공식 성적·수동 수정·피드백·재제출 요청을 기록하고 기존 성적표와 통합 관리할 수 있도록 Editor Main/Renderer 기능을 구현한다.

## 먼저 읽을 것
1. `AGENTS.md`, `docs/roadmaps/PHASE_6_DEVELOPMENT_PLAN.md`
2. `docs/backend/LEARNING_SUBMISSION_API_CONTRACT.md`, `docs/backend/CLOUD_LEARNING_GRADING_IPC.md`
3. `docs/backend/ONLINE_GRADING_ARCHITECTURE.md`, `docs/SHARED_ENGINE.md`, `docs/UI_DESIGN_SYSTEM.md`
4. Skills: `classtime-grading`, `classtime-workspace`, `classtime-security`

## 담당 범위 (이 밖의 파일 수정 금지)
- `electron/cloud/grading/**` (신규: `client.cjs`, `runner.cjs`, `service.cjs`, `ipc.cjs`)
- `electron/cloud/status.cjs` (필요 시 다중 큐 프로바이더 `addQueueProvider` 확장만)
- `electron/ipc-security.cjs` (교사 전용 `cloud:grading-` 규칙 추가만)
- `electron/preload.cjs` (`cloud:grading-*` 채널 `allow` Set 추가 및 `onCloudGradingEvent` 노출 — Phase 6C 전용 블록만)
- `electron/main.cjs` (`registerCloudGradingHandlers` 등록 및 `gradebookApi`/`getToolchains`/`dbService` 전달 줄만 추가)
- `src/shared/cloud-grading-*.mjs` (신규)
- `src/teacher-workspace.mjs`, `src/teacher.html`
- `tests/cloud-grading-*.test.cjs`, `tests/helpers/cloud-grading-fake-server.cjs`

## 핵심 구현 요구사항
1. **교사 전용 IPC 및 역할 경계 (`cloud:grading-*`)**:
   - `CLOUD_LEARNING_GRADING_IPC.md` §3의 11개 채널과 `cloud:grading-event`를 구현한다.
   - 학생 앱·미리보기·AI 창에서는 호출이 거부되어야 한다.
2. **제출 관리 및 코드 열람**:
   - 수업별·학생별·문제별 제출 목록(미제출/제출완료/채점대기/채점완료 상태), 검색, 필터, 정렬 UI를 제공한다.
   - 제출 매니페스트 및 소스 파일을 R2에서 다운로드해 SHA-256 무결성 검증 후 읽기 전용 코드 뷰어로 표시한다.
3. **기존 공통 엔진 기반 개별·일괄 공식 재채점 (`runner.cjs`)**:
   - 절대 자체 채점기를 새로 구현하지 말고, 반드시 `core/official-security.cjs`의 `withOfficialGrading` 컨텍스트 안에서 `core/gradebook.cjs`의 `verifySubmission`을 호출해 재채점한다.
   - R2 제출 매니페스트와 파일을 `verifySubmission`이 요구하는 `{ id, manifest, session }` + 교사 원본 `authority` 워크스페이스 형태로 변환해 전달한다.
   - Java Swing / Visual Studio / DB 등 `limited = true` 문제가 포함된 경우, `limited_external_confirm` 이벤트로 교사의 명시적 확인(`confirmLimitedExternal`)을 받은 경우에만 실행한다.
   - 일괄 재채점은 진행률 이벤트(`batch_progress`)와 `AbortSignal` 취소를 지원하며, 결과는 `POST /v1/workspaces/{wsId}/grading-runs:batch` (최대 25건/요청, `recordAsOfficialGrade: true`)로 업로드한다.
4. **수동 성적 수정·피드백·재제출 요청·성적표 통합**:
   - 수동 성적 수정 시 필수 사유(`reason`) 입력, 전체 또는 파일/줄 단위 피드백 작성, 재제출 요청 생성(만료 시각·사유)·종료 UI를 구현한다.
   - `GET /v1/workspaces/{wsId}/gradebook` 결과를 기존 로컬 `Gradebook` 성적표·통계·CSV 내보내기 흐름과 일관되게 통합 표시한다.

## 금지 사항
- `core/gradebook.cjs`, `core/official-security.cjs`, `core/runtime/**`, `native/**`, `electron/cloud/publish/**`, `electron/cloud/sync/**` 수정 금지
- `workers/`, `supabase/`, 학생 앱(`src/student*`) 파일 수정 금지
- 학생 이메일 등 민감 개인정보 노출 금지, 비격리 호스트 실행 폴백 금지

## 검증 및 보고
- 가짜 HTTP 서버 기반 `node --test tests/cloud-grading-*.test.cjs` (제출 목록/필터, SHA-256 검증 코드 열람, `withOfficialGrading` + `verifySubmission` 재채점, `limited` 외부 채점 승인, 일괄 `:batch` + 취소, 수동 성적·피드백·재제출 요청, IPC 역할 경계)
- `npm test`, `npm run build:ui`, `npm.cmd run agent:check`, `node scripts/classtime-skills.cjs sync`
- 완료 보고는 `AGENTS.md` 10장 형식(한국어)으로 작성.
