// @ts-check
'use strict';
// Compiler / interpreter messages → editor markers (docs/RUNTIME_DESIGN.md §3.6).
//   { file, line, column, severity: 'error'|'warning', message }
// `file` is the problem file path (as in problem.files[].path) when the message names one.
const MAX = 200;
/** @typedef {{path:string}} SourceFile */
/** @typedef {{file:string,line:number,column:number,severity:'error'|'warning',message:string}} Diagnostic */

/** @param {unknown} name @param {readonly SourceFile[]} files */
function matchFile(name, files) {
  const clean = String(name).replace(/\\/g, '/');
  const hit = files.find(file => clean === file.path || clean.endsWith(`/${file.path}`));
  return hit ? hit.path : null;
}

/** @param {unknown} text @param {readonly SourceFile[]} files @returns {Diagnostic[]} */
function javaDiagnostics(text, files) {
  /** @type {Diagnostic[]} */
  const list = [];
  for (const m of String(text).matchAll(/^(.+?\.java):(\d+):\s*(error|warning|오류|경고):\s*(.*)$/gm)) {
    const file = matchFile(m[1], files); if (!file) continue;
    list.push({ file, line: Number(m[2]), column: 1, severity: /error|오류/.test(m[3]) ? 'error' : 'warning', message: m[4].trim() });
  }
  return list;
}

/** @param {unknown} text @param {readonly SourceFile[]} files @returns {Diagnostic[]} */
function csharpDiagnostics(text, files) {
  /** @type {Diagnostic[]} */
  const list = [];
  for (const m of String(text).matchAll(/^\s*(.+?\.cs)\((\d+),(\d+)\):\s*(error|warning)\s+(\w+):\s*(.*?)(?:\s*\[[^\]]*\])?\s*$/gm)) {
    const file = matchFile(m[1], files); if (!file) continue;
    list.push({ file, line: Number(m[2]), column: Number(m[3]), severity: m[4] === 'warning' ? 'warning' : 'error', message: `${m[5]}: ${m[6]}` });
  }
  return list;
}

/** Python: syntax errors (compile check) and run-time tracebacks — the innermost frame in a student file. */
/** @param {unknown} text @param {readonly SourceFile[]} files @returns {Diagnostic[]} */
function pythonDiagnostics(text, files) {
  const lines = String(text).replace(/\r\n/g, '\n').split('\n');
  /** @type {Diagnostic[]} */
  const list = [];
  /** @type {{file:string,line:number}|null} */
  let frame = null;
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*File "(.+?)", line (\d+)/.exec(lines[i]);
    if (m) { const file = matchFile(m[1], files); if (file) frame = { file, line: Number(m[2]) }; continue; }
    const error = /^([A-Za-z_][\w.]*(?:Error|Exception|Exit|Interrupt|Warning)):?\s*(.*)$/.exec(lines[i]);
    if (error && frame) {
      // SyntaxError puts a caret line before the message: column = caret position.
      const caret = lines.slice(Math.max(0, i - 3), i).reverse().find(l => /^\s*\^+\s*$/.test(l));
      const column = caret ? caret.indexOf('^') - 3 : 1;
      list.push({ ...frame, column: Math.max(1, column), severity: 'error', message: `${error[1]}${error[2] ? `: ${error[2]}` : ''}` });
      frame = null;
    }
  }
  return list;
}

/** GCC / G++: "main.c:3:5: error: …", "fatal error:", "warning:"; notes are folded into nothing. */
/** @param {unknown} text @param {readonly SourceFile[]} files @returns {Diagnostic[]} */
function gccDiagnostics(text, files) {
  /** @type {Diagnostic[]} */
  const list = [];
  for (const m of String(text).matchAll(/^(.+?\.(?:c|cpp|cc|cxx|h|hpp)):(\d+):(?:(\d+):)?\s*(fatal error|error|warning):\s*(.*)$/gim)) {
    const file = matchFile(m[1], files); if (!file) continue;
    list.push({ file, line: Number(m[2]), column: Number(m[3] || 1), severity: m[4].toLowerCase() === 'warning' ? 'warning' : 'error', message: m[5].trim() });
  }
  return list;
}

/** @param {unknown} language @param {unknown} text @param {readonly SourceFile[]|null} [files] @returns {Diagnostic[]} */
function parseDiagnostics(language, text, files) {
  const sources = files || [];
  switch (language) {
    case 'java': return javaDiagnostics(text || '', sources).slice(0, MAX);
    case 'csharp': return csharpDiagnostics(text || '', sources).slice(0, MAX);
    case 'python': return pythonDiagnostics(text || '', sources).slice(0, MAX);
    case 'c': case 'cpp': return gccDiagnostics(text || '', sources).slice(0, MAX);
    default: return [];
  }
}

module.exports = { parseDiagnostics, javaDiagnostics, csharpDiagnostics, pythonDiagnostics, gccDiagnostics };
