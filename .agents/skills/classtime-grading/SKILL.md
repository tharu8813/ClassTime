---
name: classtime-grading
description: ClassTime 채점·학습 진행 작업 안내. 학생 "정답 확인"(학습용, core/learning.cjs)과 교사 "공식 성적" 재채점(core/gradebook.cjs)의 차이, 실행·채점 엔진(problem-execution, judge, AppContainer 샌드박스, 퀴즈, DB·외부 IDE 채점), 확인 횟수 정책, 제출 반영 규칙, 성적표 CSV·통계, 그리고 Supabase에 구축만 된 온라인 학습 진행·시도·제출·채점 실행·성적·피드백·재제출 표와 요약 뷰(앱 연동 없음)의 규칙을 다룬다. 문제 풀이, 제출, 자동 채점, 점수, 진도, 학습 데이터 작업에 사용한다. Use for ClassTime grading, judge, attempts, submissions, gradebook, statistics.
metadata:
  owner: classtime
  surveyed: "2026-12-08"
  supabase-migration: "20261209140000"
  status: "local grading implemented; Phase 6 online submission + teacher-local official regrading deployed to dev and verified by remote E2E 18/18 (2026-12-09)"
---

# ClassTime 채점과 학습 진행

## 언제 사용하나

- 정답 확인, 확인 횟수, 피드백 수준, 진도 해제 규칙을 바꿀 때
- 실행·채점 엔진, 언어 어댑터, 채점 규칙을 고칠 때
- 제출 가져오기, 재채점, 성적표, 통계를 다룰 때
- 성적·학습 데이터를 서버로 보내는 기능을 설계할 때

## 현재 상태 (2026-12-08 조사)

상태 표기: **[구현]** 데스크톱에서 동작 · **[DB만]** Supabase에 구축됨, 프로그램 연동 없음 · **[미구현]**

- **설계 확정(STEP 10):** 온라인 제출도 공식 채점은 교사 PC의 공통 엔진이 하고 결과만 `public.grading_runs`·`public.grades`에 기록한다(서버 채점 없음). API: [docs/backend/API_CONTRACT.md](../../../docs/backend/API_CONTRACT.md) 2.6, 로드맵 Phase 6.
- **[구현] 로컬:** 학습용 확인, 공식 재채점, 성적표 CSV, 제출 비교·검증 이력. [references/grading-pipeline.md](references/grading-pipeline.md)
- **[구현·dev 배포·원격 E2E] 온라인 제출·재채점 (Phase 6A~6D, 6E 통합 2026-12-09):** 학생 정답 확인 기록·제출은 `electron/cloud/learning/*`(오프라인 큐·멱등키, `snapshotId` 필수), 교사 제출 목록·코드 열람·`withOfficialGrading` + `core/gradebook.cjs` `verifySubmission` 공식 재채점(개별·`grading-runs:batch` 최대 25건)·수동 성적·줄 단위 피드백·재제출 요청은 `electron/cloud/grading/*`. 서버는 채점하지 않고 결과만 기록한다. 학생 응답에는 `hidden` 테스트가 없다. 교사 제출 목록은 제출 시각·학생·문제·점수 순 정렬을 서버가 전체 목록 기준으로 하고, `마감 후`(문제의 현재 마감 이후 제출)·`피드백` 표시는 API 필드(`isLate`·`feedbackCount`)로 만든다. 원격 E2E 18/18([docs/backend/REMOTE_DEPLOYMENT_PHASE_6E.md](../../../docs/backend/REMOTE_DEPLOYMENT_PHASE_6E.md)).
- **[DB만] 온라인 학습·채점 구조:**
  - `public.student_progress`(상태 not_started·in_progress·locally_passed·completed, 초안 리비전, 클라이언트 보고 학습 시간 — **공식 근거 아님**), `public.problem_attempts`(결과 6종, `counted`·`practice`), `public.submissions`(전역 `submission_order`)
  - `public.grading_runs`(source teacher_local·trusted_server, `engine_version`), `public.grading_test_results`(public·hidden), `public.grades`(manual·verified_run, 추가 전용, 최신이 현재 — 뷰 `public.current_official_grades`)
  - `public.student_feedback`(줄 단위), `public.resubmission_requests`, 시도 한도·소진 동작은 게시 스냅샷(`public.publication_snapshot_problems`)에 고정
  - 요약 뷰 `public.student_problem_summary`, `public.student_grade_summary`
  - 트리거가 학습 맥락(활성 수강·라이브 게시·보이는 문제)·마감·시도 한도·채점 권한·만점 이하를 강제한다.
