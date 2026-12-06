'use strict';
// Explicit CI-only transport/lock adapter. Production clients still require
// the Windows native mutex. Linux uses a real kernel flock on the disposable
// CI runner, not a no-op guard. Both fixtures keep scoped SQL accounts enabled.
const path=require('node:path'),os=require('node:os');
const {spawn}=require('node:child_process');
const {createDbClient,MSSQL_RUNNER}=require('../../core/db/connection.cjs');
const {runPowerShell}=require('../../core/db/env-check.cjs');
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
async function acquireWindows(engine){
 // A disposable integration test can wait for its own competing session to
 // finish. The production native broker keeps its existing fail-fast behavior.
 const helper=require('../../scripts/build-sandbox.cjs').buildSandbox();
 const deadline=Date.now()+180000;
 for(;;){try{return await acquireDatabaseLock(engine,{helper});}catch(error){
   if(!/진행 중/.test(error.message)||Date.now()>deadline)throw error;
   await delay(250);
 }}
}
// Do not repeatedly launch the native broker while another fixture in this
// process holds it. Each operation still acquires and releases the real mutex.
function queueLockAcquisition(acquire){
 const tails=new Map();
 return async engine=>{
   const previous=tails.get(engine)||Promise.resolve();
   let advance;
   const tail=new Promise(resolve=>{advance=resolve});
   tails.set(engine,tail);
   await previous;
   const finish=()=>{if(tails.get(engine)===tail)tails.delete(engine);advance()};
   let lease;
   try{lease=await acquire(engine)}catch(error){finish();throw error;}
   let releasing;
   return {assertHeld:()=>lease.assertHeld(),release(){
     if(!releasing)releasing=Promise.resolve().then(()=>lease.release()).finally(finish);
     return releasing;
   }};
 };
}
const acquireQueuedWindows=queueLockAcquisition(acquireWindows);
const acquire=engine=>process.platform==='linux'?linuxLock(engine):acquireQueuedWindows(engine);

// The CI runner resolves its own ephemeral LocalDB pipe before tests start.
// Use that pipe instead of invoking the LocalDB instance-name resolver on every
// PowerShell/SqlClient call. Keep the actual SQL runner, account and lock checks.
// This is test-only; the production local-server allowlist is unchanged.
function localDbPipePowerShell(connection,pipe,run){
 if(connection?.integrated!==true||!/^\(localdb\)\\ClassTimePhase5$/i.test(connection.server||'')||
   !/^np:\\\\\.\\pipe\\LOCALDB#[a-z0-9]+\\tsql\\query$/i.test(pipe||''))
   throw Error('Dedicated disposable LocalDB pipe and Windows authentication required');
 const source="$b['Data Source'] = $req['server']";
 if(!MSSQL_RUNNER.includes(source))throw Error('LocalDB SQL runner contract changed');
 const runner=MSSQL_RUNNER.replace(source,"$b['Data Source'] = $env:CT_CI_LOCALDB_PIPE");
 const worker=run ? null : require('./localdb-powershell-worker.cjs').createLocalDbWorker(runner);
 return async(script,env,timeout)=>{
   if(script!==MSSQL_RUNNER)return (run||runPowerShell)(script,env,timeout);
   const started=Date.now();
   try{return await (worker ? worker({...env,CT_CI_LOCALDB_PIPE:pipe},timeout) : run(runner,{...env,CT_CI_LOCALDB_PIPE:pipe},timeout))}
   finally{const elapsed=Date.now()-started;if(elapsed>=5000)console.log('[LocalDB SQL runner] slow invocation: '+elapsed+'ms');}
 };
}
function createIntegrationClient(options={}){
 const strictLocalDb=process.platform==='win32'&&process.env.CLASSTIME_DB_TEST_ENGINE==='mssql';
 const powershell=strictLocalDb?localDbPipePowerShell(options.connections?.mssql,process.env.CLASSTIME_DB_TEST_GUI_SERVER,options.powershell):options.powershell;
 return createDbClient({...options,...(powershell?{powershell}:{}),operationGuard:createDatabaseOperationGuard(acquire)});
}
module.exports={createIntegrationClient,queueLockAcquisition,localDbPipePowerShell};
