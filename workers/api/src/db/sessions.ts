import type { DbContext, SystemDbContext } from './context.ts';
import { privilegedDb } from './privileged.ts';
import { isoTimestamp } from './upstream.ts';
import { logoutAsUser } from './user-client.ts';

/** Session repository: liveness (S), device list (R `api.list_my_sessions`, M-09), sign-out everywhere (U Auth). */

export interface DeviceSessionRow {
  id: string;
  createdAt: string;
  userAgent: string | null;
}

interface SessionRpcRow {
  id: string;
  created_at: string;
  user_agent: string | null;
}

/**
 * `public.verify_live_session(sub, session_id)` (AUTH_ARCHITECTURE.md 5.3). Called by the auth middleware with the
 * claims of an already verified token; there is no request-supplied id here.
 */
export async function isSessionLive(ctx: SystemDbContext, claims: { actorId: string; sessionId: string }): Promise<boolean> {
  const result = await privilegedDb(ctx).rpc<unknown>(
    'verify_live_session',
    { p_user_id: claims.actorId, p_session_id: claims.sessionId },
    { schema: 'public', readOnly: true },
  );
  return result === true;
}

/** The caller's live sessions, newest first. Never includes IP addresses or token data (the RPC does not return them). */
export async function listMySessions(ctx: DbContext): Promise<DeviceSessionRow[]> {
  const rows = await privilegedDb(ctx).rpc<SessionRpcRow[] | null>(
    'list_my_sessions',
    { p_actor_id: ctx.actorId },
    { schema: 'api', readOnly: true },
  );
  return (Array.isArray(rows) ? rows : []).map((row) => ({
    id: row.id,
    createdAt: isoTimestamp(row.created_at),
    userAgent: row.user_agent,
  }));
}

/**
 * Signs the caller out on every device: Supabase Auth `POST /logout?scope=global` with the caller's own token
 * (revokes every refresh token). Access tokens stay valid until `exp`, but every grade S/R route checks
 * `verify_live_session`, so the Worker rejects them right away.
 *
 * Revoking a single other device is not offered: the Auth API's sign-out (also the admin variant) takes the user's
 * JWT and a scope (`global` | `local` | `others`), not a session id (AUTH_ARCHITECTURE.md 7, checked 2026-12-08).
 */
export async function revokeAllMySessions(ctx: DbContext): Promise<void> {
  await logoutAsUser({ env: ctx.env, deps: ctx.deps, accessToken: ctx.accessToken }, 'global');
}