- **[미구현]:** 제출 업로드, 서버 채점(`trusted_server`) 작업자, 교사 앱 → 서버 성적 업로드, 온라인 성적 게시·실시간 모니터링(`docs/REWORK.MD` 1.3에서 v1.0 제외).

## 관련 시스템

- `core/runtime/*`, `core/sandboxed-runner.cjs`, `core/windows-sandbox.cjs`, `core/quiz.cjs`, `core/db/*`, `core/external-ide/*`
- `core/learning.cjs`, `core/gradebook.cjs`, `core/official-security.cjs`, `core/assessment-policy.cjs`
- `electron/learning-ipc.cjs`, `electron/gradebook-ipc.cjs`, `electron/run-ipc.cjs`

## 작업 절차

1. 변경이 학습용 확인인지 공식 채점인지 먼저 구분한다. 공통 실행은 `core/runtime/problem-execution.cjs` 하나만 고친다(`docs/SHARED_ENGINE.md`).
2. 실행 격리·자원 제한에 영향이 있으면 `docs/RUNTIME_DESIGN.md`와 `classtime-security`를 읽는다.
3. 정책 값을 추가하면 `core/workspace.cjs` `normalizeSettings` 허용 목록과 기본값, 교사 설정 UI, 학생 투영을 함께 바꾼다.
4. 학생·교사·미리보기 세 경로의 회귀 테스트를 추가한다.
5. 서버로 성적을 보낼 때는 `verifications` 기반 공식 점수만, 교사 동작으로 보낸다. DB에서는 `public.grading_runs`(`source='teacher_local'`, `engine_version`)를 먼저 기록하고 그 실행을 근거로 `public.grades`(`source='verified_run'`)를 추가한다. 수동 조정은 `manual` + `reason`.
6. 학생 앱의 정답 확인 결과는 `public.problem_attempts`·`public.student_progress`(학습 기록)로만 보낸다. 성적 표에 쓰지 않는다.

## 개발 규칙

- 공식 점수는 교사 원본 기준 재실행 결과뿐이다. 학생 파일의 점수·확인 결과·타임라인을 성적 근거로 쓰지 않는다.
- 공식 채점은 `withOfficialGrading`/`assertOfficialIsolation` 경계 안에서 실행한다.
- 채점 환경 오류는 학생 시도로 세지 않는다.
- 확인 횟수는 되돌리기·복원으로 줄지 않는다(`keepCharges`).
- 학생 코드 실행은 UI 프로세스에서 직접 하지 않는다. 네트워크 없이 실행한다.
- AI는 점수를 매기지 않는다. 제출물의 프롬프트 인젝션은 표시만 한다(`core/ai-guard.cjs` `scanSubmission`).

## 금지 사항

- 학생 측 결과를 공식 점수로 업로드·저장(`public.student_progress`·`reported_score`를 성적 근거로 쓰기)
- 숨은 테스트(`visibility='hidden'`) 결과 상세를 학생 API로 반환
- 비공개 테스트·원본 정답을 학생 파일이나 학생 대상 API 응답에 포함
- 샌드박스 우회 실행 경로 추가, 시간·메모리 제한 해제
- 실제 학생 제출을 테스트 픽스처로 사용

## 검증 절차

- 핵심: `node --test tests/learning.test.cjs tests/gradebook.test.cjs tests/problem-execution.test.cjs tests/runtime-judge.test.cjs tests/quiz.test.cjs tests/anti-cheat.test.cjs tests/assessment-policy.test.cjs`
- 격리: `tests/sandboxed-runner.test.cjs`, `tests/windows-sandbox.test.cjs`, `tests/official-security.test.cjs`
- 전체: `npm.cmd test` (Windows에서 직렬 실행, 오래 걸림)

