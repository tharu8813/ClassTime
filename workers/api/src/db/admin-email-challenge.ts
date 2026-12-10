import type { DbContext } from './context.ts';
import { privilegedDb } from './privileged.ts';
import { ApiError } from '../errors.ts';
import type { AdminChallengeStore } from '../services/admin-email-challenge.ts';
import type { AdminEmailChallengeBinding } from '../auth/admin-email-challenge.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
type Row = Record<string, unknown>;
function malformed(): never {
  throw new ApiError('upstream_unavailable', { status: 502 });
}
function binding(row: Row, ctx: DbContext): AdminEmailChallengeBinding {
  const { actorId, sessionId, challengeId, emailRevision, expiresAtMs } = row;
  if (actorId !== ctx.actorId || sessionId !== ctx.sessionId ||
    typeof challengeId !== 'string' || !UUID.test(challengeId) ||
    typeof emailRevision !== 'string' || !UUID.test(emailRevision) ||
    typeof expiresAtMs !== 'number' || !Number.isSafeInteger(expiresAtMs) || expiresAtMs<=0) return malformed();
  return { actorId, sessionId, challengeId, emailRevision, expiresAtMs };
}
/** Candidate repository, bound to verified request context. Review RPC is not deployed. */
export function adminChallengeStore(ctx: DbContext): AdminChallengeStore {
  const owner = ctx.env.PRIVATE_CLASSROOM_OWNER_ID;
  const matchesOwner = typeof owner === 'string' && UUID.test(owner.toLowerCase()) &&
    owner.toLowerCase() !== '00000000-0000-0000-0000-000000000000' && owner.toLowerCase() === ctx.actorId;
  function guard(identity: {actorId:string;sessionId:string}): void {
    if (!matchesOwner || identity.actorId !== ctx.actorId || identity.sessionId !== ctx.sessionId) throw new ApiError('forbidden');
  }
  async function rpc(action: string, id: string|null=null, digest: string|null=null, match: boolean|null=null): Promise<Row> {
    const result = await privilegedDb(ctx).rpc<unknown>('review_admin_challenge_bridge', {
      p_actor_id:ctx.actorId,p_session_id:ctx.sessionId,p_action:action,p_challenge_id:id,p_digest:digest,p_match:match,
    }, {schema:'api',readOnly:action==='authorize'||action==='read'||action==='proof'});
    if (!result || typeof result !== 'object' || Array.isArray(result)) return malformed();
    const row = result as Row;
    if (typeof row.status !== 'string') return malformed();
    if (row.status==='denied') throw new ApiError('forbidden');
    return row;
  }
  return {
    async authorize(identity) {
      if (!matchesOwner || identity.actorId!==ctx.actorId || identity.sessionId!==ctx.sessionId) return false;
      return (await rpc('authorize')).status==='authorized';
    },
    async reserve(identity) {
      guard(identity);
      const r=await rpc('reserve');
      if (r.status==='cooldown'||r.status==='daily_limit') throw new ApiError('rate_limited', {headers:{'Retry-After':r.status==='cooldown'?'60':'86400'}});
      if (r.status!=='reserved'||typeof r.recipient!=='string') return malformed();
      return {...binding(r,ctx),recipient:r.recipient};
    },
    async finish(identity,id,digest,delivered) {
      guard(identity);
      const r=await rpc('finish',id,digest,delivered);
      if (r.status==='delivered'||r.status==='failed'||r.status==='expired'||r.status==='unavailable') return r.status;
      return malformed();
    },
    async read(identity,id) {
      guard(identity);
      const r=await rpc('read',id);
      if (r.status==='unavailable') return null;
      if (r.status!=='delivered'||typeof r.digest!=='string'||!/^[0-9a-f]{64}$/.test(r.digest)||r.challengeId!==id) return malformed();
      return {...binding(r,ctx),digest:r.digest};
    },
    async consume(identity,id,digest,match) {
      guard(identity);
      const r=await rpc('consume',id,digest,match);
      if (r.status==='verified'||r.status==='incorrect'||r.status==='locked'||r.status==='expired'||r.status==='unavailable') return r.status;
      return malformed();
    },
  };
}

/** Current proof for this verified actor/session; never cache positive results. */
export async function hasReviewAdminProof(ctx: DbContext): Promise<boolean> {
  const owner = ctx.env.PRIVATE_CLASSROOM_OWNER_ID;
  if (typeof owner !== 'string' || !UUID.test(owner.toLowerCase()) ||
      owner.toLowerCase() !== ctx.actorId || !UUID.test(ctx.actorId) ||
      !UUID.test(ctx.sessionId) || ctx.actorId === '00000000-0000-0000-0000-000000000000' ||
      ctx.sessionId === '00000000-0000-0000-0000-000000000000') return false;
  const result = await privilegedDb(ctx).rpc<unknown>('review_admin_challenge_bridge', {
    p_actor_id: ctx.actorId, p_session_id: ctx.sessionId, p_action: 'proof',
    p_challenge_id: null, p_digest: null, p_match: null,
  }, { schema: 'api', readOnly: true });
  if (!result || typeof result !== 'object' || Array.isArray(result)) return malformed();
  const row = result as Row;
  // Only the proof status is allowed, no recipient, code, digest or other metadata.
  if (Object.keys(row).length !== 1) return malformed();
  if (row.status === 'verified') return true;
  if (row.status === 'denied' || row.status === 'unavailable') return false;
  return malformed();
}

/** Correlate provider acceptance with the verified server-side identity.
 * A negative or malformed reply must never make a challenge available. */
export async function bindReviewAdminProvider(ctx: DbContext, challengeId: string, providerMessageId: string): Promise<boolean> {
  if (!UUID.test(ctx.actorId) || !UUID.test(ctx.sessionId) || !UUID.test(challengeId)
      || ctx.env.PRIVATE_CLASSROOM_OWNER_ID?.toLowerCase() !== ctx.actorId
      || typeof providerMessageId !== 'string' || providerMessageId.length > 255
      || providerMessageId.trim().length === 0) return false;
  const bound = await privilegedDb(ctx).rpc<unknown>('review_bind_admin_provider', {
    p_actor_id: ctx.actorId, p_session_id: ctx.sessionId, p_challenge_id: challengeId,
    p_provider_message_id: providerMessageId,
  }, { schema: 'api', readOnly: false });
  return bound === true;
}
