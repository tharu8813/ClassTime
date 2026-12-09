# ClassTime 2.0 구독제 및 결제 시스템 보류 정책

> **2026-12-10:** 구독·결제는 비공개 교육 운영을 위한 장기 보류로 전환했다. 공개 출시 예정이나 재개 날짜는 없다. 기존 보존 규칙은 유지하며 [단일 교사·비공개 운영 정책](PRIVATE_CLASSROOM_POLICY.md)이 현재 기준이다.

> 작성일: 2026-12-09 · 상태: **보류 확정 (추후 버전 재개 예정)**  
> 관련 문서: [FREE_LAUNCH_POLICY.md](FREE_LAUNCH_POLICY.md) · [CLASSTIME_2_DEVELOPMENT.md](../roadmaps/CLASSTIME_2_DEVELOPMENT.md) · [PHASE_8_BILLING.md](../roadmaps/prompts/PHASE_8_BILLING.md)  
> 관련 이슈: [#106](https://github.com/tharu8813/ClassTime/issues/106) (`deferred`, `post-launch`)

---

## 1. 보류 결정 요약

ClassTime 2.0 첫 온라인 출시에서는 결제 대행사 계약·결제 화면·정기결제 안정화에 소요되는 일정을 분리하여, **로그인 기반 무료 온라인 서비스**를 먼저 출시한다. 이에 따라 아래 10개 기능은 ClassTime 2.0 초기 출시 범위에서 제외한다.

1. 유료 구독 가입
2. 정기 결제(자동 갱신)
3. 결제수단 등록 및 관리
4. 구독 업그레이드 및 다운그레이드
5. 결제 내역 조회
6. 환불 신청 및 처리
7. 쿠폰 및 프로모션 코드 적용
8. 유료 추가 상품(Add-on) 구매
9. 결제 대행사(PG) 서비스 연동 및 결제 웹훅
10. 유료 기관(학교·학원) 구독 관리 및 좌석 결제

---

## 2. 유지되는 기존 기반 구조 (삭제·훼손 금지)

추후 버전에서 구독제와 결제를 다시 도입할 수 있도록, 지금까지 구축한 DB 스키마·뷰·RPC·API 기반은 **삭제하거나 임의로 변형하지 않고 그대로 유지**한다.

### 2.1 Supabase 데이터베이스 구조

- **카탈로그 테이블(시드 유지)**:
  - `public.plans` (`free`, `pro`, `education`)
  - `public.features` (101개 기능 키)
  - `public.plan_features` (303개 플랜-기능 매핑)
  - `public.addons` (17개 추가 상품), `public.plan_addons`
  - `public.subscription_policies` (유예 기간, Pro 체험, 베타 정책)
- **구독·결제·프로모션 테이블**:
  - `public.billing_accounts`, `public.subscriptions`, `public.subscription_addons`
  - `public.licenses`, `public.trial_claims`, `public.beta_grants`
  - `public.billing_invoices`, `public.billing_invoice_items`, `public.billing_invoice_fulfillments`
  - `public.payments`, `public.payment_refunds`, `public.payment_webhook_events`
  - `public.promotions`, `public.promotion_redemptions`
- **뷰 및 RPC**:
  - `public.billing_entitlements` (유효 권한 계산 뷰)
  - `public.claim_pro_trial`, `public.grant_beta_pro`, `public.fulfill_paid_invoice`, `public.mark_renewal_payment_failed`

### 2.2 Worker API 및 플래그

- `GET /v1/catalog/plans`, `GET /v1/catalog/features`, `GET /v1/catalog/addons` — 공개 카탈로그 조회 API 유지(클라이언트 UI에서는 숨김)
- `GET /v1/me/entitlements` — 무료 공개 기간에는 `free_launch_mode` 정책 계층을 통해 무료 공개 권한을 반환하되, 응답 구조의 하위 호환성 유지
- `POST /v1/billing/trial:claim` — 무료 공개 기간 중 비활성화(체험권 조기 소진 방지)
- `public.service_feature_flags`의 `payment_checkout` — `false` 유지

---

## 3. 보류 기간 중 금지 및 주의 사항

1. **카탈로그 시드 직접 수정 금지**: `plans.free`의 `storage_bytes`나 `plan_features` 원본을 임시 무료 정책 값으로 덮어쓰지 않는다. 무료 공개 정책은 `free_launch_mode` 오버라이드 계층으로만 처리한다.
2. **가짜 유료 구독 생성 금지**: 모든 사용자에게 DB `subscriptions` 행(영구 Pro/Beta 등)을 일괄 삽입하지 않는다. 나중에 유료 전환 시 정상 무료 사용자와 유료 구독자를 구분할 수 있어야 한다.
3. **UI 노출 금지**: 데스크톱 앱과 웹 계정 페이지(`web/account/`)에서 결제·요금제 변경·업그레이드 유도 버튼·구독 관리 탭을 숨긴다.
4. **이슈 관리**: GitHub 이슈 `#106`은 닫거나 삭제하지 않고 `deferred` / `post-launch` 라벨로 분류해 보류 상태를 추적한다.

---

## 4. 추후 구독제 재개 절차

1. 무료 온라인 버전 운영 데이터를 기반으로 사용자 피드백, 적정 가격·한도, 환불/만료 정책을 확정한다.
2. 결제 대행사(PG)를 선정하고 사업자·계약 심사를 완료한다.
3. 기존 Phase 8 설계([EMAIL_ARCHITECTURE.md](EMAIL_ARCHITECTURE.md) 6장, [PHASE_8_BILLING.md](../roadmaps/prompts/PHASE_8_BILLING.md))를 재개해 결제 어댑터·웹훅·결제 UI·구독 이메일 템플릿(`trial_ending`, `payment_failed`, `subscription_renewed`)을 구현한다.
4. 유료 전환 최소 30일 전 사용자에게 공지하고, 전환일 이후 `free_launch_mode = false`로 변경해 기존 `billing_entitlements` 체계로 전환한다.
