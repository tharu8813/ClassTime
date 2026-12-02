'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const allow = new Set([
  'app:info', 'lesson:open',
  'window:confirm', 'settings:storage', 'settings:save-folder', 'settings:diagnostics', 'settings:check-data',
  'settings:reset-options', 'settings:reset', 'settings:reset-cancel',
  'settings:wizard-needed', 'settings:wizard-complete',
  'workspace:create', 'workspace:open', 'workspace:save', 'workspace:history', 'workspace:restore', 'workspace:backup',
  'workspace:import-legacy', 'workspace:publish',
  'workspace:recent', 'workspace:open-recent',
  'workspace:preview',
  'workspace:execute', 'workspace:stop', 'workspace:library',
  'toolchains:select-jdk',
  'student:file', 'student:current',
  'student:import', 'student:save', 'student:run', 'student:check', 'student:stop', 'student:submit', 'student:restore', 'student:history', 'student:undo-restore',
  'student:resolve-conflict', 'student:timeline', 'student:timeline-record',
  'student:import-legacy-progress',
  'teacher:gradebook', 'teacher:import-results', 'teacher:submission-detail', 'teacher:submission-export', 'teacher:open-review', 'teacher:student-save', 'teacher:verification-history', 'teacher:regrade', 'teacher:compare',
  'teacher:student-delete', 'teacher:submission-delete', 'teacher:export-csv', 'teacher:student-file',
  'progress:load', 'progress:save', 'toolchains:status', 'code:run', 'code:grade', 'result:save',
  'java:lsp:open', 'java:lsp:change', 'java:lsp:complete', 'java:lsp:close', 'java:lsp:status',
  'toolchain:overview', 'toolchain:install', 'toolchain:import', 'toolchain:import-folder', 'toolchain:cancel',
  'toolchain:activate', 'toolchain:verify', 'toolchain:remove', 'toolchain:pack-create', 'toolchain:pack-open', 'toolchain:pack-install',
  'dbcheck:run', 'externalide:status', 'externalide:choose-eclipse', 'student:external-ide', 'workspace:external-ide',
  'db:inspect', 'db:provision', 'db:import-xlsx', 'student:db', 'student:project', 'run:start', 'run:input', 'run:eof', 'run:stop', 'run:cache-size', 'run:cache-clear', 'run:diagnose', 'window:chrome',
  'ai:status', 'ai:login', 'ai:logout', 'ai:models', 'ai:preferences', 'ai:author', 'ai:cancel', 'ai:tutor-open',
  'ai:chatgpt-login', 'ai:chatgpt-cancel', 'ai:welcomed', 'ai:open-usage',
  'ai:agent-send', 'ai:agent-approve', 'ai:agent-mode', 'ai:agent-cancel', 'ai:agent-reset'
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
  onToolchainProgress(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('toolchain:progress', listener);
    return () => ipcRenderer.removeListener('toolchain:progress', listener);
  },
  onRunEvent(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('run:event', listener);
    return () => ipcRenderer.removeListener('run:event', listener);
  },
  onProjectSync(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('student:project-sync', listener);
    return () => ipcRenderer.removeListener('student:project-sync', listener);
  },
  // AI 도우미 progress: thinking, messages, step cards (pending approval / done) and applied workspace changes.
  onAiAgentEvent(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('ai:agent-event', listener);
    return () => ipcRenderer.removeListener('ai:agent-event', listener);
  },
  onExternalIde(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('externalide:import', listener);
    return () => ipcRenderer.removeListener('externalide:import', listener);
  },
  // The open .classtime file: saved / could not be saved (core/student-files.cjs), and files opened from Windows.
  onFileStatus(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('student:file-status', listener);
    return () => ipcRenderer.removeListener('student:file-status', listener);
  },
  onOpenFile(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('student:open-file', listener);
    return () => ipcRenderer.removeListener('student:open-file', listener);
  },
  onVerificationProgress(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('teacher:verification', listener);
    return () => ipcRenderer.removeListener('teacher:verification', listener);
  }
}));
