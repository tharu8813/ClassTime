'use strict';
// This scope is entered by the teacher's main-process gradebook, never by renderer payloads.
// AsyncLocalStorage keeps simultaneous practice and official requests independent.
const { AsyncLocalStorage } = require('node:async_hooks');
const fs = require('node:fs');
const scope = new AsyncLocalStorage();
const PREFIX = '공식 채점 보안 정책: ';
function withOfficialGrading(task) { return scope.run({ official: true }, task); }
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
  if (isOfficialGrading() && isolation !== 'appcontainer') deny('AppContainer 이외의 실행은 허용하지 않습니다.');
}
function assertExternalAllowed() {
  if (isOfficialGrading()) deny('외부 IDE·화면 앱·DB의 컴파일 및 실행 전체를 격리할 수 없어 자동 검증을 중단했습니다.');
}
// Only the native helper invocation is permitted through the otherwise unisolated host runner.
function withSandboxHelper(binary, task) {
  if (!isOfficialGrading()) return task();
  return scope.run({ official: true, helper: binary }, task);
}
function assertHostProcess(binary) {
  if (isOfficialGrading() && scope.getStore()?.helper !== binary) deny('격리되지 않은 호스트 프로세스 실행을 차단했습니다.');
}
module.exports = { withOfficialGrading, isOfficialGrading, assertOfficialRuntime, assertOfficialIsolation,
  assertExternalAllowed, withSandboxHelper, assertHostProcess };
