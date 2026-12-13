import { describe, expect, it } from 'vitest';
import { createOnlineCandidate } from '../../src/online-candidate.ts';
import { createApp } from '../../src/app.ts';
const account = 'https://account-dev.class-time.app';
const admin = 'https://admin-dev.class-time.app';
const app = createOnlineCandidate({rateLimit:async()=>true}, {
  secretHex:'01'.repeat(32), send:async()=>false,
});
const bindings = { BUILD_COMMIT:'test', MIN_CLIENT_VERSION:'2.0.1' } as Env;
describe('online candidate boundary', () => {
  it('keeps legacy deployments unadvertised and refuses untrusted browser origins', async () => {
    const legacy = await createApp().request('/v1/health', {}, bindings);
    expect(legacy.headers.has('X-ClassTime-Classroom')).toBe(false);
    expect(legacy.headers.has('X-ClassTime-Admin-Auth')).toBe(false);
    for (const origin of [account, admin, 'https://other.invalid']) {
      const r = await app.request('/v1/health',{headers:{origin}},bindings);
      expect(r.status).toBe(200);
      expect(r.headers.get('X-ClassTime-Classroom')).toBe('private-multi-teacher-v1');
      expect(r.headers.get('X-ClassTime-Admin-Auth')).toBe('disabled');
      expect(r.headers.get('Access-Control-Allow-Origin')).toBe(origin.endsWith('.invalid') ? null : origin);
      expect(r.headers.get('Cache-Control')).toContain('no-store');
    }
  });
  it('keeps admin and application preflights separate and requires authentication', async () => {
    for (const [path, allowed] of [['/v1/multi-teacher/admin/applications',admin],['/v1/multi-teacher/application',account]] as const) {
      for (const origin of [account,admin]) {
        const r = await app.request(path,{method:'OPTIONS',headers:{origin,'Access-Control-Request-Method':'GET'}},bindings);
        expect(r.headers.get('Access-Control-Allow-Origin')).toBe(origin===allowed ? allowed : null);
      }
      const denied = await app.request(path,{headers:{origin:allowed}},bindings);
      expect(denied.status).toBe(401);
    }
  });
});
