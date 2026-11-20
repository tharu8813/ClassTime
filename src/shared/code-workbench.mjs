import { el, action, clear, labeled, showError } from './dom.mjs';
import { formatJava } from './java-format.mjs';
import { readIdeSettings, writeIdeSettings, validateShortcuts } from './ide-settings.mjs';

const languages = { java: 'java', python: 'python', c: 'cpp', cpp: 'cpp', csharp: 'csharp' };
export function renderMarkdown(host, text) {
  clear(host); let code = null;
  for (const line of String(text).split('\n')) {
    if (line.startsWith('```')) { if (code) code = null; else { code = el('pre', 'code-preview'); host.append(code); } continue; }
    if (code) { code.textContent += line + '\n'; continue; }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    host.append(el(heading ? `h${heading[1].length}` : 'p', 'markdown-line', heading ? heading[2] : line));
  }
}
export function createCodeWorkbench(monaco, host, { problem, language = 'java', editable = true, onChange = () => {}, onSave = () => {}, onRun, onCheck, onStop }) {
  const settings = readIdeSettings(), models = new Map(), views = new Map(), markers = new Map(), disposables = [];
  let selected = null, disposed = false;
  const outer = el('section', `code-workbench description-${settings.descriptionView}`);
  const toolbar = el('div', 'run-toolbar');
  const describe = el('div', 'workbench-description'); renderMarkdown(describe, problem.description);
  const tabs = el('div', 'file-tabs'), editorHost = el('div', 'workbench-editor');
  const status = el('div', 'workbench-status'); status.setAttribute('role', 'status');
  const editor = monaco.editor.create(editorHost, { theme: settings.theme, automaticLayout: true, fontSize: settings.fontSize,
    minimap: { enabled: settings.minimap }, lineNumbers: settings.lineNumbers ? 'on' : 'off', tabSize: 4, insertSpaces: true,
    scrollBeyondLastLine: false, fontFamily: 'Cascadia Code, Consolas, monospace' });
  function options() {
    editor.updateOptions({ fontSize: settings.fontSize, minimap: { enabled: settings.minimap }, lineNumbers: settings.lineNumbers ? 'on' : 'off' });
    monaco.editor.setTheme(settings.theme); writeIdeSettings(settings);
  }
  function select(file) {
    if (selected) views.set(selected.id, editor.saveViewState());
    selected = file;
    if (!models.has(file.id)) {
      const model = monaco.editor.createModel(file.content, languages[language] || 'java');
      models.set(file.id, model);
      disposables.push(model.onDidChangeContent(() => { file.content = model.getValue(); onChange(file); }));
    }
    editor.setModel(models.get(file.id)); editor.restoreViewState(views.get(file.id));
    monaco.editor.setModelMarkers(models.get(file.id), 'classtime-compiler', markers.get(file.id) || []);
    editorHost.hidden = false; if (settings.descriptionView === 'tabs') describe.hidden = true;
    editor.updateOptions({ readOnly: !editable && file.readOnly });
    status.textContent = `${file.path}${!editable && file.readOnly ? ' · 읽기 전용' : ''}`;
    for (const child of tabs.children) child.classList.toggle('selected', child.dataset.fileId === file.id);
  }
  for (const file of problem.files) {
    const button = action(file.path + (file.readOnly ? ' 🔒' : ''), () => select(file), 'file-tab');
    button.dataset.fileId = file.id; tabs.append(button);
  }
  function format() {
    if (!selected || (!editable && selected.readOnly) || language !== 'java') return;
    const model = editor.getModel(); editor.executeEdits('classtime-format', [{ range: model.getFullModelRange(), text: formatJava(model.getValue()) }]);
  }
  toolbar.append(action('저장 Ctrl+S', onSave, 'button subtle'), action('코드 정리 Ctrl+Shift+F', format, 'button subtle'));
  if (onRun) toolbar.append(action('실행 F5', onRun, 'button primary'));
  if (onCheck) toolbar.append(action('정답 확인 Ctrl+Enter', onCheck, 'button green'));
  if (onStop) toolbar.append(action('중지 Shift+F5', onStop, 'button subtle'));
  toolbar.append(action(settings.descriptionView === 'tabs' ? '설명 분할 보기' : '설명 탭 보기', () => {
    settings.descriptionView = settings.descriptionView === 'tabs' ? 'split' : 'tabs';
    outer.className = `code-workbench description-${settings.descriptionView}`; describe.hidden = false; editorHost.hidden = settings.descriptionView === 'tabs';
    writeIdeSettings(settings);
  }, 'button subtle'));
  toolbar.append(action('문제 설명', () => {
    if (settings.descriptionView === 'tabs') { describe.hidden = false; editorHost.hidden = true; }
    else describe.hidden = !describe.hidden;
  }, 'button subtle'));
  const preferences = el('details', 'ide-preferences'); preferences.append(el('summary', '', '편집기 설정'));
  const font = labeled('글꼴 크기', settings.fontSize); font.input.type = 'number'; font.input.min = 10; font.input.max = 32;
  font.input.addEventListener('change', () => { settings.fontSize = Math.max(10, Math.min(32, Number(font.input.value) || 14)); options(); });
  preferences.append(font.wrap);
  for (const [key, label] of [['minimap', '미니맵'], ['lineNumbers', '줄 번호'], ['reducedMotion', '애니메이션 줄이기']]) {
    const f = labeled(label); f.input.type = 'checkbox'; f.input.checked = settings[key];
    f.input.addEventListener('change', () => { settings[key] = f.input.checked; options(); }); preferences.append(f.wrap);
  }
  const theme = el('select', 'field-input'); theme.setAttribute('aria-label', '편집기 테마');
  for (const [value, label] of [['vs-dark', '어두운 테마'], ['vs', '밝은 테마'], ['hc-black', '고대비 테마']]) { const o = el('option', '', label); o.value = value; theme.append(o); }
  theme.value = settings.theme; theme.addEventListener('change', () => { settings.theme = theme.value; options(); }); preferences.append(theme);
  let commandIds = [];
  const callbacks = { save: onSave, run: onRun, stop: onStop, check: onCheck, format,
    nextFile: () => { const index = problem.files.indexOf(selected); if (problem.files.length) select(problem.files[(index + 1) % problem.files.length]); },
    palette: () => editor.trigger('classtime', 'editor.action.quickCommand') };
  function bindCommands() {
    commandIds.forEach(command => command.dispose()); commandIds = [];
    for (const [key, binding] of Object.entries(settings.shortcuts)) {
      if (!callbacks[key]) continue;
      const parts = binding.split('+'), code = parts.pop(); let value = monaco.KeyCode[code.length === 1 ? `Key${code}` : code];
      for (const modifier of parts) value |= modifier === 'Ctrl' ? monaco.KeyMod.CtrlCmd : modifier === 'Shift' ? monaco.KeyMod.Shift : monaco.KeyMod.Alt;
      commandIds.push(editor.addAction({ id: `classtime-${key}`, label: `ClassTime ${key}`, keybindings: [value], run: () => Promise.resolve(callbacks[key]()).catch(showError) }));
    }
  }
  for (const [key, title] of [['save', '저장'], ['run', '실행'], ['stop', '중지'], ['check', '정답 확인'], ['format', '코드 정리'], ['nextFile', '파일 탭 전환'], ['palette', '명령 팔레트']]) {
    const f = labeled(`${title} 단축키`, settings.shortcuts[key]);
    f.input.addEventListener('change', () => {
      try { settings.shortcuts = validateShortcuts({ ...settings.shortcuts, [key]: f.input.value }); writeIdeSettings(settings); bindCommands(); }
      catch (error) { f.input.value = settings.shortcuts[key]; showError(error); }
    }); preferences.append(f.wrap);
  }
  outer.append(toolbar, preferences, describe, tabs, editorHost, status); host.append(outer);
  if (problem.files[0]) select(problem.files[0]);
  disposables.push(editor.onDidChangeCursorPosition(event => {
    if (selected) status.textContent = `${selected.path} · ${language}${!editable && selected.readOnly ? ' · 읽기 전용' : ''} · ${event.position.lineNumber}:${event.position.column}`;
  }));
  bindCommands();
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Comma, () => { preferences.open = !preferences.open; });
  return { editor, selectFile: select, setMarkers: (fileId, markers) => {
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
  }, dispose() { if (disposed) return; disposed = true; commandIds.forEach(d => d.dispose()); disposables.forEach(d => d.dispose()); editor.dispose(); models.forEach(m => m.dispose()); } };
}
