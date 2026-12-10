---
name: classtime-license
description: ClassTime 요금제·구독·라이선스 작업 안내. Supabase에는 요금제(free·pro·education)·기능 101개·추가 상품 17개 카탈로그와 구독·교사 라이선스·청구서·결제·환불·프로모션·체험·베타 표, 유효 권한 뷰(billing_entitlements)가 구축되어 있지만 앱은 MIT 무료 배포 그대로이고 결제 대행사·결제 API·권한 판정 연동이 전혀 없다는 사실, 그리고 구독 상태·권한·추가 상품·만료 처리를 구현할 때 지킬 규칙을 다룬다. 요금제, 구독, 결제, 라이선스 키, 기능 잠금, 유료 기능을 언급하는 작업에 사용한다. Use for ClassTime plans, subscriptions, entitlements, license checks.
metadata:
  owner: classtime
  surveyed: "2026-12-08"
  supabase-migration: "20261209140000"
  status: "Supabase billing schema built and catalog seeded; app and payment integration not implemented"
---

# ClassTime 요금제와 라이선스

## 언제 사용하나

- 요금제·구독·추가 상품·기능별 권한을 설계하거나 구현할 때
- 데스크톱 앱에서 "유료 기능인가?"를 판단하는 코드를 쓸 때
- 구독 만료·상태 변경 처리를 만들 때

## 현재 상태 (2026-12-08 조사)

상태 표기: **[구현]** 데스크톱에서 동작 · **[DB만]** Supabase에 구축됨, 프로그램 연동 없음 · **[미구현]**

- **2026-12-10 전략 변경 (비공개 교육 운영 · 결제 장기 보류):** [비공개 운영 정책](../../../docs/backend/PRIVATE_CLASSROOM_POLICY.md)에 따라 단일 교사·승인된 학생 대상 무료 교육 운영을 목표로 한다. 구독·결제 및 공개 운영은 장기 보류한다.
  - 기존 Supabase 요금제·구독·결제 테이블과 `plans`/`plan_features` 시드는 **삭제하거나 덮어쓰지 않고 유지**한다([docs/backend/BILLING_DEFERMENT.md](../../../docs/backend/BILLING_DEFERMENT.md)).
  - 비공개 운영 Worker는 체험 신청을 무료 한도 플래그와 무관하게 403으로 거부한다. 상용 체험 라우터는 테스트에서만 사용하며 신청 RPC·구독 이력은 보존한다. 원격 배포는 별도 승인 사항이다.
  - 기존 `free_launch_mode` 서버 정책 계층은 비공개 접근 제어와 별개로 핵심 교육 기능과 무료 공개 한도를 일관되게 관리하며, 앱·웹에서는 구독/결제/체험 UI를 숨긴다([docs/backend/FREE_LAUNCH_POLICY.md](../../../docs/backend/FREE_LAUNCH_POLICY.md)).
- **설계 확정(STEP 10):** 권한 요약은 `public.billing_entitlements`에서만 계산하고 로컬 기능은 잠그지 않는다. 결제는 대행사 미정 상태의 어댑터 구조: [docs/backend/EMAIL_ARCHITECTURE.md](../../../docs/backend/EMAIL_ARCHITECTURE.md) 6장, 로드맵 추후 Phase 8.
- **[구현]** 없음. 앱은 MIT 라이선스로 무료 배포되고 모든 기능이 잠금 없이 동작한다(`LICENSE`, `package.json`).
- **[DB만] 카탈로그(값 시드됨):** `public.plans`(free 0원 / pro 9,900원 / education 69,000원, 월), `public.features` 101개와 `public.plan_features`(free 57·pro 83·education 101 켜짐), `public.addons` 17개와 `public.plan_addons`, `public.subscription_policies`(유예 7·30일, Pro 체험 30일, 베타 3개월). 값: `docs/backend/DATABASE_MIGRATIONS.md` 4장.
- **[DB만] 구독·결제:** `public.billing_accounts`(개인·기관), `public.subscriptions`(paid·trial·beta·manual, active·past_due·ended·revoked), `public.subscription_addons`, `public.licenses`(교사 좌석), `public.trial_claims`, `public.beta_grants`, `public.billing_invoices`·`public.billing_invoice_items`·`public.billing_invoice_fulfillments`, `public.payments`, `public.payment_refunds`, `public.payment_webhook_events`, `public.promotions`·`public.promotion_redemptions`. 유효 권한은 뷰 `public.billing_entitlements`. RPC `public.claim_pro_trial`, `public.grant_beta_pro`, `public.fulfill_paid_invoice`, `public.mark_renewal_payment_failed`.
- **[미구현]:** 결제 대행사 선정·연동(표의 `provider`는 비어 있는 문자열 열), 결제 웹훅 Worker, 권한 판정 API, 앱의 기능 잠금·요금제 화면, 구독 알림 메일. 플래그 `payment_checkout`은 꺼져 있고, 출시 프로모션 `launch_first_payment`(30%)는 비활성. 주기 중 추가 상품 결제(`addon_change`)는 트리거가 막아 둠(정책 미정).
- 혼동 주의: 저장소의 "구독·요금제"는 대부분 **Clio AI 공급자 요금제**(`core/ai/cost-policy.cjs`)다.
- **[구현·미배포] 권한·카탈로그·체험 API(Phase 3):** `GET /v1/me/entitlements`(개인 구독과 라이선스가 배정된 기관 구독 중 가장 좋은 상태, 없으면 free 기본값), `GET /v1/catalog/plans`·`features`·`addons`, `POST /v1/billing/trial:claim`(`claim_pro_trial`, `Idempotency-Key` 필수). 결제 대행사·결제 API는 여전히 없다.
- **[구현·미배포] 무료 공개 정책 오버라이드(Phase 8A):** `service_feature_flags.free_launch_mode`가 `true`일 때 `service_launch_policies`·`service_launch_policy_features`가 기존 `plans`·`plan_features`·`subscriptions` 시드를 덮어쓰지 않고 무료 공개 한도(200 MB/50 MB/10 MB/게시 5개/학생 40명)와 핵심 기능을 활성화하며, `POST /v1/billing/trial:claim`은 `403 trial_disabled_during_free_launch`를 반환한다. 데스크톱·웹 UI는 구독·결제·업그레이드·기관 관리 UI를 숨기고 무료 교육 안내와 사용량을 표시한다. 식별자와 기존 마이그레이션은 보존하고 단일 교사 및 학생 승인 권한은 #140에서 별도로 강제한다.

