'use strict';
// Competition DB IPC (docs/COMPETITION_DESIGN.md §3–4, C3·C4).
// Teacher:
//   db:inspect      teacher DDL → structure (in a throw-away database)
//   db:provision    create the named database with structure + data on this PC
//   db:import-xlsx  read an Excel workbook chosen in a native dialog
// Student (registered by learning-ipc as student:db, the definition comes from the opened lesson):
//   createDbService().forProblem(definition) → status / reset / table / query
// The registry is historical, not proof of ownership. Require confirmation before replacing
// a pre-existing named database, except resets within one already-approved grading lease.
const fs = require('node:fs/promises');
const path = require('node:path');
const { createDbClient } = require('../core/db/connection.cjs');
const { inspectSchema, provisionDatabase, databaseExists, assertProblemDatabase } = require('../core/db/provision.cjs');
const { exploreDatabase, readTable, runConsole } = require('../core/db/console.cjs');
const { readWorkbook } = require('../core/db/xlsx.cjs');
const { writeAtomic } = require('../core/atomic-file.cjs');
const { withDatabaseOperation } = require('../core/db/operation-lock.cjs');
const { SESSION_DB, withSessionDatabase, recoverSessionDatabase } = require('../core/db/grading-session.cjs');
const { createSessionJournal } = require('../core/db/session-journal.cjs');
const { validateDatabaseReference, captureDatabaseEnvironment } = require('../core/db/grading-preflight.cjs');

const ENGINES = new Set(['mysql', 'mssql']);
const LABEL = { mysql: 'MySQL', mssql: 'SQL Server' };
const connectionHelp = (engine, error) => `${LABEL[engine]}에 연결하지 못했습니다: ${error.message} (앱 설정 › 대회 DB 환경에서 점검하세요)`;

function createDbRegistry(file) {
  const key = (engine, name) => `${engine}:${String(name).toLowerCase()}`;
  const read = async () => { try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return {}; } };
  return {
    async has(engine, name) { return Object.hasOwn(await read(), key(engine, name)); },
    async add(engine, name) { const all = await read(); all[key(engine, name)] = { engine, name, createdAt: new Date().toISOString() }; await writeAtomic(file, JSON.stringify(all, null, 2)); }
  };
}

// Hold a named DB for the whole reset → program → check lifecycle, not just the
// reset IPC. This is a same-process guard; it does not claim cross-PC isolation.
const dbLeases = new Map();
const approvedDbLeases = new Set();
async function withDbLease(engine, name, token, task) {
  const key = engine + ':' + String(name).toLowerCase();
  const active = dbLeases.get(key);
  if (active && active !== token) {
    const error = new Error('같은 DB의 다른 작업이 진행 중입니다. 채점이 끝난 후 다시 시도하세요.');
    error.code = 'DB_BUSY';
    throw error;
  }
  if (token && active !== token) throw new Error('DB 작업 세션이 이미 종료되었습니다.');
  if (active) return task(active);
  const owner = Symbol(key);
  dbLeases.set(key, owner);
  try { return await task(owner); } finally {
    approvedDbLeases.delete(owner);
    if (dbLeases.get(key) === owner) dbLeases.delete(key);
  }
}

