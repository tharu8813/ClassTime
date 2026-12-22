'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { createWorkspace, migrateLesson, normalizeSettings } = require('../core/workspace.cjs');
const { WorkspaceStore, openWorkspace, updateWorkspace } = require('../core/workspace-store.cjs');
const { createDistribution, readDistribution, LIMITS } = require('../core/package-engine.cjs');
const { writeAtomic } = require('../core/atomic-file.cjs');
const { lectureLanguages } = require('../core/lecture-languages.cjs');
const { workspaceBackupDirectory } = require('../core/workspace-files.cjs');
const { listLocalBackups, restoreLocalBackup, inspectLockedWorkspace } = require('../core/workspace-recovery.cjs');
const portableBackup = require('../core/portable-workspace-backup.cjs');
const { transferStatus } = require('../core/workspace-transfer-status.cjs');
const { scratchRoot, listScratch } = require('../core/workspace-scratch.cjs');
const { cloneWorkspace } = require('../core/workspace-clone.cjs');
const { createIncrementalBackup, listIncrementalBackups, restoreIncrementalBackup } = require('../core/incremental-workspace-backup.cjs');
const { WorkspaceEditLocks } = require('../core/workspace-edit-lock.cjs');
const { passwordRecord, verifyPassword, changeWorkspacePassword } = require('../core/workspace-password.cjs');
const classtimeFile = require('../core/classtime-file.cjs');
const { resolveSettings, isInternalSwing } = require('../core/workspace.cjs');
const { isQuiz, quizIssue } = require('../core/quiz.cjs');
const { isCsharpGui, guiRegistrationIssues } = require('../core/gui-requirements.mjs');
const { executeProblem } = require('../core/runtime/problem-execution.cjs');
const { runProblem, judge, supportsGrading } = require('../core/runtime/judge.cjs');

async function openTeacherWorkspace(filename) {
  const file = await fs.open(filename, 'r');
  try {
    const { buffer } = await file.read(Buffer.alloc(2), 0, 2, 0);
    if (buffer[0] === 31 && buffer[1] === 139) throw new Error('학생용 배포 파일입니다. 교사 편집기에서는 수업 작업 원본을 열어 주세요.');
    const head = (await file.read(Buffer.alloc(classtimeFile.MAGIC.length), 0, classtimeFile.MAGIC.length, 0)).buffer;
    const backupHead = (await file.read(Buffer.alloc(portableBackup.MAGIC.length), 0, portableBackup.MAGIC.length, 0)).buffer;
    if (portableBackup.isPortableBackup(backupHead)) throw new Error('암호화 백업입니다. 파일 메뉴의 암호화 백업 복원으로 열어 주세요.');
    if (head.equals(classtimeFile.MAGIC)) throw new Error('학생용 수업 파일(.classtime)입니다. 교사 편집기에서는 작업 원본(.classworkspace)을 열어 주세요.');
  } finally { await file.close(); }
  return openWorkspace(filename);
}

async function checkPublishTarget(filename) {
  const target = await fs.lstat(filename).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
  if (!target) return;
  if (target.isFile() && target.size <= Math.max(LIMITS.compressed, classtimeFile.LIMITS.body + classtimeFile.LIMITS.header)) {
    const current = await fs.readFile(filename);
    // Only an earlier distributed file may be replaced, never a student's file (locked) or a workspace.
    if (classtimeFile.isClassTimeFile(current)) {
      const state = (() => { try { return classtimeFile.parse(current).header.state; } catch { return null; } })();
      if (state === 'fresh') return;
      if (state === 'locked') throw new Error('학생 정보가 설정된 학생의 학습 파일에는 덮어쓸 수 없습니다. 다른 이름으로 저장하세요.');
    }
    if (current[0] === 31 && current[1] === 139 && await readDistribution(current).catch(() => null)) return;
  }
  throw new Error('작업 원본이나 백업에 배포 파일을 덮어쓸 수 없습니다. 학생용 파일을 다른 이름으로 저장하세요.');
}

const { assessmentIssue } = require('../core/assessment-policy.cjs');
const { referencePlan, validateReferences } = require('../core/reference-preflight.cjs');
const { captureDeploymentEnvironments } = require('../core/grading-environment.cjs');
function publicationIssues(workspace) {
  if (!workspace.lessons.length) return [{ message: '배포할 수업을 추가하세요.' }];
  const issues = [];
  for (const lesson of workspace.lessons) {
    if (!lesson.problems.length) issues.push({ lessonId: lesson.id, message: `${lesson.title} → 문제 추가 필요` });
    for (const problem of lesson.problems) {
      const issue = (section, message) => issues.push({ lessonId: lesson.id, problemId: problem.id, section,
        message: `${lesson.title} → ${problem.title} → ${message}` });
      if (isQuiz(problem)) {
        const invalid = quizIssue(problem) || assessmentIssue(problem);
        if (invalid) issue('tests', invalid);
      } else {
        const modeIssue = assessmentIssue(problem);
        if (modeIssue) issue('tests', modeIssue);
        if (!problem.files.length) issue('details', '시작 코드 파일 없음');
        if (!problem.tests.length && !problem.deferredGrading) issue('tests', '채점 테스트 없음');
        if (isCsharpGui(problem, resolveSettings(workspace,lesson,problem).language)) for (const message of guiRegistrationIssues(problem)) issue('tests',message);
        for (const test of problem.tests.filter(t => t.type === 'gui')) {
          if (!test.form || test.steps.some(s => !['message','messageTitle','answer','wait','close'].includes(s.action) && !s.target)) issue('tests', '화면 테스트의 폼 클래스 또는 컨트롤을 선택하세요.');

        }
      }
    }
  }
  return issues;
}

