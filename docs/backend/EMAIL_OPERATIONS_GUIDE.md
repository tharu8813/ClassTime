# ClassTime 2.0 이메일 운영·설정 가이드 (Phase 7A)

> 기준일: 2026-12-09 · 관련 이슈: `#138`, `#105`, `#118` (`REL-01`, `REL-02`) · 설계 근거: [EMAIL_ARCHITECTURE.md](EMAIL_ARCHITECTURE.md), [AUTH_ARCHITECTURE.md](AUTH_ARCHITECTURE.md)  
> 주의: 이 문서는 운영/개발 환경 전환 시 **사용자가 직접** 수행해야 하는 외부 서비스(Resend, DNS, Supabase Auth) 설정 절차와 환경변수·Secret 목록을 정리한 기준 문서다.

---

## 1. 발송 책임 분리 및 중복 발송 방지

| 메일 분류 | 발송 주체 | 경로 | 발신 주소(권장) | 비고 |
|---|---|---|---|---|
| 회원가입 인증, 비밀번호 재설정, 이메일 변경 확인 | **Supabase Auth** | Auth 템플릿 → Resend Custom SMTP (`smtp.resend.com`) | `noreply@mail.<도메인>` | 1회용 `token_hash` 링크(`/auth/confirm/?token_hash=...&type=...`). Worker outbox에서는 `signup_confirm`, `password_reset`, `email_change`를 **명시적으로 거부**해 중복 발송을 원천 차단한다. |
| 계정 보안 알림(`security_alert`), 서비스 공지(`service_notice`), 탈퇴 접수(`account_deletion_received`), 핵심 수업 알림(`lesson_published`, `feedback_posted`, `resubmission_requested`) | **Cloudflare Worker** | `public.email_deliveries` outbox → 5분 Cron(`*/5 * * * *`) → Resend API (`POST /emails`) | `notice@notify.<도메인>` | `request_id` 기반 `Idempotency-Key` + DB 임대(`lease_until`) + `email_suppressions` 수신 거부 보호. |
| 구독·결제 알림(`trial_ending`, `payment_failed`, `subscription_renewed`) | **보류 (`#106`)** | 미구현/비활성 | – | `BILLING_DEFERMENT.md`에 따라 DB RPC 및 Worker 코드 모두 비활성·거부 처리됨. |

---

## 2. Resend 발송 도메인 및 DNS 설정 절차 (사용자 작업)

평판 분리를 위해 인증용(`mail.<도메인>`)과 서비스 알림용(`notify.<도메인>`) 서브도메인 2개를 Resend에 등록하는 것을 권장한다(Resend 무료 플랜 도메인 3개 한도 내).

