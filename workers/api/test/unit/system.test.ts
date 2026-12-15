import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { ApiVersion, ClientCompat, ErrorResponse, Health, dataEnvelope } from '../../../../packages/api-contract/src/index.ts';
import { makeTestApp } from '../helpers/app.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe('GET /v1/health', () => {
  it('reports binding presence only and the common headers', async () => {
    const { request } = await makeTestApp();
    const res = await request('/v1/health');
    expect(res.status).toBe(200);
    const body = dataEnvelope(Health).parse(await res.json());
    expect(body.data.status).toBe('ok');
    expect(body.data.bindings).toEqual({
      CLASSTIME_STORAGE: true,
      RESEND_API_KEY: true,
      SUPABASE_URL: true,
      SUPABASE_PUBLISHABLE_KEY: true,
      SUPABASE_SECRET_KEY: true,
      RATE_LIMIT_PUBLIC: true,
      RATE_LIMIT_USER: true,
      RATE_LIMIT_TRANSFER: true,
    });
    expect(res.headers.get('X-Request-Id')).toMatch(UUID);
    expect(res.headers.get('ClassTime-Api-Version')).toBe('1.0');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    // No binding value leaks into the body.
    const text = JSON.stringify(body);
    expect(text).not.toContain(env.SUPABASE_PUBLISHABLE_KEY);
    expect(text).not.toContain(env.RESEND_API_KEY);
    expect(text).not.toContain('supabase.test');
  });

  it('is degraded when a binding is missing', async () => {
    const { request } = await makeTestApp();
    const res = await request('/v1/health', {}, { ...env, RESEND_API_KEY: '' } as Env);
    const body = dataEnvelope(Health).parse(await res.json());
    expect(body.data.status).toBe('degraded');
    expect(body.data.bindings['RESEND_API_KEY']).toBe(false);
  });

  it('is never rate limited and ignores a malformed ClassTime-Client header', async () => {
    const { request } = await makeTestApp({ rateLimit: async () => false });
    const res = await request('/v1/health', { headers: { 'ClassTime-Client': 'not a client' } });
    expect(res.status).toBe(200);
  });
});

describe('GET /v1/version', () => {
  it('returns the API version and build', async () => {
    const { request } = await makeTestApp();
    const res = await request('/v1/version');
    expect(res.status).toBe(200);
    expect(dataEnvelope(ApiVersion).parse(await res.json()).data).toEqual({ apiVersion: '1.0', build: 'test' });
  });
});

describe('GET /v1/client-compat', () => {
  it('returns the configured versions without a client header', async () => {
    const { request } = await makeTestApp();
    const res = await request('/v1/client-compat');
    expect(res.status).toBe(200);
    expect(dataEnvelope(ClientCompat).parse(await res.json()).data).toEqual({
      minimumVersion: env.MIN_CLIENT_VERSION,
      recommendedVersion: env.RECOMMENDED_CLIENT_VERSION,
      maintenance: false,
      upgradeRequired: false,
    });
  });

  it('answers 200 with upgradeRequired for a too-old desktop client (never 426)', async () => {
    const { request } = await makeTestApp();
    const res = await request('/v1/client-compat', { headers: { 'ClassTime-Client': 'student/1.9.9 (win32-x64)' } });
    expect(res.status).toBe(200);
    expect(dataEnvelope(ClientCompat).parse(await res.json()).data.upgradeRequired).toBe(true);
  });

  it('reflects MAINTENANCE_MODE', async () => {
    const { request } = await makeTestApp();
    const res = await request('/v1/client-compat', {}, { ...env, MAINTENANCE_MODE: 'true' } as Env);
    expect(dataEnvelope(ClientCompat).parse(await res.json()).data.maintenance).toBe(true);
  });
});

describe('common error format and request ids', () => {
  it('keeps a client-sent UUID request id', async () => {
    const { request } = await makeTestApp();
    const id = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
    const res = await request('/v1/version', { headers: { 'X-Request-Id': id } });
    expect(res.headers.get('X-Request-Id')).toBe(id);
  });

  it('replaces a request id that is not a UUID', async () => {
    const { request } = await makeTestApp();
    const res = await request('/v1/version', { headers: { 'X-Request-Id': 'not-a-uuid<script>' } });
    expect(res.headers.get('X-Request-Id')).toMatch(UUID);
  });

  it.each(['/v1/unknown', '/health', '/v2/health', '/v1/health/'])('answers 404 not_found for %s', async (path) => {
    const { request } = await makeTestApp();
    const id = '9b2f1c4e-0d6a-4f3b-8a7e-5c1d2e3f4a5b';
    const res = await request(path, { headers: { 'X-Request-Id': id } });
    expect(res.status).toBe(404);
    const body = ErrorResponse.parse(await res.json());
    expect(body.error.code).toBe('not_found');
    expect(body.error.requestId).toBe(id);
    expect(res.headers.get('X-Request-Id')).toBe(id);
    expect(body.error.message).toMatch(/[가-힣]/);
  });

  it('hides internal error text and stack traces', async () => {
    const { app, request } = await makeTestApp();
    app.get('/v1/test-boom', () => {
      throw new Error('select * from secret_table where token = abc');
    });
    const res = await request('/v1/test-boom');
    expect(res.status).toBe(500);
    const text = await res.text();
    const body = ErrorResponse.parse(JSON.parse(text));
    expect(body.error.code).toBe('internal');
    expect(text).not.toMatch(/secret_table|select|stack|Error:/i);
  });
});

