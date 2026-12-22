import type { Context, ErrorHandler, NotFoundHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ErrorResponse } from '../../../../packages/api-contract/src/index.ts';
import { ApiError } from '../errors.ts';
import type { AppEnv } from '../context.ts';

/** Default `Retry-After` (seconds) for retryable statuses whose error did not set one. */
export const DEFAULT_RETRY_AFTER_SECONDS: Readonly<Record<number, number>> = { 429: 60, 503: 30 };

/** Builds the common error body. Never includes SQL, stack traces or upstream text. */
export function errorResponse(c: Context<AppEnv>, error: ApiError): Response {
  const requestId = c.get('requestId') ?? crypto.randomUUID();
  const body: ErrorResponse = {
    error: {
      code: error.code,
      message: error.userMessage,
      requestId,
      ...(error.details && error.details.length > 0 ? { details: error.details } : {}),
    },
  };
  const response = c.json(body, error.status as 400);
  for (const [name, value] of Object.entries(error.headers)) response.headers.set(name, value);
  // API_CONTRACT.md 1.6: every 429 and 503 tells the client when to retry, even when the thrower set no value.
  const retryAfter = DEFAULT_RETRY_AFTER_SECONDS[error.status];
  if (retryAfter !== undefined && !response.headers.has('Retry-After')) response.headers.set('Retry-After', String(retryAfter));
  response.headers.set('X-Request-Id', requestId);
  response.headers.set('Cache-Control', 'no-store');
  return response;
}

/** Logs without tokens, personal data or request bodies: request id, code and error class only. */
function logError(c: Context<AppEnv>, error: ApiError, cause: unknown): void {
  const entry = {
    level: error.status >= 500 ? 'error' : 'warn',
    requestId: c.get('requestId'),
    method: c.req.method,
    route: c.req.routePath,
    code: error.code,
    status: error.status,
    cause: cause instanceof Error ? cause.name : typeof cause,
  };
  console.log(JSON.stringify(entry));
}

export const onError: ErrorHandler<AppEnv> = (err, c) => {
  if (err instanceof ApiError) {
    if (err.status >= 500) logError(c, err, err.cause);
    return errorResponse(c, err);
  }
  if (err instanceof HTTPException && err.status < 500) {
    const apiError = new ApiError(err.status === 413 ? 'payload_too_large' : 'invalid_request', { status: err.status });
    return errorResponse(c, apiError);
  }
  const internal = new ApiError('internal', { cause: err });
  logError(c, internal, err);
  return errorResponse(c, internal);
};

export const onNotFound: NotFoundHandler<AppEnv> = (c) => errorResponse(c, new ApiError('not_found'));
