'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {allowsLocalCollaborationReview,registerLocalCollaborationReview}=require('../electron/cloud/sync/collaboration-review-bootstrap.cjs');
const {CHANNELS}=require('../electron/cloud/sync/collaboration-review-ipc.cjs');
const {guardTeacherIpc}=require('../electron/ipc-security.cjs');
const {appPageUrl}=require('../electron/app-page.cjs');
const config={source:'development',authConfigured:true,apiConfigured:true,apiBaseUrl:'http://127.0.0.1:8787',supabaseUrl:'http://localhost:54321',webAccountUrl:''};
const gate={packaged:false,role:'teacher',env:{CLASSTIME_MULTI_TEACHER_REVIEW:'1'},config};
test('local review bootstrap defaults off; requires explicit unpackaged teacher and root loopback endpoints',()=>{
 assert.equal(allowsLocalCollaborationReview(gate),true);
 for(const change of [{packaged:true},{role:'student'},{env:{}},{env:{CLASSTIME_MULTI_TEACHER_REVIEW:'true'}},
  {config:{...config,source:'installed'}},{config:{...config,invalid:true}},{config:{...config,authConfigured:false}},
  {config:{...config,apiBaseUrl:'https://api-dev.class-time.app'}},{config:{...config,supabaseUrl:'http://localhost:54321/auth/v1'}},
  {config:{...config,webAccountUrl:'https://account-dev.class-time.app'}},{config:{...config,apiBaseUrl:'http://user:pass@localhost:8787'}},
  {config:{...config,apiBaseUrl:'http://localhost:8787/?x=1'}}]){
  assert.equal(allowsLocalCollaborationReview({...gate,...change}),false);
 }
});
test('only isolated local teacher bootstrap installs managed guard and guarded IPC',async()=>{
 const handlers=new Map(),frame={url:appPageUrl('teacher')},sender={mainFrame:frame};
 const ipc=guardTeacherIpc({handle:(key,fn)=>handlers.set(key,fn)},'teacher',new Set([sender]),new Map([[sender,'teacher']]));
 let installed=0,generation=1;
 const binding={isCurrent:()=>true,getAccessToken:async()=> 'synthetic',handleUnauthorized:async()=>null};
 const services={config,api:{request:()=>assert.fail('unexpected network')},auth:{
  getAccountId:()=> 'synthetic-account',getLoginGeneration:()=>generation,captureReviewSession:()=>binding}};
 const options={...gate,ipc,services,workspaceApi:{setCloudReviewPolicy(policy){assert.equal(typeof policy.authorize,'function');installed++;}},
  userData:require('node:os').tmpdir(),fetch:()=>assert.fail('unexpected network')};
 assert.equal(registerLocalCollaborationReview(options),false);
 assert.equal(registerLocalCollaborationReview({...options,isolatedProfile:true,role:'student'}),false);
 assert.equal(handlers.size,0);assert.equal(installed,0);
 assert.equal(registerLocalCollaborationReview({...options,isolatedProfile:true}),true);
 assert.equal(installed,1);assert.deepEqual([...handlers.keys()].sort(),Object.values(CHANNELS).sort());
 assert.throws(()=>handlers.get(CHANNELS.session)({sender:{},senderFrame:{}},{loginGeneration:1}));
 const valid=await handlers.get(CHANNELS.session)({sender,senderFrame:frame},{loginGeneration:1});
 assert.equal(valid.ok,true);
 generation++;
 const stale=await handlers.get(CHANNELS.session)({sender,senderFrame:frame},{loginGeneration:1});
 assert.equal(stale.error.code,'unauthorized');
});
