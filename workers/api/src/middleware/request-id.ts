import { createMiddleware } from 'hono/factory';
import type { AppDeps } from '../deps.ts';
import type { AppEnv } from '../context.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * `X-Request-Id` (docs/backend/API_CONTRACT.md 1.6): keep a client-sent UUID, otherwise generate one.
 * Also installs the dependency container and the headers every response carries.
 */
export const requestContext = (deps: AppDeps) =>
  createMiddleware<AppEnv>(async (c, next) => {
    const sent = c.req.header('X-Request-Id');
    const requestId = sent && UUID.test(sent) ? sent.toLowerCase() : crypto.randomUUID();
    c.set('requestId', requestId);
    c.set('deps', deps);
    await next();
    c.res.headers.set('X-Request-Id', requestId);
    c.res.headers.set('ClassTime-Api-Version', c.env.API_VERSION || '1.0');
    c.res.headers.set('X-Content-Type-Options', 'nosniff');
    if (!c.res.headers.has('Cache-Control')) c.res.headers.set('Cache-Control', 'no-store');
  });
