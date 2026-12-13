import { ApiError } from '../errors.ts';
import type { AppDeps } from '../deps.ts';
import { mapDbError, type DbGrade } from './errors.ts';
import { assertUpstreamAllowed } from '../middleware/write-freeze.ts';

/**
 * The single HTTP path from the Worker to Supabase (PostgREST and Auth). Used by the grade P/U clients
 * (`user-client.ts`) and the grade S/R client (`privileged.ts`); route code never calls it directly.
 *
 * - 8 s timeout per attempt; reads (`retry: true`) are retried once on network errors and 5xx (API_CONTRACT.md 1.12).
 * - Error bodies are parsed only for `code`/`message` and mapped by `errors.ts`; upstream text never reaches the client.
 */

export const SUPABASE_TIMEOUT_MS = 8000;
const MAX_ERROR_BODY_CHARS = 4096;

export interface UpstreamRequest {
  grade: DbGrade;
  method: 'GET' | 'POST' | 'PATCH' | 'PUT';
  /** Path below SUPABASE_URL, e.g. `/rest/v1/profiles`, `/rest/v1/rpc/verify_live_session`, `/auth/v1/logout`. */
  path: string;
  query?: Record<string, string>;
  headers: Record<string, string>;
  body?: unknown;
  /** Retry once on network errors and 5xx. Only for calls without side effects. */
  retry?: boolean;
  /** `json` (default) parses the body; `none` expects no body (e.g. 204). */
  expect?: 'json' | 'none';
}

export interface UpstreamEnv {
  env: Env;
  deps: AppDeps;
}

export async function supabaseRequest(ctx: UpstreamEnv, request: UpstreamRequest): Promise<unknown> {
  const { env, deps } = ctx;
  if (!env.SUPABASE_URL) {
    throw new ApiError('upstream_unavailable', { cause: new Error('SUPABASE_URL binding missing') });
  }
  // Backup write freeze: a call with side effects (no `retry`) is refused before it leaves the Worker.
  assertUpstreamAllowed(env as { WRITE_FREEZE?: string }, request);
  const url = new URL(request.path, env.SUPABASE_URL);
  for (const [name, value] of Object.entries(request.query ?? {})) url.searchParams.set(name, value);
  const headers: Record<string, string> = { Accept: 'application/json', ...request.headers };
  let body: string | undefined;
  if (request.body !== undefined) {
    body = JSON.stringify(request.body);
    headers['Content-Type'] = 'application/json';
  }

  const attempts = request.retry ? 2 : 1;
  let lastError: ApiError | undefined;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    let response: Response;
    try {
      response = await deps.fetch(url.toString(), {
        method: request.method,
        headers,
        ...(body === undefined ? {} : { body }),
        signal: AbortSignal.timeout(SUPABASE_TIMEOUT_MS),
      });
    } catch (error) {
      const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      lastError = new ApiError(timedOut ? 'upstream_timeout' : 'upstream_unavailable', { cause: error });
      continue;
    }
    if (response.ok) {
      if (request.expect === 'none' || response.status === 204) {
        await response.body?.cancel();
        return undefined;
      }
      try {
        return await response.json();
      } catch (error) {
        throw new ApiError('upstream_unavailable', { status: 502, cause: error });
      }
    }
    const failure = await readFailure(response);
    const mapped = mapDbError({ status: response.status, code: failure.code, message: failure.message, grade: request.grade });
    if (response.status >= 500 && attempt + 1 < attempts) {
      lastError = mapped;
      continue;
    }
    throw mapped;
  }
  throw lastError ?? new ApiError('upstream_unavailable');
}

/** Extracts `code`/`message` (PostgREST) or `error_code`/`msg` (Auth) without keeping the body. */
async function readFailure(response: Response): Promise<{ code?: string; message?: string }> {
  let text: string;
  try {
    text = (await response.text()).slice(0, MAX_ERROR_BODY_CHARS);
  } catch {
    return {};
  }
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const code = parsed['code'] ?? parsed['error_code'];
    const message = parsed['message'] ?? parsed['msg'];
    return {
      ...(typeof code === 'string' ? { code } : {}),
      ...(typeof message === 'string' ? { message } : {}),
    };
  } catch {
    return {};
  }
}

/** PostgREST `in.(…)` filter value for UUIDs that were already validated. */
export function inList(ids: readonly string[]): string {
  return `in.(${ids.join(',')})`;
}

/** Normalises a Postgres timestamptz string (`2026-12-08 03:00:00.123+00`) to ISO 8601 UTC. */
export function isoTimestamp(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new ApiError('upstream_unavailable', { status: 502, cause: new Error('Invalid timestamp from database') });
  return date.toISOString();
}
