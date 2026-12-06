import { renderDbRecovery } from './db-recovery.mjs';
import { svgIcon } from './icons.mjs';
import { el, action, clear, toast, showError, confirmAction } from './dom.mjs';

// Student DB tools for a competition problem (docs/COMPETITION_DESIGN.md §3, C4): the problem
// database's explorer, a query console like SSMS / MySQL Workbench, and [DB 초기화].
// `invoke(op, payload)` reaches student:db for the selected problem.
const LABEL = { mysql: 'MySQL', mssql: 'SQL Server' };
const HINT = '-- 예) SELECT * FROM 테이블이름;\n-- Ctrl+Enter: 실행 (선택한 부분만 실행할 수도 있습니다)\n';
const drafts = new Map(); // problem DB → console text, kept while the app is open

/** Rows as an HTML table; NULL is shown as NULL in italics, like SSMS / Workbench. */
export function resultTable(columns, rows) {
  const table = el('table', 'db-grid db-result-grid');
  const head = el('tr');
  head.append(el('th', 'db-row-number', ''));
  for (const name of columns) head.append(el('th', '', name));
  const thead = el('thead'); thead.append(head);
  const body = el('tbody');
  rows.forEach((row, i) => {
    const tr = el('tr');
    tr.append(el('td', 'db-row-number', i + 1));
    for (const value of row) tr.append(value === null ? el('td', 'db-null', 'NULL') : el('td', 'db-value', value));
    body.append(tr);
  });
  table.append(thead, body);
  return table;
}

/** Render one console run: result sets, changed-row counts, messages and the error. */
export function renderConsoleResult(host, result, { lineOffset = 0 } = {}) {
  clear(host);
  const at = line => line ? `줄 ${line + lineOffset}` : '';
  let set = 0;
  for (const item of result.items || []) {
    if (item.type === 'rows') {
      set++;
      const block = el('section', 'db-result-block');
      const count = item.truncated ? `처음 ${item.rows.length}행만 표시${item.count !== null ? ` (전체 ${item.count}행)` : ''}` : `${item.count ?? item.rows.length}개 행`;
      block.append(el('p', 'db-result-head', `결과 ${set} · ${at(item.line)} · ${count}`));
      if (item.columns.length) { const wrap = el('div', 'db-result-scroll'); wrap.append(resultTable(item.columns, item.rows)); block.append(wrap); }
      host.append(block);
    } else if (item.type === 'count') host.append(el('p', 'db-result-message', `${at(item.line)} · ${item.n}개 행이 적용되었습니다.`));
    else if (item.type === 'done') host.append(el('p', 'db-result-message', `${at(item.line)} · 완료: ${item.text}`));
    else if (item.type === 'message') host.append(el('p', 'db-result-message', item.text));
  }
  for (const error of result.errors?.length ? result.errors : result.error ? [result.error] : []) {
    host.append(el('p', 'db-result-error', `${error.line ? `${at(error.line)} · ` : ''}${error.number ? `오류 ${error.number}: ` : ''}${error.message}`));
  }
  if (result.ok) host.append(el('p', 'small-muted', `완료 · ${((result.elapsedMs || 0) / 1000).toFixed(2)}초`));
  if (!host.childElementCount) host.append(el('p', 'small-muted', '결과가 없습니다.'));
}

