# ClassTime 2.0 이메일·결제 설계

> 상태: **설계 확정, 미구현** (2026-12-08) · 근거 [ADR-0008](adr/0008-background-jobs.md)  
> **2026-12-09 전략 변경**: 무료 온라인 우선 출시([FREE_LAUNCH_POLICY.md](FREE_LAUNCH_POLICY.md), [BILLING_DEFERMENT.md](BILLING_DEFERMENT.md))에 따라 **§6 결제 공통 구조 및 구독 알림 메일(`trial_ending`, `payment_failed`, `subscription_renewed`)은 추후 버전으로 보류**되었다. Phase 7A에서는 인증·비밀번호 재설정·계정 보안·서비스 공지·핵심 수업 알림만 우선 구현한다.  
> 원격 확인(읽기만): Resend 도메인 0, 웹훅 0. `public.email_deliveries` 표와 꺼진 `email_dispatch` 플래그만 있다. **이번 단계에서 도메인 등록·메일 발송을 하지 않았다.**

## 1. 역할 구분

| 메일 | 보내는 주체 | 경로 | 상태 |
|---|---|---|---|
| 가입 확인, 비밀번호 재설정, 이메일 변경 확인 | **Supabase Auth** | Auth 메일 템플릿 → (도메인 등록 후) Resend SMTP | 기본 발송기는 시간당 소량·테스트용이라 운영 불가 → 사용자 지정 SMTP 필요 |
| 기관 초대, 수업 알림(새 게시·피드백·재제출 요청), 구독 알림(체험 종료·결제 실패·갱신) | **Worker** | `email_deliveries`(outbox) → Cron → Resend API | 미구현 |
| 운영 경보(내부) | Worker | 같은 경로, 수신자는 운영자 | 미구현 |

인증 메일과 서비스 알림 메일은 **발신 주소와 하위 도메인을 분리**한다(평판 분리): 예 `auth@mail.<도메인>`(Supabase SMTP), `notice@notify.<도메인>`(Worker). 도메인 이름은 사용자 결정.

## 2. 발송 도메인 등록 계획 (실행은 사용자 승인 후)
1. 사용자가 도메인을 정한다(운영 도메인과 같은 루트, 하위 도메인 2개).
2. Resend에 하위 도메인 등록 → SPF·DKIM·(반송용) MX 레코드 추가 → 검증. DMARC는 루트에 `p=none`으로 시작해 모니터링 후 강화.
3. Supabase Auth → SMTP 설정에 Resend SMTP(`smtp.resend.com`, 전용 API 키) 입력. 이 API 키는 Worker 키와 **별도로** 발급(권한 최소화, 폐기 독립).
4. Auth 메일 템플릿을 `token_hash` 링크로 변경([AUTH_ARCHITECTURE.md](AUTH_ARCHITECTURE.md) 3.7).
5. Resend 웹훅(전달·반송·스팸 신고) → `POST /v1/webhooks/resend`, 서명 secret은 Worker secret `RESEND_WEBHOOK_SECRET`.
무료 플랜은 도메인 3개·웹훅 1개(2026-12-08 공식 가격 페이지) — 위 계획은 도메인 2개·웹훅 1개로 맞춘다.

## 3. 템플릿
- 저장소에 코드로 관리(`workers/api/src/email/templates/*.ts`, 순수 함수 → `{ subject, html, text }`). React Email은 번들 크기·CPU 때문에 Worker에서 렌더하지 않는다. 필요하면 빌드 시 미리 렌더한 HTML 문자열을 쓴다.
- `template_code` 목록(초안): `org_invitation`, `lesson_published`, `feedback_posted`, `resubmission_requested`, `trial_ending`, `payment_failed`, `subscription_renewed`, `account_deletion_received`.
- 본문에 학생 코드·성적 점수·다른 학생 정보를 넣지 않는다. "새 피드백이 있습니다 — 앱에서 확인하세요" 수준.
- 한국어 기본, `profiles.locale`로 선택. 모든 메일에 텍스트 버전.
- 미성년 학생에게 보내는 알림은 **기본 꺼짐**(교사·기관이 켜는 구조, 정책은 사용자 결정).

## 4. `email_deliveries` 처리
```
API 요청 ─▶ (같은 트랜잭션) email_deliveries: queued, request_id=Idempotency-Key, template_code, recipient_user_id
Cron 5분 ─▶ email_dispatch 플래그 확인 ─▶ api.lease_email_deliveries(limit)(계획 M-10) : queued/실패 재시도 대상 → sending, lease_until=now+2분, attempt_count+1
          ─▶ 수신 주소 조회(auth.users, Auth Admin) ─▶ 템플릿 렌더 ─▶ Resend POST /emails (Idempotency-Key 헤더 = request_id)
          ─▶ 성공: sent, provider_message_id │ 실패: failed or queued + next_attempt_at(1·5·30분·2시간, 최대 5회)
웹훅  ─▶ delivered / bounced / complained → 상태 갱신, 반송·신고 주소는 이후 발송 중지
```
- **중복 발송 방지**: `request_id` UNIQUE + Resend `Idempotency-Key`(24시간) + 임대(`lease_until`) — 임대가 끝난 `sending` 행은 같은 키로 다시 보내도 Resend가 중복을 막는다.
- 이메일 주소는 DB 표에 복사하지 않는다(초대만 `organization_invitations.email`, 수락 후 지움). 로그에 주소를 쓰지 않고 `recipient_user_id`·`request_id`만.
- **무료 한도 관리**(하루 100통·월 3,000통): Cron이 `service_usage_samples`(component `email`)에 오늘 발송 수를 기록하고 `service_usage_budgets` 상한의 90%에 이르면 알림 메일 발송을 다음 날로 미룬다(초대 메일 우선). Supabase Auth SMTP 발송도 같은 Resend 한도를 쓴다는 점을 예산에 포함한다.

