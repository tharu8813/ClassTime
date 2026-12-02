'use strict';
// Read-only discovery of runtimes already installed on this PC (docs/RUNTIME_DESIGN.md §4.2).
// It never changes the system and never executes the discovered compilers; the only process
// it starts is `reg.exe query` and the Python launcher's `py -0p` listing.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { inspect, subdirs, isFile } = require('./layout.cjs');
const { compareVersions } = require('./catalog.cjs');

function defaultExec(file, args) {
  try {
    const buffer = execFileSync(file, args, { windowsHide: true, timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
    // reg.exe and py.exe print in the console code page; Korean paths need EUC-KR (CP949).
    try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer); } catch { return new TextDecoder('euc-kr').decode(buffer); }
  } catch { return ''; }
}

/** Parse `reg query … /s` output into [{ key, name, value }]. Works for localized "(기본값)". */
function parseRegistry(text) {
  const rows = []; let key = null;
  for (const line of String(text).split(/\r?\n/)) {
    if (/^HKEY_/i.test(line)) { key = line.trim(); continue; }
    const match = /^\s{2,}(.*?)\s{2,}(REG_\w+)\s{2,}(.*)$/.exec(line);
    if (key && match) rows.push({ key, name: match[1], type: match[2], value: match[3].trim() });
  }
  return rows;
}
function parsePyLauncher(text) {
  // " -V:3.15[-64] *   C:\...\python.exe"
  const rows = [];
  for (const line of String(text).split(/\r?\n/)) {
    const match = /^\s*-V:(\S+)\s+(\*?)\s*(.+\.exe)\s*$/i.exec(line);
    if (match) rows.push({ tag: match[1], primary: match[2] === '*', executable: match[3].trim() });
  }
  return rows;
}

