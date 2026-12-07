import { exportJWK, generateKeyPair, SignJWT, createLocalJWKSet, type JWK, type JWTPayload } from 'jose';

export const TEST_SUPABASE_URL = 'http://supabase.test';
export const TEST_ISSUER = `${TEST_SUPABASE_URL}/auth/v1`;
export const TEST_USER_ID = '6f1c2d3e-4a5b-4c6d-8e7f-90a1b2c3d4e5';
export const TEST_SESSION_ID = '0b9a8c7d-6e5f-4a3b-9c2d-1e0f2a3b4c5d';

export interface TestSigner {
  jwk: JWK;
  sign(claims: JWTPayload, header?: Record<string, unknown>): Promise<string>;
}

/** A local ES256 (or RS256) key that stands in for the Supabase signing key. Never a real key. */
export async function createSigner(alg: 'ES256' | 'RS256' = 'ES256', kid = 'test-key-1'): Promise<TestSigner> {
  const { privateKey, publicKey } = await generateKeyPair(alg, { extractable: true });
  const jwk: JWK = { ...(await exportJWK(publicKey)), kid, alg, use: 'sig' };
  return {
    jwk,
    sign: (claims, header = {}) =>
      new SignJWT(claims).setProtectedHeader({ alg, kid, typ: 'JWT', ...header }).sign(privateKey),
  };
}

export const nowSeconds = () => Math.floor(Date.now() / 1000);

/** Claims shaped like a Supabase access token. */
export function validClaims(overrides: Record<string, unknown> = {}): JWTPayload {
  const now = nowSeconds();
  const claims: Record<string, unknown> = {
    iss: TEST_ISSUER,
    aud: 'authenticated',
    sub: TEST_USER_ID,
    session_id: TEST_SESSION_ID,
    role: 'authenticated',
    aal: 'aal1',
    iat: now,
    exp: now + 3600,
    ...overrides,
  };
  for (const [key, value] of Object.entries(claims)) if (value === undefined) delete claims[key];
  return claims as JWTPayload;
}

export const localKeySet = (...signers: TestSigner[]) => createLocalJWKSet({ keys: signers.map((s) => s.jwk) });

/** Unsigned-algorithm token (`alg: none`). */
export function unsignedToken(claims: JWTPayload): string {
  const enc = (value: unknown) => btoa(JSON.stringify(value)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  return `${enc({ alg: 'none', typ: 'JWT' })}.${enc(claims)}.sig`;
}

/** HS256 token signed with a shared secret (what the legacy Supabase JWT secret would produce). */
export async function hs256Token(claims: JWTPayload): Promise<string> {
  const secret = new TextEncoder().encode('legacy-shared-secret-for-tests-only-0123456789');
  return new SignJWT(claims).setProtectedHeader({ alg: 'HS256', typ: 'JWT' }).sign(secret);
}
