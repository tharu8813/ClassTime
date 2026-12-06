'use strict';
// Finds the competition IDEs installed on this PC (read-only): Visual Studio via vswhere,
// Eclipse via the Eclipse Installer's default locations or a path the user picked once.
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const isFile = file => { try { return fs.statSync(file).isFile(); } catch { return false; } };
const subdirs = dir => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name); } catch { return []; } };

function defaultExec(file, args) {
  return new Promise(resolve => execFile(file, args, { windowsHide: true, timeout: 15_000, encoding: 'utf8', maxBuffer: 4_000_000 },
    (error, stdout) => resolve(error ? '' : String(stdout))));
}

function frameworkTargetingPack(framework, env = process.env) {
  const base = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  return path.join(base, 'Reference Assemblies', 'Microsoft', 'Framework', '.NETFramework', framework);
}

/** Visual Studio with the ".NET 데스크톱 개발" workload (WinForms designer + .NET Framework). */
async function detectVisualStudio({ exec = defaultExec, env = process.env, framework = 'v4.7.2' } = {}) {
  const vswhere = path.join(env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  if (!isFile(vswhere)) return { found: false, problems: ['Visual Studio가 설치되어 있지 않습니다.'] };
  const parse = text => { try { return JSON.parse(text || '[]'); } catch { return []; } };
  const all = parse(await exec(vswhere, ['-all', '-products', '*', '-format', 'json', '-utf8']));
  const desktop = parse(await exec(vswhere, ['-all', '-products', '*', '-requires', 'Microsoft.VisualStudio.Workload.ManagedDesktop', '-format', 'json', '-utf8']));
  const newestFirst = (a, b) => String(b.installationVersion).localeCompare(String(a.installationVersion), undefined, { numeric: true });
  const msbuildPath = instance => path.join(instance.installationPath, 'MSBuild', 'Current', 'Bin', 'MSBuild.exe');
  const ordered = (desktop.length ? desktop : all).filter(instance => typeof instance.installationPath === 'string' && instance.installationPath).sort(newestFirst);
  // A school PC can have a newer incomplete installation alongside a working older VS.
  // Prefer a complete desktop IDE, not just the highest advertised version.
  const pick = ordered.find(instance => instance.productPath && isFile(instance.productPath) && isFile(msbuildPath(instance)))
    || ordered.find(instance => isFile(msbuildPath(instance))) || ordered[0];
  if (!pick) return { found: false, problems: ['Visual Studio가 설치되어 있지 않습니다.'] };
  const msbuild = msbuildPath(pick);
  const problems = [];
  if (!desktop.length) problems.push('".NET 데스크톱 개발" 워크로드가 없습니다. Visual Studio Installer › 수정에서 설치하세요.');
  if (!packExists(framework, env)) problems.push(`.NET Framework ${framework.slice(1)} 대상 팩이 없습니다. Visual Studio Installer › 개별 구성 요소에서 ".NET Framework ${framework.slice(1)} 대상 팩"을 설치하세요.`);
  return { found: true, name: pick.displayName, version: pick.installationVersion, devenv: pick.productPath, msbuild: isFile(msbuild) ? msbuild : null,
    desktopWorkload: desktop.length > 0, problems };
}
function packExists(framework, env) { try { return fs.statSync(frameworkTargetingPack(framework, env)).isDirectory(); } catch { return false; } }

function inspectEclipse(exe) {
  const root = path.dirname(exe);
  if (!isFile(exe)) return null;
  let version = null;
  try { version = /^version=(.+)$/m.exec(fs.readFileSync(path.join(root, '.eclipseproduct'), 'utf8'))?.[1]?.trim() || null; } catch {}
  const pluginDirs = [path.join(root, 'plugins'), path.join(root, 'dropins')];
  const windowBuilder = pluginDirs.some(dir => { try { return fs.readdirSync(dir).some(name => /^org\.eclipse\.wb\.(core|swing)/.test(name)); } catch { return false; } })
    || subdirs(path.join(root, 'dropins')).some(dir => subdirs(path.join(root, 'dropins', dir)).includes('plugins') && fs.readdirSync(path.join(root, 'dropins', dir, 'plugins')).some(name => /^org\.eclipse\.wb\./.test(name)));
  return { exe, version, windowBuilder };
}

/** Eclipse: the saved choice first, then the Eclipse Installer's default folders. */
function detectEclipse({ saved = null, env = process.env } = {}) {
  const candidates = [];
  if (saved) candidates.push(saved);
  const home = env.USERPROFILE || env.HOME;
  if (home) for (const flavor of subdirs(path.join(home, 'eclipse')).sort().reverse()) candidates.push(path.join(home, 'eclipse', flavor, 'eclipse', 'eclipse.exe'));
  for (const base of [env.ProgramW6432, env.ProgramFiles, 'C:\\']) if (base) candidates.push(path.join(base, 'eclipse', 'eclipse.exe'));
  const found = [];
  for (const candidate of candidates) {
    const info = inspectEclipse(candidate);
    if (info && !found.some(item => item.exe.toLowerCase() === info.exe.toLowerCase())) found.push({ ...info, saved: candidate === saved });
  }
  const pick = found[0];
  if (!pick) return { found: false, candidates: [], problems: ['Eclipse를 찾지 못했습니다. [Eclipse 위치 지정]으로 eclipse.exe를 선택하세요.'] };
  return { found: true, ...pick, candidates: found, problems: pick.windowBuilder ? [] : ['WindowBuilder가 설치되어 있지 않습니다. 화면 디자이너가 필요하면 Eclipse에 WindowBuilder를 설치하세요.'] };
}

module.exports = { detectVisualStudio, detectEclipse, inspectEclipse, frameworkTargetingPack };
