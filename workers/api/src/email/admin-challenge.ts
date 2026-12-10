import type { DbContext } from '../db/context.ts';
import { reserveReviewEmailPermit } from '../db/review-email-budget.ts';
import { privilegedDb } from '../db/privileged.ts';
import { readServiceFlag } from '../db/service-flags.ts';
import { sendEmailViaResend } from './resend-client.ts';

/** Unmounted candidate. Explicit opt-in AND existing dispatch flag required.
 * Shared review permit required; real delivery review still required.
 */
export async function sendAdminChallengeEmail(ctx: DbContext, enabled: boolean,
  input: {recipient:string;code:string;challengeId:string}): Promise<boolean> {
  if (enabled!==true || !ctx.env.EMAIL_FROM_NOTICE?.trim() || !ctx.env.RESEND_API_KEY
      || !/^[0-9]{6}$/.test(input.code)
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(input.challengeId)
      || input.recipient.length>254 || !/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(input.recipient)) return false;
  if (await readServiceFlag(ctx,'email_dispatch')!==true) return false;
  if(ctx.env.PRIVATE_CLASSROOM_OWNER_ID?.toLowerCase()!==ctx.actorId)return false;
  if(await reserveReviewEmailPermit(ctx,{kind:'admin',entityId:input.challengeId,recipient:input.recipient,identity:ctx})!=='allowed')return false;
  const result=await sendEmailViaResend(ctx,{
    to:input.recipient,subject:'ClassTime 관리자 이메일 인증',
    text:'관리자 인증 코드: '+input.code+'\n5분 이내에 사용하세요. 요청하지 않았다면 사용하지 마세요.',
    html:'<p>관리자 인증 코드: <strong>'+input.code+'</strong></p><p>5분 이내에 사용하세요. 요청하지 않았다면 사용하지 마세요.</p>',
    requestId:input.challengeId,templateCode:'admin_email_challenge',
  });
  if(result.ok!==true)return false;
  // Provider acceptance must be correlated before finish can enable the OTP.
  // A negative/ambiguous response never triggers a second send.
  const bound=await privilegedDb(ctx).rpc<unknown>('review_bind_admin_provider',{
    p_actor_id:ctx.actorId,p_session_id:ctx.sessionId,p_challenge_id:input.challengeId,
    p_provider_message_id:result.providerMessageId,
  },{schema:'api',readOnly:false});
  return bound===true;
}