function registerWorkspaceHandlers(ipcMain, dialog, getToolchains = () => ({}), userData = null, runners = { runProblem, judge }, externalIde = null, dbService = null, shell = null, keyring = null, promptPassword = null) {
  let filename = null, lastBackup = 0, opening = false, changingPassword = false, onSavedHook = null;
  const editLocks = new WorkspaceEditLocks({ recordDir: userData ? path.join(userData, 'workspace-edit-locks') : null });
  let cloudReviewPolicy = null, activeCloudAccess = null, reviewInvalidated = null, reviewChecking = null;
  const recentFile = userData ? require('node:path').join(userData, 'recent-workspaces.json') : null;
  let recent = [];
  if (recentFile) {
    try { const loaded = JSON.parse(require('node:fs').readFileSync(recentFile, 'utf8')); if (Array.isArray(loaded)) recent = loaded.filter(r => typeof r.path === 'string' && typeof r.title === 'string' && typeof r.id === 'string').slice(0, 20); } catch {}
  }
  async function remember(saved) {
    if (cloudReviewPolicy && !cloudReviewPolicy.recentVisible({path:filename})) return saved;
    const record = { id: require('node:crypto').createHash('sha256').update(filename).digest('hex'), title: saved.workspace.title, path: filename, languages: lectureLanguages(saved.workspace) };
    recent = [record, ...recent.filter(r => r.id !== record.id)].slice(0, 20);
    if (recentFile) { try { await writeAtomic(recentFile, JSON.stringify(recent)); } catch { return { ...saved, warning: '작업은 열었으나 최근 파일 목록을 저장하지 못했습니다.' }; } }
    return saved;
  }
  /** Keeps the start-screen entry in step with the problems while a file is being edited. */
  function refreshRecentLanguages(saved) {
    const record = recent.find(r => r.path === filename), languages = lectureLanguages(saved.workspace);
    if (!record || !recentFile || JSON.stringify(record.languages) === JSON.stringify(languages)) return;
    record.languages = languages;
    writeAtomic(recentFile, JSON.stringify(recent)).catch(() => {}); // The list is a convenience; the next save tries again.
  }
  const visibleRecent = () => cloudReviewPolicy ? recent.filter(record => cloudReviewPolicy.recentVisible(record)) : recent;
  /** Entries from before the languages were recorded: read once. Password-protected files are left for their next opening. */
  function fillRecentLanguages(records) {
    let filled = false;
    for (const record of records) {
      if (record.languages || !require('node:fs').existsSync(record.path)) continue;
      try {
        if (passwordRecord(record.path)) continue;
        const store = new WorkspaceStore(record.path, { readOnly: true });
        try { record.languages = lectureLanguages(store.load().workspace); filled = true; } finally { store.close(); }
      } catch { /* A damaged or older file keeps its entry without languages. */ }
    }
    if (filled && recentFile) writeAtomic(recentFile, JSON.stringify(recent)).catch(() => {});
    return records;
  }
  ipcMain.handle('workspace:recent', () => fillRecentLanguages(visibleRecent()));
  ipcMain.handle('workspace:open-recent', async (_e, p) => {
    const record = visibleRecent().find(r => r.id === p?.id); if (!record) throw new Error('최근 작업 기록이 없습니다.');
    return openPath(record.path);
  });
  function maintain(saved, { force = false, source = filename } = {}) {
    // Never create a detached automatic snapshot of a cloud-linked file.
    if(cloudReviewPolicy&&!cloudReviewPolicy.recentVisible({path:source}))return saved;
    if (!force && Date.now() - lastBackup < 5 * 60_000) return saved;
    try {
      const store = new WorkspaceStore(editLocks.assertOwned(source));
      try {
        store.backup(workspaceBackupDirectory(source, userData), { automatic: true });
        if (source === filename) lastBackup = Date.now();
      } finally { store.close(); }
      return saved;
    } catch (error) { return { ...saved, warning: `작업은 저장되었으나 별도 백업 생성에 실패했습니다: ${error.message}` }; }
  }
  let creationPath = null;
  async function chooseCreationPath(title) {
    const name = typeof title === 'string' ? title.trim().slice(0, 150).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '') : '';
    const base = name && !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(name) ? name : 'ClassTime';
    const result = await dialog.showSaveDialog({ title: '워크스페이스 저장 위치 선택', defaultPath: base + '.classworkspace',
      filters: [{ name: 'ClassTime 교사 워크스페이스', extensions: ['classworkspace'] }] });
    if (result.canceled || !result.filePath) return null;
    return result.filePath.toLowerCase().endsWith('.classworkspace') ? result.filePath : result.filePath + '.classworkspace';
  }
  ipcMain.handle('workspace:create-path', async (event, draft) => {
    const target = await chooseCreationPath(draft?.title);
    if (target) creationPath = { sender: event.sender, target };
    return target;
  });
  ipcMain.handle('workspace:create', async (event, draft) => {
    if (opening || changingPassword) throw new Error('워크스페이스 열기 또는 비밀번호 변경이 진행 중입니다.');
    opening = true;
    try {
      const selection = creationPath;
      if (draft != null && (!selection || selection.sender !== event?.sender || selection.target !== draft.path)) {
        throw new Error('파일 선택 창에서 저장 위치를 다시 선택하세요.');
      }
      const title = typeof draft?.title === 'string' ? draft.title.trim() : '';
      if (draft != null && (!title || title.length > 150)) throw new Error('워크스페이스 이름을 1~150자로 입력하세요.');
      const workspace = createWorkspace(title || undefined);
      workspace.settings = normalizeSettings(draft?.settings);
      const target = draft == null ? await chooseCreationPath() : selection.target;
      if (!target) return null;
      // Reserve the edit lock before creating the new file. Never overwrite a workspace.
      const created = editLocks.create(target, canonical => {
        const store = new WorkspaceStore(canonical, { create: true });
        try { return store.save(workspace, 0, 'create'); } finally { store.close(); }
      });
      if (draft != null && creationPath === selection) creationPath = null;
      filename = created.target;
      activeCloudAccess = null;
      lastBackup = 0; return remember(maintain(created.value));
    } finally { opening = false; }
  });
  async function chooseWorkspace(title) {
    const result = await dialog.showOpenDialog({ properties: ['openFile'],
      title,
      filters: [{ name: 'ClassTime 교사 워크스페이스', extensions: ['classworkspace'] }] });
    if (result.canceled || !result.filePaths[0]) return null;
    return openPath(result.filePaths[0]);
  }
  /** Takes the edit lock. Offers to release a leftover one only when its app certainly ended on this PC. */
  async function acquireForOpen(target) {
    try { return editLocks.acquire(target); }
    catch (error) {
      const abandoned = error?.code === 'CLASSTIME_WORKSPACE_LOCKED' ? editLocks.findAbandoned(target) : null;
      if (!abandoned) throw error;
      const { response } = await dialog.showMessageBox({ type: 'question', message: '지난번에 남은 편집 잠금을 풀고 열까요?',
        detail: (/^[0-9a-f-]{36}\.classworkspace$/i.test(path.basename(abandoned.target)) ? '온라인 강의' : path.basename(abandoned.target)) + '\n\n이 PC에서 프로그램이 갑자기 종료되어 편집 잠금이 남았습니다. 잠금을 만든 프로그램이 꺼진 것을 확인했습니다. 마지막으로 저장한 내용부터 이어서 작업합니다.',
        buttons: ['잠금 풀고 열기', '취소'], defaultId: 1, cancelId: 1 });
      if (response !== 0) return null;
      editLocks.releaseAbandoned(abandoned);
      return editLocks.acquire(target);
    }
  }
  async function openPath(target) {
    if (opening || changingPassword) throw new Error('워크스페이스 열기 또는 비밀번호 변경이 진행 중입니다.');
    opening = true;
    let acquired;
    try {
      acquired = await acquireForOpen(target);
      if (!acquired) return null;
      // Authorize the canonical file before reading its contents into the renderer.
      const access = cloudReviewPolicy ? await cloudReviewPolicy.authorize(acquired.target) : null;
      access?.checkFile?.();
      let saved = await openTeacherWorkspace(acquired.target);
      access?.checkFile?.();
      const record = passwordRecord(acquired.target);
      if (record) {
        if (!promptPassword) throw new Error('교사 비밀번호 확인 기능을 사용할 수 없습니다.');
        const password = await promptPassword();
        if (password === null) { if (acquired.fresh) editLocks.release(acquired.target); return null; }
        if (!await verifyPassword(record, password)) throw new Error('교사 비밀번호가 맞지 않습니다. 파일을 다시 선택하세요.');
        if (passwordRecord(acquired.target) !== record) throw new Error('비밀번호 보호 설정이 변경되었습니다. 다시 열어 주세요.');
        if (access?.verify) await access.verify();
      }
      access?.checkFile?.();
      editLocks.assertOwned(acquired.target);
      const checked = openWorkspace(acquired.target);
      if (checked.workspace.id !== saved.workspace.id || checked.revision !== saved.revision || passwordRecord(acquired.target) !== record) throw new Error('열기 도중 워크스페이스가 변경되었습니다. 다시 열어 주세요.');
      // After authentication, finish any pending schema/gradebook migration before exposing the file.
      // A failed migration leaves the previous workspace selected and both source files intact.
      const read = new WorkspaceStore(acquired.target);
      let migrate;
      try { migrate = read.needsMigration(); } finally { read.close(); }
      if (migrate) updateWorkspace(acquired.target, () => {});
      saved = openWorkspace(acquired.target);
      access?.checkFile?.();
      filename = acquired.target;
      activeCloudAccess = access;
      // A legacy recovery key is upgraded when the OS protected store is available.
      if (keyring) { try { updateWorkspace(filename, store => store.protectRecoveryKey(), { keyring }); } catch {} }
      lastBackup = 0;
      const remembered = await remember(saved);
      access?.assertCurrent();
      access?.assertUsable?.();
      if(access?.reviewAccess && activeCloudAccess!==access)throw new Error('워크스페이스 접근 권한이 변경되었습니다.');
      return access?.reviewAccess ? {...remembered, reviewAccess:access.reviewAccess} : remembered;
    } catch (error) {
      if (acquired?.fresh) editLocks.release(acquired.target);
      if (activeCloudAccess && acquired?.target === filename) {
        try { activeCloudAccess.assertCurrent(); } catch { filename = null; activeCloudAccess = null; }
      }
      throw error;
    } finally { opening = false; }
  }
  ipcMain.handle('workspace:open', () => chooseWorkspace());
  function invalidateCloudAccess(access,code='sync_cancelled'){
    if(!access?.reviewAccess||activeCloudAccess!==access)return false;
    const target=filename;
    filename=null;activeCloudAccess=null;
    if(target)editLocks.release(target);
    execution?.abort();
    if(runs?.running)void Promise.resolve(runs.stopAll()).catch(()=>{});
    try{reviewInvalidated?.({reviewAccessId:access.reviewAccess.id,code});}catch{}
    return true;
  }
  function checkActiveCloudAccess({offline=false}={}){
    const access=activeCloudAccess;
    if(!access?.reviewAccess)return true;
    try{
      if(offline)throw Object.assign(new Error('offline'),{code:'network_unavailable'});
      access.assertUsable();return true;
    }catch(error){invalidateCloudAccess(access,error?.code);return false;}
  }
  async function revalidateActiveCloudAccess(){
    const access=activeCloudAccess;
    if(!access?.reviewAccess)return true;
    if(!checkActiveCloudAccess())return false;
    if(reviewChecking?.access===access)return reviewChecking.task;
    const task=(async()=>{
      try{await access.verify();return activeCloudAccess===access&&checkActiveCloudAccess();}
      catch(error){invalidateCloudAccess(access,error?.code||'sync_cancelled');return false;}
    })();
    const check={access,task};reviewChecking=check;
    try{return await task;}finally{if(reviewChecking===check)reviewChecking=null;}
  }
  const requireFile = () => {
    if (!filename) throw new Error('워크스페이스를 먼저 열어 주세요.');
    if (!checkActiveCloudAccess())throw Object.assign(new Error('워크스페이스 접근 권한이 변경되었습니다.'),{code:'sync_cancelled'});
    activeCloudAccess?.assertCurrent();
    return editLocks.assertOwned(filename);
  };
  ipcMain.handle('workspace:password-status', () => ({ enabled: !!passwordRecord(requireFile()) }));
  ipcMain.handle('workspace:password-change', async (_event, payload) => {
    if (changingPassword || opening) throw new Error('비밀번호 또는 워크스페이스 열기 작업이 진행 중입니다.');
    const source = requireFile();
    if (openWorkspace(source).workspace.id !== payload?.workspaceId) throw new Error('워크스페이스가 바뀌었습니다.');
    changingPassword = true;
    try {
      return { enabled: await changeWorkspacePassword(source, payload, () => {
        if (requireFile() !== source) throw new Error('워크스페이스가 바뀌었습니다.');
      }) };
    } finally { changingPassword = false; }
  });
  function standaloneSource(source){
    return cloudReviewPolicy ? cloudReviewPolicy.assertStandalone(source) : source;
  }
  function assertPortableCurrent(source){
    const current=requireFile();
    if(current!==source)throw new Error('워크스페이스가 바뀌었습니다.');
    standaloneSource(source);
  }
  function requireInspectableArchive(){
    if(cloudReviewPolicy)throw Object.assign(new Error('검토 모드에서는 출처를 확인할 수 없는 백업 형식을 사용할 수 없습니다.'),{code:'feature_disabled'});
  }
  const clientSaveReason = value => ['manual', 'autosave', 'ai-checkpoint', 'ai-change'].includes(value) ? value : 'save';
  ipcMain.handle('workspace:save', (_event, p) => {
    const target = requireFile();
    if(cloudReviewPolicy && (p?.reviewAccessId??null)!==(activeCloudAccess?.reviewAccess?.id??null))throw Object.assign(new Error('이전 편집 세션의 저장 요청입니다.'),{code:'sync_cancelled'});
    if(activeCloudAccess?.reviewAccess && openWorkspace(target).workspace.id!==p?.workspace?.id)throw new Error('저장할 워크스페이스가 변경되었습니다.');
    const reason = clientSaveReason(p?.reason);
    const saved = maintain(updateWorkspace(target, store => store.save(p?.workspace, p?.revision, reason)), { force: p?.reason === 'manual' });
    refreshRecentLanguages(saved);
    if (onSavedHook) { try { onSavedHook({ filename: target, workspace: saved.workspace, revision: saved.revision, reason }); } catch {} }
    return saved;
  });
  ipcMain.handle('workspace:history', () => {
    const store = new WorkspaceStore(requireFile());
    try { return store.history(); } finally { store.close(); }
  });
  ipcMain.handle('workspace:restore', (_event, p) => updateWorkspace(standaloneSource(requireFile()), store => {
    if (p?.workspaceId !== undefined && store.load().workspace.id !== p.workspaceId) throw new Error('복원할 워크스페이스가 바뀌었습니다.');
    if (!store.history().some(entry => entry.revision === p?.targetRevision)) throw new Error('해당 저장본이 남아 있지 않습니다. 최근 저장 이력이나 백업을 확인하세요.');
    store.backup(workspaceBackupDirectory(filename, userData)); return store.restore(p?.targetRevision, p?.revision);
  }));
  ipcMain.handle('workspace:backup', () => portableOperation(async () => {
    const source = standaloneSource(requireFile());
    const selection = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] });
    if (selection.canceled || !selection.filePaths[0]) return null;
    assertPortableCurrent(source);
    const store = new WorkspaceStore(editLocks.assertOwned(source));
    try { return store.backup(selection.filePaths[0]); } finally { store.close(); }
  }));
  let portableBusy = false;
  async function portableOperation(operation) {
    if (portableBusy) throw new Error('백업 또는 복원이 이미 진행 중입니다.');
    portableBusy = true;
    try { return await operation(); } finally { portableBusy = false; }
  }
  const workspaceFilter = [{ name: 'ClassTime 워크스페이스', extensions: ['classworkspace'] }];
  const extension = target => target.toLowerCase().endsWith('.classworkspace') ? target : target + '.classworkspace';
  let recoverySelection = null;
  ipcMain.handle('workspace:recovery-list', event => portableOperation(async () => {
    recoverySelection = null;
    const listing = listLocalBackups(userData);
    if(cloudReviewPolicy){listing.entries=listing.entries.filter(e=>e.valid&&cloudReviewPolicy.recentVisible({path:e.source}));listing.omitted=0;}
    const token = require('node:crypto').randomUUID();
    recoverySelection = { token, sender: event?.sender, entries: listing.entries };
    return { token, root: listing.root, omitted: listing.omitted, entries: listing.entries.map(
      ({ source, stamp, workspaceId, ...entry }) => entry) };
  }));
  ipcMain.handle('workspace:recovery-restore', (event, payload) => portableOperation(async () => {
    const selection = recoverySelection;
    if (!selection || selection.sender !== event?.sender || selection.token !== payload?.token) throw new Error('자동 백업 목록을 다시 열어 주세요.');
    const entry = selection.entries.find(item => item.id === payload?.id && item.valid);
    if (!entry) throw new Error('복원할 백업을 다시 선택하세요.');
    recoverySelection = null;
    standaloneSource(entry.source);
    const result = await dialog.showSaveDialog({ title: '백업을 복원할 새 워크스페이스', defaultPath: '복원.classworkspace', filters: workspaceFilter });
    if (result.canceled || !result.filePath) return null;
    standaloneSource(entry.source);
    const target = restoreLocalBackup(entry, extension(result.filePath));
    try {
      const workspace = await openPath(target);
      return { workspace, path: target };
    } catch (error) {
      throw new Error('백업은 새 파일에 복원되었습니다. 열기는 실패했습니다: ' + error.message + '\n복원 파일: ' + target);
    }
  }));
  ipcMain.handle('workspace:recover-locked', () => portableOperation(async () => {
    const selected = await dialog.showOpenDialog({ title: '편집 잠금이 남아 있는 원본 워크스페이스', properties: ['openFile'], filters: workspaceFilter });
    if (selected.canceled || !selected.filePaths[0]) return null;
    const entry = inspectLockedWorkspace(standaloneSource(selected.filePaths[0]));
    if (entry.passwordRecord) {
      if (!promptPassword) throw new Error('교사 비밀번호 확인 기능을 사용할 수 없습니다.');
      const password = await promptPassword();
      if (password === null) return null;
      if (!await verifyPassword(entry.passwordRecord, password)) throw new Error('교사 비밀번호가 맞지 않습니다.');
    }
    const confirmation = await dialog.showMessageBox({ type: 'warning', message: '잠긴 원본의 새 복구 사본을 만들까요?',
      detail: entry.title + ' · 저장본 ' + entry.revision + '\n원본과 편집 잠금은 변경하지 않습니다. 모든 PC에서 원래 파일 작업을 중단하고, 이후에는 새 사본만 사용하세요. 같은 워크스페이스의 두 파일을 동시에 편집하거나 배포하면 기록이 갈라질 수 있습니다. 읽을 수 없는 원본은 자동 백업 및 복구를 사용하세요.',
      buttons: ['새 사본 만들기', '취소'], defaultId: 1, cancelId: 1 });
    if (confirmation.response !== 0) return null;
    const output = await dialog.showSaveDialog({ title: '복구할 새 파일 저장 위치', defaultPath: path.basename(entry.source, '.classworkspace') + '.recovered.classworkspace', filters: workspaceFilter });
    if (output.canceled || !output.filePath) return null;
    standaloneSource(entry.source);
    const target = restoreLocalBackup(entry, extension(output.filePath));
    try {
      const workspace = await openPath(target);
      return { workspace, path: target };
    } catch (error) {
      throw new Error('복구 사본을 만들었습니다. 열기는 실패했습니다: ' + error.message + '\n복구 파일: ' + target);
    }
  }));
  ipcMain.handle('workspace:backup-incremental', () => portableOperation(async () => {
    const source = standaloneSource(requireFile());
    const selection = await dialog.showOpenDialog({ title: '증분 백업을 보관할 폴더', properties: ['openDirectory', 'createDirectory'] });
    if (selection.canceled || !selection.filePaths[0]) return null;
    assertPortableCurrent(source);
    return createIncrementalBackup(source, selection.filePaths[0], userData ? { scratch: scratchRoot(userData, true) } : {});
  }));
  let incrementalSelection = null;
  ipcMain.handle('workspace:incremental-list', event => portableOperation(async () => {
    requireInspectableArchive();
    incrementalSelection = null;
    const input = await dialog.showOpenDialog({ title: 'ClassTime-incremental 폴더가 들어 있는 백업 폴더', properties: ['openDirectory'] });
    if (input.canceled || !input.filePaths[0]) return null;
    const listing = await listIncrementalBackups(input.filePaths[0]);
    const token = require('node:crypto').randomUUID();
    incrementalSelection = { token, sender: event?.sender, folder: input.filePaths[0], entries: listing.entries };
    // Do not expose local paths or block manifests to the renderer.
    return { token, omitted: listing.omitted, entries: listing.entries.map(({ fingerprint, ...entry }) => entry) };
  }));
  ipcMain.handle('workspace:restore-incremental', (event, payload) => portableOperation(async () => {
    requireInspectableArchive();
    const selection = incrementalSelection;
    if (!selection || selection.token !== payload?.token || selection.sender !== event?.sender) throw new Error('백업 폴더를 다시 선택하세요.');
    const entry = selection.entries.find(item => item.name === payload?.snapshot && item.valid);
    if (!entry) throw new Error('복원할 백업 시점을 다시 선택하세요.');
    incrementalSelection = null;
    const output = await dialog.showSaveDialog({ title: '선택한 증분 백업을 복원할 새 파일', defaultPath: '증분복원.classworkspace', filters: workspaceFilter });
    if (output.canceled || !output.filePath) return null;
    const target = await restoreIncrementalBackup(selection.folder, extension(output.filePath), { snapshot: entry.name, expectedManifest: entry.fingerprint });
    return openPath(target);
  }));
  ipcMain.handle('workspace:clone', (_event, payload) => portableOperation(async () => {
    const source = standaloneSource(requireFile());
    const current = openWorkspace(source);
    if (current.workspace.id !== payload?.workspaceId || current.revision !== payload?.revision) throw new Error('복제할 워크스페이스가 변경되었습니다. 다시 저장해 주세요.');
    const selection = await dialog.showSaveDialog({ title: '수업만 복제할 새 워크스페이스 저장 위치',
      defaultPath: path.basename(source, '.classworkspace') + '.copy.classworkspace', filters: workspaceFilter });
    if (selection.canceled || !selection.filePath) return null;
    assertPortableCurrent(source);
    const target = await cloneWorkspace(source, extension(selection.filePath), { workspaceId: payload.workspaceId, revision: payload.revision });
    return openPath(target);
  }));
  ipcMain.handle('workspace:transfer-status', () => transferStatus(requireFile(), keyring));
  ipcMain.handle('workspace:scratch-list', () => portableOperation(async () => {requireInspectableArchive();return listScratch(userData);}));
  ipcMain.handle('workspace:scratch-open', (_event, payload) => portableOperation(async () => {
    requireInspectableArchive();
    if (!shell?.openPath) throw new Error('폴더 열기 기능을 사용할 수 없습니다.');
    const listing = listScratch(userData);
    const target = payload?.legacy === true ? listing.legacyRoot : listing.root;
    const error = await shell.openPath(target);
    if (error) throw new Error(error);
    return true;
  }));
  ipcMain.handle('workspace:inspect-encrypted', (_event, payload) => portableOperation(async () => {
    requireInspectableArchive();
    const input = await dialog.showOpenDialog({ title: '검사할 암호화 백업 선택', properties: ['openFile'], filters: workspaceFilter });
    if (input.canceled || !input.filePaths[0]) return null;
    return portableBackup.inspectPortableBackup(input.filePaths[0], payload?.password, { keyring, ...(userData ? { scratch: scratchRoot(userData, true) } : {}) });
  }));
  ipcMain.handle('workspace:backup-encrypted', (_event, payload) => portableOperation(async () => {
    const source = standaloneSource(requireFile());
    const selection = await dialog.showSaveDialog({ title: '암호화 백업 저장', defaultPath: path.basename(source, '.classworkspace') + '.encrypted.classworkspace', filters: workspaceFilter });
    if (selection.canceled || !selection.filePath) return null;
    assertPortableCurrent(source);
    return portableBackup.exportPortableBackup(editLocks.assertOwned(source), extension(selection.filePath), payload?.password, { keyring, ...(userData ? { scratch: scratchRoot(userData, true) } : {}) });
  }));
  ipcMain.handle('workspace:restore-encrypted', (_event, payload) => portableOperation(async () => {
    requireInspectableArchive();
    const input = await dialog.showOpenDialog({ title: '암호화 백업 선택', properties: ['openFile'], filters: workspaceFilter });
    if (input.canceled || !input.filePaths[0]) return null;
    const output = await dialog.showSaveDialog({ title: '복원할 새 워크스페이스 저장 위치', defaultPath: '복원.classworkspace', filters: workspaceFilter });
    if (output.canceled || !output.filePath) return null;
    const target = await portableBackup.restorePortableBackup(input.filePaths[0], extension(output.filePath), payload?.password, { keyring });
    try {
      const workspace = await openPath(target);
      return { workspace, path: target, recovery: workspace ? transferStatus(target, keyring).recovery : null };
    } catch (error) {
      throw new Error('백업은 새 파일에 복원되었습니다. 열기는 실패했습니다: ' + error.message + '\n복원 파일: ' + target);
    }
  }));
  ipcMain.handle('workspace:import-legacy', async () => {
    const source = requireFile();
    const selection = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: 'ClassTime 이전 수업', extensions: ['classtime'] }] });
    if (selection.canceled || !selection.filePaths[0]) return null;
    const selected = selection.filePaths[0];
    if ((await fs.stat(selected)).size > 5_000_000) throw new Error('이전 수업은 5MB 이하여야 합니다.');
    const migrated = migrateLesson(await fs.readFile(selected, 'utf8'));
    if (requireFile() !== source) throw new Error('수업을 가져올 워크스페이스가 바뀌었습니다.');
    return updateWorkspace(source, store => {
      store.backup(workspaceBackupDirectory(source, userData));
      const current = store.load();
      if (current.workspace.lessons.some(l => migrated.lessons.some(m => m.id === l.id))) throw new Error('이미 가져온 수업입니다.');
      current.workspace.lessons.push(...migrated.lessons);
      return store.save(current.workspace, current.revision, 'import-legacy');
    });
  });
  ipcMain.handle('workspace:publish-check', () => {
    const { workspace, revision } = openWorkspace(requireFile());
    const issues = publicationIssues(workspace);
    const plan = issues.length ? null : referencePlan(workspace);
    return { revision, issues, lessonCount: workspace.lessons.length,
      problemCount: workspace.lessons.reduce((count, lesson) => count + lesson.problems.length, 0),
      ...(plan ? { referenceCheck: { automatic: plan.checks.length, databaseChecks: plan.databaseChecks.length, skipped: plan.skipped } } : {}) };
  });
  ipcMain.handle('workspace:publish', async (_event, payload) => {
    // Reference checks can take minutes on a slow PC: tell the teacher how far they are.
    const report = update => { try { if (_event?.sender && !_event.sender.isDestroyed?.()) _event.sender.send('workspace:publish-progress', update); } catch { /* window closed */ } };
    const targetWorkspace = requireFile(), saved = openWorkspace(targetWorkspace);
    if (payload?.revision !== undefined && payload.revision !== saved.revision) throw new Error('수업이 바뀌었습니다. 배포 범위를 다시 확인하세요.');
    const issues = publicationIssues(saved.workspace);
    if (issues.length) throw new Error(issues.map(issue => issue.message).join('\n'));
    // R6: languages the lesson runs in ClassTime (C and C++ share GCC; external-IDE problems use Eclipse/VS).
    const needed = new Set();
    for (const l of saved.workspace.lessons) for (const p of l.problems) {
      if (p.externalIde?.enabled || isQuiz(p)) continue;
      const language = resolveSettings(saved.workspace, l, p).language;
      needed.add(language === 'cpp' ? 'c' : language);
    }
    if (execution || runs?.running) throw new Error('실행·채점이 끝난 뒤 배포하세요.');
    const toolchains = getToolchains();
    const selected = toolchains.selected || {};
    const encoded = await createDistribution(saved.workspace, saved.revision, { requiredToolchains: [...needed].filter(language => ['java', 'python', 'csharp', 'c'].includes(language)).sort()
      .map(language => ({ language, version: selected[language]?.version || null })) });
    const title = saved.workspace.title.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 80).trim();
    const selection = await dialog.showSaveDialog({ defaultPath: `${title || 'ClassTime'}_v${saved.revision}.classtime`,
      filters: [{ name: 'ClassTime 수업 파일 (학생 배포용)', extensions: ['classtime'] }] });
    if (selection.canceled || !selection.filePath) return null;
    const ext = path.extname(selection.filePath).toLowerCase();
    const target = ext === '.classtime' ? selection.filePath : `${ext === '.classworkspace' ? selection.filePath.slice(0, -ext.length) : selection.filePath}.classtime`;
    if (path.resolve(target).toLowerCase() === path.resolve(targetWorkspace).toLowerCase()) throw new Error('작업 원본과 다른 위치에 저장하세요.');
    await checkPublishTarget(target);
    if (execution || runs?.running) throw new Error('실행·채점이 끝난 뒤 배포하세요.');
    if (openWorkspace(targetWorkspace).revision !== saved.revision) throw new Error('수업이 바뀌었습니다. 다시 배포하세요.');
    execution = new AbortController();
    let preflight, teacherEnvironments;
    try {
      preflight = await validateReferences(saved.workspace, { signal: execution.signal, onProgress: report,
        validateDatabase: dbService?.preflight,
        run: options => {
          if (!options.external) return executeProblem({ ...options, toolchains, checking: true, runners });
          const { workspace,lesson,problem,files,settings,signal } = options;
          const { gradingFiles } = require('../core/external-ide/project-sync.cjs');
          const judgeExternal = runners.judgeExternal || require('../core/external-ide/judge.cjs').judgeExternal;
          return judgeExternal({workspace,lesson,problem,settings,signal,toolchains,db:null,tests:problem.tests,
            files:gradingFiles({workspace,lesson,problem,sources:files,snapshot:null}),tools:{visible:false}});
        } });
      if (!preflight.issues.length && !execution.signal.aborted) {
        // Recording the runtime fingerprints must not wait forever either.
        let timer;
        try {
          teacherEnvironments = await Promise.race([captureDeploymentEnvironments(saved.workspace, toolchains, {
            databaseFor: problem => dbService?.forProblem(problem.externalIde.database)
          }), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('실행 환경 기록 시간 초과(5분): 앱 설정 > 실행 환경을 검사한 뒤 다시 배포하세요.')), 5 * 60_000); })]);
        } finally { clearTimeout(timer); }
      }
      if (execution.signal.aborted) throw new Error('배포 전 검증을 취소했습니다.');
    } finally { execution = null; }
    if (preflight.issues.length) throw new Error(preflight.issues.map(issue => issue.message).join('\n'));
    // The .classtime file (docs/FILE_FORMAT.md): the public lesson read back from the checked package, and
    // the workspace's recovery public key for resetting a forgotten student password.
    const lesson = await readDistribution(encoded.buffer);
    if (requireFile() !== targetWorkspace) throw new Error('배포할 워크스페이스가 바뀌었습니다.');
    const recovery = updateWorkspace(targetWorkspace, store => {
      if (store.load().revision !== saved.revision) throw new Error('배포 중 수업이 변경되었습니다. 다시 배포하세요.');
      const key = store.recoveryPublicKey();
      store.recordDeployment({ ...encoded.manifest, teacherPreflight: preflight, teacherEnvironments });
      return key;
    }, { keyring });
    try {
      await writeAtomic(target, classtimeFile.encodeFresh({ workspace: lesson.workspace, distribution: lesson.distribution, recoveryKey: recovery.publicKey }));
    } catch (error) {
      try { updateWorkspace(targetWorkspace, store => store.removeDeployment(encoded.manifest)); }
      catch (cleanupError) { throw new Error(`${error.message}\n실패한 배포 기록을 정리하지 못했습니다: ${cleanupError.message}`); }
      throw error;
    }
    // A deployment can create the only recovery key and authority snapshot, even when
    // the lesson revision did not change. Capture them before the teacher shares the file.
    const result = maintain({ manifest: encoded.manifest, path: target }, { force: true, source: targetWorkspace });
    await require('./native-dialogs.cjs').showSavedFile(dialog, shell, target, '학생용 수업 파일을 만들었습니다',
      '이 파일(.classtime)을 학생에게 공유하세요. 학생은 ClassTime Student에서 파일을 열 수 있습니다.');
    return { ...result, preflight, environmentWarnings: Object.entries(teacherEnvironments || {}).filter(([,value])=>value.status !== 'recorded').map(([problemId,value])=>({problemId,reason:value.reason})) };
  });
  let execution = null;
  ipcMain.handle('workspace:execute', async (_event, payload) => {
    if (execution) throw new Error('이미 실행 중입니다.');
    const { workspace, revision } = openWorkspace(requireFile());
    if (payload?.workspaceId !== undefined && (workspace.id !== payload.workspaceId || revision !== payload.revision)) {
      throw new Error('채점 전에 워크스페이스가 바뀌었습니다. 현재 변경을 확인한 뒤 다시 실행하세요.');
    }
    const lesson = workspace.lessons.find(l => l.id === payload?.lessonId), problem = lesson?.problems.find(p => p.id === payload?.problemId);
    if (!problem) throw new Error('문제가 없습니다.');
    const settings = resolveSettings(workspace, lesson, problem);
    if (problem.externalIde?.enabled) {
      if (payload.mode === 'run-reference' || payload.mode === 'check-reference') return checkExternalReference(workspace, lesson, problem, settings, payload);
      if (!['run', 'check'].includes(payload.mode)) throw new Error('알 수 없는 실행 요청입니다.');
      return checkTeacherProject(workspace, lesson, problem, settings, payload);
    }
    // 객관식·빈칸·단답형: the teacher tries an answer in the preview; graded like the student's check.
    if (isQuiz(problem)) {
      if (payload.mode !== 'check') throw new Error('객관식·빈칸·단답형 문제는 실행하지 않습니다. 미리 보기에서 답을 골라 [정답 확인]을 누르세요.');
      const values = Array.isArray(payload.values) ? payload.values.slice(0, 50).map(v => String(v ?? '').slice(0, 2000)) : [];
      return executeProblem({ workspace, problem, files: [{ content: JSON.stringify({ values }) }], settings, checking: true, runners });
    }
    if (!supportsGrading(settings.language)) throw new Error('워크스페이스 실행과 채점은 Java·Python·C#·C·C++를 지원합니다.');
    const reference = payload.mode === 'run-reference' || payload.mode === 'check-reference';
    const files = reference ? problem.files.map(file => ({
      ...file, content: problem.referenceCode && Object.hasOwn(problem.referenceCode, file.id) ? problem.referenceCode[file.id] : file.content
    })) : problem.files;
    execution = new AbortController();
    try {
      if (runs?.running) await runs.stopAll();
      return await executeProblem({ workspace, problem, files, settings, toolchains: getToolchains(), signal: execution.signal,
        checking: payload.mode === 'check' || payload.mode === 'check-reference', input: payload.input, runners });
    } finally { execution = null; }
  });
  ipcMain.handle('workspace:stop', () => { execution?.abort(); return true; });
  // R3: the teacher runs the problem's starter/solution files interactively, like a student.
  const runs = userData ? require('./run-ipc.cjs').registerRunHandlers(ipcMain, { userData, getToolchains,
    canStart: () => { if (execution) throw new Error('채점이 끝난 뒤 실행하세요.'); },
    resolve: async ({ lessonId, problemId, source }) => {
      const { workspace } = openWorkspace(requireFile());
      const lesson = workspace.lessons.find(l => l.id === lessonId), problem = lesson?.problems.find(p => p.id === problemId);
      if (!problem) throw new Error('문제가 없습니다.');
      const settings = resolveSettings(workspace, lesson, problem);
      const useReference = source === 'reference';
      if (problem.externalIde?.enabled) {
        const { isInteractiveFrameworkConsole, runFrameworkConsole } = require('../core/external-ide/judge.cjs');
        if (!isInteractiveFrameworkConsole(problem, settings.language)) throw new Error('외부 IDE 풀이 문제입니다. [열어 보기]로 연 프로젝트를 IDE에서 실행(F5)하세요.');
        const { collectProject, splitScan, gradingFiles } = require('../core/external-ide/project-sync.cjs');
        let sources = problem.files.map(file => ({ ...file, content: useReference && Object.hasOwn(problem.referenceCode || {}, file.id) ? problem.referenceCode[file.id] : file.content }));
        const place = !useReference && externalIde?.locate ? externalIde.locate({ owner: '교사 미리보기', workspace, lesson, problem }) : null;
        let snapshot = null;
        if (place?.ready) {
          const split = splitScan({ workspace, lesson, problem, current: sources, scan: await collectProject(place.root) });
          sources = sources.map(file => ({ ...file, content: split.codes[file.id] ?? file.content }));
          snapshot = split.snapshot;
        }
        const definition = problem.externalIde.database;
        const db = dbService && ['mysql', 'mssql'].includes(definition?.engine) && definition.name ? dbService.forProblem(definition) : null;
        if (['mysql', 'mssql'].includes(definition?.engine) && !db) throw new Error('DB 실행 환경을 먼저 준비하세요.');
        const graded = gradingFiles({ workspace, lesson, problem, sources, snapshot });
        return { owner: `teacher-${workspace.id}`, problemId: problem.id, language: settings.language, settings, files: sources,
          externalRun: hooks => runFrameworkConsole({ workspace, lesson, problem, files: graded, settings, db, toolchains: getToolchains(),
            tools: { packageRoots: place?.ready ? [path.join(place.root, 'packages')] : [] } }, hooks) };
      }
      return { owner: `teacher-${workspace.id}`, problemId: problem.id, language: settings.language, settings, gui: isInternalSwing(problem, settings.language),
        files: problem.files.map(file => ({ path: file.path, content: useReference && problem.referenceCode && Object.hasOwn(problem.referenceCode, file.id) ? problem.referenceCode[file.id] : file.content })),
        libraries: workspace.libraries.filter(l => problem.libraryIds.includes(l.id)) };
    } }) : null;
  // Private reference source uses the same generated project and isolated grader as external-IDE submissions.
  // Never copy the teacher's answer into the preview/student project on disk.
  async function checkExternalReference(workspace, lesson, problem, settings, payload) {
    const { gradingFiles } = require('../core/external-ide/project-sync.cjs');
    const judgeExternal = runners.judgeExternal || require('../core/external-ide/judge.cjs').judgeExternal;
    const single = payload.mode === 'run-reference';
    if (!problem.files.length) throw new Error('시작 파일을 먼저 준비하고 완성 코드를 작성하세요.');
    const tests = single ? [{ id: 'reference-output', type: 'console', input: String(payload.input ?? ''), expectedOutput: '', compareOutput: false, weight: 1, required: true }] : problem.tests;
    if (!tests.length) throw new Error('테스트가 없습니다. 테스트를 먼저 추가하세요.');
    const sources = problem.files.map(file => ({ ...file,
      content: Object.hasOwn(problem.referenceCode || {}, file.id) ? problem.referenceCode[file.id] : file.content }));
    const definition = problem.externalIde.database;
    if (['mysql', 'mssql'].includes(definition?.engine) && !dbService) throw new Error('DB 실행 환경을 먼저 준비하세요.');
    const db = dbService && ['mysql', 'mssql'].includes(definition?.engine) && definition.name ? dbService.forProblem(definition) : null;
    if (['mysql', 'mssql'].includes(definition?.engine) && !db) throw new Error('문제의 DB 설정을 먼저 완료하세요.');
    execution = new AbortController();
    try {
      if (runs?.running) await runs.stopAll();
      const result = await judgeExternal({ workspace, lesson, problem, settings, db, tests, toolchains: getToolchains(),
        signal: execution.signal, files: gradingFiles({ workspace, lesson, problem, sources, snapshot: null }), ...(single ? { tools: { manualRun: true, visible: payload.interactiveGui === true && (settings.language === 'csharp' ? problem.externalIde.csharp?.projectType !== 'console' : problem.externalIde.java?.projectType === 'swing') } } : {}) });
      if (!single) return result;
      return result.details?.[0] || { exitCode: -1, error: result.error || '완성 코드의 실행 결과가 없습니다.' };
    } finally { execution = null; }
  }
  ipcMain.handle('workspace:external-starter-files', (_event, payload) => {
    const { workspace } = openWorkspace(requireFile());
    if (workspace.id !== payload?.workspaceId) throw new Error('워크스페이스가 바뀌었습니다.');
    const lesson = workspace.lessons.find(l => l.id === payload.lessonId), problem = lesson?.problems.find(p => p.id === payload.problemId);
    if (!problem?.externalIde?.enabled || problem.files.length) throw new Error('시작 파일이 없는 외부 IDE 문제만 기본 파일을 가져올 수 있습니다.');
    const settings = resolveSettings(workspace, lesson, problem);
    if (settings.language === 'csharp') {
      const { projectName, csharpDefaults } = require('../core/external-ide/project.cjs');
      const defaults = csharpDefaults(projectName(problem, 'csharp'), problem.externalIde.csharp.framework, problem.externalIde.csharp.projectType || 'windows-forms');
      return Object.entries(defaults).map(([path, content]) => ({ path, content }));
    }
    if (settings.language === 'java') {
      // The same starter as a new Eclipse project of the problem's type (real line breaks, Swing layout included).
      const { javaDefaults } = require('../core/external-ide/project.cjs');
      const type = problem.externalIde.java?.projectType === 'swing' ? 'swing' : 'console';
      return Object.entries(javaDefaults(type)).map(([path, content]) => ({ path, content }));
    }
    throw new Error('외부 IDE 언어를 지원하지 않습니다.');
  });
  // C5: the teacher solves the problem in the preview project ([열어 보기]) and grades that folder
  // with every test (local and official), to check the tests and expected DB results before publishing.
  async function checkTeacherProject(workspace, lesson, problem, settings, payload = { mode: 'check' }) {
    const single = payload.mode === 'run';
    const { collectProject, splitScan, gradingFiles } = require('../core/external-ide/project-sync.cjs');
    const { judgeExternal } = require('../core/external-ide/judge.cjs');
    if (!single && !problem.tests.length) throw new Error('테스트가 없습니다. 테스트를 먼저 추가하세요.');
    const place = externalIde?.locate ? externalIde.locate({ owner: '교사 미리보기', workspace, lesson, problem }) : null;
    let sources = problem.files, snapshot = null;
    const notes = [];
    if (place?.ready) {
      const split = splitScan({ workspace, lesson, problem, current: problem.files, scan: await collectProject(place.root) });
      sources = problem.files.map(file => ({ ...file, content: split.codes[file.id] ?? file.content }));
      snapshot = split.snapshot; notes.push(`교사 미리보기 프로젝트를 채점했습니다: ${place.root}`, ...split.warnings);
    } else notes.push('교사 미리보기 프로젝트가 없어 시작 파일로 채점했습니다. [열어 보기]로 프로젝트를 만든 뒤 IDE에서 정답을 작성하세요.');
    const definition = problem.externalIde.database;
    const db = dbService && ['mysql', 'mssql'].includes(definition?.engine) && definition.name ? dbService.forProblem(definition) : null;
    execution = new AbortController();
    try {
      if (runs?.running) await runs.stopAll();
      const result = await judgeExternal({ workspace, lesson, problem, settings, db, tests: single ? [{ id: 'manual-run', type: 'console', input: String(payload.input ?? ''), expectedOutput: '', compareOutput: false, weight: 1, required: true }] : problem.tests, toolchains: getToolchains(), signal: execution.signal,
        files: gradingFiles({ workspace, lesson, problem, sources, snapshot }), tools: { manualRun: single, visible: single && (settings.language === 'csharp' ? problem.externalIde.csharp?.projectType !== 'console' : problem.externalIde.java?.projectType === 'swing'), packageRoots: place?.ready ? [require('node:path').join(place.root, 'packages')] : [] } });
      return single ? (result.details?.[0] || { exitCode: -1, error: result.error || '실행 결과가 없습니다.' }) : { ...result, notes };
    } finally { execution = null; }
  }
  // Teacher preview of the generated Eclipse / Visual Studio project with the starter files.
  ipcMain.handle('workspace:project-template', (_event, payload) => {
    requireFile();
    const projectType = payload?.projectType, language = payload?.language || 'csharp';
    const types = language === 'java' ? ['console', 'swing'] : language === 'csharp' ? ['console', 'windows-forms'] : [];
    const framework = payload?.framework || 'v4.7.2';
    if (!types.includes(projectType) || typeof payload.title !== 'string' || payload.title.length > 150 || !['v4.7.2', 'v4.8', 'v4.8.1'].includes(framework)) throw new Error('프로젝트 템플릿 설정 오류');
    const { projectName, csharpDefaults, javaDefaults } = require('../core/external-ide/project.cjs');
    if (language === 'java') {
      if (payload.formPath !== undefined) throw new Error('Java 프로젝트 템플릿 설정 오류');
      return { name: projectName({ title: payload.title }, language), files: Object.entries(javaDefaults(projectType)).map(([path, content]) => ({ path, content })), mainClass: projectType === 'swing' ? 'app.Main' : 'Main' };
    }
    const name = projectName({ title: payload.title, externalIde: { projectName: /^[\p{L}_][\p{L}\p{N}_]{0,63}$/u.test(payload.projectName || '') ? payload.projectName : '' } }, 'csharp');
    if (payload.formPath !== undefined) {
      const form = payload.formPath;
      if (projectType !== 'windows-forms' || typeof form !== 'string' || form.length > 200 || !/^(?:[A-Za-z_][A-Za-z0-9_]*\/)*[A-Za-z_][A-Za-z0-9_]*\.cs$/.test(form)) throw new Error('폼 경로 오류');
      const parts = form.split('/'), filename = parts.pop(), className = filename.slice(0, -3), stem = form.slice(0, -3);
      const templates = csharpDefaults([name, ...parts].join('.'), framework, projectType);
      return { name, files: [['Form1.cs', form], ['Form1.Designer.cs', stem + '.Designer.cs'], ['Form1.resx', stem + '.resx']].map(([key, path]) => ({ path, content: templates[key].replace(/\bForm1\b/g, className) })) };
    }
    return { name, files: Object.entries(csharpDefaults(name, framework, projectType)).map(([path, content]) => ({ path, content })) };
  });
  ipcMain.handle('workspace:external-ide', async (event, payload) => {
    if (!externalIde) throw new Error('외부 IDE 연동을 사용할 수 없습니다.');
    const { workspace } = openWorkspace(requireFile());
    const lesson = workspace.lessons.find(l => l.id === payload?.lessonId), problem = lesson?.problems.find(p => p.id === payload?.problemId);
    if (!problem) throw new Error('문제가 없습니다.');
    return externalIde.open({ owner: '교사 미리보기', workspace, lesson, problem, sources: problem.files,
      notify: update => { if (!event.sender.isDestroyed()) event.sender.send('externalide:import', update); } });
  });
  ipcMain.handle('workspace:nuget-search', async (_event, payload) => {
    requireFile();
    return require('../core/nuget-search.cjs').searchNuget(payload);
  });
  ipcMain.handle('workspace:library', async (_event, payload) => {
    const source = requireFile();
    const extension = payload?.kind === 'dll' ? 'dll' : 'jar';
    const label = extension === 'dll' ? 'C# DLL' : 'Java JAR';
    const selection = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: label, extensions: [extension] }] });
    if (selection.canceled || !selection.filePaths[0]) return null;
    const target = selection.filePaths[0];
    if ((await fs.stat(target)).size > 5_000_000) throw new Error('라이브러리 파일은 5MB 이하여야 합니다.');
    const bytes = await fs.readFile(target);
    if (extension === 'jar' ? bytes.length < 4 || bytes.readUInt32LE(0) !== 0x04034b50
      : bytes.length < 64 || bytes.readUInt16LE(0) !== 0x5a4d) throw new Error(`${label} 파일 형식이 아닙니다.`);
    const sha256 = require('node:crypto').createHash('sha256').update(bytes).digest('hex');
    const library = { id: require('node:crypto').randomUUID(), name: require('node:path').basename(target),
      data: bytes.toString('base64'), sha256, ...(extension === 'jar' ? { purpose: payload?.purpose === 'junit' ? 'junit' : 'classpath' } : {}) };
    if (requireFile() !== source) throw new Error('라이브러리를 추가할 워크스페이스가 바뀌었습니다.');
    return updateWorkspace(source, store => {
      const current = store.load(), problem = current.workspace.lessons.flatMap(l => l.problems).find(p => p.id === payload?.problemId);
      if (!problem) throw new Error('문제가 없습니다.');
      const language = resolveSettings(current.workspace,
        current.workspace.lessons.find(lesson => lesson.problems.includes(problem)), problem).language;
      if (extension === 'jar' && language !== 'java') throw new Error('JAR은 Java 문제에만 연결할 수 있습니다.');
      if (extension === 'dll' && language !== 'csharp') throw new Error('DLL은 C# 문제에만 연결할 수 있습니다.');
      problem.libraryIds ||= [];
      const lib = current.workspace.libraries.find(item => item.sha256 === sha256) || library;
      if (!current.workspace.libraries.some(item => item.id === lib.id)) {
        if (current.workspace.libraries.length >= 30) throw new Error('워크스페이스에는 라이브러리를 30개까지만 넣을 수 있습니다.');
        current.workspace.libraries.push(lib);
      }
      if (!problem.libraryIds.includes(lib.id)) problem.libraryIds.push(lib.id);
      return store.save(current.workspace, current.revision, 'attach-library');
    });
  });
  return { getFilename: requireFile, hasOpenWorkspace: () => !!filename, chooseWorkspace, openPath,
    setCloudReviewPolicy(policy) {
      if (cloudReviewPolicy || filename || opening || typeof policy?.authorize !== 'function' || typeof policy?.recentVisible !== 'function') throw new Error('검토 정책을 초기화할 수 없습니다.');
      cloudReviewPolicy = policy;
    },
    checkActiveCloudAccess, revalidateActiveCloudAccess,
    assertStandaloneSource: standaloneSource,
    setOnReviewInvalidated: fn => { reviewInvalidated=typeof fn==='function'?fn:null; },
    setOnSaved: fn => { onSavedHook = typeof fn === 'function' ? fn : null; },
    busyReason: () => portableBusy ? '백업·복원·복제 작업이 진행 중입니다.' : changingPassword ? '교사 비밀번호 변경이 진행 중입니다.' : opening ? '워크스페이스 열기·생성이 진행 중입니다.' : null,
    assertOwned: target => { if(target===filename)return requireFile(); return editLocks.assertOwned(target); }, close: () => { editLocks.close(); filename = null; activeCloudAccess = null; } };
}
module.exports = { registerWorkspaceHandlers };
