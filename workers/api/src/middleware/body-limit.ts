import { createMiddleware } from 'hono/factory';
import { ApiError } from '../errors.ts';
import type { AppEnv } from '../context.ts';

/** Default JSON body limit (docs/backend/API_CONTRACT.md 1.9). */
export const DEFAULT_BODY_LIMIT_BYTES = 64 * 1024;
/** Draft batch sync body limit (1 MiB). */
export const DRAFT_BODY_LIMIT_BYTES = 1024 * 1024;
/** Binary storage upload limit (25 MB). */
export const STORAGE_UPLOAD_LIMIT_BYTES = 25_000_000;

const BODYLESS = new Set(['GET', 'HEAD', 'OPTIONS']);
const DRAFT_SYNC_PATH = /^\/v1\/workspaces\/[^/]+\/draft$/;
const STORAGE_UPLOAD_PATH = /^\/v1\/storage\/uploads\/[^/]+$/;

function routeLimitFor(method: string, path: string): number {
  if (method === 'PATCH' && DRAFT_SYNC_PATH.test(path)) return DRAFT_BODY_LIMIT_BYTES;
  if (method === 'PUT' && STORAGE_UPLOAD_PATH.test(path)) return STORAGE_UPLOAD_LIMIT_BYTES;
  return DEFAULT_BODY_LIMIT_BYTES;
}

/**
 * Rejects oversized bodies before anything reads them: 413 when `Content-Length` exceeds the limit,
 * 411 when a body is sent without a length. When called without an explicit `maxBytes`, applies
 * route-specific limits for draft sync (1 MiB) and storage uploads (25 MB) and 64 KiB elsewhere.
 */
export const bodyLimit = (maxBytes?: number) =>
  createMiddleware<AppEnv>(async (c, next) => {
    if (BODYLESS.has(c.req.method)) return next();
    const limit = maxBytes ?? routeLimitFor(c.req.method, c.req.path);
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
    if (Number(length) > limit) {
      throw new ApiError('payload_too_large', { details: [{ field: 'body', issue: `max_bytes_${limit}` }] });
    }
    return next();
  });
