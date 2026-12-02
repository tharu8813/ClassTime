'use strict';
// Compiler / interpreter messages → editor markers (docs/RUNTIME_DESIGN.md §3.6).
//   { file, line, column, severity: 'error'|'warning', message }
// `file` is the problem file path (as in problem.files[].path) when the message names one.
const MAX = 200;

function matchFile(name, files) {
  const clean = String(name).replace(/\\/g, '/');
  const hit = files.find(file => clean === file.path || clean.endsWith(`/${file.path}`));
  return hit ? hit.path : null;
}

function javaDiagnostics(text, files) {
  const list = [];
  for (const m of String(text).matchAll(/^(.+?\.java):(\d+):\s*(error|warning|오류|경고):\s*(.*)$/gm)) {
    const file = matchFile(m[1], files); if (!file) continue;
    list.push({ file, line: Number(m[2]), column: 1, severity: /error|오류/.test(m[3]) ? 'error' : 'warning', message: m[4].trim() });
  }
  return list;
}

function csharpDiagnostics(text, files) {
  const list = [];
  for (const m of String(text).matchAll(/^\s*(.+?\.cs)\((\d+),(\d+)\):\s*(error|warning)\s+(\w+):\s*(.*?)(?:\s*\[[^\]]*\])?\s*$/gm)) {
    const file = matchFile(m[1], files); if (!file) continue;
    list.push({ file, line: Number(m[2]), column: Number(m[3]), severity: m[4], message: `${m[5]}: ${m[6]}` });
  }
  return list;
}

/** Python: syntax errors (compile check) and run-time tracebacks — the innermost frame in a student file. */
function pythonDiagnostics(text, files) {
  const lines = String(text).replace(/\r\n/g, '\n').split('\n');
  const list = [];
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
function gccDiagnostics(text, files) {
  const list = [];
  for (const m of String(text).matchAll(/^(.+?\.(?:c|cpp|cc|cxx|h|hpp)):(\d+):(?:(\d+):)?\s*(fatal error|error|warning):\s*(.*)$/gim)) {
    const file = matchFile(m[1], files); if (!file) continue;
    list.push({ file, line: Number(m[2]), column: Number(m[3] || 1), severity: m[4].toLowerCase() === 'warning' ? 'warning' : 'error', message: m[5].trim() });
  }
  return list;
}

function parseDiagnostics(language, text, files) {
  const parse = { java: javaDiagnostics, csharp: csharpDiagnostics, python: pythonDiagnostics, c: gccDiagnostics, cpp: gccDiagnostics }[language];
  return parse ? parse(text || '', files || []).slice(0, MAX) : [];
}

module.exports = { parseDiagnostics, javaDiagnostics, csharpDiagnostics, pythonDiagnostics, gccDiagnostics };
