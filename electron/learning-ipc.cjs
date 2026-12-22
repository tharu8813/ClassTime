'use strict';
// The student app. One .classtime file is open at a time (docs/FILE_FORMAT.md): the decrypted data lives in a
// StudentDocument (core/student-files.cjs) that writes itself back to the same file, encrypted, after changes.
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const classtimeFile = require('../core/classtime-file.cjs');
const { createStudentFiles, TIMELINE_MERGE_MS } = require('../core/student-files.cjs');
const { createStudentItem, changeSourceFile, reopenProblem, keepCharges, locate, sources, solutionFiles, updateCodes, beginAttempt, finishAttempt, feedback, updateSession, availability, checkMode, applyProjectScan } = require('../core/learning.cjs');
const { collectProject, splitScan, gradingFiles, layout, projectPathOf } = require('../core/external-ide/project-sync.cjs');
const { judgeExternal, isInteractiveFrameworkConsole, runFrameworkConsole } = require('../core/external-ide/judge.cjs');
const { createProjectWatcher } = require('./project-watch.cjs');
const { registerRunHandlers } = require('./run-ipc.cjs');
const { readDistribution, LIMITS, sha } = require('../core/package-engine.cjs');
const { noLocalCheck } = require('../core/assessment-policy.cjs');
const { migrateLesson, isInternalSwing } = require('../core/workspace.cjs');
const { isQuiz, problemFiles, parseAnswer } = require('../core/quiz.cjs');
const { supportsGrading } = require('../core/runtime/judge.cjs');
const { executeLearningProblem } = require('../core/runtime/problem-execution.cjs');
const { createSubmission, readSubmission, restoreSubmission } = require('../core/submission.cjs');
const { writeAtomic } = require('../core/atomic-file.cjs');
const { readRegularFile, projectPath } = require('../core/file-security.cjs');

const safeName = text => String(text).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80) || 'ClassTime';
const sameFile = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const sourceExtension = /\.(?:java|cs)$/i;
// The suggested .classresult name. An online lecture's file has only the account name ('-' for grade, class and
// number, electron/cloud/enrollment/service.cjs): those placeholders must not end up in the file name.
const placeholder = value => !value || value === '-';
function submissionTitle(profile, workspaceTitle) {
  const place = [placeholder(profile.grade) ? '' : `${profile.grade}학년`, placeholder(profile.className) ? '' : `${profile.className}반`,
    placeholder(profile.number) ? '' : `${profile.number}번`].filter(Boolean);
  return safeName(`${[...place, profile.name].join(' ')}_${workspaceTitle}`);
}

function projectTimelineSources(session, { lesson, problem }) {
  const project = session.projects?.[problem.id];
  const { teacherPath } = layout(session.workspace, lesson, problem);
  const missing = new Set(project?.missing?.map(file => file.toLowerCase()));
  return new Map([
    ...sources(session, problem).filter(file => !missing.has(teacherPath(file).toLowerCase())),
    ...(project?.files || []).filter(file => sourceExtension.test(file.path))
  ].map(file => [file.path, file.content.replace(/\r\n?/g, '\n')]));
}

/**
 * A lesson file from the teacher: a fresh .classtime, or (read only, converted on open) an older student
 * .classworkspace distribution or JSON lesson. Returns { workspace, distribution, recoveryKey }.
 */
async function readLesson(buffer) {
  if (classtimeFile.isClassTimeFile(buffer)) {
    const parsed = classtimeFile.parse(buffer);
    if (parsed.header.state !== 'fresh') throw new Error('이미 학생 정보가 설정된 학습 파일입니다. 처음 화면에서 [수업 파일 열기]로 여세요.');
    return { ...classtimeFile.readFresh(parsed), legacy: false };
  }
  if (buffer.subarray(0, 16).toString('ascii') === 'SQLite format 3\0') {
    throw new Error('이 파일은 선생님의 작업 원본(.classworkspace)입니다. 선생님이 [학생용 수업 파일 만들기]로 만든 .classtime 파일을 열어 주세요.');
  }
  if (buffer[0] === 31 && buffer[1] === 139) {
    try { return { ...(await readDistribution(buffer)), recoveryKey: null, legacy: true }; }
    catch (error) {
      if (await readSubmission(buffer).then(() => true, () => false)) {
        throw new Error('선생님께 보내는 제출 파일(.classresult)입니다. 문제를 풀려면 수업 파일(.classtime)을 선택하세요.');
      }
      throw error;
    }
  }
  const json = buffer.toString('utf8').replace(/^﻿/, '');
  try { JSON.parse(json); } catch { throw new Error('수업 파일이 아니거나 손상된 파일입니다. 선생님께 받은 .classtime 파일을 다시 선택하세요.'); }
  const workspace = migrateLesson(json);
  for (const l of workspace.lessons) for (const p of l.problems) p.teacherNotes = '';
  const digest = sha(JSON.stringify(workspace));
  return { workspace, distribution: { id: `legacy-${digest}`, contentHash: digest, metadata: { workspaceId: workspace.id, contentVersion: 1 } }, recoveryKey: null, legacy: true };
}

