'use strict';
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { runBinary, toolFor } = require('../../multi-runner.cjs');
const { EXTERNAL_IDE_DEFAULTS } = require('../../workspace.cjs');
const { JAVA_HARNESS, CSHARP_HARNESS } = require('../gui-harness.cjs');
const { createHash } = require('node:crypto');
const xml = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const unxml = value => String(value).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const BOM = '\uFEFF';

// ---------------------------------------------------------------- Java sources and main class
function sourceFolders(files) {
  const classpath = files.find(file => file.path === '.classpath')?.content || '';
  const folders = [...classpath.matchAll(/<classpathentry\b[^>]*\bkind="src"[^>]*\bpath="([^"]+)"/g)].map(m => unxml(m[1]).replace(/\\/g, '/').replace(/\/+$/, ''))
    .filter(folder => folder && !folder.startsWith('/') && !folder.split('/').includes('..'));
  return folders.length ? folders : ['src'];
}
function javaMainClasses(files, folders) {
  const found = [];
  for (const file of files) {
    const folder = folders.find(f => file.path.startsWith(`${f}/`));
    if (!folder || !file.path.endsWith('.java') || !/\bstatic\s+void\s+main\s*\(/.test(file.content)) continue;
    const pkg = /^\s*package\s+([\w.]+)\s*;/m.exec(file.content.replace(/\/\*[\s\S]*?\*\//g, ''))?.[1];
    const simple = path.posix.basename(file.path, '.java');
    found.push(pkg ? `${pkg}.${simple}` : simple);
  }
  return found;
}
function pickMainClass(candidates, preferred) {
  const exact = candidates.find(c => c === preferred) || candidates.find(c => c.split('.').pop() === preferred);
  if (exact) return exact;
  if (candidates.length === 1) return candidates[0];
  throw new Error(candidates.length ? `main 메서드가 있는 클래스가 여러 개입니다(${candidates.join(', ')}). 교사가 문제 설정의 main 클래스를 정해야 합니다.` : 'main 메서드가 있는 클래스를 찾지 못했습니다.');
}

async function buildProject({ workspace, problem, files, settings, toolchains, tools, environment, dir, out, warnings, needsMain, needsGui, interactiveLaunch, signal, name, BUILD_LIMIT }) {
  let compilation = null, launch = null, guiError = null;
  const javac = tools.javac || toolFor('java', 'javac', toolchains), java = tools.java || toolFor('java', 'java', toolchains);
  const jdkHome = tools.jdkHome || path.dirname(path.dirname(await fs.realpath(java).catch(() => java)));
  try { const release = await fs.readFile(path.join(jdkHome, 'release'), 'utf8'); environment.javaVersion = /^JAVA_VERSION="(.*)"/m.exec(release)?.[1] || 'unknown'; } catch { environment.javaVersion = 'unknown'; }
  const folders = sourceFolders(files);
  const sources = files.filter(file => file.path.endsWith('.java') && folders.some(f => file.path.startsWith(`${f}/`)));
  const libraries = [];
  for (const id of problem.libraryIds || []) {
    const lib = workspace.libraries.find(item => item.id === id); if (!lib) continue;
    const bytes = Buffer.from(lib.data, 'base64');
    if (createHash('sha256').update(bytes).digest('hex') !== lib.sha256) throw new Error('JAR 무결성 오류');
    const target = path.join(dir, 'classtime-lib', `${lib.id}.jar`); await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, bytes);
    libraries.push(target);
  }
  if (!sources.length) compilation = { exitCode: 1, stdout: '', stderr: `${folders.join(', ')} 폴더에 Java 소스가 없습니다.` };
  else {
    const list = path.join(dir, 'classtime-sources.txt');
    await fs.writeFile(list, sources.map(file => `"${path.join(dir, ...file.path.split('/')).replace(/\\/g, '/')}"`).join('\n'), 'utf8');
    const compliance = problem.externalIde?.java?.compliance ?? EXTERNAL_IDE_DEFAULTS.java.compliance;
    const built = await runBinary(javac, ['-J-Xmx384m', '-encoding', 'UTF-8', '-proc:none', '--release', String(compliance), '-d', out,
      ...(libraries.length ? ['-cp', libraries.join(path.delimiter)] : []), `@${list}`], dir, '', BUILD_LIMIT, signal);
    if (built.exitCode !== 0 || built.error || built.timedOut || built.canceled) compilation = built;
    else {
      // Resources next to the sources (images aren't synced; .properties etc. are) go on the classpath too.
      for (const file of files) {
        const folder = folders.find(f => file.path.startsWith(`${f}/`));
        if (!folder || file.path.endsWith('.java')) continue;
        const target = path.join(out, ...file.path.slice(folder.length + 1).split('/'));
        await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, file.content, 'utf8');
      }
      let mainClass = null;
      if (needsMain) {
        try { mainClass = pickMainClass(javaMainClasses(files, folders), settings.mainClass); }
        catch (error) { compilation = { exitCode: 1, stdout: '', stderr: error.message }; }
      }
      const classpath = [out, ...libraries].join(path.delimiter);
      const base = [`-Xmx${Math.max(settings.memoryMb, needsGui ? 256 : 0)}m`, '-Dfile.encoding=UTF-8', '-Dsun.stdout.encoding=UTF-8', '-Dsun.stderr.encoding=UTF-8', '-Dstdout.encoding=UTF-8', '-Dstderr.encoding=UTF-8', '-cp', classpath];
      if (!compilation) launch = { binary: java, roots: [jdkHome], language: 'java', args: mainClass ? [...base, mainClass] : [], base };
      if (!compilation && needsGui) {
        // C6: the Swing scenario harness is compiled against the student's classes.
        const harness = path.join(dir, 'classtime-gui', 'classtime', 'gui', 'GuiCheck.java');
        await fs.mkdir(path.dirname(harness), { recursive: true }); await fs.writeFile(harness, JAVA_HARNESS, 'utf8');
        const made = await runBinary(javac, ['-J-Xmx256m', '-encoding', 'UTF-8', '-proc:none', '--release', String(Math.max(8, compliance)), '-d', out, '-cp', classpath, harness], dir, '', BUILD_LIMIT, signal);
        if (made.exitCode !== 0 || made.error) guiError = `화면 채점 도구를 준비하지 못했습니다: ${(made.error || made.stderr || made.stdout || '').trim().slice(0, 2000)}`;
      }
    }
  }
  return { compilation, launch, guiError };
}
module.exports = { buildProject, javaMainClasses, pickMainClass, sourceFolders };
