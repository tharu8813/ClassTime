import { createMiddleware } from 'hono/factory';
import { ApiError } from '../errors.ts';
import type { AppEnv } from '../context.ts';

/** Methods that never change state. Every other method is a write path. */
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Backup write freeze (docs/backend/BACKUP_WRITE_FREEZE.md).
 * `MAINTENANCE_MODE` only advertises maintenance to clients; it blocks nothing. This gate does.
 * Enabled only by the deploy-time var `WRITE_FREEZE='true'` (not the DB flag), so the freeze is
 * tied to one observable deployment version and cannot be undone by a database write. Any other
 * value, including an absent var, leaves the API writable. The Cron handler checks the same var.
 */
export function isWriteFrozen(env: { WRITE_FREEZE?: string }): boolean {
  return env.WRITE_FREEZE === 'true';
}

export const writeFreeze = createMiddleware<AppEnv>(async (c, next) => {
  if (SAFE_METHODS.has(c.req.method) || !isWriteFrozen(c.env as { WRITE_FREEZE?: string })) return next();
  throw new ApiError('maintenance', { details: [{ field: 'service', issue: 'write_freeze' }] });
});
