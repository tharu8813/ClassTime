# Phase 8 (구독제·결제) — [보류 — 추후 버전] 결제 어댑터·구독

> **상태: 보류 (`deferred`, `#106`)**  
> ClassTime 2.0 첫 온라인 출시는 로그인 기반 **무료 온라인 서비스**로 먼저 진행한다([FREE_LAUNCH_POLICY.md](../../backend/FREE_LAUNCH_POLICY.md), [BILLING_DEFERMENT.md](../../backend/BILLING_DEFERMENT.md)).  
> **이 프롬프트는 추후 버전에서 구독제 및 결제를 재개할 때만 사용한다.** 현재는 구현하지 않으며, 기존 Supabase 요금제·구독·결제 테이블과 카탈로그 시드만 삭제하지 않고 보존한다.

---

당신은 **추후 구독제 도입 Phase(기존 Phase 8)** 담당이다. **결제 대행사가 정해진 뒤에만** 시작한다.

## 먼저 읽을 것
`docs/backend/BILLING_DEFERMENT.md`, `docs/backend/EMAIL_ARCHITECTURE.md` 6장(결제 공통 구조), `docs/backend/API_CONTRACT.md` 2.3, `docs/cloud-database/BILLING_POLICY.md`, Skills `classtime-license`, `classtime-security`.

## 담당 범위
`workers/api/src/billing/**`, `workers/api/src/routes/billing*.ts`·`webhooks-payments.ts`, 웹 결제 화면(`web/account/billing/**`), 구독 알림 메일 템플릿(`trial_ending`, `payment_failed`, `subscription_renewed`), 테스트.

## 세부 과제
1. `PaymentProvider` 인터페이스와 가짜 어댑터(테스트용), 선택된 대행사 어댑터.
2. 결제 시작(DB 카탈로그 금액), 결제 확인, 웹훅(서명 검증 → 중복 방지 → 대행사 재조회 → `public.fulfill_paid_invoice`/`public.mark_renewal_payment_failed`), 해지, 환불(관리자 검토).
3. `payment_checkout` 플래그 연동, `free_launch_mode = false` 전환 시 유예 기간 및 기존 무료 사용자 데이터 보존 처리.

## 테스트·완료 조건
중복 웹훅, 순서 뒤바뀜, 금액 변조, 미해결 결제 직렬화, 환불 한도, 플래그 꺼짐.

## 하지 말 것
결제사 가입·키 발급·실결제, 카드·계좌 원문 저장, 무료 공개 기간 사용자 데이터 삭제.

## 공통 규칙 (모든 Phase 공통)
- `AGENTS.md`가 최우선 기준이다. 최신 `origin/main`에서 새 worktree·브랜치를 만든다(`main` 직접 커밋 금지).
- 담당 디렉터리 밖을 고치지 않는다. 원격 변경 금지.
- 완료 보고는 `AGENTS.md` 10장 형식(한국어).
