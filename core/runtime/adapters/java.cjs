'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { toolFor } = require('../tool-resolver.cjs');
const { resolveJavaHome } = require('../java-home.cjs');
const { JAVA_LAUNCHER } = require('../java-launcher.cjs');
const MEMORY = { javac: 768 };
function javaMainClasses(files) {
  const found = [];
  for (const file of files) {
    if (!file.path.endsWith('.java') || !/\bstatic\s+void\s+main\s*\(/.test(file.content)) continue;
    const pkg = /^\s*package\s+([\p{L}\p{N}_$.]+)\s*;/mu.exec(file.content.replace(/\/\*[\s\S]*?\*\//g, ''))?.[1];
    const simple = path.posix.basename(file.path, '.java');
    found.push(pkg ? `${pkg}.${simple}` : simple);
  }
  return found;
}
function pickJavaMain(files, preferred) {
  const found = javaMainClasses(files);
  const hit = found.find(c => c === preferred) || found.find(c => c.split('.').pop() === preferred);
  if (hit) return hit;
  if (found.length === 1) return found[0];
  throw new Error(found.length ? `main 메서드가 있는 클래스가 여러 개입니다(${found.join(', ')}). 실행 구성에서 메인 클래스를 고르세요.` : 'public static void main(String[] args)가 있는 클래스가 없습니다.');
}
async function resolve(language, toolchains) {
    const javac = toolFor('java', 'javac', toolchains), java = toolFor('java', 'java', toolchains);
    let home = toolchains.jdk ? path.resolve(toolchains.jdk) : await resolveJavaHome(java);
    let version = 'unknown';
    try { version = /^JAVA_VERSION="(.*)"/m.exec(await fs.readFile(path.join(home, 'release'), 'utf8'))?.[1] || 'unknown'; } catch {}
    let bin = { java, javac };
    if (toolchains.sandboxRoot && toolchains.sandboxHelper) {
      const { sandboxJdk, inStore } = require('../../windows-sandbox.cjs');
      // A JDK from ClassTime's store is AppContainer-readable; any other is copied once into a cache.
      home = inStore(home, toolchains.storeRoot) ? home : await sandboxJdk(home, toolchains.sandboxRoot);
      bin = { java: path.join(home, 'bin', 'java.exe'), javac: path.join(home, 'bin', 'javac.exe') };
    }
    return { id: `java:${version}:${home}`, root: home, ...bin, version };

}
async function compile({ files, work, internal, out, libPaths, settings, toolchain, run }) {
  let ran;
      const launcher = path.join(internal, 'Launcher.java'); await fs.writeFile(launcher, JAVA_LAUNCHER, 'utf8');
      const sources = files.filter(f => f.path.endsWith('.java')).map(f => path.join(work, ...f.path.split('/')));
      const release = settings.javaVersion ? ['--release', String(Math.max(8, settings.javaVersion))] : [];
      ran = await run(toolchain.javac, ['-J-Xmx256m', '-encoding', 'UTF-8', '-proc:none', '-g', ...release, '-cp', [out, ...libPaths].join(path.delimiter), '-d', out, ...sources, launcher], MEMORY.javac);

  return { ran };
}
function launch({ language, files, settings, toolchain, out, libPaths, config, args }) {
        const main = pickJavaMain(files, config.mainClass || settings.mainClass || 'Main');
        return { binary: toolchain.java, roots: [toolchain.root], language, args: [`-Xmx${settings.memoryMb || 128}m`, '-Dfile.encoding=UTF-8', '-Dsun.stdout.encoding=UTF-8', '-Dsun.stderr.encoding=UTF-8',
          '-Dstdout.encoding=UTF-8', '-Dstderr.encoding=UTF-8', '-cp', [out, ...libPaths].join(path.delimiter), 'classtime.internal.Launcher', main, ...args] };

}
module.exports = { resolve, compile, launch, javaMainClasses, pickJavaMain };
