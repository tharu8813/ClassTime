# Phase 7 — 이메일 발송 (outbox·Cron·웹훅)

당신은 **Phase 7** 담당이다. 목표: `email_deliveries` outbox를 Cron이 처리해 Resend로 보내는 구조를 만든다. **실제 발송은 하지 않는다**(Resend는 Mock).

## 먼저 읽을 것
`docs/backend/EMAIL_ARCHITECTURE.md` 1~5장, ADR-0008, Skills `classtime-email`, `classtime-security`, 공식 `resend`, `email-best-practices`.

## 담당 범위
`workers/api/src/email/**`, `workers/api/src/jobs/**`(Cron 핸들러·작업 레지스트리 소유), `workers/api/src/routes/webhooks-resend.ts`, `supabase/migrations/`(M-10 임대 RPC, 필요하면 알림 설정 표 제안), `supabase/tests/`, `wrangler.jsonc`의 `triggers.crons` 항목 추가.

## 세부 과제
1. 템플릿 8종(한국어, 텍스트 버전, 개인정보·코드·점수 없음).
2. 임대 → 수신 주소 조회(Auth Admin) → 발송(Resend `Idempotency-Key` = `request_id`) → 상태 갱신·재시도(최대 5회).
3. `email_dispatch` 플래그 확인, 일일 예산 가드(무료 하루 100통).
4. 웹훅(Svix 서명 검증 → 상태 갱신, 반송 주소 발송 중지).
5. Cron 작업 레지스트리(다른 Phase가 작업을 등록하는 인터페이스), `automation_runs` 기록.

## 테스트·완료 조건
같은 `request_id` 1회 발송, 임대 만료 재처리, 예산 보류, 서명 실패 무기록, 플래그 꺼짐 시 무발송.

## 하지 말 것
실제 발송·도메인·DNS·API 키·웹훅 생성, Supabase Auth SMTP 설정 변경, 이메일 주소를 DB·로그에 복사.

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