/** Explorer tree from the server's structure, including primary and foreign keys. */
function renderExplorer(host, status, { onTable, onInsert }) {
  clear(host);
  const tables = status.structure?.tables || [];
  if (!tables.length) { host.append(el('p', 'small-muted', '테이블이 없습니다.')); return; }
  for (const table of tables) {
    const item = el('details', 'db-explorer-table');
    const summary = el('summary');
    const name = el('button', 'db-explorer-name', table.name);
    name.type = 'button'; name.title = '클릭: 데이터 보기 · 더블클릭: 쿼리에 이름 넣기';
    name.addEventListener('click', event => { event.preventDefault(); onTable(table.name); });
    name.addEventListener('dblclick', event => { event.preventDefault(); onInsert(table.name); });
    summary.append(name, el('span', 'small-muted', ` ${status.counts?.[table.name] ?? '?'}행`));
    item.append(summary);
    const columns = el('ul', 'db-columns');
    for (const column of table.columns) {
      const pk = table.primaryKey?.includes(column.name);
      const fk = table.foreignKeys?.find(key => key.columns.includes(column.name));
      const row = el('li', 'db-column', `${column.name} ${column.sqlType}${column.nullable ? '' : ' NOT NULL'}${column.auto ? ' 자동 증가' : ''}${fk ? ` · 참조 ${fk.refTable}(${fk.refColumns.join(', ')})` : ''}`);
      if (pk) { row.append(svgIcon('key')); row.title = '기본 키'; }
      columns.append(row);
    }
    item.append(columns);
    host.append(item);
  }
  for (const view of status.structure?.views || []) {
    const row = el('div', 'db-explorer-view');
    const name = el('button', 'db-explorer-name', `${view} (뷰)`);
    name.type = 'button'; name.addEventListener('click', () => onTable(view));
    row.append(name); host.append(row);
  }
}

/**
 * The DB panel. Returns { refresh, element }.
 * `database` is the problem's { engine, name }; `invoke(op, payload)` calls student:db.
 */
