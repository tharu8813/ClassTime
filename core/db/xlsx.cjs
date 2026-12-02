'use strict';
// Minimal .xlsx reader for importing table data (docs/COMPETITION_DESIGN.md §4). No dependency:
// the zip is read with zlib, the sheet XML with small regular expressions. Cell values come back
// as text; date-formatted numbers become ISO dates like Excel shows them.
const zlib = require('node:zlib');

const LIMITS = Object.freeze({ file: 25_000_000, entries: 10_000, expanded: 150_000_000, cells: 500_000 });

function readZip(buffer) {
  if (buffer.length > LIMITS.file) throw new Error('엑셀 파일은 25MB 이하여야 합니다.');
  let end = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65_557); i--) if (buffer.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error('엑셀(.xlsx) 파일이 아니거나 손상되었습니다.');
  const count = buffer.readUInt16LE(end + 10), offset = buffer.readUInt32LE(end + 16);
  if (count > LIMITS.entries || offset === 0xffffffff) throw new Error('지원하지 않는 엑셀 파일 형식입니다.');
  const entries = new Map(); let pointer = offset, expanded = 0;
  for (let n = 0; n < count; n++) {
    if (buffer.readUInt32LE(pointer) !== 0x02014b50) throw new Error('엑셀 파일 목록이 손상되었습니다.');
    const method = buffer.readUInt16LE(pointer + 10), compressed = buffer.readUInt32LE(pointer + 20), size = buffer.readUInt32LE(pointer + 24);
    const nameLength = buffer.readUInt16LE(pointer + 28), extra = buffer.readUInt16LE(pointer + 30), comment = buffer.readUInt16LE(pointer + 32), local = buffer.readUInt32LE(pointer + 42);
    const name = buffer.subarray(pointer + 46, pointer + 46 + nameLength).toString('utf8');
    pointer += 46 + nameLength + extra + comment;
    expanded += size;
    if (expanded > LIMITS.expanded) throw new Error('엑셀 파일 내용이 너무 큽니다.');
    entries.set(name, () => {
      if (buffer.readUInt32LE(local) !== 0x04034b50) throw new Error('엑셀 파일이 손상되었습니다.');
      const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
      const data = buffer.subarray(start, start + compressed);
      if (method === 0) return data;
      if (method === 8) return zlib.inflateRawSync(data, { maxOutputLength: Math.max(size, 1) + 1024 });
      throw new Error('지원하지 않는 압축 방식입니다.');
    });
  }
  return entries;
}

const decode = text => text.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (_m, e) =>
  e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[e.toLowerCase()]);
const textOf = xml => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t(?:\s[^>]*)?\/>/g)].map(m => decode(m[1] ?? '')).join('');
const attr = (tag, name) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];

// Built-in number formats that are dates/times (including the Korean/CJK locale ids 27–36, 50–58).
const DATE_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
function isDateFormat(code) {
  const plain = code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, '');
  return /[ymdhs]/i.test(plain) && !/^general$/i.test(plain.trim());
}
function dateStyles(xml) {
  if (!xml) return [];
  const custom = new Map([...xml.matchAll(/<numFmt\b[^>]*>/g)].map(m => [Number(attr(m[0], 'numFmtId')), decode(attr(m[0], 'formatCode') || '')]));
  const cellXfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml)?.[1] || '';
  return [...cellXfs.matchAll(/<xf\b[^>]*\/?>/g)].map(m => {
    const id = Number(attr(m[0], 'numFmtId') || 0);
    return DATE_IDS.has(id) || (custom.has(id) && isDateFormat(custom.get(id)));
  });
}
function serialToText(serial) {
  const ms = Math.round((serial - 25569) * 86400000), t = new Date(ms), pad = n => String(n).padStart(2, '0');
  const date = `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
  const time = `${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}:${pad(t.getUTCSeconds())}`;
  if (serial < 1) return time;
  return Number.isInteger(serial) ? date : `${date} ${time}`;
}
function columnIndex(ref) {
  const letters = /^[A-Z]+/.exec(ref || '')?.[0] || '';
  let n = 0; for (const c of letters) n = n * 26 + (c.charCodeAt(0) - 64);
  return n - 1;
}

/** Read every sheet. Returns [{ name, rows: string[][] }] with trailing empty rows/columns removed. */
function readWorkbook(buffer) {
  const zip = readZip(buffer);
  const read = name => zip.has(name) ? zip.get(name)().toString('utf8') : null;
  const workbook = read('xl/workbook.xml');
  if (!workbook) throw new Error('엑셀(.xlsx) 통합 문서를 찾지 못했습니다.');
  const rels = new Map([...(read('xl/_rels/workbook.xml.rels') || '').matchAll(/<Relationship\b[^>]*>/g)].map(m => [attr(m[0], 'Id'), attr(m[0], 'Target')]));
  const shared = [...(read('xl/sharedStrings.xml') || '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m => textOf(m[1]));
  const dates = dateStyles(read('xl/styles.xml'));
  const sheets = []; let cells = 0;
  for (const tag of workbook.matchAll(/<sheet\b[^>]*>/g)) {
    const name = decode(attr(tag[0], 'name') || ''), target = rels.get(attr(tag[0], 'r:id'));
    if (!target) continue;
    const xml = read(target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`);
    if (!xml) continue;
    const rows = [];
    for (const row of xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>|<row\b([^>]*)\/>/g)) {
      const rowIndex = Number(attr(row[1] || row[3] || '', 'r')) - 1;
      const values = [];
      for (const cell of (row[2] || '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        if (++cells > LIMITS.cells) throw new Error('엑셀 칸이 너무 많습니다.');
        const head = cell[1], body = cell[2] || '';
        const type = attr(head, 't'), style = Number(attr(head, 's') || 0);
        const raw = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
        let value = '';
        if (type === 's') value = shared[Number(raw)] ?? '';
        else if (type === 'inlineStr') value = textOf(body);
        else if (type === 'b') value = raw === '1' ? 'TRUE' : 'FALSE';
        else if (type === 'e') value = '';
        else if (raw !== undefined) value = type !== 'str' && dates[style] && Number.isFinite(Number(raw)) ? serialToText(Number(raw)) : decode(raw);
        const index = columnIndex(attr(head, 'r'));
        values[index >= 0 ? index : values.length] = value;
      }
      rows[Number.isFinite(rowIndex) && rowIndex >= 0 ? rowIndex : rows.length] = Array.from(values, v => v ?? '');
    }
    const filled = Array.from(rows, r => r ?? []);
    while (filled.length && filled.at(-1).every(v => v === '')) filled.pop();
    const width = Math.max(0, ...filled.map(r => { let w = r.length; while (w && r[w - 1] === '') w--; return w; }));
    sheets.push({ name, rows: filled.map(r => Array.from({ length: width }, (_v, i) => r[i] ?? '')) });
  }
  return sheets;
}

module.exports = { readWorkbook, readZip, isDateFormat, serialToText, LIMITS };
