'use strict';
// Result comparison shared by DB checks (C5) and GUI table checks (C6).
const DECIMAL = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;
function canonicalCell(value) {
  if (value === null || value === undefined) return 'NULL';
  let text = String(value).trim();
  if (/^null$/i.test(text)) return 'NULL';
  if (/^(true|false)$/i.test(text)) return /^true$/i.test(text) ? '1' : '0';
  if (DECIMAL.test(text)) {
    let [whole, fraction = ''] = text.replace(/^\+/, '').split('.');
    const negative = whole.startsWith('-'); whole = whole.replace(/^-/, '').replace(/^0+(?=\d)/, '') || '0';
    fraction = fraction.replace(/0+$/, '');
    text = `${negative && (whole !== '0' || fraction) ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
    return text;
  }
  // SSMS shows datetime with milliseconds (2024-03-01 09:00:00.000); ClassTime reads seconds.
  const date = /^(\d{4})[-./](\d{1,2})[-./](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.0+)?)?$/.exec(text);
  if (date) {
    const [, y, mo, d, h, mi, s] = date, pad = v => String(v).padStart(2, '0');
    // A DATE read through a DATETIME-typed API shows midnight: 2024-03-01 00:00:00 = 2024-03-01.
    const time = h === undefined ? '' : ` ${pad(h)}:${mi}:${s ?? '00'}`;
    return `${y}-${pad(mo)}-${pad(d)}${time === ' 00:00:00' ? '' : time}`;
  }
  return text;
}
/** Expected rows as copied from an SSMS / Workbench grid (tab-separated, optional header row). */
function parseExpected(text) {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return lines.map(line => line.split('\t'));
}
function tableText(columns, rows, limit = 50) {
  const shown = rows.slice(0, limit).map(row => row.map(cell => cell === null ? 'NULL' : String(cell)).join('\t'));
  return [columns.join('\t'), ...shown, ...(rows.length > limit ? [`… ${rows.length - limit}행 더 있음`] : [])].join('\n');
}
function compareRows(actual, expectedText) {
  let expected = parseExpected(expectedText);
  const columns = actual.columns || [], rows = actual.rows || [];
  if (expected.length && expected[0].length === columns.length && expected[0].every((cell, i) => cell.trim().toLowerCase() === String(columns[i]).toLowerCase())) expected = expected.slice(1);
  const shown = tableText(columns, rows);
  if (expected.length !== rows.length) return { passed: false, message: `행 수가 다릅니다: 기대 ${expected.length}행, 실제 ${rows.length}행`, actual: shown };
  for (let r = 0; r < rows.length; r++) {
    if (expected[r].length !== rows[r].length) return { passed: false, message: `${r + 1}행의 열 수가 다릅니다: 기대 ${expected[r].length}개, 실제 ${rows[r].length}개`, actual: shown };
    for (let c = 0; c < rows[r].length; c++) {
      if (canonicalCell(rows[r][c]) !== canonicalCell(expected[r][c])) return { passed: false, message: `${r + 1}행 ${columns[c] ?? c + 1}: 기대 "${expected[r][c].trim()}", 실제 "${rows[r][c] ?? 'NULL'}"`, actual: shown };
    }
  }
  return { passed: true, message: '', actual: shown };
}

module.exports = { compareRows, canonicalCell, parseExpected, tableText };
