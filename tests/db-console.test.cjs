'use strict';
// C4: student DB explorer, query console and [DB 초기화] (docs/COMPETITION_DESIGN.md §3).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { checkConsoleScript, splitMssqlBatches } = require('../core/db/sql-script.cjs');
const { parseMysqlXml, ROWCOUNT_MARKER } = require('../core/db/connection.cjs');
const { runConsole, readTable } = require('../core/db/console.cjs');
const { createDbService } = require('../electron/db-ipc.cjs');

const rejectedFor = (engine, script) => checkConsoleScript(engine, script).errors.map(e => e.message).join(' | ');

test('쿼리 콘솔은 조회·수정·테이블 정의를 허용하고 문제 DB 밖으로 나가는 문은 막는다', () => {
  for (const engine of ['mysql', 'mssql']) {
    assert.equal(rejectedFor(engine, "SELECT * FROM 학생 WHERE 이름 = 'USE x; DROP DATABASE y';\nUPDATE 학생 SET 이름 = '김' WHERE 학번 = 1;\nDELETE FROM 학생;\nINSERT INTO 학과 VALUES ('C3', '새학과');"), '');
    assert.equal(rejectedFor(engine, 'CREATE TABLE 임시 (a INT); ALTER TABLE 임시 ADD b INT; CREATE VIEW v AS SELECT a FROM 임시; DROP VIEW v; TRUNCATE TABLE 임시; DROP TABLE 임시'), '');
    assert.equal(rejectedFor(engine, 'WITH x AS (SELECT 1 AS a) SELECT * FROM x; SELECT * FROM information_schema.tables'), '');
    assert.match(rejectedFor(engine, 'USE master'), /USE·DB 생성·삭제/);
    assert.match(rejectedFor(engine, 'DROP DATABASE school'), /USE·DB 생성·삭제/);
    assert.match(rejectedFor(engine, 'BEGIN TRANSACTION'), /트랜잭션/);
    assert.match(rejectedFor(engine, 'GRANT SELECT ON 학생 TO x'), /쓸 수 없는 문/);
    assert.match(rejectedFor(engine, 'SELECT * FROM other.학생'), /다른 DB의 개체\(other\.학생\)/);
    assert.match(rejectedFor(engine, 'CREATE PROCEDURE p AS SELECT 1'), /쓸 수 없는 문/);
    assert.match(rejectedFor(engine, ''), /실행할 쿼리가 없습니다/);
  }
  assert.match(rejectedFor('mssql', "EXEC xp_cmdshell 'dir'"), /쓸 수 없는 문/);
  assert.match(rejectedFor('mssql', "SELECT * FROM OPENROWSET('x', 'y', 'z')"), /외부 데이터 접근/);
  assert.match(rejectedFor('mssql', 'SELECT name FROM master.dbo.sysdatabases'), /다른 DB/);
  assert.equal(rejectedFor('mssql', "DECLARE @n INT = 1; SET @n = 2; PRINT @n; SELECT * FROM dbo.학생; SELECT * FROM sys.tables"), '');
  assert.match(rejectedFor('mysql', "SELECT * FROM 학생 INTO OUTFILE 'c:/x.txt'"), /파일 쓰기/);
  assert.match(rejectedFor('mysql', "SELECT LOAD_FILE('c:/x')"), /LOAD_FILE/);
  assert.match(rejectedFor('mysql', 'SELECT * FROM mysql.user'), /다른 DB/);
  assert.equal(rejectedFor('mysql', 'SHOW TABLES; DESC 학생; SHOW CREATE TABLE 학생; EXPLAIN SELECT * FROM 학생'), '');
  assert.match(rejectedFor('mysql', 'SHOW DATABASES'), /쓸 수 없는 문/);
});

test('SQL Server 스크립트는 GO 줄로 나누고 각 배치의 시작 줄을 지킨다', () => {
  assert.deepEqual(splitMssqlBatches('SELECT 1\nGO\n\nDECLARE @a INT\nSELECT @a\n  go  \nSELECT 2'), [{ text: 'SELECT 1', line: 1 }, { text: '\nDECLARE @a INT\nSELECT @a', line: 3 }, { text: 'SELECT 2', line: 7 }]);
});

