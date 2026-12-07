import { ApiError } from '../errors.ts';
import type { AppDeps } from '../deps.ts';

/**
 * DB access grade U (docs/backend/DATABASE_ACCESS.md): PostgREST with the caller's own access token, so
 * Supabase RLS decides what is visible. Uses the publishable key only — never a secret key (Phase 1 rule).
 *
 * A thin `fetch` client instead of supabase-js keeps the bundle and per-request CPU small (ADR-0001 "결과").
 * Phase 3 owns the database layer and may replace this.
 */

export const SUPABASE_TIMEOUT_MS = 8000;

export interface UserDbContext {
  env: Env;
  deps: AppDeps;
  accessToken: string;
}

/** `GET /rest/v1/{table}?…`. Reads are retried once on network errors and 5xx (API_CONTRACT.md 1.12). */
export async function selectAsUser<Row>(
  ctx: UserDbContext,
  table: string,
  query: Record<string, string>,
): Promise<Row[]> {
  const { env, deps, accessToken } = ctx;
  if (!env.SUPABASE_URL || !env.SUPABASE_PUBLISHABLE_KEY) {
    throw new ApiError('upstream_unavailable', { cause: new Error('Supabase binding missing') });
  }
  const url = new URL(`/rest/v1/${table}`, env.SUPABASE_URL);
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
  const init: RequestInit = {
    method: 'GET',
    headers: {
      apikey: env.SUPABASE_PUBLISHABLE_KEY,
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
    },
  };

  let lastError: ApiError | undefined;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let response: Response;
    try {
      response = await deps.fetch(url.toString(), { ...init, signal: AbortSignal.timeout(SUPABASE_TIMEOUT_MS) });
    } catch (error) {
      const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      lastError = new ApiError(timedOut ? 'upstream_timeout' : 'upstream_unavailable', { cause: error });
      continue;
    }
    if (response.ok) {
      const rows: unknown = await response.json();
      if (!Array.isArray(rows)) throw new ApiError('upstream_unavailable', { status: 502, cause: new Error('Unexpected PostgREST body') });
      return rows as Row[];
    }
    // Drain the body so the connection can be reused; never forward upstream text.
    await response.body?.cancel();
    if (response.status === 401 || response.status === 403) {
      // Supabase rejected the token the Worker accepted (e.g. key rotated or token revoked upstream).
      throw new ApiError('unauthorized', { cause: new Error(`PostgREST ${response.status}`) });
    }
    if (response.status >= 500) {
      lastError = new ApiError('upstream_unavailable', { status: 502, cause: new Error(`PostgREST ${response.status}`) });
      continue;
    }
    throw new ApiError('internal', { cause: new Error(`PostgREST ${response.status}`) });
  }
  throw lastError ?? new ApiError('upstream_unavailable');
}
