import type { Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import { parseBearer } from '../auth/jwt.ts';
import { ApiError, isApiError } from '../errors.ts';
import { enforcePublicLimit } from './rate-limit.ts';
import type { AppEnv } from '../context.ts';

export interface RequireAuthOptions {
  /**
   * Also require `public.verify_live_session` (writes, personal data and grades, admin APIs —
   * AUTH_ARCHITECTURE.md 5.3). Uses the server key (Phase 3); without it such routes answer 503.
   */
  liveSession?: boolean;
}

function waitUntilFor(c: Context<AppEnv>): (promise: Promise<unknown>) => void {
  return (promise) => {
    try {
      c.executionCtx.waitUntil(promise);
    } catch {
      // No execution context (unit tests calling app.request): let the promise run on its own.
      promise.catch(() => undefined);
    }
  };
}

/**
 * Verifies `Authorization: Bearer <Supabase access token>` and sets `c.var.auth`.
 * Failed attempts count against the caller IP's public rate limit, so guessing tokens is throttled.
 */
export const requireAuth = (options: RequireAuthOptions = {}) =>
  createMiddleware<AppEnv>(async (c, next) => {
    const deps = c.get('deps');
    let verified;
    try {
      const token = parseBearer(c.req.header('Authorization'));
      if (!token) throw new ApiError('unauthorized');
      verified = { token, claims: await deps.verifyAccessToken(token, c.env, waitUntilFor(c)) };
    } catch (error) {
      if (isApiError(error) && error.status === 401) await enforcePublicLimit(c);
      throw error;
    }
    const { token, claims } = verified;
    if (options.liveSession) {
      const live = await deps.liveSession.isLive({
        actorId: claims.sub,
        sessionId: claims.sessionId,
        requestId: c.get('requestId'),
        env: c.env,
        deps,
      });
      if (!live) throw new ApiError('session_revoked');
    }
    c.set('auth', { actorId: claims.sub, sessionId: claims.sessionId, accessToken: token, expiresAt: claims.exp,
      ...(claims.passwordAuthenticatedAt === undefined ? {} : { passwordAuthenticatedAt: claims.passwordAuthenticatedAt }) });
    return next();
  });
