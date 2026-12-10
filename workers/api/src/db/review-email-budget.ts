import type { CompleteEmailInput } from './email.ts';
import type { DbContext, SystemDbContext } from './context.ts';
import { privilegedDb } from './privileged.ts';
import { ApiError } from '../errors.ts';
import { parseDailyBudgetLimit } from '../email/budget.ts';

type PermitResult = 'allowed'|'denied'|'disabled'|'suppressed'|'duplicate'|'budget_exhausted'|'stale';
const statuses = new Set<unknown>(['allowed','denied','disabled','suppressed','duplicate','budget_exhausted','stale']);
type PermitInput = {kind:'admin';entityId:string;recipient:string;identity:Pick<DbContext,'actorId'|'sessionId'>}
 | {kind:'outbox';entityId:string;attempt:number;recipient:string;leaseUntil:string};
/** Review-only server permit. Do not retry mutating permit requests. */
export async function reserveReviewEmailPermit(ctx: SystemDbContext, input: PermitInput): Promise<PermitResult> {
 const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(input.recipient));
 const digest=[...new Uint8Array(hash)].map(b=>b.toString(16).padStart(2,'0')).join('');
 const cap=Math.min(85,parseDailyBudgetLimit(ctx.env.EMAIL_DAILY_BUDGET_LIMIT));
 const result=input.kind==='admin'
   ?await privilegedDb(ctx).rpc<unknown>('review_email_send_permit',{
     p_kind:'admin',p_entity_id:input.entityId,p_attempt:1,p_actor_id:input.identity.actorId,p_session_id:input.identity.sessionId,
     p_recipient_hash:digest,p_cap:cap,
   },{schema:'api',readOnly:false})
   :await privilegedDb(ctx).rpc<unknown>('review_outbox_permit',{
     p_delivery_id:input.entityId,p_attempt:input.attempt,p_lease_until:input.leaseUntil,p_recipient_hash:digest,p_cap:cap,
   },{schema:'api',readOnly:false});
 if(!statuses.has(result))throw new ApiError('upstream_unavailable',{status:502});
 return result as PermitResult;
}

export async function deferReviewOutbox(ctx: SystemDbContext, input: { deliveryId:string; attempt:number; leaseUntil:string; reason:'budget_exhausted'|'disabled' }): Promise<boolean> {
 const result=await privilegedDb(ctx).rpc<unknown>('review_defer_outbox',{
  p_delivery_id:input.deliveryId,p_attempt:input.attempt,p_lease_until:input.leaseUntil,p_reason:input.reason,
 },{schema:'api',readOnly:false});
 if(result==='deferred')return true;
 if(result==='stale'||result==='already_reserved')return false;
 throw new ApiError('upstream_unavailable',{status:502});
}
export async function completeReviewOutbox(ctx: SystemDbContext, input: CompleteEmailInput & { attempt:number; leaseUntil:string }): Promise<boolean> {
 const result=await privilegedDb(ctx).rpc<unknown>('review_complete_outbox',{
  p_delivery_id:input.deliveryId,p_attempt:input.attempt,p_lease_until:input.leaseUntil,p_outcome:input.outcome,
  p_provider_message_id:input.providerMessageId??null,p_error_code:input.errorCode??null,p_next_attempt_at:input.nextAttemptAt??null,
 },{schema:'api',readOnly:false});
 if(typeof result!=='boolean')throw new ApiError('upstream_unavailable',{status:502});
 return result;
}
