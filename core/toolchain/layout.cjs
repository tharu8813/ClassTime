'use strict';
// Static inspection of a toolchain folder (no code is executed) and the isolated
// environment ClassTime uses when it launches a toolchain. Shared by the detector,
// the installer and — from R2 on — the sandbox launcher.
const fs = require('node:fs');
const path = require('node:path');

const exe = (name, platform = process.platform) => platform === 'win32' ? `${name}.exe` : name;
const isFile = file => { try { return fs.statSync(file).isFile(); } catch { return false; } };
const isDir = dir => { try { return fs.statSync(dir).isDirectory(); } catch { return false; } };
const subdirs = dir => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name); } catch { return []; } };
const readText = file => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };
const byVersionDesc = (a, b) => require('./catalog.cjs').compareVersions(b, a);

function inspectJava(root, platform) {
  const release = readText(path.join(root, 'release')) || '';
  const field = name => new RegExp(`^${name}="([^"]*)"`, 'm').exec(release)?.[1] || null;
  const version = field('JAVA_VERSION');
  const missing = [];
  if (!isFile(path.join(root, 'bin', exe('java', platform)))) missing.push('bin/java');
  if (!isFile(path.join(root, 'bin', exe('javac', platform)))) missing.push('bin/javac (JRE에는 컴파일러가 없습니다)');
  if (!isFile(path.join(root, 'lib', 'modules'))) missing.push('lib/modules');
  if (!version) missing.push('release');
  return { language: 'java', root, version, vendor: field('IMPLEMENTOR'), complete: missing.length === 0, missing, features: {} };
}

function inspectPython(root, platform) {
  const patch = readText(path.join(root, 'include', 'patchlevel.h'));
  let version = patch && /#define\s+PY_VERSION\s+"([\d.]+)[^"]*"/.exec(patch)?.[1];
  if (!version) {
    // Fall back to the versioned DLL name (python314.dll → 3.14).
    const dll = (() => { try { return fs.readdirSync(root).find(name => /^python3\d+\.dll$/i.test(name)); } catch { return null; } })();
    if (dll) version = `3.${dll.slice(7, -4)}`;
  }
  const missing = [];
  if (!isFile(path.join(root, exe('python', platform)))) missing.push('python.exe');
  if (!isFile(path.join(root, 'Lib', 'encodings', '__init__.py'))) missing.push('Lib/encodings (표준 라이브러리)');
  if (!version) missing.push('버전 정보');
  const tkinter = isDir(path.join(root, 'Lib', 'tkinter')) && isFile(path.join(root, 'DLLs', '_tkinter.pyd'));
  return { language: 'python', root, version: version || null, vendor: 'CPython', complete: missing.length === 0, missing, features: { tkinter, venv: isDir(path.join(root, 'Lib', 'venv')) } };
}

// A dotnet root may hold several SDKs; each becomes its own candidate.
function inspectDotnetSdks(root, platform) {
  const results = [];
  const hasMuxer = isFile(path.join(root, exe('dotnet', platform)));
  const runtimes = subdirs(path.join(root, 'shared', 'Microsoft.NETCore.App'));
  const refPacks = subdirs(path.join(root, 'packs', 'Microsoft.NETCore.App.Ref'));
  for (const sdk of subdirs(path.join(root, 'sdk')).sort(byVersionDesc)) {
    if (!/^\d+\.\d+\.\d+/.test(sdk) || !isFile(path.join(root, 'sdk', sdk, 'dotnet.dll'))) continue;
    let runtimeVersion = null;
    try {
      const config = JSON.parse(readText(path.join(root, 'sdk', sdk, 'dotnet.runtimeconfig.json')));
      const framework = config.runtimeOptions.framework || config.runtimeOptions.frameworks?.find(f => f.name === 'Microsoft.NETCore.App');
      runtimeVersion = framework?.version || null;
    } catch {}
    const major = sdk.split('.').slice(0, 2).join('.');
    const refPack = refPacks.filter(v => v.startsWith(major + '.')).sort(byVersionDesc)[0] || null;
    const missing = [];
    if (!hasMuxer) missing.push('dotnet.exe');
    if (!runtimeVersion || !runtimes.includes(runtimeVersion)) missing.push(`Microsoft.NETCore.App ${runtimeVersion || ''}`.trim());
    if (!refPack) missing.push(`Microsoft.NETCore.App.Ref ${major}`);
    if (!subdirs(path.join(root, 'host', 'fxr')).length) missing.push('host/fxr');
    results.push({ language: 'csharp', root, version: sdk, vendor: 'Microsoft .NET SDK', complete: missing.length === 0, missing,
      features: { runtimeVersion, refPack } });
  }
  return results;
}

