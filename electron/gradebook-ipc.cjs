'use strict';
const fs = require('node:fs/promises');
const { Gradebook, verifySubmission } = require('../core/gradebook.cjs');
const { WorkspaceStore, openWorkspace, updateWorkspace } = require('../core/workspace-store.cjs');
const { readSubmission } = require('../core/submission.cjs');
const { LIMITS } = require('../core/package-engine.cjs');
function registerGradebookHandlers(ipcMain, dialog, workspaceApi, getToolchains) {
  let queue = Promise.resolve();
  const backups = new Map();
  function protect(filename, force = false) {
    if (!force && Date.now() - (backups.get(filename) || 0) < 5 * 60_000) return;
    const store = new WorkspaceStore(filename); try { store.backup(); backups.set(filename, Date.now()); } finally { store.close(); }
  }
  function withBook(filename, callback) {
    updateWorkspace(filename, () => {});
    const book = new Gradebook(filename, { shared: true }); try { return callback(book); } finally { book.close(); }
  }
  async function verify(filename, id, currentCriteria = false) {
    const submission = withBook(filename, book => book.submission(id));
    let authority;
    if (currentCriteria) authority = openWorkspace(filename).workspace;
    else {
      const store = new WorkspaceStore(filename);
      try { authority = store.deployment(submission.manifest.metadata.distributionId, submission.manifest.metadata.distributionHash)?.workspace; } finally { store.close(); }
    }
    const result = await verifySubmission(submission, authority, { toolchains: getToolchains() });
    withBook(filename, book => book.recordVerification(id, result)); return result;
  }
  ipcMain.handle('teacher:gradebook', () => withBook(workspaceApi.getFilename(), book => ({ students: book.students(), records: book.records(), approvals: book.approvalHistory() })));
  ipcMain.handle('teacher:student-save', (_e, p) => {
    const filename = workspaceApi.getFilename();
    protect(filename, true);
    return withBook(filename, book => book.editStudent({ ...p, id: p?.id || require('node:crypto').randomUUID() }));
  });
  ipcMain.handle('teacher:import-results', async (event) => {
    const filename = workspaceApi.getFilename(), workspaceId = openWorkspace(filename).workspace.id;
    const choice = await dialog.showOpenDialog({ properties: ['openFile', 'multiSelections'], filters: [{ name: 'ClassTime 전체 제출', extensions: ['classresult'] }] });
    if (choice.canceled) return null;
    protect(filename, true);
    const results = [];
    // Anything past the per-batch cap is reported, never dropped without telling the teacher.
    const skipped = choice.filePaths.slice(300);
    for (const selected of choice.filePaths.slice(0, 300)) {
      try {
        if ((await fs.stat(selected)).size > LIMITS.compressed) throw new Error('제출 크기 제한 초과');
        const imported = await readSubmission(await fs.readFile(selected));
        const added = withBook(filename, book => book.add(imported, workspaceId)); results.push(added);
        if (!added.duplicate) {
          queue = queue.catch(() => {}).then(() => verify(filename, added.id));
          await queue;
        }
      } catch (error) { results.push({ filename: selected, error: error.message }); }
      if (event.sender && !event.sender.isDestroyed()) event.sender.send('teacher:verification', { completed: results.length, total: Math.min(choice.filePaths.length, 300) });
    }
    for (const selected of skipped) results.push({ filename: selected, error: `한 번에 ${300}개까지만 가져옵니다. 나머지는 다시 선택해 주세요.` });
    protect(filename, true);
    return results;
  });
  ipcMain.handle('teacher:approve', (_e, p) => {
    const filename = workspaceApi.getFilename(); protect(filename, true);
    withBook(filename, book => book.approve(p?.profileId, p?.targetId || p?.profileId, p?.reject === true)); return true;
  });
  ipcMain.handle('teacher:verification-history', (_e, p) => withBook(workspaceApi.getFilename(), book => book.history(p?.id)));
  ipcMain.handle('teacher:regrade', async (_e, p) => {
    const filename = workspaceApi.getFilename(); queue = queue.catch(() => {}).then(async () => {
      protect(filename, true);
      return verify(filename, p?.id, p?.currentCriteria === true);
    }); return queue;
  });
  ipcMain.handle('teacher:compare', (_e, p) => withBook(workspaceApi.getFilename(), book => {
    const first = book.submission(p?.first), second = book.submission(p?.second);
    if (!first.student_id || first.student_id !== second.student_id) throw new Error('같은 승인 학생의 제출 두 개를 선택하세요.');
    const ids = new Set([...Object.keys(first.session.codes), ...Object.keys(second.session.codes)]);
    return [...ids].map(id => ({ id, before: first.session.codes[id] ?? null, after: second.session.codes[id] ?? null,
      path: second.session.workspace.lessons.flatMap(l => l.problems.flatMap(pr => pr.files)).find(f => f.id === id)?.path || id }));
  }));
}
module.exports = { registerGradebookHandlers };
