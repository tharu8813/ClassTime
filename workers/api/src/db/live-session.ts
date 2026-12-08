import type { LiveSessionVerifier } from '../auth/live-session.ts';
import { isSessionLive } from './sessions.ts';

/** Production `LiveSessionVerifier` (grade S). Fails closed: no secret binding or a DB error ⇒ 503, never "live". */
export const supabaseLiveSessionVerifier: LiveSessionVerifier = {
  isLive: ({ actorId, sessionId, requestId, env, deps }) =>
    isSessionLive({ requestId, env, deps }, { actorId, sessionId }),
};
