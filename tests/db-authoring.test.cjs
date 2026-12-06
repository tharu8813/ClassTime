'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { splitStatements, checkSchemaScript } = require('../core/db/sql-script.cjs');
const { mysqlOneLine, parseMysqlXml } = require('../core/db/connection.cjs');
const { inspectSchema, provisionDatabase, insertStatements } = require('../core/db/provision.cjs');
const { readWorkbook, readZip } = require('../core/db/xlsx.cjs');
const { normalizeWorkspace, createWorkspace } = require('../core/workspace.cjs');
const { registerDbHandlers } = require('../electron/db-ipc.cjs');
const data = () => import('../core/db/data.mjs');

const col = (name, family, extra = {}) => ({ name, family, dataType: extra.dataType || { int: 'int', string: 'varchar', date: 'date', datetime: 'datetime', decimal: 'decimal', bit: 'bit', time: 'time', float: 'float' }[family], sqlType: name, nullable: true, auto: false, hasDefault: false, ...extra });
const STRUCTURE = { engine: 'mysql', views: [], tables: [
  { name: '학과', columns: [col('학과코드', 'string', { length: 2, nullable: false }), col('학과명', 'string', { length: 20, nullable: false })], primaryKey: ['학과코드'], uniques: [['학과명']], foreignKeys: [] },
  { name: '학생', columns: [col('학번', 'int', { auto: true, nullable: false }), col('이름', 'string', { length: 10, nullable: false }), col('학과코드', 'string', { length: 2 }), col('재학', 'int', { dataType: 'tinyint', boolean: true, hasDefault: true }), col('가입', 'datetime')],
    primaryKey: ['학번'], uniques: [], foreignKeys: [{ name: 'fk', columns: ['학과코드'], refTable: '학과', refColumns: ['학과코드'] }] }
] };

test('DB 정의 쿼리는 문자열·주석·GO를 고려해 문장으로 나누고 줄 번호를 지킨다', () => {
  const sql = "-- 설명; 무시\nCREATE TABLE a (x VARCHAR(10) DEFAULT 'a;b' /* ; */);\n\n# mysql 주석;\nINSERT INTO a VALUES ('it''s;\nmulti');\nCREATE TABLE `b;c` (y INT)";
  assert.deepEqual(splitStatements('mysql', sql).map(s => s.line), [2, 5, 7]);
  assert.match(splitStatements('mysql', sql)[1].text, /it''s;\nmulti/);
  const ms = 'SET ANSI_NULLS ON\nGO\nCREATE TABLE [a;b] (x INT)\ngo  \nCREATE TABLE c (y NVARCHAR(5) DEFAULT N\'x;y\')';
  assert.deepEqual(splitStatements('mssql', ms).map(s => [s.line, s.text.slice(0, 12)]), [[1, 'SET ANSI_NUL'], [3, 'CREATE TABLE'], [5, 'CREATE TABLE']]);
});

test('DB 정의 쿼리는 테이블 정의만 허용하고 위험한 문과 다른 DB 참조를 막는다', () => {
  const ok = checkSchemaScript('mysql', 'CREATE TABLE user_log (user VARCHAR(10), sp_price INT);\nALTER TABLE user_log ADD INDEX i (user);\nINSERT INTO user_log VALUES (\'exec\', 1);\nCREATE VIEW v AS SELECT * FROM user_log;');
  assert.deepEqual(ok.errors, [], '열 이름 user·문자열 안의 exec는 허용');
  const bad = sql => checkSchemaScript('mssql', sql).errors.map(e => e.message).join(' ');
  assert.match(bad('CREATE DATABASE x'), /DB 생성·삭제·USE/); assert.match(bad('USE master'), /USE/);
  assert.match(bad("EXEC xp_cmdshell 'dir'"), /허용하지 않는 문/);
  assert.match(bad("CREATE TABLE t (a INT); SELECT * FROM OPENROWSET('x','y','z')"), /허용하지 않는 문/);
  assert.match(bad("CREATE VIEW v AS SELECT * FROM OPENROWSET('a','b','c')"), /외부 데이터 접근/);
  assert.match(bad('INSERT INTO master.dbo.t VALUES (1)'), /다른 DB의 개체/);
  assert.deepEqual(checkSchemaScript('mssql', 'CREATE TABLE [dbo].[t] (a INT REFERENCES dbo.u(a))').errors, [], 'dbo 스키마는 허용');
  assert.match(bad('CREATE LOGIN x WITH PASSWORD = \'1\''), /허용하지 않는 문/);
  assert.match(checkSchemaScript('mysql', "CREATE TABLE t (a INT); SELECT LOAD_FILE('c:/x') INTO OUTFILE 'y'").errors[0].message, /허용하지 않는 문/);
  assert.match(checkSchemaScript('mysql', 'CREATE TRIGGER tr BEFORE INSERT ON t FOR EACH ROW SET NEW.a = 1').errors[0].message, /허용하지 않는 문/);
  assert.equal(checkSchemaScript('mysql', '').errors.length, 1);
});

