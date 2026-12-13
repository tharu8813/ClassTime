// CI-only same-origin HTTP adapter for the actual account HTML/JS and real
// disposable Auth + Worker app. No arbitrary proxy destinations or real mail.
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { readFile,mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve,extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
type Credentials={email:string;password:string};
type Options={
 base:string;publishable:string;email:string;password:string;
 dispatch:(path:string,init:RequestInit)=>Promise<Response>;
};
const root=fileURLToPath(new URL('../../../../',import.meta.url).href);
const mime:Record<string,string>={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml'};
const delay=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));

async function launchBrowser(options:Options, denied?: Credentials[]){
 if(process.env.GITHUB_ACTIONS!=='true'||process.env.CLASSTIME_BROWSER_REVIEW!=='1'||!/^http:\/\/127\.0\.0\.1:\d+$/.test(options.base)||!options.email.endsWith('@example.invalid'))throw Error('Not a disposable browser fixture');
 const sdkPath=process.env.CLASSTIME_REVIEW_SDK_PATH;
 if(!denied&&!sdkPath)throw Error('Pinned browser SDK missing');
 const sdk=denied?undefined:await readFile(sdkPath!);
 if(sdk&&createHash('sha384').update(sdk).digest('base64')!=='52qrr4g2otI6DO3GY9aVkrMvpcIQmZsUFXzMF3SqV/x7cWDxfdXmNBaNj1lio1MV')throw Error('Browser SDK integrity mismatch');
 const profile=await mkdtemp(resolve(tmpdir(),'classtime-browser-review-'));
 let origin='';
 let authRequests=0,applicationWrites=0;
 const server=createServer(async(req,res)=>{
  try{
   const url=new URL(req.url??'/',origin);
   if(url.origin!==origin||url.username||url.password){res.writeHead(404).end();return;}
   const method=req.method??'GET';
   res.setHeader('Cache-Control','no-store');
   if(sdk&&method==='GET'&&url.pathname==='/__review/sdk.js'&&!url.search){res.writeHead(200,{'Content-Type':mime['.js']!,'Access-Control-Allow-Origin':'*'}).end(sdk);return;}
   if(method==='GET'&&url.pathname==='/account/assets/config.js'&&!url.search){
    const config={mode:'live',supabaseUrl:origin,supabasePublishableKey:options.publishable,apiUrl:origin,siteUrl:origin+'/account',features:{teacherReview:'local',accountDeletion:'disabled'}};
    res.writeHead(200,{'Content-Type':mime['.js']!}).end('window.CLASSTIME_ACCOUNT_CONFIG = '+JSON.stringify(config)+';');return;
   }
   if(denied&&method==='GET'&&url.pathname==='/admin/assets/config.js'&&!url.search){
    const config={teacherReview:'local',authBaseUrl:origin,apiBaseUrl:origin,publishableKey:options.publishable};
    res.writeHead(200,{'Content-Type':mime['.js']!}).end('window.CLASSTIME_ADMIN_CONFIG = '+JSON.stringify(config)+';');return;
   }
   const authPath=method==='POST'&&((url.pathname==='/auth/v1/token'&&url.search==='?grant_type=password')||(url.pathname==='/auth/v1/logout'&&url.search==='?scope=local'))||
    method==='GET'&&url.pathname==='/auth/v1/user'&&!url.search;
   const applicationPath=url.pathname==='/v1/multi-teacher/application'&&!url.search&&['GET','POST'].includes(method);
   const adminPath=denied&&!url.search&&(
    method==='GET'&&/^\/v1\/multi-teacher\/admin\/(?:applications|email\/status|(?:teachers|restores)\/[0-9a-f-]{36})$/.test(url.pathname)||
    method==='POST'&&/^\/v1\/multi-teacher\/admin\/(?:email\/(?:issue|verify)|applications\/[0-9a-f-]{36}\/decision|teachers\/list|restores\/list)$/.test(url.pathname)||
    method==='PATCH'&&/^\/v1\/multi-teacher\/admin\/teachers\/[0-9a-f-]{36}\/status$/.test(url.pathname));
   if(authPath||(!denied&&applicationPath)||adminPath){
    const headers=new Headers();
    for(const name of ['authorization','content-type','accept','apikey']){
     const value=req.headers[name];if(typeof value==='string')headers.set(name,value);
    }
    if(authPath&&headers.get('apikey')!==options.publishable){res.writeHead(403).end();return;}
    const chunks:Buffer[]=[];let length=0;
    for await(const part of req){const bytes=Buffer.from(part);length+=bytes.length;if(length>32768){res.writeHead(413).end();return;}chunks.push(bytes);}
    const body=Buffer.concat(chunks).toString('utf8');
    const hasBody=method==='POST'||method==='PATCH';
    if(hasBody)headers.set('Content-Length',String(Buffer.byteLength(body)));
    const init:RequestInit={method,headers,...(hasBody?{body}: {})};
    let response:Response;
    if(authPath){
     authRequests++;
     response=await fetch(options.base+url.pathname+url.search,{...init,redirect:'error',signal:AbortSignal.timeout(10000)});
    }else{
     if(method==='POST')applicationWrites++;
     response=await options.dispatch(url.pathname,init);
    }
    const type=response.headers.get('Content-Type');
    if(type)res.setHeader('Content-Type',type);
    res.writeHead(response.status).end(Buffer.from(await response.arrayBuffer()));return;
   }
   const staticPath=denied?/^\/admin\/(?:teacher-local\/|assets\/[A-Za-z0-9_.-]+)$/:/^\/account\/[A-Za-z0-9_./-]+$/;
   if(method!=='GET'||url.search||!staticPath.test(url.pathname)||url.pathname.includes('..')){res.writeHead(404).end();return;}
   const relative=url.pathname.endsWith('/')?url.pathname+'index.html':url.pathname;
   const type=mime[extname(relative)];
   if(!type){res.writeHead(404).end();return;}
   const data=await readFile(resolve(root,'web',relative.slice(1)));
   res.writeHead(200,{'Content-Type':type}).end(data);
  }catch{if(!res.headersSent)res.writeHead(502);res.end();}
 });
 let child:ReturnType<typeof spawn>|undefined;
 let output='',exitCode:number|null=null,exited=false;
 async function dispose(){
  if(child&&!exited&&child.pid){try{process.kill(-child.pid,'SIGTERM');}catch{/* already exited */}}
  server.closeAllConnections();
  if(server.listening)await new Promise<void>(resolve=>server.close(()=>resolve()));
  await rm(profile,{recursive:true,force:true,maxRetries:3});
 }
 try{
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const address=server.address();
  if(!address||typeof address==='string')throw Error('Browser fixture listener missing');
  origin='http://127.0.0.1:'+address.port;
  // Wrangler augments ProcessEnv with required Worker bindings. The child must
  // receive only this explicit allowlist, not the parent's Worker credentials.
  // The double assertion bridges generated required bindings to Node's spawn
  // type without copying, fabricating, or exposing any of those bindings.
  const browserEnv={PATH:process.env.PATH,HOME:profile,TMPDIR:profile,LANG:'C.UTF-8',GITHUB_ACTIONS:'true',CLASSTIME_BROWSER_REVIEW:'1',CLASSTIME_REVIEW_PROFILE:profile} as unknown as NodeJS.ProcessEnv;
  const launched=spawn('xvfb-run',['-a',resolve(root,'node_modules/electron/dist/electron'),'--no-sandbox',resolve(root,'scripts/review-browser-teacher.cjs')],{
   cwd:root,detached:true,stdio:['pipe','pipe','pipe'],env:browserEnv
  });
  child=launched;
  launched.stdout?.on('data',chunk=>{output=(output+String(chunk)).slice(-8192);});
  launched.stderr?.resume();
  launched.on('error',()=>{exited=true;exitCode=1;});
  // close occurs after stdio drains, unlike exit.
  launched.on('close',code=>{exited=true;exitCode=code;});
  launched.stdin?.on('error',()=>{});
  launched.stdin?.write(JSON.stringify({origin,email:options.email,password:options.password,...(denied?{kind:'admin',denied}:{})})+'\n');
  async function wait(marker:string){
   for(let i=0;i<300;i++){
    if(output.split(/\r?\n/).includes(marker))return;
    if(exited||output.includes('REVIEW_FAILED')){
     const stages=[...output.matchAll(/^REVIEW_STAGE (load|login|apply|approval|logout|admin-load|admin-denial(?:-login|-issue|-logout)?|admin-proof|admin-pagination|admin-decisions|admin-logout)$/gm)];
     const stage=output.match(/^REVIEW_FAILED (setup|load|login|apply|approval|logout|admin-load|admin-denial(?:-login|-issue|-logout)?|admin-proof|admin-pagination|admin-decisions|admin-logout|cleanup)$/m)?.[1]??stages.at(-1)?.[1]??(output.includes('REVIEW_READY')?'setup':output.includes('REVIEW_STARTED')?'ready':'startup');
     throw Error('Browser review failed at '+stage+' (exit '+String(exitCode)+')');
    }
    await delay(100);
   }
   const stages=[...output.matchAll(/^REVIEW_STAGE (load|login|apply|approval|logout|admin-load|admin-denial(?:-login|-issue|-logout)?|admin-proof|admin-pagination|admin-decisions|admin-logout)$/gm)];
   throw Error('Browser review milestone timeout: '+marker+' at '+(stages.at(-1)?.[1]??'startup'));
  }
  return {
   wait,
   send(value:string){ child?.stdin?.write(value+'\n'); },
   async complete(){
    await wait('REVIEW_COMPLETE');
    for(let i=0;i<100&&!exited;i++)await delay(100);
    if(!exited||exitCode!==0)throw Error('Browser driver did not finish cleanly');
   },
   counts:()=>({authRequests,applicationWrites}),
   dispose
  };
 }catch(error){await dispose();throw error;}
}

export async function launchTeacherBrowser(options:Options){
 const browser=await launchBrowser(options);
 try{
  await browser.wait('REVIEW_PENDING');
  const {authRequests,applicationWrites}=browser.counts();
  if(authRequests<1||applicationWrites!==1)throw Error('Browser did not perform real login and one application');
  return {
   async approveObserved(){
    browser.send('approved');
    await browser.complete();
    const {authRequests,applicationWrites}=browser.counts();
    if(authRequests<2||applicationWrites!==1)throw Error('Browser login/logout or duplicate application check failed');
   },
   dispose:browser.dispose
  };
 }catch(error){await browser.dispose();throw error;}
}

export function launchAdminBrowser(options:Options, denied:Credentials[]){
 return launchBrowser(options,denied.map(({email,password})=>({email,password})));
}
