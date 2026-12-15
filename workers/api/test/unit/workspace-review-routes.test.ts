import { describe,expect,it } from 'vitest';
import { env } from 'cloudflare:test';
import { createApp } from '../../src/app.ts';
import { createWorkspaceRoutes } from '../../src/routes/workspaces.ts';
import { fakeDb } from '../helpers/fake-db.ts';
import { makeTestApp,bearer } from '../helpers/app.ts';
import { TEST_USER_ID,TEST_SESSION_ID,validClaims } from '../helpers/tokens.ts';

const ws='22222222-3333-4444-8555-666666666666';
const other='33333333-4444-4555-8666-777777777777';
const root='/v1/workspaces';
const stamp='2026-12-08T01:00:00Z';
const row=(id=ws,permissions=['edit','grade'])=>({
 id,title:'Review course',description:'',organization_id:null,local_workspace_id:null,
 source_schema_version:null,settings:{},draft_revision:1,permissions,created_at:stamp,updated_at:stamp,deleted_at:null,
});
async function fixture(review=true){
 let allowed=new Set(['staff','read','edit','grade']);
 let deniedTarget='';
 const db=fakeDb({roles:['teacher'],ownerAgreement:false},{
  'POST /rest/v1/rpc/review_worker_staff_access':call=>{
    const b=call.body as Record<string,unknown>;
    expect(b.p_actor_id).toBe(TEST_USER_ID);expect(b.p_session_id).toBe(TEST_SESSION_ID);
    return Response.json(allowed.has(String(b.p_action))&&b.p_workspace_id!==deniedTarget);
  },
  'POST /rest/v1/rpc/list_workspaces':()=>Response.json([row()]),
  'POST /rest/v1/rpc/get_workspace':call=>Response.json([row(String((call.body as Record<string,unknown>).p_workspace_id),['owner','edit','grade','clone'])]),
  'POST /rest/v1/rpc/update_workspace':()=>Response.json([row()]),
  'POST /rest/v1/rpc/create_workspace':()=>Response.json([row(other,['owner','edit','grade','clone'])]),
  'POST /rest/v1/rpc/clone_workspace':()=>Response.json([{...row(other,['owner','edit','grade','clone']),skipped_object_count:0}]),
  'POST /rest/v1/rpc/apply_draft_changes':()=>Response.json([{draft_revision:2,updated_at:stamp,id_map:{}}]),
 });
 const f=await makeTestApp({fetch:db.fetch},undefined,overrides=>review?createApp(overrides,createWorkspaceRoutes(true)):createApp(overrides));
 const token=await f.signer.sign(validClaims());
 const bindings={...env,PRIVATE_CLASSROOM_OWNER_ID:other} as Env;
 const request=(path:string,method='GET',body?:unknown,headers:Record<string,string>={})=>{
  const json=body===undefined?undefined:JSON.stringify(body);
  return f.request(root+path,{method,headers:{...bearer(token),...headers,...(json===undefined?{}:{'Content-Type':'application/json','Content-Length':String(new TextEncoder().encode(json).byteLength)})},...(json===undefined?{}:{body:json})},bindings);
 };
 const count=(rpc:string)=>db.calls.filter(c=>c.url.pathname==='/rest/v1/rpc/'+rpc).length;
 return {request,count,db,allow:(...a:string[])=>{allowed=new Set(a);},denyTarget:(id:string)=>{deniedTarget=id;}};
}
describe('existing workspace routes in isolated multi-teacher mode',()=>{
 it('keeps default singleton mode and denies non-owner without candidate RPC',async()=>{
  const f=await fixture(false);
  expect((await f.request('')).status).toBe(403);
  expect(f.count('review_worker_staff_access')).toBe(0);
  expect(f.count('list_workspaces')).toBe(0);
 });
 it('lists and edits as approved collaborator, but cannot trash, clone or restore',async()=>{
  const f=await fixture();
  expect((await f.request('')).status).toBe(200);
  expect((await f.request('/'+ws,'PATCH',{title:'Updated'},{'If-Match':'"1"'})).status).toBe(200);
  expect((await f.request('/'+ws,'DELETE')).status).toBe(404);
  expect((await f.request('/'+ws+':clone','POST',{}, {'Idempotency-Key':crypto.randomUUID()})).status).toBe(404);
  expect((await f.request('/'+ws+':restore','POST',undefined,{'Idempotency-Key':crypto.randomUUID()})).status).toBe(404);
  expect((await f.request('/'+ws+':purge','POST',undefined,{'Idempotency-Key':crypto.randomUUID()})).status).toBe(404);
  expect(f.count('purge_workspace')).toBe(0);
  expect(f.count('update_workspace')).toBe(1);
  expect(f.count('trash_workspace')).toBe(0);
  expect(f.count('clone_workspace')).toBe(0);
  expect(f.count('restore_workspace')).toBe(0);
 });
 it('checks revoked permission before a draft receipt can replay',async()=>{
  const f=await fixture();
  const headers={'If-Match':'"1"','Idempotency-Key':crypto.randomUUID()};
  const body={changes:[{op:'upsert',entity:'lesson',legacyId:'l1',fields:{title:'Lesson'}}]};
  expect((await f.request('/'+ws+'/draft','PATCH',body,headers)).status).toBe(200);
  const replay=await f.request('/'+ws+'/draft','PATCH',body,headers);
  expect(replay.status).toBe(200);expect(replay.headers.get('Idempotent-Replayed')).toBe('true');
  f.allow('staff');
  expect((await f.request('/'+ws+'/draft','PATCH',body,headers)).status).toBe(404);
  expect(f.count('apply_draft_changes')).toBe(1);
 });
 it('rechecks cached create and clone destination ownership without rerunning mutation',async()=>{
  const f=await fixture();f.allow('staff','owner','read','edit');
  const createHeaders={'Idempotency-Key':crypto.randomUUID()};
  const cloneHeaders={'Idempotency-Key':crypto.randomUUID()};
  expect((await f.request('','POST',{title:'New'},createHeaders)).status).toBe(201);
  expect((await f.request('/'+ws+':clone','POST',{},cloneHeaders)).status).toBe(201);
  const replay=await f.request('/'+ws+':clone','POST',{},cloneHeaders);
  expect(replay.status).toBe(201);expect(replay.headers.get('Idempotent-Replayed')).toBe('true');
  f.denyTarget(other);
  expect((await f.request('','POST',{title:'New'},createHeaders)).status).toBe(404);
  expect((await f.request('/'+ws+':clone','POST',{},cloneHeaders)).status).toBe(404);
  expect(f.count('create_workspace')).toBe(1);expect(f.count('clone_workspace')).toBe(1);
 });
 it('denies organization requests and never reaches business RPC',async()=>{
  const f=await fixture();f.allow('staff','owner');
  expect((await f.request('?organizationId='+other)).status).toBe(403);
  expect((await f.request('','POST',{title:'Org',organizationId:other},{'Idempotency-Key':crypto.randomUUID()})).status).toBe(403);
  expect(f.count('list_workspaces')).toBe(0);expect(f.count('create_workspace')).toBe(0);
 });
});