function createDbService({ userData, dialog, client = createDbClient(), log = () => {} }) {
  const registry = createDbRegistry(path.join(userData, 'db-registry.json'));
  const journal = createSessionJournal(path.join(userData, 'grading-db-sessions'));
  let busy = false;
  const exclusive = async task => {
    if (busy) throw new Error('다른 DB 작업이 진행 중입니다. 잠시 후 다시 시도하세요.');
    busy = true;
    try { return await task(); } finally { busy = false; }
  };
  const engineOf = value => { if (!ENGINES.has(value)) throw new Error('MySQL 또는 MSSQL을 선택하세요.'); return value; };

  /** The local registry cannot prove the current server DB is the one previously created. */
  async function provision({ engine, name, schema, structure, data }, token = null) {
    return withDbLease(engine, name, token, () => withDatabaseOperation(client,engine,() => provisionUnlocked({ engine, name, schema, structure, data }, token)));
  }

  async function provisionUnlocked({ engine, name, schema, structure, data }, token) {
    if (!name) throw new Error('DB 이름을 먼저 정하세요.');
    try {
      const exists = await databaseExists(client, engine, name);
      if (exists && !approvedDbLeases.has(token)) {
        const decision = await dialog.showMessageBox({ type: 'warning', buttons: ['지우고 다시 만들기', '취소'], defaultId: 1, cancelId: 1,
          message: `${LABEL[engine]}에 이미 "${name}" DB가 있습니다.`, detail: '이 PC의 기록만으로 현재 DB의 소유권을 확인할 수 없습니다. 계속하면 이 DB와 안의 데이터를 모두 지우고 수업 정의대로 다시 만듭니다.' });
        if (decision.response !== 0) return { ok: false, canceled: true, message: '취소했습니다.' };
      }
      const result = await provisionDatabase(client, { engine, name, schema: String(schema ?? ''), structure, data: data || {}, replaceExisting: exists });
      if (result.ok) {
        if (token) approvedDbLeases.add(token);
        await registry.add(engine, name);
      }
      return result;
    } catch (error) {
      log(`DB 만들기 실패: ${error.message}`);
      return { ok: false, message: connectionHelp(engine, error) };
    }
  }

  /** The student's tools for one problem database. `definition` is { engine, name, schema, structure, data }. */
  function forProblem(definition, token = null) {
    const engine = engineOf(definition?.engine), database = String(definition?.name || '');
    if (!database) throw new Error('이 문제에는 DB 이름이 없습니다. 교사에게 문의하세요.');
    assertProblemDatabase(engine,database);
    const ready = !!definition.structure?.tables?.length;
    const notReady = () => { throw new Error('교사가 이 문제의 DB 정의(구조 확인)를 아직 마치지 않았습니다.'); };
    const guarded = task => withDbLease(engine, database, token, task);
    async function checkDatabase(name, sql) {
      const ran = await runConsole(client, { engine, database: name, script: String(sql ?? ''), maxRows: 5000 });
      if (ran.rejected) return { ok: false, message: ran.errors.map(e => e.message).join(' ') };
      if (!ran.ok) return { ok: false, message: ran.error?.message || '검사 쿼리 오류' };
      const rows = ran.items.filter(item => item.type === 'rows').pop();
      if (!rows) return { ok: false, message: '검사 쿼리가 결과 집합을 돌려주지 않았습니다. SELECT로 끝나야 합니다.' };
      return { ok: true, columns: rows.columns, rows: rows.rows, truncated: rows.truncated };
    }
    return {
      engine,
      ready,
      evidence: () => captureDatabaseEnvironment(client, definition),
      ...(!token ? { withGradingLease: (task, { isolated = true } = {}) => {
        if (isolated && database === SESSION_DB) {
          return withDatabaseOperation(client,engine,()=>withSessionDatabase(client, definition, session => task({
            engine, sessionDatabaseName: session.name, reset: session.reset,
            async check(sql) {
              if (!(await session.verify())) return { ok: false, message: '임시 DB 소유권 확인 실패' };
              return checkDatabase(session.name, sql);
            }
          }), { log, journal }));
        }
        return guarded(owner => withDatabaseOperation(client,engine,()=>task(forProblem(definition, owner))));
      } } : {}),
      async status() {
        try { return { engine, name: database, ready, ...(await guarded(() => exploreDatabase(client, { engine, database, schema: definition.schema || '' }))) }; }
        catch (error) { log(`DB 상태 확인 실패: ${error.message}`); return { engine, name: database, ready, connected: false, message: connectionHelp(engine, error) }; }
      },
      reset: () => exclusive(async () => { if (!ready) notReady(); return provision({ engine, name: database, schema: definition.schema, structure: definition.structure, data: definition.data }, token); }),
      async table(name) {
        try { return await guarded(() => readTable(client, { engine, database, table: name })); }
        catch (error) { return { ok: false, message: connectionHelp(engine, error) }; }
      },
      /** C5 grading: the teacher's check query; the last result set as { ok, columns, rows }. */
      async check(sql) {
        try {
          return await guarded(() => checkDatabase(database, sql));
        } catch (error) { return { ok: false, message: connectionHelp(engine, error) }; }
      },
      query: script => exclusive(() => guarded(() => withDatabaseOperation(client,engine,async () => {
        if (!(await databaseExists(client, engine, database))) return { ok: false, items: [], error: { line: null, message: `"${database}" DB가 아직 없습니다. 먼저 [DB 만들기]를 누르세요.` } };
        return runConsole(client, { engine, database, script: String(script ?? '') });
      }))).catch(error => {
        if (/진행 중/.test(error.message)) throw error;
        return { ok: false, items: [], error: { line: null, message: connectionHelp(engine, error) } };
      })
    };
  }

  async function recover(name) {
    return exclusive(async () => {
      if (typeof name !== 'string' || !/^ct_grade_[a-f0-9]{32}$/.test(name)) throw new Error('복구 기록 이름 오류');
      const entry = await journal.read(name);
      if (!entry) return { status:'invalid' };
      return withDbLease(entry.engine, name, null, () => withDatabaseOperation(client,entry.engine,()=>recoverSessionDatabase(client, journal, name, async ({ name, engine }) => {
        const answer = await dialog.showMessageBox({ type:'warning', buttons:['정리','취소'], defaultId:1, cancelId:1,
          message:`${LABEL[engine]}의 종료된 임시 채점 DB ${name}을(를) 정리할까요?`,
          detail:'저장된 소유권 해시와 현재 DB의 소유권 기록, 서버 정보가 일치합니다. 정리하면 해당 임시 DB 데이터가 삭제됩니다. 최종 확인을 다시 수행합니다.' });
        return answer.response === 0;
      })));
    });
  }
  const preflight = (definition, options) => exclusive(() => validateDatabaseReference(client, definition, options));
  return { registry, exclusive, provision, forProblem, engineOf, client, preflight, recoveryRecords: () => journal.list(), recover };
}

