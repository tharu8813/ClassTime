// 온라인 채점 창의 공통 읽기 전용 코드 뷰어(제출 코드·실시간 학습 현황·과거 채점 시점 코드).
// - Monaco가 있으면 읽기 전용 편집기(구문 강조·줄 번호·찾기)로, 없으면(테스트·초기화 실패) 텍스트 표로 표시한다.
// - 학생 코드는 모델 값(텍스트)으로만 넣으며 HTML로 해석하지 않는다. 편집·저장 경로가 없다.
// - 같은 파일 내용이 갱신되면 파일별 보기 상태(스크롤·커서)를 보존한다.
// - 뷰어의 DOM 노드는 다시 그려도 같은 노드를 재사용해야 Monaco 상태가 유지된다(호출자가 element를 다시 붙인다).
import { el, action, clear } from './dom.mjs';
import { readIdeSettings } from './ide-settings.mjs';
import { applySyntaxTheme, editorOptionsFor } from './editor-style.mjs';
import { splitCodeLines, nextLineSelection } from './cloud-grading-client.mjs';

const LANG = {
  java: 'java', py: 'python', c: 'c', h: 'cpp', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', cs: 'csharp', csproj: 'xml',
  sql: 'sql', js: 'javascript', mjs: 'javascript', ts: 'typescript', json: 'json', xml: 'xml', html: 'html', css: 'css',
  md: 'markdown', yml: 'yaml', yaml: 'yaml', ini: 'ini', properties: 'ini', txt: 'plaintext'
};
const STYLE_LANG = { java: 'java', python: 'python', c: 'c', cpp: 'cpp', csharp: 'csharp' };

export function languageForPath(path) {
  const name = String(path || '').split(/[\\/]/).pop().toLowerCase();
  const ext = name.includes('.') ? name.split('.').pop() : '';
  return LANG[ext] || 'plaintext';
}

// 편집기 선택 → 피드백용 줄 범위(1부터). 빈 선택은 커서가 있는 한 줄.
export function selectionToLines(selection) {
  if (!selection) return null;
  const start = Math.min(selection.startLineNumber, selection.endLineNumber);
  let end = Math.max(selection.startLineNumber, selection.endLineNumber);
  // Monaco 선택 범위는 시작이 끝보다 앞이다. 다음 줄 첫 칸에서 끝난 범위 선택은 그 줄을 포함하지 않는다.
  const endColumn = selection.startLineNumber <= selection.endLineNumber ? selection.endColumn : selection.startColumn;
  if (end > start && endColumn === 1) end -= 1;
  return Number.isInteger(start) && start >= 1 ? { anchor: start, start, end } : null;
}

/**
 * @param {object} options
 * @param {any} [options.monaco] 초기화된 Monaco(없으면 텍스트 표)
 * @param {string} [options.label] 접근성 이름
 * @param {(sel: {start:number,end:number}|null) => void} [options.onSelectLines] 줄 선택(피드백 위치)을 쓰는 화면만
 */
