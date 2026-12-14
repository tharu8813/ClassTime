import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import type { Hono } from 'hono';
import { createApp } from '../../src/app.ts';
import { verifyWithKeySet, issuerFor } from '../../src/auth/jwt.ts';
import type { AppDeps } from '../../src/deps.ts';
import type { AppEnv } from '../../src/context.ts';
import { createSigner, localKeySet, TEST_USER_ID, type TestSigner } from './tokens.ts';

export interface SupabaseCall {
  url: URL;
  headers: Headers;
}

export interface FakeSupabaseOptions {
  profile?: { id: string; display_name: string; avatar_url: string | null; locale: string } | null;
  roles?: string[];
  /** Respond with this status instead of rows. */
  status?: number;
  /** Throw a network error. */
  networkError?: boolean;
}

/** Stand-in for PostgREST: records every call and answers like RLS would for the token's user. */
export function fakeSupabase(options: FakeSupabaseOptions = {}) {
  const calls: SupabaseCall[] = [];
  const profile = options.profile === undefined
    ? { id: TEST_USER_ID, display_name: '테스트 사용자', avatar_url: null, locale: 'ko-KR' }
    : options.profile;
  const roles = options.roles ?? ['student'];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    calls.push({ url, headers: new Headers(init?.headers) });
    if (options.networkError) throw new TypeError('network down');
    if (options.status) {
      return new Response('{"message":"relation \\"secret_table\\" does not exist","code":"42P01"}', { status: options.status });
    }
    if (url.pathname === '/rest/v1/profiles') return Response.json(profile ? [profile] : []);
    if (url.pathname === '/rest/v1/user_roles') return Response.json(roles.map((role) => ({ role })));
    return new Response('not found', { status: 404 });
  };
  return { fetch: fetchImpl, calls };
}

export interface TestApp {
  app: Hono<AppEnv>;
  signer: TestSigner;
  request(path: string, init?: RequestInit, bindings?: Env): Promise<Response>;
}

/**
 * The real app with test doubles at the edges: a local JWKS (same verification code path as production,
 * only the key source differs), fake PostgREST, and an injectable rate limiter.
 */
export async function makeTestApp(overrides: Partial<AppDeps> = {}, signer?: TestSigner, factory: (overrides: Partial<AppDeps>) => Hono<AppEnv> = createApp): Promise<TestApp> {
  const usedSigner = signer ?? (await createSigner());
  const keySet = localKeySet(usedSigner);
  const app = factory({
    verifyAccessToken: (token, bindings) => verifyWithKeySet(token, keySet, issuerFor(bindings.SUPABASE_URL)),
    rateLimit: async () => true,
    fetch: fakeSupabase().fetch,
    ...overrides,
  });
  return {
    app,
    signer: usedSigner,
    async request(path, init = {}, bindings = env) {
      const ctx = createExecutionContext();
      const response = await app.request(path, init, bindings, ctx);
      await waitOnExecutionContext(ctx);
      return response;
    },
  };
}

export const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
