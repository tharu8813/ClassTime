import { ApiError } from '../errors.ts';
import { supabaseRequest, type UpstreamEnv } from './upstream.ts';

/**
 * DB access grades P and U (docs/backend/DATABASE_ACCESS.md 2): the publishable key only, never a secret key.
 * - P (public): no user token, `anon` RLS — catalog tables.
 * - U (user): the caller's own access token, `authenticated` RLS — own profile and roles, Auth endpoints for the caller.
 */

function publishableKey(env: Env): string {
  if (!env.SUPABASE_PUBLISHABLE_KEY) {
    throw new ApiError('upstream_unavailable', { cause: new Error('SUPABASE_PUBLISHABLE_KEY binding missing') });
  }
  return env.SUPABASE_PUBLISHABLE_KEY;
}

export interface UserDbContext extends UpstreamEnv {
  /** The caller's verified access token. Never logged. */
  accessToken: string;
}

const userHeaders = (ctx: UserDbContext) => ({
  apikey: publishableKey(ctx.env),
  Authorization: `Bearer ${ctx.accessToken}`,
});

function rows<Row>(value: unknown): Row[] {
  if (!Array.isArray(value)) throw new ApiError('upstream_unavailable', { status: 502, cause: new Error('Unexpected PostgREST body') });
  return value as Row[];
}

/** Grade U read: `GET /rest/v1/{table}` with the caller's token. */
export async function selectAsUser<Row>(ctx: UserDbContext, table: string, query: Record<string, string>): Promise<Row[]> {
  return rows<Row>(await supabaseRequest(ctx, { grade: 'U', method: 'GET', path: `/rest/v1/${table}`, query, headers: userHeaders(ctx), retry: true }));
}

/** Grade U write: `PATCH /rest/v1/{table}` with the caller's token; RLS and column grants decide. Returns changed rows. */
export async function updateAsUser<Row>(
  ctx: UserDbContext,
  table: string,
  filter: Record<string, string>,
  values: Record<string, unknown>,
  select: string,
): Promise<Row[]> {
  return rows<Row>(await supabaseRequest(ctx, {
    grade: 'U',
    method: 'PATCH',
    path: `/rest/v1/${table}`,
    query: { ...filter, select },
    headers: { ...userHeaders(ctx), Prefer: 'return=representation' },
    body: values,
  }));
}

/** Grade U Auth call: `POST /auth/v1/logout?scope=…` revokes the caller's sessions (refresh tokens). */
export async function logoutAsUser(ctx: UserDbContext, scope: 'global' | 'others' | 'local'): Promise<void> {
  await supabaseRequest(ctx, {
    grade: 'U',
    method: 'POST',
    path: '/auth/v1/logout',
    query: { scope },
    headers: userHeaders(ctx),
    expect: 'none',
  });
}

/** Grade P read: public catalog tables with the publishable key and no user token (`anon` RLS). */
export async function selectPublic<Row>(ctx: UpstreamEnv, table: string, query: Record<string, string>): Promise<Row[]> {
  return rows<Row>(await supabaseRequest(ctx, {
    grade: 'P',
    method: 'GET',
    path: `/rest/v1/${table}`,
    query,
    headers: { apikey: publishableKey(ctx.env) },
    retry: true,
  }));
}