export function createReadOnlyCodeViewer({ monaco = null, label = '코드 (읽기 전용)', onSelectLines = null } = {}) {
  const root = el('div', 'code-viewer');
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', label);
  const toolbar = el('div', 'row-buttons code-viewer-toolbar');
  const host = el('div', 'code-viewer-host');
  root.append(toolbar, host);
  const useMonaco = typeof monaco?.editor?.create === 'function';
  const models = new Map(), viewStates = new Map();
  let editor = null, files = [], active = 0, key = null, selection = null, disposed = false, resizeObserver = null;
  // 호출자가 뷰어 노드를 화면에 붙이기 전에 편집기가 만들어지면 높이가 0으로 잡힌다. 붙은 뒤 크기가 바뀌면 다시 배치한다.
  const relayout = () => { if (editor && host.isConnected) editor.layout(); };

  function ensureEditor() {
    if (editor || !useMonaco) return editor;
    const settings = readIdeSettings();
    const look = editorOptionsFor(settings, 'java');
    editor = monaco.editor.create(host, {
      readOnly: true, domReadOnly: true, automaticLayout: true, theme: applySyntaxTheme(monaco, settings),
      fontSize: look.fontSize, fontFamily: look.fontFamily, fontLigatures: look.fontLigatures, lineHeight: look.lineHeight,
      lineNumbers: 'on', minimap: { enabled: false }, scrollBeyondLastLine: false, renderValidationDecorations: 'off',
      contextmenu: true, ariaLabel: label
    });
    if (typeof ResizeObserver === 'function') { resizeObserver = new ResizeObserver(relayout); resizeObserver.observe(host); }
    if (onSelectLines) {
      editor.onDidChangeCursorSelection?.(event => {
        if (event.source === 'api' || event.source === 'modelChange') return;
        const next = selectionToLines(event.selection);
        if (next && selection && next.start === selection.start && next.end === selection.end) return;
        selection = next;
        onSelectLines(selection);
      });
    }
    return editor;
  }

  function modelFor(file) {
    const language = languageForPath(file.path);
    let model = models.get(file.path);
    if (!model) {
      model = monaco.editor.createModel(file.content, language);
      models.set(file.path, model);
    } else if (model.getValue() !== file.content) {
      // 같은 파일의 새 리비전: 내용만 바꾸고 보기 상태는 뒤에서 되돌린다.
      model.setValue(file.content);
    }
    return model;
  }

  function saveView() {
    const path = files[active]?.path;
    if (editor && path) viewStates.set(path, editor.saveViewState());
  }

  function paintToolbar() {
    clear(toolbar);
    files.forEach((file, index) => {
      const tab = action(file.path, () => select(index), index === active ? 'button primary compact' : 'button subtle compact', file.origin === 'student' ? 'plus' : 'file');
      tab.setAttribute('aria-pressed', String(index === active));
      toolbar.append(tab);
    });
    if (useMonaco && files.length) {
      toolbar.append(action('코드 검색', () => { editor?.focus(); editor?.getAction?.('actions.find')?.run(); }, 'button subtle compact', 'search'));
    }
  }

  function paintFallback() {
    clear(host);
    const file = files[active];
    if (!file) return;
    const wrap = el('div', 'gradebook-table-wrap'), table = el('table', 'gradebook-table'), body = el('tbody');
    const head = el('thead'), tr = el('tr');
    for (const h of ['줄', '코드']) { const th = el('th', '', h); th.setAttribute('scope', 'col'); tr.append(th); }
    head.append(tr); table.append(head, body); wrap.append(table);
    splitCodeLines(file.content).forEach((line, i) => {
      const n = i + 1, row = el('tr'), num = el('td'), cell = el('td');
      const picked = selection && n >= selection.start && n <= selection.end;
      if (picked) row.setAttribute('aria-selected', 'true');
      if (onSelectLines) {
        const pick = el('button', 'button subtle compact', String(n));
        pick.type = 'button';
        pick.title = '피드백할 줄 선택 (Shift: 범위)';
        pick.addEventListener('click', event => { selection = nextLineSelection(selection, n, event.shiftKey); onSelectLines(selection); paintFallback(); });
        num.append(pick);
      } else num.textContent = String(n);
      const code = el('code', '', line);
      code.style.whiteSpace = 'pre';
      if (picked) code.style.fontWeight = '600';
      cell.append(code); row.append(num, cell); body.append(row);
    });
    host.append(wrap);
  }

  function paint() {
    paintToolbar();
    const file = files[active];
    if (!useMonaco) { paintFallback(); return; }
    if (!file) { editor?.setModel(null); return; }
    ensureEditor();
    const model = modelFor(file);
    if (editor.getModel() !== model) editor.setModel(model);
    const view = viewStates.get(file.path);
    if (view) editor.restoreViewState(view);
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(relayout);
  }

  function select(index) {
    if (index === active || !files[index]) return;
    saveView();
    active = index;
    selection = null;
    onSelectLines?.(null);
    paint();
  }

  /**
   * 파일 목록을 바꾼다. sourceKey(예: 객체 ID)가 같으면 아무것도 하지 않는다.
   * 다른 리비전이 들어와도 같은 경로의 파일은 스크롤·커서를 유지한다. 리비전 사이 이동(과거 ↔ 현재)도 같은 규칙이다.
   */
  function setFiles(next, sourceKey = null) {
    if (disposed) return;
    if (sourceKey !== null && sourceKey === key) return;
    key = sourceKey;
    const currentPath = files[active]?.path;
    // 같은 경로 내용이 바뀌는 경우 setValue 전에 보기 상태를 저장해 되돌린다.
    saveView();
    files = Array.isArray(next) ? next.filter(f => f && typeof f.path === 'string') : [];
    const keep = files.findIndex(f => f.path === currentPath);
    if (keep < 0) { active = 0; selection = null; onSelectLines?.(null); } else active = keep;
    if (useMonaco) {
      const paths = new Set(files.map(f => f.path));
      for (const [path, model] of models) if (!paths.has(path)) { model.dispose(); models.delete(path); viewStates.delete(path); }
    }
    paint();
  }

  return {
    element: root,
    setFiles,
    get activeFile() { return files[active] || null; },
    get lineSelection() { return selection; },
    clearSelection() { selection = null; if (!useMonaco) paintFallback(); },
    get usesMonaco() { return useMonaco; },
    dispose() {
      if (disposed) return;
      disposed = true;
      resizeObserver?.disconnect(); resizeObserver = null;
      editor?.dispose();
      for (const model of models.values()) model.dispose();
      models.clear(); viewStates.clear(); editor = null;
    }
  };
}