test('엑셀 붙여넣기: 따옴표 안의 탭·줄바꿈, 머리글 인식, 위치 매핑', async () => {
  const { parseClipboardTable, mapPastedRows } = await data();
  assert.deepEqual(parseClipboardTable('a\t"b\tc"\r\n"줄\n바꿈"\t"따옴표""x"""\r\n\t\r\n'), [['a', 'b\tc'], ['줄\n바꿈', '따옴표"x"']]);
  const table = STRUCTURE.tables[1];
  const header = mapPastedRows(table, [['이름', '학번', '없는열'], ['홍길동', '1', 'z']]);
  assert.equal(header.header, true); assert.deepEqual(header.rows, [['1', '홍길동', '', '', '']]); assert.deepEqual(header.unknown, ['없는열']);
  assert.deepEqual(mapPastedRows(table, [['1', '홍길동']]).rows, [['1', '홍길동', '', '', '']]);
});

test('칸 값은 열 형식에 맞게 정규화되고 오류를 알려 준다', async () => {
  const { normalizeCell } = await data();
  const n = (column, value, engine = 'mysql') => normalizeCell(column, value, engine);
  assert.deepEqual(n(col('a', 'int'), '1,234'), { value: '1234' });
  assert.match(n(col('a', 'int', { dataType: 'tinyint' }), '200').error, /범위/);
  assert.deepEqual(n(col('a', 'int', { dataType: 'tinyint' }), '200', 'mssql'), { value: '200' }, 'SQL Server tinyint는 0~255');
  assert.deepEqual(n(col('a', 'int', { dataType: 'int', unsigned: true }), '4294967295'), { value: '4294967295' });
  assert.deepEqual(n(col('a', 'int', { dataType: 'tinyint', boolean: true }), 'TRUE'), { value: '1' });
  assert.match(n(col('a', 'int'), '1.5').error, /정수/);
  assert.match(n(col('a', 'decimal', { precision: 4, scale: 1 }), '1234.5').error, /정수 부분/);
  assert.match(n(col('a', 'decimal', { precision: 4, scale: 1 }), '12.35').error, /소수점/);
  assert.deepEqual(n(col('a', 'decimal', { precision: 4, scale: 1 }), '12.30'), { value: '12.30' });
  assert.deepEqual(n(col('a', 'bit'), '참'), { value: '1' });
  for (const [input, output] of [['2024-3-1', '2024-03-01'], ['2024. 3. 1.', '2024-03-01'], ['2024/03/01', '2024-03-01'], ['45352', '2024-03-01']]) assert.deepEqual(n(col('a', 'date'), input), { value: output });
  assert.match(n(col('a', 'date'), '2024-02-30').error, /날짜/);
  assert.deepEqual(n(col('a', 'datetime'), '2024-03-02 오후 1:05'), { value: '2024-03-02 13:05:00' });
  assert.deepEqual(n(col('a', 'datetime'), '2024-03-02 12:00 AM'), { value: '2024-03-02 00:00:00' });
  assert.deepEqual(n(col('a', 'time'), '9:30'), { value: '09:30:00' });
  assert.match(n(col('a', 'string', { dataType: 'enum', enumValues: ['남', '여'] }), '기타').error, /허용된 값/);
  assert.match(n(col('a', 'string', { length: 4, byteLength: true }), '한글한').error, /바이트/, 'SQL Server varchar는 한글 2바이트');
  assert.deepEqual(n(col('a', 'string', { length: 4 }), '한글한글'), { value: '한글한글' }, 'MySQL·nvarchar는 글자 수');
  assert.match(n(col('a', 'string', { nullable: false }), '').error, /NOT NULL/);
  assert.deepEqual(n(col('a', 'string', { nullable: false, hasDefault: true }), ''), { value: null });
  assert.match(n(col('a', 'other', { sqlType: 'blob' }), 'x').error, /비워 두세요/);
});

