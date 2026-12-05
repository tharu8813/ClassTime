'use strict';
// Splits a teacher's table-definition script into statements and rejects anything that is not
// a table definition (docs/COMPETITION_DESIGN.md §4). A .classtime file carries this SQL to
// students' PCs, where ClassTime runs it with the competition admin account — so the allowed
// set is deliberately small and checked outside strings and comments.

/**
 * Split into statements on ';' (and SQL Server "GO" lines), outside strings, quoted identifiers
 * and comments. Returns [{ text, line }] with 1-based start lines in the original script.
 */
function splitStatements(engine, script) {
  const statements = [];
  let current = '', start = 1, line = 1, i = 0;
  const flush = () => { const text = current.trim(); if (text) statements.push({ text, line: start }); current = ''; };
  const atLineStart = () => /(^|\n)[ \t]*$/.test(current) || current === '';
  while (i < script.length) {
    const c = script[i], next = script[i + 1];
    if (!current.trim()) start = line;
    // SQL Server batch separator: a line containing only GO.
    if (engine === 'mssql' && (c === 'G' || c === 'g') && atLineStart()) {
      const match = /^go[ \t]*(?:\r?\n|$)/i.exec(script.slice(i));
      if (match) { flush(); line += match[0].includes('\n') ? 1 : 0; i += match[0].length; continue; }
    }
    if (c === '-' && next === '-' || (engine === 'mysql' && c === '#')) { // line comment
      const end = script.indexOf('\n', i); const stop = end < 0 ? script.length : end;
      current += ' '; i = stop; continue;
    }
    if (c === '/' && next === '*') { // block comment
      // MySQL executable/version comments are not ordinary comments; do not silently turn them into trusted SQL.
      // They are removed with other comments before forwarding checked statements.
      const end = script.indexOf('*/', i + 2); const stop = end < 0 ? script.length : end + 2;
      line += (script.slice(i, stop).match(/\n/g) || []).length; current += ' '; i = stop; continue;
    }
    const quote = c === "'" ? "'" : c === '"' ? '"' : c === '`' && engine === 'mysql' ? '`' : c === '[' && engine === 'mssql' ? ']' : null;
    if (quote) {
      let j = i + 1;
      while (j < script.length) {
        if (engine === 'mysql' && script[j] === '\\' && quote !== '`') { j += 2; continue; }
        if (script[j] === quote) { if (script[j + 1] === quote) { j += 2; continue; } break; }
        j++;
      }
      const piece = script.slice(i, Math.min(j + 1, script.length));
      line += (piece.match(/\n/g) || []).length; current += piece; i = j + 1; continue;
    }
    if (c === ';') { flush(); i++; continue; }
    if (c === '\n') line++;
    current += c; i++;
  }
  flush();
  return statements;
}

// Statement text with string literals and quoted identifiers blanked, for keyword checks.
function skeleton(engine, text) {
  return text.replace(engine === 'mssql' ? /N?'(?:[^']|'')*'|\[(?:[^\]]|\]\])*\]/g : /'(?:[^'\\]|\\.|'')*'|"(?:[^"\\]|\\.|"")*"|`(?:[^`]|``)*`/g, ' x ');
}

const ALLOWED = [
  /^create\s+table\b/i, /^alter\s+table\b/i, /^drop\s+table\b/i,
  /^create\s+(?:unique\s+)?(?:clustered\s+|nonclustered\s+)?index\b/i, /^create\s+(?:or\s+replace\s+)?view\b/i,
  /^insert\s+into\b/i, /^set\s+(?:names|foreign_key_checks|ansi_nulls|quoted_identifier)\b/i
];
const FORBIDDEN = [
  [/\b(?:revert|impersonate)\b/i, '실행 권한 전환'],
  [/\buse\s+|\b(?:create|alter|drop)\s+(?:database|schema)\b/i, '다른 DB 또는 서버 변경'],
  [/\b(?:set\s+global|set\s+persist|set\s+session\s+sql_mode|kill|install\s+plugin|uninstall\s+plugin)\b/i, '서버 설정 변경'],
  [/\bset\s+@@/i, '서버·세션 시스템 변수 변경'],
  [/\b(?:exec|execute)\b/i, 'EXEC'], [/\bxp_\w*/i, '확장 저장 프로시저(xp_)'],
  [/\bopen(?:rowset|datasource|query|xml)\b/i, '외부 데이터 접근'], [/\bbulk\b/i, 'BULK'], [/\bload\s+data\b/i, 'LOAD DATA'],
  [/\bload_file\b/i, 'LOAD_FILE'], [/\binto\s+(?:out|dump)file\b/i, '파일 쓰기'], [/\bshutdown\b/i, 'SHUTDOWN'],
  [/\b(?:grant|revoke|deny)\b/i, '권한 변경'], [/\b(?:create|alter|drop)\s+(?:login|user|role)\b/i, '계정 변경'], [/\breconfigure\b/i, 'RECONFIGURE'],
  [/\bdbcc\b/i, 'DBCC'], [/\bbackup\b|\brestore\b/i, '백업·복원'], [/\btrigger\b/i, '트리거'], [/\bprocedure\b|\bfunction\b/i, '프로시저·함수']
];

