'use strict';
// A dedicated sandboxed window: no general ClassTime IPC bridge and no filesystem access.
const path = require('node:path');
function createWorkspacePasswordPrompt({ BrowserWindow, ipcMain, getParent }) {
  return () => new Promise((resolve, reject) => {
    const parent = getParent();
    if (!parent || parent.isDestroyed()) return reject(new Error('교사 비밀번호 창을 열 수 없습니다.'));
    const win = new BrowserWindow({ parent, modal: true, width: 470, height: 280, resizable: false, show: false,
      autoHideMenuBar: true, title: '워크스페이스 비밀번호',
      webPreferences: { preload: path.join(__dirname, 'workspace-password-preload.cjs'), contextIsolation: true,
        sandbox: true, nodeIntegration: false, webSecurity: true, devTools: false } });
    const channel = 'workspace-password:answer';
    let done = false;
    function finish(error, value) {
      if (done) return;
      done = true;
      ipcMain.removeListener(channel, answer);
      if (!win.isDestroyed()) win.destroy();
      if (error) reject(error); else resolve(value);
    }
    function answer(event, value) {
      if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) return;
      if (value !== null && (typeof value !== 'string' || value.length > 128)) return;
      finish(null, value);
    }
    ipcMain.on(channel, answer);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', event => event.preventDefault());
    win.once('closed', () => finish(null, null));
    win.once('ready-to-show', () => { if (!win.isDestroyed()) win.show(); });
    win.loadFile(path.join(__dirname, 'workspace-password.html')).catch(error => finish(error));
  });
}
module.exports = { createWorkspacePasswordPrompt };