function registerLearningHandlers(ipcMain, dialog, userData, getToolchains = () => ({}), externalIde = null, db = null, { keyring = null, kdf, documents = userData, shell = null } = {}) {
  const files = createStudentFiles({ userData, keyring, ...(kdf ? { kdf } : {}) });
  let doc = null, execution = null, submitting = false, resetting = false, sender = null, syncing = Promise.resolve(), launchPath = null;
  let ideEdit = null, approvedUpdate = null;
  // Paths the renderer may open: chosen in a dialog, passed on the command line, or in the recent list.
  const allowed = new Set();
  const allow = filename => { allowed.add(path.resolve(filename).toLowerCase()); return path.resolve(filename); };
  const checkPath = filename => {
    if (typeof filename !== 'string' || !filename) throw new Error('파일을 선택하세요.');
    if (!allowed.has(path.resolve(filename).toLowerCase()) && !files.recent().some(e => sameFile(e.path, filename))) throw new Error('먼저 [수업 파일 열기]로 파일을 선택하세요.');
    return path.resolve(filename);
  };
  const requireDoc = () => { if (!doc) throw new Error('수업 파일을 먼저 열어 주세요.'); return doc; };
  const requireSession = () => { const d = requireDoc(); return d.get(d.profile.id, d.workspaceId); };
  const requireIdle = () => {
    if (ideEdit) throw new Error('IDE에서 작업을 저장하고 IDE를 종료한 뒤 계속하세요.');
    if (execution) throw new Error('실행을 중지한 후 전환하세요.');
  };
  const sameView = previous => { requireIdle(); if (doc !== previous) throw new Error('열린 수업 파일이 바뀌었습니다. 다시 시도하세요.'); };
  const notify = (channel, payload) => { if (sender && !sender.isDestroyed?.()) sender.send(channel, payload); };
  const remember = event => { if (event?.sender) sender = event.sender; };
  const display = session => {
    const copy = structuredClone(session);
    for (const lesson of copy.workspace.lessons) for (const problem of lesson.problems) {
      const policy = locate(copy, problem.id).settings;
      for (const attempt of copy.progress[problem.id].attempts) if (attempt.result) attempt.result = feedback(attempt.result, policy.feedback);
    }
    return copy;
  };
  const info = () => doc && { path: doc.filename, title: doc.data.session.workspace.title, profile: doc.profile,
    remembered: files.isRemembered(doc), canRemember: files.canRemember(), canRecover: !!doc.header.student.recovery };
  const accountOnly = profile => profile.grade === '-' && profile.className === '-' && profile.number === '-';
  const opened = () => ({ session: display(requireSession()), file: info() });

  // ---- C5: Eclipse / Visual Studio project folders ------------------------------------------
  // The folder is the source of truth: a watcher (and every check / submit) reads it back into the
  // session — teacher files into codes, everything else into session.projects[problemId].
  const owner = profile => `${profile.className}반 ${profile.number}번 ${profile.name}`;
  const projectContext = (session, item) => ({ owner: owner(session.profile), workspace: session.workspace, lesson: item.lesson, problem: item.problem });
  const placeOf = (session, item) => externalIde?.locate?.(projectContext(session, item));
  const projectSummary = snapshot => snapshot ? { files: snapshot.files.length, missing: snapshot.missing || [], skipped: snapshot.skipped || [], syncedAt: snapshot.syncedAt || null } : null;
  const watcher = createProjectWatcher({ onChange: problemId => syncProject(problemId, { notify: true }) });
  async function syncProjectNow(target, problemId, finishing) {
    if (doc !== target) throw new Error('열린 수업 파일이 바뀌었습니다.');
    const current = requireSession(), item = locate(current, problemId);
    if (!item.problem.externalIde?.enabled) throw new Error('외부 IDE로 푸는 문제가 아닙니다.');
    const place = placeOf(current, item);
    const base = { problemId, root: place?.root || null, exists: !!place?.ready, changed: false, warnings: [] };
    const previous = current.projects?.[problemId];
    if (!place?.ready || !item.progress.unlocked) {
      if (finishing) throw new Error('마지막으로 읽을 프로젝트 폴더를 찾지 못했습니다.');
      return { ...base, cleaned: !!previous?.folderRemoved && !place?.exists, project: projectSummary(previous) };
    }
    const scan = await collectProject(place.root);
    if (doc !== target || !placeOf(current, item)?.ready) throw new Error('프로젝트 폴더가 읽는 동안 바뀌었습니다.');
    if (finishing && !scan.files.length) throw new Error('저장할 프로젝트 파일을 읽지 못했습니다.');
    const latest = requireSession(), fresh = locate(latest, problemId);
    const split = splitScan({ workspace: latest.workspace, lesson: fresh.lesson, problem: fresh.problem, current: sources(latest, fresh.problem), scan });
    const latestProject = latest.projects?.[problemId];
    const relevantChange = Object.keys(split.codes).length || !latestProject || latestProject.folderRemoved ||
      !isDeepStrictEqual(split.snapshot, { files: latestProject.files, missing: latestProject.missing, skipped: latestProject.skipped });
    const canRemove = finishing && split.canRemove && !(place.language === 'csharp' && fsSync.existsSync(path.join(place.root, 'packages')));
    let changed = false, saved = latest;
    if (finishing || relevantChange) saved = target.mutate(current.profile.id, current.workspace.id, session => {
      changed = applyProjectScan(session, problemId, split);
      if (canRemove) session.projects[problemId].folderRemoved = true;
    });
    if (relevantChange) {
      const before = projectTimelineSources(latest, fresh), after = projectTimelineSources(saved, fresh);
      for (const title of new Set([...before.keys(), ...after.keys()])) {
        if (before.get(title) === after.get(title)) continue;
        target.addTimeline(current.profile.id, current.workspace.id, problemId,
          { kind: 'code', title, beforeText: before.get(title) ?? '', text: after.get(title) ?? '' });
      }
    }
    let cleaned = false;
    if (finishing) {
      const written = await target.flush();
      if (written.recovery || target.failed || target.dirty) throw new Error('학습 파일에 최종 저장하지 못했습니다. 임시 프로젝트 폴더를 보관했습니다.');
      if (canRemove) {
        if (ideEdit !== finishing || doc !== target) return base;
        if (!isDeepStrictEqual(scan, await collectProject(place.root)) || !await finishing.isClosed()) {
          throw new Error('프로젝트 상태가 다시 바뀌어 임시 폴더를 보관했습니다.');
        }
        if (ideEdit !== finishing || doc !== target) return base;
        watcher.unwatch(problemId);
        await externalIde.removeProject(projectContext(latest, fresh), place.root);
        cleaned = true;
      } else split.warnings.push(`학습 파일에 담을 수 없는 변경이나 로컬 패키지가 있어 프로젝트 폴더를 보관했습니다. ${place.root}`);
    }
    const edit = ideEdit?.problemId === problemId ? ideEdit : null;
    if (edit) edit.lastScan = Date.now();
    const live = edit && !finishing && !isDeepStrictEqual(edit.files, scan.files) ? scan.files : undefined;
    if (live) edit.files = live;
    return { ...base, exists: !cleaned, cleaned, changed, warnings: split.warnings, project: projectSummary(saved.projects[problemId]),
      ...(live ? { live } : {}),
      progress: { currentPassed: saved.progress[problemId].currentPassed, needsCheck: saved.progress[problemId].needsCheck },
      availability: availability(saved, problemId) };
  }
  function syncProject(problemId, { notify: send = false, finishing = null } = {}) {
    const target = requireDoc();
    const notice = payload => { if (send && target === doc) notify('student:project-sync', payload); };
    const run = syncing.catch(() => {}).then(() => syncProjectNow(target, problemId, finishing));
    syncing = run.then(result => { notice(result); return result; }, error => { notice({ problemId, error: error.message }); throw error; });
    return syncing;
  }
  function followEditor(edit) {
    const tick = async () => {
      if (ideEdit !== edit) return;
      let closed;
      try { closed = await edit.isClosed(); }
      catch { notify('student:project-sync', { problemId: edit.problemId, waitingForExit: true }); }
      if (ideEdit !== edit) return;
      if (closed) {
        notify('student:project-sync', { problemId: edit.problemId, finalizing: true });
        let result;
        try { result = await syncProject(edit.problemId, { finishing: edit }); }
        catch (error) { result = { problemId: edit.problemId, error: error.message }; }
        if (ideEdit !== edit) return;
        ideEdit = null;
        if (!result.cleaned) watcher.watch(edit.problemId, edit.root);
        notify('student:project-sync', { ...result, finished: true, root: edit.root });
        return;
      }
      // A periodic scan covers missed events and folders for which fs.watch could not start.
      if (Date.now() - edit.lastScan >= 5000) {
        edit.lastScan = Date.now();
        await syncProject(edit.problemId, { notify: true }).catch(() => {});
      }
      if (ideEdit === edit) edit.timer = setTimeout(tick, 1500).unref();
    };
    edit.timer = setTimeout(tick, 1500).unref();
  }
  /** Watch every project folder of the open lesson and catch up on changes made while ClassTime was closed. */
  function watchProjects() {
    watcher.clear();
    if (!externalIde?.locate || !doc) return;
    const session = requireSession();
    for (const lesson of session.workspace.lessons) for (const problem of lesson.problems) {
      if (!problem.externalIde?.enabled || !session.progress[problem.id]?.unlocked) continue;
      const place = placeOf(session, { lesson, problem });
      if (place?.ready) {
        watcher.watch(problem.id, place.root);
        syncProject(problem.id, { notify: true }).catch(() => {});
      }
    }
  }
  /** ClassTime-editor changes of teacher files go back to the project folder (when the teacher allows editing here). */
  async function writeBack(session, changedIds) {
    const warnings = [];
    for (const lesson of session.workspace.lessons) for (const problem of lesson.problems) {
      if (!problem.externalIde?.enabled || !problem.externalIde.editInClassTime) continue;
      const changed = problem.files.filter(file => changedIds.has(file.id)); if (!changed.length) continue;
      const place = placeOf(session, { lesson, problem }); if (!place?.ready) continue;
      const { kind, name } = layout(session.workspace, lesson, problem);
      for (const file of changed) {
        const target = path.resolve(place.root, ...projectPathOf(kind, name, file.path).split('/'));
        if (!target.startsWith(path.resolve(place.root) + path.sep)) continue;
        const text = session.codes[file.id] ?? file.content;
        // Visual Studio keeps C# sources as UTF-8 with BOM and CRLF.
        const data = kind === 'visualstudio' && /\.(cs|resx|config|settings)$/i.test(file.path) ? '﻿' + text.replace(/^﻿/, '').replace(/\r?\n/g, '\r\n') : text;
        try { await writeAtomic(await projectPath(place.root, projectPathOf(kind, name, file.path)), data); }
        catch (error) { warnings.push(`${file.path}을(를) 프로젝트 폴더에 쓰지 못했습니다: ${error.message}`); }
      }
    }
    return warnings;
  }
  /** Put the session's sources back into an open Eclipse / Visual Studio folder (restore has no other copy). */
  async function writeProject(session) {
    const warnings = [];
    watcher.clear();
    try {
      for (const lesson of session.workspace.lessons) for (const problem of lesson.problems) {
        if (!problem.externalIde?.enabled) continue;
        const place = placeOf(session, { lesson, problem }); if (!place?.ready) continue;
        const root = path.resolve(place.root);
        const { kind, name } = layout(session.workspace, lesson, problem);
        const files = problem.files.map(file => [projectPathOf(kind, name, file.path), session.codes[file.id] ?? file.content]);
        for (const file of session.projects?.[problem.id]?.files || []) files.push([file.path, file.content]);
        for (const [rel, text] of files) {
          if (typeof rel !== 'string' || typeof text !== 'string') continue;
          const target = path.resolve(root, ...rel.split('/'));
          if (target !== root && !target.startsWith(root + path.sep)) continue;
          const data = kind === 'visualstudio' && /\.(cs|resx|config|settings)$/i.test(rel) ? `\uFEFF${text.replace(/^\uFEFF/, '').replace(/\r?\n/g, '\r\n')}` : text;
          try { await writeAtomic(await projectPath(root, rel), data); }
          catch (error) { warnings.push(`${rel}을(를) 프로젝트 폴더에 쓰지 못했습니다: ${error.message}`); }
        }
      }
    } finally { watchProjects(); }
    return warnings;
  }
  ipcMain.handle('student:project', async (event, p) => {
    remember(event);
    if (p?.op !== 'sync') throw new Error('알 수 없는 프로젝트 작업입니다.');
    return syncProject(String(p.problemId ?? ''));
  });
  // ---- R3: interactive run sessions (run:start / run:input / run:eof / run:stop) ----------------
  const runs = registerRunHandlers(ipcMain, { userData, getToolchains, liveDiagnostics: true,
    canStart: requireIdle,
    resolve: async ({ problemId }) => {
      const current = requireSession(), item = locate(current, problemId);
      if (!item.progress.unlocked) throw new Error('아직 열리지 않은 문제입니다.');
      if (item.problem.externalIde?.enabled && !isInteractiveFrameworkConsole(item.problem, item.settings.language)) throw new Error('이 문제는 외부 IDE(Eclipse·Visual Studio)에서 실행(F5)합니다.');
      if (current.missingLibraries?.length) throw new Error('필요한 JAR을 복구하려면 선생님이 준 수업 파일로 업데이트하세요.');
      if (isInteractiveFrameworkConsole(item.problem, item.settings.language)) {
        const synced = await syncProject(item.problem.id);
        const latest = requireSession(), fresh = locate(latest, item.problem.id), snapshot = latest.projects?.[item.problem.id];
        const checkedFiles = solutionFiles(latest, fresh.problem);
        const graded = gradingFiles({ workspace: latest.workspace, lesson: fresh.lesson, problem: fresh.problem,
          sources: checkedFiles.filter(f => !f.id.startsWith('project:')),
          snapshot: snapshot ? { files: checkedFiles.filter(f => f.id.startsWith('project:')).map(f => ({ path: f.path, content: f.content })), missing: snapshot.missing } : null });
        const definition = fresh.problem.externalIde.database;
        const database = db && ['mysql', 'mssql'].includes(definition?.engine) ? db.forProblem(definition) : null;
        return { owner: latest.profile.id, problemId: fresh.problem.id, language: fresh.settings.language, settings: fresh.settings,
          files: checkedFiles, externalRun: hooks => runFrameworkConsole({ workspace: latest.workspace, lesson: fresh.lesson, problem: fresh.problem,
            files: graded, settings: fresh.settings, db: database, toolchains: getToolchains(),
            tools: { packageRoots: synced.root ? [path.join(synced.root, 'packages')] : [] } }, hooks) };
      }
      return { owner: current.profile.id, problemId: item.problem.id, language: item.settings.language, settings: item.settings, gui: isInternalSwing(item.problem, item.settings.language),
        files: sources(current, item.problem).map(({ path: p, content }) => ({ path: p, content })),
        libraries: current.workspace.libraries.filter(l => item.problem.libraryIds.includes(l.id)) };
    } });
  const stopRuns = () => { runs.stopAll().catch(() => {}); };

  // ---- the open file ------------------------------------------------------------------------------
  async function closeDoc() {
    requireIdle();
    if (!doc) return;
    const closing = doc;
    await closing.close();
    if (doc === closing) { doc = null; watcher.clear(); stopRuns(); }
  }
  function attach(next, event) {
    doc = next; remember(event);
    next.onSaved = ({ at }) => notify('student:file-status', { saved: true, at });
    next.onError = error => notify('student:file-status', { saved: false, error: error.message, recovery: error.recovery || null });
    watchProjects();
    return opened();
  }
  async function chooseFile(filters, title) {
    const result = await dialog.showOpenDialog({ title, properties: ['openFile'], filters });
    if (result.canceled || !result.filePaths[0]) return null;
    const filename = result.filePaths[0];
    return { filename, buffer: await readRegularFile(filename, Math.max(LIMITS.compressed, classtimeFile.MAX_FILE_SIZE)) };
  }
  const LESSON_FILTERS = [{ name: 'ClassTime 수업 파일', extensions: ['classtime'] }, { name: '이전 버전 수업 파일', extensions: ['classworkspace', 'json'] }];
  /** An older lesson file becomes a .classtime next to it (the original is kept). */
  async function convertLegacy(filename, lesson) {
    const choice = await dialog.showSaveDialog({ title: '새 형식(.classtime)으로 저장',
      defaultPath: path.join(path.dirname(filename), `${safeName(lesson.workspace.title)}.classtime`),
      filters: [{ name: 'ClassTime 수업 파일', extensions: ['classtime'] }] });
    if (choice.canceled || !choice.filePath) return null;
    const target = choice.filePath.toLowerCase().endsWith('.classtime') ? choice.filePath : `${choice.filePath}.classtime`;
    if (sameFile(filename, target)) throw new Error('원본 수업 파일을 보존하려면 다른 이름으로 저장하세요.');
    if (fsSync.existsSync(target)) {
      const existing = await files.inspect(target).catch(() => null);
      if (existing?.state === 'locked') throw new Error('그 위치에는 이미 학생 정보가 설정된 학습 파일이 있습니다. 다른 이름으로 저장하세요.');
    }
    await writeAtomic(target, classtimeFile.encodeFresh(lesson));
    return target;
  }
  async function inspectSelectedLesson(filename, buffer) {
    if (!classtimeFile.isClassTimeFile(buffer)) {
      filename = await convertLegacy(filename, await readLesson(buffer));
      if (!filename) return null;
    }
    const lesson = await files.inspect(filename);
    allow(filename);
    return lesson;
  }
  ipcMain.handle('student:file', async (event, p) => {
    remember(event);
    if (resetting) throw new Error('진행 상황 초기화가 끝난 뒤 다시 시도하세요.');
    switch (p?.op) {
      case 'recent': return files.recent();
      // The file ClassTime was started with (double-click on a .classtime file), asked once by the start screen.
      case 'launch': {
        if (!launchPath || (p.path !== undefined && p.path !== launchPath)) return null;
        requireIdle();
        const filename = launchPath;
        launchPath = null;
        const buffer = await readRegularFile(filename, classtimeFile.MAX_FILE_SIZE);
        return inspectSelectedLesson(filename, buffer);
      }
      case 'info': return info();
      case 'choose': {
        requireIdle();
        const chosen = await chooseFile(LESSON_FILTERS); if (!chosen) return null;
        return inspectSelectedLesson(chosen.filename, chosen.buffer);
      }
      case 'inspect': return files.inspect(checkPath(p.path));
      case 'update-target': {
        approvedUpdate = null;
        const incoming = await files.inspect(checkPath(p.path));
        if (incoming.state !== 'fresh') return null;
        const current = doc?.workspaceId === incoming.workspaceId ? info() : null;
        const target = current || files.recent().find(entry => entry.exists && entry.state === 'locked' && entry.workspaceId === incoming.workspaceId);
        if (!target) return null;
        const existing = await files.inspect(target.path).catch(() => null);
        if (existing?.state !== 'locked' || existing.workspaceId !== incoming.workspaceId) return null;
        const { response } = await dialog.showMessageBox({ type: 'question', message: '이 PC에 같은 수업의 학습 파일이 있습니다. 이어서 할까요?',
          detail: `기존 학습 파일: ${existing.path}\n기존 수업 v${existing.contentVersion ?? '미상'} → 받은 수업 v${incoming.contentVersion ?? '미상'}\n\n· 기존 학습 이어가기: 코드와 진도를 그대로 두고 받은 수업을 적용합니다. 적용 전 상태는 [학습 기록]의 [복원 및 이관]에서 되돌릴 수 있습니다.\n· 새 학습 시작: 받은 파일로 처음부터 시작합니다. 다른 학생이면 이쪽을 고르세요.`,
          buttons: ['기존 학습 이어가기', '새 학습 시작', '취소'], defaultId: 0, cancelId: 2 });
        // Continuing already means applying this lesson to that file, so the import does not ask again.
        if (response === 0) approvedUpdate = { incoming: incoming.path, target: existing.path, contentVersion: incoming.contentVersion };
        return response === 0 ? { existing, current: !!current } : { canceled: response !== 1 };
      }
      case 'setup': {
        const filename = checkPath(p.path); await closeDoc();
        return attach(await files.setup(filename, { identity: p.identity, password: p.password, remember: p.remember === true }), event);
      }
      case 'login': {
        const filename = checkPath(p.path); await closeDoc();
        return attach(await files.login(filename, { name: p.name, password: p.password, remember: p.remember === true, useRecovery: p.useRecovery === true }), event);
      }
      case 'reset-progress': {
        const filename = checkPath(p.path);
        sameView(null);
        resetting = true;
        try {
          return await files.resetProgress(filename, p.studentId, async () => {
            const source = await chooseFile(LESSON_FILTERS.slice(0, 1), '선생님이 배포한 같은 버전의 .classtime 파일 선택');
            sameView(null);
            return source?.buffer;
          }, async (title, needsSource) => {
            const decision = await dialog.showMessageBox({ type: 'warning', buttons: ['초기화', '취소'], defaultId: 1, cancelId: 1,
              message: `「${title}」의 진행 상황을 초기화할까요?`,
              detail: '이 파일에 저장된 학생 정보, 코드, 진도, 학습 기록이 삭제됩니다. 초기화한 뒤에는 되돌릴 수 없으며, 학생 정보를 다시 설정해야 합니다.'
                + (needsSource ? '\n이전 형식의 파일은 선생님이 배포한 같은 버전의 .classtime 파일이 필요합니다.' : '') });
            sameView(null);
            return decision.response === 0;
          });
        } finally { resetting = false; }
      }
      case 'remembered': {
        const filename = checkPath(p.path); await closeDoc();
        const next = await files.openRemembered(filename, { useRecovery: p.useRecovery === true });
        return next ? attach(next, event) : null;
      }
      case 'close': await closeDoc(); return true;
      case 'forget': await files.forgetRecent(checkPath(p.path)); return files.recent();
      // An online lesson's password is random and known to nobody: dropping the saved login would lock the student out.
      case 'remember-login': if (p.remember !== true && accountOnly(requireDoc().profile)) throw new Error('온라인 강의는 로그인한 계정으로 열리므로 저장된 로그인을 지울 수 없습니다.');
        await files.rememberLogin(requireDoc(), p.remember === true); return info();
      case 'change-password': {
        requireIdle(); const target = requireDoc();
        await classtimeFile.unlockWithPassword(classtimeFile.parse(target.encode()), target.profile.name, p.current);
        const keep = files.isRemembered(target);
        await target.changePassword(p.next);
        if (keep) await files.rememberLogin(target, true);
        return info();
      }
      case 'save-copy': {
        const target = requireDoc();
        const choice = await dialog.showSaveDialog({ title: '학습 파일 사본 저장', defaultPath: target.filename.replace(/\.classtime$/i, ' (사본).classtime'),
          filters: [{ name: 'ClassTime 수업 파일', extensions: ['classtime'] }] });
        if (choice.canceled || !choice.filePath) return null;
        if (sameFile(choice.filePath, target.filename)) throw new Error('지금 열린 파일과 다른 위치를 고르세요.');
        return target.saveCopy(choice.filePath.toLowerCase().endsWith('.classtime') ? choice.filePath : `${choice.filePath}.classtime`);
      }
      case 'legacy-list': return legacySessions();
      case 'legacy-convert': { const next = await convertLegacySession(p); return next ? attach(next, event) : null; }
      default: throw new Error('알 수 없는 파일 작업입니다.');
    }
  });

  // ---- work saved by an older ClassTime (userData/learning.sqlite) -----------------------------
  // Read only: each lesson there can be carried into a new .classtime file once.
  const legacyDatabase = path.join(userData, 'learning.sqlite');
  function withLegacyStore(callback) {
    if (!fsSync.existsSync(legacyDatabase)) return null;
    const { LearningStore, validateLearningDatabase } = require('../core/learning-store.cjs');
    validateLearningDatabase(legacyDatabase);
    const store = new LearningStore(legacyDatabase);
    try { return callback(store); } finally { store.close(); }
  }
  function legacySessions() {
    return withLegacyStore(store => store.localWorkspaces().map(row => {
      const session = store.get(row.ownerId, row.id);
      return { ownerId: row.ownerId, id: row.id, title: row.title, updatedAt: row.updatedAt,
        profile: row.ownerId === 'local-learner' ? null : { name: session.profile.name, className: session.profile.className, number: session.profile.number } };
    })) || [];
  }
  async function convertLegacySession(p) {
    requireIdle();
    const found = withLegacyStore(store => {
      const session = store.get(String(p?.ownerId ?? ''), String(p?.id ?? ''));
      if (!session) return null;
      const timeline = [];
      for (const lesson of session.workspace.lessons) for (const problem of lesson.problems) {
        for (const entry of store.timeline(session.profile.id, session.workspace.id, problem.id)) { const { id, ...rest } = entry; timeline.push({ ...rest, problemId: problem.id }); }
      }
      timeline.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      return { session, timeline };
    });
    if (!found) throw new Error('이전 학습 기록을 찾지 못했습니다.');
    // Check the identity and password before asking where to save.
    classtimeFile.checkPassword(p.password);
    const choice = await dialog.showSaveDialog({ title: '이전 학습 기록을 .classtime 파일로 저장',
      defaultPath: path.join(documents, `${safeName(found.session.workspace.title)}.classtime`),
      filters: [{ name: 'ClassTime 수업 파일', extensions: ['classtime'] }] });
    if (choice.canceled || !choice.filePath) return null;
    const target = choice.filePath.toLowerCase().endsWith('.classtime') ? choice.filePath : `${choice.filePath}.classtime`;
    await closeDoc();
    await writeAtomic(target, classtimeFile.encodeFresh({ workspace: found.session.workspace, distribution: found.session.distribution }));
    allow(target);
    return files.setup(target, { identity: p.identity, password: p.password, remember: p.remember === true, adopt: found });
  }

  // ---- the lesson -------------------------------------------------------------------------------
  ipcMain.handle('student:current', event => { remember(event); return display(requireSession()); });
  // A newer version of the same lesson from the teacher (a fresh .classtime): keep the student's work.
  ipcMain.handle('student:import', async (event, payload) => {
    if (!payload?.path) return updateLesson(event);
    const filename = checkPath(payload.path);
    const previous = requireDoc();
    if (payload.targetPath && !sameFile(previous.filename, checkPath(payload.targetPath))) throw new Error('열린 학습 파일이 바뀌었습니다. 다시 시도하세요.');
    const buffer = await readRegularFile(filename, classtimeFile.MAX_FILE_SIZE);
    sameView(previous);
    const approved = approvedUpdate; approvedUpdate = null;
    return updateLesson(event, { buffer, approved: approved && sameFile(approved.incoming, filename) && sameFile(approved.target, previous.filename) ? approved : null });
  });
  async function updateLesson(event, dropped) {
    requireIdle(); const previous = requireDoc();
    const chosen = dropped || await chooseFile(LESSON_FILTERS); if (!chosen) return null;
    const incoming = await readLesson(chosen.buffer);
    sameView(previous);
    const existing = requireSession();
    if (incoming.workspace.id !== existing.workspace.id) throw new Error(`다른 수업의 파일입니다(${incoming.workspace.title}). 처음 화면에서 [수업 파일 열기]로 여세요.`);
    if (incoming.distribution.contentHash === existing.distribution.contentHash) return { ...opened(), unchanged: true };
    if (!incoming.legacy && incoming.distribution.metadata.contentVersion < existing.distribution.metadata.contentVersion) {
      throw new Error('현재 수업보다 이전 버전입니다. 선생님이 배포한 최신 파일을 선택하세요.');
    }
    const agreed = chosen.approved && chosen.approved.contentVersion === incoming.distribution.metadata.contentVersion;
    const decision = agreed ? { response: 0 } : await dialog.showMessageBox({ type: 'question', buttons: ['수업 적용', '취소'], defaultId: 1, cancelId: 1,
      message: '받은 수업을 적용할까요?', detail: `학습 파일: ${previous.filename}\n기존 v${existing.distribution.metadata.contentVersion} → 받은 수업 v${incoming.distribution.metadata.contentVersion}\n코드와 진도는 유지됩니다. 업데이트 전 상태는 [학습 기록]의 [복원 및 이관]에서 되돌릴 수 있습니다.` });
    if (decision.response !== 0) return null;
    sameView(previous);
    const session = updateSession(requireSession(), incoming.workspace, incoming.distribution);
    previous.replace(session, 'course-update'); remember(event); stopRuns(); watchProjects();
    return opened();
  }
  ipcMain.handle('student:save', async (_e, p) => {
    if (ideEdit && Object.keys(p?.codes || {}).length) throw new Error('IDE에서 편집하는 동안 ClassTime 편집기는 잠겨 있습니다.');
    const target = requireDoc(), current = requireSession();
    const changedIds = new Set(Object.entries(p?.codes && typeof p.codes === 'object' ? p.codes : {}).filter(([id, code]) => current.codes[id] !== code).map(([id]) => id));
    const saved = target.mutate(current.profile.id, current.workspace.id, session => {
      if (p?.selectedProblem) { const item = locate(session, p.selectedProblem); if (!item.progress.unlocked) throw new Error('잠긴 문제입니다.'); }
      updateCodes(session, p?.codes);
      if (changedIds.size) for (const lesson of session.workspace.lessons) {
        for (const problem of lesson.problems) for (const file of sources(session, problem)) {
          const beforeText = current.codes[file.id] ?? file.content;
          if (!changedIds.has(file.id) || beforeText === session.codes[file.id]) continue;
          const quiz = isQuiz(problem);
          target.addTimeline(session.profile.id, session.workspace.id, problem.id,
            { kind: 'code', title: quiz ? '답안' : file.path, text: session.codes[file.id], ...(quiz ? {} : { beforeText }) },
            { mergeWithinMs: quiz ? TIMELINE_MERGE_MS : 0 });
        }
      }
      // Ctrl+S (checkpoint): keep this version as its own step in the timeline.
      if (p?.checkpoint === true) {
        const problemId = p.selectedProblem || session.selectedProblem;
        if (problemId && session.workspace.lessons.some(l => l.problems.some(x => x.id === problemId))) target.sealTimeline(session.profile.id, session.workspace.id, problemId);
      }
      if (p?.selectedProblem) session.selectedProblem = p.selectedProblem;
    });
    let warning;
    // Ctrl+S writes the file now; autosaves are gathered by the document (core/student-files.cjs).
    if (p?.checkpoint === true) {
      const written = await target.flush();
      if (written.recovery) warning = '학습 파일에 저장하지 못해 복구 사본에 저장했습니다. 파일 위치(USB 등)를 확인하세요.';
    } else if (target.failed) warning = `학습 파일에 저장하지 못하고 있습니다: ${target.failed}`;
    if (changedIds.size) { const failed = await writeBack(saved, changedIds); if (failed.length) warning = [warning, ...failed].filter(Boolean).join('\n'); }
    return { session: display(saved), warning };
  });
  ipcMain.handle('student:source-file', async (_e, p) => {
    requireIdle();
    if (ideEdit || submitting || resetting) throw new Error('다른 작업이 진행 중입니다.');
    const target = requireDoc(), current = requireSession();
    const saved = target.mutate(current.profile.id, current.workspace.id, session => ['create-file', 'create-folder'].includes(p?.operation) ? createStudentItem(session, p.problemId, p.operation, p.parent, p.name, p.content) : changeSourceFile(session, p?.problemId, p?.fileId, p?.operation, p?.name));
    const written = await target.flush();
    return { session: display(saved), warning: written.recovery ? '복구 사본에 저장했습니다. 학습 파일 위치를 확인하세요.' : undefined };
  });
  ipcMain.handle('student:reopen-problem', async (_e, p) => {
    requireIdle();
    const target = requireDoc(), current = requireSession(), item = locate(current, p?.problemId);
    if (p?.reset !== true && p?.reset !== false) throw new Error('잘못된 초기화 요청입니다.');
    if (submitting || resetting) throw new Error('다른 저장 작업이 진행 중입니다.');
    // Never silently delete an external project folder; its watcher could restore stale files.
    if (p.reset && item.problem.externalIde?.enabled && placeOf(current, item)?.ready)
      throw new Error('외부 IDE 프로젝트 폴더가 남아 있습니다. 작업을 백업하고 폴더를 정리한 뒤 다시 시도하세요.');
    resetting = true;
    try {
      await runs.stopAll();
      sameView(target);
      target.snapshot(requireSession(), 'problem-reset');
      const saved = target.mutate(current.profile.id, current.workspace.id, session => reopenProblem(session, p.problemId, p.reset));
      target.sealTimeline(current.profile.id, current.workspace.id, p.problemId);
      target.addTimeline(current.profile.id, current.workspace.id, p.problemId,
        { kind: 'code', title: p.reset ? '문제 초기화' : '정답 처리 해제', text: p.reset ? '교사의 시작 코드로 복원했습니다.' : '현재 코드를 유지하고 다시 풀이합니다.' });
      const written = await target.flush();
      return { session: display(saved), warning: written.recovery ? '복구 사본에 저장했습니다. 학습 파일 위치를 확인하세요.' : undefined };
    } finally { resetting = false; }
  });
  ipcMain.handle('student:timeline', (_e, p) => {
    const target = requireDoc(), current = requireSession(), item = locate(current, p?.problemId);
    if (!item.progress.unlocked) throw new Error('잠긴 문제입니다.');
    return target.timeline(current.profile.id, current.workspace.id, item.problem.id);
  });
  ipcMain.handle('student:timeline-record', (_e, p) => {
    if (!doc) return false;
    const current = requireSession();
    if (p?.workspaceId !== current.workspace.id || !['run', 'check', 'practice'].includes(p.kind)) return false;
    const item = locate(current, p.problemId);
    if (!item.progress.unlocked) return false;
    doc.addTimeline(current.profile.id, current.workspace.id, item.problem.id,
      { kind: p.kind, title: String(p.title || '').slice(0, 160), text: String(p.text || '').slice(-16_000) });
    return true;
  });
  ipcMain.handle('student:import-legacy-progress', async () => {
    requireIdle(); const target = requireDoc(), current = requireSession();
    const chosen = await chooseFile([{ name: 'ClassTime 이전 진도', extensions: ['classprogress'] }]); if (!chosen) return null;
    const imported = require('../core/legacy-progress.cjs').readLegacyProgress(chosen.buffer.toString('utf8'), current);
    const decision = await dialog.showMessageBox({ type: 'warning', buttons: ['코드 가져오기', '취소'], defaultId: 1, cancelId: 1,
      message: '이전 진도 파일의 코드를 가져올까요?',
      detail: `기존 이름: ${imported.studentName}\n수업: ${current.workspace.title}\n코드만 복사하며 정답 상태·확인 횟수는 만들지 않습니다. 원본 파일은 그대로 둡니다.` });
    if (decision.response !== 0) return null;
    sameView(target); const latest = requireSession();
    const checked = require('../core/legacy-progress.cjs').readLegacyProgress(chosen.buffer.toString('utf8'), latest);
    target.snapshot(latest, 'legacy-progress-import');
    return display(target.mutate(latest.profile.id, latest.workspace.id, session => { updateCodes(session, checked.codes); }));
  });
  async function execute(payload, checking) {
    requireIdle();
    const target = requireDoc(), current = requireSession(), item = locate(current, payload?.problemId);
    if (!item.progress.unlocked) throw new Error('아직 열리지 않은 문제입니다.');
    if (checking && noLocalCheck(item.problem)) throw new Error('추후 채점 또는 평가 문제입니다. 소스 코드를 제출하세요.');
    if (item.problem.type !== 'theory' && current.missingLibraries?.length) throw new Error('필요한 JAR을 복구하려면 선생님이 준 수업 파일로 업데이트하세요.');
    if (item.problem.externalIde?.enabled) {
      return checkExternal(item, checking, payload.input);
    }
    // 객관식·빈칸·단답형 (core/quiz.cjs): no runtime, graded right away with the .classtime's sealed answer key.
    const quiz = isQuiz(item.problem);
    if (quiz && !checking) throw new Error('객관식·빈칸·단답형 문제는 실행하지 않습니다. [정답 확인]을 누르세요.');
    if (!quiz && !supportsGrading(item.settings.language)) throw new Error('이 언어는 아직 실행할 수 없습니다.');
    if (checking && !quiz && !item.problem.tests.length) throw new Error('채점 테스트가 없습니다. 교사에게 수업을 확인해 달라고 요청하세요.');
    const controller = new AbortController(); execution = controller;
    let attempt;
    try {
      await runs.stopAll();
      if (checking && checkMode(current, item.problem.id) === 'official') {
        attempt = target.mutate(current.profile.id, current.workspace.id, session => beginAttempt(session, item.problem.id));
      }
      const result = await executeLearningProblem({ workspace: current.workspace, problem: item.problem,
        files: attempt?.files || sources(current, item.problem), settings: item.settings,
        toolchains: getToolchains(), signal: controller.signal, checking, input: payload.input });
      if (!checking) return { result };
      if (!attempt) return { result: feedback(result, item.settings.feedback), practice: true, availability: availability(requireSession(), item.problem.id) };
      target.mutate(current.profile.id, current.workspace.id, session => finishAttempt(session, item.problem.id, attempt.id, result));
      // A check result is written to the file right away.
      const written = await target.flush().catch(error => ({ error }));
      const session = target.get(current.profile.id, current.workspace.id);
      const warning = written.error ? `정답 확인 결과를 학습 파일에 저장하지 못했습니다: ${written.error.message}` : written.recovery ? '정답 확인 결과를 복구 사본에 저장했습니다. 학습 파일 위치를 확인하세요.' : undefined;
      return { result: feedback(result, item.settings.feedback), session: display(session), availability: availability(session, item.problem.id), warning };
    } finally { execution = null; }
  }
  // [정답 확인] for an external-IDE problem: read the project folder, then build and run it exactly
  // as the teacher's re-grade will (core/external-ide/judge.cjs).
  async function checkExternal(item, checking = true, input = '') {
    if (checking && !item.problem.tests.length) throw new Error('채점 테스트가 없습니다. 교사에게 수업을 확인해 달라고 요청하세요.');
    const target = requireDoc(), controller = new AbortController(); execution = controller;
    let place = null, syncWarning;
    try {
      await runs.stopAll();
      try { const synced = await syncProject(item.problem.id); place = synced.exists ? synced : null; }
      catch (error) { syncWarning = `프로젝트 폴더를 읽지 못해 마지막으로 저장한 내용으로 채점했습니다: ${error.message}`; }
      const session = requireSession();
      const attempt = checking && checkMode(session, item.problem.id) === 'official'
        ? target.mutate(session.profile.id, session.workspace.id, s => beginAttempt(s, item.problem.id)) : null;
      const latest = requireSession(), fresh = locate(latest, item.problem.id), snapshot = latest.projects?.[item.problem.id];
      const checkedFiles = attempt?.files || solutionFiles(latest, fresh.problem);
      const teacherFiles = checkedFiles.filter(f => !f.id.startsWith('project:'));
      const graded = gradingFiles({ workspace: latest.workspace, lesson: fresh.lesson, problem: fresh.problem, sources: teacherFiles,
        snapshot: snapshot ? { files: checkedFiles.filter(f => f.id.startsWith('project:')).map(f => ({ path: f.path, content: f.content })), missing: snapshot.missing } : null });
      let result;
      try {
        const definition = fresh.problem.externalIde.database;
        const database = db && ['mysql', 'mssql'].includes(definition?.engine) ? db.forProblem(definition) : null;
        result = await judgeExternal({ workspace: latest.workspace, lesson: fresh.lesson, problem: fresh.problem, files: graded, settings: fresh.settings, db: database,
          tests: checking ? fresh.problem.tests : [{ id: 'manual-run', type: 'console', input: String(input ?? ''), expectedOutput: '', compareOutput: false, weight: 1, required: true }], toolchains: getToolchains(), signal: controller.signal,
          tools: { manualRun: !checking, visible: !checking && (fresh.settings.language === 'csharp' ? fresh.problem.externalIde.csharp?.projectType !== 'console' : fresh.problem.externalIde.java?.projectType === 'swing'), packageRoots: place?.root ? [path.join(place.root, 'packages')] : [] } });
      } catch (error) { result = { passed: false, score: null, infrastructure: true, details: [], error: error.message }; }
      if (!checking) return { result: result.details?.[0] || { exitCode: -1, error: result.error || '실행 결과가 없습니다.' }, warning: syncWarning };
      if (!attempt) return { result: feedback(result, fresh.settings.feedback), practice: true, availability: availability(latest, item.problem.id), warning: syncWarning };
      target.mutate(session.profile.id, session.workspace.id, s => finishAttempt(s, item.problem.id, attempt.id, result));
      const written = await target.flush().catch(error => ({ error }));
      const saved = target.get(session.profile.id, session.workspace.id);
      const warning = [syncWarning, written.error && `정답 확인 결과를 학습 파일에 저장하지 못했습니다: ${written.error.message}`].filter(Boolean).join('\n') || undefined;
      return { result: feedback(result, fresh.settings.feedback), session: display(saved), availability: availability(saved, item.problem.id), warning };
    } finally { execution = null; }
  }
  // Create (first time) and open the problem's Eclipse / Visual Studio project.
  ipcMain.handle('student:external-ide', async (event, p) => {
    remember(event);
    if (!externalIde) throw new Error('외부 IDE 연동을 사용할 수 없습니다.');
    requireIdle();
    if (submitting) throw new Error('제출 파일을 저장한 뒤 IDE를 여세요.');
    const current = requireSession(), item = locate(current, p?.problemId);
    if (!item.progress.unlocked) throw new Error('아직 열리지 않은 문제입니다.');
    const edit = { problemId: item.problem.id, lastScan: Date.now() };
    ideEdit = edit;
    try {
      await runs.stopAll();
      const { isClosed, ...result } = await externalIde.open({ ...projectContext(current, item), sources: sources(current, item.problem),
        snapshot: current.projects?.[edit.problemId], trackExit: true, notify: payload => notify('externalide:import', payload) });
      if (ideEdit !== edit) return result;
      if (externalIde.locate) {
        watcher.watch(edit.problemId, result.root);
        syncProject(edit.problemId, { notify: true }).catch(() => {});
      }
      if (isClosed) {
        Object.assign(edit, { isClosed, root: result.root });
        followEditor(edit);
      } else ideEdit = null;
      return { ...result, editing: !!isClosed };
    } catch (error) {
      if (ideEdit === edit) ideEdit = null;
      throw error;
    }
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
  // The submission is made from the open file: the student is the file's owner and the file's key signs it.
  ipcMain.handle('student:submit', async (_event, payload) => {
    requireIdle();
    if (submitting) throw new Error('제출 파일을 저장하는 중입니다.');
    const target = requireDoc(), opening = requireSession();
    if (payload?.workspaceId && payload.workspaceId !== opening.workspace.id) throw new Error('열린 수업 파일이 바뀌었습니다. 다시 시도하세요.');
    submitting = true;
    try {
      const { profile } = target;
      const title = submissionTitle(profile, opening.workspace.title);
      const choice = await dialog.showSaveDialog({ defaultPath: path.join(path.dirname(target.filename), `${title}_제출.classresult`), filters: [{ name: 'ClassTime 제출 파일', extensions: ['classresult'] }] });
      if (choice.canceled || !choice.filePath) return null;
      sameView(target);
      // Capture external editor changes after the file picker returns.
      const warnings = [];
      for (const id of Object.keys(opening.progress)) {
        sameView(target);
        const item = locate(requireSession(), id);
        if (!item.problem.externalIde?.enabled || !item.progress.unlocked) continue;
        const synced = await syncProject(id);
        if (!synced.exists && synced.project && !synced.cleaned) throw new Error(`「${item.problem.title}」의 프로젝트 폴더를 열 수 없습니다. 위치를 확인한 뒤 다시 제출하세요.`);
        warnings.push(...synced.warnings);
        if (synced.project?.skipped.length) {
          const names = synced.project.skipped.slice(0, 5).map(entry => entry.path).join(', ');
          warnings.push(`「${item.problem.title}」의 제출에서 제외된 파일: ${names}${synced.project.skipped.length > 5 ? ' 등' : ''}`);
        }
      }
      sameView(target);
      const written = await target.flush();
      if (written.recovery) warnings.push('학습 파일의 최신 작업은 이 PC의 복구 사본에 저장했습니다.');
      const signer = { id: profile.id, publicKey: target.header.student.publicKey, sign: fields => classtimeFile.sign(target.data, fields) };
      const encoded = await createSubmission(requireSession(), signer);
      const file = choice.filePath.toLowerCase().endsWith('.classresult') ? choice.filePath : choice.filePath + '.classresult';
      await writeAtomic(file, encoded.buffer);
      await require('./native-dialogs.cjs').showSavedFile(dialog, shell, file, '제출 파일을 만들었습니다',
        ['이 파일(.classresult)을 선생님께 보내면 제출이 완료됩니다.', ...warnings].join('\n'));
      return { id: encoded.manifest.id, path: file };
    } finally { submitting = false; }
  });
  // Restore the open file's work from one of its own submissions (e.g. after a broken PC).
  ipcMain.handle('student:restore', async event => {
    requireIdle(); const target = requireDoc();
    const chosen = await chooseFile([{ name: 'ClassTime 제출 파일', extensions: ['classresult'] }]); if (!chosen) return null;
    const imported = await readSubmission(chosen.buffer);
    sameView(target);
    const installed = requireSession();
    if (imported.session.workspace.id !== installed.workspace.id) throw new Error('지금 열린 수업의 제출 파일이 아닙니다.');
    if (imported.signer && imported.signer.id !== target.profile.id) throw new Error('다른 학생의 제출 파일은 복원할 수 없습니다.');
    const versionChanged = installed.distribution.id !== imported.session.distribution.id || installed.distribution.contentHash !== imported.session.distribution.contentHash;
    const versionNotice = versionChanged
      ? `\n제출 버전 ${imported.session.distribution.metadata.contentVersion} → 현재 수업 버전 ${installed.distribution.metadata.contentVersion}\n현재 수업의 설정을 유지하며 코드를 옮깁니다. 삭제된 문제는 보관하고 시작 코드 충돌은 표시합니다.` : '';
    const signerNotice = imported.signer ? '' : '\n이전 버전에서 만든 제출 파일이라 누가 만들었는지 확인할 수 없습니다.';
    const confirmation = await dialog.showMessageBox({ type: 'warning', buttons: ['복원', '취소'], defaultId: 1, cancelId: 1,
      message: '제출 파일의 코드와 진도로 되돌릴까요?', detail: `수업: ${imported.session.workspace.title}${versionNotice}${signerNotice}\n지금 상태는 [학습 기록]의 [복원 및 이관]에서 되돌릴 수 있습니다.` });
    if (confirmation.response !== 0) return null;
    sameView(target);
    const existing = requireSession();
    imported.session.profile = target.profile;
    const restored = keepCharges(existing, restoreSubmission(existing, imported.session));
    restored.profile = target.profile;
    target.replace(restored, 'result-restore'); remember(event); stopRuns();
    const warnings = await writeProject(restored);
    if (warnings.length) await dialog.showMessageBox({ type: 'warning', message: '프로젝트 폴더 일부는 되돌리지 못했습니다.', detail: warnings.join('\n'), buttons: ['확인'] });
    return opened();
  });
  ipcMain.handle('student:history', () => { const target = requireDoc(), current = requireSession(); return target.history(current.profile.id, current.workspace.id); });
  ipcMain.handle('student:resolve-conflict', (_e, p) => {
    requireIdle(); const target = requireDoc(), current = requireSession();
    const conflict = current.conflicts.find(c => c.fileId === p?.fileId); if (!conflict) throw new Error('충돌 항목이 없습니다.');
    target.snapshot(current, 'resolve-conflict');
    target.mutate(current.profile.id, current.workspace.id, session => {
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
    requireIdle(); const target = requireDoc(), current = requireSession(), previous = target.snapshotSession(p?.id, current.profile.id, current.workspace.id);
    const decision = await dialog.showMessageBox({ type: 'question', buttons: ['복원', '취소'], defaultId: 1, cancelId: 1, message: '선택한 이전 작업으로 되돌릴까요? 지금 상태도 작업 기록에 남습니다.' });
    if (decision.response !== 0) return null;
    sameView(target);
    keepCharges(current, previous);
    previous.profile = target.profile;
    target.replace(previous, 'undo-restore');
    const warnings = await writeProject(previous);
    if (warnings.length) await dialog.showMessageBox({ type: 'warning', message: '프로젝트 폴더 일부는 되돌리지 못했습니다.', detail: warnings.join('\n'), buttons: ['확인'] });
    return display(previous);
  });
  return {
    async dropLesson(event, filename) {
      requireIdle();
      if (doc && sameFile(doc.filename, filename)) return null;
      const previous = doc;
      const buffer = await readRegularFile(filename, classtimeFile.MAX_FILE_SIZE);
      sameView(previous);
      if (!classtimeFile.isClassTimeFile(buffer)) {
        filename = await convertLegacy(filename, await readLesson(buffer));
        if (!filename) return null;
      }
      const lesson = await files.inspect(filename);
      sameView(previous);
      allow(filename);
      return { lesson };
    },
    /** A .classtime file given on the command line or by double-click (file association). */
    openPath(filename) {
      if (typeof filename !== 'string' || !/\.classtime$/i.test(filename) || !fsSync.existsSync(filename)) return false;
      launchPath = allow(filename); notify('student:open-file', { path: launchPath }); return launchPath;
    },
    allow,
    /**
     * AI tutor (electron/ai-ipc.cjs): the problem as stored in the open .classtime, only when the teacher approved
     * AI questions for it (problem.aiHelp) and it is unlocked. Include the student's current work.
     */
    aiProblem(problemId) {
      if (!doc) return null;
      const current = requireSession(), item = locate(current, problemId);
      if (item.problem.aiHelp !== true) throw new Error('선생님이 이 문제에서는 AI 도우미를 허용하지 않았습니다.');
      if (!item.progress.unlocked) throw new Error('아직 열리지 않은 문제입니다.');
      const quiz = isQuiz(item.problem), currentFiles = sources(current, item.problem);
      return { workspaceId: current.workspace.id, lessonTitle: item.lesson.title, problem: structuredClone(item.problem), settings: item.settings,
        files: quiz ? [] : currentFiles.map(({ path: filePath, content, readOnly }) => ({ path: filePath, content, readOnly })),
        ...(quiz ? { answerValues: parseAnswer(currentFiles[0]?.content) } : {}) };
    },
    /** Whose AI accounts are in use: the open file's student profile (electron/ai-ipc.cjs), or null. */
    aiOwner() { return doc ? doc.profile.id : null; },
    recordAi(problemId, { title, text }) {
      if (!doc) return false;
      const current = requireSession(), item = locate(current, problemId);
      doc.addTimeline(current.profile.id, current.workspace.id, item.problem.id, { kind: 'ai', title: String(title).slice(0, 160), text: String(text).slice(-16_000) });
      return true;
    },
    async close() {
      const edit = ideEdit;
      ideEdit = null;
      clearTimeout(edit?.timer);
      watcher.clear(); stopRuns(); execution?.abort();
      const closing = doc;
      if (closing && edit?.root) await syncProject(edit.problemId).catch(() => {});
      doc = null;
      await closing?.close();
    },
    syncProject, runs, files,
    /** The open lesson document when it is this file, else null. The caller must not close it. */
    activeDocument: filename => (doc && sameFile(doc.filename, filename) ? doc : null)
  };
}
module.exports = { registerLearningHandlers, readLesson, submissionTitle };
