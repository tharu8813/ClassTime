'use strict';
// Competition DB definition → real database (docs/COMPETITION_DESIGN.md §4).
//   inspectSchema   run the teacher's DDL in a throw-away database and read the structure back
//                   from the server (types, keys, foreign keys exactly as the server understood them)
//   provisionDatabase  drop & re-create the named database, run the DDL, insert the table data
const { randomBytes } = require('node:crypto');
const { checkSchemaScript, quoteIdent, quoteText } = require('./sql-script.cjs');
const { withDatabaseOperation } = require('./operation-lock.cjs');

const loadData = () => import('./data.mjs');
const NAME = /^[\p{L}\p{N}_]{1,64}$/u;

// ---- structure -------------------------------------------------------------
const FAMILIES = {
  int: ['tinyint', 'smallint', 'mediumint', 'int', 'integer', 'bigint', 'year'],
  decimal: ['decimal', 'numeric', 'money', 'smallmoney'], float: ['float', 'double', 'real'],
  bit: ['bit', 'bool', 'boolean'], date: ['date'], datetime: ['datetime', 'datetime2', 'smalldatetime', 'timestamp'], time: ['time'],
  string: ['char', 'varchar', 'nchar', 'nvarchar', 'text', 'ntext', 'tinytext', 'mediumtext', 'longtext', 'enum', 'set', 'json', 'uniqueidentifier', 'datetimeoffset', 'xml', 'sysname']
};
const familyOf = type => Object.entries(FAMILIES).find(([, list]) => list.includes(type))?.[0] || 'other';

function columnFrom(engine, row) {
  const dataType = String(row.dataType).toLowerCase();
  const columnType = String(row.columnType || dataType).toLowerCase();
  const length = row.length === null || row.length === undefined || Number(row.length) < 0 ? null : Number(row.length);
  const precision = row.precision === null || row.precision === undefined ? null : Number(row.precision);
  const scale = row.scale === null || row.scale === undefined ? null : Number(row.scale);
  const column = { name: row.name, dataType, family: familyOf(dataType), nullable: row.nullable === 'YES', auto: !!row.auto, hasDefault: row.hasDefault,
    computed: !!row.computed, length: ['string'].includes(familyOf(dataType)) && length && length < 2 ** 30 ? length : null, precision, scale };
  if (engine === 'mssql' && ['char', 'varchar', 'text'].includes(dataType)) column.byteLength = true;
  if (engine === 'mysql' && /unsigned/.test(columnType)) column.unsigned = true;
  if (engine === 'mysql' && columnType === 'tinyint(1)') column.boolean = true;
  if (engine === 'mysql' && dataType === 'bit' && /^bit\(1\)$/.test(columnType)) column.family = 'bit';
  if (['enum', 'set'].includes(dataType)) column.enumValues = [...columnType.matchAll(/'((?:[^']|'')*)'/g)].map(m => m[1].replace(/''/g, "'"));
  column.sqlType = engine === 'mysql' ? columnType : `${dataType}${column.length ? `(${column.length})` : length === -1 ? '(max)' : ['decimal', 'numeric'].includes(dataType) ? `(${precision},${scale})` : ''}`;
  if (column.computed) column.family = 'other';
  return column;
}

const rowsOf = (result, index) => {
  const set = result.results[index] || { columns: [], rows: [] };
  return set.rows.map(values => Object.fromEntries(set.columns.map((name, i) => [name, values[i]])));
};

