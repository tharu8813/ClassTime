'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { createDbEnvironmentChecker, interpretMssql, interpretMysql, mysqlGreeting, serviceBinary, MSSQL_SCRIPT } = require('../core/db/env-check.cjs');

const status = result => Object.fromEntries(result.items.map(item => [item.id, item.status]));
const healthyMssql = () => ({
  instanceId: 'MSSQL16.SQLEXPRESS', version: '16.0.1000.6', edition: 'Express Edition', loginModeRegistry: 2,
  service: { name: 'MSSQL$SQLEXPRESS', state: 'Running', startMode: 'Auto' },
  windows: { windowsOnly: 0, sysadmin: 1, disabled: 0, passwordMatches: 1, locked: 0, productVersion: '16.0.1000.6' },
  sqlLogin: { ok: true }
});

test('MSSQL 대회 설정이 모두 맞으면 통과한다', () => {
  const result = interpretMssql(healthyMssql());
  assert.equal(result.ok, true);
  assert.deepEqual(status(result), { installed: 'pass', version: 'pass', service: 'pass', mixedAuth: 'pass', account: 'pass', password: 'pass', login: 'pass' });
  assert.equal(result.version, '16.0.1000.6');
});

test('MSSQL 각 실패 항목에 SSMS 경로로 고치는 방법을 안내한다', () => {
  const missing = interpretMssql({ instanceId: null });
  assert.equal(missing.ok, false); assert.deepEqual(status(missing), { installed: 'fail' }); assert.match(missing.items[0].fix, /SQL2022-SSEI-Expr\.exe/);

  const stopped = interpretMssql({ ...healthyMssql(), service: { state: 'Stopped', startMode: 'Manual' }, windows: null, sqlLogin: null });
  assert.equal(status(stopped).service, 'fail'); assert.equal(stopped.items.some(i => i.id === 'login'), false, '서비스가 멈추면 이후 항목을 시도하지 않는다');

  const windowsOnly = interpretMssql({ ...healthyMssql(), loginModeRegistry: 1, windows: { ...healthyMssql().windows, windowsOnly: 1 }, sqlLogin: { ok: false, number: 18456, message: 'Login failed' } });
  assert.equal(status(windowsOnly).mixedAuth, 'fail');
  assert.match(windowsOnly.items.find(i => i.id === 'mixedAuth').fix, /속성 › 보안 › "SQL Server 및 Windows 인증 모드"/);
  assert.match(windowsOnly.items.find(i => i.id === 'login').fix, /인증 모드·로그인 사용·암호/);

  const pending = interpretMssql({ ...healthyMssql(), windows: { ...healthyMssql().windows, windowsOnly: 1 } });
  assert.match(pending.items.find(i => i.id === 'mixedAuth').detail, /아직 적용되지 않았습니다/);
  assert.match(pending.items.find(i => i.id === 'mixedAuth').fix, /다시 시작/);

  const disabled = interpretMssql({ ...healthyMssql(), windows: { ...healthyMssql().windows, disabled: 1 } });
  assert.equal(status(disabled).account, 'fail'); assert.match(disabled.items.find(i => i.id === 'account').fix, /보안 › 로그인 › sa 우클릭 › 속성 › 상태 › 로그인: "사용"/);

  const locked = interpretMssql({ ...healthyMssql(), windows: { ...healthyMssql().windows, locked: 1 } });
  assert.match(locked.items.find(i => i.id === 'account').fix, /계정 잠금 해제/);

  const wrongPassword = interpretMssql({ ...healthyMssql(), windows: { ...healthyMssql().windows, passwordMatches: 0 } });
  assert.equal(status(wrongPassword).password, 'fail'); assert.match(wrongPassword.items.find(i => i.id === 'password').fix, /암호 정책 강제 적용/);

  const oldVersion = interpretMssql({ ...healthyMssql(), windows: { ...healthyMssql().windows, productVersion: '15.0.2000.5' } });
  assert.equal(status(oldVersion).version, 'warn'); assert.equal(oldVersion.ok, true, '버전 차이는 경고만 한다');

  const manualStart = interpretMssql({ ...healthyMssql(), service: { state: 'Running', startMode: 'Manual' } });
  assert.equal(status(manualStart).service, 'warn');
});

test('Windows 계정이 sysadmin이 아니면 실제 접속 결과로 판단한다', () => {
  const notAdmin = interpretMssql({ ...healthyMssql(), windows: { ...healthyMssql().windows, sysadmin: 0, disabled: null, passwordMatches: null } });
  assert.deepEqual([status(notAdmin).account, status(notAdmin).password, status(notAdmin).login], ['skip', 'skip', 'pass']);
  assert.equal(notAdmin.ok, true);
  const noWindows = interpretMssql({ ...healthyMssql(), windows: null, windowsError: 'Login failed for user', sqlLogin: { ok: false, number: 18456, message: 'x' } });
  assert.equal(status(noWindows).mixedAuth, 'pass', '레지스트리 값으로 판단');
  assert.match(noWindows.items.find(i => i.id === 'account').detail, /Windows 계정으로 접속하지 못했습니다/);
  assert.equal(noWindows.ok, false);
});

