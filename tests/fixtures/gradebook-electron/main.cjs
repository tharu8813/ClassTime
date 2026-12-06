'use strict';
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { registerGradebookHandlers } = require('../../../electron/gradebook-ipc.cjs');
const { Gradebook } = require('../../../core/gradebook.cjs');
const { WorkspaceStore } = require('../../../core/workspace-store.cjs');
const { createWorkspace } = require('../../../core/workspace.cjs');
const { newSession } = require('../../../core/learning.cjs');
const dir = process.env.CLASSTIME_GRADEBOOK_SMOKE_DIR;
if (!dir) throw new Error('Missing smoke directory');
const filename = path.join(dir, 'smoke.classworkspace');
app.setPath('userData', dir);
app.disableHardwareAcceleration();
let win, finished = false;
function finish(report) {
  if (finished) return;
  finished = true;
  fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify(report), 'utf8');
  win?.destroy();
  app.exit(report.error ? 1 : 0);
}
app.whenReady().then(async () => {
  const workspace = createWorkspace('성적 스모크');
  const store = new WorkspaceStore(filename, { create: true }); store.save(workspace, 0); store.close();
  const book = new Gradebook(filename, { shared: true });
  try {
    for (let i = 0; i < 501; i++) {
      const n = i % 101, id = 'submission-' + i;
      const session = newSession({ id: 'student-' + n, name: n < 2 ? '동명이인' : '학생 ' + n, grade: '2', className: '1', number: String(n + 1) }, workspace, { id: 'd', metadata: {} });
      book.add({ session, manifest: { id, contentHash: 'hash-' + i, metadata: { distributionId: 'd', distributionHash: 'a'.repeat(64) } } }, workspace.id);
      book.recordVerification(id, { id: 'verification-' + i, status: 'verified', score: i % 101 });
    }
  } finally { book.close(); }
  let queryCalls = 0, failNext = false;
  // Use the production SQLite-backed read handler via the real Electron IPC
  // transport. Other native handlers are intentionally not registered here.
  registerGradebookHandlers({ handle(channel, handler) {
    if (channel !== 'teacher:gradebook') return;
    ipcMain.handle(channel, async (event, payload) => {
      queryCalls++;
      if (failNext) { failNext = false; throw new Error('fixture read failure'); }
      return handler(event, payload);
    });
  } }, {}, { getFilename: () => filename }, () => ({}), null, null, dir);
  ipcMain.handle('gradebook-smoke:fail-next', () => { failNext = true; });
  win = new BrowserWindow({ show: false, width: 1100, height: 720, webPreferences: {
    preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false
  } });
  win.webContents.on('render-process-gone', (_event, details) => finish({ error: 'Renderer terminated: ' + details.reason }));
  await win.loadFile(path.join(dir, 'index.html'));
  const report = await win.webContents.executeJavaScript('window.runGradebookSmoke()');
  finish({ ...report, queryCalls });
}).catch(error => finish({ error: error.stack || String(error) }));
