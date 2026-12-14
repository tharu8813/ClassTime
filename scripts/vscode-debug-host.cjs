'use strict';
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { appPageUrl, appPageFile } = require('../electron/app-page.cjs');
const { ROOT, ports, stateFile, BUILD_LOCK_PORT } = require('./vscode-debug-session.cjs');
const { profileFile, loadProfile, cloudEnv, dataDir } = require('./dev-online.cjs');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
// Same server as `npm run dev:online` (docs/DEV_ONLINE.md), but its own data folder (<role>-vscode): two apps
// sharing one folder would share the student single-instance lock and a rotating login session. A development build reads the
// server only from CLASSTIME_* variables, so without them sign-in is hidden. No profile file: offline as before.
// A broken profile stops the launch instead of silently running without sign-in.
function debugLaunch(role, env = process.env) {
 const base = { ...env, ELECTRON_ENABLE_LOGGING: '1' };
 if (!fs.existsSync(profileFile(env))) return { env: base, args: [], online: false, file: profileFile(env) };
 const { file, endpoints } = loadProfile(env);
 return { env: cloudEnv(endpoints, base), args: [`--classtime-data=${dataDir(`${role}-vscode`, { env })}`], online: true, file, apiBaseUrl: endpoints.apiBaseUrl };
}
function isClassTimePage(target, role) { return Boolean(target && target.type === 'page' && target.webSocketDebuggerUrl && target.url === appPageUrl(role)); }
function isPortOccupied(port) { return new Promise(resolve => { const s = net.connect({host:'127.0.0.1',port}); const done = busy => {s.destroy(); resolve(busy);}; s.once('connect',()=>done(true)); s.once('error',()=>done(false)); s.setTimeout(1000,()=>done(true)); }); }
function getTargets(port = 9222) { return new Promise(resolve => { const req = http.get({hostname:'127.0.0.1',port,path:'/json/list',timeout:1500}, res => { let body=''; res.setEncoding('utf8'); res.on('data',s=>{body+=s;if(body.length>200000)req.destroy();});res.on('error',()=>resolve([]));res.on('aborted',()=>resolve([]));res.on('end',()=>{try {const a=JSON.parse(body);resolve(res.statusCode===200&&Array.isArray(a)?a:[]);}catch{resolve([]);}}); });req.on('timeout',()=>req.destroy());req.on('error',()=>resolve([])); }); }
function listen(server, port) { return new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',()=>{server.removeListener('error',reject);resolve();});}); }
async function buildLock(cancelled) { const deadline=Date.now()+180000; while(!cancelled() && Date.now()<deadline) { const server=net.createServer(s=>s.destroy()); try {await listen(server,BUILD_LOCK_PORT);return server;} catch(e){if(e.code!=='EADDRINUSE')throw e;} await sleep(300); } throw new Error('UI 빌드 잠금 대기 종료'); }
function spawnChild(command,args,options={}) {return spawn(command,args,{cwd:ROOT,stdio:'inherit',detached:process.platform!=='win32',...options});}
function stopTree(child) {if(!child?.pid || child.exitCode!==null || child.signalCode!==null)return; if(process.platform==='win32'){const r=spawnSync('taskkill',['/F','/T','/PID',String(child.pid)],{stdio:'ignore',windowsHide:true,timeout:10000});if(r.error||r.status!==0){try{child.kill();}catch{}}}else{try{process.kill(-child.pid,'SIGTERM');}catch{try{child.kill('SIGTERM');}catch{}}}}
function waitChild(child, timeout) {return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{stopTree(child);reject(new Error('UI 빌드 시간 초과'));},timeout);child.once('error',e=>{clearTimeout(timer);reject(e);});child.once('exit',(code,signal)=>{clearTimeout(timer);if(code===0)resolve();else reject(new Error(`UI 빌드 실패: ${code ?? signal}`));});});}
async function run(role, extra = []) {
 const p=ports(role), file=stateFile(role), token=crypto.randomBytes(32).toString('hex');
 let child, builder, lock, stopping=false, owned=false, exitCode=0;
 const control=http.createServer((req,res)=>{if(req.method!=='POST'||req.url!=='/stop'||req.headers.authorization!==`Bearer ${token}`){res.writeHead(403);res.end();return;}res.writeHead(200);res.end('OK',()=>shutdown(0));});
 async function shutdown(code=0) {
  if(stopping)return;stopping=true;exitCode=code;
  const running=[builder,child].filter(c=>c?.pid && c.exitCode===null && c.signalCode===null);
  for(const c of running)stopTree(c);
  const alive=c=>c.exitCode===null&&c.signalCode===null;
  const deadline=Date.now()+5000;
  while(running.some(alive)&&Date.now()<deadline)await sleep(50);
  for(const c of running.filter(alive)){try{if(process.platform==='win32')c.kill('SIGKILL');else process.kill(-c.pid,'SIGKILL');}catch{}}
  const finalDeadline=Date.now()+2000;
  while(running.some(alive)&&Date.now()<finalDeadline)await sleep(50);
  if(running.some(alive)){exitCode=1;console.error('일부 디버그 프로세스가 종료되지 않았습니다.');}
  lock?.close();
  if(owned){try{const state=JSON.parse(fs.readFileSync(file,'utf8'));if(state.token===token)fs.unlinkSync(file);}catch{}}
  control.close();process.exitCode=exitCode;
 }
 process.once('SIGINT',()=>shutdown());process.once('SIGTERM',()=>shutdown());
 try {
  console.log('CLASSTIME_DEBUG_START');
  await listen(control,p.control);owned=true;if(stopping){control.close();return;}
  // Only the owner of the control port can publish this workspace/role state.
  fs.writeFileSync(file,JSON.stringify({role,root:ROOT,token,port:p.control}),{mode:0o600});
  for(const port of [p.main,p.renderer])if(await isPortOccupied(port))throw new Error(`127.0.0.1:${port} 포트가 이미 사용 중입니다. 기존 앱을 확인하세요.`);
  lock=await buildLock(()=>stopping);if(stopping){lock.close();return;}
  require('./ensure-sandbox.cjs');
  const vitePackageFile=require.resolve('vite/package.json',{paths:[ROOT]});const pkg=JSON.parse(fs.readFileSync(vitePackageFile,'utf8'));const bin=typeof pkg.bin==='string'?pkg.bin:pkg.bin?.vite;if(!bin)throw new Error('Vite 실행 파일을 찾을 수 없습니다. npm install을 확인하세요.');
  // Serialize builds and keep old hashed assets for the other running debug window.
  builder=spawnChild(process.execPath,[path.resolve(path.dirname(vitePackageFile),bin),'build','--emptyOutDir','false']);await waitChild(builder,120000);builder=null;
  for(const r of ['student','teacher'])if(!fs.existsSync(appPageFile(path.join(ROOT,'dist'),r)))throw new Error(`UI 빌드 파일 누락: ${r}`);
  lock.close();lock=null;if(stopping)return;
  const electronBinary=require(require.resolve('electron',{paths:[ROOT]}));
  const launch=debugLaunch(role);
  console.log(launch.online?`ClassTime ${role} 온라인 개발 서버: ${launch.apiBaseUrl} (설정: ${launch.file})`:`ClassTime ${role} 오프라인 실행: 로그인을 쓰려면 ${launch.file}을(를) 준비하세요 (docs/DEV_ONLINE.md).`);
  child=spawnChild(electronBinary,[`--inspect=127.0.0.1:${p.main}`,`--remote-debugging-port=${p.renderer}`,'--remote-debugging-address=127.0.0.1','.',`--${role}`,'--classtime-vscode-debug',...launch.args,...extra.filter(x=>x==='--devtools')],{env:launch.env,windowsHide:false});
  child.once('error',e=>{if(!stopping){console.error(e.message);shutdown(1);}});child.once('exit',code=>shutdown(code??1));
  const deadline=Date.now()+60000;
  while(!stopping&&Date.now()<deadline){const [main,renderer]=await Promise.all([getTargets(p.main),getTargets(p.renderer)]);if(stopping)return;if(main.some(t=>t.webSocketDebuggerUrl)&&renderer.some(t=>isClassTimePage(t,role))){console.log(`ClassTime ${role} 디버깅 준비 완료 (${p.main} / ${p.renderer})`);console.log('CLASSTIME_DEBUG_READY');return;}await sleep(250);}
  if(!stopping)throw new Error('Main 또는 Renderer 디버깅 준비 시간 초과');
 }catch(e){if(!stopping){console.error(`CLASSTIME_DEBUG_ERROR ${__filename}: ${e.code==='EADDRINUSE'?'같은 역할의 디버그 호스트 또는 제어 포트가 이미 사용 중입니다.':e.message}`);shutdown(1);}}
}
if(require.main===module)run(process.argv[2],process.argv.slice(3)).catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports={isClassTimePage,isPortOccupied,getTargets,debugLaunch,run};
