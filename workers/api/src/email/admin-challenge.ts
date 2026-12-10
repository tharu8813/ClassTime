import type { SystemDbContext } from '../db/context.ts';
import { readServiceFlag } from '../db/service-flags.ts';
import { sendEmailViaResend } from './resend-client.ts';

/** Unmounted candidate. Explicit opt-in AND existing dispatch flag required.
 * Global shared email budget/suppression and real delivery review still required.
 */
export async function sendAdminChallengeEmail(ctx: SystemDbContext, enabled: boolean,
  input: {recipient:string;code:string;challengeId:string}): Promise<boolean> {
  if (enabled!==true || !ctx.env.EMAIL_FROM_NOTICE?.trim() || !ctx.env.RESEND_API_KEY
      || !/^[0-9]{6}$/.test(input.code)
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(input.challengeId)
      || input.recipient.length>254 || !/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(input.recipient)) return false;
  if (await readServiceFlag(ctx,'email_dispatch')!==true) return false;
  const result=await sendEmailViaResend(ctx,{
    to:input.recipient,subject:'ClassTime 관리자 이메일 인증',
    text:'관리자 인증 코드: '+input.code+'\n5분 이내에 사용하세요. 요청하지 않았다면 사용하지 마세요.',
    html:'<p>관리자 인증 코드: <strong>'+input.code+'</strong></p><p>5분 이내에 사용하세요. 요청하지 않았다면 사용하지 마세요.</p>',
    requestId:input.challengeId,templateCode:'admin_email_challenge',
  });
  return result.ok===true;
}
