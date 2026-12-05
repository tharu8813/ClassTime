'use strict';
const { openWorkspace } = require('../core/workspace-store.cjs');
const { changeSourceFile, reopenProblem, newSession, updateCodes, locate, sources, beginAttempt, finishAttempt, availability, checkMode, feedback } = require('../core/learning.cjs');
const { supportsGrading } = require('../core/runtime/judge.cjs');
const { isQuiz } = require('../core/quiz.cjs');
const { projectAssessment, noLocalCheck } = require('../core/assessment-policy.cjs');
const { executeLearningProblem } = require('../core/runtime/problem-execution.cjs');
function registerPreviewHandlers(ipcMain, workspaceApi, getToolchains, createWindow) {
  const previews = new Map();
  const requirePreview = event => { const preview = previews.get(event.sender.id); if (!preview) throw new Error('학생 미리보기 창에서만 사용할 수 있습니다.'); return preview; };
  ipcMain.handle('workspace:preview', async (event, p) => {
    const workspace = openWorkspace(workspaceApi.getFilename()).workspace;
    for (const lesson of workspace.lessons) for (const problem of lesson.problems) {
      problem.teacherNotes = '';
      delete problem.referenceCode;
      projectAssessment(problem);
    }
    const session = newSession({ id: 'preview', name: '학생 미리보기', className: '미리보기', number: '0' }, workspace,
      { id: 'preview', contentHash: '0'.repeat(64), metadata: { workspaceId: workspace.id, contentVersion: 1 } });
    if (p?.problemId && session.progress[p.problemId]) { session.progress[p.problemId].unlocked = true; session.selectedProblem = p.problemId; }
    const win = createWindow(event.sender.getOwnerBrowserWindow());
    const id = win.webContents.id;
    previews.set(id, { session, execution: null });
    win.on('closed', () => { previews.get(id)?.execution?.abort(); previews.delete(id); });
    return true;
  });
  ipcMain.handle('preview:info', event => { const preview = requirePreview(event); return { preview: true, profile: preview.session.profile, workspaceId: preview.session.workspace.id }; });
  for (const name of ['open', 'current']) ipcMain.handle(`preview:${name}`, event => structuredClone(requirePreview(event).session));
  ipcMain.handle('preview:save', (event, p) => {
    const { session } = requirePreview(event); updateCodes(session, p?.codes);
    if (p?.selectedProblem && locate(session, p.selectedProblem).progress.unlocked) session.selectedProblem = p.selectedProblem;
    return { session: structuredClone(session) };
  });
  ipcMain.handle('preview:source-file', (event, p) => {
    const preview = requirePreview(event);
    if (preview.execution) throw new Error('정답 확인 중입니다.');
    return { session: structuredClone(changeSourceFile(preview.session, p?.problemId, p?.fileId, p?.operation, p?.name)) };
  });
  ipcMain.handle('preview:reopen-problem', (event, p) => {
    const preview = requirePreview(event);
    if (preview.execution) throw new Error('정답 확인 중입니다.');
    if (p?.reset !== true && p?.reset !== false) throw new Error('잘못된 초기화 요청입니다.');
    return { session: structuredClone(reopenProblem(preview.session, p.problemId, p.reset)) };
  });
  ipcMain.handle('preview:stop', event => { requirePreview(event).execution?.abort(); return true; });
  for (const mode of ['run', 'check']) ipcMain.handle(`preview:${mode}`, async (event, p) => {
    const preview = requirePreview(event), { session } = preview;
    if (preview.execution) throw new Error('이미 실행 중입니다.');
    const { lesson, problem, settings } = locate(session, p?.problemId);
    if (!session.progress[problem.id].unlocked) throw new Error('잠긴 문제입니다.');
    if (mode === 'check' && noLocalCheck(problem)) throw new Error('추후 채점 또는 평가 문제입니다.');
    if (problem.externalIde?.enabled && problem.externalIde.database?.engine !== 'none' && problem.externalIde.database?.engine) throw new Error('DB 연동 문제는 교사 편집기에서 실행하세요.');
    const quiz = isQuiz(problem);
    if (quiz && mode !== 'check') throw new Error('객관식·빈칸·단답형 문제는 실행하지 않습니다. [정답 확인]을 누르세요.');
    if (!quiz && !supportsGrading(settings.language)) throw new Error('학생 미리보기 실행과 채점은 Java·Python·C#·C·C++를 지원합니다.');
    if (!quiz && !problem.tests.length && mode === 'check') throw new Error('채점 테스트가 없습니다.');
    const attempt = mode === 'check' && checkMode(session, problem.id) === 'official' ? beginAttempt(session, problem.id) : null;
    const controller = new AbortController(); preview.execution = controller;
    try {
      let result;
      if (problem.externalIde?.enabled) {
        const { gradingFiles } = require('../core/external-ide/project-sync.cjs');
        const { judgeExternal } = require('../core/external-ide/judge.cjs');
        const manualRun = mode === 'run';
        try {
          result = await judgeExternal({ workspace: session.workspace, lesson, problem, settings, toolchains: getToolchains(), signal: controller.signal,
            files: gradingFiles({ workspace: session.workspace, lesson, problem, sources: sources(session, problem), snapshot: null }),
            tests: manualRun ? [{ id: 'manual-run', type: 'console', input: String(p.input ?? ''), expectedOutput: '', compareOutput: false, required: true, weight: 1 }] : problem.tests,
            tools: { manualRun, visible: manualRun && (settings.language === 'csharp' ? problem.externalIde.csharp?.projectType !== 'console' : problem.externalIde.java?.projectType === 'swing') } });
          if (manualRun) result = result.details?.[0] || { exitCode: -1, error: result.error };
        } catch (error) { result = { passed: false, score: null, infrastructure: true, details: [], error: error.message }; }
      } else result = await executeLearningProblem({ workspace: session.workspace, problem,
        files: attempt?.files || sources(session, problem), settings, toolchains: getToolchains(),
        signal: controller.signal, checking: mode === 'check', input: p.input });
      if (attempt) finishAttempt(session, problem.id, attempt.id, result);
      return { result: mode === 'check' ? feedback(result, settings.feedback) : result, practice: mode === 'check' && !attempt,
        session: structuredClone(session), availability: availability(session, problem.id) };
    } finally { preview.execution = null; }
  });
}
module.exports = { registerPreviewHandlers };
