import { bindContextMenu, menuAction, buttonMenuAction, buttonMenuActions, copyMenuAction, textMenuActions, visibleText } from './shared/context-menu.mjs';
import { api, el, action, clear, shell, labeled, showError, toast, formatError, confirmAction, formatWhen } from './shared/dom.mjs';
import { svgIcon } from './shared/icons.mjs';
import { languageBar } from './shared/language-bar.mjs';
import { createCodeWorkbench } from './shared/code-workbench.mjs';
import { createIdeShell } from './shared/ide-shell.mjs';
import { readIdeSettings, applyIdeChrome, matchesShortcut } from './shared/ide-settings.mjs';
import { openAppSettings } from './shared/app-settings.mjs';
import { IDE_LABEL, renderExternalIdePanel, describeResult, showIdeEditing } from './shared/external-ide.mjs';
import { renderDbTools } from './shared/db-console.mjs';
import { createProblemRunApi, createRunConsole, renderDiagnosticsList } from './shared/run-console.mjs';
import { describeCheck } from './shared/check-result.mjs';
import { renderStudentCheck, renderCheckMessage } from './shared/student-check-view.mjs';
import { askSetup, askLogin, askOnlineUnlock, askChangePassword, askLegacyConvert, studentLabel } from './shared/student-auth.mjs';
import { renderStartModeTabs } from './shared/start-mode-tabs.mjs';
import { renderStudentTimeline } from './shared/student-timeline.mjs';
import { enableFileDrop } from './shared/file-drop.mjs';
import { isQuiz, QUIZ_LABEL, problemFormat, answerFileId, parseAnswer, answerContent, renderQuizSolver, renderQuizStatement, describeQuiz } from './shared/quiz.mjs';
import { problemListStatus, PROBLEM_STATUS_LABEL } from './shared/problem-list-status.mjs';
import { mountAppUpdateButton } from './shared/app-update.mjs';
import { mountCloudAccountButton, openCloudAccountDialog } from './shared/cloud-account.mjs';
import { mountNotificationButton } from './shared/notification-center.mjs';
import { watchCloudSession } from './shared/cloud-session-guard.mjs';
import { openLoginScreen } from './shared/login-screen.mjs';
import { createCloudEnrollmentClient, formatEnrollmentError } from './shared/cloud-enrollment-client.mjs';
import { renderOnlineEnrollmentSection, mountOnlineLessonSyncControl } from './shared/cloud-enrollment-ui.mjs';
import { createCloudLearningClient, formatLearningError } from './shared/cloud-learning-client.mjs';
import { createLiveGradeView, liveStatusText, LIVE_SYNC_NOTICE } from './shared/live-grade-ui.mjs';
import {
  mountCloudLearningControls,
  openMultiConflictResolveDialog,
  openOnlineSubmitDialog,
  openSubmissionHistoryDialog,
  openAnnouncementsDialog
} from './shared/cloud-learning-ui.mjs';
import { planCloudProgress } from './shared/cloud-progress-plan.mjs';
import { createAiTutor } from './shared/ai-tutor.mjs';
import { PROGRAM_DEFAULTS } from './shared/authoring-policy.mjs';
import { renderWorkflowSteps, openUsageGuide } from './shared/usage-guide.mjs';
import { createProjectTree, classSource, projectFilePermissions } from './shared/project-tree.mjs';
import { inferredForm, isCsharpGui } from '../core/gui-requirements.mjs';
import { studentSubmissionSummary, formatStudentSubmissionReview, studentSubmissionSavedNotice } from './shared/student-submission-summary.mjs';
import { skeletonText } from './shared/skeleton.mjs';

