import type { Context } from 'hono';
import type { AppDeps } from '../deps.ts';
import type { AppEnv } from '../context.ts';

/**
 * Repository context (docs/backend/DATABASE_ACCESS.md 2.1-3). Every repository function's first argument.
 * `actorId` is always the verified JWT subject: it is built from `c.get('auth')` and nothing else.
 */
export interface DbContext {
  readonly actorId: string;
  readonly sessionId: string;
  readonly requestId: string;
  /** The caller's access token, used only for grade U calls. Never logged. */
  readonly accessToken: string;
  readonly env: Env;
  readonly deps: AppDeps;
}

/** For public or system reads that have no actor (catalog, service flags). Never touches user rows. */
export interface SystemDbContext {
  /** Supplied only by isolated fixtures. Neither request context factory grants physical deletion. */
  readonly isolatedDelete?: (bucket: Pick<R2Bucket, 'delete'>, key: string) => Promise<void>;
  readonly requestId: string;
  readonly env: Env;
  readonly deps: AppDeps;
}

/** Builds the repository context from an authenticated request (`requireAuth` must run first). */
export function dbContext(c: Context<AppEnv>): DbContext {
  const auth = c.get('auth');
  return {
    actorId: auth.actorId,
    sessionId: auth.sessionId,
    requestId: c.get('requestId'),
    accessToken: auth.accessToken,
    env: c.env,
    deps: c.get('deps'),
  };
}

export function systemDbContext(c: Context<AppEnv>): SystemDbContext {
  return { requestId: c.get('requestId'), env: c.env, deps: c.get('deps') };
}