test('MySQL XML 결과에서 문장을 함께 읽는다', () => {
  const xml = `<?xml version="1.0"?>\n<resultset statement="SELECT * FROM t WHERE a = &apos;x&apos;\n" xmlns:xsi="x"></resultset>`;
  assert.deepEqual(parseMysqlXml(xml), [{ columns: [], rows: [], truncated: false, statement: "SELECT * FROM t WHERE a = 'x'" }]);
});

test('SQL Server 콘솔 결과: 결과 집합·적용 행 수·PRINT·완료를 순서대로, 오류는 학생 스크립트의 줄로', async () => {
  let request;
  const client = { console: async (_engine, options) => { request = options; return {
    ok: false, results: [{ columns: ['id'], rows: [['1'], ['2']], truncated: false }],
    events: [{ type: 'count', batch: 1, n: 2 }, { type: 'rows', batch: 2, set: 0 }, { type: 'count', batch: 2, n: 2 }, { type: 'message', batch: 3, text: 'hi' }],
    error: { index: 4, line: 1, number: 208, message: "개체 이름 'nope'이(가) 유효하지 않습니다." } }; } };
  const script = 'CREATE TABLE t (id INT);\nINSERT INTO t VALUES (1), (2);\n\nSELECT id\n  FROM t;\nPRINT \'hi\';\nSELECT * FROM nope;';
  const result = await runConsole(client, { engine: 'mssql', database: 'school', script });
  assert.equal(request.batches.length, 5, '변수가 없으면 문장마다 배치');
  assert.deepEqual(result.items.map(i => [i.type, i.line, i.n ?? i.count ?? i.text]), [['done', 1, 'CREATE TABLE t (id INT)'], ['count', 2, 2], ['rows', 4, 2], ['message', undefined, 'hi']]);
  assert.deepEqual([result.ok, result.error.line, result.error.number], [false, 7, 208]);
  await runConsole(client, { engine: 'mssql', database: 'school', script: 'DECLARE @a INT = 1\nSELECT @a\nGO\nSELECT 2' });
  assert.deepEqual(request.batches, ['DECLARE @a INT = 1\nSELECT @a', 'SELECT 2'], 'DECLARE가 있으면 SSMS처럼 GO 단위');
  const rejected = await runConsole(client, { engine: 'mssql', database: 'school', script: 'SELECT 1;\nUSE master' });
  assert.deepEqual([rejected.rejected, rejected.error.line], [true, 2]);
});

test('MySQL 콘솔 결과: 문장마다 ROW_COUNT 표시로 나누고, 빈 결과는 열 이름을 다시 읽는다', async () => {
  const marker = n => ({ columns: [ROWCOUNT_MARKER], rows: [[String(n)]], truncated: false });
  let script;
  const client = {
    console: async (_engine, options) => { script = options.statements; return { ok: false,
      results: [marker(0), marker(2), { columns: ['a'], rows: [['1']], truncated: false }, marker(-1), { columns: [], rows: [], truncated: false }, marker(-1)],
      error: { scriptLine: 9, number: 1146, message: "Table 'school.nope' doesn't exist" } }; },
    columnNames: async (_engine, { sql }) => (sql.includes('1=0') ? ['a', 'b'] : null)
  };
  const result = await runConsole(client, { engine: 'mysql', database: 'school', script: 'CREATE TABLE t (a INT, b INT);\nINSERT INTO t VALUES (1, 2), (3, 4);\nSELECT a FROM t LIMIT 1;\nSELECT * FROM t WHERE 1=0;\n\nSELECT * FROM nope;' });
  assert.equal(script.length, 5);
  assert.deepEqual(result.items.map(i => [i.type, i.line, i.type === 'rows' ? i.columns.join(',') : i.n ?? i.text]),
    [['done', 1, 'CREATE TABLE t (a INT, b INT)'], ['count', 2, 2], ['rows', 3, 'a'], ['rows', 4, 'a,b']]);
  assert.deepEqual([result.error.line, result.error.number], [6, 1146], '9번째 스크립트 줄 = 5번째 문장');
});

