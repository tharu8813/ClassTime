'use strict';
// A dedicated native broker holds a Windows mutex across the whole logical DB
// operation (including multiple CLI sessions). No shared lock files or stale PID deletion.
const { AsyncLocalStorage } = require('node:async_hooks');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { inheritedEnvironment } = require('../process-environment.cjs');
function defaultHelper() {
  const bundled = process.resourcesPath && path.join(process.resourcesPath,'native','ClassTimeSandbox.exe');
  return bundled && fs.existsSync(bundled) ? bundled : path.resolve(__dirname,'../../native-bin/ClassTimeSandbox.exe');
}
async function acquireDatabaseLock(engine, { helper = defaultHelper(), spawnProcess = spawn, platform = process.platform } = {}) {
  if (!['mysql','mssql'].includes(engine) || platform !== 'win32' || !helper || !fs.existsSync(helper))
    throw new Error('Windows DB 보안 잠금 도우미를 준비하지 못했습니다.');
  const child = spawnProcess(helper,['--db-lock',engine,String(process.pid)],{
    shell:false,windowsHide:true,stdio:['pipe','pipe','ignore'],env:inheritedEnvironment()
  });
  let live = true, output = '', closing = false, ready = false;
  const closed = new Promise(resolve=>{
    child.once('close',code=>{live=false;resolve(code);});
    child.once('error',()=>{live=false;resolve(-1);});
  });
  child.stdin.on('error',()=>{live=false;});
  try {
    await new Promise((resolve,reject)=>{
      let settled=false;
      const finish=error=>{if(settled)return;settled=true;clearTimeout(timer);error?reject(error):resolve();};
      const timer=setTimeout(()=>finish(new Error('DB 보안 잠금 응답 시간 초과')),10000);
      child.stdout.on('data',data=>{
        if(ready)return;
        output+=data.toString('utf8');
        if(output.length>128)return finish(new Error('DB 보안 잠금 응답 오류'));
        if(!output.includes('\n'))return;
        const line=output.trim();
        if(line==='LOCKED'){ready=true;finish();}
        else finish(new Error(line==='BUSY'?'다른 ClassTime DB 작업이 진행 중입니다.':'DB 보안 잠금을 획득하지 못했습니다.'));
      });
      closed.then(()=>finish(new Error('DB 보안 잠금 도우미가 종료되었습니다.')));
    });
  } catch(error) { child.stdin.destroy(); if(live)child.kill(); await closed; throw error; }
  return {
    assertHeld() {
      if (!live || closing || child.exitCode != null) throw new Error('DB 보안 잠금이 해제되었습니다. 작업을 중단합니다.');
    },
    async release() {
      if(closing)return;
      closing=true;
      if(live)child.stdin.end('release\n');
      const timer=setTimeout(()=>{if(live)child.kill();},5000);
      try { if(await closed!==0)throw new Error('DB 보안 잠금의 정상 종료를 확인하지 못했습니다.'); }
      finally{clearTimeout(timer);}
    }
  };
}
// Only nested, awaited operations of the same client and engine reuse the lease.
// Independent asynchronous requests always acquire their own lock.
function createDatabaseOperationGuard(acquire=acquireDatabaseLock) {
  const scope=new AsyncLocalStorage();
  return {
    assertHeld(engine) {
      const current=scope.getStore();
      if(current?.engine===engine)current.lease.assertHeld();
    },
    async run(engine,task) {
      if(!['mysql','mssql'].includes(engine))throw new Error('지원하지 않는 DB입니다.');
      const current=scope.getStore();
      if(current?.engine===engine){current.lease.assertHeld();return task();}
      const lease=await acquire(engine);
      try {
        return await scope.run({engine,lease},async()=>{
          lease.assertHeld();
          const value=await task();
          lease.assertHeld();
          return value;
        });
      }finally{await lease.release();}
    }
  };
}
function withDatabaseOperation(client,engine,task) {
  return typeof client.withDatabaseOperation==='function'?client.withDatabaseOperation(engine,task):task();
}
module.exports={acquireDatabaseLock,createDatabaseOperationGuard,withDatabaseOperation};
