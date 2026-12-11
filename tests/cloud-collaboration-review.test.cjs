'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createCollaborationReviewClient}=require('../electron/cloud/sync/collaboration-review-client.cjs');
const w='d1000000-0000-4000-8000-000000000001',t='d1000000-0000-4000-8000-000000000002',i='d1000000-0000-4000-8000-000000000003';
const invitation={id:i,workspaceId:w,inviterId:t,title:'Synthetic course',createdAt:'2026-12-11T00:00:00Z',expiresAt:'2026-12-12T00:00:00Z'};
test('review collaboration transport uses fixed routes and narrow payloads',async()=>{
 const calls=[];const data=[{status:'ok',id:i},{status:'ok',items:[{...invitation,extra:'private'}]},{status:'accepted'},{status:'revoked'}];
 const client=createCollaborationReviewClient({review:true,api:{request:async(...args)=>{calls.push(args);return {data:data.shift()};}}});
 assert.deepEqual(await client.invite({workspaceId:w,teacherId:t}),{id:i});
 assert.deepEqual(await client.inbox(),[invitation]);
 assert.deepEqual(await client.respond({invitationId:i,decision:'accepted'}),{status:'accepted'});
 assert.deepEqual(await client.end({invitationId:i}),{status:'revoked'});
 assert.deepEqual(calls.map(x=>x.slice(0,2)),[['POST','/v1/multi-teacher/courses/'+w+'/invitations'],['GET','/v1/multi-teacher/invitations'],['POST','/v1/multi-teacher/invitations/'+i+'/response'],['DELETE','/v1/multi-teacher/invitations/'+i]]);
 assert.deepEqual(calls.map(x=>x[2].body),[{teacherId:t},undefined,{decision:'accepted'},undefined]);
});
test('disabled client and invalid invitation requests never invoke API',async()=>{
 let calls=0;const api={request:async()=>{calls++;}};
 await assert.rejects(createCollaborationReviewClient({api}).inbox(),{code:'feature_disabled'});
 const client=createCollaborationReviewClient({review:true,api});
 await assert.rejects(client.invite({workspaceId:'../bad',teacherId:t}),{code:'invalid_request'});
 await assert.rejects(client.respond({invitationId:i,decision:'admin'}),{code:'invalid_request'});
 assert.equal(calls,0);
});
test('invalid response or duplicate inbox IDs fail closed',async()=>{
 for(const data of [{status:'ok',items:[invitation,invitation]},{status:'ok',items:[{...invitation,expiresAt:'bad'}]},{status:'ok',items:[{...invitation,inviterId:null}]},null]){
  const c=createCollaborationReviewClient({review:true,api:{request:async()=>({data})}});
  await assert.rejects(c.inbox(),{code:'upstream_unavailable'});
 }
 const c=createCollaborationReviewClient({review:true,api:{request:async()=>({data:{status:'expired'}})}});
 assert.deepEqual(await c.respond({invitationId:i,decision:'declined'}),{status:'expired'});
});
test('permission display fails closed for missing, contradictory or malformed scope',async()=>{
 const {collaborationCapabilities:cap,filterCollaborationScope}=await import('../src/shared/cloud-collaboration-review.mjs');
 const owner={permissions:['owner','edit','grade','clone']},shared={permissions:['edit','grade']};
 assert.equal(cap(owner).invite,true);assert.equal(cap(owner).remove,true);
 assert.equal(cap(shared).scope,'shared');assert.equal(cap(shared).grade,true);assert.equal(cap(shared).remove,false);assert.equal(cap(shared).export,false);
 for(const item of [{},{permissions:['clone','edit']},{permissions:['owner','admin']},{permissions:['owner','owner']},{permissions:'owner'}]){
  assert.equal(cap(item).scope,'unknown');assert.equal(cap(item).open,false);assert.equal(cap(item).invite,false);
 }
 assert.deepEqual(filterCollaborationScope([owner,shared,{}],'shared'),[shared]);
});

test('teacher search accepts a narrow name prefix and strips extra fields',async()=>{
 const calls=[];
 const client=createCollaborationReviewClient({review:true,api:{request:async(...args)=>{calls.push(args);return {data:{status:'ok',items:[{id:t,displayName:'가상 교사',email:'hidden@example.invalid'}]}};}}});
 assert.deepEqual(await client.searchTeachers({workspaceId:w,query:' 가상 '}),[{id:t,displayName:'가상 교사'}]);
 assert.deepEqual(calls[0].slice(0,2),['POST','/v1/multi-teacher/courses/'+w+'/teachers/search']);
 assert.deepEqual(calls[0][2].body,{query:'가상'});
 for(const query of ['x','a@b','x'.repeat(81)])await assert.rejects(client.searchTeachers({workspaceId:w,query}),{code:'invalid_request'});
 assert.equal(calls.length,1);
});

test('roster transport validates sorted cursor pages and removes private fields',async()=>{
 const calls=[];
 const rows=Array.from({length:50},(_,n)=>({id:'d2000000-0000-4000-8000-'+String(n+1).padStart(12,'0'),teacherId:'d3000000-0000-4000-8000-'+String(n+1).padStart(12,'0'),displayName:'Review Teacher',status:'pending',eligible:true,createdAt:'2026-12-01T00:00:00Z',expiresAt:'2026-12-08T00:00:00Z',respondedAt:null,email:'hidden@example.invalid'}));
 let data={status:'ok',items:rows,nextCursor:rows[49].id};
 const client=createCollaborationReviewClient({review:true,api:{request:async(...args)=>{calls.push(args);return {data};}}});
 const page=await client.courseRoster({workspaceId:w});
 assert.equal(page.items.length,50);assert.equal(page.nextCursor,rows[49].id);
 assert.equal(page.items[0].email,undefined);
 data={status:'ok',items:[],nextCursor:null};
 assert.deepEqual(await client.courseRoster({workspaceId:w,cursor:page.nextCursor}),{items:[],nextCursor:null});
 assert.deepEqual(calls[1][2].body,{cursor:page.nextCursor});
 data={status:'ok',items:[rows[0]],nextCursor:null};
 await assert.rejects(client.courseRoster({workspaceId:w,cursor:page.nextCursor}),{code:'upstream_unavailable'});
 data={status:'ok',items:[rows[0]],nextCursor:rows[0].id};
 await assert.rejects(client.courseRoster({workspaceId:w}),{code:'upstream_unavailable'});
});
