import { describe, expect, it } from 'vitest';
import { makeTestApp } from '../helpers/app.ts';

/**
 * The desktop app calls the API from the Electron main process, so no browser Origin is sent and
 * the Worker deliberately emits no CORS headers (classtime-backend SKILL, classtime-security).
 * These tests fail if a wildcard or an Origin echo is added without a reviewed allowlist.
 */
describe('browser CORS', () => {
  it('does not emit CORS headers for the account page origins or an arbitrary origin', async () => {
    const { request } = await makeTestApp();
    for (const origin of [
      'https://account-dev.class-time.app',
      'https://classtime-account-dev.pages.dev',
      'https://evil.example',
    ]) {
      const res = await request('/v1/health', { headers: { Origin: origin } });
      expect(res.status).toBe(200);
      expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
      expect(res.headers.get('Access-Control-Allow-Credentials')).toBeNull();
    }
  });

  it('does not answer a preflight with a wildcard allowlist', async () => {
    const { request } = await makeTestApp();
    const res = await request('/v1/me', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://account-dev.class-time.app',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'authorization,classtime-client',
      },
    });
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
    expect(res.headers.get('Access-Control-Allow-Methods')).toBeNull();
  });
});