const MYSQL_INTROSPECT = [
  "SELECT TABLE_NAME AS name, TABLE_TYPE AS type FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()",
  "SELECT TABLE_NAME AS tableName, COLUMN_NAME AS name, DATA_TYPE AS dataType, COLUMN_TYPE AS columnType, IS_NULLABLE AS nullable, CHARACTER_MAXIMUM_LENGTH AS length, NUMERIC_PRECISION AS `precision`, NUMERIC_SCALE AS scale, EXTRA AS extra, COLUMN_DEFAULT AS defaultValue, IF(COLUMN_DEFAULT IS NULL, 0, 1) AS hasDefault FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME, ORDINAL_POSITION",
  "SELECT k.TABLE_NAME AS tableName, k.CONSTRAINT_NAME AS name, c.CONSTRAINT_TYPE AS type, k.COLUMN_NAME AS columnName, k.REFERENCED_TABLE_NAME AS refTable, k.REFERENCED_COLUMN_NAME AS refColumn FROM information_schema.KEY_COLUMN_USAGE k JOIN information_schema.TABLE_CONSTRAINTS c ON c.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND c.TABLE_NAME = k.TABLE_NAME AND c.CONSTRAINT_NAME = k.CONSTRAINT_NAME WHERE k.TABLE_SCHEMA = DATABASE() ORDER BY k.TABLE_NAME, k.CONSTRAINT_NAME, k.ORDINAL_POSITION"
];
const MSSQL_INTROSPECT = [
  "SELECT TABLE_NAME AS name, TABLE_TYPE AS type FROM INFORMATION_SCHEMA.TABLES",
  "SELECT c.TABLE_NAME AS tableName, c.COLUMN_NAME AS name, c.DATA_TYPE AS dataType, c.DATA_TYPE AS columnType, c.IS_NULLABLE AS nullable, c.CHARACTER_MAXIMUM_LENGTH AS length, c.NUMERIC_PRECISION AS [precision], c.NUMERIC_SCALE AS scale, COLUMNPROPERTY(OBJECT_ID(QUOTENAME(c.TABLE_SCHEMA) + '.' + QUOTENAME(c.TABLE_NAME)), c.COLUMN_NAME, 'IsIdentity') AS isIdentity, COLUMNPROPERTY(OBJECT_ID(QUOTENAME(c.TABLE_SCHEMA) + '.' + QUOTENAME(c.TABLE_NAME)), c.COLUMN_NAME, 'IsComputed') AS isComputed, CASE WHEN c.COLUMN_DEFAULT IS NULL THEN 0 ELSE 1 END AS hasDefault FROM INFORMATION_SCHEMA.COLUMNS c ORDER BY c.TABLE_NAME, c.ORDINAL_POSITION",
  "SELECT tc.TABLE_NAME AS tableName, tc.CONSTRAINT_NAME AS name, tc.CONSTRAINT_TYPE AS type, k.COLUMN_NAME AS columnName, NULL AS refTable, NULL AS refColumn FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS tc JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE k ON k.CONSTRAINT_NAME = tc.CONSTRAINT_NAME AND k.TABLE_SCHEMA = tc.TABLE_SCHEMA AND k.TABLE_NAME = tc.TABLE_NAME WHERE tc.CONSTRAINT_TYPE IN ('PRIMARY KEY', 'UNIQUE') ORDER BY tc.TABLE_NAME, tc.CONSTRAINT_NAME, k.ORDINAL_POSITION",
  "SELECT OBJECT_NAME(fkc.parent_object_id) AS tableName, fk.name AS name, 'FOREIGN KEY' AS type, pc.name AS columnName, OBJECT_NAME(fkc.referenced_object_id) AS refTable, rc.name AS refColumn FROM sys.foreign_key_columns fkc JOIN sys.foreign_keys fk ON fk.object_id = fkc.constraint_object_id JOIN sys.columns pc ON pc.object_id = fkc.parent_object_id AND pc.column_id = fkc.parent_column_id JOIN sys.columns rc ON rc.object_id = fkc.referenced_object_id AND rc.column_id = fkc.referenced_column_id ORDER BY fk.name, fkc.constraint_column_id"
];

/** Read the structure of `database` from the server. Tables keep the order of the CREATE TABLE statements. */
async function introspect(client, engine, database, schemaText = '') {
  const result = await client.query(engine, { database, sql: engine === 'mysql' ? MYSQL_INTROSPECT : MSSQL_INTROSPECT, maxRows: 100_000 });
  if (!result.ok) throw new Error(`구조를 읽지 못했습니다: ${result.error?.message}`);
  const tableRows = rowsOf(result, 0), columnRows = rowsOf(result, 1);
  const keyRows = engine === 'mysql' ? rowsOf(result, 2) : [...rowsOf(result, 2), ...rowsOf(result, 3)];
  const order = name => { const i = schemaText.toLowerCase().search(new RegExp(`create\\s+table\\s+(?:if\\s+not\\s+exists\\s+)?(?:\\[?dbo\\]?\\.)?[\\[\`"]?${name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\]\`"]?(?=[\\s(])`, 'u')); return i < 0 ? Infinity : i; };
  const tables = tableRows.filter(t => /base table/i.test(t.type)).map(t => t.name).sort((a, b) => order(a) - order(b) || a.localeCompare(b));
  const views = tableRows.filter(t => /view/i.test(t.type)).map(t => t.name).sort();
  return {
    engine,
    tables: tables.map(name => {
      const columns = columnRows.filter(c => c.tableName === name).map(c => columnFrom(engine, {
        ...c, auto: engine === 'mysql' ? /auto_increment/i.test(c.extra || '') : c.isIdentity === '1', computed: engine === 'mssql' ? c.isComputed === '1' : /generated/i.test(c.extra || ''),
        hasDefault: c.hasDefault === '1' || /default_generated/i.test(c.extra || '')
      }));
      const keys = keyRows.filter(k => k.tableName === name);
      const groups = new Map();
      for (const key of keys) {
        const id = `${key.type}:${key.name}`;
        if (!groups.has(id)) groups.set(id, { type: key.type, name: key.name, columns: [], refTable: key.refTable, refColumns: [] });
        const group = groups.get(id); group.columns.push(key.columnName); if (key.refColumn) group.refColumns.push(key.refColumn);
      }
      const all = [...groups.values()];
      return { name, columns,
        primaryKey: all.find(g => g.type === 'PRIMARY KEY')?.columns || [],
        uniques: all.filter(g => g.type === 'UNIQUE').map(g => g.columns),
        foreignKeys: all.filter(g => g.type === 'FOREIGN KEY' && g.refTable).map(g => ({ name: g.name, columns: g.columns, refTable: g.refTable, refColumns: g.refColumns })) };
    }),
    views
  };
}