function registerDbHandlers(ipcMain, dialog, { userData, client = createDbClient(), log = () => {} }) {
  const service = createDbService({ userData, dialog, client, log });
  const { exclusive, engineOf } = service;

  ipcMain.handle('db:recovery-records', () => service.recoveryRecords());
  ipcMain.handle('db:recover-session', (_event, payload) => service.recover(payload?.name));

  ipcMain.handle('db:inspect', (_event, payload) => exclusive(async () => {
    const engine = engineOf(payload?.engine);
    try { return await inspectSchema(client, { engine, schema: String(payload?.schema ?? '') }); }
    catch (error) { log(`DB 구조 확인 실패: ${error.message}`); return { ok: false, errors: [{ line: null, message: connectionHelp(engine, error) }] }; }
  }));

  ipcMain.handle('db:provision', (_event, payload) => exclusive(async () => {
    const engine = engineOf(payload?.engine), name = String(payload?.name ?? '');
    return service.provision({ engine, name, schema: payload?.schema, structure: payload?.structure, data: payload?.data });
  }));

  ipcMain.handle('db:import-xlsx', async () => {
    const choice = await dialog.showOpenDialog({ title: '엑셀 파일 선택', properties: ['openFile'], filters: [{ name: 'Excel 통합 문서', extensions: ['xlsx'] }] });
    if (choice.canceled || !choice.filePaths[0]) return null;
    const file = choice.filePaths[0];
    if ((await fs.stat(file)).size > 25_000_000) throw new Error('엑셀 파일은 25MB 이하여야 합니다.');
    return { file: path.basename(file), sheets: readWorkbook(await fs.readFile(file)) };
  });

  return service;
}

module.exports = { registerDbHandlers, createDbService, createDbRegistry };