test('데이터 검사: 기본키 중복(대소문자 무시)·고유 키·외래키·자동 증가 규칙', async () => {
  const { validateDatabase, insertionOrder } = await data();
  const result = validateDatabase(STRUCTURE, {
    학과: [['C1', '컴퓨터'], ['c1', '전자'], ['C2', '컴퓨터']],
    학생: [['', '홍길동', 'C1', '', ''], ['5', '김철수', 'C9', '', ''], ['', '이영희', null, 'x', '']]
  }, 'mysql');
  const messages = result.errors.map(e => `${e.table}:${e.row}:${e.message}`);
  assert.ok(messages.some(m => /학과:1:.*기본키 값 c1/.test(m)));
  assert.ok(messages.some(m => /학과:2:.*고유 키/.test(m)));
  assert.ok(messages.some(m => /학생:1:.*C9.*학과\.학과코드에 없습니다/.test(m)));
  assert.ok(messages.some(m => /학생:null:.*자동 증가 열은 모두/.test(m)));
  assert.ok(messages.some(m => /학생:2:재학: 정수가 아닙니다/.test(m)));
  assert.equal(validateDatabase(STRUCTURE, { 없음: [] }, 'mysql').errors[0].message, 'DB 정의에 없는 테이블입니다: 없음');
  assert.deepEqual(insertionOrder({ tables: [STRUCTURE.tables[1], STRUCTURE.tables[0]] }).order.map(t => t.name), ['학과', '학생']);
  const cyclic = { tables: [{ name: 'a', columns: [], foreignKeys: [{ columns: [], refTable: 'b', refColumns: [] }] }, { name: 'b', columns: [], foreignKeys: [{ columns: [], refTable: 'a', refColumns: [] }] }] };
  assert.equal(insertionOrder(cyclic).cyclic, true);
});

test('INSERT 문: 자동 증가 생략·IDENTITY_INSERT·DEFAULT·SQL Server 날짜·500행 단위·순환 참조', async () => {
  const { insertionOrder } = await data();
  const rows = Array.from({ length: 501 }, (_v, i) => [null, `학생${i}`, null, null, '2024-03-02 13:05:00']);
  const my = insertStatements('mysql', STRUCTURE, { 학과: [], 학생: rows }, insertionOrder);
  assert.equal(my.length, 2, '500행씩 나눈다');
  assert.match(my[0].text, /^INSERT INTO `학생` \(`이름`, `학과코드`, `재학`, `가입`\) VALUES/, '비어 있는 자동 증가 열은 뺀다');
  assert.match(my[0].text, /\('학생0', NULL, DEFAULT, '2024-03-02 13:05:00'\)/, '기본값 열의 빈 칸은 DEFAULT');
  const ms = insertStatements('mssql', STRUCTURE, { 학과: [['C1', "O'Neil"]], 학생: [['7', '홍', 'C1', '1', '2024-03-02 13:05:00']] }, insertionOrder);
  assert.match(ms[0].text, /INSERT INTO \[학과\] \(\[학과코드\], \[학과명\]\) VALUES\n\(N'C1', N'O''Neil'\)/);
  assert.match(ms[1].text, /^SET IDENTITY_INSERT \[학생\] ON;[\s\S]*N'2024-03-02T13:05:00'[\s\S]*SET IDENTITY_INSERT \[학생\] OFF;$/);
  const cyclic = { tables: [{ name: 'a', columns: [col('x', 'int')], foreignKeys: [{ columns: ['x'], refTable: 'b', refColumns: ['y'] }] }, { name: 'b', columns: [col('y', 'int')], foreignKeys: [{ columns: ['y'], refTable: 'a', refColumns: ['x'] }] }] };
  const statements = insertStatements('mssql', cyclic, { a: [['1']], b: [['1']] }, insertionOrder).map(s => s.text);
  assert.match(statements[0], /NOCHECK CONSTRAINT ALL/); assert.match(statements.at(-1), /WITH CHECK CHECK CONSTRAINT ALL/);
  assert.equal(insertStatements('mysql', cyclic, { a: [['1']], b: [['1']] }, insertionOrder)[0].text, 'SET FOREIGN_KEY_CHECKS = 0');
});

