'use strict';
// Per-database least-privilege MySQL 8.0.16+ account. Retain a locked DEFINER identity
// for views, but rotate its random password and never run lesson SQL as root.
const { randomBytes, createHash } = require('node:crypto');
const { quoteIdent, quoteText } = require('./sql-script.cjs');
const { assertProblemDatabase } = require('./provision.cjs');
const { runRestricted } = require('./scoped-access.cjs');
const { createLegacyRegistry } = require('./mysql-legacy-registry.cjs');
const legacyRegistry = createLegacyRegistry();
const busy = new Set();
const RIGHTS = ['SELECT','INSERT','UPDATE','DELETE','CREATE','ALTER','DROP','INDEX','REFERENCES','CREATE VIEW','SHOW VIEW'];
const HOST = '127.0.0.1';
function requireOk(result, step) {
  if (!result?.ok) {
    const number = Number.isInteger(result?.error?.number) ? ' (MySQL 오류 ' + result.error.number + ')' : '';
    throw new Error('MySQL 제한 계정 ' + step + ' 실패. DB 관리자 설정을 확인하세요.' + number);
  }
  return result;
}
function identity(database) {
  const marker = createHash('sha256').update('ClassTime scoped database v1:' + database).digest('hex');
  const user = 'ctdb_' + marker.slice(0,24);
  return { marker, user, account: "'" + user + "'@'" + HOST + "'" };
}
function grantDatabase(database, partial) {
  return quoteIdent('mysql', partial ? database : database.replace(/_/g, '\\_'));
}
const password = () => 'Ct!9' + randomBytes(24).toString('hex');
async function policy(admin, database, registry = legacyRegistry) {
  assertProblemDatabase('mysql', database);
  // skip-grant-tables is a startup option, not a SQL system variable. MySQL
  // disables TCP networking in that mode; our transport always uses TCP.
  // Keep the explicit networking check and the later real grant/login checks.
  const result = requireOk(await admin.query('mysql', { sql: "SELECT @@GLOBAL.partial_revokes, COALESCE(@@GLOBAL.mandatory_roles, ''), @@GLOBAL.skip_networking, @@GLOBAL.lower_case_table_names" }), '서버 설정 확인');
  const row = result.results?.[0]?.rows?.[0];
  if (!row || row.length !== 4 || !['0','1'].includes(String(row[0])) || row[1] !== '' || String(row[2]) !== '0' || !['0','1','2'].includes(String(row[3])))
    throw new Error('MySQL 권한 설정을 안전하게 확인할 수 없거나 필수 역할이 설정되어 있습니다.');
  const canonical = String(row[3]) === '0' ? database : database.toLowerCase();
  const partial=String(row[0])==='1';
  const caps=requireOk(await admin.query('mysql',{sql:"SELECT VERSION(), @@GLOBAL.server_uuid, EXISTS(SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA='information_schema' AND TABLE_NAME='USER_ATTRIBUTES')"}),'버전 및 계정 기능 확인');
  const [version,server,attributes]=caps.results?.[0]?.rows?.[0]||[];
  if(typeof version!=='string'||!/^8\.(?:0|[1-9]\d*)\.\d+(?:[-+].*)?$/.test(version)||typeof server!=='string'||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(server)||!['0','1'].includes(String(attributes)))
    throw Error('지원되는 MySQL 8.x 서버인지 확인할 수 없습니다.');
  const patch=Number(/^8\.0\.(\d+)/.exec(version)?.[1]);
  if(String(attributes)==='0'&&!(patch>=16&&patch<=20))throw Error('MySQL 계정 소유권 기능을 확인할 수 없습니다.');
  // Check a previously recorded legacy account after a server upgrade too.
  const record=await registry.read(server,canonical);
  if(String(attributes)==='1'&&!record)return {canonical,partial,...identity(canonical)};
  const user=record?.user||'ctdb_'+randomBytes(12).toString('hex');
  return {canonical,partial,legacy:true,server,registry,record,user,account:"'"+user+"'@"+"'"+HOST+"'"};
}
async function owned(admin, id) {
  if(id.legacy){
    const result=requireOk(await admin.query('mysql',{sql:"SELECT User FROM mysql.user WHERE User = '"+id.user+"' AND Host = '"+HOST+"'"}),'구형 계정 확인');
    const rows=result.results?.[0]?.rows;
    if(!Array.isArray(rows)||rows.length>1||rows.some(row=>row[0]!==id.user))throw Error('MySQL 구형 계정 목록 오류');
    if(rows.length&&!id.record)throw Error('동일 이름의 외부 MySQL 계정은 변경하지 않습니다.');
    // A missing ownership record must not silently ignore a former scoped grant.
    const target=id.partial?id.canonical:id.canonical.replace(/_/g,'\\_');
    // Hex string literals avoid dependence on the server's backslash SQL mode.
    const literal=value=>'CONVERT(0x'+Buffer.from(value,'utf8').toString('hex')+' USING utf8mb4)';
    const grants=requireOk(await admin.query('mysql',{sql:"SELECT User, Host FROM mysql.db WHERE (Db = "+literal(target)+" OR Db = "+literal(id.canonical)+") AND LEFT(User,5)='ctdb_'"}),'구형 계정 잔여 권한 확인');
    const entries=grants.results?.[0]?.rows;
    if(!Array.isArray(entries)||grants.results[0].truncated||entries.some(row=>row.length!==2||row[0]!==id.user||row[1]!==HOST||!id.record))
      throw Error('이 DB의 다른 ClassTime 제한 계정 또는 잔여 권한이 있습니다. 관리자에게 계정 기록을 확인하세요.');
    if(id.record&&!rows.length)throw Error('기록된 MySQL 제한 계정이 없어 자동 재생성하지 않습니다. 관리자에게 문의하세요.');
    return rows.length===1;
  }
  const result = requireOk(await admin.query('mysql', { sql: "SELECT ATTRIBUTE FROM information_schema.USER_ATTRIBUTES WHERE USER = '" + id.user + "' AND HOST = '" + HOST + "'" }), '계정 소유권 확인');
  const rows = result.results?.[0]?.rows;
  if (!Array.isArray(rows)) throw new Error('MySQL 계정 목록을 확인할 수 없습니다.');
  if (!rows.length) return false;
  let attr; try { attr = JSON.parse(rows[0][0]); } catch {}
  if (rows.length !== 1 || attr?.classtimeScope !== id.marker) throw new Error('동일 이름의 외부 MySQL 계정은 변경하지 않습니다.');
  return true;
}
async function lock(admin, id) {
  requireOk(await admin.execute('mysql', { statements: [
    'ALTER USER ' + id.account + " IDENTIFIED BY '" + password() + "' ACCOUNT LOCK"
  ] }), '잠금 및 비밀번호 교체');
}
async function assertNoActive(admin, id) {
  const active = requireOk(await admin.query('mysql', { sql: "SELECT COUNT(*) FROM information_schema.PROCESSLIST WHERE USER = '" + id.user + "'" }), '남은 연결 확인');
  if (String(active.results?.[0]?.rows?.[0]?.[0]) !== '0') throw new Error('이전 MySQL 제한 계정 연결이 남아 있습니다. 해당 연결을 종료한 뒤 다시 시도하세요.');
}
async function prepareMysqlReset(admin, database, {registry=legacyRegistry}={}) {
  const id = await policy(admin, database, registry);
  if (busy.has(id.user)) throw new Error('다른 MySQL 보안 작업이 진행 중입니다.');
  if (await owned(admin, id)) { await lock(admin, id); await assertNoActive(admin, id); }
}
async function verifyGrants(admin, id) {
  const result = requireOk(await admin.query('mysql', { sql: 'SHOW GRANTS FOR ' + id.account }), '실제 권한 확인');
  const rows = result.results?.[0]?.rows || [];
  const expected = grantDatabase(id.canonical, id.partial) + '.*';
  const account = quoteIdent('mysql', id.user) + '@' + quoteIdent('mysql', HOST);
  const scope = rows.map(row => row[0]).find(s => typeof s === 'string' && s.endsWith(' ON ' + expected + ' TO ' + account));
  const usage = 'GRANT USAGE ON *.* TO ' + account;
  const rights = scope?.slice(6, scope.indexOf(' ON ')).split(', ').sort();
  if (rows.length !== 2 || !rows.some(row => row[0] === usage) || JSON.stringify(rights) !== JSON.stringify([...RIGHTS].sort()))
    throw new Error('MySQL 제한 계정에 예상 밖의 권한 또는 역할이 있습니다.');
}
async function checkStoredObjects(admin, id) {
  const db = quoteText('mysql', id.canonical);
  const definer = quoteText('mysql', id.user + '@' + HOST);
  // Existing privileged definers can bypass otherwise limited privileges. Do not modify them.
  const result = requireOk(await admin.query('mysql', { sql: [
    "SELECT COUNT(*) FROM information_schema.VIEWS WHERE TABLE_SCHEMA = " + db + " AND SECURITY_TYPE = 'DEFINER' AND DEFINER <> " + definer,
    "SELECT COUNT(*) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = " + db,
    "SELECT COUNT(*) FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = " + db,
    "SELECT COUNT(*) FROM information_schema.EVENTS WHERE EVENT_SCHEMA = " + db
  ] }), '저장 개체 권한 확인');
  if (result.results?.length !== 4 || result.results.some(set => String(set.rows?.[0]?.[0]) !== '0'))
    throw new Error('기존 고권한 뷰 또는 저장 프로그램이 있어 안전한 제한 계정으로 실행할 수 없습니다. 관리자에게 문의하세요.');
}
async function withMysqlAccess(admin, database, open, task, { exposeCredentials = false, registry=legacyRegistry } = {}) {
  const id = await policy(admin, database, registry);
  if (busy.has(id.user)) throw new Error('다른 MySQL 보안 작업이 진행 중입니다.');
  busy.add(id.user);
  let managed = false;
  try {
    if (!(await owned(admin, id))) {
      requireOk(await admin.execute('mysql', { statements: [
        'CREATE USER ' + id.account + " IDENTIFIED BY '" + password() + "' ACCOUNT LOCK" + (id.legacy?'':" ATTRIBUTE '"+JSON.stringify({classtimeScope:id.marker})+"'")
      ] }), '생성');
      // Publish ownership only after CREATE succeeds; a crash beforehand leaves a locked,
      // ungranted account, which is never adopted or given a password by another process.
      if(id.legacy){
        await id.registry.record(id.server,id.canonical,id.user);
        id.record={user:id.user};
      }
    }
    managed = true;
    // Recovery after an interrupted invocation: invalidate its credential before doing anything else.
    await lock(admin, id);
    await assertNoActive(admin, id);
    await checkStoredObjects(admin, id);
    requireOk(await admin.execute('mysql', { statements: [
      'REVOKE ALL PRIVILEGES, GRANT OPTION FROM ' + id.account,
      'GRANT ' + RIGHTS.join(', ') + ' ON ' + grantDatabase(id.canonical, id.partial) + '.* TO ' + id.account
    ] }), '권한 설정');
    await verifyGrants(admin, id);
    const secret = password();
    requireOk(await admin.execute('mysql', { statements: [
      'ALTER USER ' + id.account + " IDENTIFIED BY '" + secret + "' ACCOUNT UNLOCK"
    ] }), '로그인 준비');
    const credentials = Object.freeze({ user:id.user,host:HOST,password:secret });
    return await runRestricted(open(credentials), 'mysql', database, async scoped => {
      const probe = requireOk(await scoped.query('mysql', { database, sql: 'SELECT CURRENT_USER(), CURRENT_ROLE()' }), '실제 로그인 확인');
      const who = probe.results?.[0]?.rows?.[0];
      if (who?.[0] !== id.user + '@' + HOST || who?.[1] !== 'NONE') throw new Error('MySQL 제한 계정의 실제 로그인 또는 역할이 다릅니다.');
      return task(scoped, exposeCredentials ? credentials : undefined);
    });
  } finally {
    try { if (managed) { await lock(admin, id); await assertNoActive(admin, id); } }
    finally { busy.delete(id.user); }
  }
}
// Only after the associated database was successfully dropped. A foreign account is never deleted.
async function releaseMysqlAccess(admin, database, {registry=legacyRegistry}={}) {
  const id = await policy(admin, database, registry);
  if (busy.has(id.user)) throw new Error('다른 MySQL 보안 작업이 진행 중입니다.');
  busy.add(id.user);
  try {
    if (await owned(admin, id)) {
      await lock(admin, id);
      await assertNoActive(admin, id);
      requireOk(await admin.execute('mysql', { statements: ['DROP USER ' + id.account] }), '계정 삭제');
      if(id.legacy)await id.registry.remove(id.server,id.canonical,id.user);
    }
  } finally { busy.delete(id.user); }
}
module.exports = { withMysqlAccess, releaseMysqlAccess, prepareMysqlReset, assertMysqlPolicy: policy, identity, grantDatabase, RIGHTS };
