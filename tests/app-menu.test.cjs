'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { installAppMenu, menuTemplate } = require('../electron/app-menu.cjs');
const roles = options => menuTemplate(options).flatMap(menu => menu.submenu.map(item => item.role));

test('숨은 기본 메뉴의 새로고침·창 닫기 단축키를 남기지 않는다', () => {
  for (const packaged of [true, false]) {
    for (const role of ['reload', 'forceReload', 'close', 'quit', 'minimize']) assert.ok(!roles({ packaged }).includes(role), role);
    for (const role of ['resetZoom', 'zoomIn', 'zoomOut', 'togglefullscreen']) assert.ok(roles({ packaged }).includes(role), role);
  }
  assert.ok(!roles({ packaged: true }).includes('toggleDevTools'));
});
test('Windows에서는 메뉴를 바꾸고 macOS 기본 메뉴는 유지한다', () => {
  const set = [], Menu = { buildFromTemplate: template => ({ template }), setApplicationMenu: menu => set.push(menu) };
  assert.equal(installAppMenu({ Menu, packaged: true, platform: 'win32' }), true);
  assert.equal(set.length, 1);
  assert.equal(installAppMenu({ Menu, packaged: true, platform: 'darwin' }), false);
  assert.equal(set.length, 1);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.cjs'), 'utf8'), /installAppMenu\(\{ Menu, packaged: app\.isPackaged \}\)/);
});
