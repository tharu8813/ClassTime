# Phase 6B — ClassTime Student 온라인 학습 동기화 및 제출 UI/UX

당신은 **Phase 6B(ClassTime Student)** 담당이다. 목표: 온라인 수강 학생이 여러 PC와 오프라인 환경에서 문제를 풀고, 변경 파일만 디바운스 자동 저장하며, 다중 PC 충돌 해결·문제별/수업 전체 온라인 제출(로컬 `.classresult` 동시 백업)·제출 이력 및 피드백 조회를 수행할 수 있도록 Student Main/Renderer 기능을 구현한다.

## 먼저 읽을 것
1. `AGENTS.md`, `docs/roadmaps/PHASE_6_DEVELOPMENT_PLAN.md`
2. `docs/backend/LEARNING_SUBMISSION_API_CONTRACT.md`, `docs/backend/CLOUD_LEARNING_GRADING_IPC.md`
3. `docs/backend/ONLINE_GRADING_ARCHITECTURE.md`, `docs/SHARED_ENGINE.md`, `docs/UI_DESIGN_SYSTEM.md`
4. Skills: `classtime-workspace`, `classtime-grading`, `classtime-storage`, `classtime-security`

## 담당 범위 (이 밖의 파일 수정 금지)
- `electron/cloud/learning/**` (신규: `client.cjs`, `autosave.cjs`, `queue.cjs`, `manifest.cjs`, `service.cjs`, `ipc.cjs`)
- `electron/cloud/status.cjs` (필요 시 다중 큐 프로바이더 `addQueueProvider` 확장만)
- `electron/ipc-security.cjs` (학생 전용 `cloud:learning-` 규칙 추가만)
- `electron/preload.cjs` (`cloud:learning-*` 채널 `allow` Set 추가 및 `onCloudLearningEvent` 노출 — Phase 6B 전용 블록만)
- `electron/main.cjs` (`registerCloudLearningHandlers` 등록 줄만 추가)
- `src/shared/cloud-learning-*.mjs` (신규)
- `src/student-workspace.mjs`, `src/student.html`
- `tests/cloud-learning-*.test.cjs`, `tests/helpers/cloud-learning-fake-server.cjs`

## 핵심 구현 요구사항
1. **학생 전용 IPC 및 역할 경계 (`cloud:learning-*`)**:
   - `CLOUD_LEARNING_GRADING_IPC.md` §2의 11개 채널과 `cloud:learning-event`를 구현한다.
   - `electron/ipc-security.cjs`에서 `page !== 'student'`(교사 Editor 및 학생 미리보기 창 포함) 호출을 차단한다.
2. **디바운스 자동 저장 및 비용 최적화**:
   - 타이핑 유휴 15~30초 디바운스 + 문제당 최소 60초 간격 제한 + 문제 전환·정답 확인·제출·창 종료 시 즉시 플러시.
   - 파일 단위 SHA-256 비교로 변경된 파일과 `student_draft` JSON 매니페스트만 R2에 업로드한다(미변경 파일 재업로드 금지).
   - `PUT /v1/enrollments/{id}/progress/{problemId}`에 `If-Match` 헤더를 전송한다.
3. **다중 PC 이어가기 및 충돌 해결**:
   - 수업 열기/동기화 시 서버 진도(`GET .../progress`)와 로컬 `.classtime` 상태를 비교한다.
   - `409 revision_conflict` 또는 원격 리비전이 더 최신인 경우 로컬 코드를 **절대 자동 덮어쓰지 않고** 충돌 UI를 표시하며, `use-cloud` 선택 시에도 먼저 로컬 `.classtime` 스냅샷(`snapshots`)을 자동 백업한다.
4. **오프라인 풀이·재연결·수업 업데이트 보존**:
   - 오프라인 상태의 정답 확인(`attempts`)·제출(`submissions`)은 `<userData>/cloud-learning/<accountIdHash>/queue.json`에 `core/atomic-file.cjs`로 원자 저장하며, 생성 시점의 `Idempotency-Key` UUID를 영구 보존한다. 온라인 복구 또는 수동 재시도 시 동일 키로 재전송한다.
   - 게시 업데이트 시 기존 Phase 5C(`electron/cloud/enrollment/service.cjs`) + `core/learning.cjs` `updateSession` 코드 보존 흐름을 유지한다.
5. **제출 전 검토·문제별/일괄 제출·사후 수정 분리**:
   - 제출 전 문제별 변경 상태·공개 여부·마감 시각·열린 재제출 요청을 표시한다.
   - 제출 시 R2 `submission` 매니페스트는 동일 문제의 기존 `student_draft` 파일 객체를 재참조해 불필요한 파일 재업로드를 막고, 동시에 로컬 `.classresult` 백업 파일도 생성한다.
   - 제출 후에도 학생은 `.classtime` 작업 코드를 자유롭게 수정할 수 있으며, "내 제출 기록" 화면에서 제출 시점 코드·공식 성적·공개 테스트 결과(hidden 제외)·피드백·재제출 요청을 열람할 수 있게 한다.

## 금지 사항
- `core/learning.cjs`, `core/classtime-file.cjs`, `core/gradebook.cjs`, `electron/cloud/enrollment/**`, `electron/cloud/sync/**` 수정 금지
- `workers/`, `supabase/`, 교사 Editor(`src/teacher*`) 파일 수정 금지
- 렌더러 네트워크 허용(CSP 완화), 토큰/이메일/hidden 테스트 상세 노출 금지
- 기존 오프라인 `.classtime` 열기·정답 확인·`.classresult` 내보내기 동작 변경 금지

## 검증 및 보고
- 가짜 HTTP 서버 기반 `node --test tests/cloud-learning-*.test.cjs` (자동 저장, 409 충돌·스냅샷 백업, 오프라인 큐 멱등 재시도, 다중 파일 제출, 마감/횟수 제한 UI, IPC 역할 경계)
- `npm test`, `npm run build:ui`, `npm.cmd run agent:check`, `node scripts/classtime-skills.cjs sync`
- 완료 보고는 `AGENTS.md` 10장 형식(한국어)으로 작성.