## 관련 Skills와 문서

- ClassTime: `classtime-workspace`, `classtime-security`, `classtime-testing`, `classtime-education`
- 문서: `docs/RUNTIME_DESIGN.md`, `docs/SHARED_ENGINE.md`, `docs/FILE_FORMAT.md`, `docs/COMPETITION_DESIGN.md`

## 참조 파일

- `references/grading-pipeline.md`
- `core/runtime/problem-execution.cjs`, `core/runtime/judge.cjs`, `core/runtime/grading-rules.cjs`, `core/learning.cjs`, `core/gradebook.cjs`, `core/official-security.cjs`
- `docs/backend/DATABASE_SCHEMA.md` (3.7), `docs/backend/DATABASE_FUNCTIONS.md`


- Editor 공식 채점은 작업을 시작한 계정과 로그인 세대를 기억한다. 전환 시 단건·일괄 실행을 취소하고 이전 결과의 추가 업로드와 IPC 반환을 차단한다. 이미 전송된 작업의 권한은 Worker와 DB에서 확인한다.


- F3f review-only candidate (#201): manual grade replay uses a private transactional receipt with current session/scope checks and an actor/workspace/submission/request key; do not rely on Worker Cache for write deduplication. The production route is unchanged. See [promotion gates](../../../docs/backend/MULTI_TEACHER_PROMOTION_GATES.md) for CI evidence and the still-open revision/concurrent distinct-key gate.

- F3f-1b DB candidate: the logical revision spans all submissions for a workspace/enrollment/problem, not just the selected file; the review manual write compares it under a transaction lock. Decimal-string revision 0 means ungraded. The transitional review HTTP caller is not yet strict; do not claim full concurrency protection until the displayed-snapshot client contract and individual/batch verified grading writers share the same lock and revision check. See [promotion gates](../../../docs/backend/MULTI_TEACHER_PROMOTION_GATES.md).

- F3f-1b-2 review candidate: read the official cell score, selected submission history and decimal grade revision from the same snapshot. Manual writes require that displayed revision, never a refreshed value at save time. On revision_conflict refresh the form without automatic write retry. Non-review contracts remain unchanged. Individual/batch verified-run coordination and Windows UI evidence remain open.

- F3f-1b-3a: reviewed verified runs have a candidate DB RPC using the same logical-cell lock as manual grade writes. Receipt identity covers the actor and complete request digest. A stale official run cannot persist a result; non-official evidence does not advance the grade revision. Single/batch HTTP and Electron transport must be connected before claiming complete protection. DEVFLOW_STOP.

- F3f-1b-3b: review single and batch verified grading writes require the decimal expectedRevision and use durable per-run requestId receipts. Single stale writes return 409 revision_conflict; batch reports it per item without replaying a cached envelope. The existing Editor verified-run caller must be wired in the next stage; do not bypass the required revision. See [promotion gates](../../../docs/backend/MULTI_TEACHER_PROMOTION_GATES.md).

- F3f-1b-3c: capture the grade revision before execution per submission; single UI passes its displayed revision and preserves it across limited confirmation. Never refresh the expected revision while uploading. Keep per-item batch conflict IDs and distinguish completed execution from saved results. The reviewed single response carries the exact grade for that run. No automatic stale retry. CI and actual Windows UI evidence remain separate gates.


## 실시간 학습 현황 (2026-12-14)

학생 presence heartbeat(25초, TTL 75초)와 `deferredGrading` 문제의 교사 실시간 채점은 학생 `submissions`를 만들지 않고 불변 초안 리비전 포인터(`live_review_snapshots`)와 추가 전용 결과(`live_review_grades`)에 기록한다. 오래된 리비전·동시 채점은 409 `revision_conflict`. 구현·규칙: `docs/backend/LIVE_LEARNING_MONITOR.md`. 마이그레이션 `20261214090000`은 원격 미적용.
