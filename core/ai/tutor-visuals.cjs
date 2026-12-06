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
// Bounded line LCS; all hunks must be safe or the entire comparison is refused.
// Do not expose partial, redacted or excluded snapshots.
function compareStudentChanges(previous,current,path,codeFocus) {
  if (!Array.isArray(previous) || !Array.isArray(current)) return [];
  const old=previous.find(f=>f.path===path), now=current.find(f=>f.path===path);
  if (typeof old?.content!=='string' || typeof now?.content!=='string') return [];
  const a=old.content.split(/\r\n?|\n/), b=now.content.split(/\r\n?|\n/);
  if(a.length>300 || b.length>300 || a.length*b.length>90000) return [];
  const dp=Array.from({length:a.length+1},()=>new Uint16Array(b.length+1));
  for(let i=a.length-1;i>=0;i--) for(let j=b.length-1;j>=0;j--)
    dp[i][j]=a[i]===b[j]?1+dp[i+1][j+1]:Math.max(dp[i+1][j],dp[i][j+1]);
  let i=0,j=0; const changes=[];
  while(i<a.length || j<b.length) {
    if(i<a.length && j<b.length && a[i]===b[j]) {i++;j++;continue;}
    const firstA=i,firstB=j;
    while(i<a.length || j<b.length) {
      if(i<a.length && j<b.length && a[i]===b[j]) break;
      if(j===b.length || (i<a.length && dp[i+1][j]>=dp[i][j+1])) i++;
      else j++;
    }
    if(i-firstA>5 || j-firstB>5 || changes.length>=6) return [];
    const before=i===firstA?'':codeFocus({file:path,startLine:firstA+1,endLine:i},previous,true)?.source;
    const after=j===firstB?'':codeFocus({file:path,startLine:firstB+1,endLine:j},current,true)?.source;
    if(before===undefined || after===undefined) return [];
    let focus=after?codeFocus({file:path,startLine:firstB+1,endLine:j},current,true):null;
    // Deletion points at an unchanged neighboring line, not at a fictitious current range.
    if(!after) {
      const neighbors=[firstB+1,firstB];
      for(const line of neighbors) {
        if(line>=1 && line<=b.length) {
          focus=codeFocus({file:path,startLine:line},current,true);
          if(focus) break;
        }
      }
    }
    if(!focus) return [];
    changes.push({focus,before,after,changeType:!before?'insert':!after?'delete':'replace',oldLine:firstA+1,newLine:firstB+1});
  }
  return changes;
}
function compareStudentSnippet(previous,current,path,codeFocus) {
  const changes=compareStudentChanges(previous,current,path,codeFocus);
  return changes.length===1?changes[0]:null;
}
module.exports={traceIntegerSnippet,normalizeTutorDiagnostics,compareStudentSnippet,compareStudentChanges};
