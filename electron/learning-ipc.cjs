'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { LearningStore, TIMELINE_MERGE_MS } = require('../core/learning-store.cjs');
const { profile, newSession, locate, sources, solutionFiles, updateCodes, beginAttempt, finishAttempt, feedback, updateSession, availability, checkMode, applyProjectScan } = require('../core/learning.cjs');
const { collectProject, splitScan, gradingFiles, layout, projectPathOf } = require('../core/external-ide/project-sync.cjs');
const { judgeExternal } = require('../core/external-ide/judge.cjs');
const { createProjectWatcher } = require('./project-watch.cjs');
const { registerRunHandlers } = require('./run-ipc.cjs');
const { readDistribution, LIMITS, sha } = require('../core/package-engine.cjs');
const { migrateLesson } = require('../core/workspace.cjs');
const { runProblem, judge, supportsGrading } = require('../core/runtime/judge.cjs');
const { createSubmission, readSubmission, restoreSubmission } = require('../core/submission.cjs');
const { writeAtomic } = require('../core/atomic-file.cjs');

// A local storage slot for opening and solving lessons before a student identifies a submission.
// The slot is never included in a submission or saved as a selectable student profile.
const LOCAL_LEARNER = Object.freeze({ id: 'local-learner', name: '이 PC의 학습 기록', className: '로컬', number: '0' });