export function renderDbTools(host, { database, invoke, disabled = false, onStatus = () => {} }) {
  clear(host);
  const engine = database.engine, key = `${engine}:${database.name}`;
  const root = el('div', 'db-tools');
  const toolbar = el('div', 'db-tools-bar');
  const state = el('span', 'db-tools-state', '확인 중…');
  const refreshButton = action('새로고침', () => refresh(), 'button subtle compact', 'refresh');
  const resetButton = action('DB 초기화', () => reset(), 'button compact');
  toolbar.append(el('strong', '', `${LABEL[engine]} · ${database.name}`), state, el('span', 'db-tools-spacer'), refreshButton, resetButton);
  const explorer = el('div', 'db-explorer');
  const editor = el('textarea', 'db-console-editor');
  editor.spellcheck = false;
  editor.value = drafts.get(key) ?? HINT;
  editor.setAttribute('aria-label', '쿼리');
  editor.addEventListener('input', () => drafts.set(key, editor.value));
  const runButton = action('쿼리 실행', () => run(), 'button primary compact', 'play');
  runButton.title = 'Ctrl+Enter';
  const output = el('div', 'db-console-output');
  output.append(el('p', 'small-muted', '쿼리를 실행하면 결과가 여기에 표시됩니다. 왼쪽 테이블 이름을 누르면 데이터를 볼 수 있습니다.'));
  const consoleColumn = el('div', 'db-console');
  const consoleBar = el('div', 'db-tools-bar');
  consoleBar.append(runButton, el('span', 'small-muted', 'Ctrl+Enter · 선택한 부분만 실행할 수 있습니다 · 각 문은 바로 저장(자동 커밋)됩니다'));
  consoleColumn.append(consoleBar, editor, output);
  const body = el('div', 'db-tools-body');
  body.append(explorer, consoleColumn);
  root.append(toolbar, body);
  if (!disabled) {
    const recovery = el('details', 'db-result-block');
    recovery.append(el('summary', '', '임시 채점 DB 복구'), renderDbRecovery());
    root.append(recovery);
  }
  host.append(root);

  let busy = false, status = null;
  const setBusy = value => { busy = value; for (const button of [runButton, resetButton, refreshButton]) button.disabled = value || disabled; if (!status?.exists) runButton.disabled = true; };
  editor.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); run().catch(showError); }
    if (event.key === 'Tab' && !event.shiftKey) { event.preventDefault(); editor.setRangeText('  ', editor.selectionStart, editor.selectionEnd, 'end'); }
  });

  async function refresh() {
    setBusy(true); state.textContent = '확인 중…'; state.className = 'db-tools-state';
    try {
      status = await invoke('status');
      if (status.connected === false) { state.textContent = status.message; state.className = 'db-tools-state warn'; clear(explorer); }
      else if (!status.exists) {
        state.textContent = status.ready ? '아직 이 PC에 DB가 없습니다. [DB 만들기]를 누르세요.' : '교사가 DB 정의를 아직 마치지 않았습니다.';
        state.className = 'db-tools-state warn'; clear(explorer);
        explorer.append(el('p', 'small-muted', 'DB를 만들면 테이블이 여기에 표시됩니다.'));
      } else {
        const tables = status.structure.tables.length;
        state.textContent = `테이블 ${tables}개 · 데이터 ${Object.values(status.counts || {}).reduce((a, b) => a + (b || 0), 0)}행`;
        renderExplorer(explorer, status, { onTable: name => showTable(name).catch(showError), onInsert: name => { editor.focus(); editor.setRangeText(name, editor.selectionStart, editor.selectionEnd, 'end'); drafts.set(key, editor.value); } });
      }
      resetButton.textContent = status.exists ? 'DB 초기화' : 'DB 만들기';
      resetButton.hidden = status.ready === false;
      onStatus(status);
    } finally { setBusy(false); }
    return status;
  }

  async function reset() {
    if (status?.exists && !await confirmAction(`"${database.name}" DB를 초기화할까요?`, 'DB 초기화', {
      detail: '수업의 처음 상태로 되돌립니다. 쿼리나 프로그램으로 바꾼 데이터와 테이블은 사라집니다.', warning: true })) return;
    setBusy(true);
    let result;
    try { result = await invoke('reset'); } finally { setBusy(false); }
    if (result?.canceled) return;
    if (!result?.ok) { clear(output); output.append(el('p', 'db-result-error', result?.message || 'DB를 만들지 못했습니다.')); for (const e of result?.errors || []) output.append(el('p', 'db-result-error', e.message)); return; }
    toast(`${database.name} DB를 ${status?.exists ? '초기화했습니다' : '만들었습니다'}. (${Object.entries(result.counts || {}).map(([t, n]) => `${t} ${n}행`).join(', ')})`, 'success');
    await refresh();
  }

  async function showTable(name) {
    if (busy) return;
    setBusy(true);
    try {
      const result = await invoke('table', { table: name });
      clear(output);
      if (!result.ok) { output.append(el('p', 'db-result-error', result.message)); return; }
      const block = el('section', 'db-result-block');
      block.append(el('p', 'db-result-head', `${name} · ${result.truncated ? `처음 ${result.rows.length}행` : `${result.rows.length}개 행`} · ${result.sql}`));
      const wrap = el('div', 'db-result-scroll'); wrap.append(resultTable(result.columns, result.rows)); block.append(wrap);
      output.append(block);
    } finally { setBusy(false); }
  }

  async function run() {
    if (busy || !status?.exists) return;
    const selected = editor.selectionEnd > editor.selectionStart;
    const script = selected ? editor.value.slice(editor.selectionStart, editor.selectionEnd) : editor.value;
    const lineOffset = selected ? editor.value.slice(0, editor.selectionStart).split('\n').length - 1 : 0;
    setBusy(true);
    clear(output); output.append(el('p', 'small-muted', '실행 중…'));
    let result;
    try { result = await invoke('query', { script }); } finally { setBusy(false); }
    renderConsoleResult(output, result, { lineOffset });
    // Data or tables may have changed: refresh the explorer counts quietly.
    if (!result.rejected && (result.items || []).some(item => item.type !== 'rows')) await refresh().catch(() => {});
  }

  setBusy(true);
  refresh().catch(error => { state.textContent = error.message; state.className = 'db-tools-state warn'; setBusy(false); });
  return { refresh, element: root, run, editor };
}
