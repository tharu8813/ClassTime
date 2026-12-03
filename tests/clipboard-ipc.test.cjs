'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { registerClipboardHandlers } = require('../electron/clipboard-ipc.cjs');

test('코드 복사 IPC는 주 앱 창의 문자열만 운영체제 클립보드에 쓴다', async () => {
  const handlers = new Map(), writes = [];
  const mainWindow = { webContents: {}, isDestroyed: () => false };
  registerClipboardHandlers({ handle: (channel, handler) => handlers.set(channel, handler) },
    { writeText: text => writes.push(text) }, () => mainWindow);
  const write = handlers.get('clipboard:write-text');

  assert.equal(write({ sender: mainWindow.webContents }, 'console.log("Clio");'), true);
  assert.deepEqual(writes, ['console.log("Clio");']);
  assert.throws(() => write({ sender: {} }, 'untrusted'), /이 창에서는 클립보드에 쓸 수 없습니다/);
  assert.throws(() => write({ sender: mainWindow.webContents }, { text: 'invalid' }), /복사할 텍스트가 올바르지 않습니다/);
  assert.deepEqual(writes, ['console.log("Clio");']);
});
