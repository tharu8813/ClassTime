'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { queueLockAcquisition, localDbPipePowerShell } = require('./helpers/db-integration-client.cjs');
const { MSSQL_RUNNER } = require('../core/db/connection.cjs');

test('integration lock queue waits without spawning competing brokers and keeps engines independent', async () => {
  const calls = [], held = new Set();
  const acquire = queueLockAcquisition(async engine => {
    calls.push('acquire:' + engine);
    assert.equal(held.has(engine), false);
    held.add(engine);
    return {
      assertHeld() { assert.equal(held.has(engine), true); },
      async release() { assert.equal(held.delete(engine), true); calls.push('release:' + engine); }
    };
  });
  const first = await acquire('mssql');
  let second;
  const pending = acquire('mssql').then(lease => { second = lease; return lease; });
  const mysql = await acquire('mysql');
  assert.equal(second, undefined);
  assert.deepEqual(calls, ['acquire:mssql', 'acquire:mysql']);
  first.assertHeld();
  await first.release();
  await first.release();
  const next = await pending;
  next.assertHeld();
  await next.release();
  await mysql.release();
  assert.equal(held.size, 0);
  assert.deepEqual(calls, ['acquire:mssql', 'acquire:mysql', 'release:mssql', 'acquire:mssql', 'release:mssql', 'release:mysql']);
});

test('integration lock queue advances on acquisition and release failure', async () => {
  let attempts = 0;
  const acquire = queueLockAcquisition(async () => {
    const current = ++attempts;
    if (current === 1) throw Error('acquire failure');
    return { assertHeld() {}, async release() { if (current === 2) throw Error('release failure'); } };
  });
  const first = acquire('mssql');
  const second = acquire('mssql');
  await assert.rejects(first, /acquire failure/);
  const lease = await second;
  const third = acquire('mssql');
  await assert.rejects(lease.release(), /release failure/);
  await (await third).release();
  assert.equal(attempts, 3);
});

test('LocalDB CI transport accepts only the dedicated local pipe with integrated authentication', async () => {
  const connection = { server: '(localdb)\\ClassTimePhase5', integrated: true };
  const pipe = 'np:\\\\.\\pipe\\LOCALDB#123ABC\\tsql\\query';
  const calls = [];
  const run = async (script, env, timeout) => { calls.push({ script, env, timeout }); return { ok: true }; };
  const powershell = localDbPipePowerShell(connection, pipe, run);
  await powershell(MSSQL_RUNNER, { CT_REQUEST: 'request.json' }, 123);
  assert.equal(calls[0].script, MSSQL_RUNNER.replace("$b['Data Source'] = $req['server']", "$b['Data Source'] = $env:CT_CI_LOCALDB_PIPE"));
  assert.deepEqual(calls[0].env, { CT_REQUEST: 'request.json', CT_CI_LOCALDB_PIPE: pipe });
  assert.equal(calls[0].timeout, 123);
  assert.match(calls[0].script, /WITH NO REVERT/);
  assert.match(calls[0].script, /\['Pooling'\] = \$false/);
  await powershell('other command', {}, 100);
  assert.deepEqual(calls[1], { script: 'other command', env: {}, timeout: 100 });
  for (const invalid of ['np:\\\\remote\\pipe\\LOCALDB#123ABC\\tsql\\query', 'np:\\\\.\\pipe\\Other', '']) {
    assert.throws(() => localDbPipePowerShell(connection, invalid, run), /Dedicated disposable LocalDB/);
  }
  assert.throws(() => localDbPipePowerShell({ ...connection, integrated: false }, pipe, run), /Windows authentication/);
  assert.throws(() => localDbPipePowerShell({ ...connection, server: '(localdb)\\Other' }, pipe, run), /Dedicated disposable LocalDB/);
});
