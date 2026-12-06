'use strict';
const { randomBytes } = require('node:crypto');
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

async function withSessionDatabase(client, definition, task, { log = () => {}, journal = null } = {}) {
  const engine = definition.engine;
  const name = 'ct_grade_' + randomBytes(16).toString('hex');
  const marker = 'ct_owner_' + randomBytes(16).toString('hex');
  const secret = randomBytes(32).toString('hex');
  const table = quoteIdent(engine, marker);
  let owned = false, active = true, resetting = false;
  const record = state => journal?.record({ name, engine, state });
  const matches = async () => {
    if (!owned || !(await databaseExists(client, engine, name))) return false;
    const result = await client.query(engine, { database: name, sql: 'SELECT owner_token FROM ' + table, maxRows: 2 });
    const rows = result.results?.[0]?.rows;
    return result.ok && rows?.length === 1 && rows[0]?.[0] === secret;
  };
  const reset = async () => {
    if (!active || resetting) return { ok: false, message: '임시 DB 세션이 종료되었거나 초기화 중입니다.' };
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

module.exports = { SESSION_DB, bindSessionDatabase, withSessionDatabase };
