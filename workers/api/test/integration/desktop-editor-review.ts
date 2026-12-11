import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';

type Account = { id:string; email:string; password:string };
type Options = {
 base:string; publishable:string; owner:Account; teacher:Account; unapproved:Account;
 dispatch:(path:string,init:RequestInit)=>Promise<Response>;
};
type Result = {
 profileStatus?:string;
 ok?:boolean; rejected?:boolean; status?:string; error?:{code:string};
 account?:{signedIn:boolean; roles:string[]}; roles?:string[]; loginGeneration?:number; reviewSessionId?:string;
 items?:Array<{id:string;permissions?:string[]}>; invitation?:{id:string};
 cloud?:{workspaceId:string}; workspace?:{settings:Record<string,unknown>;[key:string]:unknown};
 revision?:number; reviewAccess?:{id:string};
};
type Message = { id?:number; value?:Result; ready?:unknown; error?:string };

const root=fileURLToPath(new URL('../../../../',import.meta.url).href);
const runtime=resolve(root,'node_modules/electron/dist/electron');
const driver=resolve(root,'scripts/review-desktop-editor.cjs');
const uuid='[0-9a-f-]{36}';
const workspacePath=new RegExp('^/v1/workspaces/'+uuid+'(?:/draft|/gradebook|:clone)?$');
const collaborationPath=new RegExp('^/v1/multi-teacher/(?:invitations(?:/'+uuid+'(?:/response)?)?|courses/'+uuid+'/(?:invitations|teachers/(?:search|list)))$');
const sleep=(ms:number)=>new Promise<void>(done=>setTimeout(done,ms));

async function launchDesktop(origin:string,publishable:string,role:'teacher'|'student'){
 const profile=await mkdtemp(resolve(tmpdir(),'classtime-editor-ci-'));
 // Use a normal unpackaged Electron app entry with the actual package
 // version, so ClassTime-Client passes the real minimum version middleware.
 const appPackage=JSON.parse(await readFile(resolve(root,'package.json'),'utf8')) as {version:string};
 await writeFile(resolve(profile,'package.json'),JSON.stringify({name:'classtime-review',version:appPackage.version,main:'main.cjs'}));
 await writeFile(resolve(profile,'main.cjs'),'require('+JSON.stringify(driver)+');');
 const child=spawn('xvfb-run',['-a',runtime,'--no-sandbox',profile,'--'+role],{
  cwd:root,detached:true,stdio:['pipe','pipe','pipe'],
  // The app receives development endpoints and a public key only.
  env:{PATH:process.env.PATH,HOME:profile,TMPDIR:profile,LANG:'C.UTF-8',
   GITHUB_ACTIONS:'true',CLASSTIME_EDITOR_REVIEW:'1',CLASSTIME_EDITOR_REVIEW_PROFILE:profile,
   CLASSTIME_MULTI_TEACHER_REVIEW:'1',CLASSTIME_API_URL:origin,CLASSTIME_SUPABASE_URL:origin,
   CLASSTIME_ACCOUNT_WEB_URL:origin,CLASSTIME_SUPABASE_PUBLISHABLE_KEY:publishable} as unknown as NodeJS.ProcessEnv
 });
 let ended=false,failed=false,sequence=0;
 let ready:unknown;
 const replies=new Map<number,Result|undefined>();
 createInterface({input:child.stdout!}).on('line',line=>{
  if(!line.startsWith('DESKTOP_REVIEW '))return;
  try{
   const message=JSON.parse(line.slice('DESKTOP_REVIEW '.length)) as Message;
   if(message.error)failed=true;
   else if(message.ready)ready=message.ready;
   else if(typeof message.id==='number')replies.set(message.id,message.value);
  }catch{failed=true;}
 });
 child.stderr?.resume();
 child.stdin?.on('error',()=>{failed=true;});
 child.on('error',()=>{failed=true;});
 child.on('close',()=>{ended=true;});
 async function wait(check:()=>boolean,stage:string){
  for(let attempt=0;attempt<150;attempt++){
   if(check())return;
   if(ended||failed)break;
   await sleep(100);
  }
  throw Error('Desktop '+role+' review did not complete '+stage);
 }
 async function dispose(){
  if(!ended&&child.pid){try{process.kill(-child.pid,'SIGTERM');}catch{/* already exited */}}
  for(let attempt=0;!ended&&attempt<30;attempt++)await sleep(100);
  await rm(profile,{recursive:true,force:true,maxRetries:3});
 }
 try{
  await wait(()=>Boolean(ready),'startup');
  expect(ready).toEqual({role,version:appPackage.version,review:role==='teacher',isolated:true,rendered:true});
  return {
   async invoke(channel:string,payload?:unknown){
    const id=++sequence;
    child.stdin?.write(JSON.stringify({id,channel,payload})+'\n');
    await wait(()=>replies.has(id),channel);
    const result=replies.get(id);
    replies.delete(id);
    return result as Result;
   },
   dispose
  };
 }catch(error){await dispose();throw error;}
}