const studentRoots = new WeakMap();
const RUNTIME_LABEL = { java: 'Java', python: 'Python', csharp: '.NET SDK(C#)', c: 'GCC(C/C++)' };
const DIFFICULTY_LABEL = { beginner: '기초', intermediate: '중급', advanced: '고급' };
async function missingRuntimes(session) {
  let needed = session.distribution?.metadata?.requiredToolchains;
  if (!Array.isArray(needed) || !needed.length) {
    const set = new Set();
    for (const lesson of session.workspace.lessons) for (const problem of lesson.problems) {
      if (problem.externalIde?.enabled || isQuiz(problem)) continue;
      const language = problem.settings?.language || lesson.settings?.language || session.workspace.settings?.language || 'java';
      set.add(language === 'cpp' ? 'c' : language);
    }
    needed = [...set].map(language => ({ language, version: null }));
  }
  const overview = await api.invoke('toolchain:overview');
  return needed.filter(r => RUNTIME_LABEL[r.language] && !overview.languages.find(l => l.language === r.language)?.active)
    .map(r => ({ ...r, label: RUNTIME_LABEL[r.language] }));
}
const usesDatabase = problem => !!problem?.externalIde?.enabled && ['mysql', 'mssql'].includes(problem.externalIde.database?.engine) && !!problem.externalIde.database?.name;
export async function bootStudentWorkspace(monaco, root, beforeStart, javaLsp = null, csharpLsp = null) {
  if (studentRoots.has(root)) return studentRoots.get(root)();
  const appInfo = await api.invoke('app:info');
  const preview = appInfo?.preview === true;
  let session = null, file = null, selected = null, workbench = null, timer = null, ide = null;
  let tutor = null, tutorDiagnostics = [];
  let queue = Promise.resolve(), pending = {}, busy = false, closing = false, statusNode = null, stopProjectSync = null, runConsole = null;
  let savingOnClose = false;
  let timeline = null, stopLive = null, scheduleLive = null, lastSaved = null, quizCheck = null, refreshCheck = null;
  let homeMode = null;
  let stopHomeUpdates = null, stopHomeEnrollment = null, stopWorkspaceSync = null, activeCloudEnrollment = null, lastCloudAccount = null;
  let stopCloudLearningControls = null, cloudAutosaveTimer = null, cloudLearningState = { status: 'idle', pending: 0, draftRevision: null, conflictCount: 0 };
  const lastCloudSaveAt = new Map();
  let cloudViewGeneration = 0;
  let lastCloudConnectivity = null;
  let recoveryScan = null;
  const pendingConflicts = new Map(); // problemId -> { problemId, problemTitle, serverRevision, serverUpdatedAt, localSavedAt }
  let conflictDialogOpen = false;
  const cloudEditedProblems = new Set(); // problems edited while a progress check is in flight
  const CLOUD_AUTOSAVE_IDLE_MS = 20_000;
  const CLOUD_AUTOSAVE_MIN_INTERVAL_MS = 60_000;
  const enrollmentClient = preview ? null : createCloudEnrollmentClient(api);
  const learningClient = preview ? null : createCloudLearningClient(api);
  // 실시간 학습 현황: 교사 채점 결과(문제별 최신)와 접속 상태. 다른 문제를 풀고 있을 때는 목록만 갱신한다.
  const liveNoticeShown = new Set();
  const navButtons = new Map(); // problemId -> { button, deferredGrading, started }
  let liveResultHost = null, liveConnection = { connection: null, lastSyncedAt: null, otherSessionActive: false };
  function updateLiveStatus() {
    if (!ide || !activeCloudEnrollment) return;
    const text = liveStatusText(liveConnection);
    ide.setStatus('live', text || null, { side: 'right', title: `${text}\n${LIVE_SYNC_NOTICE}`, tone: liveConnection.connection === 'online' ? '' : 'warn' });
  }
  // 현재 문제의 결과만 결과 카드로 즉시 보여 준다(포커스·편집기·실행 상태는 건드리지 않음). 읽음은 문제별로 저장된다.
  const liveView = createLiveGradeView({
    getSelected: () => selected,
    getNav: id => navButtons.get(id),
    getResultHost: () => liveResultHost,
    acknowledge: (problemId, grade) => {
      if (!activeCloudEnrollment || !learningClient) return;
      void learningClient.acknowledgeLiveGrade(activeCloudEnrollment.enrollmentId, problemId, grade.gradeId).catch(() => {});
    }
  });
  const applyLiveGrades = items => liveView.apply(items);
  function startLivePresence(enrollmentId) {
    if (preview || !learningClient || !enrollmentId) return;
    if (!liveNoticeShown.has(enrollmentId)) { liveNoticeShown.add(enrollmentId); toast(LIVE_SYNC_NOTICE, 'info'); }
    void learningClient.updatePresence(enrollmentId, selected).catch(() => {});
    void learningClient.listLiveGrades(enrollmentId).then(res => {
      if (res?.ok && activeCloudEnrollment?.enrollmentId === enrollmentId) applyLiveGrades(res.items);
    }).catch(() => {});
  }
  function stopLivePresence() {
    if (!activeCloudEnrollment || !learningClient) return;
    void learningClient.stopPresence().catch(() => {});
    liveView.clear();
    liveConnection = { connection: null, lastSyncedAt: null, otherSessionActive: false };
    ide?.setStatus?.('live', null);
  }
  // Lectures this run can no longer save to (deleted by the teacher or enrollment removed): asked once, then quiet.
  const blockedEnrollments = new Set();
  async function noticeLectureRemoved(enrollmentId, error) {
    if (blockedEnrollments.has(enrollmentId)) return;
    blockedEnrollments.add(enrollmentId);
    clearTimeout(cloudAutosaveTimer); cloudAutosaveTimer = null;
    ide?.setStatus?.('live', '온라인 저장 중단 · 이 PC에 저장됨', { side: 'right', tone: 'warn', title: '이 강의에는 더 이상 온라인으로 저장할 수 없습니다. 작성한 코드는 이 PC에 남아 있습니다.' });
    const back = await confirmAction(error?.code === 'forbidden' ? '이 강의에 더 이상 참여할 수 없습니다.' : '이 강의를 더 이상 찾을 수 없습니다.', '강의 목록으로', {
      detail: '선생님이 강의를 삭제했거나 게시를 중단했거나 참여가 해제되었을 수 있습니다. 작성한 코드는 이 PC에 남아 있지만 온라인에는 더 저장되지 않습니다.',
      warning: true
    }).catch(() => false);
    if (back && activeCloudEnrollment?.enrollmentId === enrollmentId) await home().catch(showError);
  }
  if (!preview) {
    watchCloudSession({
      role: 'student',
      isWorking: () => Boolean(activeCloudEnrollment && session),
      onRevoked: () => {
        if (!activeCloudEnrollment || !session) return;
        // Keep the lesson open: the code is saved on this PC and sent again after signing in.
        clearTimeout(cloudAutosaveTimer); cloudAutosaveTimer = null;
        ide?.setStatus?.('live', '로그인 필요 · 이 PC에 저장 중', { side: 'right', tone: 'warn',
          title: '이 PC의 로그인이 끝났습니다. 작성한 코드는 이 PC에 저장되며, 다시 로그인하면 온라인에 저장합니다.',
          run: () => openLoginScreen({ role: 'student' }) });
      },
      onResumed: () => {
        if (!activeCloudEnrollment || !session) return;
        updateLiveStatus();
        void syncCloudProgressOnOpen(activeCloudEnrollment.enrollmentId).catch(() => {});
      },
      onSwitched: () => {
        if (!activeCloudEnrollment || !session) return;
        void home().then(() => toast('다른 계정으로 로그인해 열려 있던 온라인 강의를 닫았습니다. 작성한 코드는 이 PC에 저장되어 있습니다.', 'warning')).catch(showError);
      }
    });
    api.onCloudChange?.(payload => {
      if (payload?.account) lastCloudAccount = payload.account;
      const connectivity = payload?.status?.connectivity;
      const wasDisconnected = ['offline', 'maintenance', 'unknown'].includes(lastCloudConnectivity);
      if (connectivity) lastCloudConnectivity = connectivity;
      if (connectivity === 'online' && wasDisconnected && activeCloudEnrollment && session) {
        void syncCloudProgressOnOpen(activeCloudEnrollment.enrollmentId).catch(() => {});
      }
    });
    learningClient?.onEvent?.(payload => {
      if (!activeCloudEnrollment || (payload?.enrollmentId && payload.enrollmentId !== activeCloudEnrollment.enrollmentId)) return;
      if (payload.type === 'live_grades') {
        applyLiveGrades(payload.items);
        return;
      }
      if (payload.type === 'presence_status') {
        liveConnection = { ...liveConnection, connection: payload.connection || null, otherSessionActive: payload.otherSessionActive === true };
        updateLiveStatus();
        return;
      }
      if (payload.type === 'autosave_status' && payload.status === 'saved' && payload.savedAt) {
        liveConnection = { ...liveConnection, lastSyncedAt: payload.savedAt };
        updateLiveStatus();
      }
      if (payload.type === 'autosave_status') {
        cloudLearningState = {
          ...cloudLearningState,
          status: payload.status || 'idle',
          code: payload.code || null,
          ...(Number.isSafeInteger(payload.draftRevision) ? { draftRevision: payload.draftRevision } : {})
        };
        stopCloudLearningControls?.update?.(cloudLearningState);
      } else if (payload.type === 'queue_updated') {
        cloudLearningState = { ...cloudLearningState, pending: payload.pending ?? 0 };
        stopCloudLearningControls?.update?.(cloudLearningState);
      } else if (payload.type === 'sync_conflict') {
        const title = session?.workspace?.lessons?.flatMap(l => l.problems || []).find(p => p.id === payload.problemId)?.title || '문제';
        pendingConflicts.set(payload.problemId, {
          problemId: payload.problemId,
          problemTitle: title,
          serverRevision: payload.serverRevision,
          serverUpdatedAt: payload.serverUpdatedAt || null,
          localSavedAt: payload.localSavedAt || null
        });
        cloudLearningState = { ...cloudLearningState, status: 'conflict', conflictCount: pendingConflicts.size };
        stopCloudLearningControls?.update?.(cloudLearningState);
      }
    });
  }
  let clearFileHighlight = null, stopTheoryReading = null, refreshStudentCommands = null;
  let ideEditing = null, lastIdeResult = null, lastSubmissionPath = null;
  const problemViews = new Map(), checkDisplays = new Map(), projectFolderStates = new Map();
  let renderedProblem = null, scrollPane = null, invalidateCheckDisplay = null, explorerScroll = 0, retrySaveButton = null;
  let saveState = { message: '자동 저장 켜짐', tone: '' };
  function resetLearningView() {
    problemViews.clear(); checkDisplays.clear(); projectFolderStates.clear(); renderedProblem = scrollPane = null; explorerScroll = 0; lastSubmissionPath = null;
    saveState = { message: '자동 저장 켜짐', tone: '' };
  }
  function status(message, tone = '') {
    saveState = { message, tone };
    const failed = ['warn', 'err'].includes(tone);
    if (ide) ide.setStatus('save', message, { side: 'right', tone, title: message, ...(failed ? { icon: 'warning' } : {}) });
    if (retrySaveButton) retrySaveButton.hidden = !failed;
    if (statusNode?.isConnected) statusNode.textContent = message;
  }
  function releaseProblem() {
    tutorDiagnostics = [];
    clearFileHighlight?.(); clearFileHighlight = null;
    stopTheoryReading?.(); stopTheoryReading = null;
    stopLive?.(); stopLive = scheduleLive = null; quizCheck = refreshCheck = refreshStudentCommands = invalidateCheckDisplay = null;
    scrollPane = retrySaveButton = null;
    timeline?.dispose(); timeline = null;
    stopProjectSync?.(); stopProjectSync = null;
    runConsole?.dispose(); runConsole = null;
    workbench?.dispose(); workbench = null;
  }
  function disposeWorkspace() {
    ideEditing?.close(); ideEditing = null;
    releaseProblem();
    stopHomeUpdates?.(); stopHomeUpdates = null;
    stopHomeEnrollment?.dispose?.(); stopHomeEnrollment = null;
    stopWorkspaceSync?.(); stopWorkspaceSync = null;
    stopCloudLearningControls?.dispose?.(); stopCloudLearningControls = null;
    clearTimeout(cloudAutosaveTimer); cloudAutosaveTimer = null;
    cloudViewGeneration++;
    pendingConflicts.clear();
    conflictDialogOpen = false;
    tutor?.detach();
    ide?.dispose(); ide = null; statusNode = null; clear(root);
  }
  function renderShell() {
    disposeWorkspace();
    const layout = shell('student', '학생용', '');
    applyIdeChrome(readIdeSettings());
    layout.children[0].append(action('앱 설정', () => openAppSettings({ role: 'student' }), 'button subtle', 'settings'));
    if (!preview) mountNotificationButton(layout.children[0], { role: 'student', className: 'button subtle icon-only', before: layout.children[0].lastChild });
    if (!preview) {
      const stopUpdates = mountAppUpdateButton(layout.children[0].children[1]);
      const stopAccount = mountCloudAccountButton(layout.children[0].children[1], { onOpen: () => openCloudAccountDialog({ role: 'student' }) });
      stopHomeUpdates = () => { stopUpdates(); stopAccount(); };
    }
    root.append(layout); return layout;
  }
  function save({ checkpoint = false } = {}) {
    if (!session) return queue;
    const codes = { ...pending }, problemId = selected;
    if (!checkpoint && !Object.keys(codes).length && session.selectedProblem === problemId && saveState.tone !== 'err') return queue;
    queue = queue.catch(() => {}).then(async () => {
      try {
        const result = await api.invoke('student:save', { codes, selectedProblem: problemId, ...(checkpoint ? { checkpoint: true } : {}) });
        for (const [id, code] of Object.entries(codes)) if (pending[id] === code) delete pending[id];
        session.progress = result.session.progress;
        session.selectedProblem = result.session.selectedProblem;
        if (Object.keys(codes).length) timeline?.refresh();
        if (checkpoint && !result.warning) lastSaved = new Date();
        if (result.warning) status(result.warning, 'warn');
        else if (checkpoint || !['warn', 'err'].includes(saveState.tone)) {
          status(Object.keys(pending).length ? '변경됨 · 자동 저장 대기'
            : checkpoint && lastSaved ? `저장됨 · ${lastSaved.toLocaleTimeString()}` : '학습 파일에 저장하는 중…');
        }
        return result;
      } catch (error) { status('저장 실패 · 변경 내용이 아직 저장되지 않았습니다.', 'err'); throw error; }
    });
    return queue;
  }
  async function flush(options) { clearTimeout(timer); timer = null; return save(options); }
  tutor = createAiTutor({ preview, beforeOpen: () => flush(), beforeAsk: () => flush(),
    getActiveFile: () => workbench?.activeFile(),
    getDiagnostics: () => tutorDiagnostics,
    beginCodeActions: origin => workbench?.beginTutorWork(origin) ?? null,
    onClearFocus: groupId => workbench?.clearTutorFocus(groupId),
    getTutorHints: () => workbench?.listTutorHints() || [],
    onManageTutorHints: (action, id, origin, batch) => workbench?.manageTutorHints(action, id, origin, batch) ?? false,
    onFocusCode: (focus, replay, origin, batch) => workbench?.focusTutorCode(focus, replay, origin, batch) ?? false,
    onApplyComment: async (comment, focus, origin, batch) => busy || session?.progress[selected]?.currentPassed ? null : workbench?.applyTutorComment(comment, focus, origin, batch) ?? null });
  const cloudUploads = new Set();
  /** Send a problem's code without making the student wait. The code is already saved on this PC; a failed
   *  upload shows in the online save status and is sent again on reconnect or the next opening. */
  function flushCloudInBackground(problemId) {
    return trackCloudUpload(flushCloudDraft({ reason: 'flush', problemId }));
  }
  function trackCloudUpload(work) {
    const tracked = work.catch(() => {}).finally(() => cloudUploads.delete(tracked));
    cloudUploads.add(tracked);
    return tracked;
  }
  // Online autosave waits up to a minute between uploads. Before the window goes away the open problem is sent
  // once more (at most 3 seconds), so another PC opening the lecture next gets the last code, not an older draft.
  async function flushCloudBeforeExit() {
    if (preview || !activeCloudEnrollment || !learningClient || !selected) return;
    let timer;
    await Promise.race([
      // Includes problems the student just left whose upload is still running.
      Promise.all([...cloudUploads, flushCloudDraft({ reason: 'flush', problemId: selected })]),
      new Promise(resolve => { timer = setTimeout(resolve, 3000); })
    ]).catch(() => {}).finally(() => clearTimeout(timer));
  }
  window.__classtimeFlush = async (close = true) => {
    await flush({ checkpoint: true });
    await flushCloudBeforeExit();
    if (close) closing = true;
  };
  async function saveNow() {
    if (busy || ideEditing || savingOnClose) return;
    const result = await flush({ checkpoint: true });
    timeline?.refresh();
    toast(result?.warning || '학습 파일을 저장했습니다.', result?.warning ? 'error' : 'success');
  }
  function changed(file) {
    tutorDiagnostics = [];
    if (busy || session.progress[selected]?.currentPassed) return;
    session.codes[file.id] = file.content; pending[file.id] = file.content;
    invalidateCheckDisplay?.();
    if (!['warn', 'err'].includes(saveState.tone)) status('변경됨 · 자동 저장 대기');
    refreshCheck?.();
    clearTimeout(timer); timer = setTimeout(() => { timer = null; save().catch(showError); }, 500);
    cloudEditedProblems.add(selected);
    scheduleCloudAutosave(selected);
    scheduleLive?.();
  }
  function updateConflictStatus() {
    cloudLearningState = {
      ...cloudLearningState,
      conflictCount: pendingConflicts.size,
      status: pendingConflicts.size > 0 ? 'conflict' : (cloudLearningState.status === 'conflict' ? 'idle' : cloudLearningState.status)
    };
    stopCloudLearningControls?.update?.(cloudLearningState);
  }
  async function resolveOneCloudConflict(enrollmentId, problemId, resolution) {
    await flush({ checkpoint: true });
    // The main process applies the result to the open lesson file itself, remembered login or not.
    const res = await learningClient.resolveConflict(enrollmentId, problemId, resolution);
    if (!res?.ok) throw res?.error || new Error('충돌을 해결하지 못했습니다.');
    if (resolution === 'use-cloud') {
      session = await api.invoke('student:current');
    }
    pendingConflicts.delete(problemId);
    updateConflictStatus();
  }
  function openPendingConflictsDialog() {
    if (!activeCloudEnrollment || !learningClient || !session || conflictDialogOpen || !pendingConflicts.size) return;
    const enrollmentId = activeCloudEnrollment.enrollmentId;
    const conflicts = [...pendingConflicts.values()];
    let usedCloud = false;
    conflictDialogOpen = true;
    openMultiConflictResolveDialog({
      conflicts,
      client: learningClient,
      enrollmentId,
      monaco,
      onResolveOne: async (problemId, resolution) => {
        await resolveOneCloudConflict(enrollmentId, problemId, resolution);
        if (resolution === 'use-cloud') usedCloud = true;
      },
      onClose: () => {
        conflictDialogOpen = false;
        updateConflictStatus();
        if (usedCloud) workspace();
      }
    });
  }
  async function handleCloudConflict({ enrollmentId, problemId, serverRevision, serverUpdatedAt, localSavedAt = null }) {
    if (!activeCloudEnrollment || !learningClient || !session) return;
    const problem = session.workspace?.lessons?.flatMap(l => l.problems || []).find(p => p.id === problemId);
    pendingConflicts.set(problemId, {
      problemId,
      problemTitle: problem?.title || '문제',
      serverRevision,
      serverUpdatedAt,
      localSavedAt
    });
    updateConflictStatus();
  }
  async function flushCloudDraft({ reason = 'flush', problemId = selected } = {}) {
    if (preview || !activeCloudEnrollment || !learningClient || !problemId || !session) return null;
    const enrollmentId = activeCloudEnrollment.enrollmentId;
    const view = cloudViewGeneration;
    const current = () => view === cloudViewGeneration && activeCloudEnrollment?.enrollmentId === enrollmentId && !!session;
    await flush();
    if (!current() || blockedEnrollments.has(enrollmentId)) return null;
    if (pendingConflicts.has(problemId)) return { ok: true, saved: false, conflict: pendingConflicts.get(problemId) };
    const res = await learningClient.saveDraft(enrollmentId, problemId, { reason });
    if (!current()) return res;
    if (res?.ok && res.saved) {
      lastCloudSaveAt.set(`${enrollmentId}:${problemId}`, Date.now());
    } else if (res?.ok && res.retryAfterMs > 0 && reason === 'autosave' && selected === problemId && !cloudAutosaveTimer) {
      scheduleCloudAutosave(problemId, res.retryAfterMs);
    } else if (res?.ok && res.conflict) {
      await handleCloudConflict({
        enrollmentId,
        problemId,
        serverRevision: res.conflict.serverRevision,
        serverUpdatedAt: res.conflict.serverUpdatedAt
      });
    } else if (res && !res.ok && res.error) {
      if (['gone', 'forbidden', 'not_found'].includes(res.error.code)) void noticeLectureRemoved(enrollmentId, res.error);
      else if (res.error.code === 'state_conflict') toast(formatLearningError(res.error), 'warning');
    }
    return res;
  }
  function scheduleCloudAutosave(problemId, minimumWait = 0) {
    if (preview || !activeCloudEnrollment || !learningClient || !problemId) return;
    clearTimeout(cloudAutosaveTimer);
    const enrollmentId = activeCloudEnrollment.enrollmentId;
    if (blockedEnrollments.has(enrollmentId)) return;
    const view = cloudViewGeneration;
    const key = `${enrollmentId}:${problemId}`;
    const lastAt = lastCloudSaveAt.get(key) || 0;
    const waitMs = Math.max(CLOUD_AUTOSAVE_IDLE_MS, minimumWait, Math.max(0, CLOUD_AUTOSAVE_MIN_INTERVAL_MS - (Date.now() - lastAt)));
    cloudAutosaveTimer = setTimeout(() => {
      cloudAutosaveTimer = null;
      if (view !== cloudViewGeneration || activeCloudEnrollment?.enrollmentId !== enrollmentId || selected !== problemId) return;
      void flushCloudDraft({ reason: 'autosave', problemId }).catch(() => {});
    }, waitMs);
  }
  async function syncCloudProgressOnOpen(enrollmentId) {
    if (preview || !learningClient || !enrollmentId || !session) return;
    const view = cloudViewGeneration;
    const current = () => view === cloudViewGeneration && activeCloudEnrollment?.enrollmentId === enrollmentId && !!session;
    if (!current()) return;
    if (recoveryScan?.view === view && recoveryScan.enrollmentId === enrollmentId) return recoveryScan.run;
    const run = (async () => {
      await flush();
      if (!current()) return;
      startLivePresence(enrollmentId);
      cloudEditedProblems.clear();
      const res = await learningClient.syncProgress(enrollmentId).catch(() => null);
      if (!current() || !res?.ok || !Array.isArray(res.items)) return;
      const problemsById = new Map((session.workspace?.lessons || []).flatMap(l => l.problems || []).map(p => [p.id, p]));
      const plan = planCloudProgress(res.items, { editedSince: cloudEditedProblems, knownConflicts: new Set(pendingConflicts.keys()) });
      const markConflict = item => {
        const problem = problemsById.get(item.problemId);
        if (!problem) return;
        pendingConflicts.set(item.problemId, {
          problemId: item.problemId, problemTitle: problem.title || '문제',
          serverRevision: item.draftRevision, serverUpdatedAt: item.serverUpdatedAt || null,
          localSavedAt: item.localSavedAt || null
        });
      };
      for (const item of plan.conflicts) markConflict(item);
      updateConflictStatus();
      // Only the cloud changed: take it without asking. The main process backs up the local snapshot first.
      let applied = 0;
      for (const item of plan.fastForward) {
        if (!current()) return;
        if (!problemsById.has(item.problemId) || pendingConflicts.has(item.problemId)) continue;
        if (cloudEditedProblems.has(item.problemId)) { markConflict(item); continue; }
        try {
          await resolveOneCloudConflict(enrollmentId, item.problemId, 'use-cloud');
          applied += 1;
        } catch {
          // A cloud draft this app cannot read stays visible as a choice instead of retrying on every sync.
          markConflict(item);
        }
      }
      updateConflictStatus();
      if (applied > 0 && current()) {
        workspace();
        toast(`다른 PC에서 저장한 최신 답안을 불러왔습니다(${applied}개 문제). 이 PC의 이전 답안은 백업했습니다.`, 'success');
      }
      // Only recover active, locally modified, conflict-free drafts. The main process rechecks the revision.
      for (const item of plan.recover) {
        if (!current()) return;
        if (pendingConflicts.has(item.problemId)) continue;
        await flushCloudDraft({ reason: 'recovery', problemId: item.problemId }).catch(() => {});
      }
    })();
    recoveryScan = { view, enrollmentId, run };
    try { return await run; }
    finally { if (recoveryScan?.run === run) recoveryScan = null; }
  }
  // Signing in or choosing offline on the sign-in screen re-lays the start screen (online first).
  window.addEventListener('classtime:login-screen', () => { if (!session && !preview) void home().catch(showError); });
  window.addEventListener('online', () => {
    if (activeCloudEnrollment && session) void syncCloudProgressOnOpen(activeCloudEnrollment.enrollmentId).catch(() => {});
  });
  window.addEventListener('beforeunload', event => {
    if (!session || closing) return;
    event.preventDefault(); event.returnValue = false;
    if (savingOnClose) return;
    savingOnClose = true;
    // A pending app update is cancelled by the main process when saving before quit fails
    // (electron/main.cjs before-quit), so only a pending reset is cancelled here.
    api.invoke('student:stop').then(() => flush({ checkpoint: true })).then(async result => {
      if (result?.warning && await api.invoke('settings:reset-cancel')) {
        toast(`초기화를 취소했습니다. ${result.warning}`, 'error');
        return;
      }
      await flushCloudBeforeExit();
      closing = true; window.close();
    }).catch(async error => {
      await api.invoke('settings:reset-cancel');
      showError(error);
      if (await confirmAction('학생 작업을 저장할 수 없습니다.', '저장하지 않고 종료', {
        detail: '저장하지 못한 변경 내용은 종료하면 사라집니다.', warning: true })) { closing = true; window.close(); }
    }).catch(showError).finally(() => { savingOnClose = false; });
  });
  // Layout shortcuts are registered once so re-rendering a problem never stacks listeners.
  window.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229 || event.repeat || event.defaultPrevented || document.querySelector?.('dialog[open]')) return;
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key === ',' && !event.defaultPrevented) {
      event.preventDefault(); openAppSettings({ role: 'student' }); return;
    }
    if (!ide || event.defaultPrevented || document.querySelector?.('dialog[open]')) return;
    if (matchesShortcut(event, ide.settings.shortcuts.save)) {
      event.preventDefault(); saveNow().catch(showError); return;
    }
    // 객관식·빈칸·단답형 have no code editor to carry the [정답 확인] shortcut.
    if (quizCheck && matchesShortcut(event, ide.settings.shortcuts.check)) { event.preventDefault(); quizCheck(); return; }
    if (!event.ctrlKey || event.shiftKey || event.altKey) return;
    if (event.key === 'b') { event.preventDefault(); ide.toggleSidebar(); }
    if (event.key === 'j') { event.preventDefault(); ide.togglePanel(); }
  });
  // ---- the .classtime file: open, first-time setup, login (docs/FILE_FORMAT.md) -----------------
  const fileOp = (op, extra = {}) => api.invoke('student:file', { op, ...extra });
  function enter(result) {
    lastIdeResult = null;
    if (!result) return false;
    resetLearningView();
    session = result.session; file = result.file; pending = {}; selected = lastSaved = null;
    workspace(); return true;
  }
  /** What to do with a file: set it up (first opening), open it with this PC's saved login, or ask to log in. */
  async function openInfo(info, { existingOnly = false } = {}) {
    if (!info) return false;
    if (file && info.path === file.path) return true;
    if (info.state === 'fresh' && !existingOnly) {
      const target = await fileOp('update-target', { path: info.path });
      if (target?.canceled) return false;
      if (target?.existing) {
        if (!target.current && !await openInfo(target.existing, { existingOnly: true })) return false;
        await flush();
        finishLessonUpdate(await api.invoke('student:import', { path: info.path, targetPath: target.existing.path }));
        return true;
      }
    }
    if (session) await home();
    if (info.state === 'fresh') return enter(await askSetup(info, api.invoke));
    if (info.remembered) {
      let useRecovery = false;
      if (info.recovery) useRecovery = await confirmAction('최근 복구 사본으로 열까요?', '복구 사본 열기', {
        detail: `이 PC에 더 최근에 저장된 사본이 있습니다. 저장 시각 ${new Date(info.recovery.savedAt).toLocaleString()}\n취소를 누르면 원본 파일을 엽니다.` });
      const opened = await fileOp('remembered', { path: info.path, useRecovery });
      if (opened) { if (!existingOnly) toast(`${opened.file.profile.name} 학생으로 열었습니다.`, 'success'); return enter(opened); }
    }
    return enter(await askLogin(info, api.invoke));
  }
  async function chooseLesson() {
    if (busy) return;
    // home() leaves an online lecture when another file opens. Choosing the file that is already open keeps
    // the lecture online: clearing it here first stopped online saving while the same lesson stayed on screen.
    const info = await fileOp('choose');
    if (info) await openInfo(info);
  }
  async function openCloudEnrollment(res, item) {
    if (res?.needsPassword) {
      res = await askOnlineUnlock(res, async choice => {
        const next = await enrollmentClient.open(item.id, choice);
        if (!next?.ok) throw new Error(formatEnrollmentError(next?.error));
        return next;
      });
    }
    if (!res?.opened?.lesson) return;
    const cloud = res.cloud || null;
    const opened = await openInfo(res.opened.lesson, { existingOnly: true });
    if (!opened) return;
    activeCloudEnrollment = cloud;
    // Opened again from the server: it exists for this account now, so saving may resume.
    if (cloud?.enrollmentId) blockedEnrollments.delete(cloud.enrollmentId);
    if (res.opened.pendingUpdate && res.opened.stagedPath) {
      await flush();
      finishLessonUpdate(await api.invoke('student:import', { path: res.opened.stagedPath, targetPath: res.opened.path }));
    } else if (cloud?.updated) {
      toast('선생님이 고친 최신 내용을 받았습니다. 작성한 코드와 진도는 그대로입니다.', 'success');
    }
    workspace();
    if (cloud?.enrollmentId) void syncCloudProgressOnOpen(cloud.enrollmentId).catch(() => {});
  }
  async function syncActiveCloudLesson() {
    if (preview || !activeCloudEnrollment || !enrollmentClient || busy || ideEditing || runConsole?.running) return;
    busy = true; refreshStudentCommands?.();
    try {
      await flush({ checkpoint: true });
      const enrollmentId = activeCloudEnrollment.enrollmentId;
      let res;
      if (file?.remembered) {
        const targetPath = file.path;
        await fileOp('close');
        // The lesson file is closed while the update is written: it must open again whatever the update did,
        // or the screen would keep a lesson whose edits can no longer be saved anywhere.
        try { res = await enrollmentClient.sync(enrollmentId); }
        catch (error) { res = { ok: false, error }; }
        const reopened = await fileOp('remembered', { path: targetPath }).catch(() => null);
        if (!reopened) {
          session = file = null; pending = {};
          await home();
          toast('강의를 다시 열지 못했습니다. 작성한 코드는 이 PC에 저장되어 있습니다. 강의 목록에서 다시 열어 주세요.', 'error');
          return;
        }
        session = reopened.session;
        file = reopened.file;
        pending = {};
      } else {
        res = await enrollmentClient.sync(enrollmentId);
        if (res?.ok && res.needsUnlock && res.stagedPath) {
          finishLessonUpdate(await api.invoke('student:import', { path: res.stagedPath, targetPath: file.path }));
          activeCloudEnrollment = { ...activeCloudEnrollment, versionNumber: res.currentVersion };
          workspace();
          return;
        }
      }
      if (!res?.ok) {
        toast(formatEnrollmentError(res?.error), 'error');
        return;
      }
      activeCloudEnrollment = {
        ...activeCloudEnrollment,
        versionNumber: res.currentVersion || activeCloudEnrollment.versionNumber,
        lastSyncedAt: new Date().toISOString()
      };
      workspace();
      toast(res.updated ? '최신 내용을 받았습니다. 작성한 코드는 그대로입니다.' : '이미 최신 내용입니다.', res.updated ? 'success' : 'info');
      void syncCloudProgressOnOpen(enrollmentId).catch(() => {});
    } finally {
      busy = false; refreshStudentCommands?.();
    }
  }
  async function closeFile() {
    await flush(); await fileOp('close'); session = file = null;
  }
  function finishLessonUpdate(loaded) {
    if (!loaded) return;
    if (loaded.unchanged) { toast('이미 같은 버전의 수업입니다.', 'info'); return; }
    const conflictCount = loaded.session.conflicts?.length || 0;
    enter(loaded);
    toast(conflictCount ? `수업 업데이트 완료 · 시작 코드 충돌 ${conflictCount}개. 내 코드를 보존했습니다.` : '코드와 진도를 유지한 채 수업을 업데이트했습니다.', 'success');
  }
  async function beginLearning() {
    let launch = null;
    try { launch = await fileOp('launch'); } catch (error) { showError(error); }
    await home();
    if (launch) { await openInfo(launch).catch(showError); return; }
    if (readIdeSettings().studentStart === 'recent') {
      const last = (await fileOp('recent').catch(() => [])).find(item => item.exists);
      if (last) await openInfo(await fileOp('inspect', { path: last.path })).catch(showError);
    }
  }
  api.onOpenFile?.(async ({ path }) => {
    if (ideEditing) { toast('IDE 작업을 저장하고 IDE를 닫은 뒤 파일을 다시 열어 주세요.', 'warning'); return; }
    try {
      if (busy || runConsole?.running) { toast('실행 또는 정답 확인이 끝난 뒤 파일을 다시 열어 주세요.', 'error'); return; }
      await openInfo(await fileOp('launch', { path }));
    } catch (error) { showError(error); }
  });
  api.onFileStatus?.(state => {
    if (!session) return;
    if (state.saved) {
      lastSaved = new Date(state.at);
      status(Object.keys(pending).length ? '변경됨 · 자동 저장 대기' : `저장됨 · ${lastSaved.toLocaleTimeString()}`);
      return;
    }
    status(state.recovery ? '학습 파일 저장 실패 · 복구 사본에 저장됨' : '저장 실패 · 다시 저장해 주세요', state.recovery ? 'warn' : 'err');
    toast(state.recovery ? `학습 파일에 저장하지 못해 이 PC의 복구 사본에 저장했습니다. 파일 위치(USB 등)를 확인하세요.\n${state.error}` : state.error, 'error');
  });
  async function home() {
    if (session) await closeFile();
    stopLivePresence();
    session = file = null; pending = {}; selected = lastSaved = null; activeCloudEnrollment = null;
    resetLearningView();
    const layout = renderShell(), page = el('main', 'results-page start-page student-start-page'); layout.append(page);
    // Same start-screen anatomy as the teacher program: hero, action tiles, recent files, then the overview.
    const card = el('section', 'start-card learning-home student-start-shell view-enter'); page.append(card);
    // Online first: a signed-in student starts from the lecture list; .classtime files are the
    // secondary, offline path below it. Without an account the file path leads as before.
    const account = lastCloudAccount || (enrollmentClient && !preview ? await api.invoke('cloud:auth-state').catch(() => null) : null);
    const online = Boolean(account?.configured && account.signedIn);
    // Tabs under the title split the online menus (lectures, account) from the offline ones (files on this PC).
    // The choice stays for this run; until then a signed-in student starts online.
    const cloudAvailable = !preview && Boolean(enrollmentClient) && Boolean(account?.configured);
    const mode = cloudAvailable ? homeMode || (online ? 'online' : 'offline') : 'offline';
    const heading = el('header', 'start-heading student-start-hero');
    const heroCopy = el('div', 'student-start-hero-copy');
    heroCopy.append(el('span', 'student-start-eyebrow', '학생용 · 문제 풀이와 제출'), el('h1', '', '내 학습 공간'),
      el('p', 'student-start-lead', mode === 'online'
        ? (online ? '참여한 강의를 열어 이어서 학습하세요. 작성한 코드는 자동으로 저장되어 선생님 화면에도 반영됩니다.'
          : '로그인하면 선생님이 연 강의에 참여하고, 작성한 코드가 자동으로 저장됩니다.')
        : '선생님께 받은 .classtime 파일 하나에 내 코드와 정답 확인 기록이 모두 저장됩니다. 처음 열 때 이름·학년·반·번호와 비밀번호를 정합니다.'));
    heading.append(svgIcon('book', 'start-heading-icon'), heroCopy);
    card.append(heading);
    if (cloudAvailable) card.append(renderStartModeTabs({ value: mode, label: '학습 시작 방법',
      onChange: next => { homeMode = next; void home().catch(showError); } }));
    if (mode === 'online') {
      const onlineHost = el('div', 'student-online-primary');
      card.append(onlineHost);
      stopHomeEnrollment = renderOnlineEnrollmentSection(onlineHost, {
        client: enrollmentClient,
        initialAccount: account,
        deferInitialAccountFetch: true,
        onOpenAccountSettings: () => openLoginScreen({ role: 'student' }),
        onOpenLesson: openCloudEnrollment
      });
      return;
    }
    const columns = el('div', 'start-columns');
    card.append(columns, renderWorkflowSteps('student', { onHelp: () => openUsageGuide('student') }));
    const startColumn = el('section', 'start-actions'), recentColumn = el('section', 'start-recent');
    columns.append(startColumn, recentColumn);
    // Each tile is one button whose hit area covers the tile, so the button label stays exact.
    const tile = (label, detail, run, className, icon) => {
      const node = el('div', `student-start-tile${className.includes('primary') ? ' is-primary' : ''}`);
      node.append(action(label, run, className, icon), el('p', 'student-start-tile-detail', detail));
      return node;
    };
    const primaryActions = el('div', 'student-start-primary');
    primaryActions.append(
      tile('수업 파일 열기', '선생님이 준 .classtime 파일을 열고 이어서 풉니다.', chooseLesson, 'button primary', 'import'),
      tile('실행 환경 관리', 'Java·Python·C# 등 코드 실행에 필요한 환경을 확인합니다.', () => openAppSettings({ role: 'student', focus: 'runtime' }), 'button', 'settings'));
    startColumn.append(el('h2', '', '수업 시작'), primaryActions,
      el('p', 'small-muted student-start-drop-hint', '파일을 이 창에 끌어다 놓아도 열 수 있습니다.'));
    // Work saved by an older ClassTime on this PC (learning.sqlite): carried into .classtime files on request.
    fileOp('legacy-list').then(list => {
      if (!list?.length || !startColumn.isConnected) return;
      const details = el('section', 'answer-card legacy-card'), rows = el('div', 'stack-gap');
      details.append(el('h3', '', `이전 버전 학습 기록 ${list.length}개`), el('p', 'small-muted', '이전 ClassTime이 이 PC에 저장한 수업입니다. 새 .classtime 파일로 옮기면 이어서 할 수 있습니다.'), rows);
      for (const item of list) rows.append(action(`${item.title}${item.profile ? ` · ${item.profile.name}` : ''}`, async () => {
        const info = await fileOp('info').catch(() => null);
        enter(await askLegacyConvert({ ...item, canRemember: info?.canRemember ?? true }, api.invoke));
      }, 'button subtle full', 'history'));
      startColumn.append(details);
    }).catch(() => {});
    recentColumn.append(el('h2', '', '최근 수업 파일'));
    const recent = await fileOp('recent');
    if (!recent.length) {
      const empty = el('div', 'empty-message start-empty');
      empty.append(el('strong', '', '아직 연 수업 파일이 없습니다'),
        el('p', 'small-muted', '선생님께 받은 .classtime 파일을 [수업 파일 열기]로 열면 여기에 표시되어 다음부터 한 번에 이어서 할 수 있습니다.'));
      recentColumn.append(empty);
    }
    for (const item of recent) {
      const row = el('div', 'start-recent-row');
      // An online lecture's file is named after its enrollment ID and sits in the app folder: show what it is instead.
      const open = action(item.title || (item.online ? '온라인 강의' : item.path), async () => openInfo(await fileOp('inspect', { path: item.path })), 'button subtle full', !item.exists ? 'warning' : item.online ? 'cloud' : 'book');
      open.title = item.online ? `온라인 강의 · ${item.title || ''}` : item.path; open.disabled = !item.exists;
      const meta = el('span', 'small-muted start-recent-meta', `${item.online ? '온라인 강의' : item.path.split(/[\\/]/).pop()} · ${item.exists ? formatWhen(item.openedAt) : '파일을 찾을 수 없음'}`);
      const forget = action('', async () => { await fileOp('forget', { path: item.path }); row.remove(); }, 'button subtle icon-only compact', 'close');
      forget.title = '목록에서 지우기 (파일은 그대로)'; forget.setAttribute('aria-label', `${item.title} 목록에서 지우기`);
      row.append(open, meta, forget);
      const languages = languageBar(item.languages);
      if (languages) row.append(languages);
      bindContextMenu(row, () => [buttonMenuAction(open, item.online ? '온라인 강의 열기' : '수업 파일 열기'), ...(item.online ? [] : [copyMenuAction('파일 경로 복사', item.path)]), null, buttonMenuAction(forget, '최근 목록에서 지우기')]);
      recentColumn.append(row);
    }
  }
  function workspace({ highlightFiles = false, theoryAtEnd = false, feedbackPulse = null, checkDisplay = null, focusProblem = false, resetReadingScroll = false } = {}) {
    const problems = session.workspace.lessons.flatMap(l => l.problems.map(p => ({ lesson: l, problem: p })));
    const active = problems.find(x => x.problem.id === selected && session.progress[x.problem.id].unlocked)
      || problems.find(x => x.problem.id === session.selectedProblem && session.progress[x.problem.id].unlocked)
      || problems.find(x => session.progress[x.problem.id].unlocked);
    const who = file?.profile ? ` · ${studentLabel(file.profile)}` : '';
    // Selecting another problem keeps the window frame. Rebuilding it fades the whole IDE in again.
    const reuse = !!ide?.element?.isConnected;
    const sidebarBody = reuse ? ide.view('explorer')?.parentElement : null;
    if (renderedProblem && ide?.settings.activeView === 'explorer') explorerScroll = sidebarBody?.scrollTop || 0;
    if (reuse && renderedProblem) {
      problemViews.set(renderedProblem, { view: ide.settings.activeView, panel: ide.settings.activePanelTab, scroll: scrollPane?.scrollTop || 0 });
    }
    if (reuse) {
      releaseProblem();
      ide.element.classList.add('ide-instant');
      clear(ide.editorArea);
      ide.editorArea.classList.remove('student-feedback-host');
      ide.editorArea.classList.remove('student-pulse-pass');
      ide.editorArea.classList.remove('student-pulse-fail');
      clear(ide.problemHeader);
      ide.tabStrip.hidden = false;
      ide.breadcrumb.hidden = false;
      for (const id of ['run', 'diagnostics', 'runtime', 'cursor']) ide.setStatus(id, null);
      ide.setSubtitle(`${session.workspace.title}${who}`);
    } else {
      disposeWorkspace();
      ide = createIdeShell({ role: 'student', roleLabel: preview ? '미리보기' : '학생용', appUpdates: !preview,
        studentProblemLayout: true, studentPreview: preview,
        subtitle: `${session.workspace.title}${who}`,
        views: ['explorer', 'project', 'run', 'properties'], panels: ['console', 'tests', 'diagnostics', 'database'] });
      root.append(ide.element);
      tutor.attach(ide);
    }
    ide.setPanelAvailable('database', usesDatabase(active?.problem));
    if (!active) {
      tutor.setContext(null);
      ide.setProblemStatement(null);
      clear(ide.tabStrip); clear(ide.breadcrumb);
      ide.view('explorer').append(el('p', 'muted', '열 수 있는 문제가 없습니다.'));
      const empty = el('main', 'results-page');
      empty.append(el('h1', '', '열 수 있는 문제가 없습니다.'), el('p', '', '교사에게 수업을 확인해 달라고 요청하세요.'),
        action(preview ? '미리보기 닫기' : '학습 공간으로', () => preview ? window.close() : home(), 'button subtle', 'back'));
      ide.editorArea.append(empty);
      ide.setStatus('save', '열 수 있는 문제 없음', { side: 'right', tone: 'warn' });
      return;
    }
    const enteredProblem = renderedProblem !== active.problem.id || !reuse;
    selected = active.problem.id;
    renderedProblem = selected;
    const restoredView = problemViews.get(selected);
    if (checkDisplay) checkDisplays.set(selected, checkDisplay);
    const problem = structuredClone(active.problem);
    const sourceEdits = session.sourceEdits?.[problem.id] || {};
    problem.files = problem.files.filter(f => !Object.hasOwn(sourceEdits, f.id) || sourceEdits[f.id] !== null).map(f => ({ ...f, path: Object.hasOwn(sourceEdits, f.id) ? sourceEdits[f.id] : f.path }));
    const addedProject = session.studentProject?.[problem.id] || {};
    problem.files.push(...(addedProject.files || []).map(file => ({ ...file, content: '', readOnly: false, allowStudentRename: true, allowStudentDelete: true })));
    problem.projectFolders = [...(problem.projectFolders || []), ...(addedProject.folders || [])];
    const currentSourceFiles = [...problem.files];
    for (const file of problem.files) file.content = session.codes[file.id] ?? file.content;
    const settings = { attemptLimit: PROGRAM_DEFAULTS.attemptLimit, exhaustionAction: 'practice', feedback: 'basic', language: 'java',
      ...session.workspace.settings, ...active.lesson.settings, ...problem.settings };
    const progress = session.progress[selected], remaining = Math.max(0, settings.attemptLimit - progress.used);
    const workspaceId = session.workspace.id, problemId = problem.id;
    tutor.setContext(problem, { workspaceId, studentId: session.profile?.id || file?.profile?.id });
    const external = !!problem.externalIde?.enabled, quiz = isQuiz(problem);
    const theory = problem.type === 'theory';
    const codeProblem = !quiz && !theory;
    const assessmentOnly = problem.assessmentMode === 'assessment';
    const noLocalCheck = !!problem.deferredGrading || assessmentOnly;
    const manualCheck = !theory && !noLocalCheck;
    ide.setViewAvailable('project', codeProblem);
    ide.setPanelAvailable('console', codeProblem);
    ide.setPanelAvailable('diagnostics', codeProblem);
    ide.setPanelAvailable('tests', !noLocalCheck);
    if (restoredView?.view) ide.showView(restoredView.view, { restore: true });
    if (restoredView?.panel) ide.showPanelTab(restoredView.panel, { restore: true });
    let refreshMenus = null;
    const canExecute = (checking, { readingComplete = false } = {}) => !disposed && !busy && !ideEditing && !runConsole?.running && !!session.progress[problemId]?.unlocked && !session.progress[problemId]?.currentPassed && (checking ? (!theory || readingComplete) && !noLocalCheck : codeProblem);
    const canStop = () => codeProblem && !!runConsole?.running;
    const canChangeProblem = () => !disposed && !busy && !ideEditing && !runConsole?.running;
    // Keep the current answer immutable until an operation that can replace session state ends.
    async function learningTransaction(task) {
      if (!canChangeProblem()) return;
      busy = true; refreshStudentCommands?.();
      try { return await task(); }
      finally { busy = false; refreshStudentCommands?.(); }
    }
    async function moveTo(target, { focusProblem = false } = {}) {
      if (!canChangeProblem() || !target || !session.progress[target.id]?.unlocked) return;
      await learningTransaction(async () => {
        await flush();
        // Never wait for the server here: on a slow connection the next problem would open seconds later.
        flushCloudInBackground(selected);
        selected = target.id;
        workspace({ highlightFiles: true, focusProblem });
        if (activeCloudEnrollment && learningClient) void learningClient.updatePresence(activeCloudEnrollment.enrollmentId, selected).catch(() => {});
      });
    }
    const projectFiles = (session.projects?.[problemId]?.files || []).map(file => ({ ...file, id: `project:${file.path}`, readOnly: true }));
    for (const file of projectFiles) if (!problem.files.some(item => item.path === file.path)) problem.files.push(file);
    function record(kind, title, text) {
      if (preview) return;
      api.invoke('student:timeline-record', { workspaceId, problemId, kind, title, text })
        .then(stored => { if (stored && selected === problemId && session?.workspace.id === workspaceId) timeline?.refresh(); })
        .catch(() => {});
    }

    // --- explorer: lessons and problems as a file tree -----------------
    const explorer = ide.clearView('explorer');
    // Record the list offset independently from the shared sidebar's other views.
    const listViewport = explorer.parentElement;
    if (!reuse) listViewport?.addEventListener('scroll', () => {
      if (ide?.view('explorer')?.parentElement === listViewport && ide.settings.activeView === 'explorer') explorerScroll = listViewport.scrollTop || 0;
    });
    const completed = problems.filter(({ problem }) => session.progress[problem.id].currentPassed).length;
    // Explorer header: the open lesson file at a glance, in the same card as the teacher's workspace summary.
    const progressCard = el('section', 'lesson-progress student-explorer-summary');
    progressCard.dataset.tone = completed === problems.length ? 'ok' : completed ? 'progress' : 'pending';
    const progressTrack = el('div', 'progress-track'), progressBar = el('div', 'progress-value');
    progressTrack.setAttribute('role', 'progressbar');
    progressTrack.setAttribute('aria-label', '수업 진도');
    progressTrack.setAttribute('aria-valuemin', '0');
    progressTrack.setAttribute('aria-valuemax', String(problems.length));
    progressTrack.setAttribute('aria-valuenow', String(completed));
    progressBar.style.width = `${completed / problems.length * 100}%`;
    progressTrack.append(progressBar);
    const summaryTitle = el('strong', 'student-explorer-title', session.workspace.title);
    summaryTitle.title = session.workspace.title;
    const summaryMeta = el('div', 'student-explorer-meta');
    summaryMeta.append(el('span', '', `수업 ${session.workspace.lessons.length} · 문제 ${problems.length}`),
      el('span', 'student-explorer-progress-label', `${completed}/${problems.length} 통과`));
    progressCard.append(summaryTitle, summaryMeta, progressTrack);
    if (file?.profile) {
      const profile = file.profile;
      progressCard.append(el('span', 'student-explorer-profile', studentLabel(profile, { nameFirst: true })));
    }
    explorer.append(progressCard);
    const tree = el('div', 'ide-tree student-lesson-tree');
    let selectedButton = null;
    for (const lesson of session.workspace.lessons) {
      const lessonPassed = lesson.problems.filter(item => session.progress[item.id]?.currentPassed).length;
      const group = el('div', 'ide-tree-group student-lesson-head');
      const groupTitle = el('span', 'student-lesson-title', lesson.title);
      groupTitle.title = lesson.title;
      group.append(groupTitle);
      if (lesson.problems.some(p => p.deferredGrading)) group.append(el('span', 'nav-task-kind', '추후 채점 포함'));
      const count = el('span', `student-lesson-count${lesson.problems.length && lessonPassed === lesson.problems.length ? ' done' : ''}`, `${lessonPassed}/${lesson.problems.length}`);
      count.title = `${lesson.problems.length}문제 중 ${lessonPassed}문제 통과`;
      count.setAttribute('aria-label', count.title);
      group.append(count);
      const list = el('div', 'student-lesson-problems');
      tree.append(group, list);
      for (const item of lesson.problems) {
        const state = session.progress[item.id];
        const attemptLimit = item.settings?.attemptLimit ?? lesson.settings?.attemptLimit ?? session.workspace.settings?.attemptLimit ?? PROGRAM_DEFAULTS.attemptLimit;
        const tone = problemListStatus(state, attemptLimit, item.id === selected,
          { theory: item.type === 'theory', noCheck: !!item.deferredGrading || item.assessmentMode === 'assessment' });
        const button = action('', () => moveTo(item, { focusProblem: true }), `nav-task ide-tree-indent${item.id === selected ? ' selected' : ''}${tone ? ` status-${tone}` : ''}`);
        const format = problemFormat(item);
        const marker = el('span', `nav-index nav-task-format-${format.kind}${tone === 'done' ? ' passed' : tone ? ` ${tone}` : ''}`);
        marker.append(svgIcon(format.icon));
        button.append(marker, el('span', 'nav-task-title', item.title));
        if (state.currentPassed || !state.unlocked) {
          const statusIcon = el('span', `nav-task-status${state.currentPassed ? ' passed' : ''}`);
          statusIcon.append(svgIcon(state.currentPassed ? 'check' : 'lock')); button.append(statusIcon);
        }
        const difficultyKey = Object.hasOwn(DIFFICULTY_LABEL, item.difficulty) ? item.difficulty : 'unset';
        const difficulty = DIFFICULTY_LABEL[difficultyKey] || '미지정';
        if (item.assessmentMode === 'assessment') button.append(el('span', 'nav-task-kind', '평가'));
        else if (item.deferredGrading) button.append(el('span', 'nav-task-kind', '추후 채점'));
        else if (tone === 'spent') button.append(el('span', 'nav-task-kind', '기회 소진'));
        // Rows show only what tells problems apart: an unset difficulty stays in the tooltip.
        if (difficultyKey !== 'unset') button.append(el('span', `nav-task-difficulty nav-task-difficulty-${difficultyKey}`, difficulty));
        const problemState = item.assessmentMode === 'assessment' && state.unlocked ? '공식 채점 대기' : item.deferredGrading && state.unlocked ? '추후 채점' : PROBLEM_STATUS_LABEL[tone] || (state.unlocked ? '풀이 가능' : '잠김');
        button.setAttribute('aria-label', `${item.title}, 난이도 ${difficulty}, ${format.label}, ${problemState}`);
        button.setAttribute('aria-current', String(item.id === selected));
        button.title = `${item.title} · 난이도 ${difficulty} · ${format.label} · ${problemState}`;
        button.disabled = !state.unlocked;
        bindContextMenu(button, () => [buttonMenuAction(button, '문제 열기'), copyMenuAction('문제 이름 복사', item.title), copyMenuAction('문제 상태 복사', button.title)]);
        if (item.id === selected) selectedButton = button;
        if (activeCloudEnrollment) {
          const nav = { button, deferredGrading: !!item.deferredGrading, started: !!(state.used || state.needsCheck || pending[item.id]) };
          navButtons.set(item.id, nav);
          liveView.decorate(item.id, nav);
        }
        list.append(button);
      }
    }
    explorer.append(tree);
    if (reuse && ide.settings.activeView === 'explorer') {
      if (sidebarBody) sidebarBody.scrollTop = explorerScroll;
      if (focusProblem) selectedButton?.focus?.({ preventScroll: true });
    }
    if (preview) explorer.append(el('p', 'notification', '학생 미리보기 · 실제 성적에 반영되지 않습니다.'));

    // --- properties: limits, run/check, hint, conflicts ---------------
    const properties = ide.clearView('properties');
    properties.append(el('h3', '', problem.title));
    const attemptInfo = el('p', 'attempt-count');
    properties.append(attemptInfo);
    liveResultHost = null;
    if (activeCloudEnrollment) {
      liveResultHost = el('div', 'live-result-host');
      properties.append(liveResultHost);
      liveView.showCurrent();
      updateLiveStatus();
    }
    const tools = el('section', 'test-card problem-tools');
    const facts = el('dl', 'problem-facts');
    const fact = (label, value) => {
      if (value === undefined || value === null || value === '') return;
      const row = el('div', 'problem-fact');
      row.append(el('dt', '', label), el('dd', '', value));
      facts.append(row);
    };
    const languageName = { java: 'Java', python: 'Python', csharp: 'C#', c: 'C', cpp: 'C++' }[settings.language] || settings.language;
    fact(quiz ? '형식' : '언어', quiz ? QUIZ_LABEL[problem.type] : external ? `${languageName} · ${IDE_LABEL[settings.language] || '외부 IDE'}` : languageName);
    fact('배점', Number.isFinite(problem.points) ? `${problem.points}점` : '');
    if (!quiz) {
      fact('제한 시간', Number.isInteger(settings.timeLimitMs) ? (settings.timeLimitMs % 1000 === 0 ? `${settings.timeLimitMs / 1000}초` : `${settings.timeLimitMs}ms`) : '');
      fact('메모리', Number.isInteger(settings.memoryMb) ? `${settings.memoryMb}MB` : '');
      fact('출력 비교', { strict: '출력 그대로', 'trim-lines': '줄 끝 공백 무시', whitespace: '공백 차이 무시' }[settings.comparison]);
      if (settings.language === 'java' && settings.mainClass) fact('실행 클래스', settings.mainClass);
      if (assessmentOnly) fact('채점', '평가 · 교사 공식 채점');
      else if (problem.deferredGrading) fact('채점', '추후 채점 · 소스 코드 제출');
      else if (problem.assessmentMode === 'assignment') fact('채점', `공개 연습 테스트 ${problem.tests.length}개 · 공식 점수는 교사 채점`);
      else if (problem.tests?.length) fact('채점', `테스트 ${problem.tests.length}개`);
      if (Number.isFinite(settings.passPercent) && settings.passPercent < 100) fact('통과', `${settings.passPercent}% 이상`);
    }
    const shortcuts = readIdeSettings().shortcuts;
    const toolActions = el('div', 'problem-tool-actions');
    let runButton = null;
    if (codeProblem) {
      runButton = action('실행 · 출력 보기', () => execute(false), 'button primary full', 'play');
      runButton.title = `실행 · 출력 보기 (${shortcuts.run})`;
      toolActions.append(runButton);
    }
    const checkButton = action('', () => execute(true), 'button green full', 'check');
    const checkCaption = el('span');
    checkButton.append(checkCaption);
    if (manualCheck) toolActions.append(checkButton);
    tools.append(el('h4', '', '이 문제'), facts, toolActions);
    bindContextMenu(tools, () => [...buttonMenuActions(toolActions), null, ...textMenuActions(facts, '문제 정보 복사')]);
    if (problem.hint) {
      const hint = el('details', 'hint');
      hint.append(el('summary', '', '힌트'), el('p', '', problem.hint));
      tools.append(hint);
    }
    // AI 학습 도우미: only on problems the teacher approved; it opens in the workspace panel.
    if (problem.aiHelp === true) {
      const ask = action('Clio에게 질문', async () => {
        if (preview) { toast('학생 미리보기에서는 Clio를 사용할 수 없습니다.'); return; }
        await tutor.open();
      }, 'button subtle full ai-ask', 'sparkle');
      ask.title = 'Clio가 IDE 안에서 이 문제를 함께 살펴봅니다. 정답 대신 스스로 풀 수 있게 도와줍니다.';
      tools.append(ask);
    }
    properties.append(tools);
    if (session.conflicts?.some(c => c.problemId === selected)) properties.append(el('p', 'warning-note', '수업 업데이트 충돌이 있습니다. 작성한 코드를 보존했습니다.'));
    // Problems solved in Eclipse / Visual Studio: open the generated project; ClassTime's editor
    // stays read-only unless the teacher allowed editing here too.
    let externalAvailability = null, openExternalIde = null;
    if (external) {
      const acceptAvailability = result => {
        if (result.problemId === problem.id && result.availability) {
          externalAvailability = result.availability;
          if (selected === problem.id && properties.isConnected) refreshCheck?.();
          if (result.changed) timeline?.refresh();
        }
        return result;
      };
      // C5: the project folder is auto-saved into ClassTime (watcher in the main process).
      const panel = renderExternalIdePanel(properties, { problem, language: settings.language, disabled: preview,
        lastResult: lastIdeResult?.problemId === problemId ? lastIdeResult : null,
        open: async () => {
          if (!canChangeProblem()) return;
          lastIdeResult = null;
          const overlay = showIdeEditing(root, ide.element, IDE_LABEL[settings.language]);
          ideEditing = overlay;
          busy = true; refreshStudentCommands?.();
          let opened;
          try {
            await flush();
            opened = await api.invoke('student:external-ide', { problemId });
            if (opened.editing) { overlay.opened(opened); return; }
            return opened;
          } finally {
            if (!opened?.editing) { overlay.close(); ideEditing = null; busy = false; refreshStudentCommands?.(); }
          }
        },
        ...(preview ? {} : { sync: () => api.invoke('student:project', { op: 'sync', problemId: problem.id }).then(acceptAvailability),
          subscribe: callback => api.onProjectSync?.(result => {
            if (result.problemId !== problemId) return;
            if (!result.finished) {
              ideEditing?.update(result);
              callback(acceptAvailability(result));
              return;
            }
            lastIdeResult = result;
            api.invoke('student:current').then(fresh => {
              session = fresh;
              checkDisplays.delete(problemId);
              workspace();
              if (result.cleaned) toast('IDE 작업을 저장하고 임시 프로젝트 폴더를 정리했습니다.', 'success');
            }).catch(showError).finally(() => {
              ideEditing?.close(); ideEditing = null; busy = false; refreshStudentCommands?.();
            });
          }) }) });
      stopProjectSync = panel.stopSync;
      openExternalIde = () => panel.openIde();
      const openButton = action('IDE 실행', openExternalIde, 'button subtle full', 'play'); openButton.disabled = preview; toolActions.append(openButton);
      if (!problem.externalIde.editInClassTime) for (const file of problem.files) file.readOnly = true;
    }
    // The problem database (C4): explorer, query console and [DB 초기화] in the bottom "DB" panel.
    if (usesDatabase(problem)) {
      const database = problem.externalIde.database, problemId = selected;
      const card = el('section', 'test-card db-tools-card');
      const summary = el('p', 'small-muted'); summary.append(skeletonText('DB 상태를 확인하는 중…'));
      card.append(el('h4', '', `DB · ${database.name}`), summary, action('DB 탐색기 · 쿼리 콘솔 열기', () => ide.showPanelTab('database'), 'button subtle full'));
      properties.append(card);
      renderDbTools(ide.clearPanel('database'), { database, invoke: (op, extra = {}) => api.invoke('student:db', { problemId, op, ...extra }),
        onStatus: state => { summary.textContent = state.connected === false ? 'DB 서버에 연결하지 못했습니다. 앱 설정 › 대회 DB 환경에서 점검하세요.' : state.exists ? `${database.engine === 'mssql' ? 'SQL Server' : 'MySQL'} · 테이블 ${state.structure.tables.length}개` : '아직 이 PC에 DB가 없습니다. DB 패널에서 [DB 만들기]를 누르세요.'; } });
    }

    // R6: runtimes this lesson needs that this PC does not have yet (from the lesson file, else its problems).
    if (!preview) missingRuntimes(session).then(missing => {
      if (disposed || !missing.length || !properties.isConnected) return;
      const card = el('section', 'test-card warning-card');
      card.append(el('h4', '', '실행 환경이 필요합니다'),
        el('p', 'small-muted', `이 수업을 실행하려면 ${missing.map(m => `${m.label}${m.version ? ` ${m.version}` : ''}`).join(', ')}이(가) 필요합니다${missing.some(m => m.version) ? '(버전은 선생님 PC 기준)' : ''}. 인터넷이 없으면 선생님께 실행 환경 팩(.ctpack)을 받아 [팩에서 설치]로 설치하세요.`),
        action('실행 환경 관리', () => openAppSettings({ role: 'student', focus: 'runtime' }), 'button subtle full'));
      properties.prepend(card);
      ide.setStatus('runtime', `실행 환경 필요: ${missing.map(m => m.label).join(', ')}`, { side: 'right', tone: 'warn' });
    }).catch(() => {});

    // --- console panel: stdin and program output ----------------------
    const consoleView = ide.clearPanel('console');
    const input = labeled('표준 입력', '', true);
    const output = el('pre', 'terminal learning-output', '실행하거나 정답을 확인하면 결과가 표시됩니다.');
    bindContextMenu(output, () => textMenuActions(output, '실행 결과 복사'));
    const testView = ide.clearPanel('tests');
    const testOutput = el('div', 'student-check-view');
    testOutput.setAttribute('aria-label', '정답 확인 결과');
    testView.append(testOutput);
    const savedCheckDisplay = checkDisplays.get(problemId);
    if (savedCheckDisplay) renderStudentCheck(testOutput, savedCheckDisplay);
    else renderCheckMessage(testOutput, theory ? '이론 문제는 정답 확인이 없습니다. 본문을 끝까지 읽으면 완료됩니다.' : '정답 확인 결과가 여기에 표시됩니다.');
    invalidateCheckDisplay = () => {
      if (checkDisplays.delete(problemId)) renderCheckMessage(testOutput, '답안이 변경되었습니다. 다시 확인하면 새로운 결과를 볼 수 있습니다.');
    };
    const diagnosticsView = ide.clearPanel('diagnostics');
    const diagnosticState = el('p', 'small-muted diagnostic-state');
    diagnosticState.setAttribute('role', 'status');
    const diagnosticList = el('div', 'diagnostic-results');
    diagnosticsView.append(diagnosticState, diagnosticList);
    const renderCurrentDiagnostics = (items, message, runtime = false) => {
      tutorDiagnostics = items.slice(0, 12).map(({ file, line, column, severity, message }) => ({ file, line, column, severity, message, runtime }));
      if (!runtime) workbench?.showDiagnostics(items);
      diagnosticState.textContent = message || (items.length ? `진단 ${items.length}개 · 항목을 누르면 코드로 이동합니다.` : '컴파일 진단 항목이 없습니다.');
      if (items.length) renderDiagnosticsList(diagnosticList, items, (file, line, column) => workbench?.reveal(file, line, column), { runtime });
      else clear(diagnosticList);
    };
    let liveTimer, liveVersion = 0, disposed = false, runVersion = 0;
    stopLive = () => { disposed = true; clearTimeout(liveTimer); };
    function diagnose(version, delay = 900) {
      clearTimeout(liveTimer);
      liveTimer = setTimeout(async () => {
        if (disposed || version !== liveVersion) return;
        if (busy || runConsole?.running) { diagnose(version, 1000); return; }
        try {
          await flush();
          if (disposed || version !== liveVersion) return;
          const result = await api.invoke('run:diagnose', { problemId });
          if (disposed || version !== liveVersion) return;
          if (result?.busy) { diagnose(version, 1000); return; }
          if (!Array.isArray(result?.items)) return;
          renderCurrentDiagnostics(result.items, result.message);
          if (result.message) ide.setStatus('diagnostics', '컴파일 진단을 완료하지 못함', { tone: 'warn', icon: 'warning' });
        } catch (error) {
          if (disposed || version !== liveVersion) return;
          renderCurrentDiagnostics([], error?.message || '실시간 진단을 시작할 수 없습니다.');
          ide.setStatus('diagnostics', '진단을 시작할 수 없음', { tone: 'warn', icon: 'warning' });
        }
      }, delay);
    }
    if (!preview && !external && !quiz) {
      scheduleLive = () => {
        renderCurrentDiagnostics([], '코드 변경을 확인하는 중입니다…');
        ide.setStatus('diagnostics', '진단 대기', { icon: 'warning' });
        diagnose(++liveVersion);
      };
    } else diagnosticState.textContent = quiz ? '이 문제는 코드를 실행하지 않습니다.' : external ? '이 문제의 실시간 진단은 Eclipse 또는 Visual Studio에서 확인하세요.' : '이 창에서는 실행과 정답 확인 시 컴파일 진단을 표시합니다.';
    // Every code problem uses the shared console, including preview and external projects.
    if (codeProblem) {
      const problemId = selected;
      runConsole = createRunConsole(consoleView, createProblemRunApi(api, {
        language: settings.language, preview, external, externalConsole: problem.externalIde?.csharp?.projectType === 'console', payload: () => ({ problemId }),
        batch: async input => {
          const response = await api.invoke('student:run', { problemId, input });
          if (!disposed) {
            workbench?.setDiagnostics(response.result);
            if (response.warning) toast(response.warning, 'error');
            await flush();
            const fresh = await api.invoke('student:current');
            if (!disposed) session = fresh;
          }
          return response.result;
        },
        stopBatch: () => api.invoke('student:stop')
      }), {
        language: settings.language,
        canRun: () => !busy && !session.progress[problemId].currentPassed,
        beforeRun: async () => { runVersion = liveVersion; await flush(); },
        sourceContext: () => ({ files: problem.files, reveal: (file, line, column) => { if (!disposed) workbench?.reveal(file, line, column); } }),
        onDiagnostics: (items, { runtime }) => {
          if (runVersion !== liveVersion) return;
          renderCurrentDiagnostics(items, runtime ? '실행 중 발생한 오류 · 항목을 누르면 코드로 이동합니다.' : undefined, runtime);
          if (items.length && !runtime) ide.showPanelTab('diagnostics');
        },
        onFinished: (title, text) => record('run', title, text),
        onActiveChange: active => { ide.setRunActive(active); refreshStudentCommands?.(); },
        onStatus: (text, tone) => ide.setStatus('run', text, { tone })
      });
    } else consoleView.append(output);

    async function execute(checking, options) {
      if (!canExecute(checking, options)) return;
      if (!checking && runConsole) { ide.showPanelTab('console'); return runConsole.run(); }
      busy = true;
      if (checking) setFeedback('checking');
      refreshStudentCommands?.();
      ide.showPanelTab(checking ? 'tests' : 'console');
      const target = checking ? testOutput : output;
      // The button label carries the remaining count ("정답 확인 · 남은 2회"), which does not read as an ongoing action.
      const checkingLabel = `${checkLabel.split(' · ')[0]} 중…`;
      if (checking) {
        checkDisplays.delete(problemId);
        renderCheckMessage(target, theory ? '읽기 완료를 저장하는 중…' : external
          ? (usesDatabase(problem) ? '프로젝트를 빌드하고 DB 테스트를 실행하는 중…' : '프로젝트를 빌드하고 테스트를 실행하는 중…')
          : checkingLabel, 'waiting');
      }
      else target.textContent = '실행 중…';
      ide.setStatus('run', checking ? (theory ? '읽기 완료 저장 중…' : checkingLabel) : '실행 중…', { tone: 'info' });
      if (!checking) ide.setRunActive(true);
      try {
        await flush();
        // The check runs on this PC, so it starts at once while the code is sent.
        const codeSent = checking ? flushCloudInBackground(selected) : null;
        const checkStartedAt = Date.now();
        const response = await api.invoke(checking ? 'student:check' : 'student:run', { problemId: selected, input: input.input.value });
        let text = checking && quiz ? describeQuiz(response.result) : checking && external ? describeResult(response.result) : checking
          ? describeCheck(response.result, problem.tests || [], { language: settings.language })
          : formatError(response.result);
        if (response.practice) text = `연습 확인 · 제출용 점수와 진도는 그대로입니다.\n\n${text}`;
        const checkDisplay = checking ? { theory, result: response.result, tests: problem.tests || [], language: settings.language,
          minimal: settings.feedback === 'minimal', practice: response.practice, title: problem.title } : null;
        if (checking) { checkDisplays.set(problemId, checkDisplay); renderStudentCheck(target, checkDisplay); }
        else target.textContent = text;
        const compileText = (response.result.details || [response.result]).filter(d => d.stage === 'compile' && d.stderr).map(d => d.stderr).join('\n');
        if (compileText) diagnosticState.textContent = compileText;
        record(response.practice ? 'practice' : checking ? 'check' : 'run',
          checking ? (response.result.infrastructure ? '채점 환경 오류' : response.result.requiredControls ? '필수 폼·컨트롤 검사 실패' : response.result.passed ? '통과' : '미통과') : '프로그램 출력', text);
        if (response.warning) { status(response.warning, 'warn'); toast(response.warning, 'error'); }
        if (response.practice) {
          ide.setStatus('run', response.result.infrastructure ? '연습 확인 환경 오류 · 다시 시도해 주세요' : '연습 확인 완료', { tone: response.result.infrastructure ? 'err' : '' });
          setFeedback(null);
          if (!response.result.infrastructure) pulse(response.result.passed ? 'pass' : 'fail');
          return;
        }
        // Official checks already return the authoritative post-attempt session.
        // Do not turn an accepted grade into a retryable error with another IPC read.
        if (checking && response.session) session = response.session;
        else { await flush(); session = await api.invoke('student:current'); }
        if (checking) {
          if (!preview && activeCloudEnrollment && learningClient && !response.result?.infrastructure) {
            const outcome = response.result?.passed ? 'passed' : 'failed';
            const enrollmentId = activeCloudEnrollment.enrollmentId;
            const attempt = {
              problemId,
              outcome,
              practice: response.practice === true,
              reportedScore: typeof response.result?.score === 'number' ? response.result.score : null,
              durationMs: Math.max(0, Date.now() - checkStartedAt)
            };
            // After the code: an attempt can raise the server's draft revision, and an upload still on its way
            // with the older revision would come back as a conflict that never happened.
            void trackCloudUpload(codeSent.then(() => learningClient.recordAttempt(enrollmentId, attempt)));
          }
          const checkedProblem = selected;
          if (!response.result.infrastructure && !response.result.requiredControls && !session.progress[selected].currentPassed && response.availability?.remaining === 0 && settings.exhaustionAction === 'auto') {
            const next = problems[problems.findIndex(x => x.problem.id === selected) + 1];
            if (next && session.progress[next.problem.id].unlocked) selected = next.problem.id;
          }
          if (selected !== checkedProblem && !response.result.infrastructure) {
            setFeedback(null); pulse('fail');
            await new Promise(resolve => setTimeout(resolve, 450));
            // The move happens on its own: say why, and where the last result is kept.
            toast(`「${problem.title}」의 정답 확인 기회를 모두 사용해 다음 문제로 이동했습니다. 마지막 결과는 그 문제의 [테스트 결과]에서 볼 수 있습니다.`, 'info');
          }
          workspace({ highlightFiles: selected !== checkedProblem, theoryAtEnd: theory && selected === checkedProblem,
            feedbackPulse: selected === checkedProblem && !response.result.infrastructure ? (response.result.passed ? 'pass' : 'fail') : null,
            checkDisplay: selected === checkedProblem ? checkDisplay : null });
          if (selected === checkedProblem) { ide.showPanelTab('tests'); ide.setStatus('run', response.result.infrastructure ? '채점 실패 · 다시 시도해 주세요' : theory ? '읽기 완료' : response.result.passed ? '정답 확인 완료 · 통과' : '정답 확인 완료 · 미통과', { tone: response.result.infrastructure ? 'err' : response.result.passed ? 'ok' : 'warn' }); }
          return;
        }
        workbench?.setDiagnostics(response.result);
        ide.setStatus('run', null);
      } catch (error) {
        const message = `처리하지 못했습니다: ${error?.message || String(error)}\n다시 시도해 주세요.`;
        if (checking) renderCheckMessage(target, message, 'error');
        else target.textContent = message;
        ide.setStatus('run', `${checking ? '정답 확인' : '실행'} 실패 · 다시 시도해 주세요`, { tone: 'err' });
        throw error;
      } finally {
        if (!checking) ide.setRunActive(false);
        if (!disposed) setFeedback(session.progress[problemId].currentPassed ? 'passed' : null);
        busy = false; refreshStudentCommands?.();
      }
    }

    // --- editor ---------------------------------------------------------
    const project = ide.clearView('project');
    if (!projectFolderStates.has(problemId)) projectFolderStates.set(problemId, new Map());
    const projectTreeView = createProjectTree(project, { title: problem.externalIde?.projectName || problem.title,
      language: settings.language, files: problem.files, folders: problem.projectFolders, folderOpen: projectFolderStates.get(problemId), onFile: file => workbench?.selectFile(file),
      // Display the same published file permissions as the teacher, without exposing permission editors.
      fileSettings: codeProblem ? target => {
        const file = problem.files.find(item => item.id === target.id);
        if (!file) return null;
        const gui = isCsharpGui(problem, settings.language) && !!inferredForm(file);
        return { permissions: projectFilePermissions(file, external),
          ...(gui ? { controls: { count: file.guiForm?.controls?.length || 0 } } : {}) };
      } : undefined,
      operations: external || quiz ? undefined : {
        restricted: true,
        canCreate: kind => !busy && !progress.currentPassed && progress.unlocked && (kind === 'folder' ? problem.allowStudentCreateFolder === true : problem.allowStudentCreateFile === true),
        create: (parent, kind, name) => createStudentProjectItem(parent, kind, name),
        canRename: target => !busy && !progress.currentPassed && progress.unlocked && problem.files.find(f => f.id === target.id)?.allowStudentRename === true,
        canRemove: target => !busy && !progress.currentPassed && progress.unlocked && problem.files.find(f => f.id === target.id)?.allowStudentDelete === true,
        rename: (target, name) => applySourceChange(target, 'rename', name),
        remove: async target => {
          if (await confirmAction('파일을 삭제할까요?', '파일 삭제', { detail: target.path, warning: true })) await applySourceChange(target, 'delete');
        }
      } });
    async function createStudentProjectItem(parent, kind, name) {
      if (!canChangeProblem() || selected !== problemId || progress.currentPassed || !progress.unlocked) throw new Error('현재 프로젝트 항목을 추가할 수 없습니다.');
      const folder = kind.kind === 'folder';
      if (folder ? !problem.allowStudentCreateFolder : !problem.allowStudentCreateFile) throw new Error('교사가 추가를 허용하지 않았습니다.');
      const path = parent ? parent + '/' + name : name;
      const content = kind.kind === 'class' ? classSource(settings.language, path) : '';
      busy = true; refreshStudentCommands?.();
      try {
        await flush();
        const result = await api.invoke('student:source-file', { problemId, operation: folder ? 'create-folder' : 'create-file', parent, name, content });
        session = result.session;
        checkDisplays.delete(problemId);
        busy = false;
        workspace(); ide.showView('project');
        if (!folder) {
          const file = session.studentProject?.[problemId]?.files?.find(f => f.path === path);
          if (file) workbench?.reveal(file.path, 1);
        }
        toast(result.warning || (folder ? '폴더를 추가했습니다.' : '파일을 추가했습니다.'), result.warning ? 'info' : 'success');
      } finally { busy = false; refreshStudentCommands?.(); }
    }
    async function applySourceChange(target, operation, name) {
      if (!canChangeProblem() || selected !== problemId || progress.currentPassed) throw new Error('현재 파일을 변경할 수 없습니다.');
      busy = true; refreshStudentCommands?.();
      try {
        await flush();
        const result = await api.invoke('student:source-file', { problemId, fileId: target.id, operation, name });
        session = result.session;
        checkDisplays.delete(problemId);
        busy = false;
        workspace(); ide.showView('project');
        toast(result.warning || '파일 변경을 저장했습니다.', result.warning ? 'info' : 'success');
      } finally { busy = false; refreshStudentCommands?.(); }
    }
    let quizButton = null, quizAnswerHost = null;
    let passedBanner = null;
    const checkNotice = el('p', 'small-muted student-status-text');
    // Grading state is a status chip beside the actions it describes, like the teacher's readiness chip.
    const statusChip = el('div', 'student-status-chip');
    statusChip.setAttribute('role', 'status');
    statusChip.append(el('span', 'student-status-dot'), checkNotice);
    // The chip has room for one short sentence; the full explanation is its tooltip and the 문제 도구 text.
    const setCheckNotice = (text, tone = '', short = text) => {
      checkNotice.textContent = short;
      statusChip.dataset.tone = tone;
      statusChip.title = `${text}\n[실행]은 횟수 제한 없이 출력만 확인하고, [정답 확인]은 선생님의 테스트로 채점합니다.`;
    };
    if (quiz) {
      clear(ide.tabStrip); clear(ide.breadcrumb);
      ide.tabStrip.append(el('span', 'student-problem-tab', problem.title));
      ide.breadcrumb.append(el('span', '', problem.title), svgIcon('right', 'crumb-arrow'), el('span', '', QUIZ_LABEL[problem.type] || '문제'));
    }
    if (theory) {
      const pane = el('section', 'quiz-workbench theory-workbench');
      pane.tabIndex = 0;
      pane.setAttribute('aria-label', '이론 본문');
      project.append(el('p', 'small-muted', '이론 본문 끝까지 읽으면 자동으로 완료됩니다.'));
      renderQuizStatement(pane, problem);
      // Keep the reading-completion observer on the central theory article.
      const guide = el('aside', 'workbench-description');
      guide.append(el('h2', '', problem.title), el('p', '', '중앙의 이론 본문을 끝까지 읽으면 완료됩니다.'));
      ide.setProblemStatement(guide, { allowAi: problem.aiHelp === true, label: '문제 안내', popupContent: renderQuizStatement(el('div'), problem) });
      const state = el('p', `quiz-answer-pane small-muted quiz-state${progress.currentPassed ? ' passed' : ''}`,
        progress.currentPassed ? '읽기 완료 · 정답 처리되었습니다.' : '본문 끝까지 읽으면 자동으로 정답 처리됩니다.');
      state.setAttribute('role', 'status');
      pane.append(state);
      // The reader is at the end of the text here, so the way forward belongs here too.
      const following = problems[problems.findIndex(x => x.problem.id === problemId) + 1]?.problem;
      if (progress.currentPassed && following && session.progress[following.id].unlocked) {
        const forward = el('div', 'row-buttons quiz-foot');
        forward.append(action('다음 문제', () => moveTo(following), 'button green compact', 'right'));
        pane.append(forward);
      }
      ide.editorArea.append(pane);
      scrollPane = pane;
      if (theoryAtEnd) pane.scrollTop = pane.scrollHeight;
      else if (restoredView && !resetReadingScroll) pane.scrollTop = restoredView.scroll;
      if (!progress.currentPassed) {
        const end = el('div', 'theory-end');
        end.setAttribute('aria-hidden', 'true');
        pane.append(end);
        const completeReading = async () => {
          if (!canExecute(true, { readingComplete: true })) return;
          state.textContent = '읽기 완료를 저장하는 중입니다.';
          changed({ id: answerFileId(problem), content: answerContent(['read']) });
          try { await execute(true, { readingComplete: true }); }
          catch (error) {
            state.textContent = '읽기 완료를 저장하지 못했습니다. ';
            state.append(action('다시 시도', completeReading, 'button subtle compact'));
            showError(error);
          }
        };
        const observer = new IntersectionObserver(entries => {
          if (entries.at(-1)?.intersectionRatio === 1) completeReading();
        }, { root: pane, threshold: 1 });
        observer.observe(end);
        stopTheoryReading = () => observer.disconnect();
      }
    } else if (quiz) {
      // 객관식·빈칸·단답형: keep the statement and answer together in the central scroll pane.
      // The answer is still saved and graded through the existing answer-file flow.
      // Nothing runs or compiles here: show the grading results instead of an empty console or diagnostics tab.
      if (!restoredView && !noLocalCheck && ide.settings.activePanelTab !== 'tests') ide.showPanelTab('tests', { restore: true });
      project.append(el('p', 'small-muted', '중앙의 문제 설명 아래에 답을 입력하세요.'));
      const answerId = answerFileId(problem), pane = el('section', 'quiz-workbench');
      renderQuizStatement(pane, problem);
      // Keep Clio's shared dock in the same position, without duplicating the statement.
      const guide = el('aside', 'workbench-description');
      guide.append(el('h2', '', problem.title), el('p', '', '중앙의 문제 설명을 읽고 아래 답안에 입력하세요.'));
      ide.setProblemStatement(guide, { allowAi: problem.aiHelp === true, label: '문제 안내', popupContent: renderQuizStatement(el('div'), problem) });
      const answer = el('section', 'quiz-answer-pane');
      quizAnswerHost = answer;
      answer.append(el('h3', 'quiz-answer-title', '답안'));
      quizButton = renderQuizSolver(answer, problem, { values: parseAnswer(session.codes[answerId] ?? ''), seed: session.profile?.id || '', disabled: !progress.unlocked || progress.currentPassed,
        onChange: values => changed({ id: answerId, content: answerContent(values) }), onCheck: noLocalCheck ? null : () => execute(true) }).checkButton;
      const state = el('p', `small-muted quiz-state${progress.currentPassed ? ' passed' : ''}`,
        assessmentOnly ? '답안이 저장됩니다. 제출 파일을 만들어 교사에게 제출하세요. 정답은 교사가 채점합니다.' : progress.currentPassed ? '정답을 맞혔습니다. 수정하려면 정답 처리를 해제하세요.' : progress.needsCheck ? '답을 수정했습니다. 다시 확인할 수 있습니다.' : '');
      state.hidden = !state.textContent;
      answer.append(state);
      pane.append(answer);
      ide.editorArea.append(pane);
      scrollPane = pane;
      if (restoredView && !resetReadingScroll) pane.scrollTop = restoredView.scroll;
      quizCheck = manualCheck ? () => execute(true).catch(showError) : null;
    } else workbench = createCodeWorkbench(monaco, ide.editorArea, { problem, workspaceId, studentId: session.profile?.id || file?.profile?.id,
      language: settings.language, editable: false, shell: ide, dynamicTabs: true,
      javaLsp, csharpLsp, libraries: (session.workspace.libraries || []).filter(lib => problem.libraryIds?.includes(lib.id)),
      nugetPackages: problem.nugetPackages || [], csharpTargetFramework: problem.externalIde?.csharp?.framework,
      fixedDescription: true, runLabel: '실행 · 출력 보기',
      onCodeSelection: tutor.setCodeSelection,
      onFileSelected: activeFile => projectTreeView.select(activeFile?.id),
      onChange: changed, onSave: saveNow, onRun: () => execute(false), onCheck: manualCheck ? () => execute(true) : undefined, onStop: () => { if (canStop()) return runConsole.stop(); } });
    // The central flex viewport is the feedback boundary, not the content-sized answer card or Monaco host.
    const feedbackHost = theory ? null : ide.editorArea;
    const resetButton = action('처음부터 다시 풀기', () => reopen(true), 'button subtle compact student-reset-action');
    const resetToolButton = action('처음부터 다시 풀기', () => reopen(true), 'button subtle full student-reset-action');
    resetButton.title = resetToolButton.title = '이 문제의 코드와 답안을 시작 상태로 되돌립니다. 사용한 정답 확인 횟수는 돌아오지 않습니다.';
    toolActions.append(resetToolButton);
    if (workbench?.toolbar) {
      if (openExternalIde) { const button = action('IDE 실행', openExternalIde, 'button subtle compact', 'play'); button.disabled = preview; workbench.toolbar.append(button); }
      workbench.toolbar.append(resetButton);
    }
    else if (quizAnswerHost) (quizButton?.parentElement || quizAnswerHost).append(resetButton);
    let overlay = null, lockedChildren = [];
    let reviewNavigation = [];
    function setFeedback(mode) {
      workbench?.setStudentLocked(mode === 'checking' || mode === 'passed');
      checkButton.disabled = !!mode || noLocalCheck;
      if (runButton) runButton.disabled = !!mode;
      if (quizButton) quizButton.disabled = !!mode || !progress.unlocked;
      resetButton.disabled = mode === 'checking';
      if (!feedbackHost) return;
      overlay?.remove(); overlay = null;
      passedBanner?.remove(); passedBanner = null; reviewNavigation = [];
      for (const child of lockedChildren) child.inert = false;
      lockedChildren = [];
      feedbackHost.classList.add('student-feedback-host');
      if (!mode) return;
      if (mode === 'passed') {
        passedBanner = el('section', 'student-passed-banner');
        passedBanner.setAttribute('role', 'status');
        const label = el('strong', '', '정답 · 복습 가능');
        label.prepend(svgIcon('checkCircle'));
        const index = problems.findIndex(x => x.problem.id === problemId);
        const next = problems[index + 1], prev = problems[index - 1];
        passedBanner.append(label, el('span', 'small-muted', '점수와 진도를 유지한 채 답안을 읽을 수 있습니다.'));
        if (prev && session.progress[prev.problem.id].unlocked) reviewNavigation.push(action('이전 문제', () => moveTo(prev.problem), 'button subtle compact'));
        if (next && session.progress[next.problem.id].unlocked) reviewNavigation.push(action('다음 문제', () => moveTo(next.problem), 'button green compact'));
        else if (!next && !preview) reviewNavigation.push(action('제출 파일 만들기', () => submit.click(), 'button primary compact'));
        reviewNavigation.push(action('정답 처리 해제 · 수정', () => reopen(false), 'button subtle compact'));
        passedBanner.append(...reviewNavigation);
        feedbackHost.insertBefore(passedBanner, feedbackHost.children[0] || null);
        return;
      }
      lockedChildren = Array.from(feedbackHost.children).filter(child => !child.inert);
      for (const child of lockedChildren) child.inert = true;
      overlay = el('div', 'student-feedback-overlay checking');
      const card = el('div', 'student-feedback-card');
      const mark = el('div', 'student-feedback-mark student-feedback-spinner');
      card.setAttribute('role', 'status');
      card.append(mark, el('h2', '', '답안 확인 중…'), el('p', '', '확인이 끝나면 결과를 표시합니다. 잠시 답안 수정이 제한됩니다.'));
      overlay.append(card); feedbackHost.append(overlay);
    }
    function pulse(kind) {
      if (!feedbackHost) return;
      feedbackHost.classList.remove('student-pulse-pass', 'student-pulse-fail');
      void feedbackHost.offsetWidth;
      feedbackHost.classList.add('student-pulse-' + kind);
    }
    async function reopen(reset) {
      if (!canChangeProblem()) return;
      busy = true; refreshStudentCommands?.();
      try {
        const accepted = await confirmAction(reset ? '현재 문제를 처음부터 다시 풀까요?' : '정답 처리를 해제할까요?',
          reset ? '초기화' : '해제', { warning: true,
            detail: reset ? '이 문제의 코드와 답안을 교사의 시작 상태로 복원합니다. 다른 문제와 사용한 확인 횟수는 유지됩니다.'
              : '현재 코드와 답안은 유지됩니다. 다시 확인해야 하며 이미 사용한 확인 횟수는 돌아오지 않습니다.' });
        if (!accepted) return;
        await flush({ checkpoint: true });
        const result = await api.invoke('student:reopen-problem', { problemId, reset });
        session = result.session;
        checkDisplays.delete(problemId);
        workspace({ resetReadingScroll: reset });
        toast(result.warning || (reset ? '현재 문제를 초기화했습니다.' : '정답 처리를 해제했습니다.'), result.warning ? 'error' : 'success');
      } finally { busy = false; refreshStudentCommands?.(); }
    }
    setFeedback(progress.currentPassed && !theory ? 'passed' : null);
    if (feedbackPulse) pulse(feedbackPulse);
    if (!quiz && problem.files.length > 1 && (highlightFiles || !reuse)) {
      const targets = [ide.tabStrip, ide.viewButton('project')];
      // Start a fresh pulse even if another problem was selected during the previous one.
      void ide.activityBar.offsetWidth;
      for (const target of targets) target.classList.add('multi-file-highlight');
      let notice = null;
      const clearHighlight = () => {
        for (const target of targets) {
          target.classList.remove('multi-file-highlight');
          target.removeEventListener('click', clearHighlight);
        }
        notice?.remove(); notice = null;
        clearFileHighlight = null;
      };
      // Count authored, editable source files, not generated/read-only project files.
      const editableFiles = currentSourceFiles.filter(file => !file.readOnly);
      if (enteredProblem && editableFiles.length >= 2 && workbench?.feedbackHost) {
        notice = el('div', 'student-multi-file-notice');
        notice.setAttribute('role', 'status');
        notice.setAttribute('aria-live', 'polite');
        const title = el('strong', 'student-multi-file-notice-title', '여러 파일을 사용하는 문제입니다');
        title.prepend(svgIcon('folderOpen'));
        const message = el('p', '', `이 문제는 편집할 수 있는 소스 파일이 ${editableFiles.length}개 있습니다. 프로젝트 탐색기에서 각 파일을 확인하세요.`);
        const actions = el('div', 'row-buttons');
        actions.append(action('프로젝트 탐색기 열기', () => { ide.showView('project'); clearHighlight(); }, 'button primary compact', 'folderOpen'),
          action('확인', clearHighlight, 'button subtle compact'));
        notice.append(title, message, actions);
        workbench.feedbackHost.append(notice);
      }
      for (const target of targets) target.addEventListener('click', clearHighlight);
      clearFileHighlight = clearHighlight;
    }
    scheduleLive?.();
    let checkLabel = '정답 확인';
    let checkRequest = 0;
    const scoreText = problem.assessmentMode === 'assignment' ? '공개 테스트 연습 점수입니다. 공식 점수는 교사가 채점합니다.' : '정답 확인 결과가 점수·진도에 반영됩니다.';
    function showCheckMode(bonus, waiting = false) {
      const practice = remaining === 0 && !bonus && !waiting;
      const previousLabel = checkLabel;
      checkLabel = progress.currentPassed ? '정답 · 통과 완료' : practice ? '연습 확인' : remaining ? `정답 확인 · 남은 ${remaining}회` : bonus ? '추가 확인 · 1회' : '정답 확인';
      const message = progress.currentPassed ? '정답을 맞혔습니다. 답안을 복습할 수 있습니다.' : practice ? '정답 확인 횟수를 모두 사용해 연습 확인으로 바뀌었습니다. 점수·진도에 반영되지 않습니다.' : waiting ? '추가 확인 가능 여부를 확인하는 중입니다.'
        : preview ? '미리보기에서 테스트 결과를 확인합니다.' : scoreText;
      checkCaption.textContent = checkLabel;
      checkButton.title = `${checkLabel} (${shortcuts.check})`;
      if (quizButton) { quizButton.textContent = checkLabel; quizButton.append(svgIcon('checkCircle')); quizButton.title = checkButton.title; }
      workbench?.setCheckLabel(checkLabel);
      attemptInfo.textContent = `${checkLabel} · ${message}`;
      setCheckNotice(message, progress.currentPassed ? 'ok' : practice ? 'warn' : waiting ? 'pending' : '', practice && !progress.currentPassed ? '연습 확인은 점수·진도에 반영되지 않습니다.' : message);
      ide.setStatus('attempts', checkLabel, { tone: progress.currentPassed ? 'ok' : practice ? 'warn' : '' });
      if (checkLabel !== previousLabel) refreshMenus?.();
    }
    if (assessmentOnly) {
      attemptInfo.textContent = '평가 · 교사 공식 채점';
      setCheckNotice(quiz ? '답안을 작성한 뒤 제출 파일을 만들어 주세요. 교사가 정답을 채점합니다.' : '코드를 작성하고 제출 파일을 만들어 주세요. 교사가 비공개 테스트로 채점합니다.', '', '제출하면 선생님이 채점합니다.');
      workbench?.setCheckLabel('공식 채점');
      ide.setStatus('attempts', '공식 채점');
    } else if (problem.deferredGrading) {
      attemptInfo.textContent = '추후 채점 · 소스 코드 제출';
      setCheckNotice(`정답 확인 없이 ${quiz ? '답안을' : '코드를'} 작성하고 제출 파일을 만들어 주세요. 교사가 나중에 채점합니다.`, '', '제출하면 선생님이 나중에 채점합니다.');
      workbench?.setCheckLabel('추후 채점');
      ide.setStatus('attempts', '추후 채점');
    } else if (theory) {
      attemptInfo.textContent = progress.currentPassed ? '읽기 완료' : '본문 끝에 도달하면 점수·진도에 반영됩니다.';
      setCheckNotice(attemptInfo.textContent, progress.currentPassed ? 'ok' : '');
      ide.setStatus('attempts', null);
    } else refreshCheck = () => {
      const request = ++checkRequest;
      if (remaining || !progress.everPassed || progress.bonusUsed) { showCheckMode(false); return; }
      if (externalAvailability && !active.problem.files.some(file => Object.hasOwn(pending, file.id))) {
        showCheckMode(externalAvailability.bonus); return;
      }
      const sourceFiles = quiz ? [{ id: answerFileId(problem), path: 'answer.json', content: answerContent([]) }] : currentSourceFiles;
      const values = [...sourceFiles, ...projectFiles].map(f => [f.id, f.path, session.codes[f.id] ?? f.content])
        .sort(([first], [second]) => first < second ? -1 : first > second ? 1 : 0);
      showCheckMode(false, true);
      globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(values))).then(buffer => {
        if (refreshCheck !== refreshMode || request !== checkRequest) return;
        const hash = Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, '0')).join('');
        showCheckMode(hash !== progress.lastPassedHash);
      }).catch(showError);
    };
    const refreshMode = refreshCheck;
    refreshMode?.();

    // --- run view: submit and recovery ---------------------------------
    const runView = ide.clearView('run');
    const submit = action('제출 파일 만들기', async () => {
      if (preview || !canChangeProblem()) return;
      busy = true; refreshStudentCommands?.();
      try {
        await flush();
        const summary = studentSubmissionSummary(session.workspace, session.progress);
        const detail = formatStudentSubmissionReview(summary, { saveWarning: ['warn', 'err'].includes(saveState.tone) ? saveState.message : '' });
        const question = summary.incomplete ? `아직 풀지 않은 문제가 ${summary.incomplete}개 있습니다. 제출 파일을 만들까요?` : '제출 파일을 만들까요?';
        if (!await confirmAction(question, '제출 파일 만들기', { detail, warning: summary.incomplete > 0 || ['warn', 'err'].includes(saveState.tone) })) return;
        const result = await api.invoke('student:submit', { workspaceId: session.workspace.id });
        if (result) {
          if (typeof result.path === 'string' && result.path) lastSubmissionPath = result.path;
          renderSavedSubmission();
          toast(studentSubmissionSavedNotice, 'success');
        }
      } finally { busy = false; refreshStudentCommands?.(); }
    }, 'button primary compact submit-work', 'export');
    const savedSubmission = el('section', 'test-card student-saved-submission');
    function renderSavedSubmission() {
      clear(savedSubmission);
      savedSubmission.hidden = !lastSubmissionPath;
      if (!lastSubmissionPath) return;
      savedSubmission.append(el('h4', '', '마지막으로 만든 제출 파일'), el('p', 'small-muted', studentSubmissionSavedNotice),
        el('p', 'student-submission-path', lastSubmissionPath),
        action('파일 경로 복사', async () => {
          await api.invoke('clipboard:write-text', lastSubmissionPath);
          toast('제출 파일 경로를 복사했습니다.', 'success');
        }, 'button subtle full'));
    }
    renderSavedSubmission();
    const restoreAction = action('제출 파일에서 복원', () => learningTransaction(async () => {
      await flush(); const restored = await api.invoke('student:restore'); if (restored) enter(restored);
    }), 'button subtle full', 'import');
    const historyAction = action('작업 기록(되돌리기 지점) 보기', async () => {
      if (!canChangeProblem()) return; await flush(); const history = await api.invoke('student:history'), list = el('section', 'result-cards');
      if (disposed) return;
      clear(historyHost); historyHost.append(list);
      if (!history.length) list.append(el('p', 'small-muted', '아직 되돌리기 지점이 없습니다. 수업 업데이트·복원 전에 자동으로 만들어집니다.'));
      const reasons = { 'course-update': '수업 업데이트 전', 'result-restore': '제출 파일 복원 전', 'undo-restore': '되돌리기 전', 'resolve-conflict': '충돌 해결 전', 'legacy-progress-import': '이전 진도 가져오기 전' };
      for (const snapshot of history) list.append(action(`${formatWhen(snapshot.createdAt)} · ${reasons[snapshot.reason] || snapshot.reason}`, () => learningTransaction(async () => {
        await flush();
        const restored = await api.invoke('student:undo-restore', { id: snapshot.id }); if (restored) { checkDisplays.clear(); session = restored; workspace(); }
      }), 'button subtle full'));
    }, 'button subtle full', 'history');
    const legacyAction = action('기존 진도 코드 이관', () => learningTransaction(async () => {
      await flush(); const imported = await api.invoke('student:import-legacy-progress');
      if (imported) { checkDisplays.clear(); session = imported; workspace(); }
    }), 'button subtle full', 'refresh');
    const historyHost = el('div', 'stack-gap');
    if (!preview) {
      timeline = renderStudentTimeline(runView, () => api.invoke('student:timeline', { problemId }),
        { monaco, language: quiz ? null : settings.language });
      timeline.refresh();
      runView.prepend(savedSubmission);
      const recovery = el('details', 'timeline-recovery');
      const recoveryActions = el('div', 'timeline-recovery-actions');
      recoveryActions.append(restoreAction, historyAction, legacyAction, historyHost);
      recovery.append(el('summary', '', '복원 및 이관'), recoveryActions);
      runView.append(recovery);
    }
    else runView.append(el('p', 'notification', '미리보기에서는 제출과 복원을 사용하지 않습니다.'));
    const learningActions = el('div', 'ide-toolbar student-learning-actions');
    const problemIndex = problems.findIndex(x => x.problem.id === problemId);
    const navigation = el('div', 'student-problem-navigation');
    const previous = problems[problemIndex - 1]?.problem, next = problems[problemIndex + 1]?.problem;
    const previousButton = action('이전', () => moveTo(previous), 'button subtle compact', 'left');
    const nextButton = action('다음', () => moveTo(next), 'button subtle compact', 'right');
    previousButton.setAttribute('aria-label', '이전 문제'); nextButton.setAttribute('aria-label', '다음 문제');
    previousButton.title = previous ? `이전 문제 · ${previous.title}` : '첫 문제입니다.';
    nextButton.title = !next ? '마지막 문제입니다.' : session.progress[next.id].unlocked ? `다음 문제 · ${next.title}` : '다음 문제가 잠겨 있습니다. 현재 문제를 통과하면 열립니다.';
    navigation.append(previousButton, el('span', 'small-muted', `${problemIndex + 1} / ${problems.length}`), nextButton);
    // DOM order stays [title, lesson]; CSS shows the lesson as a breadcrumb above the title (teacher header).
    const heading = el('div', 'student-problem-heading');
    const headingTitle = el('h1', '', problem.title);
    headingTitle.title = problem.title;
    heading.append(headingTitle, el('p', '', active.lesson.title));
    learningActions.append(heading, statusChip);
    retrySaveButton = action('저장 다시 시도', saveNow, 'button subtle compact student-save-retry', 'warning');
    retrySaveButton.hidden = true;
    learningActions.append(retrySaveButton);
    const focusButton = action('집중 모드 전환', () => ide.toggleStudentFocus(), 'button subtle compact student-layout-toggle', 'maximize');
    const dockButton = action('설명 / AI 패널 전환', () => ide.toggleStudentDock(), 'button subtle compact student-layout-toggle', 'dock');
    const statementButton = action('문제 설명 팝업', () => ide.openProblemStatement(), 'button subtle compact student-layout-toggle', 'book');
    focusButton.title = '집중 모드 · 문제 목록과 아래 패널을 숨기고 편집기를 넓게 씁니다. 다시 누르면 원래 화면으로 돌아옵니다.';
    dockButton.title = '설명 / AI 패널 · 오른쪽 영역을 문제 설명과 클리오 AI 튜터 사이에서 전환합니다.';
    statementButton.title = '문제 설명 팝업 · 문제 설명을 별도 창으로 띄워 코드를 쓰면서 함께 봅니다.';
    submit.title = '지금까지의 답안으로 선생님께 낼 .classresult 제출 파일을 만듭니다. 제출 전에 문제별 진행 상황을 확인합니다.';
    ide.bindStudentLayoutButtons(focusButton, dockButton);
    const layoutGroup = el('div', 'student-layout-group');
    layoutGroup.setAttribute('role', 'group');
    layoutGroup.setAttribute('aria-label', '화면 배치');
    layoutGroup.append(focusButton, dockButton, statementButton);
    learningActions.append(layoutGroup);
    // Offline lessons submit with the .classresult file; online lessons submit online and keep the file
    // as a secondary "더 보기" item.
    if (!preview && !activeCloudEnrollment) learningActions.append(submit);
    if (!preview && activeCloudEnrollment) {
      submit.className = 'button subtle compact';
      submit.title = '온라인 제출과 별도로 .classresult 제출 파일을 만듭니다. 네트워크가 안 될 때 선생님께 파일로 전달할 수 있습니다.';
      learningActions.classList.add('student-online-actions');
      stopWorkspaceSync?.();
      stopWorkspaceSync = mountOnlineLessonSyncControl(learningActions, {
        cloud: activeCloudEnrollment,
        onSync: syncActiveCloudLesson
      });
      stopCloudLearningControls?.dispose?.();
      stopCloudLearningControls = mountCloudLearningControls(learningActions, {
        onOpenSubmit: async () => {
          if (pendingConflicts.has(selected)) return openPendingConflictsDialog();
          const problemId = selected;
          await openOnlineSubmitDialog({
            client: learningClient,
            enrollmentId: activeCloudEnrollment.enrollmentId,
            currentProblemId: problemId,
            // The window opens first and shows its loading state while the last code is sent.
            prepare: async isOpen => {
              await flushCloudDraft({ reason: 'flush', problemId }).catch(() => {});
              if (!isOpen() || !pendingConflicts.has(problemId)) return true;
              openPendingConflictsDialog();
              return false;
            }
          });
        },
        onOpenHistory: () => openSubmissionHistoryDialog({
          client: learningClient,
          enrollmentId: activeCloudEnrollment.enrollmentId,
          problems: problems.map(p => p.problem),
          onResubmit: targetProblemId => openOnlineSubmitDialog({
            client: learningClient,
            enrollmentId: activeCloudEnrollment.enrollmentId,
            currentProblemId: targetProblemId
          })
        }),
        onOpenAnnouncements: () => {
          const wsId = activeCloudEnrollment.workspaceId || session?.workspace?.id;
          if (!wsId) { toast('강의 정보를 찾지 못했습니다. [최신 내용 받기]를 누른 뒤 다시 시도하세요.', 'warning'); return; }
          return openAnnouncementsDialog({ client: learningClient, cloudWorkspaceId: wsId });
        },
        onRetryQueue: async () => {
          const res = await learningClient.retryQueue(activeCloudEnrollment.enrollmentId);
          if (!res?.ok) { toast(formatLearningError(res?.error), 'error'); return; }
          toast(res.remaining ? `${res.processed}건을 보냈고 ${res.remaining}건이 남아 있습니다. 연결되면 자동으로 다시 보냅니다.` : '보내지 못한 기록을 모두 보냈습니다.', res.remaining ? 'warning' : 'success');
        },
        onOpenConflicts: () => openPendingConflictsDialog(),
        extraMenuItems: [submit],
        onRetrySave: async () => {
          const res = await flushCloudDraft({ reason: 'manual', problemId: selected });
          if (!res?.ok && res?.error) toast(formatLearningError(res.error), 'error');
          else if (res?.saved) toast('온라인에 저장했습니다.', 'success');
        }
      });
      stopCloudLearningControls.update(cloudLearningState);
    }
    learningActions.append(navigation);
    ide.problemHeader.append(learningActions);
    for (const conflict of (session.conflicts || []).filter(c => c.problemId === selected)) {
      const compare = el('section', 'answer-card conflict-card');
      compare.append(el('h3', '', `업데이트 충돌 · ${conflict.path}`), el('p', 'small-muted', '새 시작 코드'),
        el('pre', 'code-preview', conflict.incomingStarter), el('p', 'small-muted', '보존한 학생 코드'), el('pre', 'code-preview', conflict.studentCode));
      for (const [useIncoming, label] of [[false, '내 코드 유지'], [true, '새 시작 코드 적용']]) compare.append(action(label, () => learningTransaction(async () => {
        await flush(); session = await api.invoke('student:resolve-conflict', { fileId: conflict.fileId, useIncoming }); checkDisplays.delete(problemId); workspace();
      }), 'button subtle'));
      ide.view('properties').append(compare);
    }

    // --- menus and status ----------------------------------------------
    refreshMenus = () => ide.setMenus([
      { label: '파일', icon: 'file', items: [
        { label: '학습 파일 저장', icon: 'save', shortcutKey: 'save', shortcut: readIdeSettings().shortcuts.save, disabled: () => busy || !!ideEditing, run: saveNow },
        { label: '제출 파일 만들기', icon: 'export', run: () => submit.click(), disabled: () => preview || !canChangeProblem() },
        { separator: true },
        { label: '수업 업데이트 (선생님의 새 파일)…', icon: 'import', disabled: () => preview || !canChangeProblem(), run: () => learningTransaction(async () => {
          await flush(); finishLessonUpdate(await api.invoke('student:import'));
        }) },
        // An online lesson opens with the account: there is no password to change, and a copy could not be opened elsewhere.
        ...(activeCloudEnrollment ? [] : [{ label: '학습 파일 사본 저장…', icon: 'save', disabled: () => preview || !canChangeProblem(), run: () => learningTransaction(async () => { await flush(); const saved = await fileOp('save-copy'); if (saved) toast(`사본을 저장했습니다: ${saved}`, 'success'); }) },
        { separator: true },
        { label: '비밀번호 변경…', icon: 'lock', disabled: () => preview || !canChangeProblem(), run: () => learningTransaction(async () => { await flush(); const changed = await askChangePassword(api.invoke); if (changed) { file = changed; toast('비밀번호를 바꿨습니다.', 'success'); } }) },
        { label: file?.remembered ? '이 PC에 저장한 로그인 지우기' : '이 PC에 로그인 정보 저장', icon: 'key', disabled: () => preview || !canChangeProblem() || (!file?.remembered && !file?.canRemember), run: () => learningTransaction(async () => {
          await flush(); file = await fileOp('remember-login', { remember: !file?.remembered });
          toast(file.remembered ? '이 PC에서는 다음부터 로그인 없이 엽니다.' : '이 PC에 저장한 로그인을 지웠습니다.', 'success'); workspace();
        }) }]),
        { separator: true },
        { label: preview ? '미리보기 닫기' : activeCloudEnrollment ? '강의 닫고 처음 화면으로' : '다른 수업 파일 열기 / 닫기', disabled: () => !canChangeProblem(), run: () => learningTransaction(async () => { if (preview) window.close(); else await home(); }) }
      ] },
      ...(!theory ? [{ label: '실행', icon: 'play', items: [
        ...(codeProblem ? [{ label: '코드 실행', icon: 'play', disabled: () => !canExecute(false), shortcutKey: 'run', shortcut: shortcuts.run, run: () => execute(false) }] : []),
        ...(manualCheck ? [{ label: checkLabel, icon: 'check', disabled: () => !canExecute(true), shortcutKey: 'check', shortcut: shortcuts.check, run: () => execute(true) }] : []),
        { label: '처음부터 다시 풀기…', disabled: () => !canChangeProblem(), run: () => reopen(true) },
        ...(runConsole?.supportsRebuild ? [{ label: '다시 빌드 후 실행', disabled: () => !canExecute(false), shortcut: 'Ctrl+F5', run: () => { if (!canExecute(false)) return; ide.showPanelTab('console'); runConsole.run({ rebuild: true }); } }] : []),
        ...(codeProblem ? [{ label: '실행 중지', icon: 'stop', disabled: () => !canStop(), shortcutKey: 'stop', shortcut: shortcuts.stop, run: () => { if (canStop()) return runConsole.stop(); } },
        { separator: true }, { label: '실행 환경 관리…', run: () => openAppSettings({ role: 'student', focus: 'runtime' }) }] : [])
      ] }] : []),
      { label: '보기', icon: 'panel', items: [
        { label: '문제 목록', icon: 'book', run: () => ide.showView('explorer') },
        ...(codeProblem ? [{ label: '프로젝트 탐색기', icon: 'folderOpen', run: () => ide.showView('project') }] : []),
        { label: '학습 기록', icon: 'history', run: () => ide.showView('run') },
        { label: '문제 설명 팝업 열기', icon: 'book', run: () => ide.openProblemStatement() },
        { separator: true },
        { label: '사이드바 표시/숨기기', shortcut: 'Ctrl+B', run: ide.toggleSidebar },
        { label: '패널 표시/숨기기', shortcut: 'Ctrl+J', run: ide.togglePanel },
        { label: '명령 팔레트', shortcutKey: 'palette', shortcut: 'Ctrl+Shift+P', run: () => ide.openPalette() },
        { label: '사이드바 좌우 이동', run: () => { ide.dockSidebar(ide.settings.panelSide === 'left' ? 'right' : 'left'); } },
        { separator: true },
        { label: '집중 모드 전환', run: () => ide.toggleStudentFocus() },
        { label: '설명 / AI 패널 전환', run: () => ide.toggleStudentDock() },
        ...(codeProblem ? [{ label: '콘솔', icon: 'terminal', run: () => ide.showPanelTab('console') }, { label: '진단', icon: 'warning', run: () => ide.showPanelTab('diagnostics') }] : []),
        ...(!noLocalCheck ? [{ label: '테스트 결과', icon: 'checkCircle', run: () => ide.showPanelTab('tests') }] : [])
      ] },
    ]);
    refreshStudentCommands = () => {
      if (disposed) return;
      if (runButton) runButton.disabled = !canExecute(false);
      checkButton.disabled = !manualCheck || !canExecute(true);
      if (quizButton) quizButton.disabled = !manualCheck || !canExecute(true);
      resetButton.disabled = resetToolButton.disabled = !canChangeProblem();
      submit.disabled = preview || !canChangeProblem();
      if (retrySaveButton) retrySaveButton.disabled = busy || !!ideEditing;
      for (const button of [restoreAction, historyAction, legacyAction]) button.disabled = !canChangeProblem();
      previousButton.disabled = !canChangeProblem() || !previous || !session.progress[previous.id]?.unlocked;
      nextButton.disabled = !canChangeProblem() || !next || !session.progress[next.id]?.unlocked;
      for (const button of reviewNavigation) button.disabled = !canChangeProblem();
      // changed() ignores edits during transactions: lock actual inputs as well as commands.
      workbench?.setStudentLocked(busy || !!session.progress[problemId]?.currentPassed);
      if (quizAnswerHost) quizAnswerHost.inert = busy;
      workbench?.setStudentCommandAvailability({ run: canExecute(false), check: manualCheck && canExecute(true), stop: canStop() });
      refreshMenus();
    };
    refreshStudentCommands();
    ide.setStatus('problem', `${active.lesson.title} · ${problem.title}`);
    ide.setStatus('progress', assessmentOnly ? '평가 · 교사 채점' : problem.deferredGrading ? '추후 채점' : progress.currentPassed ? (theory ? '읽기 완료' : '정답') : progress.needsCheck ? '재확인 필요' : problemListStatus(progress, settings.attemptLimit, true) === 'spent' && !theory ? '확인 기회 소진' : '진행 중',
      { tone: !noLocalCheck && progress.currentPassed ? 'ok' : !noLocalCheck && progress.needsCheck ? 'warn' : '', icon: !noLocalCheck && progress.currentPassed ? 'check' : undefined });
    status(saveState.message, saveState.tone);
    if (session.selectedProblem !== selected) save().catch(showError);
  }
  studentRoots.set(root, beginLearning);
  globalThis.classtimeSettingsScope = preview ? 'preview' : 'student-local';
  if (preview) { session = await api.invoke('student:current'); workspace(); }
  else {
    await beforeStart?.();
    await beginLearning();
    enableFileDrop('.classtime 수업 파일을 여기에 놓으세요.', async (names, open) => {
      if (names.length !== 1 || !/\.classtime$/i.test(names[0])) throw new Error('.classtime 수업 파일을 한 개씩 놓아 주세요.');
      if (busy || runConsole?.running) throw new Error('실행을 마친 뒤 수업 파일을 다시 놓아 주세요.');
      await flush();
      const dropped = await open();
      if (dropped?.lesson) await openInfo(dropped.lesson);
    });
  }
}
