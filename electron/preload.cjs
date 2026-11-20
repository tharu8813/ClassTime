'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const channels = new Set([
  'lesson:open', 'lesson:save', 'result:open', 'progress:load', 'progress:save',
  'java:run', 'java:grade', 'result:save',
  'java:lsp:open', 'java:lsp:change', 'java:lsp:complete', 'java:lsp:close', 'java:lsp:status'
]);
contextBridge.exposeInMainWorld('classTime', {
  invoke(channel, payload) {
    if (!channels.has(channel)) return Promise.reject(new Error('지원하지 않는 동작입니다.'));
    return ipcRenderer.invoke(channel, payload);
  },
  onJavaDiagnostics(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('java:lsp:diagnostics', listener);
    return () => ipcRenderer.removeListener('java:lsp:diagnostics', listener);
  }
});
