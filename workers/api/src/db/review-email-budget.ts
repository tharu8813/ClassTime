import type { DbContext, SystemDbContext } from './context.ts';
import { privilegedDb } from './privileged.ts';
import { ApiError } from '../errors.ts';
import { parseDailyBudgetLimit } from '../email/budget.ts';

type PermitResult = 'allowed'|'denied'|'disabled'|'suppressed'|'duplicate'|'budget_exhausted';
const statuses = new Set<unknown>(['allowed','denied','disabled','suppressed','duplicate','budget_exhausted']);
type PermitInput = {kind:'admin';entityId:string;recipient:string;identity:Pick<DbContext,'actorId'|'sessionId'>}
 | {kind:'outbox';entityId:string;attempt:number;recipient:string};
/** Review-only server permit. Do not retry mutating permit requests. */
export async function reserveReviewEmailPermit(ctx: SystemDbContext, input: PermitInput): Promise<PermitResult> {
 const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(input.recipient));
 const digest=[...new Uint8Array(hash)].map(b=>b.toString(16).padStart(2,'0')).join('');
 const result=await privilegedDb(ctx).rpc<unknown>('review_email_send_permit',{
   p_kind:input.kind,p_entity_id:input.entityId,p_attempt:input.kind==='admin'?1:input.attempt,
   p_actor_id:input.kind==='admin'?input.identity.actorId:null,
   p_session_id:input.kind==='admin'?input.identity.sessionId:null,
   p_recipient_hash:digest,p_cap:Math.min(85,parseDailyBudgetLimit(ctx.env.EMAIL_DAILY_BUDGET_LIMIT)),
 },{schema:'api',readOnly:false});
 if(!statuses.has(result))throw new ApiError('upstream_unavailable',{status:502});
 return result as PermitResult;
}