test('MySQL 점검 항목과 고치는 방법', () => {
  const healthy = { services: [{ name: 'MySQL80', state: 'Running', startMode: 'Auto', pathName: '"C:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysqld.exe" MySQL80' }],
    serverVersion: '8.0.16', client: 'mysql.exe', greeting: { ok: true, version: '8.0.16' }, login: { ok: true } };
  assert.deepEqual(status(interpretMysql(healthy)), { installed: 'pass', version: 'pass', service: 'pass', port: 'pass', login: 'pass' });
  const none = interpretMysql({ services: [] });
  assert.equal(none.ok, false); assert.match(none.items[0].fix, /mysql-installer-community-8\.0\.16\.0\.msi/);
  assert.equal(status(interpretMysql({ ...healthy, services: [{ ...healthy.services[0], state: 'Stopped' }] })).service, 'fail');
  const denied = interpretMysql({ ...healthy, login: { ok: false, number: 1045, message: "ERROR 1045 (28000): Access denied for user 'root'@'localhost'" } });
  assert.equal(status(denied).login, 'fail'); assert.match(denied.items.find(i => i.id === 'login').fix, /ALTER USER 'root'@'localhost'/);
  assert.equal(denied.items.find(i => i.id === 'login').detail, "ERROR 1045 (28000): Access denied for user 'root'@'localhost'");
  assert.equal(status(interpretMysql({ ...healthy, greeting: { ok: false, error: 'ECONNREFUSED' } })).port, 'fail');
  const noClient = interpretMysql({ ...healthy, client: null, login: undefined });
  assert.equal(status(noClient).login, 'skip'); assert.equal(noClient.ok, true);
  assert.equal(status(interpretMysql({ ...healthy, serverVersion: '8.4.0' })).version, 'warn');
  assert.equal(serviceBinary('"C:\\Program Files\\MySQL\\bin\\mysqld.exe" --defaults-file="x" MySQL80'), 'C:\\Program Files\\MySQL\\bin\\mysqld.exe');
  assert.equal(serviceBinary('C:\\mysql\\bin\\mysqld.exe MySQL'), 'C:\\mysql\\bin\\mysqld.exe');
});

test('점검기는 암호를 스크립트가 아니라 환경 변수로 넘기고 인스턴스 이름을 검사한다', async () => {
  const calls = [];
  const checker = createDbEnvironmentChecker({ platform: 'win32', powershell: async (script, env) => { calls.push({ script, env }); return { ok: true, stdout: JSON.stringify(healthyMssql()) }; } });
  const result = await checker.checkMssql({ password: 'secret-value' });
  assert.equal(result.ok, true);
  assert.equal(calls[0].env.CT_PASSWORD, 'secret-value'); assert.equal(calls[0].env.CT_INSTANCE, 'SQLEXPRESS');
  assert.equal(calls[0].script.includes('secret-value'), false);
  assert.match(MSSQL_SCRIPT, /PWDCOMPARE\(@p, password_hash\)/, '암호 비교는 매개변수로만 한다');
  await assert.rejects(checker.checkMssql({ instance: "X';DROP" }), /인스턴스 이름 오류/);
  const other = createDbEnvironmentChecker({ platform: 'linux' });
  assert.equal((await other.checkMysql()).ok, false);
});

test('MySQL 인사 패킷을 로그인 없이 읽고 오류 패킷·연결 거부를 구분한다', async t => {
  const greetingPacket = Buffer.concat([Buffer.from([0x4a, 0x00, 0x00, 0x00, 10]), Buffer.from('8.0.16\0rest', 'binary')]);
  const server = net.createServer(socket => socket.end(greetingPacket));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  assert.deepEqual(await mysqlGreeting('127.0.0.1', server.address().port), { ok: true, protocol: 10, version: '8.0.16' });
  const errorServer = net.createServer(socket => socket.end(Buffer.concat([Buffer.from([0x10, 0, 0, 0, 0xff, 0x6a, 0x04]), Buffer.from('Host is blocked')])));
  await new Promise(resolve => errorServer.listen(0, '127.0.0.1', resolve));
  t.after(() => errorServer.close());
  const blocked = await mysqlGreeting('127.0.0.1', errorServer.address().port);
  assert.equal(blocked.ok, false); assert.match(blocked.error, /blocked/);
  const closed = net.createServer(); await new Promise(resolve => closed.listen(0, '127.0.0.1', resolve));
  const port = closed.address().port; await new Promise(resolve => closed.close(resolve));
  assert.equal((await mysqlGreeting('127.0.0.1', port)).ok, false);
});

