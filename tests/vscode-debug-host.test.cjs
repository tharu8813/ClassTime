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
  const { tasks } = js('tasks.json');
  assert.deepEqual(launch.compounds.map(item => item.name), ['ClassTime: 학생 앱', 'ClassTime: 교사 앱']);
  assert.deepEqual(launch.configurations.filter(item => !item.presentation?.hidden).map(item => item.name),
    ['ClassTime: 현재 테스트 파일']);
  for (const [index, role] of ['student', 'teacher'].entries()) {
    const compound = launch.compounds[index];
    const adapters = compound.configurations.map(name => launch.configurations.find(item => item.name === name));
    assert.deepEqual(adapters.map(item => item.type), ['pwa-node', 'pwa-chrome']);
    assert.ok(adapters.every(item => item.presentation.hidden));
    const task = tasks.find(item => item.label === compound.preLaunchTask);
    assert.deepEqual(task.args, ['scripts/vscode-debug-host.cjs', role]);
    assert.equal(task.hide, true);
    assert.equal(task.isBackground, true);
    assert.match(task.problemMatcher.background.endsPattern, /CLASSTIME_DEBUG_READY/);
  }
  assert.deepEqual(tasks.filter(task => !task.hide).map(task => task.label),
    ['ClassTime: 전체 테스트', 'ClassTime: UI 빌드']);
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
