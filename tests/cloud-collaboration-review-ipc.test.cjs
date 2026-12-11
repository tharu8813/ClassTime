'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {CHANNELS,registerCollaborationReviewHandlers}=require('../electron/cloud/sync/collaboration-review-ipc.cjs');
const {guardTeacherIpc,teacherChannel}=require('../electron/ipc-security.cjs');
const {appPageUrl}=require('../electron/app-page.cjs');
const w='d1000000-0000-4000-8000-000000000001',t='d1000000-0000-4000-8000-000000000002',i='d1000000-0000-4000-8000-000000000003';
function fixture(client){
 const handlers=new Map(),frame={url:appPageUrl('teacher')},sender={mainFrame:frame};
 const trusted=new Set([sender]),pages=new Map([[sender,'teacher']]);
 const ipc=guardTeacherIpc({handle:(name,fn)=>handlers.set(name,fn)},'teacher',trusted,pages);
 let session={client},generation=1;
 const port={capture:g=>g===generation?session:null,isCurrent:s=>s===session};
 let reviewSessionId;
 const raw=(name,payload)=>handlers.get(name)({sender,senderFrame:frame},payload);
 return {ipc,handlers,port,raw,async bind(){const r=await raw(CHANNELS.session,{loginGeneration:generation});reviewSessionId=r.reviewSessionId;return r;},invoke:(name,payload)=>raw(name,{...payload,reviewSessionId}),switchSession:()=>{generation++;session={client};}};
}
test('review collaboration IPC remains unregistered by default and uses teacher-only prefix',()=>{
 const f=fixture({});
 assert.equal(registerCollaborationReviewHandlers(f.ipc,{sessionPort:f.port}),false);
 assert.equal(f.handlers.size,0);
 for(const channel of Object.values(CHANNELS))assert.equal(teacherChannel(channel,'student'),true);
 assert.equal(registerCollaborationReviewHandlers(f.ipc,{review:true,sessionPort:f.port}),true);
 assert.equal(f.handlers.size,7);
 assert.throws(()=>f.handlers.get(CHANNELS.inbox)({sender:{},senderFrame:{}},{}));
});
test('review IPC validates exact payload and delegates narrow operations',async()=>{
 const calls=[];
 const f=fixture({invite:async p=>{calls.push(p);return {id:i};},inbox:async()=>[],respond:async p=>({status:p.decision}),end:async()=>({status:'revoked'})});
 registerCollaborationReviewHandlers(f.ipc,{review:true,sessionPort:f.port});
 assert.equal((await f.bind()).ok,true);
 assert.equal((await f.invoke(CHANNELS.invite,{workspaceId:w,teacherId:t,actorId:t})).error.code,'invalid_request');
 assert.equal((await f.invoke(CHANNELS.invite,{workspaceId:'bad',teacherId:t})).error.code,'invalid_request');
 assert.deepEqual(await f.invoke(CHANNELS.invite,{workspaceId:w,teacherId:t}),{ok:true,invitation:{id:i}});
 assert.deepEqual(calls,[{workspaceId:w,teacherId:t}]);
 assert.deepEqual(await f.invoke(CHANNELS.inbox,{}),{ok:true,items:[]});
 assert.deepEqual(await f.invoke(CHANNELS.respond,{invitationId:i,decision:'accepted'}),{ok:true,status:'accepted'});
 assert.deepEqual(await f.invoke(CHANNELS.end,{invitationId:i}),{ok:true,status:'revoked'});
});
test('account transition discards pending results and blocks concurrent operations',async()=>{
 let resolve;const pending=new Promise(r=>{resolve=r;});
 const f=fixture({inbox:()=>pending});
 registerCollaborationReviewHandlers(f.ipc,{review:true,sessionPort:f.port});
 assert.equal((await f.bind()).ok,true);
 const first=f.invoke(CHANNELS.inbox,{});
 assert.equal((await f.invoke(CHANNELS.inbox,{})).error.code,'busy');
 f.switchSession();resolve([{id:i,title:'Old account private title'}]);
 const result=await first;
 assert.equal(result.error.code,'sync_cancelled');assert.equal(result.items,undefined);
});

test('roster and search IPC are exact-payload session-bound operations',async()=>{
 const calls=[];
 const f=fixture({courseRoster:async p=>{calls.push(p);return {items:[],nextCursor:null};},searchTeachers:async p=>{calls.push(p);return [];}});
 registerCollaborationReviewHandlers(f.ipc,{review:true,sessionPort:f.port});
 assert.equal((await f.bind()).ok,true);
 assert.equal((await f.invoke(CHANNELS.roster,{workspaceId:w,cursor:'bad'})).error.code,'invalid_request');
 assert.equal((await f.invoke(CHANNELS.search,{workspaceId:w,query:'a@b'})).error.code,'invalid_request');
 assert.equal((await f.invoke(CHANNELS.search,{workspaceId:w,query:'Review',actorId:t})).error.code,'invalid_request');
 assert.deepEqual(await f.invoke(CHANNELS.roster,{workspaceId:w,cursor:null}),{ok:true,items:[],nextCursor:null});
 assert.deepEqual(await f.invoke(CHANNELS.search,{workspaceId:w,query:' Review '}),{ok:true,items:[]});
 assert.deepEqual(calls,[{workspaceId:w,cursor:null},{workspaceId:w,query:'Review'}]);
});

test('old renderer lease cannot execute a new account action, even after a new lease is issued',async()=>{
 let writes=0;
 const f=fixture({invite:async()=>{writes++;return {id:i};}});
 registerCollaborationReviewHandlers(f.ipc,{review:true,sessionPort:f.port});
 const first=await f.bind();
 assert.equal(first.ok,true);
 f.switchSession();
 assert.equal((await f.invoke(CHANNELS.invite,{workspaceId:w,teacherId:t})).error.code,'sync_cancelled');
 const second=await f.bind();
 assert.notEqual(first.reviewSessionId,second.reviewSessionId);
 assert.equal((await f.raw(CHANNELS.invite,{workspaceId:w,teacherId:t,reviewSessionId:first.reviewSessionId})).error.code,'sync_cancelled');
 assert.equal((await f.raw(CHANNELS.invite,{workspaceId:w,teacherId:t})).error.code,'invalid_request');
 assert.equal(writes,0);
 assert.equal((await f.invoke(CHANNELS.invite,{workspaceId:w,teacherId:t})).ok,true);
 assert.equal(writes,1);
});

test('lease acquisition refuses obsolete manager login generation before binding current account',async()=>{
 const f=fixture({});
 registerCollaborationReviewHandlers(f.ipc,{review:true,sessionPort:f.port});
 assert.equal((await f.raw(CHANNELS.session,{})).error.code,'invalid_request');
 assert.equal((await f.raw(CHANNELS.session,{loginGeneration:1})).ok,true);
 f.switchSession();
 assert.equal((await f.raw(CHANNELS.session,{loginGeneration:1})).error.code,'unauthorized');
 assert.equal((await f.raw(CHANNELS.session,{loginGeneration:2})).ok,true);
});
