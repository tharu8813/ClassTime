'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const allow = new Set([
  'app:info', 'lesson:open', 'lesson:save', 'result:open-many', 'report:csv',
  'settings:storage', 'settings:save-folder', 'settings:diagnostics', 'settings:check-data',
  'workspace:create', 'workspace:open', 'workspace:save', 'workspace:history', 'workspace:restore', 'workspace:backup',
  'workspace:import-legacy', 'workspace:publish',
  'workspace:recent', 'workspace:open-recent',
  'workspace:preview',
  'workspace:execute', 'workspace:stop', 'workspace:library',
  'toolchains:select-jdk',
  'student:profiles', 'student:profile:create', 'student:profile:select', 'student:workspaces', 'student:current', 'student:open',
  'student:import', 'student:save', 'student:run', 'student:check', 'student:stop', 'student:submit', 'student:restore', 'student:history', 'student:undo-restore',
  'student:resolve-conflict',
  'student:import-legacy-progress',
  'student:profile:delete', 'student:backup', 'student:backups', 'student:backup:delete',
  'teacher:gradebook', 'teacher:import-results', 'teacher:approve', 'teacher:student-save', 'teacher:verification-history', 'teacher:regrade', 'teacher:compare',
  'teacher:student-delete', 'teacher:submission-delete', 'teacher:export-csv',
  'progress:load', 'progress:save', 'toolchains:status', 'code:run', 'code:grade', 'result:save',
  'java:lsp:open', 'java:lsp:change', 'java:lsp:complete', 'java:lsp:close', 'java:lsp:status'
]);
contextBridge.exposeInMainWorld('classTime', Object.freeze({
  invoke(channel, payload) {
    if (!allow.has(channel)) return Promise.reject(new Error('지원하지 않는 동작입니다.'));
    if (process.argv.includes('--classtime-preview')) {
      if (channel === 'app:info') return ipcRenderer.invoke('preview:info');
      if (channel.startsWith('student:')) return ipcRenderer.invoke(channel.replace('student:', 'preview:'), payload);
    }
    return ipcRenderer.invoke(channel, payload);
  },
  onJavaDiagnostics(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('java:lsp:diagnostics', listener);
    return () => ipcRenderer.removeListener('java:lsp:diagnostics', listener);
  },
  onVerificationProgress(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('teacher:verification', listener);
    return () => ipcRenderer.removeListener('teacher:verification', listener);
  }
}));
