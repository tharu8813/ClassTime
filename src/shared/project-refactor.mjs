import { parentPath, planProjectTransfer } from './project-path-actions.mjs';

const esc = value => value.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');
const nameOf = path => path.split('/').at(-1);
const dotted = path => path.replaceAll('/', '.');
const ident = /^[\p{L}_$][\p{L}\p{N}_$]*$/u;
const extension = path => nameOf(path).split('.').at(-1).toLowerCase();
const stem = path => nameOf(path).replace(/\.(?:designer\.cs|java|cs|py|resx)$/i, '');
const qualified = (ns, name) => [ns, name].filter(Boolean).join('.');
const declaration = (code, language) => language === 'java'
  ? /^\s*package\s+([\p{L}\p{N}_$.]+)\s*;/mu.exec(code)?.[1] || ''
  : /\bnamespace\s+([\p{L}_][\p{L}\p{N}_.]*)\s*[;{]/u.exec(code)?.[1] || '';
// Keep offsets identical; comments, quoted literals and text blocks are not symbol references.
function mask(code, language) {
  const re = language === 'python'
    ? /#[^\r\n]*|"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'/g
    : /\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\r\n]*|"""[\s\S]*?(?:"""|$)|@"(?:\"\"|[^"])*"|"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'/g;
  return code.replace(re, part => part.replace(/[^\r\n]/g, ' '));
}
function editCode(code, language, pattern, replacement) {
  const clean = mask(code, language);
  const edits = [...clean.matchAll(pattern)];
  for (const m of edits.reverse()) code = code.slice(0, m.index) + replacement(m) + code.slice(m.index + m[0].length);
  return code;
}
function replaceWord(code, language, before, after, bare = false) {
  if (!before || before === after) return code;
  return editCode(code, language, new RegExp('(?<![\\p{L}\\p{N}_$' + (bare ? '.' : '') + '])' + esc(before) + '(?![\\p{L}\\p{N}_$])', 'gu'), () => after);
}
function namespaceFor(path, code, language) {
  const ns = declaration(mask(code, language), language);
  if (language === 'java') return dotted(parentPath(path));
  return ns;
}
function nextNamespace(oldPath, newPath, ns, language) {
  const oldDir = dotted(parentPath(oldPath)), newDir = dotted(parentPath(newPath));
  if (oldDir === newDir) return ns;
  if (language === 'java') return newDir;
  // C# namespaces need not follow directories. Preserve an independently named namespace.
  if (oldDir && (ns === oldDir || ns.endsWith('.' + oldDir))) {
    const base = ns.slice(0, ns.length - oldDir.length).replace(/\.$/, '');
    return qualified(base, newDir);
  }
  if (!oldDir && ns) return qualified(ns, newDir);
  return ns;
}
function addImport(code, language, value) {
  if (!value) return code;
  const line = language === 'java' ? 'import ' + value + ';' : 'using ' + value + ';';
  if (mask(code, language).includes(line)) return code;
  const eol = code.includes('\r\n') ? '\r\n' : '\n';
  if (language === 'java') {
    const pkg = /^\s*package\s+[\p{L}\p{N}_$.]+\s*;/mu.exec(mask(code, language));
    if (pkg) { const end = pkg.index + pkg[0].length; return code.slice(0, end) + eol + line + eol + code.slice(end); }
  }
  return line + eol + code;
}
function setNamespace(code, language, before, after) {
  if (before === after) return code;
  if (language === 'java') {
    const re = /\bpackage\s+[\p{L}\p{N}_$.]+\s*;/gu;
    if (re.test(mask(code, language))) { re.lastIndex = 0; return editCode(code, language, re, () => after ? 'package ' + after + ';' : ''); }
    return after ? 'package ' + after + ';\n\n' + code : code;
  }
  if (!before || !after) return code;
  return editCode(code, language, new RegExp('\\bnamespace\\s+' + esc(before) + '(?=\\s*[;{])', 'gu'), () => 'namespace ' + after);
}
function typeRecord(file, next, language) {
  const ext = extension(file.path);
  if ((language === 'java' && ext !== 'java') || (language === 'csharp' && ext !== 'cs') || /\.designer\.cs$/i.test(file.path)) return null;
  const oldName = stem(file.path), newName = stem(next);
  if (!ident.test(oldName) || !ident.test(newName) || extension(next) !== ext) return null;
  const code = mask(file.content || '', language);
  if (!new RegExp('\\b(?:class|interface|enum|record|struct)\\s+' + esc(oldName) + '(?![\\w$])','u').test(code)) return null;
  const oldNs = namespaceFor(file.path, code, language), newNs = nextNamespace(file.path, next, oldNs, language);
  return { id: file.id, oldName, newName, oldNs, newNs, oldFull: qualified(oldNs, oldName), newFull: qualified(newNs, newName) };
}
function rewriteTypes(code, file, nextPath, types, language, warnings) {
  const original = mask(code, language);
  const oldNs = file.id === null ? declaration(original, language) : namespaceFor(file.path, original, language);
  const newNs = nextNamespace(file.path, nextPath, oldNs, language);
  if (nextPath !== file.path) {
    code = setNamespace(code, language, language === 'java' ? declaration(original, language) : oldNs, newNs);
  }
  for (const t of types) {
    const moved = t.oldFull !== t.newFull;
    if (!moved && oldNs === newNs) continue;
    const exact = language === 'java'
      ? new RegExp('\\bimport\\s+(?:static\\s+)?' + esc(t.oldFull) + '(?:\\s*;|\\.)').test(original)
      : new RegExp('\\busing\\s+' + esc(t.oldFull) + '\\s*;').test(original);
    const wildcard = language === 'java'
      ? !!t.oldNs && new RegExp('\\bimport\\s+' + esc(t.oldNs) + '\\.\\*\\s*;').test(original)
      : !!t.oldNs && new RegExp('\\busing\\s+' + esc(t.oldNs) + '\\s*;').test(original);
    const owner = file.id === t.id || (language === 'csharp' && /\.designer\.cs$/i.test(file.path) && stem(file.path) === t.oldName && oldNs === t.oldNs);
    const same = oldNs === t.oldNs;
    const ambiguous = types.some(other => other !== t && other.oldName === t.oldName && other.oldNs !== t.oldNs && other.oldNs === oldNs);
    const simple = owner || exact || (!ambiguous && (same || wildcard));
    const used = new RegExp('(?<![\\w$.])' + esc(t.oldName) + '(?![\\w$])','u').test(original);
    if (moved && t.oldNs) {
      if (language === 'java' && !t.newNs && newNs && (exact || wildcard || same || original.includes(t.oldFull))) throw new Error('다른 패키지에서 참조하는 Java 클래스는 기본 패키지로 이동할 수 없습니다: ' + t.oldName);
      code = replaceWord(code, language, t.oldFull, t.newFull);
    }
    if (simple && moved && t.oldName !== t.newName) code = replaceWord(code, language, t.oldName, t.newName, true);
    if (!owner && simple && used && t.newNs !== newNs && !exact) {
      if (language === 'java' && !t.newNs) warnings.add('기본 패키지 클래스는 다른 패키지에서 import할 수 없습니다: ' + t.newName);
      else if (language === 'java') code = addImport(code, language, t.newFull);
      else if (t.newNs) code = addImport(code, language, t.newNs);
    }
    if (ambiguous && moved && used && !owner && !exact) warnings.add('동일 이름 타입의 참조를 검토하세요: ' + t.oldName);
  }
  return code;
}
function pythonModule(path) {
  return dotted(path.replace(/(?:\/__init__)?\.py$/i, '').replace(/\/__init__$/i,''));
}
function rewritePython(code, mappings, warnings) {
  for (const [from, to] of mappings) {
    if (!/\.py$/i.test(from) || !/\.py$/i.test(to)) continue;
    const old = pythonModule(from), next = pythonModule(to);
    if (!old || !next || old === next) continue;
    const clean = mask(code, 'python');
    if (/^\s*from\s+\./m.test(clean)) warnings.add('Python 상대 import는 패키지 이동 후 검토하세요.');
    code = editCode(code, 'python', new RegExp('\\bfrom\\s+' + esc(old) + '(?=\\s+import\\b)', 'g'), () => 'from ' + next);
    code = editCode(code, 'python', new RegExp('\\bimport\\s+' + esc(old) + '(?![\\w.])(?:\\s+as\\s+([\\w]+))?', 'g'), m => {
      const alias = m[1] || (!old.includes('.') ? old : '');
      return 'import ' + next + (alias ? ' as ' + alias : '');
    });
    if (old.includes('.')) code = replaceWord(code, 'python', old, next);
    const oldDir = old.split('.').slice(0,-1).join('.'), newDir = next.split('.').slice(0,-1).join('.');
    const oldName = old.split('.').at(-1), newName = next.split('.').at(-1);
    if (oldDir && !newDir) code = editCode(code,'python',new RegExp('\\bfrom\\s+'+esc(oldDir)+'\\s+import\\s+'+esc(oldName)+'(?![\\w.,])(?:\\s+as\\s+([\\w]+))?','g'),m=>'import '+next+' as '+(m[1]||oldName));
    if (oldDir && newDir) code = editCode(code,'python',new RegExp('\\bfrom\\s+'+esc(oldDir)+'\\s+import\\s+'+esc(oldName)+'(?![\\w.,])(?:\\s+as\\s+([\\w]+))?','g'),m=>'from '+(newDir||next)+' import '+(newDir?newName:oldName)+(m[1]||oldName!==newName?' as '+(m[1]||oldName):''));
  }
  return code;
}
function rewriteProjectXml(code, mappings) {
  return code.replace(/(\b(?:Include|Update|Remove|Project|HintPath|DependentUpon)\s*=\s*["']|<(?:HintPath|DependentUpon)>)([^"'<>]+)(?=["'<])/gi, (all, prefix, value) => {
    for (const [from,to] of mappings) {
      if (value.replaceAll('\\','/') === from) return prefix + (value.includes('\\') ? to.replaceAll('/','\\') : to);
      if (/DependentUpon/i.test(prefix) && value === nameOf(from)) return prefix + nameOf(to);
    }
    return all;
  });
}
export function planProjectRefactor(problem, target, destination, language) {
  const original = problem.files, folders = problem.projectFolders || [];
  let plan = planProjectTransfer(original, folders, target, destination);
  let nextFiles = [...plan.remainingFiles, ...plan.mappedFiles], nextFolders = [...plan.remainingFolders, ...plan.mappedFolders];
  // A WinForms parent and its generated companions must keep matching basenames and paths.
  if (language === 'csharp' && target.kind === 'file' && /\.cs$/i.test(target.path) && !/\.designer\.cs$/i.test(target.path)) {
    const from = target.path.slice(0,-3), to = destination.replace(/\.cs$/i,'');
    for (const sibling of original.filter(f => [from+'.designer.cs',from+'.resx'].some(p=>p.toLowerCase()===f.path.toLowerCase()))) {
      if (!/\.cs$/i.test(destination)) throw new Error('폼 파일 확장자는 변경할 수 없습니다.');
      const transfer = planProjectTransfer(nextFiles,nextFolders,{kind:'file',id:sibling.id,path:sibling.path},to+sibling.path.slice(from.length));
      nextFiles = [...transfer.remainingFiles,...transfer.mappedFiles]; nextFolders = [...transfer.remainingFolders,...transfer.mappedFolders];
    }
  } else if (language === 'csharp' && target.kind === 'file' && /\.(?:designer\.cs|resx)$/i.test(target.path)) {
    const owner = target.path.replace(/\.(?:designer\.cs|resx)$/i,'.cs');
    if (original.some(f=>f.path.toLowerCase()===owner.toLowerCase())) throw new Error('폼의 디자이너·리소스는 상위 폼 파일과 함께 이동하거나 이름을 변경하세요.');
  }
  if (nextFolders.length > 100) throw new Error('프로젝트 폴더는 100개까지 추가할 수 있습니다.');
  const nextById = new Map(nextFiles.map(f=>[f.id,f]));
  const mappings = original.filter(f=>nextById.get(f.id).path!==f.path).map(f=>[f.path,nextById.get(f.id).path]);
  const types = language === 'python' ? [] : original.map(f=>typeRecord(f,nextById.get(f.id).path,language)).filter(Boolean);
  const warnings = new Set();
  if (language === 'java') for (const [,to] of mappings) if (/\.java$/i.test(to) && !to.split('/').map(p=>p.replace(/\.java$/i,'')).every(p=>ident.test(p))) throw new Error('Java 클래스 및 패키지 이름은 유효한 식별자여야 합니다.');
  const rewrite = (code,file) => {
    if (typeof code !== 'string') return code;
    const next = nextById.get(file.id).path;
    if (/\.java$/i.test(file.path) && language==='java' || /\.cs$/i.test(file.path) && language==='csharp')
      return rewriteTypes(code,file,next,types,language,warnings);
    if (/\.py$/i.test(file.path) && language==='python') return rewritePython(code,mappings,warnings);
    if (/\.(?:csproj|xml|config|resx|classpath)$/i.test(file.path)) return rewriteProjectXml(code,mappings);
    return code;
  };
  const changedFiles = [];
  nextFiles = original.map(file => {
    const next = nextById.get(file.id), content = rewrite(file.content,file);
    if (content !== file.content || next.path !== file.path) changedFiles.push(next.path);
    return { ...next, content };
  });
  const referenceCode = problem.referenceCode ? Object.fromEntries(Object.entries(problem.referenceCode).map(([id,code])=>{
    const file=original.find(f=>f.id===id); return [id,file?rewrite(code,file):code];
  })) : undefined;
  const renameType = value => {
    if (typeof value !== 'string') return value;
    const exact=types.find(t=>t.oldFull===value);
    if (exact) return exact.newFull;
    const matches=types.filter(t=>t.oldName===value && t.oldFull!==t.newFull);
    return matches.length===1 ? (language === 'java' ? matches[0].newFull : matches[0].newName) : value;
  };
  // Keep required-control preflight bound to the moved form type as well as GUI tests.
  nextFiles = nextFiles.map(file => {
    if (!file.guiForm) return file;
    const type = types.find(t => t.id === file.id);
    const className = type && [type.oldFull, type.oldName].includes(file.guiForm.className) ? type.newFull : renameType(file.guiForm.className);
    if (className === file.guiForm.className) return file;
    if (!changedFiles.includes(file.path)) changedFiles.push(file.path);
    return { ...file, guiForm: { ...file.guiForm, className } };
  });
  const settings = {...problem.settings};
  if (settings.mainClass) settings.mainClass = renameType(settings.mainClass);
  const tests = (problem.tests || []).map(t=>{
    const next={...t};
    if (next.className && next.type!=='junit') next.className=renameType(next.className);
    if (next.form) next.form=renameType(next.form);
    if (typeof next.source==='string') {
      if (language==='python') next.source=rewritePython(next.source,mappings,warnings);
      else next.source=rewriteTypes(next.source,{id:null,path:'',content:next.source},'',types,language,warnings);
    }
    return next;
  });
  return { files:nextFiles, projectFolders:nextFolders, referenceCode, settings, tests, mappings, changedFiles, warnings:[...warnings] };
}
