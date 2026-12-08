import { Hono } from 'hono';
import {
  ApiVersion,
  ClientCompat,
  Health,
} from '../../../../packages/api-contract/src/index.ts';
import { publicRateLimit } from '../middleware/rate-limit.ts';
import { compareVersions, parseClientHeader } from '../version.ts';
import type { AppEnv } from '../context.ts';

/** Bindings reported by /v1/health (presence only, never values). */
export const HEALTH_BINDINGS = [
  'CLASSTIME_STORAGE',
  'RESEND_API_KEY',
  'SUPABASE_URL',
  'SUPABASE_PUBLISHABLE_KEY',
  'RATE_LIMIT_PUBLIC',
  'RATE_LIMIT_USER',
] as const satisfies readonly (keyof Env)[];

export const systemRoutes = new Hono<AppEnv>();

/** GET /v1/health — liveness and binding presence. No DB call, no rate limit. */
systemRoutes.get('/v1/health', (c) => {
  const env = c.env as unknown as Record<string, unknown>;
  const bindings: Record<string, boolean> = {};
  for (const name of HEALTH_BINDINGS) {
    const value = env[name];
    bindings[name] = value !== undefined && value !== null && value !== '';
  }
  const data: Health = {
    status: Object.values(bindings).every(Boolean) ? 'ok' : 'degraded',
    bindings,
  };
  return c.json({ data });
});

/** GET /v1/version — API version and build commit. */
systemRoutes.get('/v1/version', publicRateLimit, (c) => {
  const data: ApiVersion = { apiVersion: c.env.API_VERSION || '1.0', build: c.env.BUILD_COMMIT || 'dev' };
  return c.json({ data });
});

/**
 * GET /v1/client-compat — minimum/recommended desktop versions and the maintenance flag.
 * Phase 1 reads Worker vars; Phase 3 moves `maintenance` to `service_feature_flags.maintenance_mode`.
 */
systemRoutes.get('/v1/client-compat', publicRateLimit, (c) => {
  const client = parseClientHeader(c.req.header('ClassTime-Client'));
  const data: ClientCompat = {
    minimumVersion: c.env.MIN_CLIENT_VERSION,
    recommendedVersion: c.env.RECOMMENDED_CLIENT_VERSION,
    maintenance: c.env.MAINTENANCE_MODE === 'true',
    upgradeRequired: Boolean(client && client.kind !== 'web'
      && compareVersions(client.version, c.env.MIN_CLIENT_VERSION) < 0),
  };
  return c.json({ data });
});
