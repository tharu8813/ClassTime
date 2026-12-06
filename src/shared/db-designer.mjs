import { api, el, action, iconButton, clear, toast, confirmAction } from './dom.mjs';
import { svgIcon } from './icons.mjs';
import { parseClipboardTable, mapPastedRows, validateDatabase } from './db-data.mjs';

// Teacher's DB editor for a competition problem (docs/COMPETITION_DESIGN.md §4, C3):
// table-definition SQL → structure from the real server → table data (Excel paste / .xlsx).
const LABEL = { mysql: 'MySQL', mssql: 'SQL Server' };
const PAGE = 100;
const SAMPLE = {
  mysql: 'CREATE TABLE 학과 (\n  학과코드 CHAR(2) PRIMARY KEY,\n  학과명 VARCHAR(20) NOT NULL\n);\n\nCREATE TABLE 학생 (\n  학번 INT AUTO_INCREMENT PRIMARY KEY,\n  이름 VARCHAR(10) NOT NULL,\n  학과코드 CHAR(2),\n  FOREIGN KEY (학과코드) REFERENCES 학과(학과코드)\n);\n',
  mssql: 'CREATE TABLE 학과 (\n  학과코드 CHAR(2) PRIMARY KEY,\n  학과명 NVARCHAR(20) NOT NULL\n);\n\nCREATE TABLE 학생 (\n  학번 INT IDENTITY(1,1) PRIMARY KEY,\n  이름 NVARCHAR(10) NOT NULL,\n  학과코드 CHAR(2) REFERENCES 학과(학과코드)\n);\n'
};

/** Re-align stored rows to a new structure by column name (dropped columns/tables are reported). */
export function remapData(oldStructure, data, structure) {
  const result = {}, dropped = [];
  for (const table of structure.tables) {
    const oldTable = oldStructure?.tables?.find(t => t.name.toLowerCase() === table.name.toLowerCase());
    const rows = oldTable ? (data?.[oldTable.name] || []) : [];
    if (!oldTable) { result[table.name] = []; continue; }
    const index = table.columns.map(c => oldTable.columns.findIndex(o => o.name.toLowerCase() === c.name.toLowerCase()));
    for (const o of oldTable.columns) if (!table.columns.some(c => c.name.toLowerCase() === o.name.toLowerCase()) && rows.some(r => r[oldTable.columns.indexOf(o)] !== null && r[oldTable.columns.indexOf(o)] !== '')) dropped.push(`${table.name}.${o.name}`);
    result[table.name] = rows.map(row => index.map(i => i < 0 ? null : row[i] ?? null));
  }
  for (const oldTable of oldStructure?.tables || []) {
    if (!structure.tables.some(t => t.name.toLowerCase() === oldTable.name.toLowerCase()) && data?.[oldTable.name]?.length) dropped.push(oldTable.name);
  }
  return { data: result, dropped };
}

export function databaseSummary(database) {
  const tables = database?.structure?.tables || [];
  if (!tables.length) return database?.schema ? '구조 확인이 필요합니다.' : '아직 정의하지 않았습니다.';
  const rows = tables.reduce((sum, t) => sum + (database.data?.[t.name]?.length || 0), 0);
  const errors = validateDatabase(database.structure, database.data || {}, database.engine).errors.length;
  return `테이블 ${tables.length}개 · 데이터 ${rows}행${errors ? ` · 오류 ${errors}건` : ''}`;
}

