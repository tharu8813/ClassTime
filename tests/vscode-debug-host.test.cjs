'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { isClassTimePage } = require('../scripts/vscode-debug-host.cjs');

const root = path.resolve(__dirname, '..');
const js = name => JSON.parse(fs.readFileSync(path.join(root, '.vscode', name), 'utf8'));

test('학생·선생님 웹 페이지의 원격 디버깅 대상 구별', () => {
  const page = role => ({ type: 'page', url: `classtime://app/src/${role}.html`, webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/id' });
  assert.equal(isClassTimePage(page('student'), 'student'), true);
  assert.equal(isClassTimePage(page('teacher'), 'teacher'), true);
  assert.equal(isClassTimePage(page('student'), 'teacher'), false);
  assert.equal(isClassTimePage({ ...page('student'), type: 'other' }, 'student'), false);
  assert.equal(isClassTimePage({ ...page('student'), webSocketDebuggerUrl: null }, 'student'), false);
});

test('VS Code F5 컴파운드 구성이 실제로 준비된 task를 기다림', () => {
  const launch = js('launch.json');
  const tasks = js('tasks.json');
  for (const role of ['학생', '선생님']) {
    const c = launch.compounds.find(x => x.name === `ClassTime: ${role} 앱 F5 자동 디버깅`);
    assert.ok(c);
    const t = tasks.tasks.find(x => x.label === c.preLaunchTask);
    assert.ok(t);
    assert.equal(t.isBackground, true);
    assert.match(t.problemMatcher.background.endsPattern, /CLASSTIME_DEBUG_READY/);
  }
  assert.equal(launch.configurations.find(x => x.type === 'pwa-chrome').urlFilter, undefined);
});

test('화면 디버깅 구성이 classtime 스킴의 소스 맵을 작업 폴더로 연결', () => {
  const launch = js('launch.json');
  const renderer = launch.configurations.find(x => x.type === 'pwa-chrome');
  // The app is served from classtime://, which js-debug neither maps nor loads by default.
  assert.equal(renderer.sourceMapPathOverrides['classtime://app/src/*'], '${workspaceFolder}/src/*');
  assert.ok(renderer.resolveSourceMapLocations.includes('classtime://**'));
  assert.ok(renderer.resolveSourceMapLocations.includes('${workspaceFolder}/**'));
});

test('디버깅을 멈추면 디버그 호스트도 함께 정리', () => {
  const launch = js('launch.json');
  const tasks = js('tasks.json');
  for (const compound of launch.compounds) {
    assert.ok(compound.postDebugTask, `${compound.name}에 종료 task가 필요하다`);
    assert.ok(tasks.tasks.some(task => task.label === compound.postDebugTask));
  }
  const stop = tasks.tasks.find(task => task.label === launch.compounds[0].postDebugTask);
  assert.deepEqual(stop.args, ['scripts/vscode-debug-stop.cjs']);
  assert.ok(fs.existsSync(path.join(root, 'scripts', 'vscode-debug-stop.cjs')));
});

test('디버그 종료는 표시가 붙은 프로세스만 고른다', () => {
  const { parseProcessList, debugProcesses, MARKER } = require('../scripts/vscode-debug-stop.cjs');
  const rows = parseProcessList(JSON.stringify([
    { ProcessId: 11, CommandLine: `C:/apps/electron.exe . --teacher ${MARKER}` },
    { ProcessId: 12, CommandLine: 'C:/apps/electron.exe . --student' },
    { ProcessId: 13, CommandLine: null },
    { ProcessId: null, CommandLine: MARKER }
  ]));
  assert.deepEqual(rows.map(row => row.pid), [11, 12, 13]);
  assert.deepEqual(debugProcesses(rows), [11], '다른 Electron 창은 건드리지 않는다');
  // PowerShell returns a bare object for a single match, and nothing at all for none.
  assert.deepEqual(debugProcesses(parseProcessList(JSON.stringify({ ProcessId: 21, CommandLine: MARKER }))), [21]);
  assert.deepEqual(parseProcessList(''), []);
  assert.deepEqual(parseProcessList('not json'), []);
});