// ---- statements -------------------------------------------------------------
function createDatabaseStatements(engine, name) {
  if (engine === 'mysql') return [`DROP DATABASE IF EXISTS ${quoteIdent('mysql', name)}`, `CREATE DATABASE ${quoteIdent('mysql', name)} DEFAULT CHARACTER SET utf8mb4`];
  return [`IF DB_ID(${quoteText('mssql', name)}) IS NOT NULL BEGIN ALTER DATABASE ${quoteIdent('mssql', name)} SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE ${quoteIdent('mssql', name)}; END`,
    `CREATE DATABASE ${quoteIdent('mssql', name)}`];
}
function dropDatabaseStatement(engine, name) {
  return engine === 'mysql' ? `DROP DATABASE IF EXISTS ${quoteIdent('mysql', name)}`
    : `IF DB_ID(${quoteText('mssql', name)}) IS NOT NULL BEGIN ALTER DATABASE ${quoteIdent('mssql', name)} SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE ${quoteIdent('mssql', name)}; END`;
}
function literal(engine, column, value) {
  // An empty cell in a column with a DEFAULT means "use the default", as the teacher would expect.
  if (value === null) return column.hasDefault ? 'DEFAULT' : 'NULL';
  if (['int', 'decimal', 'float', 'bit'].includes(column.family)) return value;
  // SQL Server reads 'YYYY-MM-DDTHH:MM:SS' the same way under every DATEFORMAT/language.
  if (engine === 'mssql' && column.family === 'datetime') return quoteText('mssql', value.replace(' ', 'T'));
  return quoteText(engine, value);
}
/** INSERT statements (parents first). Returns [{ text, table, firstRow }]. */
function insertStatements(engine, structure, data, insertionOrder) {
  const { order, cyclic } = insertionOrder(structure);
  const statements = [];
  if (cyclic && engine === 'mysql') statements.push({ text: 'SET FOREIGN_KEY_CHECKS = 0', table: null });
  if (cyclic && engine === 'mssql') for (const table of order) statements.push({ text: `ALTER TABLE ${quoteIdent('mssql', table.name)} NOCHECK CONSTRAINT ALL`, table: table.name });
  for (const table of order) {
    const rows = data[table.name] || [];
    if (!rows.length) continue;
    // Generated identity columns are left out; given ones need IDENTITY_INSERT on SQL Server.
    const used = table.columns.map((column, i) => ({ column, i })).filter(({ column, i }) => !column.computed && !(column.auto && rows.every(row => row[i] === null)));
    const identity = engine === 'mssql' && used.some(({ column }) => column.auto);
    for (let start = 0; start < rows.length; start += 500) {
      const chunk = rows.slice(start, start + 500);
      const values = chunk.map(row => `(${used.map(({ column, i }) => literal(engine, column, row[i])).join(', ')})`).join(',\n');
      let text = `INSERT INTO ${quoteIdent(engine, table.name)} (${used.map(({ column }) => quoteIdent(engine, column.name)).join(', ')}) VALUES\n${values}`;
      if (identity) text = `SET IDENTITY_INSERT ${quoteIdent('mssql', table.name)} ON;\n${text};\nSET IDENTITY_INSERT ${quoteIdent('mssql', table.name)} OFF;`;
      statements.push({ text, table: table.name, firstRow: start });
    }
  }
  if (cyclic && engine === 'mysql') statements.push({ text: 'SET FOREIGN_KEY_CHECKS = 1', table: null });
  // WITH CHECK re-validates every row, so SQL Server still rejects broken references.
  if (cyclic && engine === 'mssql') for (const table of order) statements.push({ text: `ALTER TABLE ${quoteIdent('mssql', table.name)} WITH CHECK CHECK CONSTRAINT ALL`, table: table.name });
  return statements;
}

