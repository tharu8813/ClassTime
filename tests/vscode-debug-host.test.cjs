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
