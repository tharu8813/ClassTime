import { describe,expect,it } from 'vitest';
import { env } from 'cloudflare:test';
import { adminChallengeStore } from '../../src/db/admin-email-challenge.ts';
import { sendAdminChallengeEmail } from '../../src/email/admin-challenge.ts';
import { defaultDeps } from '../../src/deps.ts';
import type { DbContext } from '../../src/db/context.ts';
const actorId='6f1c2d3e-4a5b-4c6d-8e7f-90a1b2c3d4e5';
const sessionId='10000000-0000-4000-8000-000000000002';
const challengeId='10000000-0000-4000-8000-000000000003';
const emailRevision='10000000-0000-4000-8000-000000000004';
const identity={actorId,sessionId};
function fixture(replies: unknown[]) {
 const calls: {url:string;body:unknown;headers:Headers}[]=[];
 const ctx:DbContext={...identity,requestId:challengeId,accessToken:'test-only',
   env:{...env,PRIVATE_CLASSROOM_OWNER_ID:actorId,EMAIL_FROM_NOTICE:'ClassTime <notice@notify.class-time.app>'},
   deps:{...defaultDeps,fetch:async(input,init)=>{
     calls.push({url:String(input),body:init?.body?JSON.parse(String(init.body)):null,headers:new Headers(init?.headers)});
     if (!replies.length) throw new Error('Unexpected test network call');
     return Response.json(replies.shift());
   }}};
 return {ctx,calls};
}
describe('admin challenge RPC adapter',()=>{
 it('binds server RPC to context and returns narrow fields',async()=>{
   const data={...identity,challengeId,emailRevision,expiresAtMs:1800000300000};
   const f=fixture([{status:'authorized'},{status:'reserved',...data,recipient:'admin@example.invalid'},
      {status:'delivered',...data,digest:'ab'.repeat(32)},{status:'verified'}]);
   const store=adminChallengeStore(f.ctx);
   expect(await store.authorize(identity)).toBe(true);
   expect(await store.reserve(identity)).toEqual({...data,recipient:'admin@example.invalid'});
   expect(await store.read(identity,challengeId)).toEqual({...data,digest:'ab'.repeat(32)});
   expect(await store.consume(identity,challengeId,'ab'.repeat(32),true)).toBe('verified');
   for(const call of f.calls){
      expect(new URL(call.url).pathname).toBe('/rest/v1/rpc/review_admin_challenge_bridge');
      expect(call.headers.get('Content-Profile')).toBe('api');
      expect(call.body).toMatchObject({p_actor_id:actorId,p_session_id:sessionId});
   }
 });
 it('denies wrong identity before network and rejects malformed records',async()=>{
   const f=fixture([{status:'reserved',actorId:emailRevision}]);
   const store=adminChallengeStore(f.ctx);
   expect(await store.authorize({...identity,actorId:emailRevision})).toBe(false);
   await expect(store.reserve({...identity,sessionId:emailRevision})).rejects.toMatchObject({code:'forbidden'});
   expect(f.calls).toHaveLength(0);
   await expect(store.reserve(identity)).rejects.toMatchObject({code:'upstream_unavailable'});
 });
 it('maps durable cooldown to 429',async()=>{
   const f=fixture([{status:'cooldown'}]);
   await expect(adminChallengeStore(f.ctx).reserve(identity)).rejects.toMatchObject({code:'rate_limited',status:429});
 });
});
describe('admin challenge sender (fake network)',()=>{
 const input={recipient:'admin@example.invalid',code:'000042',challengeId};
 it('does not send without explicit opt-in and dispatch flag',async()=>{
   const f=fixture([[{enabled:false}]]);
   expect(await sendAdminChallengeEmail(f.ctx,false,input)).toBe(false);
   expect(f.calls).toHaveLength(0);
   expect(await sendAdminChallengeEmail(f.ctx,true,input)).toBe(false);
   expect(f.calls).toHaveLength(1);
 });
 it('uses challenge id as idempotency key and trusted recipient',async()=>{
   const f=fixture([[{enabled:true}],'allowed',{id:'fake-provider-id'},true]);
   expect(await sendAdminChallengeEmail(f.ctx,true,input)).toBe(true);
   expect(f.calls).toHaveLength(4);
   expect(f.calls[1]?.body).toMatchObject({p_kind:'admin',p_actor_id:actorId,p_session_id:sessionId,p_entity_id:challengeId,p_attempt:1,p_recipient_hash:expect.stringMatching(/^[0-9a-f]{64}$/)});
   expect(f.calls[2]?.url).toBe('https://api.resend.com/emails');
   expect(f.calls[2]?.headers.get('Idempotency-Key')).toBe(challengeId);
   expect(f.calls[2]?.body).toMatchObject({to:[input.recipient],text:expect.stringContaining(input.code)});
   expect(new URL(f.calls[3]!.url).pathname).toBe('/rest/v1/rpc/review_bind_admin_provider');
   expect(f.calls[3]?.body).toEqual({p_actor_id:actorId,p_session_id:sessionId,p_challenge_id:challengeId,p_provider_message_id:'fake-provider-id'});
 });
 it('does not accept OTP when provider correlation fails or is malformed',async()=>{
   for(const reply of [false,null,{status:'ok'}]){
     const f=fixture([[{enabled:true}],'allowed',{id:'fake-provider-id'},reply]);
     expect(await sendAdminChallengeEmail(f.ctx,true,input)).toBe(false);
     expect(f.calls).toHaveLength(4);
     expect(f.calls.filter(c=>c.url.includes('api.resend.com'))).toHaveLength(1);
   }
 });
 it('never contacts provider if shared permit is denied, suppressed, exhausted or already used',async()=>{
   for(const status of ['denied','suppressed','budget_exhausted','duplicate','disabled']){
     const f=fixture([[{enabled:true}],status]);
     expect(await sendAdminChallengeEmail(f.ctx,true,input)).toBe(false);
     expect(f.calls).toHaveLength(2);
     expect(f.calls.some(c=>c.url.includes('api.resend.com'))).toBe(false);
   }
 });

});
