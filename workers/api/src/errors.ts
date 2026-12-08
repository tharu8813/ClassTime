import {
  ERROR_HTTP_STATUS,
  ERROR_MESSAGES_KO,
  type ErrorCode,
  type ErrorDetail,
} from '../../../packages/api-contract/src/index.ts';

export interface ApiErrorOptions {
  /** Override the default HTTP status for the code (e.g. 502 for upstream_unavailable). */
  status?: number;
  /** Override the default Korean message. Never pass SQL, stack or upstream text here. */
  message?: string;
  details?: ErrorDetail[];
  headers?: Record<string, string>;
  /** Internal cause, logged by name only and never sent to the client. */
  cause?: unknown;
}

/**
 * The only error type route and middleware code should throw on purpose.
 * The error handler turns it into the common `{ error: { code, message, requestId, details } }` body.
 */
export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly userMessage: string;
  readonly details: ErrorDetail[] | undefined;
  readonly headers: Record<string, string>;

  constructor(code: ErrorCode, options: ApiErrorOptions = {}) {
    super(code, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'ApiError';
    this.code = code;
    this.status = options.status ?? ERROR_HTTP_STATUS[code];
    this.userMessage = options.message ?? ERROR_MESSAGES_KO[code];
    this.details = options.details;
    this.headers = options.headers ?? {};
  }
}

export const isApiError = (value: unknown): value is ApiError => value instanceof ApiError;

/*
 * DB guard exception → error code mapping (docs/backend/API_CONTRACT.md 1.5) belongs to the
 * database access layer and is added in Phase 3 (`src/db/errors.ts`, roadmap 2.1).
 */
