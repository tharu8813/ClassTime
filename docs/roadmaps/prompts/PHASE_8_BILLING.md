# Phase 8 — 결제 어댑터·구독

당신은 **Phase 8** 담당이다. **결제 대행사가 정해진 뒤에만** 시작한다. 정해지지 않았다면 가짜 어댑터와 공통 흐름까지만 만든다.

## 먼저 읽을 것
`docs/backend/EMAIL_ARCHITECTURE.md` 6장(결제 공통 구조), `docs/backend/API_CONTRACT.md` 2.3, `docs/cloud-database/BILLING_POLICY.md`, Skills `classtime-license`, `classtime-security`.

## 담당 범위
`workers/api/src/billing/**`, `workers/api/src/routes/billing*.ts`·`webhooks-payments.ts`, 웹 결제 화면(`web/account/billing/**`), 테스트.

## 세부 과제
1. `PaymentProvider` 인터페이스와 가짜 어댑터(테스트용), 선택된 대행사 어댑터.
2. 결제 시작(DB 카탈로그 금액), 결제 확인, 웹훅(서명 검증 → 중복 방지 → 대행사 재조회 → `public.fulfill_paid_invoice`/`public.mark_renewal_payment_failed`), 해지, 환불(관리자 검토).
3. `payment_checkout` 플래그 연동, 권한 요약 재조회 흐름.

## 테스트·완료 조건
중복 웹훅, 순서 뒤바뀜, 금액 변조, 미해결 결제 직렬화, 환불 한도, 플래그 꺼짐.

## 하지 말 것
결제사 가입·키 발급·실결제, 카드·계좌 정보 처리·저장, 환불·취소 정책 임의 확정(사용자 결정).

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