function createDetector({ platform = process.platform, env = process.env, exec = defaultExec, realpath = p => fs.realpathSync.native(p) } = {}) {
  const win = platform === 'win32';
  const programFiles = [env.ProgramW6432, env.ProgramFiles, env['ProgramFiles(x86)']].filter(Boolean);
  const pathDirs = String(env.PATH || env.Path || '').split(win ? ';' : ':').filter(Boolean);
  const systemRoot = env.SystemRoot || 'C:\\Windows';
  const reg = args => win ? parseRegistry(exec(path.join(systemRoot, 'System32', 'reg.exe'), ['query', ...args])) : [];
  const key = p => { try { return realpath(p).toLowerCase(); } catch { return path.resolve(p).toLowerCase(); } };

  function collect(language, candidates) {
    // candidates: [{ root, origin, primary? }] in priority order → unique inspected results
    const seen = new Map();
    for (const candidate of candidates) {
      if (!candidate.root) continue;
      let root; try { root = realpath(candidate.root); } catch { continue; }
      for (const result of inspect(language, root, platform)) {
        const id = `${key(root)}|${result.version}`;
        const existing = seen.get(id);
        if (existing) {
          if (!existing.origins.includes(candidate.origin)) existing.origins.push(candidate.origin);
          existing.primary ||= !!candidate.primary; continue;
        }
        seen.set(id, { ...result, origins: [candidate.origin], primary: !!candidate.primary });
      }
    }
    const list = [...seen.values()].filter(item => item.version || item.complete);
    // Exactly one primary: the explicitly chosen one, else the newest complete runtime.
    const primary = list.find(item => item.primary && item.complete) || [...list].filter(item => item.complete).sort((a, b) => compareVersions(b.version, a.version))[0];
    for (const item of list) item.primary = item === primary;
    return list.sort((a, b) => Number(b.primary) - Number(a.primary) || Number(b.complete) - Number(a.complete) || compareVersions(b.version, a.version));
  }

  function java() {
    const candidates = [];
    if (env.JAVA_HOME) candidates.push({ root: env.JAVA_HOME, origin: 'JAVA_HOME', primary: true });
    const current = reg(['HKLM\\SOFTWARE\\JavaSoft\\JDK', '/v', 'CurrentVersion']).find(row => row.name === 'CurrentVersion')?.value;
    for (const row of reg(['HKLM\\SOFTWARE\\JavaSoft\\JDK', '/s', '/v', 'JavaHome'])) {
      candidates.push({ root: row.value, origin: 'registry', primary: !env.JAVA_HOME && !!current && row.key.endsWith(`\\${current}`) });
    }
    for (const [hive, value] of [['HKLM\\SOFTWARE\\Eclipse Adoptium', 'Path'], ['HKLM\\SOFTWARE\\Microsoft\\JDK', 'Path'], ['HKLM\\SOFTWARE\\Azul Systems\\Zulu', 'InstallationPath'], ['HKLM\\SOFTWARE\\Amazon Corretto', 'InstallationPath']]) {
      for (const row of reg([hive, '/s', '/v', value])) candidates.push({ root: row.value, origin: 'registry' });
    }
    for (const dir of pathDirs) if (isFile(path.join(dir, win ? 'javac.exe' : 'javac'))) candidates.push({ root: path.dirname(dir), origin: 'PATH' });
    for (const base of programFiles) for (const vendor of ['Java', 'Eclipse Adoptium', 'Zulu', 'Microsoft', 'Amazon Corretto', 'BellSoft', 'Semeru']) {
      for (const name of subdirs(path.join(base, vendor))) if (name !== 'latest') candidates.push({ root: path.join(base, vendor, name), origin: 'folder' });
    }
    return collect('java', candidates);
  }

  function python() {
    const candidates = [];
    if (win) for (const row of parsePyLauncher(exec('py', ['-0p']))) candidates.push({ root: path.dirname(row.executable), origin: 'py', primary: row.primary });
    for (const hive of ['HKCU', 'HKLM']) for (const row of reg([`${hive}\\SOFTWARE\\Python\\PythonCore`, '/s', '/ve'])) {
      if (/\\InstallPath$/i.test(row.key) && row.value) candidates.push({ root: row.value, origin: 'registry' });
    }
    for (const dir of pathDirs) {
      if (/WindowsApps/i.test(dir)) continue; // Microsoft Store aliases are stubs, not installations.
      if (isFile(path.join(dir, win ? 'python.exe' : 'python3'))) candidates.push({ root: dir, origin: 'PATH' });
    }
    const local = env.LOCALAPPDATA;
    if (local) {
      for (const name of subdirs(path.join(local, 'Python'))) if (/^pythoncore-/i.test(name)) candidates.push({ root: path.join(local, 'Python', name), origin: 'folder' });
      for (const name of subdirs(path.join(local, 'Programs', 'Python'))) candidates.push({ root: path.join(local, 'Programs', 'Python', name), origin: 'folder' });
    }
    for (const base of programFiles) for (const name of subdirs(base)) if (/^Python3\d+/i.test(name)) candidates.push({ root: path.join(base, name), origin: 'folder' });
    return collect('python', candidates);
  }

  function csharp() {
    const candidates = [];
    if (env.DOTNET_ROOT) candidates.push({ root: env.DOTNET_ROOT, origin: 'DOTNET_ROOT' });
    for (const base of programFiles) candidates.push({ root: path.join(base, 'dotnet'), origin: 'folder' });
    for (const dir of pathDirs) if (isFile(path.join(dir, win ? 'dotnet.exe' : 'dotnet'))) candidates.push({ root: dir, origin: 'PATH' });
    return collect('csharp', candidates);
  }

  function c() {
    const candidates = [];
    for (const dir of pathDirs) if (isFile(path.join(dir, win ? 'gcc.exe' : 'gcc')) && /[\\/]bin$/i.test(dir)) candidates.push({ root: path.dirname(dir), origin: 'PATH' });
    const drives = ['C:\\'];
    for (const base of drives) for (const rel of ['mingw64', 'winlibs\\mingw64', 'msys64\\ucrt64', 'msys64\\mingw64', 'TDM-GCC-64', 'MinGW']) candidates.push({ root: path.join(base, rel), origin: 'folder' });
    for (const base of programFiles) {
      for (const rel of ['CodeBlocks\\MinGW', 'Dev-Cpp\\MinGW64', 'mingw64']) candidates.push({ root: path.join(base, rel), origin: 'folder' });
      for (const name of subdirs(path.join(base, 'mingw-w64'))) candidates.push({ root: path.join(base, 'mingw-w64', name, 'mingw64'), origin: 'folder' });
    }
    return collect('c', candidates);
  }

  const detectors = { java, python, csharp, c };
  return {
    detect(language) {
      if (!detectors[language]) throw new Error(`지원하지 않는 언어: ${language}`);
      return detectors[language]();
    },
    detectAll() { return Object.fromEntries(Object.entries(detectors).map(([language, fn]) => [language, fn()])); },
    /** Inspect a folder the user picked by hand. */
    inspectFolder(language, folder) {
      let root; try { root = realpath(folder); } catch { throw new Error('폴더를 찾을 수 없습니다.'); }
      return inspect(language, root, platform).map(item => ({ ...item, origins: ['manual'], primary: false }));
    }
  };
}

module.exports = { createDetector, parseRegistry, parsePyLauncher };
