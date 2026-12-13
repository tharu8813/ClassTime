/**
 * Bindings that `wrangler types` cannot see because they are not in wrangler.jsonc yet.
 *
 * SUPABASE_SECRET_KEY — Supabase secret API key (`sb_secret_…`), DB access grades S/R (docs/backend/DATABASE_ACCESS.md 2.1).
 * Not registered on the remote Worker: registering it needs explicit user approval. Optional on purpose: without it the
 * server-key paths fail closed with 503 (`db/privileged.ts`). Only `src/db/privileged.ts` may read the value
 * (enforced by test/contract/db-boundary.test.ts).
 */
interface Env {
  SUPABASE_SECRET_KEY?: string;
  /** Server-only UUID of the single approved teacher/operator. Missing or invalid denies privileged routes. */
  PRIVATE_CLASSROOM_OWNER_ID?: string;
  JOIN_CODE_HMAC_SECRET?: string;
  RESEND_WEBHOOK_SECRET?: string;
  EMAIL_FROM_NOTICE?: string;
  EMAIL_REPLY_TO?: string;
  EMAIL_DAILY_BUDGET_LIMIT?: string;
  ACCOUNT_WEB_URL?: string;
  /** Online candidate only; server-side approval UUID and separate probe limiter. */
  ONLINE_PROMOTION_APPROVAL_ID?: string;
  RATE_LIMIT_PROMOTION?: { limit(options: {key:string}): Promise<{success:boolean}> };
}
