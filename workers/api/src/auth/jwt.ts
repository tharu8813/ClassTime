import {
  createRemoteJWKSet,
  errors,
  jwksCache,
  jwtVerify,
  type ExportedJWKSCache,
  type JWTVerifyGetKey,
} from 'jose';
import { ApiError } from '../errors.ts';

/**
 * Supabase access token verification (docs/backend/AUTH_ARCHITECTURE.md 5).
 *
 * - Asymmetric keys only (the dev project publishes one ES256 key, checked 2026-12-08). HS256 tokens signed
 *   with the legacy JWT secret are rejected: the Worker never holds a JWT secret.
 * - Checks signature, `iss = {SUPABASE_URL}/auth/v1`, `aud = authenticated`, `exp` (30 s clock skew),
 *   `sub` (UUID), `session_id` (UUID) and `role = authenticated`.
 * - Roles are NOT read from the token (`user_metadata`/`app_metadata` are ignored); they come from
 *   `public.user_roles`.
 */

export const ALLOWED_ALGORITHMS = ['ES256', 'RS256'] as const;
export const CLOCK_TOLERANCE_SECONDS = 30;
export const JWKS_CACHE_MAX_AGE_MS = 10 * 60 * 1000;
const JWKS_COOLDOWN_MS = 30 * 1000;
const JWKS_TIMEOUT_MS = 5 * 1000;
const MAX_TOKEN_LENGTH = 8192;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface VerifiedToken {
  sub: string;
  sessionId: string;
  exp: number;
  /** Verified issuer AMR only; absent for non-password or malformed/anonymous sessions. */
  passwordAuthenticatedAt?: number;
}

export const issuerFor = (supabaseUrl: string): string => `${supabaseUrl.replace(/\/+$/, '')}/auth/v1`;
export const jwksUrlFor = (supabaseUrl: string): string => `${issuerFor(supabaseUrl)}/.well-known/jwks.json`;

/** Pulls the token out of `Authorization: Bearer <jwt>`. Returns null when absent or malformed. */
export function parseBearer(header: string | undefined | null): string | null {
  if (!header) return null;
  const match = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(header.trim());
  if (!match || (match[1] as string).length > MAX_TOKEN_LENGTH) return null;
  return match[1] as string;
}

export async function verifyWithKeySet(
  token: string,
  getKey: JWTVerifyGetKey,
  issuer: string,
): Promise<VerifiedToken> {
  let payload;
  try {
    ({ payload } = await jwtVerify(token, getKey, {
      issuer,
      audience: 'authenticated',
      algorithms: [...ALLOWED_ALGORITHMS],
      clockTolerance: CLOCK_TOLERANCE_SECONDS,
      requiredClaims: ['exp', 'sub', 'session_id'],
    }));
  } catch (error) {
    throw mapJoseError(error);
  }
  const { sub, exp } = payload;
  const sessionId = payload['session_id'];
  const role = payload['role'];
  if (typeof sub !== 'string' || !UUID.test(sub)) throw new ApiError('unauthorized', { cause: new Error('sub is not a UUID') });
  if (typeof sessionId !== 'string' || !UUID.test(sessionId)) {
    throw new ApiError('unauthorized', { cause: new Error('session_id is not a UUID') });
  }
  if (role !== 'authenticated') throw new ApiError('unauthorized', { cause: new Error('role is not authenticated') });
  if (typeof exp !== 'number') throw new ApiError('unauthorized', { cause: new Error('exp missing') });
  // AMR is read only after signature, issuer and audience validation.
  // Do not derive authentication method from user/app metadata or the request.
  const amr = payload['amr'];
  const issuedAt = payload.iat;
  let passwordAuthenticatedAt: number | undefined;
  if (payload['is_anonymous'] === false && payload['client_id'] === undefined
      && Number.isSafeInteger(issuedAt) && typeof issuedAt === 'number' && Array.isArray(amr)) {
    for (const entry of amr) {
      if (entry && typeof entry === 'object' && entry.method === 'password'
          && typeof entry.timestamp === 'number' && Number.isSafeInteger(entry.timestamp)
          && entry.timestamp > 0 && entry.timestamp <= issuedAt) {
        passwordAuthenticatedAt = Math.max(passwordAuthenticatedAt ?? 0, entry.timestamp);
      }
    }
  }
  return { sub: sub.toLowerCase(), sessionId: sessionId.toLowerCase(), exp,
    ...(passwordAuthenticatedAt === undefined ? {} : { passwordAuthenticatedAt }) };
}

