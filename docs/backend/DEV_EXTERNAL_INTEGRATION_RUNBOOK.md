# ClassTime dev external integration checkpoint (2026-12-10 KST)

## Evidence and scope

User-reported configuration: official site https://class-time.app, account https://account-dev.class-time.app, API https://api-dev.class-time.app, legacy Pages and Workers addresses retained. Supabase custom SMTP and eight Korean templates applied; signup, confirmation, reset and password-change notice tested by user. Resend mail.class-time.app and notify.class-time.app verified; separate SMTP/Worker keys; support@class-time.app; delivered/bounced/complained webhook at https://classtime-api-dev.classtime.workers.dev/v1/webhooks/resend. Worker vars EMAIL_FROM_NOTICE, EMAIL_REPLY_TO, ACCOUNT_WEB_URL, EMAIL_DAILY_BUDGET_LIMIT=85 and secret names RESEND_API_KEY, RESEND_WEBHOOK_SECRET reported configured. Do not copy secret values into repository.

Phase 8A #155 and private policy #157 are merged (main a823ce6). Phase 8C #154 is integrated on 2e8ba45 and awaits final CI/merge. This PR tests the combined tree while remaining draft until #154 is merged. Main registers the POST webhook; missing signing headers should return 400 invalid_request when configured, or 503 if secret absent. User observed 404. The Cloudflare connector confirmed the active dev version 23d5cbdd at 100% and the custom domains; downloaded deployed script markers lack the webhook route and later email/privacy features. Resend connector confirmed both domains verified and the existing webhook enabled. See #118; no secret values were read or copied. /v1/health only checks seven named bindings, not DB reachability, signing secret, join limiter or version. No remote writes or email sends performed by this review.

## Read-only deployment identity check (existing authenticated CLI / PowerShell)

```powershell
git fetch origin
git rev-parse origin/main
curl.exe -i https://api-dev.class-time.app/v1/version
curl.exe -i https://classtime-api-dev.classtime.workers.dev/v1/version
curl.exe -i https://api-dev.class-time.app/v1/health
curl.exe -i https://classtime-api-dev.classtime.workers.dev/v1/health
cd workers/api
npx.cmd wrangler deployments list
npx.cmd wrangler versions list
npx.cmd wrangler secret list
```

Compare build values with git SHA, Cloudflare dashboard active deployment/version and both hostnames' route to classtime-api-dev. BUILD_COMMIT defaults to dev and is not proof of revision; do not expose settings values or raw logs. Verify both exact Pages origins (legacy hostname is documented as classtime-account-dev.pages.dev; confirm actual DNS/dashboard). Preserve domains, workers.dev, R2 classtime-dev, all three configured rate limit bindings, dashboard vars and all existing secrets. Record previous version ID for rollback.

## Approval gates and deployment sequence

The [private classroom policy](PRIVATE_CLASSROOM_POLICY.md) supersedes public launch. Do not publish the provisional support UI requiring manual access-token entry or the admin console to students until their authentication, origin and deployment policy is reviewed. The support page now uses the existing validated account API config and reports an unknown state on request failure; no new admin origin is allowed. Single-operator enforcement and mandatory student approval remain #140 blockers.

1. Complete #155 then #154 and this domain compatibility PR, rerun full CI, replay/DB integration, agent:check, desktop regression. No production target.
2. Read-only compare remote dev migrations and archive. Verify backup/rollback plan. Request separate approval for dev DB pending migrations; apply reviewed migrations in order only after approval. Do not modify already applied SQL.
3. Verify email_dispatch=false, automatic_storage_cleanup=false and payment_checkout=false; leave all disabled unless explicitly approved. Confirm Cron does not send before the gates.
4. Check existing Worker config and dashboard settings; run npm ci and npm run typecheck/test/bundle in workers/api, review dry-run, keep_vars=true. Approval required for actual Worker/Pages deployment. From the clean approved checkout, use npx wrangler deploy --var BUILD_COMMIT:<full-approved-sha> only after reviewing CLI help and confirming bindings and domain preservation. Do not run secret put or edit DNS. If necessary roll back to recorded version; DB rollback requires its own plan.
5. Account Pages deploy-time config injects only approved Supabase URL + publishable key, apiUrl=https://api-dev.class-time.app, siteUrl=https://account-dev.class-time.app; retain existing policy gate and do not enable signup for public users until legal approval. Ensure hosting CSP headers match source meta including exact custom API origin; preserve frame-ancestors none and no-referrer. Legacy account redirect remains on Supabase allowlist; canonical mail links point to custom account origin. Desktop dev env CLASSTIME_API_URL / CLASSTIME_ACCOUNT_WEB_URL use custom endpoints, packaged production defaults stay empty. Do not copy dev endpoints into production builds.

