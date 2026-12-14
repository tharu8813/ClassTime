'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createWorkspace}=require('../core/workspace.cjs');
const {WorkspaceStore}=require('../core/workspace-store.cjs');
const {CloudError}=require('../electron/cloud/errors.cjs');
const {accountIdHash}=require('../electron/cloud/sync/cache.cjs');
const {createManagedFileReviewPolicy}=require('../electron/cloud/sync/managed-file-review-policy.cjs');
const {registerWorkspaceHandlers}=require('../electron/workspace-ipc.cjs');
const id='d1000000-0000-4000-8000-000000000001';
function fixture(t){
 const userData=fs.mkdtempSync(path.join(os.tmpdir(),'ct-managed-review-'));
 const hash=accountIdHash('teacher-a');
 const managed=path.join(userData,'cloud-workspaces',hash,id+'.classworkspace');
 const local=path.join(userData,'local.classworkspace');
 const copied=path.join(userData,'linked-copy.classworkspace');
 function write(file,link){
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const store=new WorkspaceStore(file,{create:true});
  try{
   const saved=store.save(createWorkspace(link?'Private shared course':'Local course'),0,'create');
   if(link)store.setCloudLink({cloudWorkspaceId:id,accountIdHash:hash,lastSyncedRevision:1,
    lastSyncedDigest:store.db.prepare('SELECT digest FROM revisions WHERE revision=?').get(saved.revision).digest,lastSyncedAt:new Date().toISOString()});
  }finally{store.close();}
 }
 write(managed,true);write(local,false);write(copied,true);
 let account='teacher-a',generation=1,denied=null,handler=null,calls=0,clock=1000,permissions=['edit','grade'];
 const auth={getAccountId:()=>account,getLoginGeneration:()=>generation};
 const api={request:async(method,url)=>{
  calls++;
  if(handler)return handler();
  if(denied)throw new CloudError(denied);
  assert.equal(method,'GET');assert.equal(url,'/v1/workspaces/'+id);
  return {data:{id,draftRevision:1,permissions,deletedAt:null}};
 }};
 const policy=createManagedFileReviewPolicy({review:true,userData,auth,api,now:()=>clock});
 const handles=new Map();
 const recent=[{id:'managed',path:managed,title:'Private shared course'},{id:'local',path:local,title:'Local course'},{id:'copy',path:copied,title:'Private copy'}];
 fs.writeFileSync(path.join(userData,'recent-workspaces.json'),JSON.stringify(recent));
 let selected=managed;
 const workspace=registerWorkspaceHandlers({handle:(name,fn)=>handles.set(name,fn)},{showOpenDialog:async()=>({canceled:false,filePaths:[selected]})},undefined,userData);
 workspace.setCloudReviewPolicy(policy);
 t.after(()=>{workspace.close();fs.rmSync(userData,{recursive:true,force:true});});
 return {managed,local,copied,policy,workspace,invoke:(name,payload)=>handles.get(name)({},payload),select:v=>{selected=v;},
  switchAccount:v=>{account=v;generation++;},deny:v=>{denied=v;},setHandler:v=>{handler=v;},calls:()=>calls,advance:ms=>{clock+=ms;},setPermissions:v=>{permissions=v;}};
}
test('review recent list hides managed and linked files even when account is authorized; local file remains available',async t=>{
 const f=fixture(t);
 assert.equal(createManagedFileReviewPolicy({}),null);
 assert.deepEqual(f.invoke('workspace:recent').map(r=>r.id),['local']);
 await assert.rejects(f.invoke('workspace:open-recent',{id:'managed'}));
 assert.equal(f.calls(),0);
 assert.equal((await f.invoke('workspace:open')).workspace.title,'Private shared course');
 assert.deepEqual(f.invoke('workspace:recent').map(r=>r.id),['local']);
 f.switchAccount('teacher-b');
 assert.throws(()=>f.workspace.getFilename(),{code:'sync_cancelled'});
 await assert.rejects(f.workspace.openPath(f.managed),{code:'account_mismatch'});
 await assert.rejects(f.workspace.openPath(f.copied),{code:'account_mismatch'});
 f.select(f.local);
 assert.equal((await f.invoke('workspace:open')).workspace.title,'Local course');
});
test('server revocation or offline blocks direct and linked-copy opens without deleting files',async t=>{
 const f=fixture(t);
 const before=fs.readFileSync(f.managed);
 for(const code of ['forbidden','not_found','network_unavailable']){
  f.deny(code);
  await assert.rejects(f.workspace.openPath(f.managed),{code});
  await assert.rejects(f.workspace.openPath(f.copied),{code});
 }
 assert.deepEqual(fs.readFileSync(f.managed),before);
});
test('old login cannot finish direct managed-file opening after new login',async t=>{
 const f=fixture(t);
 let entered,release;
 const ready=new Promise(r=>{entered=r;});
 f.setHandler(()=>{entered();return new Promise(r=>{release=r;});});
 const opening=f.workspace.openPath(f.managed);
 await ready;
 f.switchAccount('teacher-a');
 release({data:{id}});
 await assert.rejects(opening,{code:'sync_cancelled'});
 assert.equal(f.workspace.hasOpenWorkspace(),false);
});


