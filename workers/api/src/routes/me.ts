import { Hono } from 'hono';
import { Me } from '../../../../packages/api-contract/src/index.ts';
import { loadMe } from '../db/profiles.ts';
import { ApiError } from '../errors.ts';
import { requireAuth } from '../middleware/auth.ts';
import { userRateLimit } from '../middleware/rate-limit.ts';
import type { AppEnv } from '../context.ts';

export const meRoutes = new Hono<AppEnv>();

/**
 * GET /v1/me — the caller's profile and global roles (DB grade U: user token + RLS, no secret key).
 * Session liveness (`verify_live_session`) is added in Phase 3 together with the server key.
 */
meRoutes.get('/v1/me', requireAuth(), userRateLimit, async (c) => {
  const auth = c.get('auth');
  const me = await loadMe({ env: c.env, deps: c.get('deps'), accessToken: auth.accessToken }, auth.actorId);
  // The trigger `private.handle_new_user()` always creates the row; a missing row means RLS hid it.
  if (!me) throw new ApiError('not_found');
  const data = Me.parse(me);
  return c.json({ data }, 200, { ETag: `"${data.revision}"` });
});
