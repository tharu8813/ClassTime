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
  it('allows the exact operator console origin on admin routes only', async () => {
    const origin = 'https://admin-dev.class-time.app';
    const { request } = await makeTestApp();
    const preflight = await request('/v1/admin/overview', { method: 'OPTIONS', headers: {
      Origin: origin, 'Access-Control-Request-Method': 'GET',
      'Access-Control-Request-Headers': 'authorization',
    } });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe(origin);
    expect(preflight.headers.get('Access-Control-Allow-Credentials')).toBeNull();
    const admin = await request('/v1/admin/overview', { headers: { Origin: origin } });
    expect(admin.status).toBe(401);
    expect(admin.headers.get('Access-Control-Allow-Origin')).toBe(origin);
    for (const path of ['/v1/me', '/v1/me/profile', '/v1/administrator']) {
      const other = await request(path, { headers: { Origin: origin } });
      expect(other.headers.get('Access-Control-Allow-Origin')).toBeNull();
    }
  });
  it.each(['https://classtime-admin-dev.pages.dev', 'https://preview.classtime-admin-dev.pages.dev', 'http://admin-dev.class-time.app', 'https://admin-dev.class-time.app.evil.example', 'https://evil.example'])('does not grant %s on admin routes', async (origin) => {
    const { request } = await makeTestApp();
    const response = await request('/v1/admin/overview', { headers: { Origin: origin } });
    expect(response.status).toBe(401);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();
    const preflight = await request('/v1/admin/overview', { method: 'OPTIONS', headers: {
      Origin: origin, 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization',
    } });
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });
  it('lets the public homepage read the service status and nothing else', async () => {
    const { request } = await makeTestApp();
    const origin = 'https://tharu8813.github.io';
    const status = await request('/v1/service-status', { headers: { Origin: origin } });
    expect(status.headers.get('Access-Control-Allow-Origin')).toBe(origin);
    for (const path of ['/v1/me', '/v1/me/profile', '/v1/admin/overview', '/v1/version']) {
      const other = await request(path, { headers: { Origin: origin } });
      expect(other.headers.get('Access-Control-Allow-Origin')).toBeNull();
    }
    const lookalike = await request('/v1/service-status', { headers: { Origin: 'https://tharu8813.github.io.evil.example' } });
    expect(lookalike.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });
  it('preserves native clients without Origin', async () => {
    const { request } = await makeTestApp();
    const response = await request('/v1/version');
    expect(response.status).toBe(200);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });
});
