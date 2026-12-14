import { ApiError } from '../errors.ts';
import type { DbContext } from './context.ts';
import { privilegedDb } from './privileged.ts';

/**
 * One-time web sign-in for the signed-in desktop user (grade A: Auth admin API, server key).
 *
 * The desktop app already holds a live session. To open the ClassTime website already signed in, the Worker asks
 * Auth for a magic-link token for the caller's own account (`generate_link`, which sends no email) and returns only
 * its hashed token. The website exchanges it once with `verifyOtp({ type: 'magiclink', token_hash })`; Auth expires
 * it with the email OTP lifetime and rejects a second use. The email address never leaves this function.
 */
export async function createWebSignInToken(ctx: DbContext): Promise<string> {
  const db = privilegedDb(ctx);
  const user = await db.authAdmin<{ id?: unknown; email?: unknown; banned_until?: unknown }>(
    'GET', `/auth/v1/admin/users/${encodeURIComponent(ctx.actorId)}`);
  if (user?.id !== ctx.actorId || typeof user.email !== 'string' || !user.email.includes('@')) {
    throw new ApiError('not_found');
  }
  const bannedUntil = typeof user.banned_until === 'string' ? Date.parse(user.banned_until) : NaN;
  if (Number.isFinite(bannedUntil) && bannedUntil > Date.now()) throw new ApiError('forbidden');

  const link = await db.authAdmin<{ hashed_token?: unknown; properties?: { hashed_token?: unknown } }>(
    'POST', '/auth/v1/admin/generate_link', { type: 'magiclink', email: user.email });
  const hashed = link?.properties?.hashed_token ?? link?.hashed_token;
  if (typeof hashed !== 'string' || !/^[A-Za-z0-9_-]{8,256}$/.test(hashed)) {
    throw new ApiError('upstream_unavailable', { status: 503 });
  }
  return hashed;
}
