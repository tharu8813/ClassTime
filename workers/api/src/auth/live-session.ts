import { ApiError } from '../errors.ts';

/**
 * Session liveness check (`public.verify_live_session(sub, session_id)`, docs/backend/AUTH_ARCHITECTURE.md 5.3).
 *
 * Phase 1 defines the interface only. The real implementation needs the server-only Supabase key
 * (DB access grade S) and is connected in Phase 3. Until then any route that asks for a live session
 * fails closed with 503 instead of silently skipping the check.
 */
export interface LiveSessionVerifier {
  /** Resolves `true` when the session is live, `false` when it was signed out, banned or is being deleted. */
  isLive(input: { actorId: string; sessionId: string; requestId: string }): Promise<boolean>;
}

export const notConnectedLiveSessionVerifier: LiveSessionVerifier = {
  async isLive() {
    throw new ApiError('upstream_unavailable', {
      status: 503,
      cause: new Error('verify_live_session is connected in Phase 3'),
    });
  },
};
