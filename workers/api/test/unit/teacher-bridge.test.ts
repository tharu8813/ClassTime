import { describe,expect,it } from 'vitest';
import { env } from 'cloudflare:test';
import { defaultDeps } from '../../src/deps.ts';
import type { DbContext } from '../../src/db/context.ts';
import { teacherBridge } from '../../src/db/teacher-bridge.ts';
const actorId='6f1c2d3e-4a5b-4c6d-8e7f-90a1b2c3d4e5';
const sessionId='10000000-0000-4000-8000-000000000002';
const id='10000000-0000-4000-8000-000000000003';
function fixture(reply:unknown){
 const calls:unknown[]=[];
 const ctx:DbContext={actorId,sessionId,requestId:id,accessToken:'test-only',env:{...env,PRIVATE_CLASSROOM_OWNER_ID:actorId},
 deps:{...defaultDeps,fetch:async(input,init)=>{
   expect(new URL(String(input)).pathname).toBe('/rest/v1/rpc/review_teacher_bridge');
   expect(new Headers(init?.headers).get('Content-Profile')).toBe('api');
   calls.push(JSON.parse(String(init?.body)));return Response.json(reply);
 }}};
 return {ctx,calls};
}
describe('review teacher bridge repository',()=>{
 it('binds actor and session and drops extra response fields',async()=>{
   const f=fixture({status:'pending',id,secret:'not-a-real-secret'});
   expect(await teacherBridge(f.ctx,{action:'request'})).toEqual({status:'pending',id});
   expect(f.calls).toEqual([{p_actor_id:actorId,p_session_id:sessionId,p_action:'request',p_entity_id:null,p_target_id:null,p_value:null}]);
 });
 it('requires configured owner before admin RPC',async()=>{
   const f=fixture({status:'approved'});
   f.ctx.env.PRIVATE_CLASSROOM_OWNER_ID=id;
   await expect(teacherBridge(f.ctx,{action:'decide',entityId:id,value:'approved'})).rejects.toMatchObject({code:'forbidden'});
   expect(f.calls).toHaveLength(0);
 });
 it('rejects denied proof and invalid id',async()=>{
   const f=fixture({status:'denied'});
   await expect(teacherBridge(f.ctx,{action:'decide',entityId:id,value:'approved'})).rejects.toMatchObject({code:'forbidden'});
   await expect(teacherBridge(f.ctx,{action:'end',entityId:'bad'})).rejects.toMatchObject({code:'invalid_request'});
   expect(f.calls).toHaveLength(1);
 });
 it('projects narrow pending list DTO and rejects malformed records',async()=>{
   const f=fixture({status:'ok',items:[{id,applicant_id:actorId,display_name:'Test',requested_at:'2026-12-11T00:00:00Z',email:'test@example.invalid'}]});
   expect(await teacherBridge(f.ctx,{action:'applications'})).toEqual({status:'ok',items:[{id,applicantId:actorId,displayName:'Test',requestedAt:'2026-12-11T00:00:00Z'}]});
   const bad=fixture({status:'ok',items:[{id:'bad'}]});
   await expect(teacherBridge(bad.ctx,{action:'applications'})).rejects.toMatchObject({code:'upstream_unavailable'});
 });
});
