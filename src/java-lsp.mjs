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
  let active = false;
  let model = null;
  let unsub = null;
  let timer = null;
  let librariesKey = null;
  const markerOwner = 'jdtls';
  monaco.languages.registerCompletionItemProvider('java', {
    triggerCharacters: ['.'],
    async provideCompletionItems(currentModel, position) {
      if (!active || model !== currentModel) return { suggestions: [] };
      const word = currentModel.getWordUntilPosition(position);
      const range = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber,
        startColumn: word.startColumn, endColumn: word.endColumn };
      try {
        const raw = await api.invoke('java:lsp:complete', {
          text: currentModel.getValue(), line: position.lineNumber - 1, character: position.column - 1
        });
        if (!active || model !== currentModel) return { suggestions: [] };
        return { suggestions: (raw || []).map(item => convertCompletion(monaco, item, range)).filter(Boolean) };
      } catch (_) { return { suggestions: [] }; }
    }
  });
  if (typeof api.onJavaDiagnostics === 'function') {
    unsub = api.onJavaDiagnostics(payload => {
      if (!active || !model || !Array.isArray(payload?.diagnostics)) return;
      monaco.editor.setModelMarkers(model, markerOwner,
        diagnosticsToMarkers(monaco, payload.diagnostics));
    });
  }
  return {
    isActive: () => active,
    async open(editorModel, onStatus = () => {}, libraries = []) {
      model = editorModel;
      active = false;
      try {
        const key = JSON.stringify(libraries.map(({ id, sha256 }) => [id, sha256]));
        const payload = { text: editorModel.getValue(), ...(key !== librariesKey ? { libraries } : {}) };
        const status = await api.invoke('java:lsp:open', payload);
        librariesKey = key;
        if (model !== editorModel || editorModel.isDisposed()) return;
        active = !!status?.ready;
        onStatus(status);
        if (active) await api.invoke('java:lsp:change', { text: editorModel.getValue() });
      } catch (error) { onStatus({ ready: false, reason: error.message }); }
    },
    update(editorModel) {
      if (!active || model !== editorModel) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (active && model === editorModel && !editorModel.isDisposed())
          api.invoke('java:lsp:change', { text: editorModel.getValue() }).catch(() => {});
      }, 180);
    },
    disposeModel() {
      clearTimeout(timer);
      if (model) monaco.editor.setModelMarkers(model, markerOwner, []);
      model = null;
      active = false;
      api.invoke('java:lsp:close').catch(() => {});
    },
    dispose() { this.disposeModel(); unsub?.(); }
  };
}