test('구조 확인·DB 만들기는 오류 줄을 알려 주고 실패하면 만들던 DB를 지운다', async () => {
  const calls = [];
  const fake = { execute: async (engine, request) => {
    calls.push(request);
    if (request.statements.some(s => /INTT/.test(s))) return { ok: false, error: { index: 1, line: 2, message: 'bad type' } };
    return { ok: true };
  }, query: async () => ({ ok: true, results: [] }) };
  const failed = await inspectSchema(fake, { engine: 'mssql', schema: 'CREATE TABLE a (x INT)\nGO\n\nCREATE TABLE b (\n y INTT\n)' });
  assert.deepEqual(failed.errors, [{ line: 5, message: 'bad type' }], 'GO 뒤 문장의 시작 줄 4 + 오류 줄 2 - 1');
  assert.match(calls.at(-1).statements[0], /DROP DATABASE \[classtime_check_[0-9a-f]{24}\]/, '확인용 DB는 항상 지운다');
  const unsafe = await inspectSchema(fake, { engine: 'mysql', schema: 'DROP DATABASE x' });
  assert.equal(unsafe.ok, false); assert.equal(calls.filter(c => /classtime_check/.test(c.statements.join())).length, 2, '허용되지 않는 쿼리는 서버에 보내지 않는다');
  const invalid = await provisionDatabase(fake, { engine: 'mysql', name: 'db1', schema: 'CREATE TABLE 학과 (x INT)', structure: STRUCTURE, data: { 학과: [['C1', '']] } });
  assert.equal(invalid.ok, false); assert.match(invalid.message, /데이터 오류/);
  const broken = await provisionDatabase(fake, { engine: 'mysql', name: 'db1', schema: 'CREATE TABLE a (x INT);\nCREATE TABLE b (y INTT)', structure: STRUCTURE, data: {} });
  assert.equal(broken.ok, false); assert.match(broken.message, /^3번째 줄|^2번째 줄/);
  assert.match(calls.at(-1).statements[0], /DROP DATABASE IF EXISTS `db1`/);
  await assert.rejects(provisionDatabase(fake, { engine: 'mysql', name: 'bad name', schema: '', structure: STRUCTURE }), /DB 이름/);
});

test('MySQL 클라이언트 입출력: 한 줄 변환과 XML 결과(NULL·엔티티·줄바꿈)', () => {
  assert.equal(mysqlOneLine("CREATE TABLE t (\n  a VARCHAR(5) DEFAULT 'x\ny',\n  `b\nc` INT\n)"), "CREATE TABLE t (   a VARCHAR(5) DEFAULT 'x\\ny',   `b c` INT )");
  assert.equal(mysqlOneLine("INSERT INTO t VALUES ('it''s\\\\', \"q\")"), "INSERT INTO t VALUES ('it''s\\\\', \"q\")");
  const xml = '<?xml version="1.0"?>\n<resultset statement="SELECT 1"><row>\n<field name="a">x &amp; &lt;y&gt; &#44032;</field>\n<field name="b" xsi:nil="true" />\n<field name="c">a\r\nb</field>\n</row></resultset><resultset statement="x"></resultset>';
  assert.deepEqual(parseMysqlXml(xml), [{ columns: ['a', 'b', 'c'], rows: [['x & <y> 가', null, 'a\nb']], truncated: false, statement: 'SELECT 1' }, { columns: [], rows: [], truncated: false, statement: 'x' }]);
});

test('엑셀에서 만든 .xlsx를 읽는다(한글 시트·날짜 서식·논리값·천 단위 서식)', () => {
  const sheets = readWorkbook(fs.readFileSync(path.join(__dirname, 'fixtures', 'competition-sample.xlsx')));
  assert.deepEqual(sheets.map(s => s.name), ['학과', '학생']);
  assert.deepEqual(sheets[0].rows, [['학과코드', '학과명'], ['C1', '컴퓨터정보과'], ['C2', '전자 & "과"']]);
  assert.deepEqual(sheets[1].rows[1], ['', '홍길동', 'C1', '2008-03-01', '170.5', '2024-03-02 13:05:00', 'TRUE']);
  assert.deepEqual(sheets[1].rows[2], ['', '김철수', 'C2', '2024-03-01', '1234.5', '', '']);
  assert.throws(() => readZip(Buffer.from('not a zip file at all, definitely not')), /xlsx/);
});

