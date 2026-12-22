'use strict';
const fs = require('node:fs/promises');
const { Gradebook, verifySubmission, identity } = require('../core/gradebook.cjs');
const { withOfficialGrading } = require('../core/official-security.cjs');
const { createHash } = require('node:crypto');
const { readRegularFile } = require('../core/file-security.cjs');
const { captureEnvironment } = require('../core/grading-environment.cjs');
const { requiresIdentityConfirmation } = require('../core/assessment-policy.cjs');
const { WorkspaceStore, openWorkspace, updateWorkspace } = require('../core/workspace-store.cjs');
const { readSubmission } = require('../core/submission.cjs');
const { LIMITS } = require('../core/package-engine.cjs');
const { encodeCsv } = require('../core/csv.cjs');
const { writeAtomic, writeIfUnchanged, fingerprint } = require('../core/atomic-file.cjs');
const { workspaceBackupDirectory } = require('../core/workspace-files.cjs');
// Student names and lesson titles become suggested file names: no path separators or reserved characters.
const fileStem = text => String(text ?? '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80).replace(/[. ]+$/, '');
function registerGradebookHandlers(ipcMain, dialog, workspaceApi, getToolchains, dbService = null, keyring = null, userData = null) {
  // External-IDE problems (C5) are rebuilt and run on this PC; DB problems use this PC's DB server.
  const { judgeExternal } = require('../core/external-ide/judge.cjs');
  const databaseFor = problem => {
    const definition = problem.externalIde?.database;
    return dbService && ['mysql', 'mssql'].includes(definition?.engine) && definition.name ? dbService.forProblem(definition) : null;
  };
  let queue = Promise.resolve();
  let processing = 0;
  let deleting = false, fileOperations = 0;
  const trackFileOperation = handler => async (...args) => {
    fileOperations++;
    try { return await handler(...args); } finally { fileOperations--; }
  };
  const requireIdle = () => { if (processing) throw new Error('제출 가져오기·재채점이 끝난 뒤 삭제하세요.'); };
  const backups = new Map();
  // Native confirmation is scoped to this workspace and exact teacher authority, not a renderer flag.
  const limitedApprovals = new Set(), limitedDenied = new Map();
  async function confirmLimitedExternal(filename, authority, {engine} = {}) {
    const key = filename + ':' + createHash('sha256').update(JSON.stringify(authority)).digest('hex') + ':' + (engine||'no-db');
    if (limitedApprovals.has(key)) return true;
    if ((limitedDenied.get(key) || 0) > Date.now()) return false;
    const decision = await dialog.showMessageBox({ type:'warning', title:'제한 격리 공식 채점',
      message:engine?'전용 '+(engine==='mysql'?'MySQL':'SQL Server')+' 실습 PC에서 임시 DB로 채점할까요?':'화면 앱·C# 외부 프로젝트를 제한 격리로 채점할까요?',
      detail:engine?'기존 DB가 없는 전용 로컬 DB 서버에서 임시 DB와 제한 계정을 사용합니다. 학생 프로그램은 Low Integrity + Job Object로 실행되며 네트워크와 파일 읽기는 차단되지 않습니다. 개인 자료와 다른 서비스가 없는 실습 PC에서만 승인하세요. 기존 공용 관리자 암호를 쓰는 제출은 지원하지 않습니다.':'학교 수업 호환성을 위해 C# 빌드 및 화면 실행은 Low Integrity와 Job Object를 사용합니다. 일반 사용자 폴더의 쓰기 및 실행 시간·메모리를 제한하지만 파일 읽기와 네트워크까지 차단하지는 못합니다. 신뢰할 수 있는 실습 PC에서만 허용하세요. 이 승인은 현재 앱 실행 중 이 워크스페이스의 동일 채점 기준에만 적용되며, DB 직접 연결은 허용하지 않습니다.',
      buttons:['검증 대기','제한 격리로 채점'],defaultId:0,cancelId:0,noLink:true });
    if (decision.response === 1) { limitedApprovals.add(key); limitedDenied.delete(key); return true; }
    limitedDenied.set(key,Date.now()+60_000); return false;
  }
  function protect(filename, force = false, automatic = false) {
    workspaceApi.assertOwned?.(filename);
    if (!force && Date.now() - (backups.get(filename) || 0) < 5 * 60_000) return;
    const store = new WorkspaceStore(filename);
    try { const backup = store.backup(workspaceBackupDirectory(filename, userData), { automatic }); backups.set(filename, Date.now()); return backup; }
    finally { store.close(); }
  }
  // A committed grade is not a failed grade just because a secondary backup fails.
  // Pre-destructive backups still fail closed and are never automatically pruned.
  function checkpoint(filename) {
    try { protect(filename, true, true); return null; }
    catch (error) { return '데이터는 저장되었으나 자동 백업을 만들지 못했습니다. 백업 저장 위치를 확인하세요: ' + error.message; }
  }
  function withBook(filename, callback) {
    workspaceApi.assertOwned?.(filename);
    updateWorkspace(filename, () => {});
    const book = new Gradebook(filename, { shared: true }); try { return callback(book); } finally { book.close(); }
  }
  async function verify(filename, id, currentCriteria = false, expectedRevision, report = () => {}) {
    const submission = withBook(filename, book => book.submission(id));
    const student = submission.session?.profile?.name || '';
    let authority, version, gradingToolchains = [], gradingEnvironments = null;
    if (currentCriteria) {
      const saved = openWorkspace(filename);
      if (expectedRevision !== undefined && expectedRevision !== saved.revision) throw new Error('워크스페이스가 바뀌었습니다. 재채점 기준을 다시 확인하세요.');
      authority = saved.workspace;
      version = saved.revision;
    } else {
      const store = new WorkspaceStore(filename);
      try {
        const deployment = store.deployment(submission.manifest.metadata.distributionId, submission.manifest.metadata.distributionHash);
        authority = deployment?.workspace;
        gradingToolchains = deployment?.manifest?.metadata?.requiredToolchains || [];
        gradingEnvironments = deployment?.manifest?.teacherEnvironments || null;
        version = deployment?.manifest?.metadata?.contentVersion ?? null;
      } finally { store.close(); }
    }
    const result = await withOfficialGrading(() => verifySubmission(submission, authority, { toolchains: getToolchains(), judgeExternal, databaseFor, currentCriteria, gradingToolchains, gradingEnvironments, captureEnvironment, onProblem: problem => report({ student, problem }) }),
      { confirmLimitedExternal: options => confirmLimitedExternal(filename, authority, options),
        withOfficialDatabase: (process.env.CLASSTIME_GRADING_MYSQL==='1'||process.env.CLASSTIME_GRADING_MSSQL==='1') ? (problem,task) => {
          const engine=problem.externalIde?.database?.engine;
          if(engine==='mysql')return require('../core/db/official-mysql.cjs').withOfficialMysql(problem,task);
          if(engine==='mssql')return require('../core/db/official-mssql.cjs').withOfficialMssql(problem,task);
          throw Error('지원하지 않는 전용 채점 DB입니다.');
        } : null });
    result.criteria = { mode: currentCriteria ? 'current' : 'distributed', version };
    result.previousScore = submission.score;
    withBook(filename, book => book.recordVerification(id, result)); return result;
  }
  // A student forgot the password of their .classtime file: the workspace's recovery key opens the file's data
  // key, and the file gets a new password (and a new data key). The file is chosen here, never named by the page.
  let resetFile = null;
  ipcMain.handle('teacher:student-file', trackFileOperation(async (_e, p) => {
    const classtimeFile = require('../core/classtime-file.cjs');
    const filename = workspaceApi.getFilename(), { workspace } = openWorkspace(filename);
    const unlock = async target => {
      workspaceApi.assertOwned?.(filename);
      const stat = await fs.lstat(target);
      if (!stat.isFile() || stat.size > classtimeFile.MAX_FILE_SIZE) throw new Error('지원하지 않는 학생 파일입니다.');
      const original = await fs.readFile(target);
      const parsed = classtimeFile.parse(original);
      if (parsed.header.state !== 'locked') throw new Error('아직 학생 정보가 설정되지 않은 수업 파일입니다. 학생이 처음 열 때 비밀번호를 정합니다.');
      if (parsed.header.workspaceId !== workspace.id) throw new Error(`지금 연 워크스페이스의 수업 파일이 아닙니다(${parsed.header.title}).`);
      const store = new WorkspaceStore(filename, { keyring });
      let key; try { key = store.existingRecoveryKey(); } finally { store.close(); }
      if (!key || parsed.header.recoveryKey !== key.publicKey) throw new Error('이 워크스페이스의 복구 키로 만든 파일이 아닙니다. 이전 버전에서 배포했거나 다른 워크스페이스 사본에서 배포한 파일입니다.');
      const dek = classtimeFile.recoverKey(parsed, key.privateKey);
      return { parsed, dek, digest: fingerprint(original), data: classtimeFile.decrypt(parsed, dek) };
    };
    if (p?.op === 'open') {
      resetFile = null;
      const choice = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: 'ClassTime 학생 학습 파일', extensions: ['classtime'] }] });
      if (choice.canceled || !choice.filePaths[0]) return null;
      const { data, digest } = await unlock(choice.filePaths[0]);
      resetFile = { target: choice.filePaths[0], digest, workspaceId: workspace.id, sender: _e?.sender };
      const { name, grade, className, number } = data.profile;
      return { path: resetFile.target, title: data.session.workspace.title, profile: { name, grade, className, number } };
    }
    if (p?.op === 'reset') {
      if (!resetFile || resetFile.sender !== _e?.sender || resetFile.workspaceId !== workspace.id) throw new Error('먼저 학생 파일을 다시 고르세요.');
      const selected = resetFile, { target } = selected;
      const { parsed, data, digest } = await unlock(target);
      if (digest !== selected.digest) { resetFile = null; throw new Error('학생 파일이 변경되었습니다. 다시 선택해 주세요.'); }
      const next = await classtimeFile.rekey(parsed.header, data.profile.name, p.password);
      if (resetFile !== selected || workspaceApi.getFilename() !== filename) throw new Error('선택한 파일 또는 워크스페이스가 바뀌었습니다.');
      await writeIfUnchanged(target, classtimeFile.encodeLocked(next.header, next.dek, data), digest);
      resetFile = null;
      return { path: target, name: data.profile.name };
    }
    throw new Error('알 수 없는 작업입니다.');
  }));
  ipcMain.handle('teacher:gradebook', () => {
    const filename = workspaceApi.getFilename();
    const { workspace, revision } = openWorkspace(filename);
    const { id, title } = workspace;
    const lessons = workspace.lessons.map(l => ({ id: l.id, title: l.title, problems: l.problems.map(p => ({ id: p.id, title: p.title, points: p.points })) }));
    return withBook(filename, book => ({ workspace: { id, title, lessons, revision }, students: book.students(), records: book.records() }));
  });
  ipcMain.handle('teacher:student-save', (_e, p) => {
    const filename = workspaceApi.getFilename();
    protect(filename, false, true);
    const saved = withBook(filename, book => book.editStudent({ ...p, id: p?.id || require('node:crypto').randomUUID() }));
    const warning = checkpoint(filename);
    return warning ? { ...saved, warning } : saved;
  });
  // A student lost their .classtime file and now submits with a new key. Without this, every later submission
  // stays "key-changed" and can never become official again. The teacher confirms the student in person; the
  // next signed submission registers the new key and the old key's submissions are shown as key-changed.
  ipcMain.handle('teacher:student-key-reset', trackFileOperation(async (_e, p) => {
    const filename = workspaceApi.getFilename(), id = p?.id;
    requireIdle();
    const student = withBook(filename, book => book.students().find(item => item.id === id));
    if (!student) throw new Error('학생 기록이 없습니다.');
    if (!student.publicKey) return { reset: false };
    if (p?.op === 'confirm-identity') {
      const fingerprint = require('node:crypto').createHash('sha256').update(student.publicKey).digest('hex');
      const choice = await dialog.showMessageBox({ type: 'warning', buttons: ['본인 및 키 확인 완료', '취소'], defaultId: 1, cancelId: 1,
        message: '학생 본인과 제출 서명 키를 확인했나요?',
        detail: `${student.name} · ${student.grade || ''}학년 ${student.className}반 ${student.number}번\n서명 키 지문: ${fingerprint}\n학생을 직접 확인하고 실제 학생의 제출 파일인지 확인한 경우에만 승인하세요. 서명은 학생 본인이 코드를 작성했다는 증명이 아닙니다.` });
      if (choice.response !== 0) return null;
      requireIdle();
      if (workspaceApi.getFilename() !== filename) throw new Error('워크스페이스가 변경되었습니다.');
      const backup = protect(filename, true);
      const result = withBook(filename, book => book.confirmStudentIdentity(id, student.publicKey, identity(student)));
      return { ...result, backup };
    }
    if (p?.op !== undefined && p.op !== 'reset') throw new Error('알 수 없는 서명 키 작업입니다.');
    const choice = await dialog.showMessageBox({ type: 'warning', buttons: ['새 서명 키 받기', '취소'], defaultId: 1, cancelId: 1,
      message: '이 학생의 제출 서명 키를 다시 받을까요?',
      detail: `${student.name || ''} 학생이 학습 파일을 잃어 새로 만들었다면 다음 제출부터 새 키를 이 학생의 키로 등록합니다. 이전 키로 서명된 제출은 "다른 학습 파일에서 만든 제출"로 표시됩니다.\n\n학생 본인 확인은 교사가 직접 해야 합니다.` });
    if (choice.response !== 0) return null;
    requireIdle();
    const backup = protect(filename, true);
    if (workspaceApi.getFilename() !== filename) throw new Error('워크스페이스가 변경되었습니다.');
    withBook(filename, book => {
      if (book.students().find(item => item.id === id)?.publicKey !== student.publicKey) throw new Error('서명 키가 변경되었습니다. 다시 확인하세요.');
      book.resetStudentKey(id);
    });
    return { reset: true, backup };
  }));
  ipcMain.handle('teacher:import-results', trackFileOperation(async (event) => {
    const filename = workspaceApi.getFilename();
    const choice = await dialog.showOpenDialog({ properties: ['openFile', 'multiSelections'], filters: [{ name: 'ClassTime 전체 제출', extensions: ['classresult'] }] });
    if (choice.canceled) return null;
    return importResults(event, filename, choice.filePaths);
  }));
  // One submission can take minutes (time limits, builds), so the page also hears which problem is being graded.
  const notifyVerification = (event, payload) => {
    if (!event?.sender || event.sender.isDestroyed?.()) return;
    try { event.sender.send('teacher:verification', payload); } catch {}
  };
  async function importResults(event, filename, paths) {
    const workspaceId = openWorkspace(filename).workspace.id;
    processing++;
    try {
      protect(filename, false, true);
      const results = [];
      let changed = false;
      // Anything past the per-batch cap is reported, never dropped without telling the teacher.
      const skipped = paths.slice(300);
      for (const selected of paths.slice(0, 300)) {
        try {
          const imported = await readSubmission(await readRegularFile(selected, LIMITS.compressed));
          const store = new WorkspaceStore(filename);
          let authority;
          try { authority = store.deployment(imported.manifest.metadata.distributionId, imported.manifest.metadata.distributionHash)?.workspace; }
          finally { store.close(); }
          const added = withBook(filename, book => book.add(imported, workspaceId, { requiresIdentityConfirmation: requiresIdentityConfirmation(authority) }));
          if (!added.duplicate) {
            changed = true;
            try {
              queue = queue.catch(() => {}).then(() => verify(filename, added.id, false, undefined, detail => notifyVerification(event, { completed: results.length, total: Math.min(paths.length, 300), ...detail })));
              const verified = await queue; added.verificationStatus = verified.status; added.scoreBreakdown = verified.scoreBreakdown;
            } catch (error) {
              added.verificationStatus = 'pending-verification'; added.verificationError = error.message;
            }
          }
          results.push({ ...added, filename: require('node:path').basename(selected) });
        } catch (error) { results.push({ filename: selected, error: error.message }); }
        notifyVerification(event, { completed: results.length, total: Math.min(paths.length, 300) });
      }
      for (const selected of skipped) results.push({ filename: selected, error: `한 번에 ${300}개까지만 가져옵니다. 나머지는 다시 선택해 주세요.` });
      if (changed) {
        const warning = checkpoint(filename);
        if (warning) results.push({ warning });
      }
      return results;
    } finally { processing--; }
  }
  ipcMain.handle('teacher:submission-detail', (_e, p) => withBook(workspaceApi.getFilename(), book => book.detail(p?.id)));
  // Save a stored submission back to a .classresult file. The student opens it with [제출 파일로 복원]
  // to get their work back exactly as it was when they submitted (it carries no student signature).
  ipcMain.handle('teacher:submission-export', trackFileOperation(async (_e, p) => {
    const { createSubmission } = require('../core/submission.cjs');
    const submission = withBook(workspaceApi.getFilename(), book => book.submission(p?.id));
    const { profile } = submission.session;
    const choice = await dialog.showSaveDialog({ defaultPath: `${fileStem(`${profile.className || ''}반_${profile.number || ''}번_${profile.name}_제출${submission.sequence}`) || 'ClassTime_제출'}.classresult`,
      filters: [{ name: 'ClassTime 제출 파일', extensions: ['classresult'] }] });
    if (choice.canceled || !choice.filePath) return null;
    const target = choice.filePath.toLowerCase().endsWith('.classresult') ? choice.filePath : choice.filePath + '.classresult';
    const encoded = await createSubmission(submission.session);
    await writeAtomic(target, encoded.buffer);
    return { path: target };
  }));
  ipcMain.handle('teacher:verification-history', (_e, p) => withBook(workspaceApi.getFilename(), book => book.history(p?.id)));
  ipcMain.handle('teacher:regrade', async (event, p) => {
    const filename = workspaceApi.getFilename(); processing++; queue = queue.catch(() => {}).then(async () => {
      if (p?.workspaceId !== undefined && openWorkspace(filename).workspace.id !== p.workspaceId) throw new Error('워크스페이스가 바뀌었습니다. 재채점 대상을 다시 선택하세요.');
      protect(filename, false, true);
      const result = await verify(filename, p?.id, p?.currentCriteria === true, p?.revision, detail => notifyVerification(event, { completed: 0, total: 1, ...detail }));
      const warning = checkpoint(filename);
      return warning ? { ...result, warning } : result;
    }).finally(() => { processing--; }); return queue;
  });
  ipcMain.handle('teacher:regrade-batch', async (event, payload) => {
    const filename = workspaceApi.getFilename(), ids = payload?.ids;
    if (!Array.isArray(ids) || !ids.length || ids.length > 300 ||
        ids.some(id => typeof id !== 'string' || !id || id.length > 200) || new Set(ids).size !== ids.length) {
      throw new Error('재채점할 제출을 중복 없이 1~300개 선택하세요.');
    }
    if (typeof payload.workspaceId !== 'string' || !payload.workspaceId) throw new Error('워크스페이스를 다시 선택하세요.');
    processing++;
    queue = queue.catch(() => {}).then(async () => {
      workspaceApi.assertOwned?.(filename);
      if (openWorkspace(filename).workspace.id !== payload.workspaceId) throw new Error('워크스페이스가 바뀌었습니다.');
      protect(filename, false, true);
      const results = [];
      let dirty = 0, lastCheckpoint = Date.now(), warning = null;
      const saveCheckpoint = () => {
        if (!dirty) return;
        warning = checkpoint(filename);
        // Failed backups remain dirty and are retried at the next interval/end.
        if (!warning) dirty = 0;
        lastCheckpoint = Date.now();
      };
      try {
        for (const id of ids) {
          if (event?.sender?.isDestroyed?.() || workspaceApi.getFilename() !== filename) break;
          try {
            const result = await verify(filename, id, payload.currentCriteria === true, payload.revision, detail => notifyVerification(event, { completed: results.length, total: ids.length, ...detail }));
            results.push({ id, status: result.status }); dirty++;
          } catch (error) { results.push({ id, error: error.message }); }
          if ((dirty >= 10 && !warning) || (dirty && Date.now() - lastCheckpoint >= 60_000)) saveCheckpoint();
          notifyVerification(event, { completed: results.length, total: ids.length });
        }
      } finally { saveCheckpoint(); }
      return { results, remaining: ids.length - results.length, warning };
    }).finally(() => { processing--; });
    return queue;
  });
  async function remove(kind, payload) {
    if (deleting) throw new Error('삭제 확인이 진행 중입니다.');
    deleting = true;
    try {
      requireIdle(); const filename = workspaceApi.getFilename(), id = payload?.id;
      const info = withBook(filename, book => kind === 'student' ? book.studentDeletionInfo(id) : book.submission(id));
      const detail = kind === 'student'
        ? `${info.student.className}반 ${info.student.number}번 ${info.student.name}\n이 프로필로 작성했거나 이 학생에게 연결된 제출 ${info.submissions}개와 검증 이력을 삭제합니다. 다른 프로필 자체는 삭제하지 않습니다.`
        : `${info.session.profile.name} · 제출 ${info.sequence}\n이 제출의 코드와 검증 이력을 삭제합니다. 다른 제출과 학생 프로필은 유지합니다.`;
      const choice = await dialog.showMessageBox({ type: 'warning', buttons: ['백업 후 삭제', '취소'], defaultId: 1, cancelId: 1,
        message: kind === 'student' ? '이 워크스페이스에서 학생 기록을 삭제할까요?' : '이 워크스페이스에서 제출 기록을 삭제할까요?',
        detail: detail + '\n삭제 전 복구용 DB 백업을 만듭니다. 백업과 이미 내보낸 파일에는 이전 기록이 남으며 별도로 관리해야 합니다.' });
      if (choice.response !== 0) return null;
      requireIdle();
      const backup = protect(filename, true);
      withBook(filename, book => kind === 'student' ? book.deleteStudent(id) : book.deleteSubmission(id));
      return { backup };
    } finally { deleting = false; }
  }
  ipcMain.handle('teacher:student-delete', (_e, p) => remove('student', p));
  ipcMain.handle('teacher:submission-delete', (_e, p) => remove('submission', p));
  ipcMain.handle('teacher:export-csv', trackFileOperation(async (_e, p) => {
    const filename = workspaceApi.getFilename(), scope = p?.scope || 'latest';
    if (!['latest', 'all'].includes(scope)) throw new Error('성적표 내보내기 범위 오류');
    // Name the file after the workspace, so the CSVs of several classes are not all "ClassTime_공식성적.csv".
    const title = fileStem(openWorkspace(filename).workspace.title) || 'ClassTime';
    const choice = await dialog.showSaveDialog({ defaultPath: `${title}_${scope === 'latest' ? '공식성적' : '제출이력'}.csv`, filters: [{ name: 'CSV 성적표', extensions: ['csv'] }] });
    if (choice.canceled || !choice.filePath) return null;
    const target = choice.filePath.toLowerCase().endsWith('.csv') ? choice.filePath : choice.filePath + '.csv';
    const rows = withBook(filename, book => book.exportRows(scope));
    await writeAtomic(target, encodeCsv(rows));
    return { path: target, count: rows.length - 1 };
  }));
  ipcMain.handle('teacher:compare', (_e, p) => withBook(workspaceApi.getFilename(), book => book.compare(p?.first, p?.second)));
  return { importResults, busyReason: () => processing ? '제출 가져오기·재채점이 진행 중입니다.' : deleting || fileOperations ? '성적 또는 학생 파일 작업이 진행 중입니다.' : null };
}
module.exports = { registerGradebookHandlers, fileStem };
