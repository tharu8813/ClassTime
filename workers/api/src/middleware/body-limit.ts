import { createMiddleware } from 'hono/factory';
import { ApiError } from '../errors.ts';
import type { AppEnv } from '../context.ts';

/** Default JSON body limit (docs/backend/API_CONTRACT.md 1.9). */
export const DEFAULT_BODY_LIMIT_BYTES = 64 * 1024;

const BODYLESS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Rejects oversized bodies before anything reads them: 413 when `Content-Length` exceeds the limit,
 * 411 when a body is sent without a length. Routes with a larger limit (draft sync 1 MiB, uploads 25 MB)
 * mount their own `bodyLimit(n)`; body readers must still stop at the limit while streaming
 * (see `readJsonBody`).
 */
export const bodyLimit = (maxBytes: number = DEFAULT_BODY_LIMIT_BYTES) =>
  createMiddleware<AppEnv>(async (c, next) => {
    if (BODYLESS.has(c.req.method)) return next();
    const length = c.req.header('Content-Length');
    if (length === undefined) {
      if (c.req.raw.body === null) return next();
      throw new ApiError('invalid_request', {
        status: 411,
        details: [{ field: 'Content-Length', issue: 'required' }],
      });
    }
    if (!/^\d{1,15}$/.test(length)) {
      throw new ApiError('invalid_request', { details: [{ field: 'Content-Length', issue: 'invalid' }] });
    }
    if (Number(length) > maxBytes) {
      throw new ApiError('payload_too_large', { details: [{ field: 'body', issue: `max_bytes_${maxBytes}` }] });
    }
    return next();
  });
