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
const { supportsLanguage } = require('../core/runtime/language-contract.cjs');

const { sanitizeConfig, sanitizeStart, sanitizeInput, sanitizeRunId, sanitizeStopId, cacheSize, diagnoseResult } = require('../core/runtime/run-request-contract.cjs');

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
      const { owner, ...request } = await resolve(sanitizeStart(payload));
      if (request.externalRun) return { items: [], message: '외부 프로젝트는 실행 시 빌드 진단을 표시합니다.' };
      const toolchains = getToolchains();
      try {
        return await cache.withPrepared({ ...request, owner: `diagnostics-${owner}`, toolchains,
          diagnosticsOnly: true, csharpMethodsOnly: request.language === 'csharp', signal: controller.signal,
          batch: options => require('../core/windows-sandbox.cjs').runInSandbox({ ...options, helper: toolchains.sandboxHelper }) }, result => {
          if (controller.signal.aborted) return { busy: true };
          return diagnoseResult(result);
        }, { fallbackOnBusy: true, waitMs: 1000 });
      } catch (error) {
        if (controller.signal.aborted) return { busy: true };
        throw error;
      }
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
      const normalized = sanitizeStart(payload);
      const request = await resolve(normalized);
      canStart();
      if (!supportsLanguage(request.language)) throw new Error('대화형 실행은 Java·Python·C#·C·C++ 문제에서 사용할 수 있습니다.');
      // Finish the previous run while its original console is still the event recipient.
      await manager.stopAll();
      canStart();
      sender = event.sender;
      const owner = sender;
      if (owner && !watchedSenders.has(owner)) {
        watchedSenders.add(owner);
        owner.once?.('destroyed', () => { if (sender === owner) { sender = null; void manager.stopAll(); } });
      }
      return await manager.start({ ...request, config: normalized.config });
    } finally {
      starting = false;
    }
  });
  const ownsRun = event => !!sender && event?.sender === sender;
  ipcMain.handle('run:input', (event, p) => { if (!ownsRun(event)) return false; const { runId, text } = sanitizeInput(p); return manager.input(runId, text); });
  ipcMain.handle('run:eof', (event, p) => ownsRun(event) && manager.eof(sanitizeRunId(p)));
  ipcMain.handle('run:stop', (event, p) => ownsRun(event) && manager.stop(sanitizeStopId(p)));
  // App settings › 저장 위치: the build cache (compiled programs of interactive runs) can be emptied.
  ipcMain.handle('run:cache-size', async () => cacheSize(await cache.size()));
  ipcMain.handle('run:cache-clear', async () => {
    if (starting || manager.running) throw new Error('프로그램 실행을 멈춘 뒤 빌드 캐시를 비우세요.');
    if (clearingCache) throw new Error('빌드 캐시를 비우고 있습니다.');
    clearingCache = true;
    try {
      await stopDiagnostics();
      await cache.clear();
      return cacheSize(0);
    } finally {
      clearingCache = false;
    }
  });
  return { manager, cache, stopDiagnostics, stopAll: () => Promise.all([manager.stopAll(), stopDiagnostics()]), get running() { return manager.running; } };
}

module.exports = { registerRunHandlers, sanitizeConfig };
