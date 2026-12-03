import { svgIcon } from './icons.mjs';
import { el, action, clear, showError } from './dom.mjs';
import { formatJava } from './java-format.mjs';
import { readIdeSettings, writeIdeSettings, watchIdeSettings } from './ide-settings.mjs';
import { applySyntaxTheme, editorOptionsFor, monacoLanguageId, resolveEditorStyle } from './editor-style.mjs';
import { syntaxDiagnostics } from '../language-assist.mjs';
import { openAppSettings } from './app-settings.mjs';
import { renderMarkdown } from './markdown.mjs';
import { javaFileWarnings } from './java-source.mjs';
import { editorStateKey, readEditorState, writeEditorState } from './editor-state.mjs';

const languages = { java: 'java', python: 'python', c: 'c', cpp: 'cpp', csharp: 'csharp' };
const formattable = new Set(['java', 'c', 'cpp', 'csharp']);
export { renderMarkdown } from './markdown.mjs';
// `shell` is an optional IDE frame (src/shared/ide-shell.mjs). With it, file tabs, the
// toolbar and the cursor position live in the real IDE chrome instead of inside the editor box.
export function createCodeWorkbench(monaco, host, { problem, workspaceId = null, language = 'java', editable = true, shell = null,
  fixedDescription = false, hideDescription = false, showEditor = () => {}, onFileSelected = () => {},
  onChange = () => {}, onSave = () => {}, onRun, onCheck, onStop, runLabel = '실행', checkLabel = '정답 확인' }) {
  const settings = readIdeSettings(), models = new Map(), views = new Map(), markers = new Map(), disposables = [];
  let selected = null, disposed = false, applying = false;
  const lifecycleWindow = window;
  const stateKey = editorStateKey(workspaceId, problem.id), savedView = readEditorState(stateKey, problem.files);
  let viewTimer = null;
  const outer = el('section', `code-workbench description-${settings.descriptionView}`);
  const toolbar = el('div', shell ? 'ide-toolbar' : 'run-toolbar');
  const describe = el('aside', 'workbench-description');
  describe.setAttribute('aria-label', '문제 설명');
  function refreshDescription() {
    clear(describe);
    const heading = el('header', 'statement-header');
    heading.append(el('div', 'statement-label', '문제 설명'), el('h2', '', problem.title || '문제'));
    const difficulty = { beginner: '기초', intermediate: '중급', advanced: '고급' }[problem.difficulty];
    if (difficulty) heading.append(el('p', 'statement-difficulty', difficulty));
    describe.append(heading);
    if (problem.learningObjectives) {
      const objectives = el('section', 'statement-objectives');
      objectives.append(el('h3', '', '학습 목표'), el('p', 'markdown-line', problem.learningObjectives));
      describe.append(objectives);
    }
    const content = el('div', 'statement-text');
    if (problem.description?.trim()) renderMarkdown(content, problem.description);
    else content.append(el('p', 'small-muted', '작성된 문제 설명이 없습니다.'));
    describe.append(content);
    if (problem.examples?.length) {
      const examples = el('section', 'statement-examples');
      examples.append(el('h3', '', '입출력 예제'));
      for (const [index, example] of problem.examples.entries()) {
        const card = el('article', 'statement-example'), body = el('div', 'statement-example-grid');
        for (const [label, text] of [['입력', example.input], ['출력', example.output]]) {
          const column = el('div', 'statement-example-column');
          column.append(el('h4', '', label), el('pre', 'code-preview', text || '없음'));
          body.append(column);
        }
        card.append(el('h4', 'statement-example-title', `예제 ${index + 1}`), body);
        examples.append(card);
      }
      describe.append(examples);
    }
    if (fixedDescription && problem.hint) {
      const hint = el('details', 'hint');
      hint.append(el('summary', '', '힌트 보기'), el('p', '', problem.hint));
      describe.append(hint);
    }
  }
  refreshDescription();
  const tabs = el('div', 'file-tabs'), editorHost = el('div', 'workbench-editor');
  const splitRow = el('div', 'workbench-split');
  const status = el('div', 'workbench-status'); status.setAttribute('role', 'status');
  const sourceWarning = el('p', 'warning-note'); sourceWarning.hidden = true; sourceWarning.setAttribute('role', 'status');
  const descriptionSlot = shell?.panelView?.('problems') || null;
  function report(text, slot = 'file', options) {
    status.textContent = text;
    shell?.setStatus?.(slot, text, options);
  }
  const editor = monaco.editor.create(editorHost, { theme: applySyntaxTheme(monaco, settings), automaticLayout: true, insertSpaces: true,
    scrollBeyondLastLine: false, renderLineHighlight: 'all', ...editorOptionsFor(settings, language) });
  function rememberView() {
    if (!selected) return;
    const position = editor.getPosition?.();
    savedView.selectedFileId = selected.id;
    if (position) savedView.files[selected.id] = { lineNumber: position.lineNumber, column: position.column,
      scrollTop: editor.getScrollTop?.() || 0, scrollLeft: editor.getScrollLeft?.() || 0 };
  }
  function saveView() { clearTimeout(viewTimer); viewTimer = null; rememberView(); writeEditorState(stateKey, savedView); }
  function scheduleView() { clearTimeout(viewTimer); viewTimer = setTimeout(saveView, 300); }
  function sourceDiagnostics(file) {
    const model = models.get(file.id);
    const warnings = language === 'java' ? javaFileWarnings(file) : [];
    monaco.editor.setModelMarkers(model, 'classtime-source-name', warnings.map(warning => ({
      severity: monaco.MarkerSeverity?.Warning || 4, message: warning.message, startLineNumber: warning.lineNumber,
      endLineNumber: warning.lineNumber, startColumn: 1, endColumn: 1000
    })));
    monaco.editor.setModelMarkers(model, 'classtime-syntax', syntaxDiagnostics(model.getValue(), language).map(item => ({
      severity: monaco.MarkerSeverity?.Error || 8, message: item.message, startLineNumber: item.lineNumber,
      startColumn: item.column, endLineNumber: item.endLineNumber, endColumn: item.endColumn
    })));
    if (selected?.id === file.id) { sourceWarning.textContent = warnings.map(warning => warning.message).join('\n'); sourceWarning.hidden = !warnings.length; }
  }
  function applyOptions() {
    editor.updateOptions(editorOptionsFor(settings, language));
    applySyntaxTheme(monaco, settings);
  }
  const descriptionView = () => fixedDescription ? 'split' : settings.descriptionView;
  function placeDescription() {
    if (hideDescription) {
      describe.hidden = true; editorHost.hidden = false;
      outer.className = 'code-workbench';
      if (describe.parentElement !== splitRow) splitRow.append(describe);
      return;
    }
    const view = descriptionView();
    outer.className = `code-workbench description-${view}${fixedDescription ? ' fixed-statement' : ''}`;
    if (view === 'tabs' && descriptionSlot) {
      // Tab view moves the statement into the bottom panel so the editor keeps the full width.
      descriptionSlot.append(describe); describe.hidden = false; editorHost.hidden = false;
    } else {
      if (describe.parentElement !== splitRow) splitRow.append(describe);
      describe.hidden = view === 'tabs';
      editorHost.hidden = view === 'tabs' && !descriptionSlot;
    }
  }
  function select(file) {
    if (selected) { rememberView(); views.set(selected.id, editor.saveViewState()); }
    selected = file;
    if (!models.has(file.id)) {
      const model = monaco.editor.createModel(file.content, languages[language] || monacoLanguageId(language));
      models.set(file.id, model);
      disposables.push(model.onDidChangeContent(() => {
        file.content = model.getValue(); sourceDiagnostics(file);
        if (!applying) onChange(file);
      }));
    }
    editor.setModel(models.get(file.id));
    if (views.has(file.id)) editor.restoreViewState(views.get(file.id));
    else if (savedView.files[file.id]) {
      const { lineNumber, column, scrollTop, scrollLeft } = savedView.files[file.id];
      const position = models.get(file.id).validatePosition?.({ lineNumber, column }) || { lineNumber, column };
      editor.setPosition?.(position); editor.setScrollPosition?.({ scrollTop, scrollLeft });
    }
    sourceDiagnostics(file); saveView();
    monaco.editor.setModelMarkers(models.get(file.id), 'classtime-compiler', markers.get(file.id) || []);
    if (descriptionView() !== 'tabs' || descriptionSlot) editorHost.hidden = false;
    editor.updateOptions({ readOnly: !editable && file.readOnly });
    const readOnly = !editable && file.readOnly;
    report(`${file.path}${readOnly ? ' · 읽기 전용' : ''}`, 'file', { tone: readOnly ? 'warn' : '' });
    shell?.setStatus?.('language', language === 'java' ? 'Java' : language, { side: 'right' });
    if (shell?.breadcrumb) {
      clear(shell.breadcrumb);
      shell.breadcrumb.append(el('span', '', problem.title || '문제'), svgIcon('right', 'crumb-arrow'), el('span', '', file.path));
    }
    for (const child of tabs.children) {
      const active = child.dataset.fileId === file.id;
      child.classList.toggle('selected', active);
      child.setAttribute('aria-pressed', String(active));
    }
    onFileSelected(file);
  }
  for (const file of problem.files) {
    const button = action('', () => select(file), 'file-tab');
    button.append(svgIcon(file.readOnly ? 'lock' : 'file'), el('span', 'file-tab-label', file.path));
    button.title = file.readOnly ? `${file.path} · 읽기 전용 파일` : file.path;
    button.setAttribute('aria-label', button.title);
    button.dataset.fileId = file.id; tabs.append(button);
  }
  function format() {
    if (!selected || (!editable && selected.readOnly) || !formattable.has(language)) return;
    const model = editor.getModel(), original = model.getValue();
    const formatted = formatJava(original, resolveEditorStyle(settings, language).tabSize);
    if (original === formatted) return;
    editor.pushUndoStop?.();
    editor.executeEdits('classtime-format', [{ range: model.getFullModelRange(), text: formatted }]);
    editor.pushUndoStop?.();
  }
  function toggleDescriptionView() {
    if (fixedDescription) return;
    settings.descriptionView = settings.descriptionView === 'tabs' ? 'split' : 'tabs';
    writeIdeSettings(settings); placeDescription();
    if (settings.descriptionView === 'tabs') shell?.showPanelTab?.('problems');
    descriptionMode.textContent = settings.descriptionView === 'tabs' ? '설명 분할 보기' : '설명 탭 보기';
  }
  const toolbarKeys = [];
  function shortcutAction(label, handler, icon, command, className, showKey = false) {
    const button = action('', handler, className, icon);
    const caption = el('span', '', label);
    button.append(caption);
    const hint = showKey ? el('kbd', 'toolbar-shortcut') : null;
    if (hint) { hint.setAttribute('aria-hidden', 'true'); button.append(hint); }
    toolbarKeys.push({ button, caption, command, hint });
    return button;
  }
  function updateToolbarKeys() {
    for (const { button, caption, command, hint } of toolbarKeys) {
      const key = settings.shortcuts[command];
      button.title = `${caption.textContent} (${key})`;
      button.setAttribute('aria-keyshortcuts', key.replace('Ctrl', 'Control'));
      if (hint) hint.textContent = key;
    }
  }
  if (onRun) toolbar.append(shortcutAction(runLabel, onRun, 'play', 'run', 'button primary', true));
  if (onCheck) toolbar.append(shortcutAction(checkLabel, onCheck, 'check', 'check', 'button green', true));
  if (onStop) toolbar.append(shortcutAction('중지', onStop, 'stop', 'stop', 'button subtle'));
  toolbar.append(shortcutAction('저장', onSave, 'save', 'save', 'button subtle'));
  if (formattable.has(language)) toolbar.append(shortcutAction('코드 정리', format, 'format', 'format', 'button subtle'));
  const descriptionMode = el('span', '', settings.descriptionView === 'tabs' ? '설명 분할 보기' : '설명 탭 보기');
  if (!fixedDescription && !hideDescription) {
    const descriptionToggle = action('', toggleDescriptionView, 'button subtle', 'panel');
    descriptionToggle.append(descriptionMode);
    toolbar.append(descriptionToggle);
  }
  updateToolbarKeys();
  let commandIds = [];
  const callbacks = { save: onSave, run: onRun, stop: onStop, check: onCheck, format: formattable.has(language) ? format : null,
    nextFile: () => { const index = problem.files.indexOf(selected); if (problem.files.length) select(problem.files[(index + 1) % problem.files.length]); },
    palette: () => (shell?.openPalette ? shell.openPalette() : editor.trigger('classtime', 'editor.action.quickCommand')) };
  function bindCommands() {
    commandIds.forEach(command => command.dispose()); commandIds = [];
    for (const [key, binding] of Object.entries(settings.shortcuts)) {
      if (!callbacks[key]) continue;
      const parts = binding.split('+'), code = parts.pop(); let value = monaco.KeyCode[code.length === 1 ? `Key${code}` : code];
      for (const modifier of parts) value |= modifier === 'Ctrl' ? monaco.KeyMod.CtrlCmd : modifier === 'Shift' ? monaco.KeyMod.Shift : monaco.KeyMod.Alt;
      commandIds.push(editor.addAction({ id: `classtime-${key}`, label: `ClassTime ${key}`, keybindings: [value], run: () => Promise.resolve(callbacks[key]()).catch(showError) }));
    }
  }
  splitRow.append(editorHost, describe);
  if (shell?.tabStrip) { clear(shell.tabStrip); shell.tabStrip.append(tabs); outer.append(toolbar, sourceWarning, splitRow, status); }
  else outer.append(toolbar, tabs, sourceWarning, splitRow, status);
  host.append(outer);
  placeDescription();
  const initialFile = problem.files.find(file => file.id === savedView.selectedFileId) || problem.files[0];
  if (initialFile) select(initialFile);
  const unregisterPaletteFiles = shell?.registerPaletteFiles?.(() => problem.files.map(file => ({
    label: file.path,
    icon: file.readOnly ? 'lock' : 'file',
    run: () => {
      if (disposed) return;
      showEditor();
      select(file);
      editor.focus?.();
    }
  })));
  disposables.push(editor.onDidChangeCursorPosition(event => {
    scheduleView();
    shell?.setStatus?.('cursor', `줄 ${event.position.lineNumber}, 열 ${event.position.column}`, { side: 'right' });
    if (selected && !shell) status.textContent = `${selected.path} · ${language}${!editable && selected.readOnly ? ' · 읽기 전용' : ''} · ${event.position.lineNumber}:${event.position.column}`;
  }));
  if (editor.onDidScrollChange) disposables.push(editor.onDidScrollChange(scheduleView));
  lifecycleWindow.addEventListener('beforeunload', saveView);
  bindCommands();
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Comma, () => openAppSettings());
  const stopSettings = watchIdeSettings(next => {
    const shortcutsChanged = JSON.stringify(settings.shortcuts) !== JSON.stringify(next.shortcuts);
    Object.assign(settings, next); applyOptions(); placeDescription();
    descriptionMode.textContent = settings.descriptionView === 'tabs' ? '설명 분할 보기' : '설명 탭 보기';
    updateToolbarKeys();
    if (shortcutsChanged) bindCommands();
  });
  function setFileContent(fileId, content) {
    const file = problem.files.find(item => item.id === fileId);
    if (!file) return;
    const model = models.get(fileId);
    if (!model) { file.content = content; return; }
    if (model.getValue() === content) { file.content = content; return; }
    applying = true;
    try { model.setValue(content); }
    finally { applying = false; }
    file.content = model.getValue();
    sourceDiagnostics(file);
  }
  return { editor, toolbar, settings, selectFile: select, setFileContent, toggleDescriptionView, refreshDescription,
    setCheckLabel(label) {
      const check = toolbarKeys.find(entry => entry.command === 'check');
      if (check) { check.caption.textContent = label; updateToolbarKeys(); }
    },
    setMarkers: (fileId, markers) => {
      if (models.has(fileId)) monaco.editor.setModelMarkers(models.get(fileId), 'classtime-compiler', markers);
    }, setDiagnostics(result) {
    markers.clear();
    const details = result.details || [result];
    for (const detail of details) {
      if (detail.stage !== 'compile') continue;
      for (const match of (detail.stderr || '').matchAll(/([^\r\n]+\.java):(\d+):\s*(error|warning):\s*([^\r\n]*)/g)) {
        const pathname = match[1].replace(/\\/g, '/');
        const file = problem.files.find(f => pathname.endsWith('/' + f.path) || pathname === f.path); if (!file) continue;
        const list = markers.get(file.id) || [];
        list.push({ severity: match[3] === 'error' ? monaco.MarkerSeverity.Error : monaco.MarkerSeverity.Warning,
          message: match[4], startLineNumber: Number(match[2]), endLineNumber: Number(match[2]), startColumn: 1, endColumn: 1000 }); markers.set(file.id, list);
      }
    }
    for (const [id, model] of models) monaco.editor.setModelMarkers(model, 'classtime-compiler', markers.get(id) || []);
    const total = [...markers.values()].reduce((sum, list) => sum + list.length, 0);
    shell?.setStatus?.('diagnostics', total ? `오류 ${total}개` : '오류 없음', { side: 'left', tone: total ? 'err' : '', icon: total ? 'error' : undefined });
    return total;
  }, /** R3 run sessions: { file, line, column, severity, message } from core/runtime/diagnostics.cjs, any language. */
  showDiagnostics(items = []) {
    markers.clear();
    for (const d of items) {
      const file = problem.files.find(f => f.path === d.file); if (!file) continue;
      const list = markers.get(file.id) || [];
      const column = Math.max(1, d.column || 1);
      list.push({ severity: d.severity === 'warning' ? monaco.MarkerSeverity.Warning : monaco.MarkerSeverity.Error, message: d.message,
        startLineNumber: d.line, endLineNumber: d.line, startColumn: column, endColumn: column > 1 ? column + 1 : 1000 });
      markers.set(file.id, list);
    }
    for (const [id, model] of models) monaco.editor.setModelMarkers(model, 'classtime-compiler', markers.get(id) || []);
    const errors = items.filter(d => d.severity !== 'warning' && problem.files.some(f => f.path === d.file)).length;
    shell?.setStatus?.('diagnostics', errors ? `오류 ${errors}개` : '오류 없음', { side: 'left', tone: errors ? 'err' : '', icon: errors ? 'error' : undefined });
    return errors;
  }, /** Jump to a diagnostic (diagnostics tab / console links). */
  reveal(filePath, line, column = 1) {
    const file = problem.files.find(f => f.path === filePath); if (!file) return false;
    select(file);
    editor.setPosition?.({ lineNumber: line, column: Math.max(1, column) });
    editor.revealLineInCenter?.(line);
    editor.focus?.();
    return true;
  }, dispose() {
    if (disposed) return; saveView(); disposed = true;
    unregisterPaletteFiles?.();
    stopSettings();
    lifecycleWindow.removeEventListener?.('beforeunload', saveView);
    commandIds.forEach(d => d.dispose()); disposables.forEach(d => d.dispose());
    editor.dispose(); models.forEach(m => m.dispose());
    if (shell?.tabStrip) clear(shell.tabStrip);
    // The next problem may have no code editor (객관식·빈칸·단답형): drop this editor's status items.
    for (const id of ['file', 'language', 'cursor', 'diagnostics']) shell?.setStatus?.(id, null);
    describe.remove?.();
  } };
}
