import { completionEnabled, readIdeSettings } from './shared/ide-settings.mjs';
const registered = new WeakSet();
const EVENT_CURSOR_COMMAND = 'classtime.csharp.eventHandlerCursor';

// Render a declaration in the active file only, respecting Monaco's indentation/EOL.
export function eventHandlerSuggestion(monaco, model, item) {
  const edit = item.eventEdit;
  const source = model.getValue();
  const validOffset = value => Number.isInteger(value) && value >= 0 && value <= source.length;
  if (!edit || !validOffset(edit.start) || !validOffset(edit.end) || edit.start > edit.end) return null;
  const range = (start, end) => {
    const a = model.getPositionAt(start), b = model.getPositionAt(end);
    return { startLineNumber: a.lineNumber, startColumn: a.column, endLineNumber: b.lineNumber, endColumn: b.column };
  };
  const suggestion = { label: item.label, detail: item.detail, kind: monaco.languages.CompletionItemKind.Method,
    insertText: item.insertText, range: range(edit.start, edit.end), sortText: edit.signature ? '0000' : '0001' };
  if (edit.insertAt == null) return suggestion;
  if (!validOffset(edit.insertAt) || !validOffset(edit.typeStart) || edit.insertAt <= edit.end
    || typeof edit.signature !== 'string' || typeof edit.body !== 'string' || source[edit.insertAt] !== '}') return null;
  const eol = model.getEOL(), options = model.getOptions();
  const indent = options.insertSpaces ? ' '.repeat(options.tabSize) : '\t';
  const lineStart = offset => source.lastIndexOf('\n', offset - 1) + 1;
  const closeStart = lineStart(edit.insertAt);
  const beforeClose = source.slice(closeStart, edit.insertAt);
  const ownLine = /^[ \t]*$/.test(beforeClose);
  const typeLine = source.slice(lineStart(edit.typeStart), edit.typeStart);
  const baseIndent = ownLine ? beforeClose : (/^[ \t]*/.exec(typeLine)?.[0] || '');
  const at = ownLine ? closeStart : edit.insertAt;
  // Additional completion edits must not overlap the primary replacement.
  if (at <= edit.end) return null;
  const member = baseIndent + indent, inner = member + indent;
  const lead = (ownLine ? '' : eol) + eol + member + edit.signature + eol + member + '{' + eol + inner;
  const block = lead + edit.body + eol + member + '}' + eol + (ownLine ? '' : baseIndent);
  suggestion.additionalTextEdits = [{ range: range(at, at), text: block }];
  if (monaco.editor?.registerCommand) suggestion.command = { id: EVENT_CURSOR_COMMAND, title: '이벤트 핸들러로 이동',
    arguments: [model.uri.toString(), at + item.insertText.length - (edit.end - edit.start), block, lead.length] };
  return suggestion;
}
const REFERENCE_KINDS = new Set(['Method', 'Class', 'Interface', 'Struct', 'Enum', 'Property', 'Field', 'Event', 'Variable', 'Module', 'Constant']);

export function setupCSharpCompletion(monaco, api) {
  let model = null, contextKey = null, active = false, reportStatus = () => {};
  let requestGeneration = 0;
  let opening = null, getSources = () => [], editor = null;
  if (!registered.has(monaco)) {
    registered.add(monaco);
    monaco.editor?.registerCommand?.(EVENT_CURSOR_COMMAND, (_accessor, uri, offset, block, cursor) => {
      if (!editor || editor.getModel() !== model || model?.uri.toString() !== uri
        || model.getValue().slice(offset, offset + block.length) !== block) return;
      const position = model.getPositionAt(offset + cursor);
      editor.setPosition(position);
      editor.revealPositionInCenterIfOutsideViewport(position);
      editor.focus();
    });
    monaco.languages.registerCompletionItemProvider('csharp', {
      triggerCharacters: ['.', '=', ' '],
      async provideCompletionItems(currentModel, position, completionContext, token) {
        const enabled = () => {
          const settings = readIdeSettings();
          return completionEnabled(settings, 'csharp') && (!completionContext?.triggerCharacter || settings.completionOptions.triggerCharacters);
        };
        if (!active || model !== currentModel || token?.isCancellationRequested || !enabled()) return { suggestions: [] };
        if (editor && (editor.getModel() !== currentModel || editor.getOption(monaco.editor.EditorOption.readOnly))) return { suggestions: [] };
        const version = currentModel.getVersionId();
        const generation = ++requestGeneration;
        const word = currentModel.getWordUntilPosition(position);
        const before = currentModel.getLineContent(position.lineNumber).slice(0, position.column - 1);
        // '=' and spaces are triggers for subscriptions only; do not analyze every space.
        if (completionContext?.triggerCharacter && ['=', ' '].includes(completionContext.triggerCharacter)
          && !/\+=\s*$/.test(before)) return { suggestions: [] };
        const range = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber,
          startColumn: word.startColumn, endColumn: word.endColumn };
        try {
          const items = await api.invoke('csharp:completion:complete', {
            source: currentModel.getValue(), offset: currentModel.getOffsetAt(position), prefix: word.word, sources: getSources()
          });
          if (!active || model !== currentModel || generation !== requestGeneration || token?.isCancellationRequested || !enabled() || currentModel.isDisposed?.() || currentModel.getVersionId() !== version
            || (editor && (editor.getModel() !== currentModel || editor.getOption(monaco.editor.EditorOption.readOnly)))) return { suggestions: [] };
          const prefs = readIdeSettings().completionOptions;
          return { suggestions: (items || []).filter(item => item && typeof item.label === 'string'
            && REFERENCE_KINDS.has(item.kind) && (prefs.snippets || !item.isSnippet) && (prefs.wordBased || !['Variable', 'Field'].includes(item.kind))).map(item => item.eventEdit ? eventHandlerSuggestion(monaco, currentModel, item) : ({
            label: item.label, detail: item.detail || '', documentation: item.detail || undefined,
            kind: monaco.languages.CompletionItemKind[item.kind] || monaco.languages.CompletionItemKind.Text,
            insertText: item.insertText || item.label, range,
            insertTextRules: item.isSnippet ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined
          })).filter(Boolean) };
        } catch (error) {
          if (model !== currentModel || generation !== requestGeneration || token?.isCancellationRequested || currentModel.isDisposed?.() || currentModel.getVersionId() !== version) return { suggestions: [] };
          active = false;
          reportStatus({ ready: false, reason: error.message });
          return { suggestions: [] };
        }
      }
    });
  }
  return {
    isActive: () => active,
    async open(editorModel, libraries = [], nugetPackages = [], onStatus = () => {}, targetFramework = null, sources = () => [], activeEditor = null) {
      getSources = sources; editor = activeEditor;
      if (model === editorModel && (active || opening)) return;
      const wasActive = active;
      model = editorModel; active = false; requestGeneration++;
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
        if (opening === request && model === editorModel && !editorModel.isDisposed()) onStatus({ ready: false, reason: error.message });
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
    disposeModel() { requestGeneration++; model = null; editor = null; active = false; opening = null; },
    dispose() { this.disposeModel(); api.invoke('csharp:completion:close').catch(() => {}); }
  };
}
