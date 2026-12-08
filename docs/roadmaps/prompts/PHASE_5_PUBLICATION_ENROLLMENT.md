# Phase 5 — 온라인 게시·입장 코드·수강

> **병렬 개발 안내**: Phase 5는 [PHASE_5_DEVELOPMENT_PLAN.md](../PHASE_5_DEVELOPMENT_PLAN.md)에 따라 독립 실행 프롬프트 4개로 분리되었다. 병렬 세션에는 아래 개별 프롬프트를 전달한다:
> - 백엔드: [PHASE_5A_PUBLICATION_BACKEND.md](PHASE_5A_PUBLICATION_BACKEND.md)
> - 교사 Editor: [PHASE_5B_EDITOR_PUBLISH_UI.md](PHASE_5B_EDITOR_PUBLISH_UI.md)
> - 학생 Student: [PHASE_5C_STUDENT_ENROLLMENT_UI.md](PHASE_5C_STUDENT_ENROLLMENT_UI.md)
> - 최종 통합·검증: [PHASE_5D_INTEGRATION_VERIFICATION.md](PHASE_5D_INTEGRATION_VERIFICATION.md)

당신은 **Phase 5** 담당이다. 목표: 교사가 클라우드 초안을 불변 스냅샷으로 게시하고, 학생이 입장 코드로 참여해 수업을 로컬 `.classtime`으로 받게 한다.

## 먼저 읽을 것
`docs/backend/API_CONTRACT.md` 2.5(게시·수강), `docs/backend/OFFLINE_SYNC.md` 2·6장, `docs/backend/STORAGE_ARCHITECTURE.md` 3·5장, Skills `classtime-workspace`, `classtime-education`, `classtime-security`.

## 담당 범위
`workers/api/src/{routes,services,db}/publications*`·`enrollments*`, `supabase/migrations/`(M-04 `api.join_publication`, M-05 스냅샷·게시 RPC), `supabase/tests/`, `electron/cloud/publish.cjs`·`join.cjs`, Editor 게시 화면, Student 참여·수업 받기 화면, 테스트.

## 세부 과제
1. 스냅샷 생성·봉인: 학생 매니페스트에 비공개 자료(`problem_private_materials`, `publication_private`)가 없음을 검증.
2. 게시·중지·예약, 승인 필요·참여 허용.
3. 입장 코드: 6자리 암호학적 난수, HMAC-SHA256(secret `JOIN_CODE_HMAC_SECRET` — 로컬 `.dev.vars`만), 원문은 발급 응답 1회, 폐기, 속도 제한, 틀린 코드와 없는 코드 모두 404.
4. 참여·승인·거절·차단, 학생별 문제 공개, 마감.
5. 학생 수업 받기 → 기존 형식의 로컬 `.classtime` 생성(형식 변경 없음, 파일 비밀번호 설정 흐름 재사용).

## 테스트·완료 조건
비공개 자료 비노출, 코드 대입 제한, 정원 초과 422, 다른 학생 수강 접근 거부, 생성된 `.classtime`을 기존 Student가 오프라인으로 여는 회귀.

## 하지 말 것
기존 `workspace:publish`(파일 내보내기) 변경, 제출·채점(Phase 6), 메일 발송(7).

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