## 관련 시스템

- [DB만]: 위 표·뷰·RPC (`docs/backend/DATABASE_SCHEMA.md` 3.2–3.3, `docs/backend/DATABASE_FUNCTIONS.md` 2장)
- [미구현]: Worker(결제 웹훅 수신, 권한 판정 API), 결제 대행사, Resend(구독 알림), 앱 UI
- 연결: `classtime-auth`(사용자·역할), `classtime-education`(기관 결제 계정·좌석)
- 혼동 주의: `core/ai/cost-policy.cjs`, `core/ai/providers.cjs`의 `free`/`category`는 AI 공급자 과금 표시다.

## 작업 절차

1. 사용자에게 범위를 확인한다: 개인·교사·기관 중 누가 구매하는지, 결제 대행사, 무료로 남길 기능.
2. `classtime-database` 재검증으로 위 표·뷰·RPC가 문서와 같은지 확인한다(다른 세션이 바꾸는 중).
3. 권한 판정은 `public.billing_entitlements`(한도·`can_write`)와 `public.plan_features`(기능 키)를 근거로 Worker가 계산해 앱에 내려준다. 앱이 카탈로그를 직접 해석하지 않는다.
4. 결제 흐름은 DB가 정한 순서를 따른다: draft 청구서 → 항목 → open → `public.payments`(idempotency key) → 웹훅 검증 후 성공 → 트리거가 청구서 paid → `public.fulfill_paid_invoice`로 구독 반영(같은 트랜잭션). 실패는 `public.mark_renewal_payment_failed`.
5. 결제 웹훅은 Worker에서 서명 검증 → `public.payment_webhook_events`에 (provider, event_id) 기록으로 멱등 처리 → 제공자 API로 금액·상태 재확인.
6. 앱은 서버가 준 권한 목록만 보고 UI를 켠다. 오프라인 유예 기간 정책을 문서로 정한다.

## 개발 규칙

- 기능 검사는 "플랜 이름"이 아니라 **권한 키**로 한다(예: 코드에 `if (plan === 'pro')` 금지, 권한 키 목록으로 판정). 플랜 구성 변경이 코드 변경이 되지 않게.
- 구독 상태 전이(예: 활성 → 결제 실패 → 만료 / 취소 예약)는 서버 한 곳에서만 바꾼다. 전이마다 기록을 남긴다.
- 만료 시에도 **사용자 데이터는 지우지 않는다.** 로컬 파일(`.classworkspace`, `.classtime`)은 계속 열리고 실행·채점·제출이 가능해야 한다(오프라인 우선, 데이터 보존 원칙: `docs/REWORK.MD` 1.2).
- 학생에게 결제를 요구하는 흐름은 미성년자 보호 정책 확정 전 만들지 않는다(`classtime-security`).
- 금액·통화·세금 계산은 결제 대행사 값을 신뢰 원천으로 한다.

## 금지 사항

- DB에 표가 있다는 이유로 결제·구독을 [구현]으로 기록하기, 존재하지 않는 결제 API를 있는 것처럼 쓰기
- 카탈로그 값(가격·한도)을 앱 코드에 하드코딩(카탈로그가 원천)
- 클라이언트(데스크톱 앱)만으로 라이선스를 판정하거나 서명 없는 로컬 플래그로 유료 기능 해제
- 결제 카드·계좌 정보를 ClassTime DB·로그에 저장
- 만료 처리로 사용자 파일·제출 기록 삭제
- 사용자 승인 없이 실제 결제·환불 API 호출

## 검증 절차

- 상태 전이 단위 테스트(모든 전이와 금지 전이)
- 웹훅: 잘못된 서명 거부, 같은 이벤트 2회 → 상태 1회 변경
- RLS: 다른 사용자의 구독·권한 조회 0행
- 오프라인·만료 상태에서 로컬 파일 열기·실행·제출 회귀 테스트(`tests/offline-workflow.test.cjs` 확장)

## 관련 Skills와 문서

- ClassTime: `classtime-auth`, `classtime-education`, `classtime-database`, `classtime-backend`, `classtime-email`, `classtime-security`
- 공식: `supabase`, `workers-best-practices`

## 참조 파일

- `LICENSE`, `package.json`
- `core/ai/cost-policy.cjs` (혼동 주의 대상)
- `docs/backend/DATABASE_SCHEMA.md`, `docs/backend/DATABASE_MIGRATIONS.md`
- `../classtime-architecture/references/survey.md`
