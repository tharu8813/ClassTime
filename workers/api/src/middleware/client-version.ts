import { createMiddleware } from 'hono/factory';
import { ApiError } from '../errors.ts';
import { compareVersions, parseClientHeader } from '../version.ts';
import type { AppEnv } from '../context.ts';

/** Paths a too-old client must still reach (to learn that it is too old). */
const EXEMPT_PATHS = new Set(['/v1/health', '/v1/version', '/v1/client-compat']);

/**
 * `ClassTime-Client` check (docs/backend/API_CONTRACT.md 1.6, 1.14).
 * - absent: allowed (monitoring, scripts)
 * - malformed: 400 invalid_request
 * - desktop client older than MIN_CLIENT_VERSION: 426 client_upgrade_required (local features keep working)
 * The exempt system paths ignore the header entirely (client-compat reads it itself).
 */
export const clientVersion = createMiddleware<AppEnv>(async (c, next) => {
  if (EXEMPT_PATHS.has(c.req.path)) return next();
  const client = parseClientHeader(c.req.header('ClassTime-Client'));
  if (client === undefined) {
    throw new ApiError('invalid_request', { details: [{ field: 'ClassTime-Client', issue: 'invalid_format' }] });
  }
  if (client && client.kind !== 'web' && compareVersions(client.version, c.env.MIN_CLIENT_VERSION) < 0) {
    throw new ApiError('client_upgrade_required', {
      details: [{ field: 'ClassTime-Client', issue: `minimum_version_${c.env.MIN_CLIENT_VERSION}` }],
    });
  }
  return next();
});
