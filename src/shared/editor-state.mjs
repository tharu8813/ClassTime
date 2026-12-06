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
    if (Array.isArray(saved.openFileIds)) state.openFileIds = [...new Set(saved.openFileIds.filter(id => ids.has(id)))];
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

export function readTutorHints(key, files, storage = globalThis.localStorage) {
  if (!key) return [];
  try {
    const hints = JSON.parse(storage?.getItem(key) || '[]');
    if (!Array.isArray(hints)) return [];
    return hints.filter(hint => hint && files.some(file => file.path === hint.file) &&
      typeof hint.source === 'string' && hint.source.length > 0 &&
      ['startLine', 'startColumn', 'endLine', 'endColumn'].every(key => Number.isSafeInteger(hint[key]) && hint[key] > 0))
      .map(({ file, source, startLine, startColumn, endLine, endColumn, note, noteOffset, noteSize, kind, groupId, order }) => ({
        file, source, startLine, startColumn, endLine, endColumn,
        ...(['diagnosis', 'relation', 'flow', 'question', 'bookmark', 'focus', 'hint', 'checklist', 'trace', 'structure', 'concept', 'error-trace', 'compare', 'understanding', 'review', 'practice'].includes(kind) ? { kind } : {}),
        ...(typeof groupId === 'string' && /^[a-f0-9-]{36}$/i.test(groupId) && Number.isInteger(order) && order >= 0 && order < 8 ? { groupId, order } : {}),
        ...(typeof note === 'string' && note ? { note } : {}),
        ...(Number.isFinite(noteOffset?.x) && Number.isFinite(noteOffset?.y) ? { noteOffset } : {}),
        ...(Number.isFinite(noteSize?.width) && noteSize.width > 0 && Number.isFinite(noteSize?.height) && noteSize.height > 0 ? { noteSize } : {})
      }));
  } catch { return []; }
}
