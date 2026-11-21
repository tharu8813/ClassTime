export function editorStateKey(workspaceId, problemId) {
  return workspaceId ? `classtime.editor.${JSON.stringify([globalThis.classtimeSettingsScope || 'teacher', workspaceId, problemId])}` : null;
}
export function readEditorState(key, files, storage = globalThis.localStorage) {
  const state = { selectedFileId: null, files: {} };
  if (!key) return state;
  try {
    const saved = JSON.parse(storage?.getItem(key) || '{}');
    const ids = new Set(files.map(file => file.id));
    if (ids.has(saved.selectedFileId)) state.selectedFileId = saved.selectedFileId;
    for (const file of files) {
      const view = saved.files?.[file.id];
      if (view && ['lineNumber', 'column'].every(name => Number.isSafeInteger(view[name]) && view[name] > 0 && view[name] <= 10_000_000)
        && ['scrollTop', 'scrollLeft'].every(name => Number.isFinite(view[name]) && view[name] >= 0 && view[name] <= 10_000_000)) state.files[file.id] = view;
    }
  } catch { /* A damaged or unavailable UI preference must not prevent editing. */ }
  return state;
}
export function writeEditorState(key, state, storage = globalThis.localStorage) {
  if (!key) return;
  try { storage?.setItem(key, JSON.stringify(state)); } catch { /* Code saving is independent of optional view preferences. */ }
}