// Runs against the SQL Server / MySQL installed on this PC with a deliberately wrong password,
// so it never logs in with real credentials. Skipped where they are not installed (e.g. CI).
test('이 PC의 SQL Server·MySQL을 틀린 암호로 점검하면 설치·서비스는 통과하고 로그인은 실패한다', { skip: process.env.CLASSTIME_CI_NO_LOCAL_DB === '1' || process.platform !== 'win32' }, async t => {
  const checker = createDbEnvironmentChecker();
  const wrong = 'classtime-test-wrong-password';
  const mssql = await checker.checkMssql({ password: wrong });
  if (status(mssql).installed !== 'pass' || status(mssql).service !== 'pass') t.diagnostic('SQL Server가 없거나 멈춰 있어 MSSQL 확인을 건너뜀');
  else {
    assert.equal(status(mssql).login, 'fail');
    assert.match(mssql.items.find(i => i.id === 'login').detail, /18456/);
    if (status(mssql).password !== 'skip') assert.equal(status(mssql).password, 'fail');
  }
  const mysql = await checker.checkMysql({ password: wrong });
  if (status(mysql).installed !== 'pass' || status(mysql).service !== 'pass') t.diagnostic('MySQL이 없거나 멈춰 있어 MySQL 확인을 건너뜀');
  else {
    assert.equal(status(mysql).port, 'pass');
    if (status(mysql).login !== 'skip') { assert.equal(status(mysql).login, 'fail'); assert.match(mysql.items.find(i => i.id === 'login').detail, /1045/); }
  }
});

test('대회 DB 점검 화면은 결과·고치는 방법을 표시하고 오류를 알린다', async t => {
  class Element extends EventTarget {
    constructor(tag) { super(); this.tag = tag; this.children = []; this.className = ''; this.textContent = ''; this.disabled = false; this.attributes = {}; }
    append(...nodes) { this.children.push(...nodes); }
    // Buttons carry SVG icons (src/shared/icons.mjs).
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return this.attributes[name] ?? null; }
    replaceChildren() { this.children = []; }
    all(predicate) { return [...(predicate(this) ? [this] : []), ...this.children.flatMap(node => node.all ? node.all(predicate) : [])]; }
  }
  const original = { window: global.window, document: global.document };
  t.after(() => Object.assign(global, original));
  let fail = false;
  global.window = { classTime: { invoke: async (channel, payload) => {
    assert.equal(channel, 'dbcheck:run');
    if (fail) throw new Error('점검 불가');
    return payload.engine === 'mssql' ? interpretMssql({ ...healthyMssql(), windows: { ...healthyMssql().windows, disabled: 1 } }) : interpretMysql({ services: [] });
  } } };
  global.document = { createElement: tag => new Element(tag), createElementNS: (_namespace, tag) => new Element(tag), getElementById: () => null, body: new Element('body') };
  const { renderDbCheck } = await import('../src/shared/db-check.mjs');
  const section = new Element('section'), errors = [];
  renderDbCheck(section, { onError: error => errors.push(error.message) });
  const button = label => section.all(node => node.tag === 'button' && node.textContent === label)[0];
  assert.ok(button('둘 다 점검'));
  assert.equal(section.all(node => String(node.className).includes('db-check-card') && String(node.className).includes('settings-card')).length, 2);
  assert.match(section.all(() => true).map(node => node.textContent).join('\n'), /SQL Server 점검 전/);
  button('SQL Server 점검').dispatchEvent(new Event('click')); await new Promise(resolve => setImmediate(resolve)); await new Promise(resolve => setImmediate(resolve));
  const text = section.all(() => true).map(node => node.textContent).join('\n');
  assert.match(text, /설정 필요/); assert.match(text, /로그인: "사용"을 선택하세요/);
  assert.match(text, /SQL Server 설정 필요/);
  button('MySQL 점검').dispatchEvent(new Event('click')); await new Promise(resolve => setImmediate(resolve)); await new Promise(resolve => setImmediate(resolve));
  assert.match(section.all(() => true).map(node => node.textContent).join('\n'), /mysql-installer-community-8\.0\.16\.0\.msi/);
  fail = true; button('SQL Server 점검').dispatchEvent(new Event('click')); await new Promise(resolve => setImmediate(resolve)); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(errors, ['점검 불가']); assert.equal(button('SQL Server 점검').disabled, false);
});

test('인사 패킷 전에 연결이 닫혀도 점검을 끝낸다', { timeout: 1000 }, async t => {
  const { EventEmitter } = require('node:events');
  const socket = new EventEmitter();
  socket.setTimeout = () => {};
  socket.destroy = () => {};
  t.mock.method(net, 'connect', () => socket);
  const result = mysqlGreeting('127.0.0.1', 3306);
  socket.emit('close');
  assert.match((await result).error, /연결이 종료/);
});
