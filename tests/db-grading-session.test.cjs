'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { SESSION_DB, bindSessionDatabase, withSessionDatabase, recoverSessionDatabase } = require('../core/db/grading-session.cjs');
const definition = { engine: 'mysql', name: SESSION_DB, schema: 'CREATE TABLE t (id INT)', structure: { tables: [{ name: 't', columns: [{ name: 'id', family: 'int', dataType: 'int', nullable: true }], primaryKey: [], uniques: [], foreignKeys: [] }] }, data: {} };

function fakeServer(engine) {
  const dbs = new Map(), drops = [];
  const identifier = sql => /(?:CREATE|DROP) DATABASE(?: IF EXISTS)? [`\[]([a-z0-9_]+)[`\]]/i.exec(sql)?.[1];
  const client = {
    async query(_engine, request) {
      const sql = String(request.sql);
      if (/SCHEMATA|sys\.databases/i.test(sql)) {
        const name = /'([a-z0-9_]+)'/i.exec(sql)?.[1];
        return { ok: true, results: [{ rows: dbs.has(name) ? [[name]] : [] }] };
      }
      if (/SELECT owner_token/.test(sql)) {
        const token = dbs.get(request.database)?.token;
        return { ok: true, results: [{ rows: token ? [[token]] : [] }] };
      }
      return { ok: true, results: [{ rows: [['0']] }] };
    },
    async execute(_engine, request) {
      for (const sql of request.statements) {
        if (/DROP DATABASE/.test(sql)) { const name = identifier(sql); drops.push(name); dbs.delete(name); }
        else if (/^CREATE DATABASE/.test(sql)) {
          const name = identifier(sql);
          if (dbs.has(name)) return { ok: false, error: { message: 'exists' } };
          dbs.set(name, {});
        } else if (/INSERT INTO .*owner_token/.test(sql)) dbs.get(request.database).token = /'([a-f0-9]{64})'/.exec(sql)[1];
      }
      return { ok: true };
    }
  };
  return { client, dbs, drops };
}

test('binding changes only temporary source copies; missing marker is explicit failure', () => {
  const name = 'ct_grade_' + 'a'.repeat(32);
  const files = [{ path: 'src/Main.java', content: 'jdbc:mysql://localhost/CLASSTIME_SESSION_DB?x=1' }, { path: 'App/App.config', content: 'Initial Catalog=CLASSTIME_SESSION_DB' }, { path: 'README.md', content: SESSION_DB }];
  const result = bindSessionDatabase(files, name);
  assert.match(result[0].content, new RegExp(name));
  assert.match(result[1].content, new RegExp(name));
  assert.equal(result[2].content, SESSION_DB);
  assert.match(files[0].content, /CLASSTIME_SESSION_DB/);
  assert.throws(() => bindSessionDatabase([{ path: 'src/Main.java', content: 'legacy_db' }], name), /찾지 못했습니다/);
  assert.throws(() => bindSessionDatabase(files, 'legacy_db'), /이름 오류/);
});

for (const engine of ['mysql', 'mssql']) {
  test(engine + ': concurrent grading gets independent DBs, resets and removes only its own DB', async () => {
    const { client, dbs, drops } = fakeServer(engine);
    const def = { ...definition, engine };
    dbs.set('legacy', { token: 'other' });
    await withSessionDatabase(client, def, async a => {
      assert.equal((await a.reset()).ok, true);
      assert.equal(await a.verify(), true);
      await withSessionDatabase(client, def, async b => {
        assert.notEqual(a.name, b.name);
        assert.equal((await b.reset()).ok, true);
        assert.equal((await a.reset()).ok, true);
        assert.equal(await b.verify(), true);
      });
      assert.equal(await a.verify(), true);
      assert.equal(dbs.size, 2);
    });
    assert.deepEqual([...dbs.keys()], ['legacy']);
    assert.equal(drops.length, 3);
    assert.ok(drops.every(name => /^ct_grade_/.test(name)));
  });

  test(engine + ': changed ownership prevents reset and cleanup', async () => {
    const { client, dbs, drops } = fakeServer(engine);
    const logs = [];
    let name;
    await assert.rejects(withSessionDatabase(client, { ...definition, engine }, async session => {
      name = session.name;
      assert.equal((await session.reset()).ok, true);
      dbs.set(name, { token: 'replacement' });
      assert.equal(await session.verify(), false);
      assert.equal((await session.reset()).ok, false);
      throw new Error('run failed');
    }, { log: msg => logs.push(msg) }), /run failed/);
    assert.equal(dbs.get(name).token, 'replacement');
    assert.equal(drops.length, 0);
    assert.ok(logs.some(msg => msg.includes('소유권 미확인')));
  });

  test(engine + ': failure after successful reset cleans up session DB', async () => {
    const { client, dbs } = fakeServer(engine);
    await assert.rejects(withSessionDatabase(client, { ...definition, engine }, async session => {
      assert.equal((await session.reset()).ok, true);
      throw new Error('run failed');
    }), /run failed/);
    assert.equal(dbs.size, 0);
  });
}