// Object names right after these keywords must stay inside the lesson's own database.
// A name part: quoted ([..], `..`, "..", may contain spaces) or plain (no spaces). "ON" only counts in
// CREATE INDEX … ON — in a JOIN, "ON d.col" is an alias and a column.
const PART = '(?:\\[[^\\]]*\\]|`[^`]*`|"[^"]*"|[\\p{L}\\p{N}_$#@]+)';
const NAME_AFTER = new RegExp(`\\b(?:table(?:\\s+if\\s+(?:not\\s+)?exists)?|into|references|view|join|from|update|index\\s+${PART}\\s+on)\\s+(${PART}(?:\\s*\\.\\s*${PART}?)*)`, 'giu');
function qualifiedOutside(engine, text, schemas = engine === 'mssql' ? ['dbo'] : []) {
  const raw = text.replace(/'(?:[^'\\]|\\.|'')*'/g, "''");
  for (const match of raw.matchAll(NAME_AFTER)) {
    const parts = match[1].split('.').map(part => part.trim().replace(/^[`\["]|[`\]"]$/g, '').toLowerCase());
    if (parts.length === 1) continue;
    if (parts.length === 2 && schemas.includes(parts[0])) continue;
    return match[1].trim();
  }
  return null;
}

/** Check a schema script. Returns { statements, errors: [{ line, message }] }. */
function checkSchemaScript(engine, script) {
  if (!['mysql', 'mssql'].includes(engine)) throw new Error('지원하지 않는 DB입니다.');
  const errors = [];
  if (typeof script !== 'string' || script.length > 200_000) return { statements: [], errors: [{ line: 1, message: 'DB 정의 쿼리는 200,000자 이하여야 합니다.' }] };
  const statements = splitStatements(engine, script);
  if (!statements.length) errors.push({ line: 1, message: 'CREATE TABLE 문이 없습니다.' });
  for (const statement of statements) {
    const shape = skeleton(engine, statement.text).replace(/\s+/g, ' ').trim();
    if (/^(?:create|drop|alter)\s+(?:database|schema)\b|^use\b/i.test(shape)) {
      errors.push({ line: statement.line, message: 'DB 생성·삭제·USE 문은 빼고 테이블 정의만 작성하세요. DB 이름은 위 칸에서 정하며 ClassTime이 DB를 만듭니다.' }); continue;
    }
    if (!ALLOWED.some(pattern => pattern.test(shape))) {
      errors.push({ line: statement.line, message: `허용하지 않는 문입니다: ${shape.split(' ').slice(0, 3).join(' ')} … (CREATE/ALTER/DROP TABLE, CREATE INDEX, CREATE VIEW, INSERT만 사용할 수 있습니다)` }); continue;
    }
    const bad = FORBIDDEN.find(([pattern]) => pattern.test(shape));
    if (bad) { errors.push({ line: statement.line, message: `${bad[1]}은(는) 사용할 수 없습니다.` }); continue; }
    const outside = qualifiedOutside(engine, statement.text);
    if (outside) errors.push({ line: statement.line, message: `다른 DB의 개체(${outside})는 사용할 수 없습니다. 테이블 이름만 쓰세요.` });
  }
  return { statements, errors };
}

// ---- student query console (C4) ---------------------------------------------
// The console runs on the problem's own database with the competition admin account. Students may
// read and change data and tables there, as in SSMS / Workbench, but not leave that database or
// touch the server (other databases, accounts, files, configuration).
const CONSOLE_ALLOWED = {
  common: [/^select\b/i, /^with\b/i, /^insert\b/i, /^update\b/i, /^delete\b/i, /^truncate\s+table\b/i,
    /^(?:create|alter|drop)\s+(?:table|view)\b/i, /^create\s+(?:or\s+replace\s+)?view\b/i,
    /^create\s+(?:unique\s+)?(?:clustered\s+|nonclustered\s+)?index\b/i, /^drop\s+index\b/i],
  mssql: [/^declare\s+@/i, /^set\s+@/i, /^print\b/i, /^merge\b/i],
  mysql: [/^show\s+(?:full\s+)?(?:tables|columns|fields|index|indexes|keys|create\s+(?:table|view)|warnings|errors)\b/i, /^(?:describe|desc|explain)\b/i, /^set\s+@/i, /^replace\s+into\b/i]
};
const CATALOGS = { mssql: ['dbo', 'information_schema', 'sys'], mysql: ['information_schema'] };

/** Split a SQL Server script into GO-separated batches: [{ text, line }]. */
function splitMssqlBatches(script) {
  const batches = []; let current = [], start = 1;
  const lines = String(script).split(/\r?\n/);
  const flush = next => { const text = current.join('\n'); if (text.trim()) batches.push({ text, line: start }); current = []; start = next; };
  lines.forEach((line, i) => { if (/^\s*go\s*$/i.test(line)) flush(i + 2); else { if (!current.length) start = i + 1; current.push(line); } });
  flush(lines.length + 1);
  return batches;
}

/** Check a console script. Returns { statements, errors: [{ line, message }] }. */
function checkConsoleScript(engine, script) {
  if (!['mysql', 'mssql'].includes(engine)) throw new Error('지원하지 않는 DB입니다.');
  if (typeof script !== 'string' || script.length > 100_000) return { statements: [], errors: [{ line: 1, message: '쿼리는 100,000자 이하여야 합니다.' }] };
  const statements = splitStatements(engine, script), errors = [];
  if (!statements.length) errors.push({ line: 1, message: '실행할 쿼리가 없습니다.' });
  if (statements.length > 200) errors.push({ line: 1, message: '한 번에 200개 문까지 실행할 수 있습니다.' });
  const allowed = [...CONSOLE_ALLOWED.common, ...CONSOLE_ALLOWED[engine]];
  for (const statement of statements) {
    const shape = skeleton(engine, statement.text).replace(/\s+/g, ' ').trim();
    if (/^use\b|^(?:create|drop|alter)\s+(?:database|schema)\b/i.test(shape)) {
      errors.push({ line: statement.line, message: 'USE·DB 생성·삭제는 쿼리 콘솔에서 쓸 수 없습니다. 콘솔은 이 문제의 DB에 연결되어 있습니다. DB를 처음 상태로 되돌리려면 [DB 초기화]를 누르세요.' }); continue;
    }
    if (/^(?:begin|commit|rollback|start\s+transaction|save)\b/i.test(shape)) {
      errors.push({ line: statement.line, message: '트랜잭션 문은 쓸 수 없습니다. 콘솔은 실행할 때마다 새로 연결하고, 각 문은 바로 적용됩니다.' }); continue;
    }
    if (!allowed.some(pattern => pattern.test(shape))) {
      errors.push({ line: statement.line, message: `쿼리 콘솔에서 쓸 수 없는 문입니다: ${shape.split(' ').slice(0, 3).join(' ')} … (SELECT·INSERT·UPDATE·DELETE와 테이블·뷰·인덱스 정의를 쓸 수 있습니다)` }); continue;
    }
    const bad = FORBIDDEN.find(([pattern]) => pattern.test(shape));
    if (bad) { errors.push({ line: statement.line, message: `${bad[1]}은(는) 쿼리 콘솔에서 쓸 수 없습니다.` }); continue; }
    const outside = qualifiedOutside(engine, statement.text, CATALOGS[engine]);
    if (outside) errors.push({ line: statement.line, message: `다른 DB의 개체(${outside})는 쓸 수 없습니다. 이 문제 DB의 테이블 이름만 쓰세요.` });
  }
  return { statements, errors };
}

const quoteIdent = (engine, name) => engine === 'mssql' ? `[${String(name).replace(/]/g, ']]')}]` : `\`${String(name).replace(/`/g, '``')}\``;
const quoteText = (engine, value) => engine === 'mssql' ? `N'${String(value).replace(/'/g, "''")}'` : `'${String(value).replace(/\\/g, '\\\\').replace(/'/g, "''")}'`;

module.exports = { splitStatements, splitMssqlBatches, checkSchemaScript, checkConsoleScript, quoteIdent, quoteText };
