import { bindContextMenu, menuAction, buttonMenuAction, buttonMenuActions, copyMenuAction, textMenuActions, visibleText } from './context-menu.mjs';
import { svgIcon } from './icons.mjs';
import { el, action, clear, showError } from './dom.mjs';
import { formatJava, formatSafetyReason } from './java-format.mjs';
import { readIdeSettings, writeIdeSettings, watchIdeSettings } from './ide-settings.mjs';
import { applySyntaxTheme, editorOptionsFor, monacoLanguageId, resolveEditorStyle } from './editor-style.mjs';
import { syntaxDiagnostics } from '../language-assist.mjs';
import { openAppSettings } from './app-settings.mjs';
import { renderMarkdown } from './markdown.mjs';
import { javaFileWarnings } from './java-source.mjs';
import { editorStateKey, readEditorState, readTutorHints, writeEditorState } from './editor-state.mjs';
import { addStatementSplitter } from './ide-shell.mjs';
import { createTutorWorkBatch, showTutorComment, showTutorSelection } from './tutor-selection.mjs';
import { createSourceDefinitionLookup, projectSourceLanguage } from './source-definitions.mjs';
import { fileType, fileIcon } from './file-types.mjs';
import { sourcePath } from '../../core/runtime/source-location.mjs';

const languages = { java: 'java', python: 'python', c: 'c', cpp: 'cpp', csharp: 'csharp' };
const formattable = new Set(['java', 'c', 'cpp', 'csharp']);
function fileLanguage(file, language) { return projectSourceLanguage(file.path, language); }
let nextJavaProjectId = 0, nextTutorHintId = 0;
export { renderMarkdown } from './markdown.mjs';
// `shell` is an optional IDE frame (src/shared/ide-shell.mjs). With it, file tabs, the
// toolbar and the cursor position live in the real IDE chrome instead of inside the editor box.
export function compactFocusBounds(lineCount,start,end) {
  if (![lineCount,start,end].every(Number.isSafeInteger) || start<1 || end<start || end>lineCount) return null;
  const first=Math.max(1,start-2), last=Math.min(lineCount,end+2), hidden=[];
  if(first>1) hidden.push([1,first-1]);
  if(last<lineCount) hidden.push([last+1,lineCount]);
  return {first,last,hidden};
}
export function createCodeWorkbench(monaco, host, { problem, workspaceId = null, studentId = null, language = 'java', editable = true, shell = null,
  javaLsp = null, csharpLsp = null, libraries = [], nugetPackages = [], csharpTargetFramework = null,
  fixedDescription = false, hideDescription = false, dynamicTabs = false, showEditor = () => {}, isJavaAnalysisVisible = () => true, onFileSelected = () => {}, onCodeSelection,
  onChange = () => {}, onSave = () => {}, onRun, onCheck, onStop, runLabel = '실행', checkLabel = '정답 확인' }) {
  const settings = readIdeSettings(), models = new Map(), views = new Map(), markers = new Map(), disposables = [];
  const diagnosticCache = new Map();
  function publishCompilerDiagnostics() {
    let errors = 0, warnings = 0;
    for (const list of markers.values()) for (const marker of list) {
      if (marker.severity === (monaco.MarkerSeverity?.Warning ?? 4)) warnings++;
      else errors++;
    }
    for (const [id, model] of models) monaco.editor.setModelMarkers(model, 'classtime-compiler', markers.get(id) || []);
    const text = errors || warnings ? [errors ? `오류 ${errors}개` : '', warnings ? `경고 ${warnings}개` : ''].filter(Boolean).join(' · ') : '오류 없음';
    shell?.setStatus?.('diagnostics', text, { side: 'left', tone: errors ? 'err' : warnings ? 'warn' : '', icon: errors ? 'error' : warnings ? 'warning' : undefined });
    return { errors, warnings };
  }
  function addCompilerDiagnostic(file, { line, column, severity, message }) {
    if (!file || !Number.isSafeInteger(line) || line < 1 || typeof message !== 'string') return;
    const list = markers.get(file.id) || [];
    const startColumn = Number.isSafeInteger(column) && column > 0 && column < Number.MAX_SAFE_INTEGER ? column : 1;
    list.push({ severity: severity === 'warning' ? monaco.MarkerSeverity?.Warning ?? 4 : monaco.MarkerSeverity?.Error ?? 8,
      message, startLineNumber: line, endLineNumber: line, startColumn, endColumn: startColumn > 1 ? startColumn + 1 : 1000 });
    markers.set(file.id, list);
  }
  const javaProject = language === 'java' && javaLsp ? {
    id: Date.now() + '-' + ++nextJavaProjectId, libraries, files: () => problem.files,
    modelForPath: path => models.get(problem.files.find(file => file.path === path)?.id)
  } : null;
  let studentLocked = false, commandAvailability = null, composing = false;
  let selected = null, disposed = false, applying = false, cancelTutorComment, activeTutorBatch;
  let reference = null, referencePreview = null, definitionRequest = 0;
  const tutorSelections = new Set();
  const compactFocusSource = Object.freeze({owner:'clio-focus'});
  let compactFocus = null;
  const tutorHintQueue = [];
  let playingTutorHint = false;
  const pendingTutorHints = new Map();
  const lifecycleWindow = window;
  const stateKey = editorStateKey(workspaceId, problem.id), savedView = readEditorState(stateKey, problem.files);
  const tutorKey = stateKey && studentId ? `${stateKey}.clio.${JSON.stringify(studentId)}` : null;
  const tutorHints = new Set(readTutorHints(tutorKey, problem.files));
  const unmountedHints = new Set([...tutorHints].filter(hint => !hint.hidden));
  const tutorHintIds = new WeakMap();
  function tutorHintId(hint) {
    if (!tutorHintIds.has(hint)) tutorHintIds.set(hint, ++nextTutorHintId);
    return tutorHintIds.get(hint);
  }
  const saveTutorHints = () => writeEditorState(tutorKey, [...tutorHints]);
  let viewTimer = null;
  const outer = el('section', `code-workbench description-${settings.descriptionView}`);
  const toolbar = el('div', shell ? 'ide-toolbar' : 'run-toolbar');
  const expandFocusButton = el('button','button subtle clio-expand-focus','접힌 코드 펼치기');
  expandFocusButton.type='button'; expandFocusButton.hidden=true;
  expandFocusButton.addEventListener('click',()=>clearCompactFocus());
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
    const required = problem.files.filter(f => f.guiForm);
    if (required.length) {
      const section = el('section', 'statement-objectives'); section.append(el('h3', '', '필수 폼 및 컨트롤'));
      for (const file of required) section.append(el('p', '', file.guiForm.className + ' · ' + file.path), ...file.guiForm.controls.map(c => el('p', 'small-muted', c.name + ' (' + c.type + ')')));
      describe.append(section);
    }
    // An example the teacher added but left blank would read "입력 없음 / 출력 없음" to the student.
    const shownExamples = (problem.examples || []).filter(example => example.input?.trim() || example.output?.trim());
    if (shownExamples.length) {
      const examples = el('section', 'statement-examples');
      examples.append(el('h3', '', '입출력 예제'));
      for (const [index, example] of shownExamples.entries()) {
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
  bindContextMenu(describe, () => textMenuActions(describe, '문제 설명 복사'));
  refreshDescription();
  const tabs = el('div', 'file-tabs'), editorHost = el('div', 'workbench-editor');
  const openTabs = new Map();
  tabs.setAttribute('role', 'group'); tabs.setAttribute('aria-label', '열린 파일');
  const emptyEditor = el('div', 'editor-empty-state');
  emptyEditor.append(svgIcon('file'), el('strong', '', '열린 파일이 없습니다'), el('p', 'small-muted', '프로젝트 탐색기에서 파일을 선택하세요.'));
  emptyEditor.hidden = true;
  const splitRow = el('div', 'workbench-split');
  const sharedStatement = fixedDescription && !hideDescription && shell?.setProblemStatement;
  const descriptionPane = !sharedStatement && fixedDescription && !hideDescription && shell?.registerEditorRightPane
    ? el('div', 'editor-right-pane') : null;
  if (descriptionPane) descriptionPane.append(describe);
  const status = el('div', 'workbench-status'); status.setAttribute('role', 'status');
  const sourceWarning = el('p', 'warning-note'); sourceWarning.hidden = true; sourceWarning.setAttribute('role', 'status');
  const descriptionSlot = shell?.panelView?.('problems') || null;
  function report(text, slot = 'file', options) {
    status.textContent = text;
    shell?.setStatus?.(slot, text, options);
  }
  editorHost.addEventListener('compositionstart', () => { composing = true; });
  editorHost.addEventListener('compositionend', () => { composing = false; });
  const editor = monaco.editor.create(editorHost, { theme: applySyntaxTheme(monaco, settings), automaticLayout: true, insertSpaces: true,
    scrollBeyondLastLine: false, mouseWheelZoom: true, renderLineHighlight: 'all', ...editorOptionsFor(settings, language) });
  const { CtrlCmd, Shift } = monaco.KeyMod;
  const { Equal, Minus, NumpadAdd, NumpadSubtract } = monaco.KeyCode;
  disposables.push(editor.addAction({
    id: 'classtime-font-zoom-in', label: '편집기 글자 확대',
    keybindings: [CtrlCmd | Equal, CtrlCmd | Shift | Equal, CtrlCmd | NumpadAdd],
    run: () => editor.getAction('editor.action.fontZoomIn').run()
  }), editor.addAction({
    id: 'classtime-font-zoom-out', label: '편집기 글자 축소',
    keybindings: [CtrlCmd | Minus, CtrlCmd | NumpadSubtract],
    run: () => editor.getAction('editor.action.fontZoomOut').run()
  }));
  function activateLanguageService() {
    const model = selected && models.get(selected.id);
    if (!model) return;
    if (javaProject && selected.path.endsWith('.java') && isJavaAnalysisVisible()) javaLsp.open(model, state => {
      if (disposed || !selected || models.get(selected.id) !== model) return;
      shell?.setStatus?.('language', state?.ready ? 'Java 자동완성 연결됨' : '기본 Java 자동완성',
        { side: 'right', tone: state?.ready ? 'ok' : '' });
    }, javaProject, selected.path);
    if (language === 'csharp' && selected.path.endsWith('.cs') && csharpLsp) csharpLsp.open(model, libraries, nugetPackages, state => {
      if (disposed || !selected || models.get(selected.id) !== model) return;
      shell?.setStatus?.('language', state?.ready ? (state.warning || 'C# Roslyn 자동완성 연결됨') : `기본 C# 자동완성 · ${(state?.reason || 'Roslyn을 사용할 수 없음').slice(0, 100)}`,
        { side: 'right', tone: state?.ready && !state.warning ? 'ok' : 'warn' });
    }, csharpTargetFramework, () => problem.files.filter(file => file !== selected && /\.cs$/i.test(file.path)).map(file => file.content), editor);
  }
  function rememberView() {
    if (dynamicTabs) {
      savedView.openFileIds = [...openTabs.keys()];
      // External references are transient; keep the last real source tab for the next session.
      if (!reference) savedView.selectedFileId = selected?.id || null;
      else if (!openTabs.has(savedView.selectedFileId)) savedView.selectedFileId = openTabs.keys().next().value || null;
    }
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
    const fileLang = fileLanguage(file, language);
    const source = model.getValue();
    let cached = diagnosticCache.get(file.id);
    if (!cached || cached.source !== source || cached.path !== file.path || cached.language !== fileLang) {
      const warnings = fileLang === 'java' ? javaFileWarnings(file) : [];
      cached = { source, path: file.path, language: fileLang, warnings };
      diagnosticCache.set(file.id, cached);
      monaco.editor.setModelMarkers(model, 'classtime-source-name', warnings.map(warning => ({
      severity: monaco.MarkerSeverity?.Warning || 4, message: warning.message, startLineNumber: warning.lineNumber,
      endLineNumber: warning.lineNumber, startColumn: 1, endColumn: 1000
    })));
    monaco.editor.setModelMarkers(model, 'classtime-syntax', (Object.hasOwn(languages, fileLang) ? syntaxDiagnostics(source, fileLang) : []).map(item => ({
      severity: monaco.MarkerSeverity?.Error || 8, message: item.message, startLineNumber: item.lineNumber,
      startColumn: item.column, endLineNumber: item.endLineNumber, endColumn: item.endColumn
    })));
    }
    if (selected?.id === file.id) {
      const message = cached.warnings.map(warning => warning.message).join('\n');
      if (sourceWarning.textContent !== message) sourceWarning.textContent = message;
      sourceWarning.hidden = !cached.warnings.length;
    }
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
    if (descriptionPane || sharedStatement) return;
    if (view === 'tabs' && descriptionSlot) {
      // Tab view moves the statement into the bottom panel so the editor keeps the full width.
      if (describe.parentElement !== descriptionSlot) descriptionSlot.append(describe); describe.hidden = false; editorHost.hidden = false;
    } else {
      if (describe.parentElement !== splitRow) splitRow.append(describe);
      describe.hidden = view === 'tabs';
      editorHost.hidden = view === 'tabs' && !descriptionSlot;
    }
  }
  function modelFor(file) {
    if (!models.has(file.id)) {
      const model = monaco.editor.createModel(file.content, fileLanguage(file, language));
      models.set(file.id, model);
      disposables.push(model.onDidChangeContent(() => {
        if (compactFocus?.model === model) clearCompactFocus();
        file.content = model.getValue();
        // A compiler result describes the previous project snapshot, including dependent files.
        if (markers.size) {
          markers.clear();
          for (const model of models.values()) monaco.editor.setModelMarkers(model, 'classtime-compiler', []);
          shell?.setStatus?.('diagnostics', '컴파일 진단 갱신 필요', { side: 'left' });
        }
        sourceDiagnostics(file);
        onCodeSelection?.(null, file.path);
        if (!applying) onChange(file);
        if (file.path.endsWith('.java')) javaLsp?.update?.(javaProject);
      }));
    }
    return models.get(file.id);
  }
  function select(file) {
    if (!file || disposed) return;
    if (dynamicTabs) openFileTab(file);
    definitionRequest++;
    if (selected !== file) onCodeSelection?.(null);
    if (selected !== file) { clearCompactFocus(); cancelTutorComment?.(); }
    if (selected) { rememberView(); const state = editor.saveViewState(); if (state) views.set(selected.id, state); }
    selected = file;
    emptyEditor.hidden = true;
    const model = modelFor(file);
    if (editor.getModel?.() !== model) editor.setModel(model);
    reference?.tab.remove();
    reference?.model.dispose();
    referencePreview?.model.dispose();
    reference = referencePreview = null;
    activateLanguageService();
    if (views.has(file.id)) editor.restoreViewState(views.get(file.id));
    else if (savedView.files[file.id]) {
      const { lineNumber, column, scrollTop, scrollLeft } = savedView.files[file.id];
      const position = models.get(file.id).validatePosition?.({ lineNumber, column }) || { lineNumber, column };
      editor.setPosition?.(position); editor.setScrollPosition?.({ scrollTop, scrollLeft });
    }
    sourceDiagnostics(file); saveView();
    monaco.editor.setModelMarkers(models.get(file.id), 'classtime-compiler', markers.get(file.id) || []);
    if (descriptionView() !== 'tabs' || descriptionSlot) editorHost.hidden = false;
    editor.updateOptions({ readOnly: studentLocked || (!editable && file.readOnly) });
    syncToolbarAvailability();
    const readOnly = !editable && file.readOnly;
    report(`${file.path}${readOnly ? ' · 읽기 전용' : ''}`, 'file', { tone: readOnly ? 'warn' : '' });
    shell?.setStatus?.('language', fileType(file.path).label, { side: 'right' });
    if (shell?.breadcrumb) {
      clear(shell.breadcrumb);
      shell.breadcrumb.append(el('span', '', problem.title || '문제'));
      const segments = file.path.split('/');
      for (const segment of segments.slice(0, -1)) shell.breadcrumb.append(svgIcon('right', 'crumb-arrow'), el('span', '', segment));
      shell.breadcrumb.append(svgIcon('right', 'crumb-arrow'), fileIcon(file.path), el('span', 'breadcrumb-file', segments.at(-1)));
    }
    for (const child of tabs.children) {
      const active = child.dataset.fileId === file.id;
      child.classList.toggle('selected', active);
      (child._tabButton || child).setAttribute('aria-pressed', String(active));
    }
    openTabs.get(file.id)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    onFileSelected(file);
    for (const hint of unmountedHints) if (hint.file === file.path) {
      unmountedHints.delete(hint);
      mountTutorHint(hint, undefined, undefined, true);
    }
    const hints = pendingTutorHints.get(file.id);
    if (hints) {
      markTutorTab(file, null);
      for (const hint of hints) playTutorHint(hint.focus, hint.origin);
    }
  }
  if (monaco.languages?.registerDefinitionProvider && monaco.editor.registerEditorOpener) {
    const definitions = createSourceDefinitionLookup(language);
    const service = language === 'java' ? javaLsp : language === 'csharp' ? csharpLsp : null;
    function localLinks(matches) {
      return matches.map(({ file, offset, length }) => {
        const destination = modelFor(file);
        const start = destination.getPositionAt(offset), end = destination.getPositionAt(offset + length);
        return { uri: destination.uri, range: { startLineNumber: start.lineNumber, startColumn: start.column,
          endLineNumber: end.lineNumber, endColumn: end.column } };
      });
    }
    async function serviceDefinition(file, model, position, token, local) {
      const request = ++definitionRequest, version = model.getVersionId?.();
      let result;
      const sourceFiles = language === 'csharp' ? [file, ...problem.files.filter(item => item !== file && /\.cs$/i.test(item.path))] : [];
      const snapshot = problem.files.map(item => ({ item, path: item.path, content: item.content }));
      const sources = language === 'csharp' ? sourceFiles.slice(1).map(item => item.content) : undefined;
      try { result = await service.definition(model, position, sources); }
      catch (_) { result = null; }
      if (disposed || token?.isCancellationRequested || request !== definitionRequest
        || model !== editor.getModel() || version !== model.getVersionId?.()
        || snapshot.length !== problem.files.length || snapshot.some(({ item, path, content }, index) =>
          problem.files[index] !== item || item.path !== path || item.content !== content)) return [];
      if (!result?.range) return localLinks(local);
      if (result.path || Number.isInteger(result.sourceIndex)) {
        const destination = Number.isInteger(result.sourceIndex) ? sourceFiles[result.sourceIndex]
          : problem.files.find(item => item.path.replaceAll('\\', '/') === result.path.replaceAll('\\', '/'));
        if (!destination) return localLinks(local);
        const target = modelFor(destination);
        return [{ uri: target.uri, range: target.validateRange?.(result.range) || result.range }];
      }
      if (typeof result.content !== 'string' || !result.id || !result.name) return localLinks(local);
      if (referencePreview?.id !== result.id || referencePreview?.content !== result.content) {
        referencePreview?.model.dispose();
        const preview = monaco.editor.createModel(result.content, languages[language]);
        referencePreview = { ...result, model: preview };
      }
      const target = referencePreview.model;
      return [{ uri: target.uri, range: target.validateRange?.(result.range) || result.range }];
    }
    disposables.push(monaco.languages.registerDefinitionProvider(languages[language] || monacoLanguageId(language), {
      provideDefinition(model, position, token) {
        const file = problem.files.find(item => models.get(item.id) === model);
        if (disposed || token?.isCancellationRequested || !file || fileLanguage(file, language) !== language) return [];
        const local = definitions(problem.files, file, model.getOffsetAt(position));
        if (service?.definition && (!local.length || service.isActive?.())) {
          return serviceDefinition(file, model, position, token, local);
        }
        return localLinks(local);
      }
    }));
    disposables.push(monaco.editor.registerEditorOpener({
      openCodeEditor(source, uri, selection) {
        if (source !== editor || disposed) return false;
        if (referencePreview?.model.uri.toString() === uri.toString()) {
          saveView();
          if (selected) views.set(selected.id, editor.saveViewState());
          cancelTutorComment?.();
          selected = null;
          reference = referencePreview;
          referencePreview = null;
          const tab = action('', () => editor.focus?.(), 'file-tab');
          tab.append(svgIcon('lock'), el('span', 'file-tab-label', reference.name));
          tab.title = reference.name + ' · 외부 참조 · 읽기 전용';
          tab.setAttribute('aria-label', tab.title);
          for (const child of tabs.children) {
            child.classList.toggle('selected', false);
            (child._tabButton || child).setAttribute('aria-pressed', 'false');
          }
          tab.classList.add('selected');
          tab.setAttribute('aria-pressed', 'true');
          tabs.append(tab);
          reference.tab = tab;
          editor.updateOptions({ readOnly: true });
          clearCompactFocus();
          editor.setModel(reference.model);
          syncToolbarAvailability();
          sourceWarning.hidden = true;
          report(tab.title, 'file', { tone: 'warn' });
          if (shell?.breadcrumb) {
            clear(shell.breadcrumb);
            shell.breadcrumb.append(el('span', '', '외부 참조'), svgIcon('right', 'crumb-arrow'), el('span', '', reference.name));
          }
        } else {
          const file = problem.files.find(item => models.get(item.id)?.uri.toString() === uri.toString());
          if (!file || file === selected) return false;
          select(file);
        }
        if (selection && 'endLineNumber' in selection) {
          editor.setSelection(selection);
          editor.revealRangeInCenter?.(selection);
        } else if (selection) {
          editor.setPosition(selection);
          editor.revealPositionInCenter?.(selection);
        }
        return true;
      }
    }));
  }
  function closeFileTab(file) {
    const item = openTabs.get(file.id);
    if (!item) return;
    if (selected === file) { rememberView(); const state = editor.saveViewState(); if (state) views.set(file.id, state); }
    const remaining = [...openTabs.keys()], index = remaining.indexOf(file.id);
    const hadFocus = item.contains?.(document.activeElement);
    openTabs.delete(file.id); item.remove();
    if (selected === file) {
      const nextId = remaining[index + 1] || remaining[index - 1];
      if (nextId) select(problem.files.find(f => f.id === nextId));
      else {
        definitionRequest++; cancelTutorComment?.(); selected = null;
        clearCompactFocus(); editor.setModel(null); editor.updateOptions({ readOnly: true }); sourceWarning.hidden = true; emptyEditor.hidden = false;
        syncToolbarAvailability();
        shell?.setStatus?.('language', null);
        onCodeSelection?.(null); onFileSelected(null);
        report('프로젝트 탐색기에서 파일을 열어 주세요.');
        if (shell?.breadcrumb) clear(shell.breadcrumb);
      }
    }
    saveView();
    if (hadFocus) {
      const neighbor = openTabs.get(selected?.id || remaining[index + 1] || remaining[index - 1]);
      if (neighbor) (neighbor._tabButton || neighbor).focus?.({ preventScroll: true });
      else editor.focus?.();
    }
  }
  function openFileTab(file) {
    if (openTabs.has(file.id)) return;
    const button = action('', () => select(file), 'file-tab');
    button.append(fileIcon(file.path), el('span', 'file-tab-label', dynamicTabs ? file.path.split('/').at(-1) : file.path));
    if (file.readOnly) button.append(svgIcon('lock', 'file-readonly-icon'));
    if (dynamicTabs && problem.files.filter(item => item.path.split('/').at(-1).toLowerCase() === file.path.split('/').at(-1).toLowerCase()).length > 1) button.append(el('span', 'file-tab-directory', file.path.split('/').slice(0, -1).join('/') || '루트'));
    button.title = file.readOnly ? `${file.path} · 읽기 전용 파일` : file.path;
    button.setAttribute('aria-label', button.title);
    button.dataset.fileId = file.id;
    const fileMenu = () => [buttonMenuAction(button, '파일 열기'), copyMenuAction('파일 이름 복사', file.path.split('/').at(-1)), copyMenuAction('상대 경로 복사', file.path),
      ...(dynamicTabs ? [null, menuAction('탭 닫기', () => closeFileTab(file)),
        menuAction('다른 탭 닫기', () => { select(file); for (const other of problem.files) if (other !== file) closeFileTab(other); }, openTabs.size <= 1),
        menuAction('오른쪽 탭 닫기', () => { const ids = [...openTabs.keys()]; for (const id of ids.slice(ids.indexOf(file.id) + 1)) closeFileTab(problem.files.find(item => item.id === id)); }, [...openTabs.keys()].at(-1) === file.id),
        menuAction('모든 탭 닫기', () => { for (const other of problem.files) closeFileTab(other); })] : [])];
    if (!dynamicTabs) { bindContextMenu(button, fileMenu); tabs.append(button); openTabs.set(file.id, button); return; }
    const wrap = el('div', 'file-tab-wrap'); wrap.dataset.fileId = file.id; wrap._tabButton = button;
    const close = action('', () => closeFileTab(file), 'file-tab-close', 'close');
    close.title = `${file.path} 닫기`; close.setAttribute('aria-label', close.title);
    wrap.append(button, close); tabs.append(wrap); openTabs.set(file.id, wrap);
    bindContextMenu(wrap, fileMenu);
    wrap.addEventListener('auxclick', event => { if (event.button === 1) { event.preventDefault(); closeFileTab(file); } });
    if (pendingTutorHints.has(file.id)) wrap.classList.add('has-clio-hint');
  }
  if (!dynamicTabs) for (const file of problem.files) openFileTab(file);
  else for (const id of savedView.openFileIds || []) {
    const file = problem.files.find(item => item.id === id);
    if (file) openFileTab(file);
  }
  function canFormat() { return !studentLocked && !!selected && (editable || !selected.readOnly) && formattable.has(language) && fileLanguage(selected, language) === language; }
  function format() {
    if (!canFormat() || composing) return;
    const model = editor.getModel(), original = model.getValue();
    const reason = formatSafetyReason(original, language);
    if (reason) { report(reason, 'file', { tone: 'warn' }); return; }
    const formatted = formatJava(original, resolveEditorStyle(settings, language).tabSize, language);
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
  function syncToolbarAvailability() {
    for (const { button, command } of toolbarKeys) {
      if (command === 'format') button.disabled = !canFormat();
      else if (command === 'run' || command === 'check') button.disabled = studentLocked || commandAvailability?.[command] === false;
      else if (command === 'stop' && commandAvailability) button.disabled = !commandAvailability.stop;
    }
  }
  function canInvoke(command) {
    return !disposed && !composing && toolbarKeys.find(entry => entry.command === command)?.button.disabled !== true;
  }
  function shortcutAction(label, handler, icon, command, className, showKey = false) {
    const button = action('', () => { if (canInvoke(command)) return handler(); }, className, icon);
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
  toolbar.append(shortcutAction('저장', onSave, 'save', 'save', 'button subtle'),expandFocusButton);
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
    nextFile: () => { const files = dynamicTabs ? [...openTabs.keys()].map(id => problem.files.find(file => file.id === id)).filter(Boolean) : problem.files; const index = files.indexOf(selected); if (files.length) select(files[(index + 1) % files.length]); },
    palette: () => (shell?.openPalette ? shell.openPalette() : editor.trigger('classtime', 'editor.action.quickCommand')) };
  function bindCommands() {
    commandIds.forEach(command => command.dispose()); commandIds = [];
    for (const [key, binding] of Object.entries(settings.shortcuts)) {
      if (!callbacks[key]) continue;
      const parts = binding.split('+'), code = parts.pop(); let value = monaco.KeyCode[code.length === 1 ? `Key${code}` : code];
      for (const modifier of parts) value |= modifier === 'Ctrl' ? monaco.KeyMod.CtrlCmd : modifier === 'Shift' ? monaco.KeyMod.Shift : monaco.KeyMod.Alt;
      commandIds.push(editor.addAction({ id: `classtime-${key}`, label: `ClassTime ${key}`, keybindings: [value], run: () => Promise.resolve().then(() => { if (canInvoke(key)) return callbacks[key](); }).catch(showError) }));
    }
  }
  editorHost.append(emptyEditor);
  splitRow.append(editorHost);
  if (!sharedStatement) splitRow.append(descriptionPane || describe);
  const releaseStatementSplit = !sharedStatement && fixedDescription && !hideDescription
    ? addStatementSplitter(splitRow, descriptionPane || describe, { side: 'right', defaultWidth: 40 }) : null;
  if (shell?.tabStrip) { clear(shell.tabStrip); shell.tabStrip.append(tabs); outer.append(toolbar, sourceWarning, splitRow, status); }
  else outer.append(toolbar, tabs, sourceWarning, splitRow, status);
  host.append(outer);
  placeDescription();
  if (sharedStatement) shell.setProblemStatement(describe, { allowAi: problem.aiHelp === true });
  const releaseDescriptionPane = descriptionPane && shell.registerEditorRightPane(descriptionPane, describe, '문제 설명');
  const restoredId = dynamicTabs && savedView.openFileIds ? (openTabs.has(savedView.selectedFileId) ? savedView.selectedFileId : openTabs.keys().next().value) : savedView.selectedFileId;
  const initialFile = problem.files.find(file => file.id === restoredId) || (dynamicTabs && savedView.openFileIds ? null : problem.files[0]);
  if (initialFile) select(initialFile);
  else if (dynamicTabs) { editor.setModel(null); editor.updateOptions({ readOnly: true }); emptyEditor.hidden = false; report('프로젝트 탐색기에서 파일을 열어 주세요.'); }
  syncToolbarAvailability();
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
  if (onCodeSelection && editor.onDidChangeCursorSelection) disposables.push(editor.onDidChangeCursorSelection(({ selection, source }) => {
    const model = editor.getModel();
    if (!selected || model !== models.get(selected.id) || selection.isEmpty()) { onCodeSelection(null); return; }
    if (source !== 'mouse' && source !== 'keyboard') return;
    const crlf = model.getEOL() === '\r\n';
    const start = model.getOffsetAt(selection.getStartPosition()) - (crlf ? selection.startLineNumber - 1 : 0);
    const end = model.getOffsetAt(selection.getEndPosition()) - (crlf ? selection.endLineNumber - 1 : 0);
    const compact = model.getValueInRange(selection).trim().replace(/\s+/g, ' ');
    onCodeSelection({
      file: selected.path, start, end, firstLine: selection.startLineNumber,
      lastLine: selection.endLineNumber - Number(selection.endColumn === 1 && selection.endLineNumber > selection.startLineNumber),
      preview: compact.length > 96 ? `${compact.slice(0, 96)}…` : compact
    });
  }));
  disposables.push(editor.onDidChangeCursorPosition(event => {
    scheduleView();
    shell?.setStatus?.('cursor', `줄 ${event.position.lineNumber}, 열 ${event.position.column}`, { side: 'right' });
    if (selected && !shell) status.textContent = `${selected.path} · ${language}${!editable && selected.readOnly ? ' · 읽기 전용' : ''} · ${event.position.lineNumber}:${event.position.column}`;
  }));
  if (editor.onDidFocusEditorText) disposables.push(editor.onDidFocusEditorText(activateLanguageService));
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
    if (!model) {
      file.content = content;
      if (file.path.endsWith('.java')) javaLsp?.update?.(javaProject);
      return;
    }
    if (model.getValue() === content) { file.content = content; return; }
    applying = true;
    try { model.setValue(content); }
    finally { applying = false; }
    file.content = model.getValue();
    sourceDiagnostics(file);
  }
  function markTutorTab(file, hint) {
    const tab = [...tabs.children].find(child => child.dataset.fileId === file.id);
    if (hint) pendingTutorHints.set(file.id, [...(pendingTutorHints.get(file.id) || []), hint]);
    else pendingTutorHints.delete(file.id);
    tab?.classList.toggle('has-clio-hint', !!hint);
    if (hint) {
      tab?.setAttribute('aria-description', '클리오 AI 힌트가 있습니다');
      tab?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    } else tab?.removeAttribute('aria-description');
  }
  function tutorRange(model, focus) {
    const range = new monaco.Range(focus.startLine, focus.startColumn, focus.endLine, focus.endColumn);
    return range.equalsRange(model.validateRange(range)) && model.getValueInRange(range).replace(/\r\n?/g, '\n') === focus.source ? range : null;
  }
  function showTutorEditor() {
    showEditor();
    if (editorHost.hidden) { editorHost.hidden = false; editor.layout(); }
  }
  function playTutorHint(focus, origin, initialPoint, batch) {
    const model = editor.getModel(), range = tutorRange(model, focus);
    if (focus.hidden || batch?.cancelled) return false;
    if (!range) {
      if (tutorHints.delete(focus)) saveTutorHints();
      return false;
    }
    cancelTutorComment?.();
    showTutorEditor();
    for (const entry of tutorSelections) {
      if (sameTutorHint(entry.hint, focus)) {
        editor.revealRangeInCenterIfOutsideViewport(range, monaco.editor.ScrollType.Immediate);
        if (!batch?.visit) return true;
        return batch.visit(()=>{
          if (disposed || editor.getModel() !== model || !tutorHints.has(entry.hint)) return null;
          const box=editor.getDomNode?.()?.getBoundingClientRect();
          const p=editor.getScrolledVisiblePosition?.(range.getStartPosition());
          return box && p && p.top>=0 && p.top<box.height && p.left>=0 && p.left<box.width
            ? {x:box.left+p.left,y:box.top+p.top+p.height*.55} : null;
        });
      }
    }
    if (batch) return new Promise(resolve => {
      if (!mountTutorHint(focus, origin, initialPoint, false, batch, resolve)) resolve(false);
    });
    if (playingTutorHint || activeTutorBatch) {
      tutorHints.add(focus);
      saveTutorHints();
      if (!tutorHintQueue.some(hint => sameTutorHint(hint.focus, focus))) tutorHintQueue.push({ focus, origin });
      return true;
    }
    return mountTutorHint(focus, origin, initialPoint);
  }
  function sameTutorHint(a, b) {
    return ['file', 'startLine', 'startColumn', 'endLine', 'endColumn', 'source'].every(key => a[key] === b[key]) &&
      a.kind === b.kind && a.groupId === b.groupId && a.order === b.order && (!b.note || a.note === b.note);
  }
  function mountTutorHint(hint, origin, initialPoint, restore = false, batch, complete) {
    const model = editor.getModel(), range = tutorRange(model, hint);
    if (hint.hidden || batch?.cancelled) return false;
    if (!range) { tutorHints.delete(hint); saveTutorHints(); return false; }
    if (hint.kind === 'focus') {
      clearCompactFocus();
      for (const entry of [...tutorSelections]) if (entry.hint.kind === 'focus') entry.clear();
      for (const saved of [...tutorHints]) if (saved.kind === 'focus' && saved !== hint) { tutorHints.delete(saved); unmountedHints.delete(saved); }
    }
    tutorHints.add(hint);
    saveTutorHints();
    if (!restore && !batch) playingTutorHint = true;
    const entry = { hint, clear: showTutorSelection(editor, monaco, model, range, origin, initialPoint, hint.note,
      () => {
        tutorSelections.delete(entry);
        if (compactFocus?.hint === hint) clearCompactFocus();
        if (!disposed && !hint.hidden) { tutorHints.delete(hint); saveTutorHints(); }
      }, success => { if (batch) complete(success !== false); else if (!restore) queueMicrotask(() => {
        playingTutorHint = false;
        drainTutorHints();
      }); }, {
        restore, batch, kind: hint.kind, groupId: hint.groupId, order: hint.order, noteOffset: hint.noteOffset, noteSize: hint.noteSize,
        onRangeChange: (start, end) => {
          Object.assign(hint, { startLine: start.lineNumber, startColumn: start.column, endLine: end.lineNumber, endColumn: end.column });
          saveTutorHints();
        },
        onNoteMove: offset => { hint.noteOffset = offset; saveTutorHints(); },
        onNoteResize: size => { hint.noteSize = size; saveTutorHints(); },
        onNoteClose: () => { delete hint.note; delete hint.noteOffset; delete hint.noteSize; saveTutorHints(); }
      }) };
    tutorSelections.add(entry);
    return true;
  }
  function drainTutorHints() {
    while (!disposed && !activeTutorBatch && !playingTutorHint && tutorHintQueue.length) {
      const next = tutorHintQueue.shift();
      focusTutorCode(next.focus, false, next.origin);
    }
  }
  function beginTutorWork(origin) {
    activeTutorBatch?.cancel();
    const batch = createTutorWorkBatch(origin);
    activeTutorBatch = batch;
    const cancel = batch.cancel;
    batch.cancel = () => {
      cancel();
      if (activeTutorBatch === batch) activeTutorBatch = undefined;
    };
    const finish = batch.finish;
    batch.finish = async () => {
      await finish();
      if (activeTutorBatch === batch) activeTutorBatch = undefined;
      drainTutorHints();
    };
    return batch;
  }
  /** The comment Clio just committed glows for a moment so the student sees what changed. */
  function flashTutorLine(lineNumber) {
    const flash = editor.createDecorationsCollection?.([{
      range: new monaco.Range(lineNumber, 1, lineNumber, 1),
      options: { isWholeLine: true, className: 'clio-line-flash', linesDecorationsClassName: 'clio-line-flash-gutter' }
    }]);
    if (flash) setTimeout(() => flash.clear(), 1800);
  }
  function applyTutorComment(comment, focus, origin, batch) {
    const location = comment.location;
    const file = problem.files.find(item => item.path === location.file);
    if (studentLocked || !file || file.readOnly || disposed || batch?.cancelled || cancelTutorComment) return Promise.resolve(null);
    if (file !== selected) select(file);
    const model = editor.getModel(), range = tutorRange(model, location);
    if (!range) return Promise.resolve(null);
    const localFocus = focus?.file === file.path ? tutorRange(model, focus) : null;
    const lineNumber = range.startLineNumber;
    const indent = model.getLineContent(lineNumber).match(/^\s*/)[0];
    const lines = model.getValue().split(/\r\n?|\n/);
    const marker = language === 'python' ? '#' : '//';
    const line = `${indent}${marker} ${comment.text}`;
    // Verify that the language treats the inserted line as a comment at this location.
    if (/\\\s*$/.test(lines[lineNumber - 2] || '') ||
        (language === 'python' && lineNumber <= 2 && lines.slice(0, 2).some(value => /^\s*#.*(?:coding\s*[:=]|!)/.test(value)))) return Promise.resolve(null);
    const tokens = monaco.editor.tokenize([...lines.slice(0, lineNumber - 1), line].join('\n'), model.getLanguageId()).at(-1) || [];
    if (!tokens.findLast(token => token.offset <= indent.length)?.type.startsWith('comment')) return Promise.resolve(null);
    showTutorEditor();
    return new Promise(resolve => {
      const version = model.getVersionId();
      let unsubscribeCancel;
      const edit = model.onDidChangeContent(() => cancelTutorComment?.());
      const stop = showTutorComment(editor, monaco, range, line, origin, point => {
        unsubscribeCancel?.(); edit.dispose(); cancelTutorComment = undefined;
        if (batch?.cancelled || disposed || editor.getModel() !== model || model.getVersionId() !== version) { resolve(null); return; }
        editor.pushUndoStop();
        const applied = editor.executeEdits('classtime-clio-comment', [{ range: new monaco.Range(lineNumber, 1, lineNumber, 1), text: line + model.getEOL() }]);
        if (!applied) { resolve(null); return; }
        editor.pushUndoStop();
        flashTutorLine(lineNumber);
        let next = focus;
        if (localFocus) {
          const startLine = focus.startLine + Number(focus.startLine >= lineNumber);
          const endLine = focus.endLine + Number(focus.endLine >= lineNumber);
          const nextRange = new monaco.Range(startLine, focus.startColumn, endLine, focus.endColumn);
          next = { ...focus, startLine, endLine, source: model.getValueInRange(nextRange).replace(/\r\n?/g, '\n') };
          playTutorHint(next, origin, point);
        } else if (focus?.file === file.path) next = undefined;
        else if (focus) focusTutorCode(focus, false, origin);
        resolve({ focus: next, insertedLine: line });
      }, batch);
      cancelTutorComment = () => {
        cancelTutorComment = undefined;
        unsubscribeCancel?.(); edit.dispose(); stop(); resolve(null);
      };
      unsubscribeCancel = batch?.onCancel?.(() => cancelTutorComment?.());
    });
  }
  function focusTutorCode(focus, replay = false, origin, batch) {
    const file = problem.files.find(item => item.path === focus.file);
    if (!file || disposed || batch?.cancelled) return false;
    if (compactFocus && (compactFocus.hint.file !== focus.file || focus.startLine < compactFocus.first || focus.endLine > compactFocus.last)) clearCompactFocus();
    focus = [...tutorHints].find(hint => sameTutorHint(hint, focus)) || { ...focus };
    if (focus.hidden) { delete focus.hidden; saveTutorHints(); }
    if (file !== selected) {
      if (!replay && !batch) {
        tutorHints.add(focus); saveTutorHints();
        if (!pendingTutorHints.get(file.id)?.some(hint => hint.focus === focus)) markTutorTab(file, { focus, origin });
        return true;
      }
      select(file);
    }
    return playTutorHint(focus, origin, undefined, batch);
  }
  // Use a distinct hidden-area source so ordinary folding is not overwritten.
  function clearCompactFocus() {
    if (!compactFocus) return false;
    compactFocus = null;
    expandFocusButton.hidden = true;
    editor.setHiddenAreas?.([], compactFocusSource);
    return true;
  }
  function compactTutorFocus(hint) {
    if (!hint || hint.kind !== 'focus' || hint.hidden || !editor.setHiddenAreas || selected?.path !== hint.file) return false;
    const model = editor.getModel();
    const range = model && tutorRange(model,hint);
    if (!range || !model.getLineCount || !model.getLineMaxColumn) return false;
    clearCompactFocus();
    if (editor.getHiddenAreas?.().some(r => r.startLineNumber <= range.endLineNumber && r.endLineNumber >= range.startLineNumber)) return false;
    const bounds = compactFocusBounds(model.getLineCount(),range.startLineNumber,range.endLineNumber);
    if (!bounds || !bounds.hidden.length) return false;
    const ranges=bounds.hidden.map(([a,b])=>new monaco.Range(a,1,b,model.getLineMaxColumn(b)));
    compactFocus={hint,model,first:bounds.first,last:bounds.last};
    expandFocusButton.hidden=false;
    try {
      editor.setHiddenAreas(ranges,compactFocusSource);
      editor.revealRangeInCenterIfOutsideViewport(range,monaco.editor.ScrollType.Immediate);
      return true;
    } catch {
      clearCompactFocus();
      return false;
    }
  }
  // Manager operates on view state only, never on code or the chat transcript.
  function listTutorHints() {
    if (disposed) return [];
    return [...tutorHints].map(hint => ({
      id: tutorHintId(hint), file: hint.file, startLine: hint.startLine, endLine: hint.endLine,
      kind: hint.kind || (hint.note ? 'note' : 'highlight'), note: hint.note || '', hidden: !!hint.hidden,
      groupId: hint.groupId || null, order: hint.order ?? 0,
      compact: compactFocus?.hint === hint, canCompact: hint.kind === 'focus' && !hint.hidden && typeof editor.setHiddenAreas === 'function' && selected?.path === hint.file
    }));
  }
  function detachTutorHint(hint) {
    if (compactFocus?.hint === hint) clearCompactFocus();
    unmountedHints.delete(hint);
    for (let i = tutorHintQueue.length - 1; i >= 0; i--) if (tutorHintQueue[i].focus === hint) tutorHintQueue.splice(i, 1);
    const file = problem.files.find(item => item.path === hint.file);
    if (file && pendingTutorHints.has(file.id)) {
      const remaining = pendingTutorHints.get(file.id).filter(item => item.focus !== hint);
      if (remaining.length) pendingTutorHints.set(file.id, remaining);
      else markTutorTab(file, null);
    }
    for (const entry of [...tutorSelections]) if (entry.hint === hint) entry.clear();
  }
  function manageTutorHints(action, id, origin, batch) {
    if (disposed) return false;
    const target = [...tutorHints].find(hint => tutorHintId(hint) === id);
    if (action === 'visit') return target ? focusTutorCode(target, true, origin, batch) : false;
    if (activeTutorBatch || playingTutorHint) return false;
    if (action === 'compact') return compactTutorFocus(target);
    if (action === 'expand') return target && compactFocus?.hint === target ? clearCompactFocus() : false;
    const targets = action === 'clear' ? [...tutorHints] : action === 'delete-group' && target?.groupId
      ? [...tutorHints].filter(hint => hint.groupId === target.groupId) : target ? [target] : [];
    if (!targets.length || !['hide','show','delete','delete-group','clear'].includes(action)) return false;
    for (const hint of targets) {
      if (action === 'show') {
        if (!hint.hidden) continue;
        delete hint.hidden;
        if (selected?.path === hint.file) mountTutorHint(hint, undefined, undefined, true);
        else unmountedHints.add(hint);
      } else {
        if (action === 'hide') hint.hidden = true;
        detachTutorHint(hint);
        if (action !== 'hide') tutorHints.delete(hint);
      }
    }
    saveTutorHints();
    return true;
  }
  function clearTutorFocus(groupId) {
    for (const hint of [...tutorHints]) if (hint.kind === 'focus' && hint.groupId === groupId) {
      detachTutorHint(hint); tutorHints.delete(hint);
    }
    saveTutorHints();
  }
  return { listTutorHints, manageTutorHints, clearTutorFocus, editor, toolbar, settings, selectFile: select, setFileContent, toggleDescriptionView, refreshDescription, activateLanguageService,
    applyTutorComment, focusTutorCode, beginTutorWork, activeFile: () => selected?.path,
    setStudentLocked(value) {
      studentLocked = !!value;
      if (studentLocked) cancelTutorComment?.();
      syncToolbarAvailability();
      editor.updateOptions({ readOnly: studentLocked || !selected || (!editable && !!selected.readOnly) });
    },
    setStudentCommandAvailability({ run, check, stop }) {
      commandAvailability = { run: !!run, check: !!check, stop: !!stop };
      syncToolbarAvailability();
    },
    feedbackHost: editorHost,
    setCheckLabel(label) {
      const check = toolbarKeys.find(entry => entry.command === 'check');
      if (check) { check.caption.textContent = label; updateToolbarKeys(); }
    },
    setMarkers: (fileId, items) => {
      if (items.length) markers.set(fileId, items); else markers.delete(fileId);
      if (models.has(fileId)) monaco.editor.setModelMarkers(models.get(fileId), 'classtime-compiler', items);
    }, setDiagnostics(result) {
    markers.clear();
    const files = new Map(problem.files.map(file => [file.path, file]));
    const resolved = new Map();
    for (const detail of result.details || [result]) {
      if (detail.stage !== 'compile') continue;
      for (const match of (detail.stderr || '').matchAll(/([^\r\n]+\.java):(\d+):\s*(error|warning):\s*([^\r\n]*)/g)) {
        const pathname = match[1].trim();
        if (!resolved.has(pathname)) resolved.set(pathname, sourcePath(pathname, problem.files));
        addCompilerDiagnostic(files.get(resolved.get(pathname)), { line: Number(match[2]), severity: match[3], message: match[4] });
      }
    }
    const { errors, warnings } = publishCompilerDiagnostics();
    return errors + warnings; // Preserve the legacy return contract.
  }, /** R3 run sessions: { file, line, column, severity, message } from core/runtime/diagnostics.cjs, any language. */
  showDiagnostics(items = []) {
    markers.clear();
    const files = new Map(problem.files.map(file => [file.path, file]));
    for (const d of items) addCompilerDiagnostic(files.get(d.file), d);
    return publishCompilerDiagnostics().errors;
  }, /** Jump to a diagnostic (diagnostics tab / console links). */
  reveal(filePath, line, column = 1) {
    const file = problem.files.find(f => f.path === filePath);
    if (disposed || !file || !Number.isSafeInteger(line) || line < 1) return false;
    select(file);
    showTutorEditor();
    const model = editor.getModel();
    const safeLine = Math.max(1, Math.min(model?.getLineCount?.() ?? Number.MAX_SAFE_INTEGER, Number.isFinite(line) ? Math.trunc(line) : 1));
    clearCompactFocus();
    const safeColumn = Math.max(1, Math.min(model?.getLineMaxColumn?.(safeLine) ?? Number.MAX_SAFE_INTEGER, Number.isSafeInteger(column) ? column : 1));
    const requested = { lineNumber: safeLine, column: safeColumn };
    const position = model?.validatePosition?.(requested) || requested;
    editor.setPosition?.(position);
    editor.revealLineInCenter?.(position.lineNumber);
    editor.focus?.();
    return true;
  }, dispose() {
    if (disposed) return; clearCompactFocus(); saveView(); disposed = true;
    cancelTutorComment?.();
    for (const selection of tutorSelections) selection.clear();
    activeTutorBatch?.cancel();
    tutorHintQueue.length = 0;
    unregisterPaletteFiles?.();
    releaseDescriptionPane?.();
    releaseStatementSplit?.();
    stopSettings();
    if (javaProject) javaLsp.disposeModel(javaProject);
    if (language === 'csharp') csharpLsp?.disposeModel();
    lifecycleWindow.removeEventListener?.('beforeunload', saveView);
    commandIds.forEach(d => d.dispose()); disposables.forEach(d => d.dispose());
    editor.dispose(); models.forEach(m => m.dispose()); diagnosticCache.clear();
    reference?.model.dispose(); referencePreview?.model.dispose();
    if (shell?.tabStrip) clear(shell.tabStrip);
    // The next problem may have no code editor (객관식·빈칸·단답형): drop this editor's status items.
    for (const id of ['file', 'language', 'cursor', 'diagnostics']) shell?.setStatus?.(id, null);
    describe.remove?.();
  } };
}