describe('413 body size limit', () => {
  it('rejects a Content-Length over 64 KiB before reading the body', async () => {
    const { request } = await makeTestApp();
    const res = await request('/v1/me', {
      method: 'POST',
      headers: { 'Content-Length': String(64 * 1024 + 1), 'Content-Type': 'application/json' },
      body: 'x'.repeat(64 * 1024 + 1),
    });
    expect(res.status).toBe(413);
    expect(ErrorResponse.parse(await res.json()).error.code).toBe('payload_too_large');
  });

  it('allows a body within the limit to reach routing', async () => {
    const { request } = await makeTestApp();
    const res = await request('/v1/nothing-here', { method: 'POST', headers: { 'Content-Length': '2' }, body: '{}' });
    expect(res.status).toBe(404);
  });

  it('rejects a streamed body without Content-Length (411)', async () => {
    const { request } = await makeTestApp();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{}'));
        controller.close();
      },
    });
    const res = await request('/v1/nothing-here', { method: 'POST', body: stream, duplex: 'half' } as RequestInit);
    expect(res.status).toBe(411);
    expect(ErrorResponse.parse(await res.json()).error.code).toBe('invalid_request');
  });
});

describe('426 client version', () => {
  it('rejects a desktop client older than MIN_CLIENT_VERSION on API routes', async () => {
    const { request } = await makeTestApp();
    const res = await request('/v1/me', { headers: { 'ClassTime-Client': 'editor/1.4.0 (win32-x64)' } });
    expect(res.status).toBe(426);
    const body = ErrorResponse.parse(await res.json());
    expect(body.error.code).toBe('client_upgrade_required');
  });

  it('lets current clients and the web page through to auth', async () => {
    const { request } = await makeTestApp();
    for (const client of ['student/2.0.0 (win32-x64)', 'editor/2.0.1', 'web/0.0.1']) {
      const res = await request('/v1/me', { headers: { 'ClassTime-Client': client } });
      expect(res.status, client).toBe(401);
    }
  });

  it('rejects a malformed ClassTime-Client header with 400', async () => {
    const { request } = await makeTestApp();
    const res = await request('/v1/me', { headers: { 'ClassTime-Client': 'student/2.0 <script>' } });
    expect(res.status).toBe(400);
    expect(ErrorResponse.parse(await res.json()).error.details?.[0]).toEqual({ field: 'ClassTime-Client', issue: 'invalid_format' });
  });
});

describe('429 rate limiting', () => {
  it('limits public routes per IP with Retry-After', async () => {
    const seen: string[] = [];
    const { request } = await makeTestApp({
      rateLimit: async (_env, scope, key) => {
        seen.push(`${scope}:${key}`);
        return false;
      },
    });
    const res = await request('/v1/version', { headers: { 'CF-Connecting-IP': '203.0.113.7' } });
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('60');
    expect(ErrorResponse.parse(await res.json()).error.code).toBe('rate_limited');
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatch(/^public:ip:[0-9a-f]{32}$/);
    expect(seen[0]).not.toContain('203.0.113.7');
  });

  it('uses the real Workers Rate Limiting binding from wrangler.jsonc', async () => {
    const { createApp } = await import('../../src/app.ts');
    const app = createApp();
    // Miniflare resets counters on epoch-aligned minute boundaries. Keep all
    // 70 requests in one window, including when the suite starts near rollover.
    const remaining = 60_000 - Date.now() % 60_000;
    if (remaining <= 2000) await new Promise(resolve => setTimeout(resolve, remaining + 10));
    let limited: Response | undefined;
    for (let i = 0; i < 70 && !limited; i += 1) {
      const res = await app.request('/v1/version', { headers: { 'CF-Connecting-IP': '198.51.100.23' } }, env);
      if (res.status === 429) limited = res;
      else expect(res.status).toBe(200);
    }
    expect(limited, 'expected 429 within 70 requests (limit 60/60 s)').toBeDefined();
    expect(limited?.headers.get('Retry-After')).toBe('60');
  });
});
