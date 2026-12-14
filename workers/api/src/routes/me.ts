import { Hono } from 'hono';
import {
  DeviceSession,
  Entitlements,
  Me,
  ProfilePatch,
  STUDENT_PROFILE_FIELDS,
  WebSignInLink,
  WebSignInLinkRequest,
  TEACHER_PROFILE_FIELDS,
} from '../../../../packages/api-contract/src/index.ts';
import { dbContext } from '../db/context.ts';
import { loadMe, updateMyProfile } from '../db/profiles.ts';
import { listMySessions, revokeAllMySessions } from '../db/sessions.ts';
import { createWebSignInToken } from '../db/web-sign-in.ts';
import { ApiError } from '../errors.ts';
import { readJsonBody } from '../http/body.ts';
import { requireAuth } from '../middleware/auth.ts';
import { rateLimitedError, userRateLimit } from '../middleware/rate-limit.ts';
import { buildMyEntitlements } from '../services/entitlements.ts';
import { TEACHER_ROLE_REQUEST_POLICY } from '../services/teacher-role.ts';
import type { AppEnv } from '../context.ts';

/**
 * `/v1/me/*` (API_CONTRACT.md 2.2). The user id always comes from the verified token (`dbContext(c)`), never from the
 * request. Routes that change state or read billing/session data also require a live session (server key, grade S).
 */
export const meRoutes = new Hono<AppEnv>();

const IF_MATCH = /^"(\d{1,10})"$/;

/**
 * Role profile fields: a student edits school, grade, class and number; a teacher (or operator) edits school,
 * subject and introduction. A field of a role the caller does not hold answers 403 `forbidden`.
 */
export function assertRoleFields(patch: ProfilePatch, roles: readonly string[]): void {
  const student = roles.includes('student');
  const teacher = roles.includes('teacher') || roles.includes('admin');
  const deny = (field: string, issue: string) => { throw new ApiError('forbidden', { details: [{ field, issue }] }); };
  for (const field of STUDENT_PROFILE_FIELDS) if (patch[field] !== undefined && !student) deny(field, 'student_profile_field');
  for (const field of TEACHER_PROFILE_FIELDS) if (patch[field] !== undefined && !teacher) deny(field, 'teacher_profile_field');
  if (patch.schoolName !== undefined && !student && !teacher) deny('schoolName', 'role_profile_field');
}

/**
 * GET /v1/me — profile and global roles (grade U). The RLS policies already hide the row from a dead session, but
 * that answered 404 to a banned or deleted account, which clients do not treat as sign-out. Checking the live session
 * first answers 401 `session_revoked` instead.
 */
meRoutes.get('/v1/me', requireAuth({ liveSession: true }), userRateLimit, async (c) => {
  const me = await loadMe(dbContext(c));
  // The trigger `private.handle_new_user()` always creates the row; a missing row means RLS hid it.
  if (!me) throw new ApiError('not_found');
  const data = Me.parse(me);
  return c.json({ data }, 200, { ETag: `"${data.revision}"` });
});

/**
 * PATCH /v1/me/profile — display name, locale, avatar and role profile fields (grade U: column UPDATE grants +
 * `profiles_update_own`, M-02; role fields per `assertRoleFields`).
 * `If-Match` is required; a stale revision answers 409 `revision_conflict` with `details.currentRevision`.
 * The revision is read-compare-then-write: two devices of the same user saving within the same few milliseconds can
 * still both succeed (last write wins). Only the owner can edit the row, so this window is accepted.
 */
