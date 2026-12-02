// Table data for competition DB problems (docs/COMPETITION_DESIGN.md §4).
// Shared by the teacher's editor (live cell checks) and the main process (checks before a DB
// is created). Cells are stored as text or null; this module turns pasted/imported text into
// the canonical form for the column type and reports problems per cell.

export const LIMITS = Object.freeze({ tables: 50, rowsPerTable: 5000, cells: 200_000, cellLength: 4000 });

/** Parse clipboard text from Excel (tab separated, quoted cells may contain tabs/newlines). */
export function parseClipboardTable(text) {
  const rows = []; let row = [], cell = '', i = 0, quoted = false;
  const source = String(text ?? '').replace(/\r\n?/g, '\n');
  while (i < source.length) {
    const c = source[i];
    if (quoted) {
      if (c === '"' && source[i + 1] === '"') { cell += '"'; i += 2; continue; }
      if (c === '"') { quoted = false; i++; continue; }
      cell += c; i++; continue;
    }
    if (c === '"' && cell === '') { quoted = true; i++; continue; }
    if (c === '\t') { row.push(cell); cell = ''; i++; continue; }
    if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i++; continue; }
    cell += c; i++;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  // Excel always ends a copied range with a newline; drop fully empty trailing rows.
  while (rows.length && rows.at(-1).every(v => v === '')) rows.pop();
  return rows;
}

/**
 * Map pasted rows onto table columns. A first row whose cells are column names (in any order)
 * is treated as a header; otherwise cells map by position.
 */
export function mapPastedRows(table, rows) {
  if (!rows.length) return { rows: [], header: false, unknown: [] };
  const names = table.columns.map(c => c.name.toLowerCase());
  const first = rows[0].map(v => v.trim().toLowerCase());
  // A header may carry extra columns (e.g. notes in the Excel sheet): at least half must be column names.
  const filled = first.filter(v => v !== ''), matches = filled.filter(v => names.includes(v)).length;
  const header = matches > 0 && matches * 2 >= filled.length;
  if (!header) return { rows: rows.map(r => table.columns.map((_c, i) => r[i] ?? '')), header: false, unknown: [] };
  const index = table.columns.map(c => first.indexOf(c.name.toLowerCase()));
  const unknown = rows[0].filter((v, i) => v.trim() && !names.includes(first[i]));
  return { rows: rows.slice(1).map(r => index.map(i => i < 0 ? '' : r[i] ?? '')), header: true, unknown };
}

const INT_RANGE = {
  tinyint: [-128n, 127n], smallint: [-32768n, 32767n], mediumint: [-8388608n, 8388607n],
  int: [-2147483648n, 2147483647n], integer: [-2147483648n, 2147483647n], bigint: [-9223372036854775808n, 9223372036854775807n]
};
const pad = (n, w = 2) => String(n).padStart(w, '0');
function realDate(y, m, d) { const t = new Date(Date.UTC(y, m - 1, d)); return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d; }
// Excel stores dates as days since 1899-12-30.
function fromExcelSerial(serial) { const ms = Math.round((serial - 25569) * 86400000); const t = new Date(ms); return [t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate(), t.getUTCHours(), t.getUTCMinutes(), t.getUTCSeconds()]; }

