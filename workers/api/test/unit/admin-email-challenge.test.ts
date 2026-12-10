import { describe, expect, it } from 'vitest';
import {
  ADMIN_EMAIL_CODE_TTL_MS, ADMIN_EMAIL_MAX_ATTEMPTS, ADMIN_EMAIL_RESEND_COOLDOWN_MS,
  ADMIN_EMAIL_MAX_ISSUES_PER_DAY, ADMIN_EMAIL_PROOF_TTL_MS,
  digestAdminEmailCode, generateAdminEmailCode, matchesAdminEmailCode,
  type AdminEmailChallengeBinding,
} from '../../src/auth/admin-email-challenge.ts';

// Synthetic fixtures only; never configure the deployed Worker with this key.
const SECRET = '01'.repeat(32);
const NOW = 1_800_000_000_000;
const BINDING: AdminEmailChallengeBinding = {
  actorId: '10000000-0000-4000-8000-000000000001',
  sessionId: '10000000-0000-4000-8000-000000000002',
  challengeId: '10000000-0000-4000-8000-000000000003',
  emailRevision: '10000000-0000-4000-8000-000000000004',
  expiresAtMs: NOW + ADMIN_EMAIL_CODE_TTL_MS,
};
const OTHER = '10000000-0000-4000-8000-000000000005';

describe('admin email challenge cryptographic primitives', () => {
  it('generates fixed-width decimal strings with a CSPRNG', () => {
    for (let i = 0; i < 100; i += 1) expect(generateAdminEmailCode()).toMatch(/^[0-9]{6}$/);
  });
  it('verifies the exact code including leading zeroes', async () => {
    const digest = await digestAdminEmailCode(SECRET, BINDING, '000042');
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(await matchesAdminEmailCode(SECRET, BINDING, '000042', digest, NOW)).toBe(true);
    expect(await matchesAdminEmailCode(SECRET, BINDING, '000043', digest, NOW)).toBe(false);
    expect(await matchesAdminEmailCode(SECRET, BINDING, '42', digest, NOW)).toBe(false);
  });
  it('binds the code to every identity and expiry field', async () => {
    const digest = await digestAdminEmailCode(SECRET, BINDING, '000042');
    for (const key of ['actorId', 'sessionId', 'challengeId', 'emailRevision'] as const) {
      expect(await matchesAdminEmailCode(SECRET, { ...BINDING, [key]: OTHER }, '000042', digest, NOW)).toBe(false);
    }
    expect(await matchesAdminEmailCode(SECRET, { ...BINDING, expiresAtMs: BINDING.expiresAtMs - 1 }, '000042', digest, NOW)).toBe(false);
    expect(await matchesAdminEmailCode('02'.repeat(32), BINDING, '000042', digest, NOW)).toBe(false);
  });
  it('rejects expired challenges and excessive time windows', async () => {
    const digest = await digestAdminEmailCode(SECRET, BINDING, '000042');
    expect(await matchesAdminEmailCode(SECRET, BINDING, '000042', digest, BINDING.expiresAtMs - 1)).toBe(true);
    expect(await matchesAdminEmailCode(SECRET, BINDING, '000042', digest, BINDING.expiresAtMs)).toBe(false);
    expect(await matchesAdminEmailCode(SECRET, BINDING, '000042', digest, NOW - 1)).toBe(false);
    expect(await matchesAdminEmailCode(SECRET, BINDING, '000042', digest, NaN)).toBe(false);
  });
  it('rejects invalid secret configuration, malformed binding and malformed digest', async () => {
    for (const key of ['', 'short', '00'.repeat(32), 'zz'.repeat(32)]) {
      await expect(digestAdminEmailCode(key, BINDING, '000042')).rejects.toThrow('key is not configured');
    }
    await expect(digestAdminEmailCode(SECRET, { ...BINDING, sessionId: '00000000-0000-0000-0000-000000000000' }, '000042')).rejects.toThrow('Invalid admin email challenge');
    await expect(digestAdminEmailCode(SECRET, BINDING, 'abcdef')).rejects.toThrow('Invalid admin email challenge');
    expect(await matchesAdminEmailCode(SECRET, BINDING, '000042', 'x', NOW)).toBe(false);
    const digest = await digestAdminEmailCode(SECRET, BINDING, '000042');
    await expect(matchesAdminEmailCode('', BINDING, '000042', digest, NOW)).rejects.toThrow('key is not configured');
  });
  it('defines policy values without pretending to enforce durable counters', () => {
    expect(ADMIN_EMAIL_MAX_ATTEMPTS).toBe(5);
    expect(ADMIN_EMAIL_RESEND_COOLDOWN_MS).toBe(60_000);
    expect(ADMIN_EMAIL_MAX_ISSUES_PER_DAY).toBe(10);
    expect(ADMIN_EMAIL_PROOF_TTL_MS).toBe(1_800_000);
  });
});
