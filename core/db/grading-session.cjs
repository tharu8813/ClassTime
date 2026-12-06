'use strict';
const { randomBytes, createHash } = require('node:crypto');
const { validProof } = require('./session-journal.cjs');
const { provisionDatabase, databaseExists, dropDatabase } = require('./provision.cjs');
const { quoteIdent, quoteText } = require('./sql-script.cjs');

// Explicit teacher opt-in: use this literal as the database name in the problem
// definition and connection strings. Ordinary named DB projects remain unchanged.
const SESSION_DB = 'CLASSTIME_SESSION_DB';
const SOURCE_EXT = /\.(?:java|cs|config|properties|settings|json|xml|edmx|sql)$/i;

function bindSessionDatabase(files, name) {
  if (!/^ct_grade_[0-9a-f]{32}$/.test(name)) throw new Error('임시 채점 DB 이름 오류');
  let bindings = 0;
  const bound = files.map(file => {
    if (!SOURCE_EXT.test(file.path) || typeof file.content !== 'string') return file;
    const content = file.content.replace(/\bCLASSTIME_SESSION_DB\b/g, () => { bindings++; return name; });
    return content === file.content ? file : { ...file, content };
  });
  if (!bindings) throw new Error('임시 채점 DB 연결 이름(CLASSTIME_SESSION_DB)을 프로젝트에서 찾지 못했습니다.');
  return bound;
}

const digest = value => createHash('sha256').update(value).digest('hex');
async function endpointProof(client, engine) {
  if (typeof client.connection !== 'function') return null;
  const c = client.connection(engine);
  const query = engine === 'mysql' ? 'SELECT @@server_uuid' : "SELECT CONVERT(nvarchar(128), SERVERPROPERTY('ServerName'))";
  const r = await client.query(engine, { database: engine === 'mssql' ? 'master' : null, sql: query, maxRows: 2 });
  const identity = r.results?.[0]?.rows?.[0]?.[0];
  if (!r.ok || typeof identity !== 'string' || !identity.trim()) return null;
  return digest(JSON.stringify([engine, engine === 'mysql' ? [c.host, c.port] : [c.server], identity]));
}
async function inspectRecovery(client, record) {
  if (!record || !/^ct_grade_[a-f0-9]{32}$/.test(record.name) || !['mysql','mssql'].includes(record.engine)) return { status:'invalid' };
  if (record.owner !== 'stopped') return { status:'active-or-unknown' };
  if (!validProof(record.proof)) return { status:'unverified' };
  const { engine, name, proof } = record;
  if (await endpointProof(client, engine) !== proof.endpoint) return { status:'different-server' };
  if (!(await databaseExists(client, engine, name))) return { status:'absent' };
  const result = await client.query(engine, { database:name, sql:'SELECT owner_token FROM ' + quoteIdent(engine, proof.marker), maxRows:2 });
  const rows = result.results?.[0]?.rows;
  if (!result.ok || rows?.length !== 1 || typeof rows[0]?.[0] !== 'string' || !/^[a-f0-9]{64}$/.test(rows[0][0]) || digest(rows[0][0]) !== proof.digest) return { status:'unverified' };
  return { status:'verified' };
}
// Recovery never acts on a name prefix or local journal alone. The caller supplies
// an explicit confirmation, after which the current record and marker are checked again.
async function recoverSessionDatabase(client, journal, name, confirm) {
  const before = await journal.read(name);
  const inspected = await inspectRecovery(client, before);
  if (inspected.status === 'absent') { await journal.forget(name); return { status:'record-cleared' }; }
  if (inspected.status !== 'verified') return inspected;
  if (!(await confirm({ name:before.name, engine:before.engine }))) return { status:'canceled' };
  const current = await journal.read(name);
  if (!current || JSON.stringify(current) !== JSON.stringify(before)) return { status:'record-changed' };
  const rechecked = await inspectRecovery(client, current);
  if (rechecked.status !== 'verified') return rechecked;
  const dropped = await dropDatabase(client, current.engine, name);
  if (!dropped.ok || await databaseExists(client, current.engine, name)) return { status:'cleanup-failed' };
  await journal.forget(name);
  return { status:'cleaned' };
}

