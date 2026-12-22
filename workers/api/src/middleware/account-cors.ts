import { cors } from 'hono/cors';

// Exact browser origins only. CORS is not authentication; route authorization remains mandatory.
// Keep the documented legacy Pages origin during custom-domain migration. No wildcard previews.
export const ACCOUNT_ORIGINS = [
  'https://account-dev.class-time.app',
  'https://classtime-account-dev.pages.dev',
];

// The operator console (web/admin) is served only from its custom domain behind Cloudflare Access.
// It may call the operator API alone; its pages.dev hostname is never granted.
export const ADMIN_ORIGINS = ['https://admin-dev.class-time.app'];
export const ADMIN_PATH_PREFIX = '/v1/admin/';

// The public homepage (site/, GitHub Pages) reads the public status endpoint only. GitHub Pages is shared by
// every repository of the account, so nothing beyond this anonymous GET is granted to it. The Pages site now
// answers on its custom domain (tharu8813.github.io/ClassTime redirects there); the old host stays for cached links.
export const SITE_ORIGINS = ['https://class-time.app', 'https://tharu8813.github.io'];
export const SITE_PUBLIC_PATHS = ['/v1/service-status'];

export function allowedCorsOrigin(origin: string, path: string): string | null {
  if (ACCOUNT_ORIGINS.includes(origin)) return origin;
  if (SITE_ORIGINS.includes(origin) && SITE_PUBLIC_PATHS.includes(path)) return origin;
  if (ADMIN_ORIGINS.includes(origin) && path.startsWith(ADMIN_PATH_PREFIX)) return origin;
  return null;
}

export const accountCors = cors({
  origin: (origin, c) => allowedCorsOrigin(origin, c.req.path),
  allowMethods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Authorization', 'Content-Type', 'If-Match', 'Idempotency-Key', 'X-Request-Id', 'ClassTime-Client'],
  exposeHeaders: ['X-Request-Id', 'ClassTime-Api-Version', 'X-Idempotency-Replayed', 'Idempotent-Replayed', 'Retry-After', 'ETag'],
  credentials: false,
  maxAge: 600,
});
