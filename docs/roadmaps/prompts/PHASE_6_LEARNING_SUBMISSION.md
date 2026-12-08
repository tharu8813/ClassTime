# Phase 6 — 온라인 학습·제출·교사 재채점

> **분할 안내**: Phase 6은 병렬 개발을 위해 5개 하위 단계로 분할되었다. 전체 계획은 [../PHASE_6_DEVELOPMENT_PLAN.md](../PHASE_6_DEVELOPMENT_PLAN.md)를, 실제 실행은 아래 독립 프롬프트를 사용한다.
> - [PHASE_6A_LEARNING_SUBMISSION_BACKEND.md](PHASE_6A_LEARNING_SUBMISSION_BACKEND.md) — 백엔드 (Supabase M-06A/B/C · Worker API · R2 스코프)
> - [PHASE_6B_STUDENT_LEARNING_SUBMISSION.md](PHASE_6B_STUDENT_LEARNING_SUBMISSION.md) — ClassTime Student (자동 저장 · 다중 PC 동기화 · 제출 UI/IPC)
> - [PHASE_6C_EDITOR_GRADING_MANAGEMENT.md](PHASE_6C_EDITOR_GRADING_MANAGEMENT.md) — ClassTime Editor (제출 관리 · 로컬 공식 재채점 · 성적표 UI/IPC)
> - [PHASE_6D_INTEGRITY_SECURITY_VERIFICATION.md](PHASE_6D_INTEGRITY_SECURITY_VERIFICATION.md) — 무결성 · 채점 신뢰성 · 보안 검증
> - [PHASE_6E_INTEGRATION_E2E_VERIFICATION.md](PHASE_6E_INTEGRATION_E2E_VERIFICATION.md) — 최종 통합 · 원격 dev 배포 · E2E 검증

당신은 **Phase 6** 담당이다. 목표: 온라인 수강 학생의 진행·시도·제출을 서버에 기록하고, 교사가 기존 공통 엔진으로 재채점해 공식 성적을 기록하게 한다.

## 먼저 읽을 것
`docs/backend/API_CONTRACT.md` 2.6, `docs/backend/OFFLINE_SYNC.md` 4·7·8장, `docs/SHARED_ENGINE.md`, Skills `classtime-grading`, `classtime-testing`, `classtime-security`.

## 담당 범위
`workers/api/src/{routes,services,db}/{progress,attempts,submissions,grading,gradebook}*`, `supabase/migrations/`(M-06 `api.submit`), `supabase/tests/`, `electron/cloud/submit.cjs`·`receive-submissions.cjs`, Student 제출 경로·Editor 온라인 제출 받기 화면, 테스트.

## 세부 과제
1. 진행 보고(`If-Match`), 시도 기록, 제출(`Idempotency-Key` = `request_id`, 마감·횟수·가시성 검사).
2. 제출 시 로컬 `.classresult`도 함께 생성(온라인 실패 대비).
3. 교사: 제출 목록·내려받기 → 기존 가져오기·`core/gradebook.cjs` 재채점 → `grading_runs`(`teacher_local`)·`grading_test_results`·`grades` 기록, 피드백, 재제출 요청, 성적표.
4. 학생 응답에서 hidden 테스트 상세 제외.

## 테스트·완료 조건
중복 제출 방지, 오프라인 제출 재전송, 마감 경과, 다른 학생 접근 거부, **Student·Editor 두 경로 공통 엔진 회귀**.

## 하지 말 것
서버에서 학생 코드 실행, 공통 엔진 동작 변경(필요하면 별도 PR), 게시 로직(5) 변경.

## 공통 규칙 (모든 Phase 공통 — 그대로 지킬 것)
- 저장소: ClassTime. 먼저 `AGENTS.md`를 읽고 그 규칙이 이 프롬프트보다 우선한다. 설계 기준은 `docs/backend/BACKEND_ARCHITECTURE.md`, ADR(`docs/backend/adr/`), 로드맵 `docs/roadmaps/CLASSTIME_2_DEVELOPMENT.md`.
- 최신 `origin/main`에서 새 worktree·브랜치를 만든다. `main`에 직접 커밋·병합하지 않는다. 커밋·푸시·PR은 사용자가 요청했을 때만.
- **담당 범위 밖의 기능을 만들지 않는다.** 다른 Phase의 API·화면·마이그레이션이 필요하면 직접 만들지 말고 가짜(Mock)로 대신한 뒤 보고서에 "필요한 선행 작업"으로 적는다. 이미 있는 헬퍼·모듈을 찾은 뒤에 새로 만든다.
- 공유 파일은 로드맵 2.1 표의 규칙만 따른다(소유 Phase가 아니면 항목 추가만).
- API 계약은 `docs/backend/openapi.yaml`이 기준이다. 계약을 바꿔야 하면 같은 PR에서 YAML·`docs/backend/API_CONTRACT.md`를 고치고 이유를 적는다. 구현한 경로만 `x-status: implemented`.
- 금지(원격): 원격 Supabase 쓰기·마이그레이션 적용, secret 생성·등록, Worker 배포, R2 객체 쓰기·삭제·설정 변경, Resend 발송·도메인·API 키, DNS, 결제 서비스 가입, Codex 실행. 필요하면 멈추고 요청 내용을 정리해 보고한다.
- 금지(로컬): 오프라인 기능 제거·변경, 렌더러 네트워크 허용·CSP 완화, IPC 역할 경계 완화, `core/` 이동·대규모 리팩터링, 비밀값 출력·커밋, 학생 개인정보를 로그·테스트 픽스처에 실명으로.
- Supabase 사실은 MCP 읽기 전용 SELECT로 재확인한 것만 쓴다(`classtime-database` Skill). 원격 dev DB를 테스트 대상으로 쓰지 않는다.
- 검증: 변경 범위 테스트 + `npm test`(데스크톱을 건드렸으면) + `npm test --prefix workers/api`(Worker를 건드렸으면) + `npm.cmd run agent:check` + `npm.cmd run agent:sync`. 실행 못 한 검증은 이유와 함께 보고.
- 완료 보고: `AGENTS.md` 10장 형식(한국어).