// GCC (MinGW-w64): version from lib/gcc/<target>/<version>; nothing is executed.
function inspectGcc(root, platform) {
  const bin = name => path.join(root, 'bin', exe(name, platform));
  const missing = [];
  for (const tool of ['gcc', 'g++', 'as', 'ld']) if (!isFile(bin(tool))) missing.push(`bin/${tool}`);
  let version = null, target = null;
  for (const triplet of subdirs(path.join(root, 'lib', 'gcc'))) {
    const found = subdirs(path.join(root, 'lib', 'gcc', triplet)).filter(v => /^\d+\.\d+(\.\d+)?$/.test(v)).sort(byVersionDesc)[0];
    if (found && (!version || byVersionDesc(found, version) < 0)) { version = found; target = triplet; }
  }
  if (!version) missing.push('lib/gcc (버전 정보)');
  return { language: 'c', root, version, vendor: target && /x86_64/.test(target) ? 'MinGW-w64 GCC (64비트)' : 'MinGW GCC', complete: missing.length === 0, missing,
    features: { target, cxx: isFile(bin('g++')), is64: !!target && /x86_64/.test(target) } };
}

function inspect(language, root, platform = process.platform) {
  if (language === 'java') return [inspectJava(root, platform)];
  if (language === 'python') return [inspectPython(root, platform)];
  if (language === 'csharp') return inspectDotnetSdks(root, platform);
  if (language === 'c') return [inspectGcc(root, platform)];
  throw new Error(`지원하지 않는 툴체인 언어: ${language}`);
}

// Files whose presence proves an installed toolchain is still intact (fast startup check).
function requiredFiles(language, meta, platform = process.platform) {
  if (language === 'java') return [path.join('bin', exe('java', platform)), path.join('bin', exe('javac', platform)), path.join('lib', 'modules'), 'release'];
  if (language === 'python') return [exe('python', platform), path.join('Lib', 'encodings', '__init__.py')];
  if (language === 'csharp') return [exe('dotnet', platform), path.join('sdk', meta.version, 'dotnet.dll')];
  if (language === 'c') return [path.join('bin', exe('gcc', platform)), path.join('bin', exe('g++', platform))];
  return [];
}

/**
 * The only environment a ClassTime-managed toolchain ever sees. Nothing is inherited from
 * the user's environment, so a system JAVA_HOME, PYTHONPATH or DOTNET_ROOT cannot leak in.
 */
function toolchainEnv(language, root, home, platform = process.platform) {
  const systemRoot = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  const bin = language === 'java' || language === 'c' ? path.join(root, 'bin') : root;
  const env = platform === 'win32'
    ? { SystemRoot: systemRoot, WINDIR: systemRoot, PATH: [bin, path.join(systemRoot, 'System32')].join(';') }
    : { PATH: [bin, '/usr/bin', '/bin'].join(':') };
  for (const key of ['TEMP', 'TMP', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA']) env[key] = home;
  if (language === 'java') env.JAVA_HOME = root;
  if (language === 'python') Object.assign(env, { PYTHONNOUSERSITE: '1', PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1' });
  if (language === 'csharp') Object.assign(env, {
    DOTNET_ROOT: root, DOTNET_CLI_HOME: home, NUGET_PACKAGES: path.join(home, 'nuget'), DOTNET_MULTILEVEL_LOOKUP: '0',
    DOTNET_NOLOGO: '1', DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1',
    DOTNET_GENERATE_ASPNET_CERTIFICATE: 'false', DOTNET_ADD_GLOBAL_TOOLS_TO_PATH: 'false', DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE: '1'
  });
  return env;
}

function launcher(language, root, platform = process.platform) {
  if (language === 'java') return path.join(root, 'bin', exe('java', platform));
  if (language === 'python') return path.join(root, exe('python', platform));
  if (language === 'csharp') return path.join(root, exe('dotnet', platform));
  if (language === 'c') return path.join(root, 'bin', exe('gcc', platform));
  throw new Error(`지원하지 않는 툴체인 언어: ${language}`);
}

module.exports = { inspect, requiredFiles, toolchainEnv, launcher, exe, isFile, isDir, subdirs };