meRoutes.patch('/v1/me/profile', requireAuth({ liveSession: true }), userRateLimit, async (c) => {
  const ifMatch = c.req.header('If-Match');
  if (ifMatch === undefined) throw new ApiError('precondition_failed', { details: [{ field: 'If-Match', issue: 'required' }] });
  const match = IF_MATCH.exec(ifMatch.trim());
  if (!match) throw new ApiError('invalid_request', { details: [{ field: 'If-Match', issue: 'invalid_format' }] });
  const expected = Number(match[1]);

  const patch = await readJsonBody(c, ProfilePatch);
  const ctx = dbContext(c);
  const current = await loadMe(ctx);
  if (!current) throw new ApiError('not_found');
  if (current.revision !== expected) {
    throw new ApiError('revision_conflict', { details: [{ field: 'If-Match', issue: 'stale', currentRevision: current.revision }] });
  }
  assertRoleFields(patch, current.roles);
  const updated = await updateMyProfile(ctx, patch, current.roles);
  if (!updated) throw new ApiError('not_found');
  const data = Me.parse(updated);
  return c.json({ data }, 200, { ETag: `"${data.revision}"` });
});

/** GET /v1/me/entitlements — effective plan, limits, enabled feature codes (grade S, display only). */
meRoutes.get('/v1/me/entitlements', requireAuth({ liveSession: true }), userRateLimit, async (c) => {
  const data = Entitlements.parse(await buildMyEntitlements(dbContext(c)));
  return c.json({ data });
});

/** GET /v1/me/sessions — signed-in devices (grade R `api.list_my_sessions`, M-09). */
meRoutes.get('/v1/me/sessions', requireAuth({ liveSession: true }), userRateLimit, async (c) => {
  const ctx = dbContext(c);
  const rows = await listMySessions(ctx);
  const data = rows.map((row) => DeviceSession.parse({ ...row, current: row.id === ctx.sessionId }));
  return c.json({ data });
});

/** POST /v1/me/sessions:revoke-all — sign out on every device, including this one. Idempotent. */
meRoutes.post('/v1/me/sessions:revoke-all', requireAuth({ liveSession: true }), userRateLimit, async (c) => {
  await revokeAllMySessions(dbContext(c));
  return c.body(null, 204);
});

const DEFAULT_WEB_SITE_URL = 'https://account-dev.class-time.app';

/** The merged website origin: an https origin without credentials, path, query or fragment; otherwise the default. */
export function webSiteOrigin(raw: string | undefined): string {
  if (!raw) return DEFAULT_WEB_SITE_URL;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) {
      return DEFAULT_WEB_SITE_URL;
    }
    return url.origin;
  } catch {
    return DEFAULT_WEB_SITE_URL;
  }
}

/**
 * POST /v1/me/web-sign-in-link — the desktop app opens the website already signed in (one-time magic-link token,
 * no email sent; db/web-sign-in.ts). Live session required; at most 10 links per user per minute (join limiter).
 * The response is never cached and the URL carries the hashed token only to the account confirm page.
 */
meRoutes.post('/v1/me/web-sign-in-link', requireAuth({ liveSession: true }), async (c) => {
  const allowed = await c.get('deps').rateLimit(c.env, 'join', `web-sign-in:${c.get('auth').actorId}`);
  if (!allowed) throw rateLimitedError();
  const body = await readJsonBody(c, WebSignInLinkRequest);
  const tokenHash = await createWebSignInToken(dbContext(c));
  const url = new URL('/account/auth/confirm/', webSiteOrigin(c.env.WEB_SITE_URL));
  url.searchParams.set('token_hash', tokenHash);
  url.searchParams.set('type', 'magiclink');
  url.searchParams.set('next', body.page);
  const data = WebSignInLink.parse({ url: url.toString() });
  return c.json({ data }, 200, { 'Cache-Control': 'no-store' });
});

/**
 * POST /v1/me/roles:request-teacher — disabled until the approval method is decided (services/teacher-role.ts).
 * Answers 403 `forbidden` with `details[].issue = teacher_role_request_disabled`; nothing is written.
 */
meRoutes.post('/v1/me/roles:request-teacher', requireAuth(), userRateLimit, async () => {
  if (TEACHER_ROLE_REQUEST_POLICY === 'disabled') {
    throw new ApiError('forbidden', { details: [{ issue: 'teacher_role_request_disabled' }] });
  }
  throw new ApiError('internal');
});
