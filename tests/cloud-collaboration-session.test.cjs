'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const lease='d1000000-0000-4000-8000-000000000001';
test('renderer binding never reissues an identity after account change or disposal',async()=>{
 const {bindCollaborationReview}=await import('../src/shared/cloud-collaboration-session.mjs');
 let current=true;const calls=[];
 const invoke=async(channel,payload)=>{
  calls.push([channel,payload]);
  return channel.endsWith('-session')?{ok:true,reviewSessionId:lease}:{ok:true,items:[]};
 };
 assert.equal(await bindCollaborationReview({invoke,isCurrent:()=>true}),null);
 const port=await bindCollaborationReview({review:true,loginGeneration:1,invoke,isCurrent:()=>current});
 assert.ok(port.isCurrent());
 assert.deepEqual(await port.invoke('cloud:workspace-collaboration-inbox',{}),{ok:true,items:[]});
 assert.deepEqual(calls[1][1],{reviewSessionId:lease});
 current=false;
 assert.equal((await port.invoke('cloud:workspace-collaboration-inbox')).error.code,'sync_cancelled');
 port.dispose();current=true;
 assert.equal((await port.invoke('cloud:workspace-collaboration-inbox')).error.code,'sync_cancelled');
 assert.equal(calls.length,2);
});
test('renderer rejects stale lease acquisition and delayed operation results',async()=>{
 const {bindCollaborationReview}=await import('../src/shared/cloud-collaboration-session.mjs');
 let resolve;let current=true;
 const pending=new Promise(r=>{resolve=r;});
 const creating=bindCollaborationReview({review:true,loginGeneration:1,isCurrent:()=>current,invoke:()=>pending});
 current=false;resolve({ok:true,reviewSessionId:lease});
 assert.equal(await creating,null);
 current=true;let release;
 const wait=new Promise(r=>{release=r;});
 const port=await bindCollaborationReview({review:true,loginGeneration:1,isCurrent:()=>current,invoke:channel=>channel.endsWith('-session')?Promise.resolve({ok:true,reviewSessionId:lease}):wait});
 const request=port.invoke('cloud:workspace-collaboration-inbox');
 port.dispose();release({ok:true,items:[{title:'Private previous course'}]});
 const result=await request;
 assert.equal(result.error.code,'sync_cancelled');assert.equal(result.items,undefined);
});