export function openDbDesigner({ database, changed, onClose = () => {} }) {
  const engine = database.engine;
  database.schema ??= '';
  database.data ??= {};
  let structure = database.structure || null, current = structure?.tables?.[0]?.name || null, page = 0, validation = { errors: [] }, saveTimer = null, checkTimer = null;
  const dialog = el('dialog', 'app-settings-dialog db-designer');
  dialog.setAttribute('aria-label', 'DB 정의');
  const save = () => { clearTimeout(saveTimer); saveTimer = setTimeout(() => { saveTimer = null; changed(); }, 400); };
  const close = () => { if (saveTimer) { clearTimeout(saveTimer); changed(); } dialog.close?.(); dialog.remove?.(); onClose(); };

  const header = el('div', 'space-between');
  header.append(el('h2', '', `DB 정의 — ${LABEL[engine]} · ${database.name || '(DB 이름 없음)'}`), action('닫기', close, 'button subtle'));
  dialog.append(header);

  // ---- 1. table definition SQL ----------------------------------------------
  const schemaSection = el('section', 'settings-section');
  schemaSection.append(el('h3', '', '1. 테이블 정의 쿼리'),
    el('p', 'small-muted', `CREATE TABLE·ALTER TABLE·CREATE INDEX·CREATE VIEW만 씁니다. DB를 만드는 문(CREATE DATABASE·USE)은 빼세요. ClassTime이 "${database.name || 'DB 이름'}" DB를 만들고 이 쿼리를 실행합니다.`));
  const editor = el('textarea', 'field-input db-schema-editor');
  editor.value = database.schema || ''; editor.rows = 14; editor.spellcheck = false;
  editor.placeholder = SAMPLE[engine];
  editor.addEventListener('input', () => { database.schema = editor.value; save(); });
  const schemaMessages = el('div', 'db-messages'), structureView = el('div', 'db-structure');
  const inspect = action('구조 확인 (이 PC의 DB 서버에서 실행해 보기)', async () => {
    inspect.disabled = true; clear(schemaMessages); schemaMessages.append(el('p', 'small-muted', '확인 중…'));
    try {
      const result = await api.invoke('db:inspect', { engine, schema: editor.value });
      clear(schemaMessages);
      if (!result.ok) { for (const e of result.errors) schemaMessages.append(el('p', 'warning-note', `${e.line ? `${e.line}번째 줄: ` : ''}${e.message}`)); return; }
      const remapped = remapData(structure, database.data, result.structure);
      structure = result.structure; database.structure = structure; database.data = remapped.data;
      if (!structure.tables.some(t => t.name === current)) { current = structure.tables[0]?.name || null; page = 0; }
      for (const w of result.warnings || []) schemaMessages.append(el('p', 'warning-note', `${w.line ? `${w.line}번째 줄: ` : ''}${w.message}`));
      if (remapped.dropped.length) schemaMessages.append(el('p', 'warning-note', `정의에서 빠진 열·테이블의 데이터를 지웠습니다: ${remapped.dropped.join(', ')}`));
      schemaMessages.append(el('p', 'small-muted', `테이블 ${structure.tables.length}개를 확인했습니다.`));
      save(); renderStructure(); renderData();
    } finally { inspect.disabled = false; }
  }, 'button primary');
  schemaSection.append(editor, inspect, schemaMessages, structureView);
  dialog.append(schemaSection);

  function renderStructure() {
    clear(structureView);
    for (const table of structure?.tables || []) {
      const card = el('div', 'db-table-card');
      card.append(el('strong', '', table.name));
      const list = el('ul', 'db-columns');
      for (const column of table.columns) {
        const fk = table.foreignKeys.find(f => f.columns.includes(column.name));
        const row = el('li', 'db-column', `${column.name} · ${column.sqlType}${column.nullable ? '' : ' · NOT NULL'}${column.auto ? ' · 자동 증가' : ''}${fk ? ` · 참조 ${fk.refTable}.${fk.refColumns[fk.columns.indexOf(column.name)]}` : ''}`);
        if (table.primaryKey.includes(column.name)) { row.append(svgIcon('key')); row.title = '기본 키'; }
        list.append(row);
      }
      card.append(list); structureView.append(card);
    }
    if (structure?.views?.length) structureView.append(el('p', 'small-muted', `뷰: ${structure.views.join(', ')}`));
  }

  // ---- 2. table data ----------------------------------------------------------
  const dataSection = el('section', 'settings-section');
  dataSection.append(el('h3', '', '2. 테이블 데이터'),
    el('p', 'small-muted', '엑셀에서 범위를 복사해 칸에 붙여넣으면 그 칸부터 채웁니다. 첫 줄이 열 이름이면 이름으로 맞춥니다. 빈 칸은 NULL(기본값이 있으면 기본값)입니다.'));
  const dataHost = el('div', 'db-data');
  const problems = el('div', 'db-messages');
  dataSection.append(dataHost, problems);
  dialog.append(dataSection);

  function validateSoon() { clearTimeout(checkTimer); checkTimer = setTimeout(() => { validation = structure ? validateDatabase(structure, database.data, engine) : { errors: [] }; paintErrors(); }, 150); }
  function table() { return structure?.tables.find(t => t.name === current) || null; }
  function rows() { return (database.data[current] ||= []); }

  function setRows(nextRows, message) {
    database.data[current] = nextRows; page = 0; save(); renderData(); if (message) toast(message, 'success');
  }
  function pasteAt(rowIndex, columnIndex, text) {
    const t = table(), parsed = parseClipboardTable(text);
    if (!parsed.length) return;
    // A header row is only meaningful when pasting into the first cell.
    const mapped = rowIndex === 0 && columnIndex === 0 ? mapPastedRows(t, parsed) : { rows: parsed, header: false };
    const target = rows();
    mapped.rows.forEach((values, r) => {
      const row = target[rowIndex + r] ||= t.columns.map(() => null);
      const offset = mapped.header ? 0 : columnIndex;
      values.forEach((value, c) => { if (offset + c < t.columns.length) row[offset + c] = value === '' ? null : value; });
    });
    save(); renderData();
    toast(`${mapped.rows.length}행을 붙여넣었습니다.${mapped.header ? ' (첫 줄을 열 이름으로 인식)' : ''}`, 'success');
  }

  function renderData() {
    clear(dataHost);
    const t = table();
    if (!t) { dataHost.append(el('p', 'small-muted', '먼저 위에서 [구조 확인]을 눌러 테이블을 만드세요.')); paintErrors(); return; }
    const bar = el('div', 'row-buttons db-toolbar');
    const pick = el('select', 'field-input');
    for (const each of structure.tables) { const o = el('option', '', `${each.name} (${database.data[each.name]?.length || 0}행)`); o.value = each.name; pick.append(o); }
    pick.value = current; pick.addEventListener('change', () => { current = pick.value; page = 0; renderData(); });
    bar.append(pick,
      action('클립보드의 엑셀 표로 바꾸기', async () => {
        const text = await navigator.clipboard?.readText?.();
        if (!text) { toast('클립보드에 표가 없습니다. 엑셀에서 범위를 복사하세요.', 'error'); return; }
        const mapped = mapPastedRows(t, parseClipboardTable(text));
        if (rows().length && !await confirmAction('테이블 데이터를 바꿀까요?', '붙여넣고 바꾸기', {
          detail: `${t.name}의 ${rows().length}행을 붙여넣은 ${mapped.rows.length}행으로 바꿉니다.`, warning: true })) return;
        setRows(mapped.rows.map(r => r.map(v => v === '' ? null : v)), `${mapped.rows.length}행을 넣었습니다.${mapped.header ? ' (첫 줄을 열 이름으로 인식)' : ''}`);
      }, 'button subtle compact'),
      action('엑셀 파일(.xlsx) 가져오기', async () => {
        const book = await api.invoke('db:import-xlsx');
        if (!book) return;
        const used = [];
        for (const sheet of book.sheets) {
          const target = structure.tables.find(x => x.name.toLowerCase() === sheet.name.trim().toLowerCase()) || (book.sheets.length === 1 ? t : null);
          if (!target || !sheet.rows.length) continue;
          const mapped = mapPastedRows(target, sheet.rows);
          database.data[target.name] = mapped.rows.map(r => r.map(v => v === '' ? null : v));
          used.push(`${target.name} ${mapped.rows.length}행`);
        }
        const skipped = book.sheets.filter(s => !structure.tables.some(x => x.name.toLowerCase() === s.name.trim().toLowerCase())).map(s => s.name);
        save(); page = 0; renderData();
        toast(used.length ? `${book.file}: ${used.join(', ')}을(를) 가져왔습니다.${skipped.length && book.sheets.length > 1 ? ` 이름이 맞는 테이블이 없는 시트: ${skipped.join(', ')}` : ''}` : '시트 이름과 같은 테이블이 없습니다. 시트 이름을 테이블 이름으로 바꾸세요.', used.length ? 'success' : 'error');
      }, 'button subtle compact'),
      action('행 추가', () => { rows().push(t.columns.map(() => null)); page = Math.floor((rows().length - 1) / PAGE); save(); renderData(); }, 'button subtle compact', 'plus'),
      action('모두 지우기', async () => { if (rows().length && await confirmAction('테이블 데이터를 모두 지울까요?', '모두 지우기', {
        detail: `${t.name}의 데이터 ${rows().length}행을 삭제합니다.`, warning: true })) setRows([], '지웠습니다.'); }, 'button danger compact'));
    dataHost.append(bar);

    const grid = el('table', 'db-grid');
    const head = el('tr', '');
    head.append(el('th', '', '#'));
    for (const column of t.columns) {
      const th = el('th');
      const primary = t.primaryKey.includes(column.name);
      if (primary) th.append(svgIcon('key'));
      th.append(el('span', '', column.name));
      th.title = `${primary ? '기본 키 · ' : ''}${column.sqlType}${column.nullable ? '' : ' NOT NULL'}${column.auto ? ' 자동 증가(비우면 자동)' : ''}`;
      head.append(th);
    }
    head.append(el('th', '', ''));
    grid.append(head);
    const all = rows(), start = page * PAGE;
    all.slice(start, start + PAGE).forEach((row, offset) => {
      const r = start + offset, tr = el('tr', '');
      tr.append(el('td', 'db-row-number', String(r + 1)));
      t.columns.forEach((column, c) => {
        const td = el('td', ''), input = el('input', 'db-cell');
        input.value = row[c] ?? ''; input.placeholder = row[c] !== null ? '' : column.auto ? '자동' : column.hasDefault ? '기본값' : 'NULL';
        input.dataset.row = String(r); input.dataset.column = String(c);
        input.addEventListener('input', () => { row[c] = input.value === '' ? null : input.value; save(); validateSoon(); });
        input.addEventListener('paste', event => {
          const text = event.clipboardData?.getData('text/plain') || '';
          if (!/[\t\n]/.test(text.replace(/\r?\n$/, ''))) return; // a single value: normal paste
          event.preventDefault(); pasteAt(r, c, text);
        });
        td.append(input); tr.append(td);
      });
      const actions = el('td');
      actions.append(iconButton('trash', `${r + 1}행 삭제`, () => {
        all.splice(r, 1);
        page = Math.min(page, Math.max(0, Math.ceil(all.length / PAGE) - 1));
        save(); renderData();
      }));
      tr.append(actions);
      grid.append(tr);
    });
    dataHost.append(grid);
    if (all.length > PAGE) {
      const pager = el('div', 'row-buttons');
      const previous = iconButton('left', '이전 페이지', () => { page--; renderData(); });
      const next = iconButton('right', '다음 페이지', () => { page++; renderData(); });
      previous.disabled = page === 0;
      next.disabled = (page + 1) * PAGE >= all.length;
      pager.append(previous, el('span', 'small-muted', `${start + 1}–${Math.min(all.length, start + PAGE)} / ${all.length}행`), next);
      dataHost.append(pager);
    }
    validateSoon();
  }

  function paintErrors() {
    clear(problems);
    const errors = validation.errors || [];
    for (const input of dataHost.querySelectorAll?.('input.db-cell') || []) { input.classList?.remove('invalid'); input.title = ''; }
    for (const error of errors) {
      if (error.table !== current || error.row === null) continue;
      const input = dataHost.querySelector?.(`input.db-cell[data-row="${error.row}"][data-column="${error.column ?? 0}"]`);
      if (input) { input.classList?.add('invalid'); input.title = error.message; }
    }
    if (!errors.length) { if (structure) problems.append(el('p', 'small-muted', '데이터 검사 통과: 기본키·외래키·형식 오류가 없습니다.')); return; }
    problems.append(el('p', 'warning-note', `데이터 오류 ${errors.length}건 — DB를 만들기 전에 고치세요.`));
    const list = el('ul', 'db-error-list');
    for (const error of errors.slice(0, 50)) {
      const item = el('li', '', `${error.table ?? ''}${error.row === null ? '' : ` ${error.row + 1}행`} · ${error.message}`);
      if (error.table && error.row !== null) item.addEventListener('click', () => { current = error.table; page = Math.floor(error.row / PAGE); renderData(); });
      list.append(item);
    }
    if (errors.length > 50) list.append(el('li', 'small-muted', `… 외 ${errors.length - 50}건`));
    problems.append(list);
  }

  // ---- 3. build the database on this PC ---------------------------------------
  const buildSection = el('section', 'settings-section');
  const buildResult = el('div', 'db-messages');
  buildSection.append(el('h3', '', '3. 이 PC에 DB 만들어 보기'),
    el('p', 'small-muted', `"${database.name || 'DB 이름'}" DB를 지우고 정의와 데이터대로 다시 만듭니다. ${engine === 'mssql' ? 'SSMS' : 'MySQL Workbench'}에서 결과를 확인할 수 있습니다. 학생 PC에서도 같은 방식으로 만들어집니다.`),
    action('DB 만들기', async () => {
      clear(buildResult);
      if (!structure) { buildResult.append(el('p', 'warning-note', '먼저 [구조 확인]을 누르세요.')); return; }
      buildResult.append(el('p', 'small-muted', '만드는 중…'));
      const result = await api.invoke('db:provision', { engine, name: database.name, schema: database.schema, structure, data: database.data });
      clear(buildResult);
      if (result.ok) buildResult.append(el('p', 'small-muted', `만들었습니다: ${Object.entries(result.counts).map(([n, c]) => `${n} ${c ?? '?'}행`).join(', ')}`));
      else {
        buildResult.append(el('p', 'warning-note', result.message));
        for (const e of (result.errors || []).slice(0, 20)) buildResult.append(el('p', 'small-muted', `${e.line ? `${e.line}번째 줄: ` : e.table ? `${e.table}${e.row === null ? '' : ` ${e.row + 1}행`}: ` : ''}${e.message}`));
      }
    }, 'button primary'), buildResult);
  dialog.append(buildSection);

  const recoverySection = el('section', 'settings-section');
  const recoveryResult = el('div', 'db-messages');
  recoverySection.append(el('h3', '', '4. 임시 채점 DB 복구 기록'),
    el('p', 'small-muted', '비정상 종료 또는 정리 실패 시 남은 세션 기록입니다. 종료된 프로세스와 동일 서버, 소유권 기록을 확인한 뒤 명시적으로 승인한 경우에만 정리합니다.'),
    action('복구 기록 확인', async () => {
      clear(recoveryResult);
      try {
        const records = await api.invoke('db:recovery-records');
        if (!records.length) recoveryResult.append(el('p', 'small-muted', '남은 기록이 없습니다.'));
        for (const record of records) {
          const state = { planned: '생성 예정', creating: '생성 중', owned: '소유권 기록 완료', review: '검토 필요' }[record.state];
          const owner = { running: '프로세스 실행 중 또는 PID 재사용', stopped: '프로세스 종료', unknown: '프로세스 상태 확인 불가' }[record.owner];
          const row = el('div', 'test-card');
          row.append(el('p', 'small-muted', LABEL[record.engine] + ' · ' + record.name + ' · ' + state + ' · ' + owner + ' · ' + new Date(record.updatedAt).toLocaleString('ko-KR')));
          if (!record.verifiable) row.append(el('p', 'small-muted', '소유권 증빙이 없는 이전 기록입니다. 자동 정리하지 않습니다.'));
          if (record.owner === 'stopped' && record.verifiable) {
            const status = el('p', 'small-muted'); status.setAttribute('role','status');
            const button = action('소유권 확인 및 정리', async () => {
              button.disabled = true;
              try {
                const result = await api.invoke('db:recover-session', { name:record.name });
                const messages = { cleaned:'임시 DB와 복구 기록을 정리했습니다.', 'record-cleared':'이미 DB가 없어 기록만 정리했습니다.', canceled:'취소했습니다.', unverified:'현재 DB의 소유권을 확인할 수 없어 보존했습니다.', 'different-server':'기록과 현재 서버가 달라 보존했습니다.', 'active-or-unknown':'프로세스 상태가 확실하지 않아 보존했습니다.', 'record-changed':'기록이 변경되어 정리하지 않았습니다.', 'cleanup-failed':'DB 정리 실패. 기록을 보존했습니다.', invalid:'복구 기록을 찾지 못했습니다.' };
                status.textContent = messages[result.status] || '복구 상태를 확인할 수 없습니다.';
                if (['cleaned','record-cleared'].includes(result.status)) return;
              } catch (error) { status.textContent = error.message; }
              button.disabled = false;
            }, 'button subtle');
            row.append(button,status);
          }
          recoveryResult.append(row);
        }
      } catch (error) { recoveryResult.append(el('p', 'warning-note', error.message)); }
    }, 'button subtle'), recoveryResult);
  dialog.append(recoverySection);

  dialog.addEventListener('cancel', event => { event.preventDefault?.(); close(); });
  renderStructure(); renderData();
  document.body.append(dialog); dialog.showModal?.();
  return dialog;
}
