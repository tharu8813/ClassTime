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

test('LocalDB worker serializes calls, reuses the host and does not replay failed requests', async () => {
  const { EventEmitter } = require('node:events');
  const { PassThrough } = require('node:stream');
  const { createLocalDbWorker } = require('./helpers/localdb-powershell-worker.cjs');
  const calls = [], children = [];
  const spawnProcess = (_exe, args) => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => { child.stdin.end(); return true; };
    child.stdin.on('end', () => { child.stdout.end(); child.stderr.end(); child.emit('close', 0); });
    child.stdin.on('data', data => {
      const job = JSON.parse(data.toString());
      calls.push(job.request);
      setImmediate(() => child.stdout.write((job.request === 'bad' ? 'ERROR' : 'OK') + ' 1\n'));
    });
    const script = Buffer.from(args.at(-1), 'base64').toString('utf16le');
    assert.match(script, /\[Console\]::ReadLine/);
    assert.match(script, /WITH NO REVERT/);
    assert.match(script, /\['Pooling'\] = \$false/);
    children.push(child);
    return child;
  };
  const worker = createLocalDbWorker(MSSQL_RUNNER, { spawnProcess, idleMs: 10, log() {} });
  const invoke = request => worker({ CT_REQUEST: request, CT_RESULT: request + '.json', CT_CI_LOCALDB_PIPE: 'fixture' }, 1000);
  const results = await Promise.all([invoke('first'), invoke('bad'), invoke('last')]);
  assert.deepEqual(results.map(x => x.ok), [true, false, true]);
  assert.deepEqual(calls, ['first', 'bad', 'last']);
  assert.equal(children.length, 1);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal((await invoke('new-host')).ok, true);
  assert.equal(children.length, 2);
});
