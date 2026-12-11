'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createApiClient}=require('../electron/cloud/api-client.cjs');
const base='http://127.0.0.1:8787';
const upload='/v1/storage/uploads/synthetic';
const download='/v1/storage/objects/synthetic';
const payload=Buffer.from('synthetic code');
test('binary transfers do not dispatch after a login transition during token acquisition',async()=>{
 let generation=1,calls=0;
 const auth={getLoginGeneration:()=>generation,getAccessToken:async()=>{generation++;return 'next-token';}};
 const api=createApiClient({baseUrl:base,auth,fetch:async()=>{calls++;throw Error('unexpected fetch');}});
 await assert.rejects(api.uploadBinary(upload,payload),{code:'sync_cancelled'});
 await assert.rejects(api.downloadBinary(download),{code:'sync_cancelled'});
 assert.equal(calls,0);
});
test('binary retries cannot upload or download under the next login',async()=>{
 for(const operation of ['upload','download']){
  let generation=1,calls=0;
  const auth={getLoginGeneration:()=>generation,getAccessToken:async()=> 'synthetic-token'};
  const api=createApiClient({baseUrl:base,auth,fetch:async()=>{calls++;return new Response('{}',{status:503});},sleep:async()=>{generation++;}});
  await assert.rejects(operation==='upload'?api.uploadBinary(upload,payload):api.downloadBinary(download),{code:'sync_cancelled'});
  assert.equal(calls,1);
 }
});
test('late upload result is discarded and never reports successful progress after account switch',async()=>{
 let generation=1,release,entered;
 const pending=new Promise(r=>{release=r;}),started=new Promise(r=>{entered=r;});
 const progress=[];
 const api=createApiClient({baseUrl:base,auth:{getLoginGeneration:()=>generation,getAccessToken:async()=> 'synthetic-token'},fetch:async()=>{entered();return pending;}});
 const task=api.uploadBinary(upload,payload,{onProgress:p=>progress.push(p.loaded)});
 await started;generation++;release(new Response('{"data":{"ok":true}}'));
 await assert.rejects(task,{code:'sync_cancelled'});
 assert.deepEqual(progress,[0]);
});
test('download stream cancels on login transition and never returns prior account bytes',async()=>{
 let generation=1,canceled=false;
 const progress=[];
 const api=createApiClient({baseUrl:base,auth:{getLoginGeneration:()=>generation,getAccessToken:async()=> 'synthetic-token'},
  fetch:async()=>new Response(new ReadableStream({start(c){c.enqueue(new Uint8Array([1,2,3]));},cancel(){canceled=true;}}))});
 await assert.rejects(api.downloadBinary(download,{onProgress:p=>{progress.push(p.loaded);generation++;}}),{code:'sync_cancelled'});
 assert.deepEqual(progress,[3]);
 assert.equal(canceled,true);
});
test('binary authorization revocation preserves existing terminal error code',async()=>{
 for(const operation of ['upload','download']){
  let generation=1,signedIn=true,calls=0;
  const auth={getLoginGeneration:()=>generation,getAccessToken:async()=> 'synthetic-token',
    publicState:()=>({signedIn,reason:signedIn?null:{code:'session_revoked'}}),
    handleUnauthorized:async()=>{signedIn=false;generation++;return null;}};
  const api=createApiClient({baseUrl:base,auth,fetch:async()=>{calls++;return new Response('{"error":{"code":"session_revoked"}}',{status:401});}});
  await assert.rejects(operation==='upload'?api.uploadBinary(upload,payload):api.downloadBinary(download),{code:'session_revoked'});
  assert.equal(calls,1);
 }
});
