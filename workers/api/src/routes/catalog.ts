import { Hono } from 'hono';
import type { Context } from 'hono';
import { systemDbContext } from '../db/context.ts';
import { publicRateLimit } from '../middleware/rate-limit.ts';
import { CATALOG_MAX_AGE_SECONDS, getAddons, getFeatures, getPlans } from '../services/catalog.ts';
import { waitUntilFor } from '../services/wait-until.ts';
import type { AppEnv } from '../context.ts';

/**
 * Public catalog (API_CONTRACT.md 2.3, grade P: publishable key + `anon` RLS, no server key).
 * Responses are cached 5 minutes in the Cache API and by clients (`Cache-Control: public, max-age=300`).
 */
export const catalogRoutes = new Hono<AppEnv>();

const cacheHeaders = { 'Cache-Control': `public, max-age=${CATALOG_MAX_AGE_SECONDS}` };
const ctxOf = (c: Context<AppEnv>) => systemDbContext(c);

catalogRoutes.get('/v1/catalog/plans', publicRateLimit, async (c) =>
  c.json({ data: await getPlans(ctxOf(c), waitUntilFor(c)) }, 200, cacheHeaders));

catalogRoutes.get('/v1/catalog/features', publicRateLimit, async (c) =>
  c.json({ data: await getFeatures(ctxOf(c), waitUntilFor(c)) }, 200, cacheHeaders));

catalogRoutes.get('/v1/catalog/addons', publicRateLimit, async (c) =>
  c.json({ data: await getAddons(ctxOf(c), waitUntilFor(c)) }, 200, cacheHeaders));
