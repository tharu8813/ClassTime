'use strict';
// R3 run sessions over IPC (docs/RUNTIME_DESIGN.md §3.2):
//   run:start {problemId, lessonId?, config: {args?, mainClass?, input?, rebuild?}} → {runId}
//   run:input {runId, text} · run:eof {runId} · run:stop {runId}
//   run:event (main → renderer) {runId, seq, type, data}
// The app decides what a problemId means (student: the opened lesson's code; teacher: the
// workspace's starter files) through `resolve`; the renderer never sends code or a language.
const path = require('node:path');
const { createRunSessionManager } = require('../core/runtime/run-session.cjs');
const { createBuildCache } = require('../core/runtime/build-cache.cjs');

function sanitizeConfig(config) {
  const c = config && typeof config === 'object' ? config : {};
  const args = Array.isArray(c.args) ? c.args.slice(0, 50).map(a => String(a).slice(0, 1000)) : [];
  return {
    args,
    ...(typeof c.mainClass === 'string' && /^[\w.$]{1,200}$/.test(c.mainClass) ? { mainClass: c.mainClass } : {}),
    ...(typeof c.input === 'string' ? { input: c.input.slice(0, 100_000) } : {}),
    rebuild: c.rebuild === true
  };
}

/**
 * @param resolve  async (payload) → { owner, problemId, language, files, libraries, settings } (throws with a message for the user)
 * @param canStart () → throws when a check/grading is running
 */
function registerRunHandlers(ipcMain, { userData, getToolchains, resolve, canStart = () => {}, liveDiagnostics = false }) {
  const cache = createBuildCache({ root: path.join(userData, 'builds') });
  const watchedSenders = new WeakSet();
  let sender = null, starting = false, clearingCache = false, diagnosis = null;
  const manager = createRunSessionManager({ cache, getToolchains,
    emit: event => { if (sender && !sender.isDestroyed?.()) sender.send('run:event', event); } });
  async function stopDiagnostics() {
    if (!diagnosis) return;
    diagnosis.controller.abort();
    await diagnosis.done.catch(() => {});
  }
  if (liveDiagnostics) ipcMain.handle('run:diagnose', async (_event, payload) => {
    if (starting || clearingCache || manager.running || diagnosis) return { busy: true };
    try { canStart(); } catch { return { busy: true }; }
    const controller = new AbortController();
    const done = Promise.resolve().then(async () => {
      const { owner, ...request } = await resolve(payload || {});
      if (request.externalRun) return { items: [], message: '외부 프로젝트는 실행 시 빌드 진단을 표시합니다.' };
      const toolchains = getToolchains();
      const result = await cache.prepare({ ...request, owner: `diagnostics-${owner}`, toolchains,
        diagnosticsOnly: true, csharpMethodsOnly: request.language === 'csharp', signal: controller.signal,
        batch: options => require('../core/windows-sandbox.cjs').runInSandbox({ ...options, helper: toolchains.sandboxHelper }) });
      if (controller.signal.aborted) return { busy: true };
      return { items: result.diagnostics.slice(0, 100), message: !result.ok && !result.diagnostics.length ? result.output.slice(0, 1000) : '' };
    });
    diagnosis = { controller, done };
    try { return await done; } finally { diagnosis = null; }
  });
  ipcMain.handle('run:start', async (event, payload) => {
    if (clearingCache) throw new Error('빌드 캐시를 비운 뒤 실행하세요.');
    if (starting) throw new Error('프로그램 실행을 준비하고 있습니다.');
    canStart();
    starting = true;
    try {
      await stopDiagnostics();
      const request = await resolve(payload || {});
      canStart();
      if (!['java', 'python', 'csharp', 'c', 'cpp'].includes(request.language)) throw new Error('대화형 실행은 Java·Python·C#·C·C++ 문제에서 사용할 수 있습니다.');
      // Retire the old run before changing the event destination.
      await manager.stopAll();
      sender = event.sender;
      const owner = sender;
      if (owner && !watchedSenders.has(owner)) {
        watchedSenders.add(owner);
        owner.once?.('destroyed', () => { if (sender === owner) { sender = null; void manager.stopAll(); } });
      }
      return await manager.start({ ...request, config: sanitizeConfig(payload?.config) });
    } finally {
      starting = false;
    }
  });
  const ownsRun = event => !!sender && event?.sender === sender;
  ipcMain.handle('run:input', (event, p) => ownsRun(event) && manager.input(String(p?.runId ?? ''), String(p?.text ?? '')));
  ipcMain.handle('run:eof', (event, p) => ownsRun(event) && manager.eof(String(p?.runId ?? '')));
  ipcMain.handle('run:stop', (event, p) => ownsRun(event) && manager.stop(p?.runId ? String(p.runId) : undefined));
  // App settings › 저장 위치: the build cache (compiled programs of interactive runs) can be emptied.
  ipcMain.handle('run:cache-size', async () => ({ bytes: await cache.size() }));
  ipcMain.handle('run:cache-clear', async () => {
    if (starting || manager.running) throw new Error('프로그램 실행을 멈춘 뒤 빌드 캐시를 비우세요.');
    if (clearingCache) throw new Error('빌드 캐시를 비우고 있습니다.');
    clearingCache = true;
    try {
      await stopDiagnostics();
      await cache.clear();
      return { bytes: 0 };
    } finally {
      clearingCache = false;
    }
  });
  return { manager, cache, stopDiagnostics, stopAll: () => Promise.all([manager.stopAll(), stopDiagnostics()]), get running() { return manager.running; } };
}

module.exports = { registerRunHandlers, sanitizeConfig };
