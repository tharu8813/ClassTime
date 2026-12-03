'use strict';
// Watches the Eclipse / Visual Studio project folders of the open lesson (C5) and calls back,
// debounced, when a file a scan would read changes. IDEs save in bursts (designer + .resx + .csproj),
// so one sync runs after the folder has been quiet for a moment.
const fs = require('node:fs');
const { watchedPath } = require('../core/external-ide/project-sync.cjs');

function createProjectWatcher({ onChange, debounceMs = 400, watch = (root, listener) => fs.watch(root, { recursive: true }, listener) } = {}) {
  const watchers = new Map(); // problemId → { root, handle, timer }
  function unwatch(problemId) {
    const item = watchers.get(problemId); if (!item) return;
    clearTimeout(item.timer); try { item.handle.close(); } catch {}
    watchers.delete(problemId);
  }
  function schedule(problemId) {
    const item = watchers.get(problemId); if (!item) return;
    clearTimeout(item.timer);
    item.timer = setTimeout(() => { if (watchers.get(problemId) === item) Promise.resolve().then(() => onChange(problemId)).catch(() => {}); }, debounceMs);
  }
  return {
    watch(problemId, root) {
      const current = watchers.get(problemId);
      if (current?.root === root) return true;
      unwatch(problemId);
      let handle;
      try { handle = watch(root, (_type, filename) => { if (watchedPath(filename ? String(filename) : '')) schedule(problemId); }); }
      catch { return false; }
      const item = { root, handle, timer: null };
      handle.on?.('error', () => { if (watchers.get(problemId) === item) unwatch(problemId); });
      watchers.set(problemId, item);
      return true;
    },
    unwatch,
    clear() { for (const id of [...watchers.keys()]) unwatch(id); },
    watching(problemId) { return watchers.has(problemId); },
    get size() { return watchers.size; }
  };
}

module.exports = { createProjectWatcher };
