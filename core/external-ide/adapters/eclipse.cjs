'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { runBinary } = require('../../runtime/process-runner.cjs');
const { succeeded } = require('../../runtime/process-outcome.cjs');
const { buildEnvironment } = require('../build-security.cjs');
const { toolFor } = require('../../runtime/tool-resolver.cjs');
const { resolveJavaHome } = require('../../runtime/java-home.cjs');
const { EXTERNAL_IDE_DEFAULTS } = require('../../workspace.cjs');
const { JAVA_HARNESS } = require('../gui-harness.cjs');
const { createHash } = require('node:crypto');
const unxml = value => String(value).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

// ---------------------------------------------------------------- Java sources and main class
function sourceFolders(files) {
  const classpath = files.find(file => file.path === '.classpath')?.content || '';
  const folders = [...classpath.matchAll(/<classpathentry\b[^>]*>/g)].filter(m => /\bkind\s*=\s*['"]src['"]/.test(m[0])).map(m => unxml(/\bpath\s*=\s*['"]([^'"]+)['"]/.exec(m[0])?.[1] || '').replace(/\\/g, '/').replace(/\/+$/, ''))
    .filter(folder => folder && !folder.startsWith('/') && !folder.split('/').includes('..'));
  return folders.length ? folders : ['src'];
}
// The Eclipse source-root filter is project-specific; main discovery is language-neutral.
const { javaMainClasses: discoverJavaMainClasses } = require('../../runtime/adapters/java.cjs');
function javaMainClasses(files, folders) {
  return discoverJavaMainClasses(files.filter(file => folders.some(folder => file.path.startsWith(folder + '/'))));
}
function pickMainClass(candidates, preferred) {
  const exact = candidates.find(c => c === preferred) || candidates.find(c => c.split('.').pop() === preferred);
  if (exact) return exact;
  if (candidates.length === 1) return candidates[0];
  throw new Error(candidates.length ? `main 메서드가 있는 클래스가 여러 개입니다(${candidates.join(', ')}). 교사가 문제 설정의 main 클래스를 정해야 합니다.` : 'main 메서드가 있는 클래스를 찾지 못했습니다.');
}

async function buildProject({ workspace, problem, files, settings, toolchains, tools, environment, dir, out, warnings, needsMain, needsGui, interactiveLaunch, signal, name, BUILD_LIMIT, nativeAvailable = false, runtimeIsolation = 'none' }) {
  let compilation = null, launch = null, guiError = null;
  const dependencyFailure = message => ({ dependencyError: message });
  let javac = tools.javac || toolFor('java', 'javac', toolchains), java = tools.java || toolFor('java', 'java', toolchains);
  let jdkHome = tools.jdkHome || await resolveJavaHome(java);
  if (nativeAvailable) {
    const { sandboxJdk, inStore } = require('../../windows-sandbox.cjs');
    jdkHome = toolchains.sandboxRoot && !inStore(jdkHome, toolchains.storeRoot)
      ? await sandboxJdk(jdkHome, toolchains.sandboxRoot) : path.resolve(jdkHome);
    javac = path.join(jdkHome, 'bin', 'javac.exe'); java = path.join(jdkHome, 'bin', 'java.exe');
    environment.compileIsolation = 'appcontainer';
    environment.isolated = runtimeIsolation === 'appcontainer';
  }
  const compileJava = args => nativeAvailable
    ? require('../../windows-sandbox.cjs').runInSandbox({ binary: javac, args, cwd: dir, input: '', limit: BUILD_LIMIT,
      signal, jdk: jdkHome, helper: toolchains.sandboxHelper, language: 'java', memoryMb: 1024 })
    : runBinary(javac, args, dir, '', BUILD_LIMIT, signal, undefined, { env: buildEnvironment(dir) });
  try { const release = await fs.readFile(path.join(jdkHome, 'release'), 'utf8'); environment.javaVersion = /^JAVA_VERSION="(.*)"/m.exec(release)?.[1] || 'unknown'; } catch { environment.javaVersion = 'unknown'; }
  const folders = sourceFolders(files);
  const sources = files.filter(file => file.path.endsWith('.java') && folders.some(f => file.path.startsWith(`${f}/`)));
  const libraries = [];
  environment.dependencies = [];
  for (const id of problem.libraryIds || []) {
    const lib = workspace.libraries.find(item => item.id === id); if (!lib) return await dependencyFailure('배포된 JAR 라이브러리를 찾지 못했습니다: ' + id);
    const bytes = Buffer.from(lib.data, 'base64');
    if (createHash('sha256').update(bytes).digest('hex') !== lib.sha256) return await dependencyFailure('JAR 무결성 오류: ' + lib.name);
    const target = path.join(dir, 'classtime-lib', `${lib.id}.jar`); await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, bytes);
    libraries.push(target);
    environment.dependencies.push({ id: lib.id, name: lib.name, sha256: lib.sha256 });
  }
  if (!sources.length) compilation = { exitCode: 1, stdout: '', stderr: `${folders.join(', ')} 폴더에 Java 소스가 없습니다.` };
  else {
    const list = path.join(dir, 'classtime-sources.txt');
    // Relative paths are valid both on the host and the helper's temporary drive.
    await fs.writeFile(list, sources.map(file => `"${file.path}"`).join('\n'), 'utf8');
    const compliance = problem.externalIde?.java?.compliance ?? EXTERNAL_IDE_DEFAULTS.java.compliance;
    environment.javaCompliance = compliance;
    const major = Number(/^(?:1\.)?(\d+)/.exec(environment.javaVersion)?.[1] || 0);
    if (major && (major < 9 || compliance > major)) return await dependencyFailure(`설치된 JDK ${environment.javaVersion}은(는) 지정된 Java ${compliance} 소스 호환 수준의 --release 빌드를 지원하지 않습니다. 호환되는 JDK를 준비하세요.`);
    const built = await compileJava(['-J-Xmx384m', '-encoding', 'UTF-8', '-proc:none', '--release', String(compliance), '-d', out,
      ...(libraries.length ? ['-cp', libraries.map(file => path.relative(dir, file)).join(path.delimiter)] : []), `@${list}`]);
    if (!succeeded(built)) compilation = built;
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
      const classpath = [out, ...libraries].map(file => path.relative(dir, file)).join(path.delimiter);
      const base = [`-Xmx${Math.max(settings.memoryMb, needsGui ? 256 : 0)}m`, '-Dfile.encoding=UTF-8', '-Dsun.stdout.encoding=UTF-8', '-Dsun.stderr.encoding=UTF-8', '-Dstdout.encoding=UTF-8', '-Dstderr.encoding=UTF-8', '-cp', classpath];
      if (!compilation) launch = { binary: java, roots: [jdkHome], language: 'java', args: mainClass ? [...base, mainClass] : [], base };
      if (!compilation && needsGui) {
        // C6: the Swing scenario harness is compiled against the student's classes.
        const harness = path.join(dir, 'classtime-gui', 'classtime', 'gui', 'GuiCheck.java');
        await fs.mkdir(path.dirname(harness), { recursive: true }); await fs.writeFile(harness, JAVA_HARNESS, 'utf8');
        const made = await compileJava(['-J-Xmx256m', '-encoding', 'UTF-8', '-proc:none', '--release', String(Math.max(8, compliance)), '-d', out, '-cp', classpath, harness]);
        if (!succeeded(made)) guiError = `화면 채점 도구를 준비하지 못했습니다: ${(made.error || made.stderr || made.stdout || '').trim().slice(0, 2000)}`;
      }
    }
  }
  return { compilation, launch, guiError };
}
module.exports = { buildProject, javaMainClasses, pickMainClass, sourceFolders };
