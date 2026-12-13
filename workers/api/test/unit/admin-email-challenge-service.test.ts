import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '../../src/context.ts';
import { ADMIN_EMAIL_CODE_TTL_MS } from '../../src/auth/admin-email-challenge.ts';
import { issueAdminChallenge, verifyAdminChallenge, type AdminChallengePorts, type AdminChallengeRecord } from '../../src/services/admin-email-challenge.ts';

const NOW = 1_800_000_000_000;
const actorId = '10000000-0000-4000-8000-000000000001';
const sessionId = '10000000-0000-4000-8000-000000000002';
const challengeId = '10000000-0000-4000-8000-000000000003';
const emailRevision = '10000000-0000-4000-8000-000000000004';
const auth: AuthContext = { actorId, sessionId, accessToken: 'test-only', expiresAt: NOW/1000+3600, passwordAuthenticatedAt: NOW/1000-1 };
function fixture() {
  const reservation = { actorId, sessionId, challengeId, emailRevision, expiresAtMs: NOW+ADMIN_EMAIL_CODE_TTL_MS, recipient: 'admin@example.invalid' };
  let record: AdminChallengeRecord | null = null;
  let code = '';
  const send = vi.fn(async (input: { recipient: string; code: string; challengeId: string }) => { code=input.code; return true; });
  const store = {
    authorize: vi.fn(async (_identity: { actorId: string; sessionId: string }) => true),
    reserve: vi.fn(async () => reservation),
    finish: vi.fn(async (_identity: unknown, _id: string, digest: string | null, delivered: boolean): Promise<'delivered'|'failed'> => {
      if (digest && delivered) { const { recipient: _, ...binding } = reservation; record={...binding,digest}; return 'delivered'; }
      return 'failed';
    }),
    read: vi.fn(async () => record),
    consume: vi.fn(async (_identity: unknown, _id: string, digest: string, match: boolean): Promise<'verified'|'incorrect'|'unavailable'> => {
      if (!record || record.digest!==digest) return 'unavailable';
      if (!match) return 'incorrect';
      record=null; return 'verified';
    }),
  };
  const ports: AdminChallengePorts = { store, send, secretHex:'01'.repeat(32), enabled:true, now:()=>NOW };
  return { ports, store, send, reservation, code:()=>code };
}
describe('admin email challenge application service (fake ports only)', () => {
  it('issues to the verified store address, returns no recipient, code or digest, consumes once', async () => {
    const f=fixture();
    expect(await issueAdminChallenge(auth,f.ports)).toEqual({ challengeId, expiresAtMs:NOW+ADMIN_EMAIL_CODE_TTL_MS });
    expect(f.send).toHaveBeenCalledWith({ recipient:'admin@example.invalid', challengeId, code:expect.stringMatching(/^[0-9]{6}$/) });
    expect(f.store.finish).toHaveBeenCalledWith({actorId,sessionId},challengeId,expect.stringMatching(/^[0-9a-f]{64}$/),true);
    expect(await verifyAdminChallenge(auth,f.ports,challengeId,f.code())).toBe(true);
    expect(await verifyAdminChallenge(auth,f.ports,challengeId,f.code())).toBe(false);
  });
  it('denies absent/stale/future password AMR and expired token before store or delivery', async () => {
    const f=fixture();
    for (const at of [undefined, NOW/1000-901, NOW/1000+1]) {
      await expect(issueAdminChallenge({...auth,passwordAuthenticatedAt:at},f.ports)).rejects.toMatchObject({code:'forbidden'});
    }
    await expect(issueAdminChallenge({...auth,expiresAt:NOW/1000},f.ports)).rejects.toMatchObject({code:'forbidden'});
    expect(f.store.authorize).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
  });
  it('closes the reservation without sending if the JWT expires during reserve', async () => {
    const f = fixture();
    let now = NOW;
    f.store.reserve.mockImplementationOnce(async () => {
      now += 1000;
      return f.reservation;
    });
    await expect(issueAdminChallenge({ ...auth, expiresAt: NOW / 1000 + 1 },
      { ...f.ports, now: () => now })).rejects.toMatchObject({ code: 'forbidden' });
    expect(f.send).not.toHaveBeenCalled();
    expect(f.store.finish).toHaveBeenCalledWith({ actorId, sessionId }, challengeId, null, false);
  });
  it('does not consume a correct code when password freshness lapses during read', async () => {
    const f = fixture();
    await issueAdminChallenge(auth, f.ports);
    let now = NOW;
    const read = f.store.read.getMockImplementation()!;
    f.store.read.mockImplementationOnce(async () => {
      now += 1000;
      return read();
    });
    await expect(verifyAdminChallenge({ ...auth, passwordAuthenticatedAt: NOW / 1000 - 900 },
      { ...f.ports, now: () => now }, challengeId, f.code())).rejects.toMatchObject({ code: 'forbidden' });
    expect(f.store.consume).not.toHaveBeenCalled();
  });
  it('fails closed when disabled, missing secret, or current admin denied', async () => {
    const f=fixture();
    await expect(issueAdminChallenge(auth,{...f.ports,enabled:false})).rejects.toMatchObject({code:'upstream_unavailable'});
    await expect(issueAdminChallenge(auth,{...f.ports,secretHex:''})).rejects.toMatchObject({code:'upstream_unavailable'});
    f.store.authorize.mockResolvedValue(false);
    await expect(issueAdminChallenge(auth,f.ports)).rejects.toMatchObject({code:'forbidden'});
    expect(f.store.reserve).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
  });
  it('rejects identity mismatch and refuses to send', async () => {
    const f=fixture();
    f.store.reserve.mockResolvedValue({...f.reservation,sessionId:emailRevision});
    await expect(issueAdminChallenge(auth,f.ports)).rejects.toMatchObject({code:'upstream_unavailable'});
    expect(f.send).not.toHaveBeenCalled();
  });
  it('records failed delivery without digest and returns no challenge on provider exception', async () => {
    const f=fixture();
    f.send.mockRejectedValue(new Error('test provider failure'));
    await expect(issueAdminChallenge(auth,f.ports)).rejects.toMatchObject({code:'upstream_unavailable'});
    expect(f.store.finish).toHaveBeenCalledWith({actorId,sessionId},challengeId,null,false);
    expect(await verifyAdminChallenge(auth,f.ports,challengeId,'000042')).toBe(false);
  });
  it('counts malformed and incorrect inputs through the durable consume port', async () => {
    const f=fixture();
    await issueAdminChallenge(auth,f.ports);
    expect(await verifyAdminChallenge(auth,f.ports,challengeId,'bad')).toBe(false);
    expect(await verifyAdminChallenge(auth,f.ports,challengeId,f.code()==='000000'?'000001':'000000')).toBe(false);
    expect(f.store.consume).toHaveBeenCalledTimes(2);
    expect(f.store.consume).toHaveBeenLastCalledWith({actorId,sessionId},challengeId,expect.any(String),false);
  });
  it('rechecks admin before reading and rejects other session records', async () => {
    const f=fixture();
    await issueAdminChallenge(auth,f.ports);
    expect(await verifyAdminChallenge({...auth,sessionId:emailRevision},f.ports,challengeId,f.code())).toBe(false);
    expect(f.store.consume).not.toHaveBeenCalled();
    f.store.authorize.mockResolvedValue(false);
    await expect(verifyAdminChallenge(auth,f.ports,challengeId,f.code())).rejects.toMatchObject({code:'forbidden'});
  });
});
