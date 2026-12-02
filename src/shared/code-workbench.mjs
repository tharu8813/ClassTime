import { svgIcon } from './icons.mjs';
import { el, action, clear, labeled, showError } from './dom.mjs';
import { formatJava } from './java-format.mjs';
import { readIdeSettings, writeIdeSettings, validateShortcuts, shortcutIssues, SHORTCUT_LABELS, FONT_FAMILIES, watchIdeSettings } from './ide-settings.mjs';
import { openAppSettings } from './app-settings.mjs';
import { renderMarkdown } from './markdown.mjs';
import { javaFileWarnings } from './java-source.mjs';
import { editorStateKey, readEditorState, writeEditorState } from './editor-state.mjs';

const languages = { java: 'java', python: 'python', c: 'cpp', cpp: 'cpp', csharp: 'csharp' };
export { renderMarkdown } from './markdown.mjs';
// `shell` is an optional IDE frame (src/shared/ide-shell.mjs). With it, file tabs, the
// toolbar and the cursor position live in the real IDE chrome instead of inside the editor box.
export function createCodeWorkbench(monaco, host, { problem, workspaceId = null, language = 'java', editable = true, shell = null,
  onChange = () => {}, onSave = () => {}, onRun, onCheck, onStop }) {
  const settings = readIdeSettings(), models = new Map(), views = new Map(), markers = new Map(), disposables = [];
  let selected = null, disposed = false;
  const lifecycleWindow = window;
  const stateKey = editorStateKey(workspaceId, problem.id), savedView = readEditorState(stateKey, problem.files);
  let viewTimer = null;
  const outer = el('section', `code-workbench description-${settings.descriptionView}`);
  const toolbar = el('div', shell ? 'ide-toolbar' : 'run-toolbar');
  const describe = el('div', 'workbench-description');
  function refreshDescription() {
    renderMarkdown(describe, problem.description);
    if (problem.learningObjectives) describe.append(el('h3', '', '학습 목표'), el('p', 'markdown-line', problem.learningObjectives));
    const difficulty = { beginner: '기초', intermediate: '중급', advanced: '고급' }[problem.difficulty];
    if (difficulty) describe.append(el('p', 'small-muted', `난이도 · ${difficulty}`));
    for (const [index, example] of (problem.examples || []).entries()) {
      describe.append(el('h3', '', `예제 ${index + 1}`), el('h4', '', '입력'), el('pre', 'code-preview', example.input),
        el('h4', '', '출력'), el('pre', 'code-preview', example.output));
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
  const editor = monaco.editor.create(editorHost, { theme: settings.theme, automaticLayout: true, fontSize: settings.fontSize,
    minimap: { enabled: settings.minimap }, lineNumbers: settings.lineNumbers ? 'on' : 'off', tabSize: 4, insertSpaces: true,
    scrollBeyondLastLine: false, renderLineHighlight: 'all', smoothScrolling: !settings.reducedMotion,
    fontFamily: FONT_FAMILIES[settings.fontFamily], autoIndent: settings.autoIndent ? 'full' : 'none',
    quickSuggestions: settings.completion, suggestOnTriggerCharacters: settings.completion });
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
    const warnings = language === 'java' ? javaFileWarnings(file) : [];
    monaco.editor.setModelMarkers(models.get(file.id), 'classtime-source-name', warnings.map(warning => ({
      severity: monaco.MarkerSeverity?.Warning || 4, message: warning.message, startLineNumber: warning.lineNumber,
      endLineNumber: warning.lineNumber, startColumn: 1, endColumn: 1000
    })));
    if (selected?.id === file.id) { sourceWarning.textContent = warnings.map(warning => warning.message).join('\n'); sourceWarning.hidden = !warnings.length; }
  }
  function applyOptions() {
    editor.updateOptions({ fontSize: settings.fontSize, fontFamily: FONT_FAMILIES[settings.fontFamily], minimap: { enabled: settings.minimap },
      lineNumbers: settings.lineNumbers ? 'on' : 'off', smoothScrolling: !settings.reducedMotion,
      autoIndent: settings.autoIndent ? 'full' : 'none', quickSuggestions: settings.completion, suggestOnTriggerCharacters: settings.completion });
    monaco.editor.setTheme(settings.theme);
  }
  function options() { applyOptions(); writeIdeSettings(settings); }
  function placeDescription() {
    outer.className = `code-workbench description-${settings.descriptionView}`;
    if (settings.descriptionView === 'tabs' && descriptionSlot) {
      // Tab view moves the statement into the bottom panel so the editor keeps the full width.
      descriptionSlot.append(describe); describe.hidden = false; editorHost.hidden = false;
    } else {
      if (describe.parentElement !== splitRow) splitRow.append(describe);
      describe.hidden = settings.descriptionView === 'tabs';
      editorHost.hidden = settings.descriptionView === 'tabs' && !descriptionSlot;
    }
  }
  function select(file) {
    if (selected) { rememberView(); views.set(selected.id, editor.saveViewState()); }
    selected = file;
    if (!models.has(file.id)) {
      const model = monaco.editor.createModel(file.content, languages[language] || 'java');
      models.set(file.id, model);
      disposables.push(model.onDidChangeContent(() => { file.content = model.getValue(); sourceDiagnostics(file); onChange(file); }));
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
    if (settings.descriptionView !== 'tabs' || descriptionSlot) editorHost.hidden = false;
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
  }
  for (const file of problem.files) {
    const button = action('', () => select(file), 'file-tab');
    button.append(svgIcon(file.readOnly ? 'lock' : 'file'), el('span', 'file-tab-label', file.path));
    button.title = file.readOnly ? `${file.path} · 읽기 전용 파일` : file.path;
    button.setAttribute('aria-label', button.title);
    button.dataset.fileId = file.id; tabs.append(button);
  }
  function format() {
    if (!selected || (!editable && selected.readOnly) || language !== 'java') return;
    const model = editor.getModel(); editor.executeEdits('classtime-format', [{ range: model.getFullModelRange(), text: formatJava(model.getValue()) }]);
  }
  function toggleDescriptionView() {
    settings.descriptionView = settings.descriptionView === 'tabs' ? 'split' : 'tabs';
    writeIdeSettings(settings); placeDescription();
    if (settings.descriptionView === 'tabs') shell?.showPanelTab?.('problems');
    descriptionMode.textContent = settings.descriptionView === 'tabs' ? '설명 분할 보기' : '설명 탭 보기';
  }
  const toolbarKeys = [];
  function shortcutAction(label, handler, icon, command, className, showKey = false) {
    const button = action(label, handler, className, icon);
    const hint = showKey ? el('kbd', 'toolbar-shortcut') : null;
    if (hint) { hint.setAttribute('aria-hidden', 'true'); button.append(hint); }
    toolbarKeys.push({ button, label, command, hint });
    return button;
  }
  function updateToolbarKeys() {
    for (const { button, label, command, hint } of toolbarKeys) {
      const key = settings.shortcuts[command];
      button.title = `${label} (${key})`;
      button.setAttribute('aria-keyshortcuts', key.replace('Ctrl', 'Control'));
      if (hint) hint.textContent = key;
    }
  }
  if (onRun) toolbar.append(shortcutAction('실행', onRun, 'play', 'run', 'button primary', true));
  if (onCheck) toolbar.append(shortcutAction('정답 확인', onCheck, 'check', 'check', 'button green', true));
  if (onStop) toolbar.append(shortcutAction('중지', onStop, 'stop', 'stop', 'button subtle'));
  toolbar.append(shortcutAction('저장', onSave, 'save', 'save', 'button subtle'));
  if (language === 'java') toolbar.append(shortcutAction('코드 정리', format, 'format', 'format', 'button subtle'));
  const descriptionMode = el('span', '', settings.descriptionView === 'tabs' ? '설명 분할 보기' : '설명 탭 보기');
  const descriptionToggle = action('', toggleDescriptionView, 'button subtle', 'panel');
  descriptionToggle.append(descriptionMode);
  toolbar.append(descriptionToggle);
  toolbar.append(action('문제 설명', () => {
    if (settings.descriptionView === 'tabs') shell?.showPanelTab?.('problems');
    else { describe.hidden = !describe.hidden; }
  }, 'button subtle', 'book'));
  updateToolbarKeys();
  const preferences = el('details', 'ide-preferences'); preferences.append(el('summary', '', '편집기 설정'));
  const font = labeled('글꼴 크기', settings.fontSize); font.input.type = 'number'; font.input.min = 10; font.input.max = 32;
  font.input.addEventListener('change', () => { settings.fontSize = Math.max(10, Math.min(32, Number(font.input.value) || 14)); options(); });
  preferences.append(font.wrap);
  const toggles = new Map();
  for (const [key, label] of [['minimap', '미니맵'], ['lineNumbers', '줄 번호'], ['reducedMotion', '애니메이션 줄이기']]) {
    const f = labeled(label); f.input.type = 'checkbox'; f.input.checked = settings[key];
    f.input.addEventListener('change', () => { settings[key] = f.input.checked; options(); }); preferences.append(f.wrap); toggles.set(key, f.input);
  }
  const theme = el('select', 'field-input'); theme.setAttribute('aria-label', '편집기 테마');
  for (const [value, label] of [['vs-dark', '어두운 테마'], ['vs', '밝은 테마'], ['hc-black', '고대비 테마']]) { const o = el('option', '', label); o.value = value; theme.append(o); }
  theme.value = settings.theme; theme.addEventListener('change', () => { settings.theme = theme.value; options(); }); preferences.append(theme);
  let commandIds = [];
  const callbacks = { save: onSave, run: onRun, stop: onStop, check: onCheck, format: language === 'java' ? format : null,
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
  // Shortcut fields warn in place: a conflict marks both actions, not just the edited field.
  const shortcutFields = new Map();
  function showShortcutIssues(draft = settings.shortcuts) {
    const issues = shortcutIssues(draft);
    for (const [key, entry] of shortcutFields) {
      const message = issues[key] || '';
      entry.warning.textContent = message;
      entry.warning.hidden = !message;
      entry.wrap.classList?.toggle('has-conflict', Boolean(message));
      entry.input.setAttribute('aria-invalid', String(Boolean(message)));
    }
    return issues;
  }
  for (const key of Object.keys(SHORTCUT_LABELS)) {
    const f = labeled(`${SHORTCUT_LABELS[key]} 단축키`, settings.shortcuts[key]);
    const warning = el('span', 'field-warning');
    warning.hidden = true;
    warning.setAttribute('role', 'alert');
    f.input.id = `shortcut-${key}`;
    warning.id = `shortcut-${key}-warning`;
    f.input.setAttribute('aria-describedby', warning.id);
    f.wrap.append(warning);
    shortcutFields.set(key, { input: f.input, wrap: f.wrap, warning });
    // Typing warns without discarding the entry; only a committed change is stored.
    f.input.addEventListener('input', () => showShortcutIssues({ ...settings.shortcuts, [key]: f.input.value }));
    f.input.addEventListener('change', () => {
      try {
        settings.shortcuts = validateShortcuts({ ...settings.shortcuts, [key]: f.input.value });
        writeIdeSettings(settings); bindCommands(); showShortcutIssues();
      } catch (error) {
        showShortcutIssues({ ...settings.shortcuts, [key]: f.input.value });
        showError(error);
      }
    });
    preferences.append(f.wrap);
  }
  showShortcutIssues();
  splitRow.append(editorHost, describe);
  if (shell?.tabStrip) { clear(shell.tabStrip); shell.tabStrip.append(tabs); outer.append(toolbar, sourceWarning, splitRow, status); }
  else outer.append(toolbar, preferences, tabs, sourceWarning, splitRow, status);
  host.append(outer);
  placeDescription();
  const initialFile = problem.files.find(file => file.id === savedView.selectedFileId) || problem.files[0];
  if (initialFile) select(initialFile);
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
    font.input.value = settings.fontSize; theme.value = settings.theme;
    for (const [key, input] of toggles) input.checked = settings[key];
    for (const [key, field] of shortcutFields) field.input.value = settings.shortcuts[key];
    if (shortcutsChanged) bindCommands(); showShortcutIssues();
  });
  return { editor, preferences, toolbar, settings, selectFile: select, toggleDescriptionView, refreshDescription,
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
    stopSettings();
    lifecycleWindow.removeEventListener?.('beforeunload', saveView);
    commandIds.forEach(d => d.dispose()); disposables.forEach(d => d.dispose());
    editor.dispose(); models.forEach(m => m.dispose());
    if (shell?.tabStrip) clear(shell.tabStrip);
    describe.remove?.();
  } };
}