## 5. Cron vs Queues 비교
| 기준 | Cron + DB outbox (채택) | Cloudflare Queues |
|---|---|---|
| 상태 저장 | DB 한 곳 | DB + 큐 두 곳 |
| 지연 | 최대 5분 | 초 단위 |
| 무료 플랜 | Cron 5개/계정 중 1개 | 하루 1만 작업(메시지당 약 3), 보존 24시간 |
| 재시도·임대 | 표에 이미 있음 | 큐 기능 |
| 결론 | 지금 충분 | 즉시성이 필요해지면 "DB 기록 후 큐 알림"으로 추가 |

## 6. 결제 공통 구조 (대행사 미정 — **사용자 결정**)

### 6.1 어댑터 인터페이스 (Worker `billing/provider.ts`)
```ts
interface PaymentProvider {
  readonly code: string;                                   // payments.provider 값
  createCheckout(input: { invoiceId: string; amountKrw: number; customerRef?: string;
                          returnUrl: string; idempotencyKey: string }): Promise<{ redirectUrl: string; providerPaymentRef: string }>;
  confirm(input: { providerPaymentRef: string; amountKrw: number }): Promise<{ status: 'succeeded'|'failed'|'pending'; failureCode?: string }>;
  chargeSaved(input: { methodRef: string; customerRef: string; amountKrw: number; idempotencyKey: string }): Promise<{ status: 'succeeded'|'failed'|'pending'; providerPaymentRef: string; failureCode?: string }>;
  refund(input: { providerPaymentRef: string; amountKrw: number; idempotencyKey: string; reason: string }): Promise<{ status: 'succeeded'|'failed'|'pending'; providerRefundRef: string }>;
  verifyWebhook(request: Request, rawBody: ArrayBuffer): Promise<{ eventId: string; type: string; payload: unknown } | null>;
}
```
- 대행사 후보(한국 원화·정기결제): 국내 PG(토스페이먼츠 등), 결제 통합 서비스(PortOne 등), 해외(Stripe 등). 수수료·사업자 요건·정기결제 지원은 **조사·계약 단계에서 사용자 결정**. 이번 단계에서 가입·키 발급 없음.

### 6.2 상태 흐름과 DB
| 단계 | DB | 비고 |
|---|---|---|
| 결제 시작 | `billing_invoices`(draft→open, `request_id`), `billing_invoice_items`, `promotion_redemptions`(reserved) | 금액은 DB 카탈로그로 계산(클라이언트 금액 무시) |
| 결제 시도 | `payments`(pending, `idempotency_key`) | 트리거가 계정별 미해결 결제 1건으로 직렬화 |
| 성공 | `payments.succeeded` → 트리거가 청구서 paid → `public.fulfill_paid_invoice` → 구독·추가 상품·`billing_invoice_fulfillments` | 한 트랜잭션 |
| 실패(첫 결제) | `payments.failed`, 청구서 open 유지 | 사용자 재시도 |
| 갱신 실패 | `public.mark_renewal_payment_failed` → `past_due` + 유예(`payment_grace_days`) | 유예 후 Cron이 종료 처리 |
| 구독 변경 | 다음 주기부터 적용(기간 중 추가 상품 변경 `addon_change`는 DB가 막아 둠 — 정책 결정 필요) | |
| 취소 | `cancel_at_period_end=true`, 기간 끝에 `ended` | 즉시 환불 정책은 사용자 결정 |
| 환불 | `payment_refunds`(트리거: 성공 결제만, 합계 ≤ 결제액) → 어댑터 `refund` | 관리자 검토(`billing_refund_review_queue`) |

### 6.3 웹훅
- `POST /v1/webhooks/payments/{provider}`: 원문 바이트로 **서명 검증 먼저**(실패 400, 아무것도 기록 안 함) → `payment_webhook_events`(provider, event_id) INSERT(PK 충돌 = 중복 → 200 반환) → `payload_sha256`만 저장(원문 미저장) → 대행사 API로 결제 상태 **재조회**(웹훅 본문만 믿지 않음) → 상태 반영 → `processed`.
- 순서 뒤바뀜: 상태 전이는 DB 트리거가 허용하는 방향만. 이미 반영된 이벤트는 `ignored`.
- `payment_checkout` 플래그가 꺼져 있으면 결제 시작 API는 403 `payment_disabled`, 웹훅은 기록만 하고 처리 보류.

### 6.4 권한 동기화
기능 권한은 언제나 `billing_entitlements` 뷰에서 계산한다(별도 캐시 없음). 데스크톱은 `GET /v1/me/entitlements`를 로그인·앱 시작·결제 완료 후에 다시 읽는다.
