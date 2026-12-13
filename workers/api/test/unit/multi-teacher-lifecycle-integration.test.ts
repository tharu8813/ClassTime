import { expect,it } from 'vitest';
import { env } from 'cloudflare:test';
import { createApp } from '../../src/app.ts';
import { createWorkspaceRoutes } from '../../src/routes/workspaces.ts';
import { createGradingRoutes } from '../../src/routes/grading.ts';
import { createPublicationRoutes } from '../../src/routes/publications.ts';
import { createMultiTeacherReviewRoutes } from '../../src/routes/multi-teacher-review.ts';
import { fakeDb } from '../helpers/fake-db.ts';
import { makeTestApp,bearer } from '../helpers/app.ts';
import { validClaims,nowSeconds,TEST_USER_ID,TEST_SESSION_ID } from '../helpers/tokens.ts';
import { ADMIN_EMAIL_CODE_TTL_MS } from '../../src/auth/admin-email-challenge.ts';

// Real Worker middleware/routes/JWT verification, synthetic stateful PostgREST
// boundary and in-memory mail delivery. Not a real database or Auth server.
const owner=TEST_USER_ID,ownerSession=TEST_SESSION_ID;
const teacher='d1000000-0000-4000-8000-000000000001';
const teacherSession='d1000000-0000-4000-8000-000000000002';
const stranger='d1000000-0000-4000-8000-000000000003';
const strangerSession='d1000000-0000-4000-8000-000000000004';
const application='d1000000-0000-4000-8000-000000000005';
const course='d1000000-0000-4000-8000-000000000006';
const invitation='d1000000-0000-4000-8000-000000000007';
const challenge='d1000000-0000-4000-8000-000000000008';
const revision='d1000000-0000-4000-8000-000000000009';
const prefix='/v1/multi-teacher',root='/v1/workspaces',ws=root+'/'+course;
type Row=Record<string,unknown>;
it('composes application, admin proof, course creation, invitation, editing/grading and revocation under distinct JWT identities',async()=>{
 let applicationState='none',membership='none',created=false,proof=false,teacherLive=true,version=1;
 let digest='',code='',mailCount=0,challengeBinding:Row={};
 const stamp=new Date().toISOString(),expires=new Date(Date.now()+86400000).toISOString();
 const permissions=(actor:unknown)=>actor===owner?['owner','edit','grade','clone']:actor===teacher&&membership==='accepted'&&applicationState==='approved'?['edit','grade']:[];
 const row=(actor:unknown)=>({id:course,title:'Lifecycle course',description:'',organization_id:null,local_workspace_id:null,source_schema_version:null,settings:{},draft_revision:version,permissions:permissions(actor),created_at:stamp,updated_at:stamp,deleted_at:null});
 const actorOf=(b:Row)=>b.p_actor_id;
 const assertSession=(b:Row)=>{
  const expected=new Map([[owner,ownerSession],[teacher,teacherSession],[stranger,strangerSession]]);
  expect(b.p_session_id).toBe(expected.get(String(b.p_actor_id)));
 };
 const db=fakeDb({roles:['teacher'],ownerAgreement:false},{
  'POST /rest/v1/rpc/review_admin_challenge_bridge':call=>{
   const b=call.body as Row;assertSession(b);expect(actorOf(b)).toBe(owner);
   switch(b.p_action){
    case 'authorize':return Response.json({status:'authorized'});
    case 'reserve':
     challengeBinding={actorId:owner,sessionId:ownerSession,challengeId:challenge,emailRevision:revision,expiresAtMs:Date.now()+ADMIN_EMAIL_CODE_TTL_MS-1000};
     return Response.json({status:'reserved',...challengeBinding,recipient:'admin@example.invalid'});
    case 'finish':digest=String(b.p_digest);return Response.json({status:'delivered'});
    case 'read':return Response.json(digest?{status:'delivered',...challengeBinding,digest}:{status:'unavailable'});
    case 'consume':
     if(b.p_match===true&&b.p_digest===digest){proof=true;digest='';return Response.json({status:'verified'});}
     return Response.json({status:'incorrect'});
    default:throw Error('Unexpected challenge operation');
   }
  },
  'POST /rest/v1/rpc/review_teacher_bridge':call=>{
   const b=call.body as Row;assertSession(b);const actor=actorOf(b);
   const denied=()=>Response.json({status:'denied'});
   switch(b.p_action){
    case 'request':
     if(actor!==teacher||applicationState!=='none')return denied();
     applicationState='pending';return Response.json({status:'pending',id:application});
    case 'my_status':
     if(actor!==teacher||applicationState==='none')return Response.json({status:'none'});
     return Response.json({status:applicationState,id:application,teacherStatus:applicationState==='approved'?'active':null});
    case 'applications':
     if(actor!==owner||!proof)return denied();
     return Response.json({status:'ok',items:applicationState==='pending'?[{id:application,applicant_id:teacher,display_name:'Synthetic teacher',requested_at:stamp}]:[]});
    case 'decide':
     if(actor!==owner||!proof||b.p_entity_id!==application||applicationState!=='pending'||b.p_value!=='approved')return denied();
     applicationState='approved';return Response.json({status:'approved'});
    case 'search_teachers':
     if(actor!==owner||!created||b.p_entity_id!==course)return denied();
     return Response.json({status:'ok',items:applicationState==='approved'&&membership==='none'?[{id:teacher,display_name:'Synthetic teacher'}]:[]});
    case 'invite':
     if(actor!==owner||!created||b.p_entity_id!==course||b.p_target_id!==teacher||applicationState!=='approved')return denied();
     membership='pending';return Response.json({status:'ok',id:invitation});
    case 'inbox':
     return Response.json({status:'ok',items:actor===teacher&&membership==='pending'?[{id:invitation,workspace_id:course,inviter_id:owner,title:'Lifecycle course',created_at:stamp,expires_at:expires}]:[]});
    case 'respond':
     if(actor!==teacher||b.p_entity_id!==invitation||membership!=='pending'||b.p_value!=='accepted')return denied();
     membership='accepted';return Response.json({status:'accepted'});
    case 'course_roster':
     if(actor!==owner||b.p_entity_id!==course)return denied();
     return Response.json({status:'ok',items:membership==='accepted'?[{id:invitation,invitee_id:teacher,display_name:'Synthetic teacher',status:'accepted',eligible:true,created_at:stamp,expires_at:expires,responded_at:stamp}]:[],nextCursor:null});
    case 'end':
     if(actor!==owner||b.p_entity_id!==invitation||membership!=='accepted')return denied();
     membership='revoked';return Response.json({status:'revoked'});
    default:throw Error('Unexpected teacher operation');
   }
  },
  'POST /rest/v1/rpc/review_worker_staff_access':call=>{
   const b=call.body as Row;assertSession(b);const actor=actorOf(b),action=b.p_action;
   if(action==='staff')return Response.json(actor===owner||actor===teacher&&applicationState==='approved');
   expect(b.p_workspace_id).toBe(course);
   return Response.json(created&&(actor===owner||actor===teacher&&membership==='accepted'&&applicationState==='approved'&&['read','edit','grade','enrollments'].includes(String(action))));
  },
  'POST /rest/v1/rpc/create_workspace':()=>{expect(created).toBe(false);created=true;return Response.json([row(owner)]);},
  'POST /rest/v1/rpc/list_workspaces':call=>{const a=actorOf(call.body as Row);return Response.json(created&&permissions(a).length?[row(a)]:[]);},
  'POST /rest/v1/rpc/get_workspace':call=>Response.json([row(actorOf(call.body as Row))]),
  'POST /rest/v1/rpc/apply_draft_changes':()=>{version++;return Response.json([{draft_revision:version,updated_at:stamp,id_map:{}}]);},
  'POST /rest/v1/rpc/get_workspace_gradebook':()=>Response.json({workspaceId:course,students:[],problemStats:[]}),
  'POST /rest/v1/rpc/list_publication_snapshots':()=>Response.json([]),
 });
 const f=await makeTestApp({fetch:db.fetch,liveSession:{isLive:async({actorId})=>actorId!==teacher||teacherLive}},undefined,o=>{
  const app=createApp(o,createWorkspaceRoutes(true),{grading:createGradingRoutes(true),publication:createPublicationRoutes(true)});
  app.route('/',createMultiTeacherReviewRoutes({enabled:true,secretHex:'01'.repeat(32),send:async input=>{expect(input.recipient).toBe('admin@example.invalid');code=input.code;mailCount++;return true;}}));
  return app;
 });
 const now=nowSeconds();
 const token=async(sub:string,session_id:string)=>f.signer.sign(validClaims({sub,session_id,iat:now,is_anonymous:false,amr:[{method:'password',timestamp:now-1}]}));
 const [a,b,c]=await Promise.all([token(owner,ownerSession),token(teacher,teacherSession),token(stranger,strangerSession)]);
 const bindings={...env,PRIVATE_CLASSROOM_OWNER_ID:owner} as Env;
 const request=(jwt:string,path:string,method='GET',body?:unknown,headers:Record<string,string>={})=>{
  const json=body===undefined?undefined:JSON.stringify(body);
  return f.request(path,{method,headers:{...bearer(jwt),...headers,...(json===undefined?{}:{'Content-Type':'application/json','Content-Length':String(new TextEncoder().encode(json).byteLength)})},...(json===undefined?{}:{body:json})},bindings);
 };
 const count=(rpc:string)=>db.callsTo('POST','/rest/v1/rpc/'+rpc).length;
 const expectStatus=async(jwt:string,path:string,status:number,method='GET',body?:unknown,headers:Record<string,string>={})=>{
  const r=await request(jwt,path,method,body,headers);expect(r.status,method+' '+path).toBe(status);return r;
 };
 const decision=prefix+'/admin/applications/'+application+'/decision';
 await expectStatus(b,root,403);
 await expectStatus(b,prefix+'/application',200,'POST',{});
 await expectStatus(a,decision,403,'POST',{decision:'approved'});
 await expectStatus(c,prefix+'/admin/email/issue',403,'POST',{});
 const issued=await expectStatus(a,prefix+'/admin/email/issue',200,'POST',{});
 expect(await issued.json()).toEqual({data:{challengeId:challenge,expiresAtMs:expect.any(Number)}});
 expect(mailCount).toBe(1);
 const wrong=code==='000000'?'000001':'000000';
 expect(await (await expectStatus(a,prefix+'/admin/email/verify',200,'POST',{challengeId:challenge,code:wrong})).json()).toEqual({data:{verified:false}});
 await expectStatus(a,decision,403,'POST',{decision:'approved'});
 expect(await (await expectStatus(a,prefix+'/admin/email/verify',200,'POST',{challengeId:challenge,code})).json()).toEqual({data:{verified:true}});
 expect(await (await expectStatus(a,prefix+'/admin/applications',200)).json()).toEqual({data:{status:'ok',items:[{id:application,applicantId:teacher,displayName:'Synthetic teacher',requestedAt:stamp}]}});
 await expectStatus(a,decision,200,'POST',{decision:'approved'});
 expect(await (await expectStatus(b,prefix+'/application',200)).json()).toEqual({data:{status:'approved',id:application,teacherStatus:'active'}});
 await expectStatus(a,root,201,'POST',{title:'Lifecycle course'},{'Idempotency-Key':crypto.randomUUID()});
 await expectStatus(b,ws,404);
 expect(await (await expectStatus(a,prefix+'/courses/'+course+'/teachers/search',200,'POST',{query:'Synthetic'})).json()).toEqual({data:{status:'ok',items:[{id:teacher,displayName:'Synthetic teacher'}]}});
 await expectStatus(a,prefix+'/courses/'+course+'/invitations',200,'POST',{teacherId:teacher});
 expect(await (await expectStatus(c,prefix+'/invitations',200)).json()).toEqual({data:{status:'ok',items:[]}});
 await expectStatus(c,prefix+'/invitations/'+invitation+'/response',403,'POST',{decision:'accepted'});
 await expectStatus(b,ws,404);
 expect(await (await expectStatus(b,prefix+'/invitations',200)).json()).toMatchObject({data:{items:[{id:invitation,workspaceId:course,inviterId:owner}]}});
 await expectStatus(b,prefix+'/invitations/'+invitation+'/response',200,'POST',{decision:'accepted'});
 expect(await (await expectStatus(b,ws,200)).json()).toMatchObject({data:{id:course,permissions:['edit','grade']}});
 await expectStatus(b,prefix+'/courses/'+course+'/teachers/list',403,'POST',{});
 expect(await (await expectStatus(a,prefix+'/courses/'+course+'/teachers/list',200,'POST',{})).json()).toMatchObject({data:{items:[{id:invitation,teacherId:teacher,status:'accepted'}]}});
 const headers={'If-Match':'"1"','Idempotency-Key':crypto.randomUUID()};
 const draft={changes:[{op:'upsert',entity:'lesson',legacyId:'l1',fields:{title:'Lesson'}}]};
 await expectStatus(b,ws+'/draft',200,'PATCH',draft,headers);
 expect((await expectStatus(b,ws+'/draft',200,'PATCH',draft,headers)).headers.get('Idempotent-Replayed')).toBe('true');
 await expectStatus(b,ws+'/gradebook',200);
 await expectStatus(b,ws+'/snapshots',200);
 await expectStatus(b,ws+':clone',404,'POST',{}, {'Idempotency-Key':crypto.randomUUID()});
 await expectStatus(b,ws,404,'DELETE');
 await expectStatus(a,prefix+'/invitations/'+invitation,200,'DELETE');
 expect(await (await expectStatus(b,root,200)).json()).toMatchObject({data:[]});
 for(const path of [ws,ws+'/gradebook',ws+'/snapshots'])await expectStatus(b,path,404);
 await expectStatus(b,ws+'/draft',404,'PATCH',draft,headers);
 expect(count('apply_draft_changes')).toBe(1);
 expect(count('get_workspace_gradebook')).toBe(1);
 expect(count('list_publication_snapshots')).toBe(1);
 expect(count('clone_workspace')).toBe(0);
 expect(count('trash_workspace')).toBe(0);
 await expectStatus(a,ws,200);
 teacherLive=false;
 await expectStatus(b,root,401);
 expect(mailCount).toBe(1);
});
