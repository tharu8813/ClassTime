import type { AppDeps } from '../deps.ts';
import { ApiError } from '../errors.ts';

/**
 * Session liveness check (`public.verify_live_session(sub, session_id)`, docs/backend/AUTH_ARCHITECTURE.md 5.3).
 *
 * Phase 1 defined the interface; Phase 3 connects the real implementation (`db/live-session.ts`, DB grade S,
 * server key). Routes opt in with `requireAuth({ liveSession: true })`. The result is never cached across requests.
 */
export interface LiveSessionVerifier {
  /** Resolves `true` when the session is live, `false` when it was signed out, banned or is being deleted. */
  isLive(input: { actorId: string; sessionId: string; requestId: string; env: Env; deps: AppDeps }): Promise<boolean>;
}

/** Fail-closed stand-in (503) for environments without a database. */
export const notConnectedLiveSessionVerifier: LiveSessionVerifier = {
  async isLive() {
    throw new ApiError('upstream_unavailable', {
      status: 503,
      cause: new Error('verify_live_session is not connected'),
    });
  },
};
