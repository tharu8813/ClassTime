'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

test('only a trusted native drop can send file paths to the main process', async () => {
  const listeners = new Map(), requests = [];
  let bridge;
  const electron = {
    contextBridge: { exposeInMainWorld: (_name, value) => { bridge = value; } },
    ipcRenderer: { invoke: async (...args) => { requests.push(args); } },
    webUtils: { getPathForFile: file => file.nativePath || '' }
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../electron/preload.cjs'), 'utf8'), {
    require: () => electron, process: { argv: [] },
    window: { addEventListener: (name, fn) => listeners.set(name, fn) }
  });
  const pending = [];
  bridge.onFileDrop((names, id) => pending.push({ names: Array.from(names), id }));
  const file = { name: '수업.classtime', nativePath: 'C:\\수업.classtime' };
  const drop = (isTrusted, files) => listeners.get('drop')({ isTrusted, dataTransfer: { files }, preventDefault() {} });
  drop(false, [file]);
  drop(true, [{ name: file.name }]);
  assert.equal(pending.length, 0);
  drop(true, [file]);
  assert.deepEqual(pending[0].names, [file.name]);
  await bridge.invokeDrop(pending[0].id);
  await assert.rejects(bridge.invokeDrop(pending[0].id));
  await assert.rejects(bridge.invoke('file:drop', [file.nativePath]));
  assert.deepEqual(JSON.parse(JSON.stringify(requests)), [['file:drop', [file.nativePath]]]);
});

test('handler errors reach the page without the Electron IPC prefix', async () => {
  let bridge, failure;
  const electron = {
    contextBridge: { exposeInMainWorld: (_name, value) => { bridge = value; } },
    ipcRenderer: { invoke: async () => { throw failure; } }, webUtils: {}
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../electron/preload.cjs'), 'utf8'), {
    require: () => electron, process: { argv: [] }, window: { addEventListener() {} }, Error
  });
  for (const [message, shown] of [
    ["Error invoking remote method 'student:run': Error: 비밀번호가 일치하지 않습니다.", '비밀번호가 일치하지 않습니다.'],
    ["Error invoking remote method 'student:run': TypeError: x", 'TypeError: x'],
    ['그대로 보이는 오류', '그대로 보이는 오류']
  ]) {
    failure = new Error(message);
    await assert.rejects(bridge.invoke('student:run'), { message: shown });
  }
});
