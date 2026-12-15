import type { Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import { ApiError } from '../errors.ts';
import type { AppEnv } from '../context.ts';

/** Periods of the rate-limit bindings (wrangler.jsonc): 60 s, file transfers 10 s. */
export const RETRY_AFTER_SECONDS = 60;
export const TRANSFER_RETRY_AFTER_SECONDS = 10;

export const rateLimitedError = (retryAfterSeconds = RETRY_AFTER_SECONDS) =>
  new ApiError('rate_limited', { headers: { 'Retry-After': String(retryAfterSeconds) } });

/** Key for unauthenticated callers: a hash of CF-Connecting-IP (the raw address is never stored). */
export async function clientIpKey(c: Context<AppEnv>): Promise<string> {
  const ip = c.req.header('CF-Connecting-IP') ?? 'unknown';
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`classtime-rl:${ip}`));
  const hex = [...new Uint8Array(digest).slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `ip:${hex}`;
}

/** Throws 429 when the caller's IP is over the public limit (60/60 s). */
export async function enforcePublicLimit(c: Context<AppEnv>): Promise<void> {
  const allowed = await c.get('deps').rateLimit(c.env, 'public', await clientIpKey(c));
  if (!allowed) throw rateLimitedError();
}

/** Unauthenticated routes (health is not limited). */
export const publicRateLimit = createMiddleware<AppEnv>(async (c, next) => {
  await enforcePublicLimit(c);
  return next();
});

/** Authenticated routes, after `requireAuth`: per user (120/60 s). */
export const userRateLimit = createMiddleware<AppEnv>(async (c, next) => {
  const allowed = await c.get('deps').rateLimit(c.env, 'user', `user:${c.get('auth').actorId}`);
  if (!allowed) throw rateLimitedError();
  return next();
});

/** File upload/download routes, after `requireAuth`: per user (200/10 s), separate from the general limit. */
export const transferRateLimit = createMiddleware<AppEnv>(async (c, next) => {
  const allowed = await c.get('deps').rateLimit(c.env, 'transfer', `transfer:${c.get('auth').actorId}`);
  if (!allowed) throw rateLimitedError(TRANSFER_RETRY_AFTER_SECONDS);
  return next();
});

/** Join-code brute-force rate limit, after `requireAuth`: per user (10/60 s). */
export const joinRateLimit = createMiddleware<AppEnv>(async (c, next) => {
  const allowed = await c.get('deps').rateLimit(c.env, 'join', `join:${c.get('auth').actorId}`);
  if (!allowed) throw rateLimitedError();
  return next();
});
