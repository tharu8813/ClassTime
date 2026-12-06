'use strict';
// Student DB tools (docs/COMPETITION_DESIGN.md §3, C4): the problem database's explorer and a query
// console like SSMS / MySQL Workbench. Everything runs on the problem's own database only.
const { checkConsoleScript, splitMssqlBatches, quoteIdent } = require('./sql-script.cjs');
const { introspect, databaseExists } = require('./provision.cjs');
const { ROWCOUNT_MARKER } = require('./connection.cjs');
const { withDatabaseOperation } = require('./operation-lock.cjs');

const MAX_ROWS = 1000;
const TABLE_ROWS = 200;
const firstWord = text => (/^\s*(\w+)/.exec(text)?.[1] || '').toLowerCase();
const CHANGES_ROWS = new Set(['insert', 'update', 'delete', 'replace', 'merge']);
const RETURNS_ROWS = /^\s*(?:select|with|show|desc|describe|explain)\b/i;

/** Structure + row counts of the problem database; { exists:false } when it has not been created yet. */
async function exploreDatabase(client, options) {
  return withDatabaseOperation(client, options.engine, () => exploreDatabaseLocked(client, options));
}
async function exploreDatabaseLocked(client, { engine, database, schema = '' }) {
  if (!(await databaseExists(client, engine, database))) return { exists: false };
  if (client.withDatabaseAccess) return client.withDatabaseAccess(engine, database, scoped => exploreExistingDatabase(scoped, { engine, database, schema }));
  return exploreExistingDatabase(client, { engine, database, schema });
}
async function exploreExistingDatabase(client, { engine, database, schema }) {
  const structure = await introspect(client, engine, database, schema);
  const tables = structure.tables.map(t => t.name);
  let counts = {};
  if (tables.length) {
    const counted = await client.query(engine, { database, sql: tables.map(t => `SELECT COUNT(*) AS n FROM ${quoteIdent(engine, t)}`) });
    counts = Object.fromEntries(tables.map((t, i) => [t, counted.ok ? Number(counted.results[i]?.rows?.[0]?.[0] ?? 0) : null]));
  }
  return { exists: true, structure, counts };
}

/** First rows of one table or view (the name is quoted, never spliced). */
async function readTable(client, { engine, database, table, limit = TABLE_ROWS }) {
  if (typeof table !== 'string' || !table || table.length > 128) throw new Error('테이블 이름이 올바르지 않습니다.');
  if (client.withDatabaseAccess) return client.withDatabaseAccess(engine, database, scoped => readTable(scoped, { engine, database, table, limit }));
  const name = quoteIdent(engine, table);
  const sql = engine === 'mssql' ? `SELECT TOP (${limit + 1}) * FROM ${name}` : `SELECT * FROM ${name} LIMIT ${limit + 1}`;
  const result = await client.query(engine, { database, sql, maxRows: limit + 1 });
  if (!result.ok) return { ok: false, message: result.error?.message || '조회하지 못했습니다.' };
  const set = result.results[0] || { columns: [], rows: [] };
  let columns = set.columns;
  if (!columns.length && engine === 'mysql') columns = await client.columnNames(engine, { database, sql }) || [];
  return { ok: true, sql: engine === 'mssql' ? `SELECT TOP (${limit}) * FROM ${name}` : `SELECT * FROM ${name} LIMIT ${limit}`, columns, rows: set.rows.slice(0, limit), truncated: set.rows.length > limit };
}

/**
 * Run a console script. Returns { ok, items, error, elapsedMs } where items are, in order,
 *   { type:'rows', line, columns, rows, truncated, count }   result set
 *   { type:'count', line, n }                                rows changed by INSERT/UPDATE/DELETE
 *   { type:'done', line, text }                              statement without rows (DDL)
 *   { type:'message', text }                                 PRINT (SQL Server)
 * and error = { line, message, number } points at the line of the student's script.
 */