test('active managed editor loses access when edit permission is withdrawn and old saves cannot target another file',async t=>{
 const f=fixture(t),events=[];
 f.workspace.setOnReviewInvalidated(e=>events.push(e));
 const opened=await f.workspace.openPath(f.managed);
 const access=opened.reviewAccess;
 assert.ok(access.id);
 const changed={...opened.workspace,title:'Saved before revocation'};
 const saved=f.invoke('workspace:save',{workspace:changed,revision:opened.revision,reviewAccessId:access.id});
 assert.equal(saved.workspace.title,changed.title);
 const before=fs.readFileSync(f.managed);
 f.setPermissions(['grade']);
 assert.equal(await f.workspace.revalidateActiveCloudAccess(),false);
 assert.equal(f.workspace.hasOpenWorkspace(),false);
 assert.deepEqual(events,[{reviewAccessId:access.id,code:'forbidden'}]);
 assert.deepEqual(fs.readFileSync(f.managed),before);
 await assert.rejects(f.workspace.openPath(f.managed),{code:'forbidden'});
 const local=await f.workspace.openPath(f.local);
 assert.throws(()=>f.invoke('workspace:save',{workspace:changed,revision:local.revision,reviewAccessId:access.id}),{code:'sync_cancelled'});
 assert.equal(f.invoke('workspace:history').length,1);
});

test('expired verification closes active access even when revalidation is still pending; late result cannot close a new local file',async t=>{
 const f=fixture(t),events=[];
 f.workspace.setOnReviewInvalidated(e=>events.push(e));
 const opened=await f.workspace.openPath(f.managed);
 let entered,release;
 const ready=new Promise(r=>{entered=r;});
 f.setHandler(()=>{entered();return new Promise(r=>{release=r;});});
 const checking=f.workspace.revalidateActiveCloudAccess();
 await ready;f.advance(20000);
 assert.equal(await f.workspace.revalidateActiveCloudAccess(),false);
 assert.equal(f.workspace.hasOpenWorkspace(),false);
 assert.equal(events[0].reviewAccessId,opened.reviewAccess.id);
 await f.workspace.openPath(f.local);
 release({data:{id,permissions:['edit','grade']}});
 assert.equal(await checking,false);
 assert.equal(f.workspace.getFilename(),fs.realpathSync.native(f.local));
 assert.equal(events.length,1);
});

test('disconnect and same-account relogin immediately invalidate active editor, preserving ordinary local access',async t=>{
 const f=fixture(t),events=[];
 f.workspace.setOnReviewInvalidated(e=>events.push(e));
 const first=await f.workspace.openPath(f.managed);
 assert.equal(f.workspace.checkActiveCloudAccess({offline:true}),false);
 assert.equal(events[0].reviewAccessId,first.reviewAccess.id);
 const second=await f.workspace.openPath(f.managed);
 f.switchAccount('teacher-a');
 assert.equal(f.workspace.checkActiveCloudAccess(),false);
 assert.equal(events[1].reviewAccessId,second.reviewAccess.id);
 await f.workspace.openPath(f.local);
 assert.equal(f.workspace.checkActiveCloudAccess({offline:true}),true);
 assert.equal(f.workspace.hasOpenWorkspace(),true);
});


test('review local portable actions reject linked sources before opening dialogs or creating copies',async t=>{
 const f=fixture(t);
 const opened=await f.workspace.openPath(f.managed);
 const before=fs.readFileSync(f.managed);
 for(const channel of ['workspace:backup','workspace:backup-incremental','workspace:backup-encrypted','workspace:clone']){
  await assert.rejects(f.invoke(channel,{workspaceId:opened.workspace.id,revision:opened.revision}),{code:'forbidden'});
 }
 assert.throws(()=>f.invoke('workspace:restore',{workspaceId:opened.workspace.id,targetRevision:1,revision:opened.revision}),{code:'forbidden'});
 assert.throws(()=>f.workspace.assertStandaloneSource(f.copied),{code:'forbidden'});
 assert.equal(f.workspace.assertStandaloneSource(f.local),fs.realpathSync.native(f.local));
 assert.deepEqual(fs.readFileSync(f.managed),before);
 await f.workspace.openPath(f.local);
 for(const channel of ['workspace:incremental-list','workspace:restore-incremental','workspace:inspect-encrypted','workspace:restore-encrypted','workspace:scratch-list','workspace:scratch-open']){
  await assert.rejects(f.invoke(channel,{}),{code:'feature_disabled'});
 }
});

test('review locked-file recovery refuses cloud-linked source before inspecting or copying it',async t=>{
 const f=fixture(t);
 f.select(f.copied);
 await assert.rejects(f.invoke('workspace:recover-locked'),{code:'forbidden'});
 assert.equal(f.workspace.hasOpenWorkspace(),false);
});
