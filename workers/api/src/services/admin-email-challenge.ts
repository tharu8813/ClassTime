/**
 * Admin email challenge application service. Not mounted in the HTTP router.
 * Store and mail ports must be wired to reviewed server-only RPCs and a gated
 * sender before activation. The caller supplies only a verified AuthContext,
 * not actor/session IDs, delivery flags, digests or verification results.
 */
import type { AuthContext } from '../context.ts';
import { ApiError } from '../errors.ts';
import {
  ADMIN_EMAIL_CODE_TTL_MS, digestAdminEmailCode, generateAdminEmailCode,
  matchesAdminEmailCode, type AdminEmailChallengeBinding,
} from '../auth/admin-email-challenge.ts';

export const ADMIN_PASSWORD_FRESH_SECONDS = 15 * 60;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
type Identity = Pick<AuthContext, 'actorId' | 'sessionId'>;
export type AdminChallengeRecord = AdminEmailChallengeBinding & { digest: string };
export interface AdminChallengeStore {
  // Must check configured owner agreement, DB admin role, confirmed current
  // identity and live session. Must never cache a positive authorization.
  authorize(identity: Identity): Promise<boolean>;
  // Atomically enforce account limits; recipient from verified Auth DB only.
  reserve(identity: Identity): Promise<AdminEmailChallengeBinding & { recipient: string }>;
  finish(identity: Identity, challengeId: string, digest: string | null, delivered: boolean): Promise<'delivered' | 'failed' | 'expired' | 'unavailable'>;
  read(identity: Identity, challengeId: string): Promise<AdminChallengeRecord | null>;
  consume(identity: Identity, challengeId: string, expectedDigest: string, match: boolean): Promise<'verified' | 'incorrect' | 'locked' | 'expired' | 'unavailable'>;
}
export interface AdminChallengePorts {
  store: AdminChallengeStore;
  // Explicitly gated delivery, no automatic fallback to live email.
  send(input: { recipient: string; code: string; challengeId: string }): Promise<boolean>;
  secretHex: string;
  enabled: boolean;
  now?: () => number;
}

function checkFreshPassword(auth: AuthContext, now: number): void {
  const seconds = Math.floor(now / 1000);
  const at = auth.passwordAuthenticatedAt;
  if (!Number.isSafeInteger(seconds) || typeof at !== 'number' || !Number.isSafeInteger(at)
      || at <= 0 || at > seconds || seconds-at > ADMIN_PASSWORD_FRESH_SECONDS
      || !Number.isSafeInteger(auth.expiresAt) || auth.expiresAt <= seconds) {
    throw new ApiError('forbidden');
  }
}
async function authorize(auth: AuthContext, ports: AdminChallengePorts): Promise<Identity> {
  if (ports.enabled !== true || !/^[0-9a-f]{64}$/.test(ports.secretHex) || /^0+$/.test(ports.secretHex)) {
    throw new ApiError('upstream_unavailable');
  }
  checkFreshPassword(auth, (ports.now ?? Date.now)());
  const identity = { actorId: auth.actorId, sessionId: auth.sessionId };
  if (await ports.store.authorize(identity) !== true) throw new ApiError('forbidden');
  return identity;
}
function sameIdentity(record: AdminEmailChallengeBinding, identity: Identity): boolean {
  return record.actorId === identity.actorId && record.sessionId === identity.sessionId;
}

export async function issueAdminChallenge(auth: AuthContext, ports: AdminChallengePorts):
Promise<{ challengeId: string; expiresAtMs: number }> {
  const identity = await authorize(auth, ports);
  const r = await ports.store.reserve(identity);
  const now = (ports.now ?? Date.now)();
  if (!sameIdentity(r, identity) || !Number.isSafeInteger(r.expiresAtMs)
      || r.expiresAtMs <= now || r.expiresAtMs-now > ADMIN_EMAIL_CODE_TTL_MS
      || typeof r.recipient !== 'string' || r.recipient.length > 254
      || !/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(r.recipient)) {
    throw new ApiError('upstream_unavailable');
  }
  const code = generateAdminEmailCode();
  const digest = await digestAdminEmailCode(ports.secretHex, r, code);
  // Reservation and HMAC generation can outlast the signed credentials.
  try {
    checkFreshPassword(auth, (ports.now ?? Date.now)());
  } catch (error) {
    await ports.store.finish(identity, r.challengeId, null, false);
    throw error;
  }
  let delivered = false;
  try {
    // Send only to a recipient derived by the trusted store. No client address.
    delivered = await ports.send({ recipient: r.recipient, code, challengeId: r.challengeId }) === true;
  } catch {
    // Do not expose provider errors that could contain private email or codes.
  }
  const outcome = await ports.store.finish(identity, r.challengeId, delivered ? digest : null, delivered);
  if (!delivered || outcome !== 'delivered') throw new ApiError('upstream_unavailable');
  return { challengeId: r.challengeId, expiresAtMs: r.expiresAtMs };
}

export async function verifyAdminChallenge(auth: AuthContext, ports: AdminChallengePorts,
  challengeId: string, code: string): Promise<boolean> {
  const identity = await authorize(auth, ports);
  if (typeof challengeId !== 'string' || !UUID.test(challengeId)) throw new ApiError('invalid_request');
  const r = await ports.store.read(identity, challengeId);
  if (!r || !sameIdentity(r, identity) || r.challengeId !== challengeId) return false;
  if (!/^[0-9a-f]{64}$/.test(r.digest)) throw new ApiError('upstream_unavailable');
  // Invalid codes, including malformed ones, count as failed attempts in the
  // durable store. A DB transaction rechecks state, digest, revision, expiry.
  const match = await matchesAdminEmailCode(ports.secretHex, r, code, r.digest, (ports.now ?? Date.now)());
  // Recheck after the asynchronous read and comparison, before granting proof.
  checkFreshPassword(auth, (ports.now ?? Date.now)());
  const outcome = await ports.store.consume(identity, challengeId, r.digest, match);
  return outcome === 'verified' && match;
}