test('테이블 보기는 이름을 인용하고 200행까지 보여 준다', async () => {
  let sql;
  const client = { query: async (_e, options) => { sql = options.sql; return { ok: true, results: [{ columns: ['a'], rows: Array.from({ length: 201 }, (_, i) => [String(i)]) }] }; } };
  const result = await readTable(client, { engine: 'mssql', database: 'school', table: 'x] ; DROP TABLE y --' });
  assert.equal(sql, 'SELECT TOP (201) * FROM [x]] ; DROP TABLE y --]');
  assert.deepEqual([result.rows.length, result.truncated], [200, true]);
  await readTable(client, { engine: 'mysql', database: 'school', table: 'a`b' });
  assert.equal(sql, 'SELECT * FROM `a``b` LIMIT 201');
});

test('학생 DB 서비스: 상태·초기화(다른 DB면 확인)·DB가 없을 때 쿼리 안내·정의 미완료', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-dbsvc-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let exists = false; const prompts = [], executed = [];
  const client = {
    query: async (_e, { sql }) => {
      const text = Array.isArray(sql) ? sql.join(';') : sql;
      if (/SCHEMATA/.test(text)) return { ok: true, results: [{ columns: ['n'], rows: exists ? [['school']] : [] }] };
      if (/COUNT\(\*\)/.test(text)) return { ok: true, results: [{ columns: ['n'], rows: [['3']] }] };
      return { ok: true, results: [{ columns: ['name', 'type'], rows: [['학과', 'BASE TABLE']] }, { columns: ['tableName', 'name', 'dataType', 'columnType', 'nullable'], rows: [['학과', '코드', 'char', 'char(2)', 'NO']] }, { columns: [], rows: [] }] };
    },
    execute: async (_e, { statements }) => { executed.push(...statements); exists = true; return { ok: true }; },
    console: async () => ({ ok: true, results: [{ columns: ['a'], rows: [['1']] }, { columns: [ROWCOUNT_MARKER], rows: [['-1']] }] })
  };
  const service = createDbService({ userData: dir, client, dialog: { showMessageBox: async o => { prompts.push(o.message); return { response: 0 }; } } });
  const definition = { engine: 'mysql', name: 'school', schema: 'CREATE TABLE 학과 (코드 CHAR(2))', structure: { tables: [{ name: '학과', columns: [{ name: '코드', family: 'string', dataType: 'char', length: 2, nullable: true }], primaryKey: [], uniques: [], foreignKeys: [] }] }, data: { 학과: [['C1']] } };
  const tools = service.forProblem(definition);
  assert.deepEqual(await tools.status(), { engine: 'mysql', name: 'school', ready: true, exists: false });
  assert.match((await tools.query('SELECT 1')).error.message, /DB가 아직 없습니다/);
  const made = await tools.reset();
  assert.equal(made.ok, true); assert.equal(prompts.length, 0, 'DB가 없으면 묻지 않고 만든다');
  assert.ok(executed.some(s => /CREATE DATABASE `school`/.test(s)));
  const status = await tools.status();
  assert.deepEqual([status.exists, status.structure.tables[0].name, status.counts.학과], [true, '학과', 3]);
  assert.deepEqual((await tools.query('SELECT 1')).items.map(i => i.type), ['rows']);
  // A same-name database that was there before ClassTime (another PC state) needs confirmation.
  fs.rmSync(path.join(dir, 'db-registry.json'));
  assert.equal((await tools.reset()).ok, true); assert.match(prompts[0], /이미 "school" DB/);
  assert.throws(() => service.forProblem({ engine: 'oracle', name: 'x' }), /MySQL 또는 MSSQL/);
  await assert.rejects(service.forProblem({ ...definition, structure: null }).reset(), /DB 정의\(구조 확인\)를 아직/);
});

