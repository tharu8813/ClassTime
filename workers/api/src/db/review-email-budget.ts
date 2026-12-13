import type { CompleteEmailInput, LeasedEmailDelivery } from './email.ts';
import type { DbContext, SystemDbContext } from './context.ts';
import { privilegedDb } from './privileged.ts';
import { ApiError } from '../errors.ts';
import { parseDailyBudgetLimit } from '../email/budget.ts';

type PermitResult = 'allowed'|'denied'|'disabled'|'suppressed'|'duplicate'|'budget_exhausted'|'stale';
const statuses = new Set<unknown>(['allowed','denied','disabled','suppressed','duplicate','budget_exhausted','stale']);
type PermitInput = {kind:'admin';entityId:string;recipient:string;identity:Pick<DbContext,'actorId'|'sessionId'>}
 | {kind:'outbox';entityId:string;attempt:number;recipient:string;leaseUntil:string;fingerprint:string};
/** Review-only server permit. Do not retry mutating permit requests. */
export async function reserveReviewEmailPermit(ctx: SystemDbContext, input: PermitInput): Promise<PermitResult | {firstAt:number}> {
 const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(input.recipient));
 const digest=[...new Uint8Array(hash)].map(b=>b.toString(16).padStart(2,'0')).join('');
 const cap=Math.min(85,parseDailyBudgetLimit(ctx.env.EMAIL_DAILY_BUDGET_LIMIT));
 const result=input.kind==='admin'
   ?await privilegedDb(ctx).rpc<unknown>('review_email_send_permit',{
     p_kind:'admin',p_entity_id:input.entityId,p_attempt:1,p_actor_id:input.identity.actorId,p_session_id:input.identity.sessionId,
     p_recipient_hash:digest,p_cap:cap,
   },{schema:'api',readOnly:false})
   :await privilegedDb(ctx).rpc<unknown>('review_bound_outbox_permit',{
     p_fingerprint:input.fingerprint,
     p_delivery_id:input.entityId,p_attempt:input.attempt,p_lease_until:input.leaseUntil,p_recipient_hash:digest,p_cap:cap,
   },{schema:'api',readOnly:false});
 if(input.kind==='outbox'){
   const data=result as {status?:unknown;firstAt?:unknown}|null;
   if(data?.status==='allowed' && typeof data.firstAt==='string' && Number.isFinite(Date.parse(data.firstAt)))
     return {firstAt:Date.parse(data.firstAt)};
   if(result==='allowed')throw new ApiError('upstream_unavailable',{status:502});
 }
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

/** Review-only lease and recovery RPC. Never fall back to the legacy lease
 * on missing RPC, timeout, or malformed response: its recovery rules differ. */
export async function leaseReviewOutbox(ctx: SystemDbContext, options: {
 limit:number; leaseSeconds:number; maxAttempts:number; allowNonCritical:boolean;
}): Promise<LeasedEmailDelivery[]> {
 const result=await privilegedDb(ctx).rpc<unknown>('review_lease_outbox',{
  p_limit:options.limit,p_lease_seconds:options.leaseSeconds,p_max_attempts:options.maxAttempts,
  p_allow_non_critical:options.allowNonCritical,
 },{schema:'api',readOnly:false});
 if(!Array.isArray(result)||result.length>options.limit||!result.every(isReviewLease))
   throw new ApiError('upstream_unavailable',{status:502});
 if(new Set(result.map(x=>x.id)).size!==result.length)
   throw new ApiError('upstream_unavailable',{status:502});
 return result;
}
function isReviewLease(value:unknown): value is LeasedEmailDelivery {
 if(!value||typeof value!=='object')return false;
 const r=value as Record<string,unknown>;
 return ['id','recipient_user_id','template_code','request_id'].every(k=>typeof r[k]==='string'&&(r[k] as string).length>0)
 &&(r.related_entity_id===null||typeof r.related_entity_id==='string')
 &&typeof r.attempt_count==='number'&&Number.isInteger(r.attempt_count)&&r.attempt_count>=1&&r.attempt_count<=10
 &&typeof r.lease_until==='string'&&Number.isFinite(Date.parse(r.lease_until))
 &&typeof r.created_at==='string'&&Number.isFinite(Date.parse(r.created_at));
}