function locate(statements, error) {
  const failed = statements[error?.index];
  if (!failed) return error?.message || '알 수 없는 오류';
  if (failed.line) return `${failed.line + Math.max(0, (error.line || 1) - 1)}번째 줄: ${error.message}`;
  if (failed.table) return `${failed.table} 데이터(${(failed.firstRow ?? 0) + 1}행부터): ${error.message}`;
  return error.message;
}

/**
 * MySQL accepts `col INT REFERENCES t(x)` but silently creates no foreign key (only the table-level
 * FOREIGN KEY (...) REFERENCES form works). Warn when a CREATE TABLE mentions REFERENCES more often
 * than the server created foreign keys for that table.
 */
function schemaWarnings(engine, statements, structure) {
  const warnings = [];
  if (engine !== 'mysql') return warnings;
  for (const statement of statements) {
    const match = /^\s*create\s+table\s+(?:if\s+not\s+exists\s+)?[`"]?([^\s`"(]+)[`"]?/i.exec(statement.text);
    if (!match) continue;
    const references = (statement.text.match(/\breferences\b/gi) || []).length;
    const table = structure.tables.find(t => t.name.toLowerCase() === match[1].toLowerCase());
    if (table && references > table.foreignKeys.length) {
      warnings.push({ line: statement.line, message: `${table.name}: MySQL은 열 뒤에 바로 쓴 REFERENCES를 무시해 외래키가 만들어지지 않았습니다. FOREIGN KEY (열) REFERENCES 테이블(열) 형식으로 따로 쓰세요.` });
    }
  }
  return warnings;
}

const SYSTEM_DATABASES = {
  mysql: new Set(['mysql', 'sys', 'information_schema', 'performance_schema', 'ndbinfo']),
  mssql: new Set(['master', 'model', 'msdb', 'tempdb', 'distribution', 'mssqlsystemresource'])
};
function assertProblemDatabase(engine, name) {
  if (!Object.hasOwn(SYSTEM_DATABASES, engine)) throw new Error('지원하지 않는 DB입니다.');
  if (typeof name !== 'string' || !NAME.test(name)) throw new Error('DB 이름은 문자·숫자·밑줄 64자 이내로 정하세요.');
  if (SYSTEM_DATABASES[engine].has(name.toLowerCase())) throw new Error('시스템 DB는 수업 DB로 사용할 수 없습니다.');
}

/**
 * Run the DDL in a temporary database and return the structure the server built.
 * Returns { ok, structure } or { ok:false, errors:[{ line, message }] }.
 */
async function inspectSchema(client, definition) {
  return withDatabaseOperation(client, definition.engine, () => inspectSchemaLocked(client, definition));
}
async function inspectSchemaLocked(client, { engine, schema }) {
  const checked = checkSchemaScript(engine, schema);
  if (checked.errors.length) return { ok: false, errors: checked.errors };
  const scratch = `classtime_check_${randomBytes(12).toString('hex')}`;
  if (engine === 'mssql' && client.assertMssqlServerPolicy) await client.assertMssqlServerPolicy();
  if (engine === 'mssql' && client.prepareMssqlReset) await client.prepareMssqlReset();
  if (engine === 'mysql' && client.prepareMysqlReset) await client.prepareMysqlReset(scratch);
  const created = await client.execute(engine, { database: engine === 'mssql' ? 'master' : null, statements: createDatabaseStatements(engine, scratch) });
  if (!created.ok) return { ok: false, errors: [{ line: null, message: `확인용 DB를 만들지 못했습니다: ${created.error?.message}` }] };
  try {
    const statements = checked.statements.map(s => ({ text: s.text, line: s.line }));
    const ran = await require('./scoped-access.cjs').withDatabaseAccess(client, engine, scratch,
      restricted => restricted.execute(engine, { database: scratch, statements: statements.map(s => s.text), transaction: engine === 'mssql' }));
    if (!ran.ok) {
      const failed = statements[ran.error?.index];
      return { ok: false, errors: [{ line: failed ? failed.line + Math.max(0, (ran.error.line || 1) - 1) : null, message: ran.error?.message || '실행 오류' }] };
    }
    const structure = await require('./scoped-access.cjs').withDatabaseAccess(client, engine, scratch,
      restricted => introspect(restricted, engine, scratch, schema));
    if (!structure.tables.length) return { ok: false, errors: [{ line: null, message: '만들어진 테이블이 없습니다.' }] };
    return { ok: true, structure, warnings: schemaWarnings(engine, checked.statements, structure) };
  } finally {
    await dropDatabase(client, engine, scratch);
  }
}

