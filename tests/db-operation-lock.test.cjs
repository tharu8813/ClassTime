'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createDatabaseOperationGuard, acquireDatabaseLock }=require('../core/db/operation-lock.cjs');
test('DB operation guard nests awaited actions and rejects independent competing requests',async()=>{
  let held=false,acquisitions=0,releases=0,unblock,start;
  const ready=new Promise(resolve=>{start=resolve});
  const waiting=new Promise(resolve=>{unblock=resolve});
  const guard=createDatabaseOperationGuard(async()=>{
    acquisitions++;if(held)throw Error('다른 DB 작업 진행 중');
    held=true;return {assertHeld(){assert.equal(held,true)},async release(){held=false;releases++;}};
  });
  const operation=guard.run('mysql',async()=>{
    await guard.run('mysql',async()=>{guard.assertHeld('mysql');});
    start();await waiting;throw Error('operation failed');
  });
  const rejected=assert.rejects(operation,/operation failed/);
  await ready;await assert.rejects(guard.run('mysql',()=>{throw Error('not allowed')}),/진행 중/);
  unblock();await rejected;
  assert.equal(releases,1);assert.equal(acquisitions,2);
  await guard.run('mysql',async()=>42);assert.equal(releases,2);
});
test('DB operation guard checks broker loss before nested operations and before reporting success',async()=>{
  let live=true,releases=0;
  const guard=createDatabaseOperationGuard(async()=>({assertHeld(){if(!live)throw Error('lock lost')},async release(){releases++}}));
  await assert.rejects(guard.run('mysql',async()=>{live=false;return 'success';}),/lock lost/);
  assert.equal(releases,1);
});
test('Windows native DB lock excludes a second process and releases on completion',{skip:process.platform!=='win32',timeout:20000},async t=>{
  const helper=require('../scripts/build-sandbox.cjs').buildSandbox();
  const lock=await acquireDatabaseLock('mysql',{helper});
  t.after(()=>lock.release().catch(()=>{}));
  await assert.rejects(acquireDatabaseLock('mysql',{helper}),/진행 중/);
  const other=await acquireDatabaseLock('mssql',{helper});await other.release();
  await lock.release();
  const next=await acquireDatabaseLock('mysql',{helper});await next.release();
});