async function withSessionDatabase(client, definition, task, { log = () => {}, journal = null } = {}) {
  const engine = definition.engine;
  const name = 'ct_grade_' + randomBytes(16).toString('hex');
  const marker = 'ct_owner_' + randomBytes(16).toString('hex');
  const secret = randomBytes(32).toString('hex');
  const table = quoteIdent(engine, marker);
  let owned = false, active = true, resetting = false;
  let proof = null;
  const record = state => journal?.record({ name, engine, state, proof });
  const matches = async () => {
    if (!owned || !(await databaseExists(client, engine, name))) return false;
    const result = await client.query(engine, { database: name, sql: 'SELECT owner_token FROM ' + table, maxRows: 2 });
    const rows = result.results?.[0]?.rows;
    return result.ok && rows?.length === 1 && rows[0]?.[0] === secret;
  };
  const reset = async () => {
    if (!active || resetting) return { ok: false, message: '임시 DB 세션이 종료되었거나 초기화 중입니다.' };
    if (!definition.structure?.tables?.length) return { ok:false, message:'교사가 이 문제의 DB 정의(구조 확인)를 아직 마치지 않았습니다.' };
    resetting = true;
    try {
      if (await databaseExists(client, engine, name)) {
        if (!(await matches())) return { ok: false, message: '임시 DB 소유권을 확인할 수 없어 초기화를 중단했습니다.' };
        const dropped = await dropDatabase(client, engine, name);
        if (!dropped.ok) return { ok: false, message: '임시 DB 초기화 전 정리에 실패했습니다.' };
        owned = false;
      }
      // Never replace by name alone, even if a concurrent server client wins the CREATE race.
      await record('creating');
      const made = await provisionDatabase(client, { ...definition, name, replaceExisting: false });
      if (!made.ok) return made;
      const stamped = await client.execute(engine, { database: name, statements: [
        'CREATE TABLE ' + table + ' (owner_token VARCHAR(64) NOT NULL)',
        'INSERT INTO ' + table + ' (owner_token) VALUES (' + quoteText(engine, secret) + ')'
      ] });
      if (!stamped.ok) return { ok: false, message: '임시 DB 소유권 기록 실패: 안전을 위해 자동 삭제하지 않습니다.' };
      owned = true;
      await record('owned');
      return made;
    } catch (error) {
      return { ok: false, message: error.message };
    } finally { resetting = false; }
  };
  if (journal) {
    try { const endpoint = await endpointProof(client, engine); if (endpoint) proof = { marker, digest:digest(secret), endpoint }; }
    catch { /* Recovery remains read-only when the endpoint cannot be identified. */ }
  }
  try { await record('planned'); }
  catch (cause) { const error = new Error('임시 DB 복구 기록을 저장할 수 없습니다.', { cause }); error.code = 'DB_SESSION_JOURNAL'; throw error; }
  try {
    return await task({ engine, name, reset, async verify() { return active && await matches(); } });
  } finally {
    active = false;
    try {
      if (await matches()) {
        const dropped = await dropDatabase(client, engine, name);
        if (!dropped.ok) { log('임시 DB 정리 실패: ' + name); await record('review'); }
        else await journal?.forget(name);
      } else if (await databaseExists(client, engine, name)) {
        log('소유권 미확인 임시 DB 보존: ' + name); await record('review');
      } else await journal?.forget(name);
    } catch (error) { log('임시 DB 정리 확인 실패: ' + name + ': ' + error.message); await Promise.resolve().then(() => record('review')).catch(() => {}); }
  }
}

module.exports = { SESSION_DB, bindSessionDatabase, withSessionDatabase, inspectRecovery, recoverSessionDatabase };