test('recovery journal retains uncertain sessions and clears successful cleanup records', async t => {
  const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
  const { createSessionJournal } = require('../core/db/session-journal.cjs');
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-db-recovery-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const journal = createSessionJournal(folder, { pid: 1234, probe: () => 'stopped' });
  const { client, dbs } = fakeServer('mysql');
  await withSessionDatabase(client, definition, async session => {
    assert.equal((await journal.list())[0].state, 'planned');
    assert.equal((await session.reset()).ok, true);
    assert.equal((await journal.list())[0].state, 'owned');
  }, { journal });
  assert.deepEqual(await journal.list(), []);
  let name;
  await withSessionDatabase(client, definition, async session => {
    name = session.name;
    assert.equal((await session.reset()).ok, true);
    dbs.set(name, { token: 'other' });
  }, { journal });
  assert.equal(dbs.get(name).token, 'other');
  const reopened = createSessionJournal(folder, { probe: () => 'stopped' });
  const records = await reopened.list();
  assert.equal(records.length, 1);
  assert.equal(records[0].state, 'review');
  assert.equal(records[0].owner, 'stopped');
  assert.equal(records[0].name, name);
  assert.equal(Object.hasOwn(records[0], 'token'), false);
});

const integrationEngine = process.env.CLASSTIME_DB_TEST_ENGINE;
const strictIntegration = !!integrationEngine;
test('real DB session isolation: independent data, simultaneous reset and normal cleanup', { skip: (process.env.CLASSTIME_CI_NO_LOCAL_DB === '1' && !strictIntegration) || process.platform !== 'win32' && integrationEngine !== 'mysql', timeout: strictIntegration && integrationEngine === 'mssql' ? 1_800_000 : 900_000 }, async t => {
  const { createIntegrationClient } = require('./helpers/db-integration-client.cjs');
  const { inspectSchema, databaseExists } = require('../core/db/provision.cjs');
  if (strictIntegration && !['mysql','mssql'].includes(integrationEngine)) throw new Error('Unknown integration DB engine');
  // The production app remains Windows-only. Linux CI exercises the same MySQL CLI transport explicitly.
  const client = createIntegrationClient({
    ...(integrationEngine === 'mysql' ? { platform: 'win32', locateMysql: async () => process.env.CLASSTIME_DB_TEST_MYSQL_CLIENT || 'mysql' } : {}),
    connections: {
      mssql: { integrated: true, ...(process.env.CLASSTIME_DB_TEST_MSSQL_SERVER ? { server: process.env.CLASSTIME_DB_TEST_MSSQL_SERVER } : {}) },
      ...(integrationEngine === 'mysql' ? { mysql: { host: '127.0.0.1', port: Number(process.env.CLASSTIME_DB_TEST_PORT || 3306), user: 'root', password: process.env.CLASSTIME_DB_TEST_PASSWORD } } : {})
    }
  });
  for (const engine of strictIntegration ? [integrationEngine] : ['mysql', 'mssql']) {
    await t.test(engine, async sub => {
      const probe = await client.query(engine, { sql: 'SELECT 1' }).catch(() => ({ ok: false }));
      if (!probe.ok) { if (strictIntegration) assert.fail('Required integration DB connection failed: ' + engine); sub.skip('실제 DB 서버 연결 환경 없음'); return; }
      const started=Date.now();
      const checkpoint=label=>{if(strictIntegration)console.log('[DB integration '+engine+'] '+label+' ('+Math.round((Date.now()-started)/1000)+'s)');};
      checkpoint('connection verified');
      const schema = 'CREATE TABLE t (id INT NOT NULL PRIMARY KEY)';
      const inspected = await inspectSchema(client, { engine, schema });
      assert.equal(inspected.ok, true, JSON.stringify(inspected));
      checkpoint('schema inspected');
      const def = { engine, name: SESSION_DB, schema, structure: inspected.structure, data: { t: [['1']] } };
      let firstName, secondName;
      await withSessionDatabase(client, def, async a => {
        firstName = a.name;
        await withSessionDatabase(client, def, async b => {
          secondName = b.name;
          assert.notEqual(firstName, secondName);
          checkpoint('starting simultaneous resets');
          const results = await Promise.all([a.reset(), b.reset()]);
          checkpoint('simultaneous resets finished');
          assert.ok(results.every(r => r.ok), JSON.stringify(results));
          const change = await client.execute(engine, { database: a.name, statements: ['UPDATE t SET id = 2'] });
          assert.equal(change.ok, true);
          const second = await client.query(engine, { database: b.name, sql: 'SELECT id FROM t' });
          assert.equal(second.results[0].rows[0][0], '1');
          assert.equal(await a.verify(), true);
          assert.equal(await b.verify(), true);
        });
        assert.equal(await databaseExists(client, engine, secondName), false);
        assert.equal(await a.verify(), true);
      });
      assert.equal(await databaseExists(client, engine, firstName), false);
      checkpoint('independent sessions and normal cleanup verified');
      // Simulate loss of the final cleanup operation without crashing or touching unrelated DBs.
      const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
      const { createSessionJournal } = require('../core/db/session-journal.cjs');
      const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-db-real-recovery-'));
      sub.after(() => fs.rm(folder, {recursive:true,force:true}));
      const journal = createSessionJournal(folder, {probe:()=> 'stopped'});
      const interrupted = { ...client, execute: (kind, request) => request.statements.some(sql=>/DROP DATABASE/i.test(sql)) ? Promise.resolve({ok:false}) : client.execute(kind,request) };
      let leftover;
      await withSessionDatabase(interrupted, def, async session=>{
        leftover=session.name;
        assert.equal((await session.reset()).ok,true);
      },{journal});
      assert.equal(await databaseExists(client,engine,leftover),true);
      assert.equal((await journal.list())[0].verifiable,true);
      assert.equal((await recoverSessionDatabase(client,journal,leftover,async()=>false)).status,'canceled');
      assert.equal(await databaseExists(client,engine,leftover),true);
      assert.equal((await recoverSessionDatabase(client,journal,leftover,async()=>true)).status,'cleaned');
      assert.equal(await databaseExists(client,engine,leftover),false);
      assert.deepEqual(await journal.list(),[]);
      checkpoint('interrupted cleanup recovery verified');
      if (strictIntegration) {
        // A disposable CI server only: kill the actual owner after it has finished reset.
        // No simulated PID probe and no normal finally cleanup.
        const { fork } = require('node:child_process');
        const { once } = require('node:events');
        const crashDir = await fs.mkdtemp(path.join(os.tmpdir(),'ct-db-crash-'));
        sub.after(() => fs.rm(crashDir,{recursive:true,force:true}));
        const worker = path.join(crashDir,'worker.cjs');
        await fs.writeFile(worker, `
          const { createIntegrationClient } = require(${JSON.stringify(require.resolve('./helpers/db-integration-client.cjs'))});
          const { withSessionDatabase } = require(${JSON.stringify(require.resolve('../core/db/grading-session.cjs'))});
          const { createSessionJournal } = require(${JSON.stringify(require.resolve('../core/db/session-journal.cjs'))});
          process.once('message', async ({ definition, options, directory }) => {
            try {
              if (definition.engine === 'mysql') options.locateMysql = async () => process.env.CLASSTIME_DB_TEST_MYSQL_CLIENT || 'mysql';
              const client = createIntegrationClient(options);
              await withSessionDatabase(client, definition, async session => {
                const result = await session.reset();
                if (!result.ok) throw new Error(result.message);
                process.send({name:session.name});
                await new Promise(() => { setInterval(() => {},1000); });
              }, {journal:createSessionJournal(directory)});
            } catch(error) { process.send({error:error.message}); process.exitCode=1; process.disconnect(); }
          });
        `);
        const child=fork(worker,[],{stdio:['ignore','ignore','ignore','ipc']});
        const exit=once(child,'exit');
        let crashName;
        try {
          const ready=new Promise((resolve,reject)=>{
            const timer=setTimeout(()=>reject(new Error('crash fixture startup timeout')),180_000);
            child.once('message',msg=>{clearTimeout(timer); msg.error ? reject(new Error(msg.error)) : resolve(msg.name);});
            child.once('error',error=>{clearTimeout(timer);reject(error);});
            child.once('exit',()=>{clearTimeout(timer);reject(new Error('crash fixture exited early'));});
          });
          child.send({definition:def,options:{platform:'win32',connections:{[engine]:client.connection(engine)}},directory:crashDir});
          crashName=await ready;
          checkpoint('crash fixture ready');
          const persisted=createSessionJournal(crashDir);
          assert.equal((await persisted.read(crashName)).owner,'running');
          assert.equal((await recoverSessionDatabase(client,persisted,crashName,()=>assert.fail('active session'))).status,'active-or-unknown');
          assert.equal(child.kill('SIGKILL'),true);
          await exit;
          assert.equal((await persisted.read(crashName)).owner,'stopped');
          assert.equal(await databaseExists(client,engine,crashName),true);
          assert.equal((await recoverSessionDatabase(client,persisted,crashName,async()=>true)).status,'cleaned');
          assert.equal(await databaseExists(client,engine,crashName),false);
          assert.deepEqual(await persisted.list(),[]);
          checkpoint('crash recovery verified');
        } finally {
          if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await exit; }
          if (crashName) await recoverSessionDatabase(client,createSessionJournal(crashDir),crashName,async()=>true).catch(()=>{});
        }
      }
    });
  }
});