async function runConsole(client, { engine, database, script, maxRows = MAX_ROWS, timeoutSeconds = 60 }) {
  const checked = checkConsoleScript(engine, script);
  if (checked.errors.length) return { ok: false, rejected: true, items: [], error: checked.errors[0], errors: checked.errors };
  if (client.withDatabaseAccess) return client.withDatabaseAccess(engine, database, scoped => runConsole(scoped, { engine, database, script, maxRows, timeoutSeconds }));
  const started = Date.now();
  const items = [];
  let error = null;
  if (engine === 'mssql') {
    // Each statement in its own batch (exact lines; CREATE VIEW must start a batch). Variables only
    // live inside one batch, so a script that DECLAREs runs in GO batches like SSMS.
    const usesVariables = checked.statements.some(s => /^\s*declare\b/i.test(s.text));
    const batches = usesVariables ? splitMssqlBatches(script) : checked.statements.map(s => ({ text: s.text, line: s.line }));
    const ran = await client.console('mssql', { database, batches: batches.map(b => b.text), maxRows, timeoutSeconds });
    for (const event of ran.events || []) {
      const last = items[items.length - 1];
      if (event.type === 'rows') {
        const set = ran.results[event.set] || { columns: [], rows: [] };
        items.push({ type: 'rows', line: batches[event.batch]?.line ?? null, columns: set.columns, rows: set.rows, truncated: !!set.truncated, count: null, batch: event.batch });
      } else if (event.type === 'count') {
        // SQL Server reports a SELECT's row count right after its result set.
        if (last?.type === 'rows' && last.count === null && last.batch === event.batch) last.count = event.n;
        else items.push({ type: 'count', line: batches[event.batch]?.line ?? null, n: event.n, batch: event.batch });
      } else if (event.type === 'message') items.push({ type: 'message', text: event.text, batch: event.batch });
    }
    // Statements without output (CREATE TABLE …) still get a line, as in MySQL.
    if (!usesVariables) {
      const executed = ran.ok ? batches.length : Math.max(0, ran.error?.index ?? 0);
      const seen = new Set(items.map(item => item.batch));
      for (let i = executed - 1; i >= 0; i--) {
        if (seen.has(i)) continue;
        const at = items.findIndex(item => item.batch !== undefined && item.batch > i);
        const done = { type: 'done', line: batches[i].line, text: batches[i].text.replace(/\s+/g, ' ').slice(0, 60), batch: i };
        if (at < 0) items.push(done); else items.splice(at, 0, done);
      }
    }
    for (const item of items) delete item.batch;
    if (!ran.ok) {
      const batch = batches[ran.error?.index];
      error = { line: batch ? batch.line + Math.max(0, (ran.error.line || 1) - 1) : null, message: ran.error?.message || '실행 오류', number: ran.error?.number ?? null };
    }
  } else {
    const statements = checked.statements;
    const ran = await client.console('mysql', { database, statements: statements.map(s => s.text), maxRows, timeoutSeconds });
    let index = 0, pending = [];
    for (const set of ran.results) {
      if (set.columns[0] === ROWCOUNT_MARKER) {
        const statement = statements[index];
        if (pending.length) items.push(...pending);
        else if (CHANGES_ROWS.has(firstWord(statement.text))) items.push({ type: 'count', line: statement.line, n: Number(set.rows[0]?.[0] ?? 0) });
        else items.push({ type: 'done', line: statement.line, text: statement.text.replace(/\s+/g, ' ').slice(0, 60) });
        pending = []; index++;
      } else {
        const statement = statements[index];
        pending.push({ type: 'rows', line: statement?.line ?? null, columns: set.columns, rows: set.rows, truncated: !!set.truncated, count: set.truncated ? null : set.rows.length, sql: statement?.text });
      }
    }
    // mysql --xml leaves out column names when a result is empty; ask for them once more.
    let lookups = 0;
    for (const item of items) {
      if (item.type === 'rows' && !item.columns.length && RETURNS_ROWS.test(item.sql || '') && lookups++ < 5) item.columns = await client.columnNames('mysql', { database, sql: item.sql }) || [];
      delete item.sql;
    }
    if (!ran.ok) {
      const failed = ran.error?.scriptLine ? statements[Math.floor((ran.error.scriptLine - 1) / 2)] : null;
      error = { line: failed?.line ?? null, message: ran.error?.message || '실행 오류', number: ran.error?.number ?? null };
    }
  }
  return { ok: !error, items, error, elapsedMs: Date.now() - started };
}

module.exports = { exploreDatabase, readTable, runConsole, MAX_ROWS, TABLE_ROWS };
