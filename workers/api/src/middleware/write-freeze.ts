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

const frozenError = () => new ApiError('maintenance', { details: [{ field: 'service', issue: 'write_freeze' }] });
const R2_WRITES = new Set(['put', 'delete', 'createMultipartUpload', 'resumeMultipartUpload']);

/** Read-only view of the bucket: a safe request that tries to write during a freeze fails closed. */
export function readOnlyBucket(bucket: R2Bucket): R2Bucket {
  return new Proxy(bucket, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && R2_WRITES.has(prop)) return () => { throw frozenError(); };
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/** Called by the single Supabase request path: while frozen only reads and side-effect-free RPCs pass. */
export function assertUpstreamAllowed(env: { WRITE_FREEZE?: string }, request: { method: string; retry?: boolean }): void {
  if (isWriteFrozen(env) && request.method !== 'GET' && request.retry !== true) throw frozenError();
}

export const writeFreeze = createMiddleware<AppEnv>(async (c, next) => {
  if (!isWriteFrozen(c.env as { WRITE_FREEZE?: string })) return next();
  if (!SAFE_METHODS.has(c.req.method)) throw frozenError();
  // Defence in depth for safe methods: no handler may write to R2 while frozen.
  if (c.env.CLASSTIME_STORAGE) c.env = { ...c.env, CLASSTIME_STORAGE: readOnlyBucket(c.env.CLASSTIME_STORAGE) };
  return next();
});
