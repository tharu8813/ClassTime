'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const fsSync = require('node:fs');
const { succeeded } = require('../process-outcome.cjs');
const MEMORY = { csharpCompile: 1024 };
async function compileCsharp({ toolchain, sources, libraries = [], work, assembly, target = 'exe', run }) {
  const responseFile = assembly.replace(/\.dll$/, '.rsp');
  await fs.writeFile(responseFile, [
    ...toolchain.references.map(name => `-r:"${name}"`),
    ...libraries.map(name => `-r:"${path.relative(work, name)}"`),
    ...sources.map(file => `"${path.relative(work, file)}"`)
  ].join('\n'), 'utf8');
  let result;
  try {
    result = await run(toolchain.dotnet, [toolchain.csc, '-noconfig', '-nostdlib+', '-nologo', '-utf8output', `-target:${target}`,
      '-langversion:latest', '-nullable:disable', '-debug:portable', `-out:${assembly}`, `-lib:${toolchain.refDir}`, `@${responseFile}`], MEMORY.csharpCompile);
  } finally { await fs.rm(responseFile, { force: true }); }
  if (succeeded(result)) {
    const config = { runtimeOptions: { tfm: toolchain.tfm, framework: { name: 'Microsoft.NETCore.App', version: toolchain.runtimeVersion } } };
    await fs.writeFile(assembly.replace(/\.dll$/, '.runtimeconfig.json'), JSON.stringify(config));
  }
  return result;
}

async function resolve(language, toolchains) {
  const root = toolchains[language];
  if (!root || !fsSync.existsSync(root)) {
    const label = language === 'python' ? 'Python' : '.NET SDK';
    throw new Error(`${label} 실행 환경이 없습니다. 앱 설정 › 실행 환경에서 설치하거나 이 PC의 ${label}을(를) 가져오세요.`);
  }
  const tc = require('../../sandboxed-runner.cjs').csharpToolchain(path.resolve(root));
  return { id: `csharp:${tc.sdkVersion}:${path.resolve(root)}`, root: path.resolve(root), ...tc };

}
async function compile({ files, work, internal, out, libPaths, toolchain, run, csharpMethodsOnly }) {
  let ran;
      const { csharpBootstrap, IMPLICIT_USINGS, cleanPaths } = require('../../sandboxed-runner.cjs');
      const extra = { 'ClassTimeConsole.cs': csharpBootstrap(), 'GlobalUsings.cs': IMPLICIT_USINGS.map(ns => `global using global::${ns};`).join('\n') };
      for (const [name, text] of Object.entries(extra)) await fs.writeFile(path.join(internal, name), text, 'utf8');
      const sources = files.filter(f => f.path.endsWith('.cs')).map(f => path.join(work, ...f.path.split('/')));
      const options = { toolchain, sources: [...sources, ...Object.keys(extra).map(name => path.join(internal, name))],
        libraries: libPaths, work, assembly: path.join(out, 'app.dll'), run };
      ran = await compileCsharp({ ...options, target: csharpMethodsOnly ? 'library' : 'exe' });
      if (csharpMethodsOnly && !ran.error && !ran.canceled && /\berror CS8805:/.test(`${ran.stdout}\n${ran.stderr}`)) ran = await compileCsharp(options);
      if (succeeded(ran)) {
        for (const library of libPaths) await fs.copyFile(library, path.join(out, path.basename(library)));
      }
      ran = { ...ran, stdout: cleanPaths(ran.stdout), stderr: cleanPaths(ran.stderr) };

  return { ran };
}
function launch({ language, toolchain, work, args }) {
      return { binary: toolchain.dotnet, roots: [toolchain.root], language, args: [path.join(work, '.classtime', 'out', 'app.dll'), ...args] };
}
module.exports = { resolve, compile, launch, compileCsharp };