function mapJoseError(error: unknown): ApiError {
  if (error instanceof errors.JWTExpired) return new ApiError('token_expired', { cause: error });
  if (error instanceof errors.JWKSTimeout) return new ApiError('upstream_timeout', { cause: error });
  // Network failure or non-200 while fetching the JWKS: the token may be fine, the key server is not.
  if (error instanceof TypeError || error instanceof SyntaxError || error instanceof errors.JWKSInvalid) {
    return new ApiError('upstream_unavailable', { cause: error });
  }
  if (error instanceof errors.JOSEError && error.code === 'ERR_JOSE_GENERIC') {
    return new ApiError('upstream_unavailable', { cause: error });
  }
  return new ApiError('unauthorized', { cause: error });
}

// ---------------------------------------------------------------------------------------------
// Remote JWKS with two cache layers: isolate memory (jose, 10 min) and the Cache API (10 min) so a
// cold isolate in the same location does not refetch. The Cache API is a no-op on workers.dev hosts;
// that only costs one JWKS fetch per cold isolate.
// ---------------------------------------------------------------------------------------------

interface RemoteKeySetEntry {
  getKey: JWTVerifyGetKey;
  holder: Partial<ExportedJWKSCache>;
  persistedAt: number | undefined;
  loaded: Promise<void>;
}

const remoteKeySets = new Map<string, RemoteKeySetEntry>();
const cacheKeyFor = (jwksUrl: string) =>
  new Request(`https://jwks-cache.classtime.invalid/?u=${encodeURIComponent(jwksUrl)}`);

function sharedCache(): Cache | undefined {
  return typeof caches === 'undefined' ? undefined : (caches as unknown as { default?: Cache }).default;
}

async function loadFromCacheApi(jwksUrl: string, holder: Partial<ExportedJWKSCache>): Promise<void> {
  const cache = sharedCache();
  if (!cache) return;
  try {
    const hit = await cache.match(cacheKeyFor(jwksUrl));
    if (!hit) return;
    const stored = (await hit.json()) as ExportedJWKSCache;
    if (stored && Array.isArray(stored.jwks?.keys) && typeof stored.uat === 'number'
      && Date.now() - stored.uat < JWKS_CACHE_MAX_AGE_MS) {
      holder.jwks = stored.jwks;
      holder.uat = stored.uat;
    }
  } catch {
    // Cache problems never block authentication; jose fetches the JWKS instead.
  }
}

function entryFor(supabaseUrl: string): RemoteKeySetEntry {
  const url = jwksUrlFor(supabaseUrl);
  let entry = remoteKeySets.get(url);
  if (!entry) {
    const holder: Partial<ExportedJWKSCache> = {};
    const loaded = loadFromCacheApi(url, holder);
    const getKey = createRemoteJWKSet(new URL(url), {
      cacheMaxAge: JWKS_CACHE_MAX_AGE_MS,
      cooldownDuration: JWKS_COOLDOWN_MS,
      timeoutDuration: JWKS_TIMEOUT_MS,
      [jwksCache]: holder as ExportedJWKSCache,
    });
    entry = { getKey, holder, persistedAt: undefined, loaded };
    remoteKeySets.set(url, entry);
  }
  return entry;
}

/** Verifies a token against `{SUPABASE_URL}/auth/v1/.well-known/jwks.json`. */
export async function verifyAgainstSupabase(
  token: string,
  supabaseUrl: string,
  waitUntil: (promise: Promise<unknown>) => void,
): Promise<VerifiedToken> {
  const entry = entryFor(supabaseUrl);
  await entry.loaded;
  const result = await verifyWithKeySet(token, entry.getKey, issuerFor(supabaseUrl));
  const { uat, jwks } = entry.holder;
  if (typeof uat === 'number' && jwks && entry.persistedAt !== uat) {
    entry.persistedAt = uat;
    const cache = sharedCache();
    if (cache) {
      const body = JSON.stringify({ jwks, uat });
      waitUntil(cache.put(cacheKeyFor(jwksUrlFor(supabaseUrl)), new Response(body, {
        headers: { 'Content-Type': 'application/json', 'Cache-Control': `max-age=${JWKS_CACHE_MAX_AGE_MS / 1000}` },
      })).catch(() => undefined));
    }
  }
  return result;
}

/** Test hook: forget isolate-level JWKS caches. */
export function resetRemoteKeySets(): void {
  remoteKeySets.clear();
}
