import { verifyAgainstSupabase, type VerifiedToken } from './auth/jwt.ts';
import type { LiveSessionVerifier } from './auth/live-session.ts';
import { supabaseLiveSessionVerifier } from './db/live-session.ts';

export type RateLimitScope = 'public' | 'user' | 'join' | 'transfer';

/**
 * Everything the app reaches outside its own code. Production uses `defaultDeps`; tests replace single
 * members (for example a local JWKS or an always-limited rate limiter) through `createApp(overrides)`.
 */
export interface AppDeps {
  verifyAccessToken(token: string, env: Env, waitUntil: (promise: Promise<unknown>) => void): Promise<VerifiedToken>;
  liveSession: LiveSessionVerifier;
  /** Returns true when the request may proceed. */
  rateLimit(env: Env, scope: RateLimitScope, key: string): Promise<boolean>;
  /** Outbound fetch for Supabase calls. */
  fetch: typeof fetch;
}

export const defaultDeps: AppDeps = {
  verifyAccessToken: (token, env, waitUntil) => verifyAgainstSupabase(token, env.SUPABASE_URL, waitUntil),
  liveSession: supabaseLiveSessionVerifier,
  async rateLimit(env, scope, key) {
    const binding =
      scope === 'public'
        ? env.RATE_LIMIT_PUBLIC
        : scope === 'join'
          ? env.RATE_LIMIT_JOIN
          : scope === 'transfer'
            ? env.RATE_LIMIT_TRANSFER
            : env.RATE_LIMIT_USER;
    // A missing binding is reported by /v1/health as degraded; requests are not blocked.
    if (!binding) return true;
    try {
      const { success } = await binding.limit({ key });
      return success;
    } catch {
      return true;
    }
  },
  fetch: (input, init) => fetch(input, init),
};
