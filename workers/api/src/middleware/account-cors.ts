import { cors } from 'hono/cors';

// Exact browser origins only. CORS is not authentication; route authorization remains mandatory.
// Keep the documented legacy Pages origin during custom-domain migration. No wildcard previews.
export const ACCOUNT_ORIGINS = [
  'https://account-dev.class-time.app',
  'https://classtime-account-dev.pages.dev',
];

export const accountCors = cors({
  origin: ACCOUNT_ORIGINS,
  allowMethods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Authorization', 'Content-Type', 'If-Match', 'Idempotency-Key', 'X-Request-Id', 'ClassTime-Client'],
  exposeHeaders: ['X-Request-Id', 'ClassTime-Api-Version', 'X-Idempotency-Replayed', 'Idempotent-Replayed', 'Retry-After', 'ETag'],
  credentials: false,
  maxAge: 600,
});
