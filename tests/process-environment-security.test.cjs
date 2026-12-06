'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { inheritedEnvironment } = require('../core/process-environment.cjs');
const { assertProblemDatabase, databaseExists, dropDatabase, provisionDatabase } = require('../core/db/provision.cjs');
const { checkConsoleScript, checkSchemaScript } = require('../core/db/sql-script.cjs');

test('보안 프로세스 환경: 명시적인 OS 키만 상속, 로그인 경로는 CLI에서만', () => {
  const source = { Path: 'bin', SYSTEMROOT: 'C:/Windows', TEMP: 'tmp', USERPROFILE: 'profile',
    OPENAI_API_KEY: 'test', aws_secret_access_key: 'test', NODE_OPTIONS: '--require=bad', MYSQL_PWD: 'test',
    CLASSTIME_TEST_SECRET: 'test', COPILOT_ALLOW_ALL: '1', HOME: 'home' };
  assert.deepEqual(inheritedEnvironment(source), { Path: 'bin', SYSTEMROOT: 'C:/Windows', TEMP: 'tmp' });
  assert.deepEqual(inheritedEnvironment(source, { login: true }), { Path: 'bin', SYSTEMROOT: 'C:/Windows', TEMP: 'tmp', USERPROFILE: 'profile', HOME: 'home' });
});
test('시스템 DB는 조회·생성·초기화·삭제 전에 차단한다', async () => {
  let called = false;
  const client = { execute: async () => { called = true; }, query: async () => { called = true; } };
  for (const [engine, name] of [['mysql', 'MySQL'], ['mysql', 'information_schema'], ['mssql', 'MASTER'], ['mssql', 'tempdb']]) {
    assert.throws(() => assertProblemDatabase(engine, name), /시스템 DB/);
    await assert.rejects(databaseExists(client, engine, name), /시스템 DB/);
    await assert.rejects(dropDatabase(client, engine, name), /시스템 DB/);
    await assert.rejects(provisionDatabase(client, { engine, name }), /시스템 DB/);
  }
  assert.equal(called, false);
  assert.doesNotThrow(() => assertProblemDatabase('mysql', '수업_2026'));
});
test('허용 문장 뒤에 붙은 서버·권한 변경 명령은 차단한다', () => {
  for (const script of ['SELECT 1 USE master', 'SELECT 1 ALTER DATABASE school SET READ_ONLY',
    'DECLARE @n INT = 1 REVERT', 'SELECT 1 SET @@GLOBAL.sql_mode = 0']) {
    assert.ok(checkConsoleScript('mssql', script).errors.length, script);
  }
  assert.ok(checkSchemaScript('mssql', 'CREATE TABLE t (id INT) USE master').errors.length);
  assert.equal(checkConsoleScript('mssql', "SELECT 'USE master; REVERT'").errors.length, 0);
});
