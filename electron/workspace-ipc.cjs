'use strict';
const fs = require('node:fs/promises');
const { createWorkspace, migrateLesson } = require('../core/workspace.cjs');
const { WorkspaceStore, openWorkspace, updateWorkspace } = require('../core/workspace-store.cjs');
const { createDistribution } = require('../core/package-engine.cjs');
const { writeAtomic } = require('../core/atomic-file.cjs');
const { resolveSettings } = require('../core/workspace.cjs');
const { runJava, judgeJava } = require('../core/java-engine.cjs');

function registerWorkspaceHandlers(ipcMain, dialog, getToolchains = () => ({}), userData = null, runners = { runJava, judgeJava }) {
  let filename = null, lastBackup = 0;
  const recentFile = userData ? require('node:path').join(userData, 'recent-workspaces.json') : null;
  let recent = [];
  if (recentFile) {
    try { const loaded = JSON.parse(require('node:fs').readFileSync(recentFile, 'utf8')); if (Array.isArray(loaded)) recent = loaded.filter(r => typeof r.path === 'string' && typeof r.title === 'string' && typeof r.id === 'string').slice(0, 20); } catch {}
  }
  async function remember(saved) {
    const record = { id: require('node:crypto').createHash('sha256').update(filename).digest('hex'), title: saved.workspace.title, path: filename };
    recent = [record, ...recent.filter(r => r.id !== record.id)].slice(0, 20);
    if (recentFile) { try { await writeAtomic(recentFile, JSON.stringify(recent)); } catch { return { ...saved, warning: '작업은 열었으나 최근 파일 목록을 저장하지 못했습니다.' }; } }
    return saved;
  }
  ipcMain.handle('workspace:recent', () => recent);
  ipcMain.handle('workspace:open-recent', async (_e, p) => {
    const record = recent.find(r => r.id === p?.id); if (!record) throw new Error('최근 작업 기록이 없습니다.');
    const saved = openWorkspace(record.path); filename = record.path; lastBackup = 0; return remember(saved);
  });
  function maintain(saved) {
    if (Date.now() - lastBackup < 5 * 60_000) return saved;
    try {
      const store = new WorkspaceStore(filename);
      try { store.backup(); lastBackup = Date.now(); } finally { store.close(); }
      return saved;
    } catch (error) { return { ...saved, warning: `작업은 저장되었으나 별도 백업 생성에 실패했습니다: ${error.message}` }; }
  }
  ipcMain.handle('workspace:create', async () => {
    const result = await dialog.showSaveDialog({ defaultPath: 'ClassTime.classworkspace',
      filters: [{ name: 'ClassTime 교사 워크스페이스', extensions: ['classworkspace'] }] });
    if (result.canceled || !result.filePath) return null;
    const target = result.filePath.toLowerCase().endsWith('.classworkspace') ? result.filePath : `${result.filePath}.classworkspace`;
    // Never overwrite a workspace (even after the system save dialog's overwrite prompt).
    const handle = await fs.open(target, 'wx');
    await handle.close();
    try {
      const store = new WorkspaceStore(target, { create: true });
      let saved;
      try { saved = store.save(createWorkspace(), 0, 'create'); } finally { store.close(); }
      filename = target;
      lastBackup = 0; return remember(maintain(saved));
    } catch (error) { await fs.unlink(target).catch(() => {}); throw error; }
  });
  ipcMain.handle('workspace:open', async () => {
    const result = await dialog.showOpenDialog({ properties: ['openFile'],
      filters: [{ name: 'ClassTime 교사 워크스페이스', extensions: ['classworkspace'] }] });
    if (result.canceled || !result.filePaths[0]) return null;
    const target = result.filePaths[0];
    const saved = openWorkspace(target);
    filename = target;
    lastBackup = 0; return remember(saved);
  });
  const requireFile = () => { if (!filename) throw new Error('워크스페이스를 먼저 열어 주세요.'); return filename; };
  ipcMain.handle('workspace:save', (_event, p) => maintain(updateWorkspace(requireFile(), store => store.save(p?.workspace, p?.revision))));
  ipcMain.handle('workspace:history', () => {
    const store = new WorkspaceStore(requireFile());
    try { return store.history(); } finally { store.close(); }
  });
  ipcMain.handle('workspace:restore', (_event, p) => updateWorkspace(requireFile(), store => {
    store.backup(); return store.restore(p?.targetRevision, p?.revision);
  }));
  ipcMain.handle('workspace:backup', async () => {
    requireFile();
    const selection = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] });
    if (selection.canceled || !selection.filePaths[0]) return null;
    const store = new WorkspaceStore(filename);
    try { return store.backup(selection.filePaths[0]); } finally { store.close(); }
  });
  ipcMain.handle('workspace:import-legacy', async () => {
    requireFile();
    const selection = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: 'ClassTime 이전 수업', extensions: ['classtime'] }] });
    if (selection.canceled || !selection.filePaths[0]) return null;
    const selected = selection.filePaths[0];
    if ((await fs.stat(selected)).size > 5_000_000) throw new Error('이전 수업은 5MB 이하여야 합니다.');
    const migrated = migrateLesson(await fs.readFile(selected, 'utf8'));
    return updateWorkspace(filename, store => {
      store.backup();
      const current = store.load();
      if (current.workspace.lessons.some(l => migrated.lessons.some(m => m.id === l.id))) throw new Error('이미 가져온 수업입니다.');
      current.workspace.lessons.push(...migrated.lessons);
      return store.save(current.workspace, current.revision, 'import-legacy');
    });
  });
  ipcMain.handle('workspace:publish', async () => {
    const targetWorkspace = requireFile(), saved = openWorkspace(targetWorkspace);
    if (!saved.workspace.lessons.length || saved.workspace.lessons.some(l => !l.problems.length)) throw new Error('배포할 수업마다 문제를 추가하세요.');
    for (const l of saved.workspace.lessons) for (const p of l.problems) {
      if (!p.files.length || !p.tests.some(t => t.visibility === 'public')) throw new Error('각 문제에 소스와 학생 로컬 테스트를 추가하세요.');
    }
    const encoded = await createDistribution(saved.workspace, saved.revision);
    const selection = await dialog.showSaveDialog({ defaultPath: 'ClassTime.classtime', filters: [{ name: 'ClassTime 학생 수업', extensions: ['classtime'] }] });
    if (selection.canceled || !selection.filePath) return null;
    updateWorkspace(targetWorkspace, store => {
      if (store.load().revision !== saved.revision) throw new Error('배포 중 수업이 변경되었습니다. 다시 배포하세요.');
      store.recordDeployment(encoded.manifest);
    });
    const target = selection.filePath.toLowerCase().endsWith('.classtime') ? selection.filePath : `${selection.filePath}.classtime`;
    await writeAtomic(target, encoded.buffer);
    return { manifest: encoded.manifest, path: target };
  });
  let execution = null;
  ipcMain.handle('workspace:execute', async (_event, payload) => {
    if (execution) throw new Error('이미 실행 중입니다.');
    const { workspace } = openWorkspace(requireFile());
    const lesson = workspace.lessons.find(l => l.id === payload?.lessonId), problem = lesson?.problems.find(p => p.id === payload?.problemId);
    if (!problem) throw new Error('문제가 없습니다.');
    const settings = resolveSettings(workspace, lesson, problem);
    if (settings.language !== 'java') throw new Error('새 워크스페이스 실행은 Java를 지원합니다. 기존 수업의 다른 언어 실행은 학생 앱에서 사용할 수 있습니다.');
    execution = new AbortController();
    try {
      const options = { files: problem.files, libraries: workspace.libraries.filter(l => problem.libraryIds.includes(l.id)), settings, toolchains: getToolchains(), signal: execution.signal };
      return await (payload.mode === 'check'
        ? runners.judgeJava({ ...options, problem, tests: problem.tests.filter(t => t.visibility === 'public') })
        : runners.runJava({ ...options, input: payload.input || '' }));
    } finally { execution = null; }
  });
  ipcMain.handle('workspace:stop', () => { execution?.abort(); return true; });
  ipcMain.handle('workspace:library', async (_event, payload) => {
    requireFile();
    const selection = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: 'Java JAR', extensions: ['jar'] }] });
    if (selection.canceled || !selection.filePaths[0]) return null;
    const target = selection.filePaths[0];
    if ((await fs.stat(target)).size > 5_000_000) throw new Error('JAR은 5MB 이하여야 합니다.');
    const lib = { id: require('node:crypto').randomUUID(), name: require('node:path').basename(target), data: (await fs.readFile(target)).toString('base64'), purpose: payload?.purpose === 'junit' ? 'junit' : 'classpath' };
    return updateWorkspace(filename, store => {
      const current = store.load(), problem = current.workspace.lessons.flatMap(l => l.problems).find(p => p.id === payload?.problemId);
      if (!problem) throw new Error('문제가 없습니다.');
      current.workspace.libraries.push(lib); problem.libraryIds ||= []; problem.libraryIds.push(lib.id);
      return store.save(current.workspace, current.revision, 'attach-library');
    });
  });
  return { getFilename: requireFile };
}
module.exports = { registerWorkspaceHandlers };
