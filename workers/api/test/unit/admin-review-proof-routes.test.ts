import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import { createApp } from '../../src/app.ts';
import { createAdminRoutes } from '../../src/routes/admin.ts';
import { makeTestApp, bearer } from '../helpers/app.ts';
import { fakeDb, OTHER_USER_ID } from '../helpers/fake-db.ts';
import { validClaims, TEST_USER_ID, TEST_SESSION_ID } from '../helpers/tokens.ts';

const id='10000000-0000-4000-8000-000000000003';
const prefix='/v1/admin';
const stamp='2026-12-10T01:00:00Z';
async function fixture(review=true){
 let proof:unknown={status:'unavailable'};
 const db=fakeDb({roles:['admin']},{
   'POST /rest/v1/rpc/review_admin_challenge_bridge': call=>{
     expect(call.body).toEqual({p_actor_id:TEST_USER_ID,p_session_id:TEST_SESSION_ID,p_action:'proof',p_challenge_id:null,p_digest:null,p_match:null});
     return Response.json(proof);
   },
   'POST /rest/v1/audit_logs':()=>new Response(null,{status:201}),
   'GET /rest/v1/service_feature_flags':()=>Response.json([{code:'maintenance_mode',description:'Synthetic',enabled:false,updated_by:TEST_USER_ID,updated_at:stamp}]),
   'PATCH /rest/v1/service_feature_flags':()=>Response.json([{code:'maintenance_mode',description:'Synthetic',enabled:true,updated_by:TEST_USER_ID,updated_at:stamp}]),
 });
 const f=await makeTestApp({fetch:db.fetch},undefined,o=>review?createApp(o,undefined,{admin:createAdminRoutes(true)}):createApp(o));
 const token=await f.signer.sign(validClaims());
 const other=await f.signer.sign(validClaims({sub:OTHER_USER_ID}));
 const request=(path:string,method='GET',body?:unknown,which=token)=>{
   const json=body===undefined?undefined:JSON.stringify(body);
   return f.request(path,{method,headers:{...bearer(which),...(json===undefined?{}:{'Content-Type':'application/json','Content-Length':String(new TextEncoder().encode(json).byteLength)})},...(json===undefined?{}:{body:json})},env);
 };
 const count=(method:string,path:string)=>db.callsTo(method,path).length;
 return {f,request,count,db,other,proof:(v:unknown)=>{proof=v;}};
}
describe('existing service admin email proof boundary (review app only)',()=>{
 it('denies every registered admin operation without proof, before handler',async()=>{
   const f=await fixture();
   const operations=[...new Set(createAdminRoutes(true).routes.filter(r=>r.method!=='ALL').map(r=>r.method+' '+r.path))];
   expect(operations).toHaveLength(24);
   for(const operation of operations){
     const [method,path]=operation.split(' ') as [string,string];
     // Hono uses :userId:suspend and :userId:unsuspend.
     const url=path.replace(/\/:([A-Za-z][A-Za-z0-9]*)/g,'/'+id);
     const r=await f.request(url,method);
     expect(r.status,operation).toBe(403);
     expect(await r.json(),operation).toMatchObject({error:{code:'forbidden',details:[{issue:'admin_email_verification_required'}]}});
   }
   expect(f.count('POST','/rest/v1/rpc/review_admin_challenge_bridge')).toBe(24);
   const allowed=new Set(['/rest/v1/rpc/verify_live_session','/rest/v1/rpc/classroom_owner_matches','/rest/v1/user_roles','/rest/v1/rpc/review_admin_challenge_bridge']);
   expect(f.db.calls.filter(c=>!allowed.has(c.url.pathname))).toEqual([]);
 });
 it('permits verified read and write, then denies both on proof loss',async()=>{
   const f=await fixture();f.proof({status:'verified'});
   const read=await f.request(prefix+'/feature-flags');
   expect(read.status).toBe(200);expect(read.headers.get('Cache-Control')).toBe('private, no-store');
   expect((await f.request(prefix+'/feature-flags/maintenance_mode','PATCH',{enabled:true})).status).toBe(200);
   f.proof({status:'unavailable'});
   expect((await f.request(prefix+'/feature-flags')).status).toBe(403);
   expect((await f.request(prefix+'/feature-flags/maintenance_mode','PATCH',{enabled:false})).status).toBe(403);
   expect(f.count('GET','/rest/v1/service_feature_flags')).toBe(1);
   expect(f.count('PATCH','/rest/v1/service_feature_flags')).toBe(1);
   expect(f.count('POST','/rest/v1/rpc/review_admin_challenge_bridge')).toBe(4);
 });
 it('retains role, owner and live-session restrictions before proof lookup',async()=>{
   const f=await fixture();f.proof({status:'verified'});
   expect((await f.request(prefix+'/feature-flags','GET',undefined,f.other)).status).toBe(403);
   f.db.state.roles=['teacher'];
   expect((await f.request(prefix+'/feature-flags')).status).toBe(403);
   f.db.state.roles=['admin'];f.db.state.live=false;
   expect((await f.request(prefix+'/feature-flags')).status).toBe(401);
   expect(f.count('POST','/rest/v1/rpc/review_admin_challenge_bridge')).toBe(0);
 });
 it('fails closed when proof response is malformed',async()=>{
   const f=await fixture();
   for(const reply of [true,[],{status:'authorized'},{status:'verified',recipient:'synthetic@example.invalid'}]){
     f.proof(reply);const r=await f.request(prefix+'/feature-flags');
     expect(r.status).toBe(502);expect(await r.text()).not.toContain('synthetic@example.invalid');
   }
   expect(f.count('GET','/rest/v1/service_feature_flags')).toBe(0);
 });
 it('does not unlock separately restricted operational flags',async()=>{
   const f=await fixture();f.proof({status:'verified'});
   expect((await f.request(prefix+'/feature-flags/email_dispatch','PATCH',{enabled:true})).status).toBe(403);
   expect((await f.request(prefix+'/feature-flags/automatic_storage_cleanup','PATCH',{enabled:true})).status).toBe(403);
   expect(f.count('PATCH','/rest/v1/service_feature_flags')).toBe(0);
 });
 it('default singleton app remains unchanged',async()=>{
   const f=await fixture(false);
   expect((await f.request(prefix+'/feature-flags')).status).toBe(200);
   expect(f.count('POST','/rest/v1/rpc/review_admin_challenge_bridge')).toBe(0);
 });
});