/**
 * Drop and re-create `name`, run the DDL and insert the data. On failure the half-built database is
 * removed. Returns { ok, counts } or { ok:false, message, errors }.
 */
async function provisionDatabase(client, definition) {
  return withDatabaseOperation(client, definition.engine, () => provisionDatabaseLocked(client, definition));
}
async function provisionDatabaseLocked(client, { engine, name, schema, structure, data }) {
  assertProblemDatabase(engine, name);
  const checked = checkSchemaScript(engine, schema);
  if (checked.errors.length) return { ok: false, message: 'DB 정의 쿼리에 허용되지 않는 문이 있습니다.', errors: checked.errors };
  const { validateDatabase, insertionOrder } = await loadData();
  const validated = validateDatabase(structure, data || {}, engine);
  if (validated.errors.length) return { ok: false, message: `데이터 오류 ${validated.errors.length}건`, errors: validated.errors };
  // Check server policy before the existing destructive reset, not after dropping the DB.
  if (engine === 'mssql' && client.assertMssqlServerPolicy) await client.assertMssqlServerPolicy();
  if (engine === 'mssql' && client.prepareMssqlReset) await client.prepareMssqlReset();
  if (engine === 'mysql' && client.prepareMysqlReset) await client.prepareMysqlReset(name);
  else if (engine === 'mysql' && client.assertMysqlPolicy) await client.assertMysqlPolicy(name);
  const created = await client.execute(engine, { database: engine === 'mssql' ? 'master' : null, statements: createDatabaseStatements(engine, name) });
  if (!created.ok) return { ok: false, message: `DB를 만들지 못했습니다: ${created.error?.message}` };
  const statements = [...checked.statements.map(s => ({ text: s.text, line: s.line })), ...insertStatements(engine, structure, validated.data, insertionOrder)];
  let ran;
  try {
    ran = await require('./scoped-access.cjs').withDatabaseAccess(client, engine, name,
      restricted => restricted.execute(engine, { database: name, statements: statements.map(s => s.text), transaction: engine === 'mssql' }));
  } catch (error) {
    // No retry with administrator privileges. Follow the existing failed-initialization cleanup.
    await dropDatabase(client, engine, name).catch(() => {});
    return { ok: false, message: error.message };
  }
  if (!ran.ok) {
    await dropDatabase(client, engine, name).catch(() => {});
    return { ok: false, message: locate(statements, ran.error) };
  }
  // Count rows so the caller can confirm everything arrived.
  const tables = structure.tables.map(t => t.name);
  const counted = await require('./scoped-access.cjs').withDatabaseAccess(client, engine, name,
    restricted => restricted.query(engine, { database: name, sql: tables.map(t => `SELECT COUNT(*) AS n FROM ${quoteIdent(engine, t)}`) }));
  const counts = Object.fromEntries(tables.map((t, i) => [t, counted.ok ? Number(counted.results[i]?.rows?.[0]?.[0] ?? 0) : null]));
  return { ok: true, counts };
}

async function databaseExists(client, engine, name) {
  assertProblemDatabase(engine, name);
  const result = await client.query(engine, { database: engine === 'mssql' ? 'master' : null,
    sql: engine === 'mysql' ? `SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ${quoteText('mysql', name)}` : `SELECT name FROM sys.databases WHERE name = ${quoteText('mssql', name)}` });
  if (!result.ok) throw new Error(result.error?.message || 'DB 목록을 읽지 못했습니다.');
  return (result.results[0]?.rows?.length || 0) > 0;
}

async function dropDatabase(client, engine, name) {
  return withDatabaseOperation(client, engine, () => dropDatabaseLocked(client, engine, name));
}
async function dropDatabaseLocked(client, engine, name) {
  assertProblemDatabase(engine, name);
  if (engine === 'mssql' && client.prepareMssqlReset) await client.prepareMssqlReset();
  if (engine === 'mysql' && client.prepareMysqlReset) await client.prepareMysqlReset(name);
  const result = await client.execute(engine, { database: engine === 'mssql' ? 'master' : null, statements: [dropDatabaseStatement(engine, name)] });
  if (result.ok && engine === 'mysql' && client.releaseMysqlAccess) await client.releaseMysqlAccess(name);
  return result;
}

module.exports = { inspectSchema, provisionDatabase, introspect, databaseExists, dropDatabase, insertStatements, familyOf, assertProblemDatabase };
