import { completionEnabled, readIdeSettings } from './shared/ide-settings.mjs';
// Monaco <-> local Eclipse JDT LS. Transport is Electron IPC, not HTTP/WebSocket.
const KIND_MAP = {
  1: 'Text', 2: 'Method', 3: 'Function', 4: 'Constructor', 5: 'Field',
  6: 'Variable', 7: 'Class', 8: 'Interface', 9: 'Module', 10: 'Property',
  11: 'Unit', 12: 'Value', 13: 'Enum', 14: 'Keyword', 15: 'Snippet',
  16: 'Color', 17: 'File', 18: 'Reference', 19: 'Folder', 20: 'EnumMember',
  21: 'Constant', 22: 'Struct', 23: 'Event', 24: 'Operator', 25: 'TypeParameter'
};
const SEVERITY = { 1: 'Error', 2: 'Warning', 3: 'Info', 4: 'Hint' };
function convertRange(range) {
  return { startLineNumber: range.start.line + 1, startColumn: range.start.character + 1,
    endLineNumber: range.end.line + 1, endColumn: range.end.character + 1 };
}
export function convertCompletion(monaco, item, wordRange) {
  if (!item || typeof item.label !== 'string') return null;
  const edit = item.textEdit;
  const ordinary = edit && edit.range && typeof edit.newText === 'string';
  const editRange = ordinary ? convertRange(edit.range) : wordRange;
  const insertText = ordinary ? edit.newText : (item.insertText ?? item.label);
  const kind = monaco.languages.CompletionItemKind[KIND_MAP[item.kind] || 'Text'];
  const detail = typeof item.detail === 'string' ? item.detail : '';
  const documentation = typeof item.documentation === 'string'
    ? item.documentation : (item.documentation?.value || '');
  return { label: item.label, kind, detail, documentation, range: editRange,
    insertText: String(insertText), filterText: item.filterText || undefined,
    sortText: item.sortText || undefined,
    insertTextRules: item.insertTextFormat === 2
      ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
    additionalTextEdits: Array.isArray(item.additionalTextEdits)
      ? item.additionalTextEdits.filter(e => e.range && typeof e.newText === 'string')
        .map(e => ({ range: convertRange(e.range), text: e.newText }))
      : undefined };
}
export function diagnosticsToMarkers(monaco, diagnostics = []) {
  return diagnostics.map(d => ({
    severity: monaco.MarkerSeverity[SEVERITY[d.severity] || 'Info'],
    message: d.message || 'Java 문제 발견', source: d.source || 'JDT LS',
    code: d.code == null ? undefined : String(d.code),
    ...convertRange(d.range)
  }));
}
export function setupJavaLsp(monaco, api) {
  let active = false, current = null, unsub = null, timer = null, opening = null;
  const markers = new Map();
  const markerOwner = 'jdtls';
  function clearMarkers() {
    const context = current?.context;
    for (const path of markers.keys()) {
      const model = context.modelForPath(path);
      if (model && !model.isDisposed()) monaco.editor.setModelMarkers(model, markerOwner, []);
    }
    markers.clear();
  }
  function synchronize(includeLibraries = false) {
    clearTimeout(timer); timer = null;
    const { context } = current;
    const files = context.files().filter(file => file.path.endsWith('.java'))
      .map(({ path, content }) => ({ path, content }));
    const request = api.invoke('java:lsp:open', { project: context.id, files,
      ...(includeLibraries ? { libraries: context.libraries } : {}) });
    opening = request;
    request.then(status => {
      if (current?.context !== context || opening !== request) return;
      active = !!status?.ready;
      current.onStatus(status);
    }).catch(error => {
      if (current?.context !== context || opening !== request) return;
      active = false;
      clearMarkers();
      current.onStatus({ ready: false, reason: error.message });
    }).finally(() => { if (opening === request) opening = null; });
    return request;
  }
  async function query(channel, model, position) {
    const target = current;
    if (target?.model !== model || model.isDisposed()) return null;
    const version = model.getVersionId?.();
    if (timer !== null) synchronize();
    await opening;
    if (!active || current !== target || model.isDisposed() || model.getVersionId?.() !== version) return null;
    const result = await api.invoke(channel, { project: target.context.id, path: target.path,
      text: model.getValue(), line: position.lineNumber - 1, character: position.column - 1 });
    return active && current === target && !model.isDisposed() && model.getVersionId?.() === version ? result : null;
  }
  monaco.languages.registerCompletionItemProvider('java', {
    triggerCharacters: ['.'],
    async provideCompletionItems(currentModel, position, context, token) {
      const enabled = () => {
        const settings = readIdeSettings();
        return completionEnabled(settings, 'java') && (!context?.triggerCharacter || settings.completionOptions.triggerCharacters);
      };
      if (current?.model !== currentModel || token?.isCancellationRequested || !enabled()) return { suggestions: [] };
      const word = currentModel.getWordUntilPosition(position);
      const range = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber,
        startColumn: word.startColumn, endColumn: word.endColumn };
      try {
        const raw = await query('java:lsp:complete', currentModel, position);
        if (token?.isCancellationRequested || !enabled()) return { suggestions: [] };
        const prefs = readIdeSettings().completionOptions;
        return { suggestions: (raw || []).filter(item => item &&
          (prefs.snippets || (item.kind !== 15 && item.insertTextFormat !== 2)) &&
          (prefs.keywords || item.kind !== 14) &&
          (prefs.wordBased || ![5, 6].includes(item.kind)))
          .map(item => convertCompletion(monaco, item, range)).filter(Boolean) };
      } catch (_) { return { suggestions: [] }; }
    }
  });
  if (typeof api.onJavaDiagnostics === 'function') {
    unsub = api.onJavaDiagnostics(payload => {
      if (!current || current.context.id !== payload?.project || !Array.isArray(payload.diagnostics)) return;
      const values = diagnosticsToMarkers(monaco, payload.diagnostics);
      markers.set(payload.path, values);
      const model = current.context.modelForPath(payload.path);
      if (model && !model.isDisposed()) monaco.editor.setModelMarkers(model, markerOwner, values);
    });
  }
  return {
    isActive: () => active,
    open(model, onStatus, context, path) {
      if (current?.model === model && (active || opening)) return;
      const changed = current?.context !== context;
      if (changed) { clearMarkers(); active = false; }
      current = { model, context, path, onStatus };
      if (path.endsWith('.java')) monaco.editor.setModelMarkers(model, markerOwner, markers.get(path) || []);
      if (changed || (!active && !opening)) synchronize(true).catch(() => {});
    },
    async definition(currentModel, position) {
      const result = await query('java:lsp:definition', currentModel, position);
      return result ? { ...result, range: convertRange(result.range) } : null;
    },
    update(context) {
      if (current?.context !== context || (!active && !opening)) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (current?.context === context) synchronize().catch(() => {});
      }, 180);
    },
    disposeModel(context = current?.context) {
      if (!current || current.context !== context) return;
      clearTimeout(timer);
      timer = null;
      clearMarkers();
      current = null;
      active = false;
      opening = null;
      api.invoke('java:lsp:close', { project: context.id }).catch(() => {});
    },
    dispose() { this.disposeModel(); unsub?.(); }
  };
}
