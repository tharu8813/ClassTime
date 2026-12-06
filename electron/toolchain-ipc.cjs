'use strict';
// IPC for the "실행 환경" (runtime) settings page. docs/RUNTIME_DESIGN.md §4.1.
// Progress is pushed to the requesting window as `toolchain:progress` events.

function registerToolchainHandlers(ipcMain, dialog, manager, { log = () => {}, appVersion = null } = {}) {
  const language = value => {
    if (!['java', 'python', 'csharp', 'c', 'pack'].includes(value)) throw new Error('지원하지 않는 언어입니다.');
    return value;
  };
  const progress = (event, lang) => data => {
    try { if (!event.sender.isDestroyed?.()) event.sender.send('toolchain:progress', { ...data, ...(lang === 'pack' && data.language && data.language !== 'pack' ? { itemLanguage: data.language } : {}), language: lang }); } catch {}
  };
  const wrap = (label, task) => task().catch(error => {
    if (error.code !== 'CANCELED') log(`${label}: ${error.message}`);
    throw error;
  });

  ipcMain.handle('toolchain:overview', (_event, payload) => manager.overview({ refresh: payload?.refresh === true }));

  ipcMain.handle('toolchain:install', (event, payload) => {
    const entry = manager.catalog.get(payload?.catalogId);
    if (!entry) throw new Error('카탈로그에 없는 실행 환경입니다.');
    return wrap(`실행 환경 설치 실패 (${entry.id})`, () => manager.install(entry.id, { onProgress: progress(event, entry.language) }));
  });

  // Import one of the runtimes the last detection found on this PC.
  ipcMain.handle('toolchain:import', (event, payload) => {
    const lang = language(payload?.language);
    if (typeof payload?.root !== 'string') throw new Error('가져올 경로가 없습니다.');
    return wrap('실행 환경 가져오기 실패', () => manager.importDetected(lang, payload.root, payload.version, { onProgress: progress(event, lang) }));
  });

  // Import a runtime from a folder the user picks in a native dialog.
  ipcMain.handle('toolchain:import-folder', async (event, payload) => {
    const lang = language(payload?.language);
    const choice = await dialog.showOpenDialog({ title: '가져올 실행 환경 폴더 선택', properties: ['openDirectory'] });
    if (choice.canceled || !choice.filePaths[0]) return null;
    const candidates = manager.detector.inspectFolder(lang, choice.filePaths[0]).filter(item => item.complete);
    if (!candidates.length) {
      const hint = { java: 'bin\\javac.exe가 있는 JDK 폴더', python: 'python.exe가 있는 폴더', csharp: 'dotnet.exe와 sdk 폴더가 있는 .NET 폴더', c: 'bin\\gcc.exe가 있는 MinGW-w64 폴더 (예: C:\\mingw64)' }[lang];
      throw new Error(`사용할 수 있는 실행 환경이 아닙니다. ${hint}를 선택하세요.`);
    }
    return wrap('실행 환경 가져오기 실패', () => manager.importDetected(lang, candidates[0].root, candidates[0].version, { manual: true, onProgress: progress(event, lang) }));
  });

  ipcMain.handle('toolchain:cancel', (_event, payload) => { const lang = language(payload?.language); return lang === 'pack' ? manager.cancelPack() : manager.cancel(lang); });

  // ---- R6: offline runtime packs. Paths come only from native dialogs in this process.
  const { packName } = require('../core/toolchain/pack.cjs');
  const opened = new Map(); // token → pack file chosen in the open dialog
  ipcMain.handle('toolchain:pack-create', async (event, payload) => {
    const ids = Array.isArray(payload?.ids) ? payload.ids.filter(id => typeof id === 'string').slice(0, 20) : [];
    if (!ids.length) throw new Error('팩에 넣을 실행 환경을 고르세요.');
    const choice = await dialog.showSaveDialog({ title: '실행 환경 팩 저장', defaultPath: packName(), filters: [{ name: 'ClassTime 실행 환경 팩', extensions: ['ctpack'] }] });
    if (choice.canceled || !choice.filePath) return null;
    const target = choice.filePath.toLowerCase().endsWith('.ctpack') ? choice.filePath : `${choice.filePath}.ctpack`;
    return wrap('실행 환경 팩 만들기 실패', () => manager.createPack(ids, target, { onProgress: progress(event, 'pack'), appVersion }));
  });
  ipcMain.handle('toolchain:pack-open', async () => {
    const choice = await dialog.showOpenDialog({ title: '실행 환경 팩 열기', properties: ['openFile'], filters: [{ name: 'ClassTime 실행 환경 팩', extensions: ['ctpack'] }] });
    if (choice.canceled || !choice.filePaths[0]) return null;
    const file = choice.filePaths[0];
    const { manifest, size } = await wrap('실행 환경 팩 열기 실패', () => manager.inspectPack(file));
    const token = require('node:crypto').randomUUID();
    opened.clear(); opened.set(token, file);
    return { token, name: require('node:path').basename(file), size, createdAt: manifest.createdAt, app: manifest.app,
      toolchains: manifest.toolchains.map(m => ({ language: m.language, version: m.version, vendor: m.vendor, kind: m.kind, verified: m.verified, bytes: m.size || m.bytes })) };
  });
  ipcMain.handle('toolchain:pack-install', async (event, payload) => {
    const file = opened.get(String(payload?.token || ''));
    if (!file) throw new Error('팩을 다시 열어 주세요.');
    const { manifest } = await manager.inspectPack(file);
    const unverified = manifest.toolchains.filter(m => !m.verified);
    let allowUnverified = false;
    if (unverified.length) {
      const names = unverified.map(m => `${m.language === 'c' ? 'C/C++' : m.language} ${m.version}`).join(', ');
      const decision = await dialog.showMessageBox({ type: 'warning', buttons: ['확인된 항목만 설치', '모두 설치', '취소'], defaultId: 0, cancelId: 2,
        message: '출처를 확인할 수 없는 실행 환경이 팩에 있습니다.', detail: `${names}\n\n교사 PC에서 복사해 넣은 실행 환경이라 공식 배포본인지 확인할 수 없습니다. 팩을 만든 사람을 믿을 수 있을 때만 "모두 설치"를 고르세요. 파일 손상 여부는 모두 검사합니다.` });
      if (decision.response === 2) return null;
      allowUnverified = decision.response === 1;
    }
    return wrap('실행 환경 팩 설치 실패', () => manager.installPack(file, { allowUnverified, onProgress: progress(event, 'pack') }));
  });
  ipcMain.handle('toolchain:activate', (_event, payload) => manager.activate(language(payload?.language), payload?.id ?? null));
  ipcMain.handle('toolchain:verify', (event, payload) => manager.verify(String(payload?.id || '')));

  ipcMain.handle('toolchain:remove', async (_event, payload) => {
    const item = await manager.store.get(String(payload?.id || ''));
    if (!item) throw new Error('설치된 실행 환경이 없습니다.');
    const decision = await dialog.showMessageBox({ type: 'warning', buttons: ['제거', '취소'], defaultId: 1, cancelId: 1,
      message: `${{ csharp: '.NET SDK', java: 'JDK', python: 'Python', c: 'GCC' }[item.language] || item.language} ${item.version}을(를) ClassTime에서 제거할까요?`,
      detail: `ClassTime 전용 폴더만 삭제합니다. PC에 원래 설치된 프로그램은 바뀌지 않습니다.\n${item.root}` });
    if (decision.response !== 0) return false;
    await manager.remove(item.id);
    return true;
  });
}

module.exports = { registerToolchainHandlers };
