import { ApiError } from '../errors.ts';
import { supabaseRequest, type UpstreamEnv } from './upstream.ts';

/**
 * DB access grades S and R (docs/backend/DATABASE_ACCESS.md 2.1, ADR-0005) — the ONLY module that reads
 * `SUPABASE_SECRET_KEY`. The key bypasses RLS, so:
 *  1. Only repository modules in `src/db/` import this file (test/contract/db-boundary.test.ts fails otherwise).
 *  2. Every repository function takes `(ctx: DbContext, …)` and scopes its query to `ctx.actorId`; user-id columns
 *     are filled from `ctx.actorId` only, never from request values.
 *  3. Without the secret binding every call fails closed with 503 `upstream_unavailable`.
 *
 * The new Supabase secret key (`sb_secret_…`) goes on the `apikey` header only; the gateway maps it to `service_role`.
 * A legacy JWT-shaped service key (`eyJ…`, local CLI stacks only) additionally needs `Authorization`.
 */

export interface PrivilegedDb {
  /** Grade S read. `query` must contain the actor scope filter. */
  select<Row>(table: string, query: Record<string, string>): Promise<Row[]>;
  /** Grade S insert (or upsert when `upsertOnConflict` is set). */
  insert<Row>(
    table: string,
    body: Record<string, unknown>,
    options?: { returnRepresentation?: boolean; upsertOnConflict?: string },
  ): Promise<Row[]>;
  /** Grade S patch with `Prefer: return=representation`. */
  patch<Row>(table: string, query: Record<string, string>, body: Record<string, unknown>): Promise<Row[]>;
  /** Grade R/S RPC. `schema` selects the PostgREST profile (`api` needs to be an exposed schema). */
  rpc<Result>(fn: string, args: Record<string, unknown>, options: { schema: 'public' | 'api'; readOnly: boolean }): Promise<Result>;
  /** Grade S Auth Admin read (e.g., `/auth/v1/admin/users/:id`). Never log returned email addresses. */
  authAdminGet<Result>(path: string): Promise<Result>;
  /** Grade A Supabase Auth Admin API call (`/auth/v1/admin/...`). */
  authAdmin<Result>(method: 'GET' | 'PUT' | 'POST', path: string, body?: unknown): Promise<Result>;
}

function secretHeaders(env: Env): Record<string, string> {
  const key = env.SUPABASE_SECRET_KEY;
  if (!key) {
    throw new ApiError('upstream_unavailable', { status: 503, cause: new Error('SUPABASE_SECRET_KEY not configured') });
  }
  return key.startsWith('eyJ') ? { apikey: key, Authorization: `Bearer ${key}` } : { apikey: key };
}

export function privilegedDb(ctx: UpstreamEnv): PrivilegedDb {
  return {
    async select<Row>(table: string, query: Record<string, string>) {
      const body = await supabaseRequest(ctx, {
        grade: 'S',
        method: 'GET',
        path: `/rest/v1/${table}`,
        query,
        headers: secretHeaders(ctx.env),
        retry: true,
      });
      if (!Array.isArray(body)) throw new ApiError('upstream_unavailable', { status: 502, cause: new Error('Unexpected PostgREST body') });
      return body as Row[];
    },
    async insert<Row>(
      table: string,
      body: Record<string, unknown>,
      options: { returnRepresentation?: boolean; upsertOnConflict?: string } = {},
    ) {
      const returnRepresentation = options.returnRepresentation !== false;
      const preferParts = [returnRepresentation ? 'return=representation' : 'return=minimal'];
      const query: Record<string, string> = {};
      if (options.upsertOnConflict) {
        preferParts.push('resolution=merge-duplicates');
        query['on_conflict'] = options.upsertOnConflict;
      }
      const res = await supabaseRequest(ctx, {
        grade: 'S',
        method: 'POST',
        path: `/rest/v1/${table}`,
        query,
        headers: { ...secretHeaders(ctx.env), Prefer: preferParts.join(',') },
        body,
        expect: returnRepresentation ? 'json' : 'none',
        retry: false,
      });
      if (!returnRepresentation) return [] as Row[];
      if (!Array.isArray(res)) throw new ApiError('upstream_unavailable', { status: 502, cause: new Error('Unexpected PostgREST body') });
      return res as Row[];
    },
    async patch<Row>(table: string, query: Record<string, string>, body: Record<string, unknown>) {
      const res = await supabaseRequest(ctx, {
        grade: 'S',
        method: 'PATCH',
        path: `/rest/v1/${table}`,
        query,
        headers: { ...secretHeaders(ctx.env), Prefer: 'return=representation' },
        body,
        retry: false,
      });
      if (!Array.isArray(res)) throw new ApiError('upstream_unavailable', { status: 502, cause: new Error('Unexpected PostgREST body') });
      return res as Row[];
    },
    async rpc<Result>(fn: string, args: Record<string, unknown>, options: { schema: 'public' | 'api'; readOnly: boolean }) {
      const profile: Record<string, string> = options.schema === 'public' ? {} : { 'Content-Profile': options.schema, 'Accept-Profile': options.schema };
      return (await supabaseRequest(ctx, {
        grade: 'R',
        method: 'POST',
        path: `/rest/v1/rpc/${fn}`,
        headers: { ...secretHeaders(ctx.env), ...profile },
        body: args,
        retry: options.readOnly,
      })) as Result;
    },
    async authAdminGet<Result>(path: string) {
      return (await supabaseRequest(ctx, {
        grade: 'S',
        method: 'GET',
        path,
        headers: secretHeaders(ctx.env),
        retry: true,
      })) as Result;
    },
    async authAdmin<Result>(method: 'GET' | 'PUT' | 'POST', path: string, body?: unknown) {
      if (!path.startsWith('/auth/v1/admin/')) {
        throw new ApiError('internal', { cause: new Error('Invalid authAdmin path') });
      }
      return (await supabaseRequest(ctx, {
        grade: 'A',
        method,
        path,
        headers: secretHeaders(ctx.env),
        ...(body === undefined ? {} : { body }),
        retry: method === 'GET',
      })) as Result;
    },
  };
}