// Real servers on this PC (MSSQL through Windows authentication, MySQL with the competition account):
// make the competition sample DB, browse it, change it from the console, then reset it.
test('이 PC의 MySQL·SQL Server에서 예제 DB 조회·수정·초기화', { skip: process.env.CLASSTIME_CI_NO_LOCAL_DB === '1' || process.platform !== 'win32', timeout: 180_000 }, async t => {
  const { createDbClient } = require('../core/db/connection.cjs');
  const { inspectSchema, dropDatabase } = require('../core/db/provision.cjs');
  const client = createDbClient({ connections: { mssql: { integrated: true } } });
  const schemas = {
    mysql: 'CREATE TABLE 학과 (학과코드 CHAR(2) PRIMARY KEY, 학과명 VARCHAR(20) NOT NULL);\nCREATE TABLE 학생 (학번 INT AUTO_INCREMENT PRIMARY KEY, 이름 VARCHAR(10) NOT NULL, 학과코드 CHAR(2), FOREIGN KEY (학과코드) REFERENCES 학과(학과코드));',
    mssql: 'CREATE TABLE 학과 (학과코드 CHAR(2) PRIMARY KEY, 학과명 NVARCHAR(20) NOT NULL)\nGO\nCREATE TABLE 학생 (학번 INT IDENTITY(1,1) PRIMARY KEY, 이름 NVARCHAR(10) NOT NULL, 학과코드 CHAR(2) REFERENCES 학과(학과코드))'
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-dbreal-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const service = createDbService({ userData: dir, client, dialog: { showMessageBox: async () => ({ response: 0 }) } });
  for (const engine of ['mysql', 'mssql']) {
    const probe = await client.query(engine, { sql: 'SELECT 1' }).catch(error => ({ ok: false, error }));
    if (!probe.ok) { t.diagnostic(`${engine}: 서버가 없거나 계정이 달라 건너뜀`); continue; }
    const inspected = await inspectSchema(client, { engine, schema: schemas[engine] });
    assert.equal(inspected.ok, true, JSON.stringify(inspected.errors));
    const name = `classtime_test_c4_${engine}_${process.pid}`;
    t.after(() => dropDatabase(client, engine, name).catch(() => {}));
    const tools = service.forProblem({ engine, name, schema: schemas[engine], structure: inspected.structure,
      data: { 학과: [['C1', '컴퓨터정보과'], ['C2', '전자과']], 학생: [[null, '홍길동', 'C1'], [null, '김철수', 'C2'], [null, '이영희', null]] } });
    assert.equal((await tools.status()).exists, false);
    assert.equal((await tools.reset()).ok, true, '[DB 만들기]');
    const status = await tools.status();
    assert.deepEqual([status.structure.tables.map(x => x.name), status.counts], [['학과', '학생'], { 학과: 2, 학생: 3 }]);
    assert.equal(status.structure.tables[1].foreignKeys[0].refTable, '학과');
    const table = await tools.table('학생');
    assert.deepEqual([table.columns, table.rows.length, table.rows[2][2]], [['학번', '이름', '학과코드'], 3, null]);

    const N = engine === 'mssql' ? 'N' : '';
    const ran = await tools.query(`UPDATE 학생 SET 이름 = ${N}'홍길순' WHERE 학번 = 1;\nDELETE FROM 학생 WHERE 학과코드 IS NULL;\nINSERT INTO 학과 VALUES ('C3', ${N}'디자인과');\nSELECT s.이름, d.학과명 FROM 학생 s JOIN 학과 d ON d.학과코드 = s.학과코드 ORDER BY s.학번;\nSELECT * FROM 학생 WHERE 1 = 0;`);
    assert.equal(ran.ok, true, JSON.stringify(ran.error));
    assert.deepEqual(ran.items.map(i => i.type === 'rows' ? [i.line, i.columns, i.rows, i.count] : [i.line, i.n]), [
      [1, 1], [2, 1], [3, 1], [4, ['이름', '학과명'], [['홍길순', '컴퓨터정보과'], ['김철수', '전자과']], 2], [5, ['학번', '이름', '학과코드'], [], 0]]);
    const failed = await tools.query("SELECT 1 AS a;\n\nINSERT INTO 학생 (이름, 학과코드) VALUES ('x', 'ZZ');");
    assert.deepEqual([failed.ok, failed.items.length, failed.error.line], [false, 1, 3], '외래키 위반은 3번째 줄');
    assert.deepEqual((await tools.status()).counts, { 학과: 3, 학생: 2 });
    assert.equal((await tools.reset()).ok, true, '[DB 초기화]');
    assert.deepEqual((await tools.status()).counts, { 학과: 2, 학생: 3 });
    assert.deepEqual((await tools.table('학생')).rows.map(r => r[1]), ['홍길동', '김철수', '이영희']);
    await dropDatabase(client, engine, name);
  }
});
