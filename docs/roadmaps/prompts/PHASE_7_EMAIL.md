# Phase 7 — 필수 이메일 및 계정 관리 (상위 개요)

> **2026-12-09 전략 개편 안내**: 무료 온라인 우선 출시 전략에 따라 Phase 7은 아래 두 개의 독립 실행 단위로 분리되었다.  
> 실제 에이전트 세션에 전달할 때는 아래 하위 프롬프트를 각각 사용한다.
> - **[PHASE_7A_ESSENTIAL_EMAIL.md](PHASE_7A_ESSENTIAL_EMAIL.md)**: 필수 이메일 발송(`email_deliveries` outbox · Cron · Resend 웹훅) — 구독/결제 메일 제외
> - **[PHASE_7B_ACCOUNT_PRIVACY.md](PHASE_7B_ACCOUNT_PRIVACY.md)**: 계정 관리 · 개인정보 · 회원 탈퇴 요청(`privacy_requests` · 웹 계정 화면)

## 보류되는 항목 (추후 버전)
- 구독·결제 관련 템플릿(`trial_ending`, `payment_failed`, `subscription_renewed`) 및 발송 트리거는 [BILLING_DEFERMENT.md](../../backend/BILLING_DEFERMENT.md)에 따라 보류한다.
