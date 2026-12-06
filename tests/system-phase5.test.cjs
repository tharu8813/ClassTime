'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { inspectSchema, provisionDatabase } = require('../core/db/provision.cjs');
const { createDbService } = require('../electron/db-ipc.cjs');
const { parseHarnessOutput, evaluateScenario } = require('../core/external-ide/gui-harness.cjs');
const { judgeExternal } = require('../core/external-ide/judge.cjs');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs/promises');

test('schema inspection never drops a colliding scratch database', async () => {
  for (const engine of ['mysql', 'mssql']) {
    const calls = [];
    const client = { execute: async (_engine, request) => {
      calls.push(request.statements);
      return { ok: false, error: { message: 'already exists' } };
    } };
    const result = await inspectSchema(client, { engine, schema: 'CREATE TABLE example (id INT)' });
    assert.equal(result.ok, false);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].length, 1);
    assert.match(calls[0][0], /^CREATE DATABASE/);
  }
});

test('new named DB creation does not delete a database on collision', async () => {
  for (const engine of ['mysql', 'mssql']) {
    const calls = [];
    const client = { execute: async (_engine, request) => {
      calls.push(request.statements);
      return { ok: false, error: { message: 'already exists' } };
    } };
    const result = await provisionDatabase(client, { engine, name: 'school', schema: 'CREATE TABLE example (id INT)', structure: { tables: [] }, data: {} });
    assert.equal(result.ok, false);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].length, 1);
    assert.match(calls[0][0], /^CREATE DATABASE/);
  }
});

test('DB grading lease blocks a second grading or console on the same name and releases on failure', async t => {
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-phase5-'));
  t.after(() => fs.rm(userData, { recursive: true, force: true }));
  const client = { query: async () => { throw new Error('unexpected query'); }, execute: async () => { throw new Error('unexpected execute'); } };
  const service = createDbService({ userData, dialog: {}, client });
  const secondService = createDbService({ userData, dialog: {}, client });
  const definition = { engine: 'mysql', name: 'school', structure: { tables: [{ name: 't' }] } };
  const db = service.forProblem(definition);
  const other = secondService.forProblem({ ...definition, name: 'SCHOOL' });
  await assert.rejects(db.withGradingLease(async leased => {
    assert.equal(leased.withGradingLease, undefined);
    await assert.rejects(other.withGradingLease(async () => assert.fail('overlapping grade')), { code: 'DB_BUSY' });
    await assert.rejects(other.query('SELECT 1'), { code: 'DB_BUSY' });
    await assert.rejects(other.reset(), { code: 'DB_BUSY' });
    const grade = await judgeExternal({ db: other, files: [] });
    assert.equal(grade.infrastructure, true);
    assert.equal(grade.score, null);
    const independent = service.forProblem({ ...definition, name: 'other' });
    assert.equal(await independent.withGradingLease(async () => 42), 42);
    throw new Error('grading failed');
  }), /grading failed/);
  assert.equal(await other.withGradingLease(async () => 7), 7);
});

test('GUI read with missing observation fails, while a real empty value passes', () => {
  const testCase = { steps: [{ action: 'read', target: 'txtName', value: '' }] };
  const prefix = ['@@CT\tstep\t0\tok\t', '@@CT\tstep\t1\tok\t'];
  const missing = evaluateScenario(testCase, parseHarnessOutput([...prefix, '@@CT\tdone'].join('\n')));
  assert.equal(missing.passed, false);
  assert.match(missing.steps[0].message, /결과를 받지 못했습니다/);
  const observed = evaluateScenario(testCase, parseHarnessOutput([...prefix, '@@CT\tvalue\t1\t', '@@CT\tdone'].join('\n')));
  assert.equal(observed.passed, true);
});

test('DB replacement permission is scoped to one grading lease, not the historical registry', async t => {
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'ct-phase5-approval-'));
  t.after(() => fs.rm(userData, { recursive: true, force: true }));
  let prompts = 0, answer = 0, drops = 0;
  const client = {
    query: async () => ({ ok: true, results: [{ columns: ['name'], rows: [['school']] }] }),
    execute: async (_engine, request) => { drops += request.statements.filter(s => /DROP DATABASE/.test(s)).length; return { ok: true }; }
  };
  const service = createDbService({ userData, client, dialog: { showMessageBox: async () => { prompts++; return { response: answer }; } } });
  const definition = { engine: 'mysql', name: 'school', schema: 'CREATE TABLE t (id INT)', structure: { tables: [{ name: 't', columns: [{ name: 'id', family: 'int', dataType: 'int', nullable: true }], primaryKey: [], uniques: [], foreignKeys: [] }] }, data: {} };
  const db = service.forProblem(definition);
  await db.withGradingLease(async leased => {
    assert.equal((await leased.reset()).ok, true);
    assert.equal((await leased.reset()).ok, true);
    assert.equal(prompts, 1);
  });
  assert.equal(drops, 2);
  answer = 1;
  await db.withGradingLease(async leased => { assert.equal((await leased.reset()).canceled, true); });
  assert.equal(prompts, 2);
  assert.equal(drops, 2, 'cancel must not send a DROP');
});
