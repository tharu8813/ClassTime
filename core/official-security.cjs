'use strict';
// This scope is entered by the teacher's main-process gradebook, never by renderer payloads.
// AsyncLocalStorage keeps simultaneous practice and official requests independent.
const { AsyncLocalStorage } = require('node:async_hooks');
const fs = require('node:fs');
const scope = new AsyncLocalStorage();
const PREFIX = '공식 채점 보안 정책: ';
function withOfficialGrading(task, { confirmLimitedExternal = async () => false, withOfficialDatabase = null } = {}) {
  return scope.run({ official: true, confirmLimitedExternal, withOfficialDatabase, external: null }, task);
}
function isOfficialGrading() { return scope.getStore()?.official === true; }
function deny(message) { throw new Error(PREFIX + message); }
function assertOfficialRuntime(toolchains, language) {
  if (!isOfficialGrading()) return;
  if (process.platform !== 'win32' || !toolchains?.sandboxHelper || !fs.existsSync(toolchains.sandboxHelper)
      || (language === 'java' && !toolchains.sandboxRoot)) {
    deny('Windows AppContainer 실행 환경을 준비해야 합니다. 검증 대기 상태로 유지합니다.');
  }
}
function assertOfficialIsolation(isolation) {
  if (isOfficialGrading() && isolation !== 'appcontainer' && !(isolation === 'lowintegrity' && scope.getStore()?.external?.limited === true))
    deny('승인된 제한 격리 이외의 실행은 허용하지 않습니다.');
}
function assertExternalAllowed() {
  if (isOfficialGrading() && !scope.getStore()?.external) deny('외부 IDE·화면 앱 공식 채점의 보호 경로를 확인하지 못했습니다.');
}
async function withExternalGrading({ kind, engine, gui, toolchains, problem, interactive = false, injected = false }, task) {
  if (!isOfficialGrading()) return task();
  const parent = scope.getStore();
  if (interactive || injected || !['eclipse','visualstudio'].includes(kind)) deny('공식 외부 IDE 채점은 네이티브 보호 경로에서만 실행합니다.');
  const database = !!engine && engine !== 'none';
  if (database && (!['mysql','mssql'].includes(engine) || typeof parent.withOfficialDatabase !== 'function' || !require('./db/official-mysql.cjs').supportsMysqlContract(problem)))
    deny('DB 연동 제출의 직접 접속은 교사 PC의 다른 DB/관리자 계정을 보호할 수 없습니다. 공식 점수는 검증 대기로 두고, 개인 데이터가 없는 별도 실습 PC의 수업 미리보기에서 DB 전용 계정으로 확인하세요.');
  assertOfficialRuntime(toolchains, kind === 'eclipse' ? 'java' : 'csharp');
  const limited = database || gui === true || kind === 'visualstudio';
  if (limited && (await parent.confirmLimitedExternal({ kind, gui: gui === true, engine:database?engine:null })) !== true)
    deny('화면 앱 또는 C# 빌드의 제한 격리 실행을 교사가 승인하지 않았습니다. 검증 대기로 유지합니다.');
  return scope.run({ ...parent, external: { limited, kind, database: database ? engine : null }, helper: null }, () =>
    database ? parent.withOfficialDatabase(problem, task) : task());
}
function assertOfficialDatabaseConnection(connection,isolation) {
  if(!connection)return;
  if(!isOfficialGrading()||!['mysql','mssql'].includes(scope.getStore()?.external?.database)||isolation!=='lowintegrity'||
    !/^ct_grade_[0-9a-f]{32}$/.test(connection.database)||!/^ctdb_[0-9a-f]{24}$/.test(connection.user)||!/^Ct!9[0-9a-f]{48}$/.test(connection.password))
    deny('임시 DB 연결 정보는 승인된 MySQL 또는 SQL Server 제한 실행에서만 허용합니다.');
}
// Only the native helper invocation is permitted through the otherwise unisolated host runner.
function withSandboxHelper(binary, task) {
  if (!isOfficialGrading()) return task();
  return scope.run({ ...scope.getStore(), helper: binary }, task);
}
function assertHostProcess(binary) {
  if (isOfficialGrading() && scope.getStore()?.helper !== binary) deny('격리되지 않은 호스트 프로세스 실행을 차단했습니다.');
}
module.exports = { withOfficialGrading, isOfficialGrading, assertOfficialRuntime, assertOfficialIsolation,
  assertExternalAllowed, withExternalGrading, assertOfficialDatabaseConnection, withSandboxHelper, assertHostProcess };
