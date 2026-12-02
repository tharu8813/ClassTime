'use strict';
// IPC for the "실행 환경" (runtime) settings page. docs/RUNTIME_DESIGN.md §4.1.
// Progress is pushed to the requesting window as `toolchain:progress` events.

function registerToolchainHandlers(ipcMain, dialog, manager, { log = () => {} } = {}) {
  const language = value => {
    if (!['java', 'python', 'csharp', 'c'].includes(value)) throw new Error('지원하지 않는 언어입니다.');
    return value;
  };
  const progress = (event, lang) => data => {
    try { if (!event.sender.isDestroyed?.()) event.sender.send('toolchain:progress', { language: lang, ...data }); } catch {}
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

  ipcMain.handle('toolchain:cancel', (_event, payload) => manager.cancel(language(payload?.language)));
  ipcMain.handle('toolchain:activate', (_event, payload) => manager.activate(language(payload?.language), payload?.id ?? null));
  ipcMain.handle('toolchain:verify', (event, payload) => manager.verify(String(payload?.id || '')));

  ipcMain.handle('toolchain:remove', async (_event, payload) => {
    const item = await manager.store.get(String(payload?.id || ''));
    if (!item) throw new Error('설치된 실행 환경이 없습니다.');
    const decision = await dialog.showMessageBox({ type: 'warning', buttons: ['제거', '취소'], defaultId: 1, cancelId: 1,
      message: `${item.language === 'csharp' ? '.NET SDK' : item.language === 'java' ? 'JDK' : 'Python'} ${item.version}을(를) ClassTime에서 제거할까요?`,
      detail: `ClassTime 전용 폴더만 삭제합니다. PC에 원래 설치된 프로그램은 바뀌지 않습니다.\n${item.root}` });
    if (decision.response !== 0) return false;
    await manager.remove(item.id);
    return true;
  });
}

module.exports = { registerToolchainHandlers };
