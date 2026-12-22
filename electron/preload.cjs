'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');
let dropId = 0, droppedPaths = [], droppedAt = 0;
// Electron prefixes a handler's error with "Error invoking remote method '<channel>': Error: ". That is for
// developers; every page shows error.message to a teacher or student, so it is removed once, here.
const readable = error => {
  const message = String(error?.message || error || '');
  const text = message.replace(/^Error invoking remote method '[^']*': (?:Error: )?/, '');
  return Promise.reject(text === message && error instanceof Error ? error : new Error(text || '요청을 처리하지 못했습니다.'));
};
const call = (channel, payload) => ipcRenderer.invoke(channel, payload).catch(readable);
const allow = new Set([
  'app:info', 'lesson:open', 'app-update:status', 'app-update:check', 'app-update:download', 'app-update:retry',
  'app-update:cancel-download', 'app-update:install', 'app-update:settings', 'app-update:clear-cache',
  'window:confirm', 'clipboard:write-text', 'settings:storage', 'settings:save-folder', 'settings:diagnostics', 'settings:check-data',
  'settings:reset-options', 'settings:reset', 'settings:reset-cancel',
  'settings:wizard-needed', 'settings:wizard-complete',
  'workspace:create', 'workspace:create-path', 'workspace:open', 'workspace:save', 'workspace:history', 'workspace:restore', 'workspace:backup', 'workspace:backup-encrypted', 'workspace:restore-encrypted', 'workspace:clone', 'workspace:backup-incremental', 'workspace:incremental-list', 'workspace:restore-incremental', 'workspace:password-status', 'workspace:password-change', 'workspace:recovery-list', 'workspace:recovery-restore', 'workspace:recover-locked', 'workspace:transfer-status', 'workspace:inspect-encrypted', 'workspace:scratch-list', 'workspace:scratch-open',
  'workspace:import-legacy', 'workspace:publish', 'workspace:publish-check',
  'workspace:recent', 'workspace:open-recent',
  'teacher:launch-file',
  'workspace:preview',
  'workspace:execute', 'workspace:stop', 'workspace:library', 'workspace:nuget-search',
  'toolchains:select-jdk',
  'student:file', 'student:current',
  'student:import', 'student:save', 'student:run', 'student:check', 'student:stop', 'student:submit', 'student:restore', 'student:history', 'student:undo-restore',
  'student:source-file', 'student:reopen-problem', 'student:resolve-conflict', 'student:timeline', 'student:timeline-record',
  'student:import-legacy-progress',
  'teacher:gradebook', 'teacher:import-results', 'teacher:submission-detail', 'teacher:submission-export', 'teacher:open-review', 'teacher:student-save', 'teacher:student-key-reset', 'teacher:verification-history', 'teacher:regrade', 'teacher:regrade-batch', 'teacher:compare',
  'teacher:student-delete', 'teacher:submission-delete', 'teacher:export-csv', 'teacher:student-file',
  'progress:load', 'progress:save', 'toolchains:status', 'code:run', 'code:grade', 'result:save',
  'java:lsp:open', 'java:lsp:complete', 'java:lsp:definition', 'java:lsp:close', 'java:lsp:status',
  'csharp:completion:open', 'csharp:completion:complete', 'csharp:completion:definition', 'csharp:completion:close',
  'toolchain:overview', 'toolchain:install', 'toolchain:import', 'toolchain:import-folder', 'toolchain:cancel',
  'toolchain:activate', 'toolchain:verify', 'toolchain:remove', 'toolchain:pack-create', 'toolchain:pack-open', 'toolchain:pack-install',
  'dbcheck:run', 'externalide:status', 'externalide:choose-eclipse', 'externalide:nuget-offline', 'externalide:nuget-lock', 'student:external-ide', 'workspace:external-ide', 'workspace:project-template', 'workspace:external-starter-files',
  'db:inspect', 'db:recovery-records', 'db:recover-session', 'db:provision', 'db:import-xlsx', 'student:db', 'student:project', 'run:start', 'run:input', 'run:eof', 'run:stop', 'run:cache-size', 'run:cache-clear', 'run:diagnose', 'window:chrome',
  'ai:status', 'ai:login', 'ai:logout', 'ai:models', 'ai:test-connection', 'ai:preferences', 'ai:author', 'ai:cancel', 'ai:open-console',
  'ai:tutor-open', 'ai:tutor-close', 'ai:tutor-info', 'ai:tutor-ask', 'ai:tutor-remember', 'ai:tutor-cancel', 'ai:tutor-reset',
  'ai:tutor-sessions', 'ai:tutor-chat-open',
  'ai:chatgpt-login', 'ai:chatgpt-cancel', 'ai:welcomed', 'ai:open-usage',
  'ai:openrouter-login', 'ai:openrouter-cancel',
  'ai:local-status', 'ai:local-install', 'ai:local-cancel-install', 'ai:local-start', 'ai:local-stop',
  'ai:local-pull', 'ai:local-cancel-pull', 'ai:local-remove', 'ai:local-recommend', 'ai:local-server',
  'ai:agent-send', 'ai:agent-approve', 'ai:agent-answer', 'ai:agent-mode', 'ai:agent-cancel', 'ai:agent-reset',
  'cloud:auth-state', 'cloud:auth-check', 'cloud:auth-sign-in', 'cloud:auth-sign-out', 'cloud:auth-open-web', 'cloud:status', 'cloud:entitlements', 'cloud:service-notices',
  'cloud:workspace-list', 'cloud:workspace-trash', 'cloud:workspace-create', 'cloud:workspace-open', 'cloud:workspace-rename',
  'cloud:workspace-duplicate', 'cloud:workspace-delete', 'cloud:workspace-restore', 'cloud:workspace-purge', 'cloud:workspace-import-local',
  'cloud:workspace-export-local', 'cloud:workspace-sync', 'cloud:workspace-sync-status', 'cloud:workspace-conflict-detail',
  'cloud:workspace-conflict-resolve', 'cloud:workspace-quota',
  'cloud:workspace-status', 'cloud:workspace-upload', 'cloud:workspace-pull', 'cloud:workspace-download',
  'cloud:workspace-export', 'cloud:workspace-cancel', 'cloud:workspace-unlink', 'cloud:workspace-versions',
  'cloud:workspace-version-create', 'cloud:workspace-backups', 'cloud:workspace-backup-create',
  'cloud:workspace-storage-usage', 'cloud:workspace-queue-state', 'cloud:workspace-queue-retry',
  'cloud:workspace-queue-flush', 'cloud:workspace-auto-sync',
  // Main registers these only in a fresh, explicit local teacher review profile.
  'cloud:workspace-collaboration-session', 'cloud:workspace-collaboration-invite', 'cloud:workspace-collaboration-inbox',
  'cloud:workspace-collaboration-roster', 'cloud:workspace-collaboration-search', 'cloud:workspace-collaboration-respond', 'cloud:workspace-collaboration-end',
  'cloud:publish-status', 'cloud:publish-lesson-selection', 'cloud:publish-local-selection', 'cloud:publish-validate', 'cloud:publish-publish', 'cloud:publish-unpublish',
  'cloud:publish-settings', 'cloud:publish-snapshots', 'cloud:publish-join-code-issue', 'cloud:publish-join-code-revoke',
  'cloud:publish-enrollments', 'cloud:publish-enrollment-update', 'cloud:publish-visibility-set', 'cloud:publish-deadline-set',
  // Phase 6C: teacher online submission management and official regrading (teacher boundary in ipc-security.cjs).
  'cloud:grading-list-submissions', 'cloud:grading-get-submission-detail', 'cloud:grading-load-submission-code',
  'cloud:grading-grade-submission', 'cloud:grading-grade-batch', 'cloud:grading-cancel-batch',
  'cloud:grading-record-manual-grade', 'cloud:grading-add-feedback', 'cloud:grading-request-resubmission',
  'cloud:grading-close-resubmission', 'cloud:grading-get-gradebook', 'cloud:grading-export-gradebook-csv',
  'cloud:grading-list-announcements', 'cloud:grading-create-announcement', 'cloud:grading-update-announcement', 'cloud:grading-withdraw-announcement',
  'cloud:grading-live-overview', 'cloud:grading-live-student', 'cloud:grading-live-draft-code', 'cloud:grading-live-grades', 'cloud:grading-live-record-grade',
  'cloud:enrollment-join', 'cloud:enrollment-list', 'cloud:enrollment-withdraw',
  'cloud:enrollment-open', 'cloud:enrollment-sync', 'cloud:enrollment-status',
  // Phase 6B: Student online learning sync and submission channels
  'cloud:learning-sync-progress', 'cloud:learning-save-draft', 'cloud:learning-resolve-conflict',
  'cloud:learning-compare-conflict',
  'cloud:learning-record-attempt', 'cloud:learning-prepare-submit', 'cloud:learning-submit-problem',
  'cloud:learning-submit-lesson', 'cloud:learning-retry-queue', 'cloud:learning-list-submissions',
  'cloud:learning-get-submission-detail', 'cloud:learning-list-announcements',
  'cloud:learning-presence', 'cloud:learning-live-grades', 'cloud:learning-ack-live-grade',
  'ai:agent-sessions', 'ai:agent-open', 'ai:agent-usage', 'ai:agent-applied', 'ai:agent-review', 'ai:agent-steer'
]);
contextBridge.exposeInMainWorld('classTime', Object.freeze({
  onFileDrop(callback) {
    window.addEventListener('drop', event => {
      // Resolve paths in the isolated preload only for a native file drop.
      if (!event.isTrusted || !event.dataTransfer?.files.length) return;
      event.preventDefault();
      const files = Array.from(event.dataTransfer.files);
      const paths = files.map(file => webUtils.getPathForFile(file));
      droppedPaths = [];
      if (paths.some(path => !path)) return;
      if (paths.length > 100) return;
      droppedPaths = paths;
      droppedAt = Date.now();
      callback(files.map(file => file.name), ++dropId);
    }, true);
  },
  async invokeDrop(id) {
    if (id !== dropId || !droppedPaths.length || Date.now() - droppedAt > 60000) {
      droppedPaths = []; throw new Error('파일을 다시 놓아 주세요.');
    }
    const paths = droppedPaths;
    droppedPaths = [];
    return call('file:drop', paths);
  },
  invoke(channel, payload) {
    if (!allow.has(channel)) return Promise.reject(new Error('지원하지 않는 동작입니다.'));
    if (process.argv.includes('--classtime-preview')) {
      if (channel.startsWith('cloud:')) return Promise.reject(new Error('학생 미리보기에서는 ClassTime 계정을 사용할 수 없습니다.'));
      if (channel === 'app:info') return Promise.all([
        call('app:info'), call('preview:info')
      ]).then(([appInfo, previewInfo]) => ({ ...appInfo, ...previewInfo, role: 'student' }));
      if (channel.startsWith('student:')) return call(channel.replace('student:', 'preview:'), payload);
    }
    return call(channel, payload);
  },
  onAppUpdate(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('app-update:status', listener);
    return () => ipcRenderer.removeListener('app-update:status', listener);
  },
  // ClassTime account and connection changes (no tokens: see electron/cloud/auth.cjs publicState).
  onCloudChange(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('cloud:changed', listener);
    return () => ipcRenderer.removeListener('cloud:changed', listener);
  },
  onCloudWorkspaceEvent(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('cloud:workspace-event', listener);
    return () => ipcRenderer.removeListener('cloud:workspace-event', listener);
  },
  onCloudWorkspaceChange(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('cloud:workspace-changed', listener);
    return () => ipcRenderer.removeListener('cloud:workspace-changed', listener);
  },
  onCloudPublishEvent(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('cloud:publish-event', listener);
    return () => ipcRenderer.removeListener('cloud:publish-event', listener);
  },
  // Phase 6C: batch_progress, limited_external_confirm (teacher Editor only).
  onCloudGradingEvent(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('cloud:grading-event', listener);
    return () => ipcRenderer.removeListener('cloud:grading-event', listener);
  },
  onCloudEnrollmentEvent(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('cloud:enrollment-event', listener);
    return () => ipcRenderer.removeListener('cloud:enrollment-event', listener);
  },
  // Phase 6B: Student online learning events
  onCloudLearningEvent(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('cloud:learning-event', listener);
    return () => ipcRenderer.removeListener('cloud:learning-event', listener);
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
  onAiTutorEvent(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('ai:tutor-event', listener);
    return () => ipcRenderer.removeListener('ai:tutor-event', listener);
  },
  onAiLocalProgress(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('ai:local-progress', listener);
    return () => ipcRenderer.removeListener('ai:local-progress', listener);
  },
  onAiLocalState(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('ai:local-state', listener);
    return () => ipcRenderer.removeListener('ai:local-state', listener);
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
  onPublishProgress(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('workspace:publish-progress', listener);
    return () => ipcRenderer.removeListener('workspace:publish-progress', listener);
  },
  onVerificationProgress(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('teacher:verification', listener);
    return () => ipcRenderer.removeListener('teacher:verification', listener);
  }
}));