function parseDateTime(text) {
  const value = text.trim();
  if (/^\d+(\.\d+)?$/.test(value) && Number(value) > 0 && Number(value) < 2958466) return fromExcelSerial(Number(value));
  // 2024-03-01, 2024/3/1, 2024.03.01, "2024. 3. 1.", optionally followed by time (오전/오후 supported)
  const match = /^(\d{4})\s*[-./]\s*(\d{1,2})\s*[-./]\s*(\d{1,2})\.?(?:[ T]+(오전|오후|AM|PM)?\s*(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(AM|PM)?)?$/i.exec(value);
  if (!match) return null;
  let hour = match[5] ? Number(match[5]) : 0;
  const meridiem = (match[4] || match[8] || '').toUpperCase();
  if ((meridiem === 'PM' || meridiem === '오후') && hour < 12) hour += 12;
  if ((meridiem === 'AM' || meridiem === '오전') && hour === 12) hour = 0;
  return [Number(match[1]), Number(match[2]), Number(match[3]), hour, match[6] ? Number(match[6]) : 0, match[7] ? Number(match[7]) : 0];
}
function sqlServerBytes(text) { let n = 0; for (const ch of text) n += ch.codePointAt(0) < 128 ? 1 : 2; return n; }

/**
 * Normalize one cell for a column. Returns { value } (text or null) or { error }.
 * Empty text means NULL. Thousands separators from Excel are accepted for numbers.
 */
export function normalizeCell(column, raw, engine) {
  if (raw === null || raw === undefined) return { value: null };
  const text = String(raw);
  if (text === '') {
    if (!column.nullable && !column.auto && !column.hasDefault) return { error: '값이 필요합니다(NOT NULL).' };
    return { value: null };
  }
  if (text.length > LIMITS.cellLength) return { error: `한 칸은 ${LIMITS.cellLength}자 이하여야 합니다.` };
  const trimmed = text.trim();
  switch (column.family) {
    case 'int': {
      const digits = trimmed.replace(/,(?=\d{3}(\D|$))/g, '');
      if (column.boolean && /^(true|false)$/i.test(digits)) return { value: /^true$/i.test(digits) ? '1' : '0' };
      if (!/^[-+]?\d+$/.test(digits)) return { error: '정수가 아닙니다.' };
      const n = BigInt(digits);
      const [min, max] = column.unsigned ? [0n, (INT_RANGE[column.dataType]?.[1] ?? 0n) * 2n + 1n] : engine === 'mssql' && column.dataType === 'tinyint' ? [0n, 255n] : (INT_RANGE[column.dataType] || INT_RANGE.bigint);
      if (column.dataType === 'year') { if (n < 1901n || n > 2155n) return { error: '연도 범위(1901~2155)를 벗어났습니다.' }; return { value: n.toString() }; }
      if (n < min || n > max) return { error: `${column.dataType} 범위(${min}~${max})를 벗어났습니다.` };
      return { value: n.toString() };
    }
    case 'decimal': case 'float': {
      const number = trimmed.replace(/,(?=\d{3}(\D|$))/g, '').replace(/^\+/, '');
      if (!/^-?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(number) || !Number.isFinite(Number(number))) return { error: '숫자가 아닙니다.' };
      if (column.family === 'decimal' && column.precision) {
        const [whole, fraction = ''] = number.replace(/^-/, '').split('.');
        if (/e/i.test(number)) return { value: String(Number(number)) };
        const scale = column.scale ?? 0;
        if (fraction.length > scale && /[1-9]/.test(fraction.slice(scale))) return { error: `소수점 아래 ${scale}자리까지만 넣을 수 있습니다.` };
        if (whole.replace(/^0+/, '').length > column.precision - scale) return { error: `정수 부분이 ${column.precision - scale}자리를 넘습니다.` };
      }
      return { value: number };
    }
    case 'bit': {
      if (/^(1|true|yes|y|참|예)$/i.test(trimmed)) return { value: '1' };
      if (/^(0|false|no|n|거짓|아니오)$/i.test(trimmed)) return { value: '0' };
      return { error: '0 또는 1(참/거짓)이어야 합니다.' };
    }
    case 'date': case 'datetime': {
      const parts = parseDateTime(trimmed);
      if (!parts || !realDate(parts[0], parts[1], parts[2]) || parts[3] > 23 || parts[4] > 59 || parts[5] > 59) return { error: '날짜 형식이 아닙니다(예: 2024-03-01).' };
      const date = `${parts[0]}-${pad(parts[1])}-${pad(parts[2])}`;
      return { value: column.family === 'date' ? date : `${date} ${pad(parts[3])}:${pad(parts[4])}:${pad(parts[5])}` };
    }
    case 'time': {
      const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(trimmed);
      if (!match || Number(match[1]) > 23 || Number(match[2]) > 59 || Number(match[3] ?? 0) > 59) return { error: '시간 형식이 아닙니다(예: 09:30).' };
      return { value: `${pad(match[1])}:${match[2]}:${match[3] ?? '00'}` };
    }
    case 'string': {
      if (column.enumValues) {
        const values = column.dataType === 'set' ? text.split(',') : [text];
        const bad = values.find(v => !column.enumValues.includes(v));
        if (bad !== undefined) return { error: `허용된 값(${column.enumValues.join(', ')})이 아닙니다.` };
      }
      if (column.dataType === 'uniqueidentifier' && !/^\{?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}?$/i.test(trimmed)) return { error: 'GUID 형식이 아닙니다.' };
      if (column.length) {
        const size = column.byteLength ? sqlServerBytes(text) : [...text].length;
        if (size > column.length) return { error: `길이 ${column.length}${column.byteLength ? '바이트' : '자'}를 넘습니다(현재 ${size}).` };
      }
      return { value: text };
    }
    default:
      return { error: `${column.sqlType} 형식은 편집기에서 값을 넣을 수 없습니다. 비워 두세요.` };
  }
}

const keyOf = values => JSON.stringify(values);

/**
 * Normalize and check all tables. data: { [table]: rows[][] } aligned to structure column order.
 * Returns { data (normalized), errors: [{ table, row, column, message }] } — row/column are 0-based.
 */
export function validateDatabase(structure, data, engine) {
  const errors = [], normalized = {};
  const tables = structure?.tables || [];
  const byName = new Map(tables.map(t => [t.name.toLowerCase(), t]));
  let cells = 0;
  if (tables.length > LIMITS.tables) errors.push({ table: null, row: null, column: null, message: `테이블은 ${LIMITS.tables}개까지입니다.` });
  for (const [name] of Object.entries(data || {})) if (!byName.has(name.toLowerCase())) errors.push({ table: name, row: null, column: null, message: `DB 정의에 없는 테이블입니다: ${name}` });
  for (const table of tables) {
    const rows = data?.[table.name] || [];
    if (rows.length > LIMITS.rowsPerTable) errors.push({ table: table.name, row: null, column: null, message: `한 테이블은 ${LIMITS.rowsPerTable}행까지입니다.` });
    cells += rows.length * table.columns.length;
    normalized[table.name] = rows.map((row, r) => table.columns.map((column, c) => {
      const result = normalizeCell(column, row[c], engine);
      if (result.error) { errors.push({ table: table.name, row: r, column: c, message: `${column.name}: ${result.error}` }); return row[c] ?? null; }
      return result.value;
    }));
    // Identity / AUTO_INCREMENT columns: all empty (generated) or all filled.
    table.columns.forEach((column, c) => {
      if (!column.auto) return;
      const filled = normalized[table.name].filter(row => row[c] !== null).length;
      if (filled && filled !== rows.length) errors.push({ table: table.name, row: null, column: c, message: `${column.name}: 자동 증가 열은 모두 비우거나 모두 채우세요.` });
    });
    const keys = [['기본키', table.primaryKey], ...(table.uniques || []).map(u => ['고유 키', u])];
    for (const [label, columns] of keys) {
      if (!columns?.length) continue;
      const indexes = columns.map(name => table.columns.findIndex(c => c.name === name));
      if (label === '기본키' && indexes.every(i => table.columns[i]?.auto) && normalized[table.name].every(row => indexes.every(i => row[i] === null))) continue;
      const seen = new Map();
      normalized[table.name].forEach((row, r) => {
        const values = indexes.map(i => row[i]);
        if (values.some(v => v === null)) { if (label === '기본키') errors.push({ table: table.name, row: r, column: indexes[0], message: `${columns.join(', ')}: 기본키 값이 비어 있습니다.` }); return; }
        const key = keyOf(values.map(v => String(v).toLowerCase()));
        if (seen.has(key)) errors.push({ table: table.name, row: r, column: indexes[0], message: `${columns.join(', ')}: ${label} 값 ${values.join(', ')}이(가) ${seen.get(key) + 1}행과 중복됩니다.` });
        else seen.set(key, r);
      });
    }
  }
  if (cells > LIMITS.cells) errors.push({ table: null, row: null, column: null, message: `전체 칸 수는 ${LIMITS.cells.toLocaleString()}개까지입니다.` });
  // Foreign keys: every non-null reference must exist in the referenced table's data.
  for (const table of tables) for (const fk of table.foreignKeys || []) {
    const target = byName.get(fk.refTable.toLowerCase());
    if (!target) continue;
    const from = fk.columns.map(name => table.columns.findIndex(c => c.name === name));
    const to = fk.refColumns.map(name => target.columns.findIndex(c => c.name === name));
    const existing = new Set((normalized[target.name] || []).map(row => keyOf(to.map(i => String(row[i]).toLowerCase()))));
    (normalized[table.name] || []).forEach((row, r) => {
      const values = from.map(i => row[i]);
      if (values.some(v => v === null)) return;
      if (!existing.has(keyOf(values.map(v => String(v).toLowerCase())))) errors.push({ table: table.name, row: r, column: from[0], message: `${fk.columns.join(', ')}: 참조하는 값 ${values.join(', ')}이(가) ${target.name}.${fk.refColumns.join(', ')}에 없습니다.` });
    });
  }
  return { data: normalized, errors };
}

/** Parents before children (foreign keys); cycles fall back to definition order. */
export function insertionOrder(structure) {
  const tables = structure?.tables || [], order = [], state = new Map();
  let cyclic = false;
  const visit = table => {
    const key = table.name.toLowerCase();
    if (state.get(key) === 2) return;
    if (state.get(key) === 1) { cyclic = true; return; }
    state.set(key, 1);
    for (const fk of table.foreignKeys || []) {
      const parent = tables.find(t => t.name.toLowerCase() === fk.refTable.toLowerCase());
      if (parent && parent !== table) visit(parent);
    }
    state.set(key, 2); order.push(table);
  };
  tables.forEach(visit);
  return { order, cyclic };
}
