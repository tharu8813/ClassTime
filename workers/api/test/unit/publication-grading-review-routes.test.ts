import { describe,expect,it } from 'vitest';
import { env } from 'cloudflare:test';
import { createApp } from '../../src/app.ts';
import { createWorkspaceRoutes } from '../../src/routes/workspaces.ts';
import { createPublicationRoutes } from '../../src/routes/publications.ts';
import { createGradingRoutes } from '../../src/routes/grading.ts';
import { createSubmissionRoutes } from '../../src/routes/submissions.ts';
import { createAnnouncementRoutes } from '../../src/routes/announcements.ts';
import { fakeDb } from '../helpers/fake-db.ts';
import { makeTestApp,bearer } from '../helpers/app.ts';
import { validClaims,TEST_USER_ID,TEST_SESSION_ID } from '../helpers/tokens.ts';
const ws='22222222-3333-4444-8555-666666666666';
const other='33333333-4444-4555-8666-777777777777';
const codeId='44444444-5555-4666-8777-888888888888';
const root='/v1/workspaces/'+ws;
const stamp='2026-12-08T01:00:00Z';
async function fixture(review=true){
 let allowed=new Set(['read','edit','grade','enrollments']);
 let activeCode:string|null=codeId;
 const scopes:string[]=[];
 const db=fakeDb({roles:['teacher'],ownerAgreement:false},{
  'POST /rest/v1/rpc/review_worker_staff_access':call=>{
    const b=call.body as Record<string,unknown>;
    expect(b.p_actor_id).toBe(TEST_USER_ID);expect(b.p_session_id).toBe(TEST_SESSION_ID);
    expect(b.p_workspace_id).toBe(ws);scopes.push(String(b.p_action));
    return Response.json(allowed.has(String(b.p_action)));
  },
  'POST /rest/v1/rpc/list_publication_snapshots':()=>Response.json([]),
  'POST /rest/v1/rpc/list_workspace_enrollments':()=>Response.json([]),
  'POST /rest/v1/rpc/get_workspace_gradebook':()=>Response.json({workspaceId:ws,students:[],problemStats:[]}),
  'POST /rest/v1/rpc/list_workspace_submissions':()=>Response.json([]),
  'POST /rest/v1/rpc/create_announcement':()=>Response.json([{id:codeId,publication_id:other,author_id:TEST_USER_ID,author_display_name:'Teacher',title:'Notice',body:'Message',created_at:stamp,withdrawn_at:null}]),
  'POST /rest/v1/rpc/issue_join_code':()=>Response.json([{id:codeId,created_at:stamp,expires_at:null}]),
  'POST /rest/v1/rpc/get_publication_detail':()=>Response.json([{workspace_id:ws,can_join:true,active_join_code_id:activeCode,active_join_code_expires_at:null}]),
  'POST /rest/v1/rpc/list_announcements':()=>Response.json([]),
  'POST /rest/v1/rpc/review_list_announcements':()=>Response.json([]),
 });
 const f=await makeTestApp({fetch:db.fetch},undefined,o=>review?createApp(o,createWorkspaceRoutes(true),{
   publication:createPublicationRoutes(true),grading:createGradingRoutes(true),submission:createSubmissionRoutes(true),announcement:createAnnouncementRoutes(true),
 }):createApp(o));
 const token=await f.signer.sign(validClaims());
 const bindings={...env,PRIVATE_CLASSROOM_OWNER_ID:other,JOIN_CODE_HMAC_SECRET:'test-join-hmac-secret-value'} as Env;
 const request=(path:string,method='GET',body?:unknown,headers:Record<string,string>={})=>{
   const json=body===undefined?undefined:JSON.stringify(body);
   return f.request(root+path,{method,headers:{...bearer(token),...headers,...(json===undefined?{}:{'Content-Type':'application/json','Content-Length':String(new TextEncoder().encode(json).byteLength)})},...(json===undefined?{}:{body:json})},bindings);
 };
 const count=(rpc:string)=>db.calls.filter(c=>c.url.pathname==='/rest/v1/rpc/'+rpc).length;
 return {request,count,scopes,allow:(...a:string[])=>{allowed=new Set(a);},rotate:()=>{activeCode=other;}};
}
describe('review publication and grading route scopes',()=>{
 it('retains production singleton restriction',async()=>{
  const f=await fixture(false);
  expect((await f.request('/snapshots')).status).toBe(403);
  expect(f.scopes).toEqual([]);expect(f.count('list_publication_snapshots')).toBe(0);
 });
 it('selects read, enrollments and grade scopes on existing handlers',async()=>{
  const f=await fixture();
  for(const path of ['/snapshots','/enrollments','/gradebook','/submissions']){
    expect((await f.request(path)).status).toBe(200);
  }
  expect(f.scopes).toEqual(['read','enrollments','grade','grade']);
  f.allow('read');
  expect((await f.request('/gradebook')).status).toBe(404);
  expect((await f.request('/enrollments')).status).toBe(404);
  expect(f.count('get_workspace_gradebook')).toBe(1);
 });
 it('rejects writes and grading before body validation and database mutation if scope denied',async()=>{
  const f=await fixture();f.allow('read');
  for(const [path,method] of [['/publication:publish','POST'],['/publication:unpublish','POST'],['/publication/join-codes','POST'],['/grading-runs:batch','POST'],['/submissions/'+other+'/grades','POST'],['/publication/announcements','POST'],['/publication/announcements/'+other,'DELETE']]){
    expect((await f.request(path!,method!)).status).toBe(404);
  }
  expect(f.scopes).toEqual(['edit','edit','edit','grade','grade','edit','edit']);
  expect(f.count('issue_join_code')).toBe(0);expect(f.count('create_announcement')).toBe(0);
 });
 it('blocks announcement replay after collaboration removal',async()=>{
  const f=await fixture();const headers={'Idempotency-Key':crypto.randomUUID()};const body={title:'Notice',body:'Message'};
  expect((await f.request('/publication/announcements','POST',body,headers)).status).toBe(201);
  expect((await f.request('/publication/announcements','POST',body,headers)).status).toBe(201);
  f.allow('read');
  expect((await f.request('/publication/announcements','POST',body,headers)).status).toBe(404);
  expect(f.count('create_announcement')).toBe(1);
 });
 it('rechecks join-code id on replay and never reissues a rotated code',async()=>{
  const f=await fixture();const headers={'Idempotency-Key':crypto.randomUUID()};
  const first=await f.request('/publication/join-codes','POST',{},headers);
  expect(first.status).toBe(201);
  const original=await first.json();
  const replay=await f.request('/publication/join-codes','POST',{},headers);
  expect(replay.status).toBe(201);expect(await replay.json()).toEqual(original);
  f.rotate();
  expect((await f.request('/publication/join-codes','POST',{},headers)).status).toBe(409);
  f.allow('read');
  expect((await f.request('/publication/join-codes','POST',{},headers)).status).toBe(404);
  expect(f.count('issue_join_code')).toBe(1);
 });
 it('allows mixed announcement list but denies lesson restore without staff scope',async()=>{
  const f=await fixture();f.allow();
  expect((await f.request('/publication/announcements')).status).toBe(200);
  expect((await f.request('/publication/lessons')).status).toBe(404);
  expect(f.scopes).toEqual(['read']);
 });
});