function registerLearningHandlers(ipcMain, dialog, userData, getToolchains = () => ({}), externalIde = null, db = null) {
  if (require('node:fs').existsSync(path.join(userData, 'learning.sqlite'))) require('../core/learning-store.cjs').validateLearningDatabase(path.join(userData, 'learning.sqlite'));
  const store = new LearningStore(path.join(userData, 'learning.sqlite')); store.recover();
  let student = LOCAL_LEARNER, selectedProfile = null, workspaceId = null, execution = null, submitting = false, lastBackup = 0;
  const requireSession = () => { const session = store.get(student.id, workspaceId); if (!session) throw new Error('수업을 먼저 열어 주세요.'); return session; };
  const requireIdle = () => { if (execution) throw new Error('실행을 중지한 후 전환하세요.'); };
  const sameView = (previousOwner, previousWorkspace) => {
    requireIdle();
    if (student.id !== previousOwner || workspaceId !== previousWorkspace) throw new Error('열린 학습 공간이 변경되었습니다. 다시 시도하세요.');
  };
  function ownerFor(id) {
    if (selectedProfile) return selectedProfile;
    if (workspaceId === id) return student;
    if (store.get(LOCAL_LEARNER.id, id)) return LOCAL_LEARNER;
    const previous = store.localWorkspaces(id);
    return previous.length === 1 ? store.get(previous[0].ownerId, id).profile : LOCAL_LEARNER;
  }
  function backup(force = false) { if (force || Date.now() - lastBackup >= 5 * 60_000) { store.backup(); lastBackup = Date.now(); } }
  const display = session => {
    const copy = structuredClone(session);
    for (const lesson of copy.workspace.lessons) for (const problem of lesson.problems) {
      const policy = locate(copy, problem.id).settings;
      for (const attempt of copy.progress[problem.id].attempts) if (attempt.result) attempt.result = feedback(attempt.result, policy.feedback);
    }
    return copy;
  };
  // ---- C5: Eclipse / Visual Studio project folders ------------------------------------------
  // The folder is the source of truth: a watcher (and every check / submit) reads it back into the
  // session — teacher files into codes, everything else into session.projects[problemId].
  let sender = null, syncing = Promise.resolve();
  const remember = event => { if (event?.sender) sender = event.sender; };
  const owner = profile => profile.id === LOCAL_LEARNER.id ? '내 학습 공간' : `${profile.className}반 ${profile.number}번 ${profile.name}`;
  const placeOf = (session, item) => externalIde?.locate ? externalIde.locate({ owner: owner(session.profile), workspace: session.workspace, lesson: item.lesson, problem: item.problem }) : null;
  const projectSummary = snapshot => snapshot ? { files: snapshot.files.length, missing: snapshot.missing || [], skipped: snapshot.skipped || [], syncedAt: snapshot.syncedAt || null } : null;
  const watcher = createProjectWatcher({ onChange: problemId => syncProject(problemId, { notify: true }) });
  async function syncProjectNow(problemId) {
    const current = requireSession(), item = locate(current, problemId);
    if (!item.problem.externalIde?.enabled) throw new Error('외부 IDE로 푸는 문제가 아닙니다.');
    const place = placeOf(current, item);
    const base = { problemId, root: place?.root || null, exists: !!place?.ready, changed: false, warnings: [] };
    if (!place?.ready || !item.progress.unlocked) return { ...base, project: projectSummary(current.projects?.[problemId]) };
    const scan = await collectProject(place.root);
    let outcome = {};
    const saved = store.mutate(current.profile.id, current.workspace.id, session => {
      const fresh = locate(session, problemId);
      const split = splitScan({ workspace: session.workspace, lesson: fresh.lesson, problem: fresh.problem, current: sources(session, fresh.problem), scan });
      outcome = { changed: applyProjectScan(session, problemId, split), warnings: split.warnings };
    });
    return { ...base, ...outcome, project: projectSummary(saved.projects[problemId]),
      progress: { currentPassed: saved.progress[problemId].currentPassed, needsCheck: saved.progress[problemId].needsCheck } };
  }
  function syncProject(problemId, { notify = false } = {}) {
    const notice = payload => { if (notify && sender && !sender.isDestroyed?.()) sender.send('student:project-sync', payload); };
    const run = syncing.catch(() => {}).then(() => syncProjectNow(problemId));
    syncing = run.then(result => { notice(result); return result; }, error => { notice({ problemId, error: error.message }); throw error; });
    return syncing;
  }
  /** Watch every project folder of the open lesson and catch up on changes made while ClassTime was closed. */
  function watchProjects() {
    watcher.clear();
    if (!externalIde?.locate || !student || !workspaceId) return;
    const session = store.get(student.id, workspaceId); if (!session) return;
    for (const lesson of session.workspace.lessons) for (const problem of lesson.problems) {
      if (!problem.externalIde?.enabled || !session.progress[problem.id]?.unlocked) continue;
      const place = placeOf(session, { lesson, problem });
      if (place?.ready && watcher.watch(problem.id, place.root)) syncProject(problem.id, { notify: true }).catch(() => {});
    }
  }
  /** ClassTime-editor changes of teacher files go back to the project folder (when the teacher allows editing here). */
  async function writeBack(session, changedIds) {
    const warnings = [];
    for (const lesson of session.workspace.lessons) for (const problem of lesson.problems) {
      if (!problem.externalIde?.enabled || !problem.externalIde.editInClassTime) continue;
      const files = problem.files.filter(file => changedIds.has(file.id)); if (!files.length) continue;
      const place = placeOf(session, { lesson, problem }); if (!place?.ready) continue;
      const { kind, name } = layout(session.workspace, lesson, problem);
      for (const file of files) {
        const target = path.resolve(place.root, ...projectPathOf(kind, name, file.path).split('/'));
        if (!target.startsWith(path.resolve(place.root) + path.sep)) continue;
        const text = session.codes[file.id] ?? file.content;
        // Visual Studio keeps C# sources as UTF-8 with BOM and CRLF.
        const data = kind === 'visualstudio' && /\.(cs|resx|config|settings)$/i.test(file.path) ? '\uFEFF' + text.replace(/^\uFEFF/, '').replace(/\r?\n/g, '\r\n') : text;
        try { await fs.mkdir(path.dirname(target), { recursive: true }); await writeAtomic(target, data); }
        catch (error) { warnings.push(`${file.path}을(를) 프로젝트 폴더에 쓰지 못했습니다: ${error.message}`); }
      }
    }
    return warnings;
  }
  ipcMain.handle('student:project', async (event, p) => {
    remember(event);
    if (p?.op !== 'sync') throw new Error('알 수 없는 프로젝트 작업입니다.');
    return syncProject(String(p.problemId ?? ''));
  });
  // ---- R3: interactive run sessions (run:start / run:input / run:eof / run:stop) ----------------
  // The code comes from the opened lesson (the renderer saves first); one session at a time, and
  // never while a check is running.
  const runs = registerRunHandlers(ipcMain, { userData, getToolchains, liveDiagnostics: true,
    canStart: () => { if (execution) throw new Error('정답 확인이 끝난 뒤 실행하세요.'); },
    resolve: ({ problemId }) => {
      const current = requireSession(), item = locate(current, problemId);
      if (!item.progress.unlocked) throw new Error('아직 열리지 않은 문제입니다.');
      if (item.problem.externalIde?.enabled) throw new Error('이 문제는 외부 IDE(Eclipse·Visual Studio)에서 실행(F5)합니다.');
      if (current.missingLibraries?.length) throw new Error('필요한 JAR을 복구하려면 원래 수업 파일을 먼저 가져오세요.');
      return { owner: current.profile.id, problemId: item.problem.id, language: item.settings.language, settings: item.settings,
        files: sources(current, item.problem).map(({ path: p, content }) => ({ path: p, content })),
        libraries: current.workspace.libraries.filter(l => item.problem.libraryIds.includes(l.id)) };
    } });
  const stopRuns = () => { runs.stopAll().catch(() => {}); };
  ipcMain.handle('student:profiles', () => store.profiles());
  ipcMain.handle('student:profile:create', (_e, p) => { requireIdle(); return store.addProfile(p); });
  ipcMain.handle('student:profile:select', (_e, p) => {
    requireIdle(); const selected = store.profiles().find(s => s.id === p?.id); if (!selected) throw new Error('프로필이 없습니다.');
    watcher.clear(); stopRuns(); selectedProfile = student = selected; workspaceId = null; return student;
  });
  ipcMain.handle('student:profile:delete', async (_e, p) => {
    requireIdle(); const target = store.profiles().find(profile => profile.id === p?.id); if (!target) throw new Error('프로필이 없습니다.');
    const decision = await dialog.showMessageBox({ type: 'warning', buttons: ['프로필과 학습 기록 삭제', '취소'], defaultId: 1, cancelId: 1,
      message: `${target.className}반 ${target.number}번 ${target.name}의 이 PC 학습 기록을 삭제할까요?`, detail: '프로필·학습 코드·로컬 복원 지점을 삭제합니다. 별도 DB 백업과 내보낸 결과 파일은 남으며 백업 관리 또는 파일 탐색기에서 별도로 삭제할 수 있습니다.' });
    if (decision.response !== 0) return false;
    requireIdle(); backup(true); store.deleteProfile(target.id);
    if (selectedProfile?.id === target.id) selectedProfile = null;
    if (student.id === target.id) { watcher.clear(); stopRuns(); student = LOCAL_LEARNER; workspaceId = null; }
    await runs.cache.remove(target.id).catch(() => {}); return true;
  });
  ipcMain.handle('student:backup', async () => {
    requireIdle(); const choice = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] });
    if (choice.canceled || !choice.filePaths[0]) return null; return store.backup(choice.filePaths[0]);
  });
  const backupRoot = path.join(userData, 'learning.sqlite.backups');
  const backupName = name => typeof name === 'string' && /^b-[0-9a-z]+-[a-f0-9]{8}\.classworkspace$/.test(name);
  ipcMain.handle('student:backups', async () => {
    try {
      if ((await fs.lstat(backupRoot)).isSymbolicLink()) throw new Error('백업 폴더에 링크를 사용할 수 없습니다.');
      const files = [];
      for (const name of (await fs.readdir(backupRoot)).filter(backupName)) {
        const stat = await fs.lstat(path.join(backupRoot, name));
        if (stat.isFile() && !stat.isSymbolicLink()) files.push({ name, size: stat.size, createdAt: stat.mtime.toISOString() });
      }
      return files.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  });
  ipcMain.handle('student:backup:delete', async (_e, p) => {
    requireIdle(); if (!backupName(p?.name)) throw new Error('백업 파일명 오류');
    if ((await fs.lstat(backupRoot)).isSymbolicLink()) throw new Error('잘못된 백업 폴더');
    const target = path.resolve(backupRoot, p.name);
    if (!target.startsWith(path.resolve(backupRoot) + path.sep)) throw new Error('잘못된 백업 경로');
    const stat = await fs.lstat(target); if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('일반 백업 파일만 삭제할 수 있습니다.');
    const decision = await dialog.showMessageBox({ type: 'warning', buttons: ['이 백업 삭제', '취소'], defaultId: 1, cancelId: 1, message: '선택한 학습 DB 백업을 영구 삭제할까요?', detail: p.name });
    if (decision.response !== 0) return false; await fs.unlink(target); return true;
  });
  ipcMain.handle('student:workspaces', () => selectedProfile ? store.list(selectedProfile.id) : store.localWorkspaces());
  ipcMain.handle('student:current', event => { remember(event); return display(requireSession()); });
  ipcMain.handle('student:open', (event, p) => {
    requireIdle();
    if (typeof p?.id !== 'string') throw new Error('수업이 없습니다.');
    const ownerId = selectedProfile?.id || p.ownerId || ownerFor(p.id).id;
    const saved = store.get(ownerId, p.id); if (!saved) throw new Error('수업이 없습니다.');
    remember(event); stopRuns(); student = saved.profile; workspaceId = p.id; watchProjects(); return display(saved);
  });
  async function choose(ext, filters = [{ name: `ClassTime ${ext}`, extensions: [ext] }]) {
    const result = await dialog.showOpenDialog({ properties: ['openFile'], filters });
    if (result.canceled || !result.filePaths[0]) return null;
    const filename = result.filePaths[0]; if ((await fs.stat(filename)).size > LIMITS.compressed) throw new Error('파일 크기 제한을 초과합니다.');
    return fs.readFile(filename);
  }
  ipcMain.handle('student:import', async event => {
    requireIdle(); const previousOwner = student.id, previousWorkspace = workspaceId;
    const buffer = await choose('classworkspace', [
      { name: 'ClassTime 수업 파일', extensions: ['classworkspace', 'classtime'] }
    ]); if (!buffer) return null;
    if (buffer.subarray(0, 16).toString('ascii') === 'SQLite format 3\0') {
      throw new Error('이 파일은 작업 원본이나 백업입니다. 선생님이 [학생용 수업 배포]로 저장한 파일을 열어 주세요.');
    }
    let incoming;
    if (buffer[0] !== 31 || buffer[1] !== 139) {
      const workspace = migrateLesson(buffer.toString('utf8').replace(/^\uFEFF/, ''));
      for (const l of workspace.lessons) for (const p of l.problems) { p.tests = p.tests.filter(t => t.visibility === 'public'); p.teacherNotes = ''; }
      const digest = sha(JSON.stringify(workspace)); incoming = { workspace, distribution: { id: `legacy-${digest}`, contentHash: digest, metadata: { workspaceId: workspace.id, contentVersion: 1 } } };
    } else incoming = await readDistribution(buffer);
    sameView(previousOwner, previousWorkspace);
    const learner = ownerFor(incoming.workspace.id);
    let existing = store.get(learner.id, incoming.workspace.id);
    if (existing && incoming.distribution.contentHash !== existing.distribution.contentHash) {
      const decision = await dialog.showMessageBox({ type: 'question', buttons: ['업데이트', '취소'], defaultId: 1, cancelId: 1,
        message: '기존 학습 공간을 업데이트할까요?', detail: '기존 코드와 진도를 백업하고 수정한 코드를 보존합니다. 충돌이 있으면 표시합니다.' });
      if (decision.response !== 0) return null;
      sameView(previousOwner, previousWorkspace);
      existing = store.get(learner.id, incoming.workspace.id);
    }
    backup(true);
    const session = existing ? updateSession(existing, incoming.workspace, incoming.distribution) : newSession(learner, incoming.workspace, incoming.distribution);
    store.replace(session, 'course-update'); remember(event); stopRuns(); student = learner; workspaceId = incoming.workspace.id; watchProjects(); return display(session);
  });
  ipcMain.handle('student:save', async (_e, p) => {
    const current = requireSession();
    const changedIds = new Set(Object.entries(p?.codes && typeof p.codes === 'object' ? p.codes : {}).filter(([id, code]) => current.codes[id] !== code).map(([id]) => id));
    const saved = store.mutate(current.profile.id, current.workspace.id, session => {
      updateCodes(session, p?.codes);
      if (changedIds.size) for (const lesson of session.workspace.lessons) {
        for (const problem of lesson.problems) for (const file of problem.files) {
          if (changedIds.has(file.id)) store.addTimeline(session.profile.id, session.workspace.id, problem.id,
            { kind: 'code', title: file.path, text: session.codes[file.id] }, { mergeWithinMs: TIMELINE_MERGE_MS });
        }
      }
      // Ctrl+S (checkpoint): keep this version as its own step in the timeline.
      if (p?.checkpoint === true) {
        const problemId = p.selectedProblem || session.selectedProblem;
        if (problemId && session.workspace.lessons.some(l => l.problems.some(x => x.id === problemId))) store.sealTimeline(session.profile.id, session.workspace.id, problemId);
      }
      if (p?.selectedProblem) { const item = locate(session, p.selectedProblem); if (!item.progress.unlocked) throw new Error('잠긴 문제입니다.'); session.selectedProblem = p.selectedProblem; }
    });
    let warning;
    try { backup(); } catch (error) { warning = `저장은 완료했으나 별도 백업에 실패했습니다: ${error.message}`; }
    if (changedIds.size) { const failed = await writeBack(saved, changedIds); if (failed.length) warning = [warning, ...failed].filter(Boolean).join('\n'); }
    return { session: display(saved), warning };
  });
  ipcMain.handle('student:timeline', (_e, p) => {
    const current = requireSession(), item = locate(current, p?.problemId);
    if (!item.progress.unlocked) throw new Error('잠긴 문제입니다.');
    return store.timeline(current.profile.id, current.workspace.id, item.problem.id);
  });
  ipcMain.handle('student:timeline-record', (_e, p) => {
    const current = requireSession();
    if (p?.workspaceId !== current.workspace.id || !['run', 'check', 'practice'].includes(p.kind)) return false;
    const item = locate(current, p.problemId);
    if (!item.progress.unlocked) return false;
    store.addTimeline(current.profile.id, current.workspace.id, item.problem.id,
      { kind: p.kind, title: String(p.title || '').slice(0, 160), text: String(p.text || '').slice(-16_000) });
    return true;
  });
  ipcMain.handle('student:import-legacy-progress', async () => {
    requireIdle(); const current = requireSession(), buffer = await choose('classprogress'); if (!buffer) return null;
    const imported = require('../core/legacy-progress.cjs').readLegacyProgress(buffer.toString('utf8'), current);
    const decision = await dialog.showMessageBox({ type: 'warning', buttons: ['백업 후 코드 이관', '취소'], defaultId: 1, cancelId: 1,
      message: '기존 진도의 코드를 현재 학생에게 이관할까요?',
      detail: `기존 이름: ${imported.studentName}\n수업: ${current.workspace.title}\n코드만 복사하며 정답 상태·확인 횟수는 생성하지 않습니다. 원본 파일은 보존합니다.` });
    if (decision.response !== 0) return null;
    requireIdle(); const latest = requireSession();
    if (latest.profile.id !== current.profile.id || latest.workspace.id !== current.workspace.id) throw new Error('학습 공간이 변경되었습니다. 다시 이관하세요.');
    const checked = require('../core/legacy-progress.cjs').readLegacyProgress(buffer.toString('utf8'), latest);
    backup(true); store.snapshot(latest, 'legacy-progress-import');
    return display(store.mutate(latest.profile.id, latest.workspace.id, session => { updateCodes(session, checked.codes); }));
  });
  async function execute(payload, checking) {
    requireIdle();
    const current = requireSession(), item = locate(current, payload?.problemId);
    if (!item.progress.unlocked) throw new Error('아직 열리지 않은 문제입니다.');
    if (current.missingLibraries?.length) throw new Error('필요한 JAR을 복구하려면 원래 수업 파일을 먼저 가져오세요.');
    if (item.problem.externalIde?.enabled) {
      if (!checking) throw new Error('이 문제는 Eclipse·Visual Studio에서 실행(F5)합니다. 채점은 [정답 확인]을 누르세요.');
      return checkExternal(item);
    }
    if (!supportsGrading(item.settings.language)) throw new Error('이 언어는 기존 수업 화면에서 실행하세요.');
    if (checking && !item.problem.tests.some(t => t.visibility === 'public')) throw new Error('학생 로컬 테스트가 없습니다. 교사에게 수업을 확인해 달라고 요청하세요.');
    const controller = new AbortController(); execution = controller;
    let attempt;
    try {
      await runs.stopAll();
      if (checking && checkMode(current, item.problem.id) === 'official') {
        attempt = store.mutate(current.profile.id, current.workspace.id, session => beginAttempt(session, item.problem.id));
      }
      const options = { files: attempt?.files || sources(current, item.problem), settings: item.settings,
        libraries: current.workspace.libraries.filter(l => item.problem.libraryIds.includes(l.id)), toolchains: getToolchains(), signal: controller.signal };
      let result;
      try { result = checking ? await judge({ ...options, problem: item.problem, tests: item.problem.tests.filter(t => t.visibility === 'public') }) : await runProblem({ ...options, input: payload.input || '' }); }
      catch (error) { result = { passed: false, score: null, infrastructure: true, details: [], error: error.message }; }
      if (!checking) return { result };
      if (!attempt) return { result: feedback(result, item.settings.feedback), practice: true, availability: availability(requireSession(), item.problem.id) };
      store.mutate(current.profile.id, current.workspace.id, session => finishAttempt(session, item.problem.id, attempt.id, result));
      const session = store.get(current.profile.id, current.workspace.id);
      let warning;
      try { backup(); } catch (error) { warning = `정답 확인 상태는 저장됐지만 별도 백업이 실패했습니다: ${error.message}`; }
      return { result: feedback(result, item.settings.feedback), session: display(session), availability: availability(session, item.problem.id), warning };
    } finally { execution = null; }
  }
  // [정답 확인] for an external-IDE problem: read the project folder, then build and run it exactly
  // as the teacher's re-grade will (core/external-ide/judge.cjs).
  async function checkExternal(item) {
    if (!item.problem.tests.some(t => t.visibility === 'public')) throw new Error('학생 로컬 테스트가 없습니다. 교사에게 수업을 확인해 달라고 요청하세요.');
    const controller = new AbortController(); execution = controller;
    let place = null, syncWarning;
    try {
      await runs.stopAll();
      try { const synced = await syncProject(item.problem.id); place = synced.exists ? synced : null; }
      catch (error) { syncWarning = `프로젝트 폴더를 읽지 못해 마지막으로 저장한 내용으로 채점했습니다: ${error.message}`; }
      const session = requireSession();
      const attempt = checkMode(session, item.problem.id) === 'official'
        ? store.mutate(session.profile.id, session.workspace.id, s => beginAttempt(s, item.problem.id)) : null;
      const latest = requireSession(), fresh = locate(latest, item.problem.id), snapshot = latest.projects?.[item.problem.id];
      const checkedFiles = attempt?.files || solutionFiles(latest, fresh.problem);
      const teacherFiles = checkedFiles.filter(f => !f.id.startsWith('project:'));
      const files = gradingFiles({ workspace: latest.workspace, lesson: fresh.lesson, problem: fresh.problem, sources: teacherFiles,
        snapshot: snapshot ? { files: checkedFiles.filter(f => f.id.startsWith('project:')).map(f => ({ path: f.path, content: f.content })), missing: snapshot.missing } : null });
      let result;
      try {
        const definition = fresh.problem.externalIde.database;
        const database = db && ['mysql', 'mssql'].includes(definition?.engine) ? db.forProblem(definition) : null;
        result = await judgeExternal({ workspace: latest.workspace, lesson: fresh.lesson, problem: fresh.problem, files, settings: fresh.settings, db: database,
          tests: fresh.problem.tests.filter(t => t.visibility === 'public'), toolchains: getToolchains(), signal: controller.signal,
          tools: { packageRoots: place?.root ? [path.join(place.root, 'packages')] : [] } });
      } catch (error) { result = { passed: false, score: null, infrastructure: true, details: [], error: error.message }; }
      if (!attempt) return { result: feedback(result, fresh.settings.feedback), practice: true, availability: availability(latest, item.problem.id), warning: syncWarning };
      store.mutate(session.profile.id, session.workspace.id, s => finishAttempt(s, item.problem.id, attempt.id, result));
      const saved = store.get(session.profile.id, session.workspace.id);
      let warning = syncWarning;
      try { backup(); } catch (error) { warning = [warning, `정답 확인 상태는 저장됐지만 별도 백업이 실패했습니다: ${error.message}`].filter(Boolean).join('\n'); }
      return { result: feedback(result, fresh.settings.feedback), session: display(saved), availability: availability(saved, item.problem.id), warning };
    } finally { execution = null; }
  }
  // Create (first time) and open the problem's Eclipse / Visual Studio project.
  ipcMain.handle('student:external-ide', async (event, p) => {
    remember(event);
    if (!externalIde) throw new Error('외부 IDE 연동을 사용할 수 없습니다.');
    const current = requireSession(), item = locate(current, p?.problemId);
    if (!item.progress.unlocked) throw new Error('아직 열리지 않은 문제입니다.');
    const profile = current.profile;
    const opened = await externalIde.open({ owner: owner(profile), workspace: current.workspace, lesson: item.lesson, problem: item.problem, sources: sources(current, item.problem) });
    if (externalIde.locate && watcher.watch(item.problem.id, opened.root)) syncProject(item.problem.id, { notify: true }).catch(() => {});
    return opened;
  });
  // The problem database (C4): status/explorer, reset to the teacher's definition, table rows, query
  // console. The definition is taken from the opened lesson, never from the renderer.
  ipcMain.handle('student:db', async (_e, p) => {
    if (!db) throw new Error('DB 연동을 사용할 수 없습니다.');
    const current = requireSession(), item = locate(current, p?.problemId);
    if (!item.progress.unlocked) throw new Error('아직 열리지 않은 문제입니다.');
    const definition = item.problem.externalIde?.enabled ? item.problem.externalIde.database : null;
    if (!definition || !['mysql', 'mssql'].includes(definition.engine)) throw new Error('이 문제는 DB를 사용하지 않습니다.');
    const tools = db.forProblem(definition);
    switch (p?.op) {
      case 'status': return tools.status();
      case 'reset': return tools.reset();
      case 'table': return tools.table(String(p.table ?? ''));
      case 'query': return tools.query(String(p.script ?? ''));
      default: throw new Error('알 수 없는 DB 작업입니다.');
    }
  });
  ipcMain.handle('student:run', (_e, p) => execute(p, false));
  ipcMain.handle('student:check', (_e, p) => execute(p, true));
  ipcMain.handle('student:stop', () => { execution?.abort(); return true; });
  ipcMain.handle('student:submit', async (_event, payload) => {
    requireIdle();
    if (submitting) throw new Error('제출 파일을 저장하는 중입니다.');
    const opened = requireSession(), previousOwner = student.id, previousWorkspace = workspaceId;
    if (payload?.workspaceId && payload.workspaceId !== workspaceId) throw new Error('열린 학습 공간이 변경되었습니다. 다시 시도하세요.');
    const identity = payload?.identity ? profile({ ...payload.identity, id: randomUUID() }) : selectedProfile;
    if (!identity) throw new Error('제출할 학생의 이름·반·번호를 확인해 주세요.');
    submitting = true;
    try {
      const title = `${identity.name}_${opened.workspace.title}`.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 88).trim();
      const choice = await dialog.showSaveDialog({ defaultPath: `${title}_제출.classresult`, filters: [{ name: 'ClassTime 제출 파일', extensions: ['classresult'] }] });
      if (choice.canceled || !choice.filePath) return null;
      sameView(previousOwner, previousWorkspace);
      // Capture external editor changes after the file picker returns.
      for (const id of Object.keys(opened.progress)) {
        sameView(previousOwner, previousWorkspace);
        const item = locate(requireSession(), id);
        if (item.problem.externalIde?.enabled && item.progress.unlocked) await syncProject(id).catch(() => {});
      }
      sameView(previousOwner, previousWorkspace);
      const sameIdentity = candidate => candidate.name === identity.name && candidate.className === identity.className && candidate.number === identity.number;
      const profiles = store.profiles();
      const author = profiles.find(candidate => candidate.id === previousOwner && sameIdentity(candidate))
        || profiles.find(sameIdentity) || store.addProfile(identity);
      const encoded = await createSubmission({ ...requireSession(), profile: author });
      const target = choice.filePath.toLowerCase().endsWith('.classresult') ? choice.filePath : choice.filePath + '.classresult';
      await writeAtomic(target, encoded.buffer); return { id: encoded.manifest.id, path: target };
    } finally { submitting = false; }
  });
  ipcMain.handle('student:restore', async event => {
    requireIdle(); const previousOwner = student.id, previousWorkspace = workspaceId;
    const buffer = await choose('classresult'); if (!buffer) return null;
    const imported = await readSubmission(buffer);
    sameView(previousOwner, previousWorkspace);
    const learner = ownerFor(imported.session.workspace.id), installed = store.get(learner.id, imported.session.workspace.id);
    const versionChanged = installed && (installed.distribution.id !== imported.session.distribution.id || installed.distribution.contentHash !== imported.session.distribution.contentHash);
    const versionNotice = versionChanged
      ? `\n제출 버전 ${imported.session.distribution.metadata.contentVersion} → 현재 수업 버전 ${installed.distribution.metadata.contentVersion}\n현재 수업의 설정을 유지하며 코드를 이관합니다. 삭제된 문제는 보관하고 시작 코드 충돌은 표시합니다. 변경된 채점 기준은 재확인이 필요합니다.` : '';
    const confirmation = await dialog.showMessageBox({ type: 'warning', buttons: ['백업 후 복원', '취소'], defaultId: 1, cancelId: 1,
      message: '제출 파일에서 학습 기록을 복원할까요?', detail: `파일의 학생: ${imported.session.profile.className}반 ${imported.session.profile.number}번 ${imported.session.profile.name}\n수업: ${imported.session.workspace.title}${versionNotice}\n기존 작업은 복원 전에 백업합니다.` });
    if (confirmation.response !== 0) return null;
    sameView(previousOwner, previousWorkspace);
    const existing = store.get(learner.id, imported.session.workspace.id);
    imported.session.profile = learner;
    backup(true);
    const restored = restoreSubmission(existing, imported.session);
    store.replace(restored, 'result-restore'); remember(event); stopRuns(); student = learner; workspaceId = restored.workspace.id; watchProjects(); return display(restored);
  });
  ipcMain.handle('student:history', () => { const current = requireSession(); return store.history(current.profile.id, current.workspace.id); });
  ipcMain.handle('student:resolve-conflict', (_e, p) => {
    requireIdle(); const current = requireSession();
    const conflict = current.conflicts.find(c => c.fileId === p?.fileId); if (!conflict) throw new Error('충돌 항목이 없습니다.');
    store.snapshot(current, 'resolve-conflict');
    store.mutate(current.profile.id, current.workspace.id, session => {
      const file = session.workspace.lessons.flatMap(l => l.problems.flatMap(pr => pr.files)).find(f => f.id === p.fileId);
      if (p.useIncoming === true) {
        session.codes[file.id] = file.content;
        const progress = session.progress[conflict.problemId]; progress.currentPassed = false; progress.needsCheck = progress.everPassed;
      }
      session.archived.push({ conflict }); session.conflicts = session.conflicts.filter(c => c.fileId !== p.fileId);
    });
    return display(requireSession());
  });
  ipcMain.handle('student:undo-restore', async (_e, p) => {
    requireIdle(); const current = requireSession(), previous = store.snapshotSession(p?.id, current.profile.id, current.workspace.id);
    const decision = await dialog.showMessageBox({ type: 'question', buttons: ['복원', '취소'], defaultId: 1, cancelId: 1, message: '선택한 이전 작업으로 복원할까요? 현재 작업도 백업됩니다.' });
    if (decision.response !== 0) return null;
    for (const [id, progress] of Object.entries(previous.progress)) progress.bonusUsed ||= current.progress[id]?.bonusUsed === true;
    backup(true); store.replace(previous, 'undo-restore'); return display(previous);
  });
  return { close() { watcher.clear(); stopRuns(); execution?.abort(); store.close(); }, syncProject, runs };
}
module.exports = { registerLearningHandlers };