1. **도메인 추가**: [Resend Dashboard → Domains](https://resend.com/domains) → **Add Domain**
   - `mail.<도메인>` (Supabase Custom SMTP 전용)
   - `notify.<도메인>` (Worker Outbox 전용)
   - 리전: `ap-northeast-1` (Tokyo) 권장
2. **DNS 레코드 등록** (도메인 DNS 관리 콘솔):
   - Resend가 발급하는 **DKIM** (`TXT` 레코드)
   - **SPF** (`TXT` 및 반송 수신용 `MX` 레코드)
   - **DMARC** (루트 도메인 `_dmarc.<도메인>` `TXT` 레코드): 초기 `v=DMARC1; p=none; rua=mailto:dmarc@<도메인>`으로 모니터링 후 `p=quarantine` / `p=reject`로 단계적 강화
3. **도메인 검증 확인**: Resend 대시보드에서 두 도메인 모두 `Verified` 상태가 된 뒤에만 실제 사용자 대상 발송(`email_dispatch` 플래그 활성화)을 시작한다.
4. **Resend API 키 2종 분리 발급**:
   - **SMTP 전용 키** (Sending access, `mail.<도메인>` 제한) → Supabase Custom SMTP 비밀번호에 입력
   - **Worker API 전용 키** (Sending access, `notify.<도메인>` 제한) → Cloudflare Worker Secret `RESEND_API_KEY`에 등록

---

## 3. Supabase Auth Custom SMTP 및 Redirect URL 설정 절차 (사용자 작업)

1. **Custom SMTP 활성화** (Supabase Dashboard → **Authentication → SMTP Settings**):
   - **Enable Custom SMTP**: ON
   - **Host**: `smtp.resend.com`
   - **Port**: `465` (SSL/TLS) 또는 `587` (STARTTLS)
   - **Username**: `resend`
   - **Password**: 2단계에서 발급한 **SMTP 전용 Resend API Key**
   - **Sender email**: `noreply@mail.<도메인>`
   - **Sender name**: `ClassTime`
2. **URL Allowlist 설정** (Supabase Dashboard → **Authentication → URL Configuration**):
   - **Site URL**: `https://account.<도메인>` (개발 환경: `https://classtime-account-dev.pages.dev`)
   - **Redirect URLs**:
     - `https://account.<도메인>/auth/confirm/`
     - `https://account.<도메인>/auth/confirm`
   - `web/account/assets/js/config.mjs`의 `isAllowedAuthRedirect()`도 동일 출처 `/auth/confirm/`만 허용하도록 검증한다.
3. **Auth 이메일 템플릿 한국어 및 `token_hash` 전환** (Supabase Dashboard → **Authentication → Email Templates**):
   - **Confirm signup (`signup_confirm`)**: `{{ .SiteURL }}/auth/confirm/?token_hash={{ .TokenHash }}&type=signup`
   - **Reset password (`password_reset`)**: `{{ .SiteURL }}/auth/confirm/?token_hash={{ .TokenHash }}&type=recovery`
   - **Change Email Address (`email_change`)**: `{{ .SiteURL }}/auth/confirm/?token_hash={{ .TokenHash }}&type=email_change`
   - 주의: 기본 `{{ .ConfirmationURL }}` 대신 `token_hash` 링크를 사용해야 `web/account/assets/link-capture.js`가 주소창 토큰을 즉시 제거하고 안전하게 `verifyOtp`를 호출할 수 있다.
4. **보안 설정 확인** (**Authentication → Providers / Attack Protection**):
   - **Confirm email**: ON
   - **Leaked Password Protection**: ON (유출 비밀번호 차단)
   - **Minimum password length**: `10`자 이상 (`web/account` 기본값과 일치)

---

## 4. Resend 웹훅 등록 절차 (사용자 작업)

1. [Resend Dashboard → Webhooks](https://resend.com/webhooks) → **Add Webhook**
2. **Endpoint URL**: `https://<API_도메인>/v1/webhooks/resend`
3. **Events 선택**:
   - `email.delivered`
   - `email.bounced`
   - `email.complained`
   - (선택) `email.delivery_delayed`
4. 발급된 Signing Secret (`whsec_...`)을 Cloudflare Worker Secret `RESEND_WEBHOOK_SECRET`으로 등록한다.
   - Worker는 `svix-id`, `svix-timestamp`(±5분), `svix-signature`를 raw body 기준으로 먼저 검증하며, 실패 시 400을 반환하고 DB에 아무것도 기록하지 않는다.
   - `email.bounced` / `email.complained` 수신 시 `public.email_suppressions`에 `user_id`를 등록해 이후 발송을 자동 중지한다(이메일 주소 원문은 저장하지 않음).

---

## 5. 운영 환경 변수 및 Secret 목록

### 5.1 Cloudflare Worker (`workers/api`)

| 이름 | 구분 | 예시 / 설명 | 필수 여부 |
|---|---|---|---|
| `SUPABASE_URL` | `vars` (공개) | `https://<prod-ref>.supabase.co` | 필수 |
| `SUPABASE_PUBLISHABLE_KEY` | `vars` / Secret | `sb_publishable_...` | 필수 |
| `SUPABASE_SECRET_KEY` | **Secret** | `sb_secret_...` (Worker 서버 전용, `db/privileged.ts`만 참조) | 필수 |
| `RESEND_API_KEY` | **Secret** | `re_...` (`notify.<도메인>` 발송 전용 키) | 필수 |
| `RESEND_WEBHOOK_SECRET` | **Secret** | `whsec_...` (Resend 웹훅 Svix 서명 검증 키) | 필수(웹훅 활성화 시) |
| `ACCOUNT_WEB_URL` | `vars` (공개) | `https://account.<도메인>` (이메일 CTA 링크 기본 호스트) | 권장 |
| `EMAIL_FROM_NOTICE` | `vars` (공개) | `ClassTime <notice@notify.<도메인>>` | 권장 |
| `EMAIL_REPLY_TO` | `vars` (공개) | `support@<도메인>` | 선택 |
| `EMAIL_DAILY_BUDGET_LIMIT` | `vars` (공개) | `85` (무료 하루 100통 중 Auth SMTP 여유분 15통 확보, 90% 도달 시 일반 알림 연기) | 선택(기본 `85`) |

### 5.2 DB Feature Flag (`public.service_feature_flags`)

- `email_dispatch`: 초기값 `false`. 도메인 검증·Secret 등록·테스트 완료 후 사용자 승인 하에 `true`로 전환한다.

---

## 6. 외부 수신함 실발송 검증 체크리스트 (`REL-01`, `REL-02`)

1. Resend 도메인(`mail.<도메인>`, `notify.<도메인>`) 상태가 모두 `Verified`인지 확인한다.
2. `wrangler secret` (`RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`, `SUPABASE_SECRET_KEY`)이 등록되어 있고 `GET /v1/health`의 바인딩이 모두 `true`인지 확인한다.
3. 테스트용 외부 메일함(Gmail, Naver 등)으로 다음 4가지를 확인한다:
   - 회원가입 인증 메일 수신 및 `/auth/confirm/` 링크 완료 후 로그인 성공
   - 만료된/이미 사용한 링크 재방문 시 한국어 만료 안내(`otp_expired` / `flow_state_expired`) 표시
   - 비밀번호 재설정 메일 수신 및 새 비밀번호 설정 후 기존 세션 정리
   - Outbox 발송(`email_dispatch=true`) 후 Resend `email.delivered` 웹훅이 `email_deliveries.status = 'delivered'`로 반영되는지 확인
4. Resend 테스트 주소(`delivered@resend.dev`, `bounced@resend.dev`, `complained@resend.dev`) 외에 임의의 가짜 이메일 주소(`test@gmail.com` 등)로 발송하지 않는다.

## Dev external integration checkpoint (2026-12-10 KST)

User-reported custom domains, SMTP, eight Auth templates and Resend webhook configuration are recorded in [DEV_EXTERNAL_INTEGRATION_RUNBOOK.md](DEV_EXTERNAL_INTEGRATION_RUNBOOK.md). This checkpoint supersedes older domain-not-configured statements; deployment identity, remote DB migration status, signed webhook/outbox and desktop login E2E remain unverified. No remote deployment, mail dispatch or secret changes authorized by this checkpoint.

## STEP 16 follow-up: provider account quota and retry safety (review only)

The separate `supabase/review/shared_email_quota_retry_guard.sql` candidate is exercised in a savepoint within the disposable cloud replay workflow, then rolled back. It adds an owner-only aggregate account usage sample (no provider credential or address), rejects missing, stale (>5 minutes), future and near/after-reset samples, and uses actual provider daily/monthly reset timestamps rather than guessing the billing month. Counts account-wide usage plus recent/in-flight permits conservatively, retaining 15/day and 500/month reserve under free-plan caps. Existing UTC Worker limits still apply as independent ceilings. SMTP and other account traffic between samples, provider metering lag and cross-project writes are not atomically fenced. Before promotion, approve a trusted read-only collector, sample account/environment binding, external writer/rate inventory and a shutdown policy; no full-access credential in the sending Worker. A stale sample blocks both review send channels (ordinary outbox defers); existing deployed/legacy sender remains unchanged. Retry attempts require contiguous prior durable permits and a deadline of 23h55m after the first permit; unknown historical attempts and expired keys are denied, not assigned fresh keys. Provider response ambiguity and payload/address changes still need separate reconciliation review. No actual mail, remote SQL, credentials, or settings authorized. DEVFLOW_STOP.

## 2026-12-13 이메일 출시 검토

- Resend MCP 읽기 전용 관측값은 일일 0/100(초기화 2026-12-13T23:59:59.999Z), 월간 6/3000(초기화 2027-01-07T14:36:53.606Z)이다. 이 기록은 발송 근거로 재사용할 수 없다. mail.class-time.app과 notify.class-time.app 모두 verified, sending enabled였다. Worker 알림과 관리자 코드는 notice@notify.class-time.app만 허용한다. 기존 발신 설정이 없거나 다르면 발송하지 않는다.
- collectReviewUsage는 격리된 수집기 계약이다. 발송 키와 다른 읽기 전용 주체가 인증한 계정과 환경을 고정하고 공급자 전체 사용량을 전달한다. 실패하거나 null을 반환하면 기존 표본도 무효화하고 발송을 중지해야 한다. DB 쓰기와 운영 연결은 미구현이며 승인 대상이다. SMTP·외부 API 발송은 DB 잠금 밖에 있다.
- 검토용 outbox는 별도 REVIEW_EMAIL_HMAC 비밀값(최소 32자, 발송 키 재사용 금지)으로 요청 ID와 직렬화한 발송 본문 전체의 HMAC-SHA256을 계산한다. DB는 최초 지문과 일치하는 재시도만 허용한다. 키 교체 전 미결 작업을 대조한다. 23시간 55분에 도달하는 예약을 차단한다. 기존 임대·새 임대를 섞거나 예전 발송기를 동시에 실행하지 않는다.
- 429는 명시적 rate_limit_exceeded만 자동 재시도한다. 할당량 초과는 해당 초기화와 새 사용량을 확인하기 전 재개하지 않는다. 검토 경로의 네트워크 오류, 시간 초과, 해석 불가능한 성공 응답, 409는 review_delivery_unknown으로 격리한다. 관리자는 발송을 정지하고 요청 ID, 최초 허가 시각, 공급자 메시지 ID와 검증된 웹훅 상태를 대조한다. 접수 확인 시 재발송하지 않는다. 미확정이면 격리 상태를 유지한다. 미접수가 확인되어도 새 요청 생성은 별도 승인한다. 주소, 본문, 인증 코드와 비밀값은 대조 기록에서 제외한다.
- 검토 SQL은 일회용 DB의 savepoint에만 적용한다. 운영 승격 전 복구 임대·웹훅 SQL과 함께 재검증해야 한다. 롤백 시 발송을 중단하고 미결 허가를 보존한다. 검토 기능 해제를 이유로 이전 자동 발송을 켜지 않는다. DEVFLOW_STOP, canRestore=false, deploymentAuthorized=false.

### 격리 사용량 수집기 및 발송 작업 후보

Resend 공식 Account Usage API(`GET https://api.resend.com/usage`)는 전체 접근 권한 키가 필요하다(https://resend.com/changelog/account-usage-api). 발송 Worker에 이 키를 추가하지 않는다. `review-usage-collector.ts`는 별도 신뢰 프로세스에서 사전 대조한 계정·환경·키 SHA-256을 사용해 고정 GET 요청만 수행하는 후보이며, 공급자 응답 자체는 계정 ID를 증명하지 않는다. 실제 자격 증명 확인과 배치 프로비저닝은 미승인 상태다.

`shared_email_usage_collector.sql`은 owner-only source binding과 일회용 generation을 둔다. 별도 커밋된 begin 트랜잭션이 이전 표본을 지우고, finish는 최신 generation·30초 이내·무료 플랜·리셋 시각을 검증한다. 늦은 응답, 재사용, 잘못된 스코프, 키 교체는 차단한다. 서비스 역할과 브라우저에 쓰기 권한을 주지 않는다. 실패 시 이전 표본을 되살리지 않으며, DB 통신 실패로 커밋 여부가 불명확하면 재실행 대신 대조가 필요하다. 실제 DB driver, 최소 권한 수집기 역할, 스케줄러, 안전한 자격 증명 저장 위치는 별도 승인 및 검증이 필요하다. 수집기 SQL은 기존 quota savepoint 안에서만 실행 후 롤백한다.

`createReviewEmailDispatchJob`은 동일한 automation job code와 검토용 permit 경로만 사용하며 기존 발송기로 되돌아가지 않는다. 기본 및 온라인 Worker 엔트리에 등록하지 않는다. 실제 관리자 메일, 예약 발송 및 readiness는 계속 비활성이다. SMTP 및 외부 송신 경쟁과 공급자 집계 지연은 별도 운영 조건이다.
