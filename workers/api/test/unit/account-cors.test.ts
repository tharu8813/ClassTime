import { describe, expect, it } from 'vitest';
import { makeTestApp } from '../helpers/app.ts';

describe('account web CORS', () => {
  it.each(['https://account-dev.class-time.app', 'https://classtime-account-dev.pages.dev'])('allows exact account origin %s', async (origin) => {
    const { request } = await makeTestApp();
    const preflight = await request('/v1/me/profile', { method: 'OPTIONS', headers: {
      Origin: origin, 'Access-Control-Request-Method': 'PATCH',
      'Access-Control-Request-Headers': 'authorization,content-type,if-match',
    } });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe(origin);
    expect(preflight.headers.get('Access-Control-Allow-Headers')?.toLowerCase()).toContain('authorization');
    expect(preflight.headers.get('Access-Control-Allow-Credentials')).toBeNull();
    const response = await request('/v1/me', { headers: { Origin: origin } });
    expect(response.status).toBe(401);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(origin);
  });
  it.each(['https://evil.example', 'https://account-dev.class-time.app.evil.example', 'https://preview.classtime-account-dev.pages.dev', 'http://account-dev.class-time.app', 'null'])('does not grant untrusted origin %s', async (origin) => {
    const { request } = await makeTestApp();
    const response = await request('/v1/me', { headers: { Origin: origin } });
    expect(response.status).toBe(401);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();
    const preflight = await request('/v1/me/profile', { method: 'OPTIONS', headers: {
      Origin: origin, 'Access-Control-Request-Method': 'PATCH',
      'Access-Control-Request-Headers': 'authorization,content-type,if-match',
    } });
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBeNull();
    expect(preflight.headers.get('Access-Control-Allow-Credentials')).toBeNull();
  });
  it('preserves native clients without Origin', async () => {
    const { request } = await makeTestApp();
    const response = await request('/v1/version');
    expect(response.status).toBe(200);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });
});
