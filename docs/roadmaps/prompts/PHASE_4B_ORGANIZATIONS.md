# Phase 4B — 교육기관·구성원·초대

당신은 **Phase 4B** 담당이다. 목표: 기관·구성원·좌석·학년도·반·초대 API를 만든다.

## 먼저 읽을 것
`docs/backend/API_CONTRACT.md` 2.3(좌석)·2.4, `docs/backend/DATABASE_ACCESS.md` 3장, `docs/backend/DATABASE_SCHEMA.md` 3.4, Skills `classtime-education`, `classtime-security`.

## 담당 범위
`workers/api/src/{routes,services,db}/organizations*`·`invitations*`·`licenses*`, `supabase/migrations/`(M-07 `api.accept_invitation`, 기관 생성 원자 RPC가 필요하면 새 파일), `supabase/tests/`, 웹 관리 화면이 필요하면 `web/account/org/**`.

## 세부 과제
1. 기관 생성(결제 계정 + 기관 + owner 구성원 원자적), 목록·조회·수정·보관.
2. 구성원 목록(이름 검색은 권한 범위 안), 역할 회수(마지막 owner 보호), 좌석 배정·회수.
3. 초대: 토큰 원문을 생성해 한 번만 응답·메일 큐(`email_deliveries` 기록까지), DB에는 SHA-256만, 수락 RPC, 만료·취소, 이메일 마스킹.
4. 학년도·학년·반·반 구성원, 기관 감사 로그 기록.

## 테스트·완료 조건
다른 기관 404, 권한 없는 구성원 403, 초대 토큰 재사용·만료, 좌석 초과 422, SQL 회귀.

## 하지 말 것
메일 실제 발송(Phase 7), 결제(8), 워크스페이스 공유 로직(4C), 학생 개인정보 추가 수집.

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
