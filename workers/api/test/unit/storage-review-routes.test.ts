import { describe,expect,it } from 'vitest';
import { env } from 'cloudflare:test';
import { createApp } from '../../src/app.ts';
import { createStorageRoutes } from '../../src/routes/storage.ts';
import { uuidToOpaqueId } from '../../src/storage/opaque-id.ts';
import { fakeDb,PERSONAL_ACCOUNT_ID } from '../helpers/fake-db.ts';
import { makeTestApp,bearer } from '../helpers/app.ts';
import { validClaims,TEST_USER_ID,TEST_SESSION_ID } from '../helpers/tokens.ts';
const ws='22222222-3333-4444-8555-666666666666';
const other='33333333-4444-4555-8666-777777777777';
async function fixture(publication=false){
 const id=crypto.randomUUID(),snapshotId=crypto.randomUUID(),lessonId=crypto.randomUUID(),problemId=crypto.randomUUID();
 const key=publication?'published/'+ws+'/'+snapshotId+'/student/'+id:'workspaces/'+ws+'/student/files/'+id;
 const payload=new TextEncoder().encode(publication?JSON.stringify({
  format:'classtime.manifest',version:1,kind:'publication_student',
  meta:{workspaceId:ws,snapshotId,sourceDraftRevision:1,createdAt:'2026-12-01T00:00:00Z'},
  workspace:{id:ws},lessons:[{id:lessonId}],
  problems:[{id:problemId,lessonId,problemType:'console',assessmentMode:'learning',quizPrompt:null}],
  projectNodes:[],libraries:[],tests:[],problemLibraries:[],
 }):'review file');
 const hash=[...new Uint8Array(await crypto.subtle.digest('SHA-256',payload))].map(b=>b.toString(16).padStart(2,'0')).join('');
 let purpose=publication?'publication_student':'private_material',allowed=true,staff=true,status='ready',lookups=0,denyAt=Infinity;
 const db=fakeDb({ownerAgreement:false},{
  'POST /rest/v1/rpc/review_storage_lookup':call=>{
    expect(call.body).toMatchObject({p_actor_id:TEST_USER_ID,p_session_id:TEST_SESSION_ID,p_request_id:id});
    lookups++;
    return Response.json(allowed&&lookups<denyAt?[{request_id:id,object_key:key,billing_account_id:PERSONAL_ACCOUNT_ID,workspace_id:ws,purpose,status,reserved_bytes:payload.byteLength,size_bytes:status==='ready'?payload.byteLength:null,sha256:status==='ready'?hash:null,reservation_expires_at:new Date(Date.now()+60000).toISOString()}]:[]);
  },
  'POST /rest/v1/rpc/review_worker_staff_access':call=>{
    expect(call.body).toMatchObject({p_actor_id:TEST_USER_ID,p_session_id:TEST_SESSION_ID,p_workspace_id:ws});
    return Response.json(staff);
  },
 });
 const f=await makeTestApp({fetch:db.fetch},undefined,o=>createApp(o,undefined,{storage:createStorageRoutes(true)}));
 const token=await f.signer.sign(validClaims());
 const bindings={...env,PRIVATE_CLASSROOM_OWNER_ID:other} as Env;
 const get=(headers:Record<string,string>={})=>f.request('/v1/storage/objects/'+uuidToOpaqueId(id),{headers:{...bearer(token),...headers}},bindings);
 const put=()=>f.request('/v1/storage/uploads/'+uuidToOpaqueId(id),{method:'PUT',headers:{...bearer(token),'Content-Type':'application/octet-stream','Content-Length':String(payload.byteLength)},body:payload},bindings);
 const remove=()=>f.request('/v1/storage/objects/'+uuidToOpaqueId(id),{method:'DELETE',headers:bearer(token)},bindings);
 const count=(name:string)=>db.callsTo('POST','/rest/v1/rpc/'+name).length;
 return {get,put,remove,count,key,payload,hash,setPurpose:(p:string)=>{purpose=p;},denyStaff:()=>{staff=false;},deny:()=>{allowed=false;},reserve:()=>{status='reserved';},denySecond:()=>{denyAt=2;}};
}
describe('review storage mixed access (local bucket only)',()=>{
 it('authorized staff gets bytes, revocation denies conditional GET',async()=>{
  const f=await fixture();await env.CLASSTIME_STORAGE.put(f.key,f.payload);
  const r=await f.get();expect(r.status).toBe(200);expect(r.headers.get('Cache-Control')).toBe('private, no-store');expect(await r.text()).toBe('review file');
  f.denyStaff();expect((await f.get({'If-None-Match':'"'+f.hash+'"'})).status).toBe(404);
 });
 it('preserves independently DB-authorized student access without teacher approval',async()=>{
  const f=await fixture(true);f.denyStaff();
  const conditional={'If-None-Match':'"'+f.hash+'"'};
  // Registry authorization alone must not produce 304 without verified bytes.
  expect((await f.get(conditional)).status).toBe(404);
  await env.CLASSTIME_STORAGE.put(f.key,f.payload);
  const response=await f.get();
  expect(response.status).toBe(200);
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(f.payload);
  expect((await f.get(conditional)).status).toBe(304);
  expect(f.count('review_worker_staff_access')).toBe(0);
  f.deny();expect((await f.get(conditional)).status).toBe(404);
 });
 it('rechecks upload scope after body read before writing R2',async()=>{
  const f=await fixture();f.reserve();f.denySecond();
  expect((await f.put()).status).toBe(404);
  expect(f.count('review_storage_lookup')).toBe(2);
  expect(f.count('complete_storage_object')).toBe(0);
  expect(await env.CLASSTIME_STORAGE.head(f.key)).toBeNull();
 });
 it('holds delete until atomic owner scope is available',async()=>{
  const f=await fixture();expect((await f.remove()).status).toBe(403);
  expect(f.count('request_delete_storage_object')).toBe(0);
 });
});
