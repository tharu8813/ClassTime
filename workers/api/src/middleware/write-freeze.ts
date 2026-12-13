import { createMiddleware } from 'hono/factory';
import { ApiError } from '../errors.ts';
import type { AppEnv } from '../context.ts';

/**
 * Backup write freeze for the deployed v19 source (commit f8ec6246), minimal port of the gate in PR #383.
 * Enabled only by the deploy-time var `WRITE_FREEZE='true'`; any other value leaves the API unchanged.
 * Every non-safe method gets 503 before any handler runs, and safe requests see a read-only bucket.
 * Writes by RPCs inside safe handlers are refused by the database freeze (scripts/backup-write-freeze/freeze.sql).
 * This source has no scheduled handler, so there is no Cron to stop.
 */
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const R2_WRITES = new Set(['put', 'delete', 'createMultipartUpload', 'resumeMultipartUpload']);
const frozenError = () => new ApiError('maintenance', { details: [{ field: 'service', issue: 'write_freeze' }] });

export const isWriteFrozen = (env: { WRITE_FREEZE?: string }): boolean => env.WRITE_FREEZE === 'true';

export function readOnlyBucket(bucket: R2Bucket): R2Bucket {
  return new Proxy(bucket, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && R2_WRITES.has(prop)) return () => { throw frozenError(); };
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

export const writeFreeze = createMiddleware<AppEnv>(async (c, next) => {
  if (!isWriteFrozen(c.env as { WRITE_FREEZE?: string })) return next();
  if (!SAFE_METHODS.has(c.req.method)) throw frozenError();
  if (c.env.CLASSTIME_STORAGE) c.env = { ...c.env, CLASSTIME_STORAGE: readOnlyBucket(c.env.CLASSTIME_STORAGE) };
  return next();
});