test('워크스페이스에 DB 정의를 저장하고 형식이 다른 데이터는 거부한다', async () => {
  const { remapData, databaseSummary } = await import('../src/shared/db-designer.mjs').catch(() => ({}));
  const make = database => { const w = createWorkspace('x'); w.lessons = [{ id: 'l', title: 'l', settings: {}, problems: [{ id: 'p', title: 'p', description: '', type: 'console', points: 1, settings: { language: 'java' }, tests: [], files: [], externalIde: { enabled: true, database } }] }]; return w; };
  const saved = normalizeWorkspace(make({ engine: 'mysql', name: 'school', schema: 'CREATE TABLE 학과 (x INT)', structure: STRUCTURE, data: { 학과: [['C1', '컴퓨터']] } }));
  const db = saved.lessons[0].problems[0].externalIde.database;
  assert.deepEqual(db.structure.tables.map(t => t.name), ['학과', '학생']); assert.deepEqual(db.data, { 학과: [['C1', '컴퓨터']] });
  assert.equal(db.structure.tables[1].columns[3].boolean, true);
  assert.throws(() => normalizeWorkspace(make({ engine: 'mysql', name: 'school', structure: STRUCTURE, data: { 학과: [['C1']] } })), /DB 데이터 행 오류/);
  assert.throws(() => normalizeWorkspace(make({ engine: 'mysql', name: 'school', structure: STRUCTURE, data: { 없음: [] } })), /DB 데이터 오류/);
  assert.throws(() => normalizeWorkspace(make({ engine: 'mysql', name: 'school', structure: { tables: [{ name: 't', columns: [col('a', 'int')], primaryKey: ['nope'] }] } })), /DB 키 구조 오류/);
  if (remapData) {
    const renamed = structuredClone(STRUCTURE); renamed.tables[0].columns = [renamed.tables[0].columns[1], renamed.tables[0].columns[0]]; renamed.tables.pop();
    const remapped = remapData(STRUCTURE, { 학과: [['C1', '컴퓨터']], 학생: [[null, '홍', 'C1', null, null]] }, renamed);
    assert.deepEqual(remapped.data, { 학과: [['컴퓨터', 'C1']] }); assert.deepEqual(remapped.dropped, ['학생']);
    assert.match(databaseSummary({ engine: 'mysql', structure: STRUCTURE, data: { 학과: [['C1', '컴퓨터']] } }), /테이블 2개 · 데이터 1행/);
  }
});

test('DB 만들기 IPC: 같은 이름 DB는 등록 기록과 무관하게 확인하고, 만든 DB는 기록한다', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-dbipc-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const handlers = new Map(); let answer = 1, exists = true; const prompts = [];
  const client = { query: async () => ({ ok: true, results: [{ columns: ['name'], rows: exists ? [['school']] : [] }] }), execute: async () => ({ ok: true }) };
  registerDbHandlers({ handle: (k, f) => handlers.set(k, f) }, { showMessageBox: async options => { prompts.push(options.message); return { response: answer }; } }, { userData: dir, client });
  const payload = { engine: 'mysql', name: 'school', schema: 'CREATE TABLE 학과 (x INT)', structure: { tables: [STRUCTURE.tables[0]] }, data: { 학과: [['C1', '컴퓨터']] } };
  const canceled = await handlers.get('db:provision')({}, payload);
  assert.equal(canceled.canceled, true); assert.match(prompts[0], /이미 "school" DB/);
  answer = 0;
  assert.equal((await handlers.get('db:provision')({}, payload)).ok, true);
  assert.ok(JSON.parse(fs.readFileSync(path.join(dir, 'db-registry.json'), 'utf8'))['mysql:school']);
  answer = 1;
  assert.equal((await handlers.get('db:provision')({}, payload)).canceled, true, '등록 기록은 현재 DB 소유권의 증명이 아니다');
  assert.equal(prompts.length, 3);
  await assert.rejects(handlers.get('db:provision')({}, { ...payload, engine: 'oracle' }), /MySQL 또는 MSSQL/);
});

