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
function registerRunHandlers(ipcMain, { userData, getToolchains, resolve, canStart = () => {} }) {
  const cache = createBuildCache({ root: path.join(userData, 'builds') });
  let sender = null;
  const manager = createRunSessionManager({ cache, getToolchains,
    emit: event => { if (sender && !sender.isDestroyed?.()) sender.send('run:event', event); } });
  ipcMain.handle('run:start', async (event, payload) => {
    canStart();
    const request = await resolve(payload || {});
    canStart();
    if (!['java', 'python', 'csharp', 'c', 'cpp'].includes(request.language)) throw new Error('대화형 실행은 Java·Python·C#·C·C++ 문제에서 사용할 수 있습니다.');
    sender = event.sender;
    return manager.start({ ...request, config: sanitizeConfig(payload?.config) });
  });
  ipcMain.handle('run:input', (_event, p) => manager.input(String(p?.runId ?? ''), String(p?.text ?? '')));
  ipcMain.handle('run:eof', (_event, p) => manager.eof(String(p?.runId ?? '')));
  ipcMain.handle('run:stop', (_event, p) => manager.stop(p?.runId ? String(p.runId) : undefined));
  return { manager, cache, stopAll: () => manager.stopAll(), get running() { return manager.running; } };
}

module.exports = { registerRunHandlers, sanitizeConfig };
