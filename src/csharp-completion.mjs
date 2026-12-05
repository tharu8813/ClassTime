const registered = new WeakSet();
const REFERENCE_KINDS = new Set(['Method', 'Class', 'Interface', 'Struct', 'Enum', 'Property', 'Field', 'Event', 'Variable', 'Module', 'Constant']);

export function setupCSharpCompletion(monaco, api) {
  let model = null, contextKey = null, active = false, reportStatus = () => {};
  let opening = null, getSources = () => [];
  if (!registered.has(monaco)) {
    registered.add(monaco);
    monaco.languages.registerCompletionItemProvider('csharp', {
      triggerCharacters: ['.'],
      async provideCompletionItems(currentModel, position) {
        if (!active || model !== currentModel) return { suggestions: [] };
        const word = currentModel.getWordUntilPosition(position);
        const range = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber,
          startColumn: word.startColumn, endColumn: word.endColumn };
        try {
          const items = await api.invoke('csharp:completion:complete', {
            source: currentModel.getValue(), offset: currentModel.getOffsetAt(position), prefix: word.word, sources: getSources()
          });
          if (!active || model !== currentModel) return { suggestions: [] };
          return { suggestions: (items || []).filter(item => item && typeof item.label === 'string'
            && REFERENCE_KINDS.has(item.kind)).map(item => ({
            label: item.label, detail: item.detail || '', documentation: item.detail || undefined,
            kind: monaco.languages.CompletionItemKind[item.kind] || monaco.languages.CompletionItemKind.Text,
            insertText: item.insertText || item.label, range,
            insertTextRules: item.isSnippet ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined
          })) };
        } catch (error) {
          if (model !== currentModel) return { suggestions: [] };
          active = false;
          reportStatus({ ready: false, reason: error.message });
          return { suggestions: [] };
        }
      }
    });
  }
  return {
    isActive: () => active,
    async open(editorModel, libraries = [], nugetPackages = [], onStatus = () => {}, targetFramework = null, sources = () => []) {
      getSources = sources;
      if (model === editorModel && (active || opening)) return;
      const wasActive = active;
      model = editorModel; active = false;
      reportStatus = onStatus;
      onStatus({ ready: false, reason: 'C# 자동완성 준비 중' });
      const key = JSON.stringify([
        libraries.map(({ id, sha256 }) => [id, sha256]),
        nugetPackages.map(({ id, version }) => [id.toLowerCase(), version]).sort(),
        targetFramework
      ]);
      let request;
      try {
        const contextChanged = key !== contextKey || opening || !wasActive;
        opening = request = api.invoke('csharp:completion:open', contextChanged
          ? { libraries, nugetPackages, targetFramework } : {});
        const status = await request;
        if (opening !== request || model !== editorModel || editorModel.isDisposed()) return;
        contextKey = key; active = !!status?.ready; onStatus(status);
      } catch (error) {
        if (model === editorModel && !editorModel.isDisposed()) onStatus({ ready: false, reason: error.message });
      } finally {
        if (opening === request) opening = null;
      }
    },
    async definition(currentModel, position, sources) {
      if (model !== currentModel) return null;
      await opening;
      if (!active || model !== currentModel) return null;
      const result = await api.invoke('csharp:completion:definition', {
        source: currentModel.getValue(), offset: currentModel.getOffsetAt(position), sources
      });
      return active && model === currentModel ? result : null;
    },
    disposeModel() { model = null; active = false; opening = null; },
    dispose() { this.disposeModel(); api.invoke('csharp:completion:close').catch(() => {}); }
  };
}
