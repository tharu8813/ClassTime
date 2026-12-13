import { describe, expect, it } from 'vitest';
import entry, { onlineAppFor } from '../../src/online-entry.ts';
import defaultEntry from '../../src/index.ts';

const base = { BUILD_COMMIT: 'test', MIN_CLIENT_VERSION: '2.0.1' } as unknown as Env;
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
type Incoming = Request<unknown, IncomingRequestCfProperties>;
const req = (url: string) => new Request(url) as unknown as Incoming;
const health = () => req('https://api.example.invalid/v1/health');

describe('online Worker entry', () => {
  it('fails closed without a valid challenge secret and never advertises the profile', async () => {
    for (const secret of [undefined, '', '0'.repeat(64), 'AB'.repeat(32), '01'.repeat(31)]) {
      const env = { ...base, ...(secret === undefined ? {} : { REVIEW_ADMIN_CHALLENGE_SECRET: secret }) } as unknown as Env;
      expect(onlineAppFor(env)).toBeNull();
      const r = await entry.fetch(health(), env, ctx);
      expect(r.status).toBe(503);
      expect(r.headers.has('X-ClassTime-Classroom')).toBe(false);
    }
  });
  it('advertises the online profile only with a valid secret; the default entry never does', async () => {
    const env = { ...base, REVIEW_ADMIN_CHALLENGE_SECRET: '01'.repeat(32) } as unknown as Env;
    const r = await entry.fetch(health(), env, ctx);
    expect(r.status).toBe(200);
    expect(r.headers.get('X-ClassTime-Classroom')).toBe('private-multi-teacher-v1');
    const legacy = await defaultEntry.fetch(health(), env, ctx);
    expect(legacy.headers.has('X-ClassTime-Classroom')).toBe(false);
    const denied = await entry.fetch(req('https://api.example.invalid/v1/multi-teacher/application'), env, ctx);
    expect(denied.status).toBe(401);
  });
});
