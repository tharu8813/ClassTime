import { describe,expect,it,vi } from 'vitest';
import { createApp } from '../../src/app.ts';
import { requireAuth } from '../../src/middleware/auth.ts';
import { requireReviewStaff } from '../../src/middleware/review-staff-access.ts';
import { makeTestApp,bearer } from '../helpers/app.ts';
import { validClaims,TEST_USER_ID,TEST_SESSION_ID } from '../helpers/tokens.ts';
const id='10000000-0000-4000-8000-000000000003';
const root='/v1/test-review-staff';
async function fixture(enabled=true,live=true){
 const calls:unknown[]=[];
 let reply:unknown=true;
 const handler=vi.fn(()=>({cached:'synthetic'}));
 const f=await makeTestApp({
   liveSession:{isLive:async()=>live},
   fetch:async(input,init)=>{
     expect(new URL(String(input)).pathname).toBe('/rest/v1/rpc/review_worker_staff_access');
     expect(new Headers(init?.headers).get('Content-Profile')).toBe('api');
     calls.push(JSON.parse(String(init?.body)));
     return Response.json(reply);
   },
 },undefined,overrides=>{
   const app=createApp(overrides);
   app.get(root,requireAuth({liveSession:true}),requireReviewStaff(enabled,'staff'),c=>c.json(handler()));
   app.get(root+'/:wsId',requireAuth({liveSession:true}),requireReviewStaff(enabled,'read'),c=>c.json(handler()));
   app.delete(root+'/:wsId',requireAuth({liveSession:true}),requireReviewStaff(enabled,'owner'),c=>c.json(handler()));
   return app;
 });
 const token=await f.signer.sign(validClaims());
 const request=(path:string,method='GET')=>f.request(root+path,{method,headers:bearer(token)});
 return {f,request,handler,calls,reply:(v:unknown)=>{reply=v;}};
}
describe('review staff preflight (unmounted production candidate)',()=>{
 it('uses signed actor/session and fixed action before downstream handler',async()=>{
   const f=await fixture();
   const res=await f.request('/'+id+'?actorId='+id+'&action=owner');
   expect(res.status).toBe(200);
   expect(res.headers.get('Cache-Control')).toBe('no-store');
   expect(f.calls).toEqual([{p_actor_id:TEST_USER_ID,p_session_id:TEST_SESSION_ID,p_workspace_id:id,p_action:'read'}]);
   expect(f.handler).toHaveBeenCalledTimes(1);
 });
 it('checks again before a cached or idempotent handler after revocation',async()=>{
   const f=await fixture();
   expect((await f.request('/'+id)).status).toBe(200);
   f.reply(false);
   expect((await f.request('/'+id)).status).toBe(404);
   expect(f.calls).toHaveLength(2);
   expect(f.handler).toHaveBeenCalledTimes(1);
 });
 it('keeps owner-only and general staff scope separate',async()=>{
   const f=await fixture();f.reply(false);
   expect((await f.request('/'+id,'DELETE')).status).toBe(404);
   expect((await f.request('')).status).toBe(403);
   expect(f.calls).toEqual([
     {p_actor_id:TEST_USER_ID,p_session_id:TEST_SESSION_ID,p_workspace_id:id,p_action:'owner'},
     {p_actor_id:TEST_USER_ID,p_session_id:TEST_SESSION_ID,p_workspace_id:null,p_action:'staff'},
   ]);
   expect(f.handler).not.toHaveBeenCalled();
 });
 it('fails closed for malformed upstream response',async()=>{
   const f=await fixture();f.reply({allowed:true});
   expect((await f.request('/'+id)).status).toBe(502);
   expect(f.handler).not.toHaveBeenCalled();
 });
 it('blocks disabled, invalid target and revoked session before RPC',async()=>{
   const disabled=await fixture(false);
   expect((await disabled.request('/'+id)).status).toBe(404);
   expect(disabled.calls).toHaveLength(0);
   const bad=await fixture();
   expect((await bad.request('/bad')).status).toBe(400);
   expect(bad.calls).toHaveLength(0);
   const revoked=await fixture(true,false);
   expect((await revoked.request('/'+id)).status).toBe(401);
   expect(revoked.calls).toHaveLength(0);
 });
});