test('interrupted session recovery requires same server, stopped process, matching marker and confirmation', async t => {
  const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
  const { createSessionJournal } = require('../core/db/session-journal.cjs');
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-db-safe-recover-'));
  t.after(() => fs.rm(folder, {recursive:true,force:true}));
  const { client, dbs, drops } = fakeServer('mysql');
  let server = 'server-one', owner = 'running';
  client.connection = () => ({host:'localhost',port:3306});
  const query = client.query;
  client.query = async (engine, req) => req.sql === 'SELECT @@server_uuid' ? {ok:true,results:[{rows:[[server]]}]} : query(engine,req);
  const journal = createSessionJournal(folder,{pid:12345,probe:()=>owner});
  const execute = client.execute;
  let failDrop = true;
  client.execute = async (engine, req) => failDrop && req.statements.some(s=>/DROP DATABASE/.test(s)) ? {ok:false} : execute(engine,req);
  let name;
  await withSessionDatabase(client,definition,async session=>{
    name=session.name;
    assert.equal((await session.reset()).ok,true);
  },{journal});
  failDrop=false;
  const entry=await journal.read(name);
  assert.equal(entry.state,'review');
  assert.ok(entry.proof);
  assert.equal(JSON.stringify(entry).includes(dbs.get(name).token),false);
  const refuse=()=>assert.fail('unexpected confirmation');
  assert.equal((await recoverSessionDatabase(client,journal,name,refuse)).status,'active-or-unknown');
  owner='stopped';
  server='server-two';
  assert.equal((await recoverSessionDatabase(client,journal,name,refuse)).status,'different-server');
  server='server-one';
  assert.equal((await recoverSessionDatabase(client,journal,name,async()=>false)).status,'canceled');
  const original=dbs.get(name).token;
  assert.equal((await recoverSessionDatabase(client,journal,name,async()=>{dbs.get(name).token='replacement';return true;})).status,'unverified');
  assert.equal(drops.length,0);
  dbs.get(name).token=original;
  assert.equal((await recoverSessionDatabase(client,journal,name,async()=>true)).status,'cleaned');
  assert.equal(dbs.has(name),false);
  assert.deepEqual(await journal.list(),[]);
});
