'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { blockedSwitch } = require('../electron/packaged-guards.cjs');
test('설치본은 디버거·빈 앱 데이터 스위치로 시작하지 못함', () => {
  assert.equal(blockedSwitch({ hasSwitch: name => name === 'user-data-dir', argv: [] }), true);
  assert.equal(blockedSwitch({ hasSwitch: () => false, argv: ['C:\\ClassTime Student.exe', '--user-data-dir=C:\\temp'] }), true);
  assert.equal(blockedSwitch({ hasSwitch: name => name === 'inspect', argv: [] }), true);
  assert.equal(blockedSwitch({ hasSwitch: () => false, argv: ['C:\\ClassTime Student.exe', '--student'] }), false);
  assert.equal(blockedSwitch({ hasSwitch: () => false, argv: ['electron', '.', '--teacher'] }), false);
});
