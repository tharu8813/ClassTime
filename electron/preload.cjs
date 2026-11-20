'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const allow = new Set([
  'app:info', 'lesson:open', 'lesson:save', 'result:open-many', 'report:csv',
  'progress:load', 'progress:save', 'toolchains:status', 'code:run', 'code:grade', 'result:save',
  'java:lsp:open', 'java:lsp:change', 'java:lsp:complete', 'java:lsp:close', 'java:lsp:status'
]);
contextBridge.exposeInMainWorld('classTime', Object.freeze({
  invoke(channel, payload) {
    if (!allow.has(channel)) return Promise.reject(new Error('지원하지 않는 동작입니다.'));
    return ipcRenderer.invoke(channel, payload);
  },
  onJavaDiagnostics(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('java:lsp:diagnostics', listener);
    return () => ipcRenderer.removeListener('java:lsp:diagnostics', listener);
  }
}));
