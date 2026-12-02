'use strict';
const fs = require('node:fs/promises'), fsSync = require('node:fs'), path = require('node:path');
const { writeAtomic } = require('../core/atomic-file.cjs');

function registerSettingsHandlers(ipcMain, dialog, { userData, role, version, getWorkspaceFilename = () => null, toolchainStatus = () => ({}) }) {
  const filename = path.join(userData, 'app-settings.json'), logFile = path.join(userData, 'logs', 'diagnostics.log');
  const wizardMarker = path.join(userData, `startup-wizard-${role}.done`);
  let saveDirectory = null, configWarning = '', queue = Promise.resolve();
  try {
    const saved = JSON.parse(fsSync.readFileSync(filename, 'utf8'));
    if (saved.saveDirectory !== null && (typeof saved.saveDirectory !== 'string' || !path.isAbsolute(saved.saveDirectory))) throw new Error('설정 경로 오류');
    saveDirectory = saved.saveDirectory;
  } catch (error) { if (error.code !== 'ENOENT') configWarning = '저장 위치 설정을 읽지 못해 기본 위치를 사용합니다.'; }
  function log(message) {
    queue = queue.catch(() => {}).then(async () => {
      await fs.mkdir(path.dirname(logFile), { recursive: true });
      const size = await fs.stat(logFile).then(stat => stat.size).catch(() => 0);
      if (size > 256_000) await writeAtomic(logFile, '');
      await fs.appendFile(logFile, JSON.stringify({ time: new Date().toISOString(), message: String(message).slice(0, 2000) }) + '\n', 'utf8');
    }).catch(() => {});
  }
  const dialogs = {
    showOpenDialog: (...args) => dialog.showOpenDialog(...args), showMessageBox: (...args) => dialog.showMessageBox(...args),
    async showSaveDialog(options = {}) {
      const next = { ...options };
      if (saveDirectory && (!next.defaultPath || !path.isAbsolute(next.defaultPath))) {
        if (!(await fs.stat(saveDirectory).catch(() => null))?.isDirectory()) throw new Error('기본 내보내기 폴더에 접근할 수 없습니다. 앱 설정에서 폴더를 다시 선택하세요.');
        next.defaultPath = path.join(saveDirectory, next.defaultPath || 'ClassTime');
      }
      return dialog.showSaveDialog(next);
    }
  };
  ipcMain.handle('settings:storage', () => ({ userData, saveDirectory, configWarning }));
  ipcMain.handle('settings:wizard-needed', () => !fsSync.existsSync(wizardMarker));
  ipcMain.handle('settings:wizard-complete', () => writeAtomic(wizardMarker, 'complete\n'));
  ipcMain.handle('settings:save-folder', async (_event, payload) => {
    let directory = null;
    if (payload?.reset !== true) {
      const choice = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] });
      if (choice.canceled || !choice.filePaths[0]) return null;
      directory = choice.filePaths[0];
      if (!path.isAbsolute(directory) || !(await fs.stat(directory)).isDirectory()) throw new Error('저장 폴더를 선택하세요.');
    }
    await writeAtomic(filename, JSON.stringify({ saveDirectory: directory })); saveDirectory = directory; configWarning = '';
    return { userData, saveDirectory };
  });
  ipcMain.handle('settings:diagnostics', async () => {
    await queue;
    const text = await fs.readFile(logFile, 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
    return { role, version, platform: process.platform, node: process.versions.node, electron: process.versions.electron || null,
      toolchains: toolchainStatus(), configWarning, log: text.trim().split('\n').filter(Boolean).slice(-50).join('\n') };
  });
  ipcMain.handle('settings:check-data', () => {
    const target = role === 'student' ? path.join(userData, 'learning.sqlite') : getWorkspaceFilename();
    // Student work is in each .classtime file, checked (authenticated encryption) whenever it is opened; only an
    // older ClassTime's learning.sqlite is left to check here.
    if (role === 'student' && !fsSync.existsSync(target)) return { ok: true, message: '학습 데이터는 각 .classtime 파일에 암호화되어 저장되며, 열 때마다 손상·변조 여부를 확인합니다.' };
    if (!target || !fsSync.existsSync(target)) return { ok: false, message: '워크스페이스를 먼저 열어 주세요.' };
    try {
      if (role === 'student') require('../core/learning-store.cjs').validateLearningDatabase(target);
      else {
        const { WorkspaceStore } = require('../core/workspace-store.cjs'), store = new WorkspaceStore(target);
        try { if (store.db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw new Error('DB 무결성 오류'); store.load(); } finally { store.close(); }
      }
      return { ok: true, message: '데이터 검사를 통과했습니다. 원본은 변경하지 않았습니다.' };
    } catch (error) { log(`데이터 검사 실패: ${error.message}`); return { ok: false, message: error.message }; }
  });
  return { dialogs, log };
}
module.exports = { registerSettingsHandlers };