## Post-deployment smoke (no real emails)

```powershell
curl.exe -i -X POST "https://api-dev.class-time.app/v1/webhooks/resend" -H "Content-Type: application/json" -d "{}"
curl.exe -i -X POST "https://classtime-api-dev.classtime.workers.dev/v1/webhooks/resend" -H "Content-Type: application/json" -d "{}"
curl.exe -i -X OPTIONS "https://api-dev.class-time.app/v1/me/profile" -H "Origin: https://account-dev.class-time.app" -H "Access-Control-Request-Method: PATCH" -H "Access-Control-Request-Headers: authorization,content-type,if-match"
```

Expected both POST 400 invalid_request, no DB event. 404 = routing/version; 503 = signing secret/config; 429 = rate limit. Check /v1/version returns approved SHA on both. CORS preflight 204 exact allowed origin; repeat with legacy and untrusted origin (no allow-origin). Auth API without token 401, never an auth bypass.

## Signed mail E2E (separate explicit approval)

Do not enable global dispatch merely to test. Use a dedicated synthetic dev account and an isolated approved one-message outbox test, only an owned test inbox or Resend documented simulation recipient. Confirm any queued messages are isolated before enabling dispatch if required, and disable immediately afterward. SMTP Auth emails and Worker notifications are different paths; use a Worker-generated message ID correlated to the outbox row for status checks. Check verified signed event -> 200, delivered/bounced/complained state and suppression, replay same event ID -> duplicate=true without extra state change, bad signature/expired timestamp -> 400 and no DB write. Read only synthetic record IDs, timestamps/status; never store recipient addresses, secret, raw payload or token. Test email change old/new confirmation and desktop login/new session, prior session policy; test Student and Editor login, offline regression. No random recipients.

## Auth templates

See [template inventory and backup procedure](../auth-email-templates/README.md). Existing dashboard HTML has not been exported; do not replace it with generated lookalikes. Worker templates are separate. Auth links must follow supported token_hash types; invite/magic link are not supported by current account link handler. Confirm security notification templates contain no action token. Keep link tracking disabled for Auth confirmation if it rewrites links. Record template subjects, exact HTML and dashboard type, verify in dev, apply only with approval.

## Local rescue follow-up (repository only)

The dev custom domain route and `workers_dev: true` are declared together in `workers/api/wrangler.jsonc`. The Pages `_headers` file preserves the current API-capable CSP (rather than the older Supabase-only snapshot) and matches preview security headers, including global `Cache-Control: no-store`. Include `_headers` in the static deployment artifact and verify headers on both account hostnames after separately approved deployment. Existing exact-origin CORS stays in place; negative preflight coverage is extended. No remote deployment, binding, DNS, database or mail operation was performed as part of this recovery.

## 최신 비공개 운영 점검 (2026-12-10)

[읽기 전용 인프라 점검](PRIVATE_CLASSROOM_REMOTE_READINESS.md)을 기존 관찰보다 우선한다. 원격 50개 migration 이력은 manifest와 일치하며 3개 pending과 별도 DB 승인/owner 전환이 남아 있다. 현재 Worker owner binding 없음 및 DB approval 기본 false는 실제 학생 사용 차단 조건이다. 기존 runbook의 Phase 8A 공개 출시 방향은 #95의 비공개 정책으로 대체되며, 승인 전 원격 적용/배포하지 않는다.
