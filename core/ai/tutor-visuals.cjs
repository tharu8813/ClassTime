'use strict';
const { redactCredentials } = require('./request-privacy.cjs');
const { scanText } = require('../ai-guard.cjs');

// Small straight-line integer exercise interpreter. Never evaluates or executes student code.
function traceIntegerSnippet(source, language) {
  if (!['java','csharp','c','cpp','python'].includes(language) || typeof source !== 'string' || source.length > 800) return null;
  const lines = source.split(/\r\n?|\n/);
  if (lines.length < 2 || lines.length > 5) return null;
  const values = new Map(), steps = [];
  const python = language === 'python';
  const namePattern = /^[A-Za-z_][A-Za-z0-9_]{0,29}$/;
  const reserved = new Set(['int','if','else','for','while','return','class','public','static','void','def','True','False','None','print','break','continue','import','new','this','null','true','false']);
  function validName(name) { return namePattern.test(name) && !reserved.has(name); }
  function bounded(n) { return Number.isSafeInteger(n) && n >= -2147483648 && n <= 2147483647; }
  function atom(text) {
    if (/^-?(?:0|[1-9]\d{0,9})$/.test(text)) { const n = Number(text); return bounded(n) ? n : null; }
    return validName(text) && values.has(text) ? values.get(text) : null;
  }
  for (let i = 0; i < lines.length; i++) {
    // Reject tokens with language-specific ambiguous meanings instead of guessing.
    let line = lines[i].trim();
    if (!line) return null;
    if (!python) { if (!line.endsWith(';')) return null; line = line.slice(0,-1).trim(); }
    const declaration = !python && line.startsWith('int ');
    if (declaration) line = line.slice(4).trim();
    const assignment = /^([A-Za-z_]\w*)\s*(=|\+=|-=|\*=)\s*(.+)$/.exec(line);
    const increment = !python && /^([A-Za-z_]\w*)(\+\+|--)$/.exec(line);
    let name, n;
    if (increment && !declaration) {
      name = increment[1];
      if (!validName(name) || !values.has(name)) return null;
      n = values.get(name) + (increment[2] === '++' ? 1 : -1);
    } else if (assignment) {
      const [, id, op, expression] = assignment;
      name = id;
      if (!validName(name) || (declaration && (values.has(name) || op !== '=')) || (!python && !declaration && !values.has(name))) return null;
      if (!python && /--|\+\+/.test(expression)) return null;
      const m = /^(-?(?:0|[1-9]\d{0,9})|[A-Za-z_]\w*)\s*([+*-])\s*(-?(?:0|[1-9]\d{0,9})|[A-Za-z_]\w*)$/.exec(expression);
      if (m) {
        const a = atom(m[1]), b = atom(m[3]);
        if (a === null || b === null) return null;
        n = m[2] === '+' ? a+b : m[2] === '-' ? a-b : a*b;
      } else n = atom(expression);
      if (n === null || !bounded(n)) return null;
      if (op !== '=') {
        if (!values.has(name)) return null;
        const old = values.get(name);
        n = op === '+=' ? old+n : op === '-=' ? old-n : old*n;
      }
    } else return null;
    if (!bounded(n)) return null;
    values.set(name,n);
    steps.push({line:i+1,values:Object.fromEntries(values)});
  }
  return steps;
}
function normalizeTutorDiagnostics(input, files) {
  const out=[];
  if (!Array.isArray(input) || !Array.isArray(files)) return out;
  for(const item of input.slice(0,12)) {
    if (!item || typeof item.file !== 'string' || typeof item.message !== 'string' || !Number.isSafeInteger(item.line) || item.line < 1) continue;
    const file=files.find(f=>f.path===item.file);
    if (!file || typeof file.content!=='string' || item.line > file.content.split(/\r\n?|\n/).length) continue;
    const message=redactCredentials(item.message.slice(0,400)).replace(/[\x00-\x1f\x7f]/g,' ');
    if (!message.trim() || scanText(message).length) continue;
    out.push({file:item.file,line:item.line,severity:item.severity==='warning'?'warning':'error',runtime:item.runtime===true,message});
  }
  return out;
}
// Compare one small contiguous changed hunk, never an invented baseline.
// Both snapshots have already been scoped by the host; every displayed range
// must pass the same codeFocus credential/instruction/selection checks.
function compareStudentSnippet(previous, current, path, codeFocus) {
  if (!Array.isArray(previous) || !Array.isArray(current)) return null;
  const old = previous.find(f => f.path === path), now = current.find(f => f.path === path);
  if (!old || !now || typeof old.content !== 'string' || typeof now.content !== 'string') return null;
  const a = old.content.split(/\r\n?|\n/), b = now.content.split(/\r\n?|\n/);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA-1] === b[endB-1]) { endA--; endB--; }
  if (endB === start || endB-start > 5 || endA-start > 5) return null;
  const focus = codeFocus({file:path,startLine:start+1,endLine:endB},current,true);
  if (!focus) return null;
  const before = endA === start ? '' : codeFocus({file:path,startLine:start+1,endLine:endA},previous,true)?.source;
  if (before === undefined) return null;
  return {focus,before};
}
module.exports={traceIntegerSnippet,normalizeTutorDiagnostics,compareStudentSnippet};