// Real servers on this PC: MSSQL through Windows authentication, MySQL with the competition
// account. Skipped when a server is missing or the account does not match (e.g. CI).
test('수업 패키지(.classtime)에 담은 DB 정의로 이 PC의 MySQL·SQL Server에 같은 DB가 다시 만들어진다', { skip: process.env.CLASSTIME_CI_NO_LOCAL_DB === '1' || process.platform !== 'win32', timeout: 180_000 }, async t => {
  const { createDbClient } = require('../core/db/connection.cjs');
  const { dropDatabase } = require('../core/db/provision.cjs');
  const { createDistribution, readDistribution } = require('../core/package-engine.cjs');
  const client = createDbClient({ connections: { mssql: { integrated: true } } });
  const schemas = {
    mysql: 'CREATE TABLE 학과 (학과코드 CHAR(2) PRIMARY KEY, 학과명 VARCHAR(20) NOT NULL UNIQUE);\nCREATE TABLE 학생 (학번 INT AUTO_INCREMENT PRIMARY KEY, 이름 VARCHAR(10) NOT NULL, 학과코드 CHAR(2), 재학 TINYINT(1) DEFAULT 1, 가입 DATETIME,\n  FOREIGN KEY (학과코드) REFERENCES 학과(학과코드));',
    mssql: 'CREATE TABLE 학과 (학과코드 CHAR(2) PRIMARY KEY, 학과명 NVARCHAR(20) NOT NULL UNIQUE)\nGO\nCREATE TABLE 학생 (학번 INT IDENTITY(1,1) PRIMARY KEY, 이름 NVARCHAR(10) NOT NULL, 학과코드 CHAR(2) REFERENCES 학과(학과코드), 재학 BIT DEFAULT 1, 가입 DATETIME)'
  };
  for (const engine of ['mysql', 'mssql']) {
    const probe = await client.query(engine, { sql: 'SELECT 1' }).catch(error => ({ ok: false, error }));
    if (!probe.ok) { t.diagnostic(`${engine}: 서버가 없거나 계정이 달라 건너뜀`); continue; }
    const inspected = await inspectSchema(client, { engine, schema: schemas[engine] });
    assert.equal(inspected.ok, true, JSON.stringify(inspected.errors));
    const [dept, student] = inspected.structure.tables;
    assert.deepEqual([dept.primaryKey, dept.uniques, student.foreignKeys[0].refTable, student.columns[0].auto], [['학과코드'], [['학과명']], dept.name, true]);
    const name = `classtime_test_${engine}_${process.pid}`;
    const w = createWorkspace('DB 배포');
    w.lessons = [{ id: 'l', title: 'l', settings: {}, problems: [{ id: 'p', title: 'p', description: '', type: 'console', points: 1, settings: { language: engine === 'mysql' ? 'java' : 'csharp' }, tests: [], files: [],
      externalIde: { enabled: true, database: { engine, name, schema: schemas[engine], structure: inspected.structure,
        data: { [dept.name]: [['C1', '컴퓨터정보과'], ['C2', "전자'과"]], [student.name]: [[null, '홍길동', 'C1', 'true', '2024-03-02 오후 1:05'], [null, '김철수', 'C2', null, '45352'], [null, '줄\n바꿈', null, '0', null]] } } } }] }];
    const encoded = await createDistribution(normalizeWorkspace(w));
    const received = (await readDistribution(encoded.buffer)).workspace.lessons[0].problems[0].externalIde.database;
    t.after(() => dropDatabase(client, engine, name).catch(() => {}));
    const made = await provisionDatabase(client, received);
    assert.equal(made.ok, true, made.message);
    assert.deepEqual(Object.values(made.counts), [2, 3]);
    const rows = await client.query(engine, { database: name, sql: `SELECT s.이름, d.학과명, s.재학, s.가입 FROM 학생 s LEFT JOIN 학과 d ON d.학과코드 = s.학과코드 ORDER BY s.학번` });
    assert.deepEqual(rows.results[0].rows, [['홍길동', '컴퓨터정보과', '1', '2024-03-02 13:05:00'], ['김철수', "전자'과", '1', '2024-03-01 00:00:00'], ['줄\n바꿈', null, '0', null]]);
    assert.equal((await provisionDatabase(client, { ...received, replaceExisting: true })).ok, true, '다시 만들기(DB 초기화)');
    await dropDatabase(client, engine, name);
  }
});
