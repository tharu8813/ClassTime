'use strict';
// Explicit CI-only transport/lock adapter. Production clients still require
// the Windows native mutex. Linux uses a real kernel flock on the disposable
// CI runner, not a no-op guard. Both fixtures keep scoped SQL accounts enabled.
const path=require('node:path'),os=require('node:os');
const {spawn}=require('node:child_process');
const {createDbClient}=require('../../core/db/connection.cjs');
const {createDatabaseOperationGuard,acquireDatabaseLock}=require('../../core/db/operation-lock.cjs');
const {setTimeout:delay}=require('node:timers/promises');
async function linuxLock(engine){
 if(process.platform!=='linux'||process.env.CLASSTIME_DB_TEST_ENGINE!=='mysql'||engine!=='mysql')throw Error('Linux lock is restricted to disposable MySQL CI');
 const filename=path.join(process.env.RUNNER_TEMP||os.tmpdir(),'classtime-db-integration-'+process.getuid()+'.lock');
 const child=spawn('/usr/bin/flock',['-x','-w','180',filename,'/bin/sh','-c','printf "LOCKED\\n"; cat >/dev/null'],{stdio:['pipe','pipe','ignore'],shell:false});
 let live=true,ready=false,closing=false,output='';
 const closed=new Promise(resolve=>{child.once('error',()=>{live=false;resolve(-1)});child.once('close',code=>{live=false;resolve(code)});});
 child.stdin.on('error',()=>{live=false});
 try{await new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>reject(Error('CI DB flock timeout')),185000);
   const finish=err=>{clearTimeout(timer);err?reject(err):resolve()};
   child.stdout.on('data',chunk=>{output+=chunk.toString();if(!ready&&output==='LOCKED\n'){ready=true;finish();}});
   closed.then(()=>finish(Error('CI DB flock exited')));
 });}catch(error){child.stdin.destroy();child.kill();await closed;throw error;}
 return {assertHeld(){if(!live||closing)throw Error('CI DB flock lost')},async release(){if(closing)return;closing=true;child.stdin.end();if(await closed!==0)throw Error('CI DB flock release failed')}};
}
async function acquire(engine){
 if(process.platform==='linux')return linuxLock(engine);
 // A disposable integration test can wait for its own competing session to
 // finish. The production native broker keeps its existing fail-fast behavior.
 const helper=require('../../scripts/build-sandbox.cjs').buildSandbox();
 const deadline=Date.now()+180000;
 for(;;){try{return await acquireDatabaseLock(engine,{helper});}catch(error){
   if(!/진행 중/.test(error.message)||Date.now()>deadline)throw error;
   await delay(250);
 }}
}
function createIntegrationClient(options={}){
 return createDbClient({...options,operationGuard:createDatabaseOperationGuard(acquire)});
}
module.exports={createIntegrationClient};