export async function exerciseDesktopReview(options:Options){
 if(process.env.GITHUB_ACTIONS!=='true'||process.env.CLASSTIME_EDITOR_REVIEW!=='1'||
    !/^http:\/\/127\.0\.0\.1:\d+$/.test(options.base))throw Error('Invalid disposable desktop environment');
 let origin='',offline=false;
 const server=createServer(async(req,res)=>{
  try{
   const url=new URL(req.url??'/',origin),method=req.method??'GET';
   if(url.origin!==origin||url.username||url.password){res.writeHead(404).end();return;}
   const auth=method==='POST'&&url.pathname==='/auth/v1/token'&&url.search==='?grant_type=password'||
    method==='POST'&&url.pathname==='/auth/v1/logout'&&url.search==='?scope=local'||
    method==='GET'&&url.pathname==='/auth/v1/user'&&!url.search;
   const api=['GET','POST','PATCH','DELETE'].includes(method)&&(
    (!url.search&&(['/v1/me','/v1/me/entitlements','/v1/client-compat','/v1/service-status','/v1/health'].includes(url.pathname)||
    workspacePath.test(url.pathname)||collaborationPath.test(url.pathname)))||
    (url.pathname==='/v1/workspaces'&&[...url.searchParams.keys()].every(key=>['limit','cursor'].includes(key))));
   if(!auth&&!api){res.writeHead(404).end();return;}
   if(offline&&api){req.socket.destroy();return;}
   const headers=new Headers();
   for(const name of ['authorization','apikey','content-type','accept','if-match','if-none-match','idempotency-key','classtime-client','x-request-id']){
    const value=req.headers[name];if(typeof value==='string')headers.set(name,value);
   }
   if(auth&&headers.get('apikey')!==options.publishable){res.writeHead(403).end();return;}
   const parts:Buffer[]=[];let size=0;
   for await(const part of req){
    const bytes=Buffer.from(part);size+=bytes.length;
    if(size>262144){res.writeHead(413).end();return;}
    parts.push(bytes);
   }
   const body=Buffer.concat(parts).toString('utf8');
   if(method==='POST'||method==='PATCH')headers.set('Content-Length',String(Buffer.byteLength(body)));
   const init:RequestInit={method,headers,...(body?{body}:{})};
   const path=url.pathname+url.search;
   const response=auth?await fetch(options.base+path,{...init,redirect:'error',signal:AbortSignal.timeout(10000)}):
    await options.dispatch(path,init);
   for(const name of ['content-type','etag','cache-control']){
    const value=response.headers.get(name);if(value)res.setHeader(name,value);
   }
   res.writeHead(response.status).end(Buffer.from(await response.arrayBuffer()));
  }catch{if(!res.headersSent)res.writeHead(502);res.end();}
 });
 const apps:Array<Awaited<ReturnType<typeof launchDesktop>>>=[];
 try{
  await new Promise<void>((done,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',done);});
  const address=server.address();
  if(!address||typeof address==='string')throw Error('Desktop fixture listener missing');
  origin='http://127.0.0.1:'+address.port;
  const launch=async(role:'teacher'|'student')=>{
   const app=await launchDesktop(origin,options.publishable,role);
   apps.push(app);
   return app.invoke;
  };
  const owner=await launch('teacher'), teacher=await launch('teacher'), student=await launch('student');
  async function login(invoke:typeof owner,{email,password}:Account,role:string){
   const result=await invoke('cloud:auth-sign-in',{email,password});
   expect(result.account?.signedIn,'desktop sign in').toBe(true);
   let profileStatus='pending';
   for(let attempt=0;attempt<60;attempt++){
    const state=await invoke('cloud:auth-state');
    profileStatus=state.profileStatus??'pending';
    if(state.roles?.includes(role))return;
    if(['error','unavailable','offline','loaded'].includes(profileStatus))break;
    await sleep(100);
   }
   throw Error('Desktop profile role did not load: '+role+' ('+profileStatus+')');
  }
  async function lease(invoke:typeof owner){
   const {loginGeneration}=await invoke('cloud:auth-state');
   const result=await invoke('cloud:workspace-collaboration-session',{loginGeneration});
   expect(result.ok,'collaboration lease').toBe(true);
   return result.reviewSessionId!;
  }
  await login(student,options.unapproved,'student');
  expect((await student('cloud:workspace-list')).rejected).toBe(true);
  await login(teacher,options.unapproved,'student');
  expect((await teacher('cloud:workspace-list')).ok).toBe(false);
  await teacher('cloud:auth-sign-out');
  await login(teacher,options.teacher,'teacher');
  await login(owner,options.owner,'teacher');
  // Exercise the interrupted transport before opening a managed workspace.
  // The main process may close any already active editor on disconnect.
  offline=true;
  expect((await teacher('cloud:workspace-list')).ok,'no cached list on disconnect').toBe(false);
  offline=false;
  expect((await teacher('cloud:workspace-list')).ok,'list recovers when the transport returns').toBe(true);
  const workspace=await owner('cloud:workspace-create',{title:'Desktop review class'});
  expect(workspace.ok,'owner creates the class in Editor').toBe(true);
  const workspaceId=workspace.cloud!.workspaceId;
  const ownerLease=await lease(owner), teacherLease=await lease(teacher);
  expect((await teacher('cloud:workspace-open',{workspaceId})).ok).toBe(false);

  const found=await owner('cloud:workspace-collaboration-search',{reviewSessionId:ownerLease,workspaceId,query:'Synthetic'});
  expect(found.items?.some(item=>item.id===options.teacher.id),'approved teacher discovery').toBe(true);
  const invite=async()=>{
   const result=await owner('cloud:workspace-collaboration-invite',{reviewSessionId:ownerLease,workspaceId,teacherId:options.teacher.id});
   expect(result.ok,'send collaboration invitation').toBe(true);
   return result.invitation!.id;
  };
  const respond=async(invitationId:string,decision:'accepted'|'declined')=>{
   const inbox=await teacher('cloud:workspace-collaboration-inbox',{reviewSessionId:teacherLease});
   expect(inbox.items?.some(item=>item.id===invitationId)).toBe(true);
   expect((await teacher('cloud:workspace-collaboration-respond',{reviewSessionId:teacherLease,invitationId,decision})).status).toBe(decision);
  };
  await respond(await invite(),'declined');
  const invitationId=await invite();
  await respond(invitationId,'accepted');
  const listed=await teacher('cloud:workspace-list');
  expect(listed.items?.find(item=>item.id===workspaceId)?.permissions).toEqual(['edit','grade']);

  expect((await teacher('cloud:workspace-list')).items?.some(item=>item.id===workspaceId)).toBe(true);
  const opened=await teacher('cloud:workspace-open',{workspaceId});
  expect(opened.ok,'collaborator opens a separate local copy').toBe(true);
  expect((await teacher('cloud:grading-get-gradebook',{cloudWorkspaceId:workspaceId})).ok).toBe(true);
  expect((await teacher('cloud:workspace-duplicate',{workspaceId,title:'Rejected clone'})).ok).toBe(false);
  expect((await teacher('workspace:backup')).rejected).toBe(true);

  const save=async(invoke:typeof owner,file:Result,reason:'manual'|'autosave',title:string)=>invoke('workspace:save',{
   reviewAccessId:file.reviewAccess?.id,revision:file.revision,reason,
   workspace:{...file.workspace,lessons:[{id:'l-desktop',title,problems:[]}]}
  });
  expect((await owner('workspace:history')).rejected,'owner has an active workspace before saving').not.toBe(true);
  expect((await save(owner,workspace,'manual','Owner lesson')).rejected,'owner can save changes').not.toBe(true);
  expect((await owner('cloud:workspace-sync')).status).toBe('synced');
  expect((await save(teacher,opened,'manual','Competing lesson')).rejected).not.toBe(true);
  expect((await teacher('cloud:workspace-sync')).status).toBe('conflict');


  expect((await teacher('workspace:history')).rejected).not.toBe(true);
  expect((await owner('cloud:workspace-collaboration-end',{reviewSessionId:ownerLease,invitationId})).status).toBe('revoked');
  expect((await teacher('cloud:workspace-open',{workspaceId})).ok).toBe(false);
  expect((await teacher('cloud:grading-get-gradebook',{cloudWorkspaceId:workspaceId})).ok).toBe(false);
  let blocked=false;
  for(let attempt=0;attempt<30&&!blocked;attempt++){
   blocked=(await teacher('workspace:history')).rejected===true;
   if(!blocked)await sleep(250);
  }
  expect(blocked,'permission loss closes the existing workspace').toBe(true);
  expect((await save(teacher,opened,'autosave','Blocked after revocation')).rejected).toBe(true);
  await teacher('cloud:auth-sign-out');
  await login(teacher,options.unapproved,'student');
  expect((await teacher('cloud:workspace-collaboration-inbox',{reviewSessionId:teacherLease})).error?.code).toBe('sync_cancelled');
  expect((await teacher('cloud:workspace-open',{workspaceId})).ok).toBe(false);
  expect((await teacher('cloud:grading-get-gradebook',{cloudWorkspaceId:workspaceId})).ok).toBe(false);
 }finally{
  await Promise.allSettled(apps.map(app=>app.dispose()));
  server.closeAllConnections();
  if(server.listening)await new Promise<void>(done=>server.close(()=>done()));
 }
}
