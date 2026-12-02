'use strict';
// Private toolchain store (docs/RUNTIME_DESIGN.md §4.4).
//   <root>/<language>/<id>/        toolchain.json  .ready  …toolchain files…
//   <root>/active.json             { language: id }
//   <root>/staging/  downloads/  locks/
// Nothing here touches PATH, the registry or any system location.
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { randomUUID, createHash } = require('node:crypto');
const { writeAtomic } = require('../atomic-file.cjs');
const { requiredFiles, isFile } = require('./layout.cjs');
const { LANGUAGE_INFO, compareVersions } = require('./catalog.cjs');

const META = 'toolchain.json', READY = '.ready', LOCK_STALE_MS = 30 * 60_000;
const validId = id => typeof id === 'string' && /^[a-z0-9][a-z0-9.-]{2,100}$/.test(id);

function run(file, args, extraEnv) {
  return new Promise((resolve, reject) => execFile(file, args, { windowsHide: true, timeout: 120_000, maxBuffer: 4_000_000, env: extraEnv ? { ...process.env, ...extraEnv } : process.env },
    (error, stdout, stderr) => error ? reject(new Error(`${path.basename(file)} 실패: ${String(stderr || error.message).trim()}`)) : resolve(String(stdout))));
}

/**
 * Write protection: after installation the current user loses write/delete rights on the
 * toolchain folder (an inherited deny ACE), so neither student programs nor other software
 * can swap a compiler. Ownership is kept, so ClassTime can lift the deny to uninstall.
 */
function createProtector({ platform = process.platform, exec = run } = {}) {
  if (platform !== 'win32') return { protect: async () => false, unprotect: async () => false };
  let sid = null;
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  const icacls = path.join(systemRoot, 'System32', 'icacls.exe');
  async function currentSid() {
    if (sid) return sid;
    const line = await exec(path.join(systemRoot, 'System32', 'whoami.exe'), ['/user', '/fo', 'csv', '/nh']);
    sid = /"(S-1-[\d-]+)"/.exec(line)?.[1];
    if (!sid) throw new Error('현재 사용자 SID를 확인하지 못했습니다.');
    return sid;
  }
  return {
    // icacls always adds SYNCHRONIZE to a deny ACE, which blocks every read as well. .NET's
    // FileSystemAccessRule strips SYNCHRONIZE from deny rules, so the ACE is written through it.
    // The path travels in an environment variable, never inside the script text.
    async protect(dir) {
      const script = [
        "$ErrorActionPreference='Stop'",
        '$item=Get-Item -LiteralPath $env:CLASSTIME_PROTECT',
        '$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User',
        "$rights=[Security.AccessControl.FileSystemRights]'WriteData,AppendData,WriteExtendedAttributes,WriteAttributes,Delete,DeleteSubdirectoriesAndFiles'",
        "$rule=New-Object Security.AccessControl.FileSystemAccessRule($sid,$rights,'ContainerInherit,ObjectInherit','None','Deny')",
        // Read/execute for ALL APPLICATION PACKAGES (S-1-15-2-1), like Program Files has: the
        // sandbox can then run the toolchain without re-granting an ACE on every run.
        "$apps=New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier 'S-1-15-2-1'),'ReadAndExecute','ContainerInherit,ObjectInherit','None','Allow')",
        "$acl=$item.GetAccessControl('Access')", '$acl.AddAccessRule($rule)', '$acl.AddAccessRule($apps)', '$item.SetAccessControl($acl)'
      ].join(';');
      await exec(path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { CLASSTIME_PROTECT: dir });
      return true;
    },
    async unprotect(dir) { await exec(icacls, [dir, '/remove:d', `*${await currentSid()}`, '/Q']); return true; }
  };
}

class ToolchainStore {
  constructor(root, { protector = createProtector(), platform = process.platform } = {}) {
    if (!path.isAbsolute(root)) throw new Error('툴체인 저장소 경로는 절대 경로여야 합니다.');
    this.root = path.resolve(root);
    this.protector = protector;
    this.platform = platform;
  }
  dir(...parts) { return path.join(this.root, ...parts); }
  inside(target, base = this.root) {
    const resolved = path.resolve(target);
    if (!resolved.startsWith(path.resolve(base) + path.sep)) throw new Error('툴체인 저장소 밖의 경로입니다.');
    return resolved;
  }
  async init() {
    for (const sub of ['staging', 'downloads', 'locks', ...Object.keys(LANGUAGE_INFO)]) await fs.mkdir(this.dir(sub), { recursive: true });
    if ((await fs.lstat(this.root)).isSymbolicLink()) throw new Error('툴체인 저장소에 링크를 사용할 수 없습니다.');
    // Interrupted installs leave only staging folders behind; they are never used.
    for (const name of await fs.readdir(this.dir('staging'))) await fs.rm(this.inside(this.dir('staging', name)), { recursive: true, force: true }).catch(() => {});
    for (const language of Object.keys(LANGUAGE_INFO)) {
      for (const name of await fs.readdir(this.dir(language))) {
        const folder = this.dir(language, name);
        if (!fsSync.existsSync(path.join(folder, READY))) await this.removeFolder(folder).catch(() => {});
      }
    }
    return this;
  }
  async stagingDir(label) {
    const dir = this.dir('staging', `${label}-${randomUUID().slice(0, 8)}`);
    await fs.mkdir(dir, { recursive: true });
    return dir;
  }

  /** All ready toolchains, newest first per language. Broken entries are reported, not hidden. */
  async list() {
    const items = [];
    for (const language of Object.keys(LANGUAGE_INFO)) {
      let names = [];
      try { names = await fs.readdir(this.dir(language)); } catch { continue; }
      for (const name of names) {
        const folder = this.dir(language, name);
        if (!fsSync.existsSync(path.join(folder, READY))) continue;
        try {
          const meta = JSON.parse(await fs.readFile(path.join(folder, META), 'utf8'));
          if (meta.id !== name || meta.language !== language) throw new Error('메타데이터 불일치');
          const missing = requiredFiles(language, meta, this.platform).filter(file => !isFile(path.join(folder, file)));
          items.push({ ...meta, root: folder, healthy: missing.length === 0, problems: missing.map(file => `${file} 없음`) });
        } catch (error) {
          items.push({ id: name, language, root: folder, healthy: false, problems: [error.message] });
        }
      }
    }
    return items.sort((a, b) => a.language.localeCompare(b.language) || compareVersions(b.version, a.version));
  }
  async get(id) { return (await this.list()).find(item => item.id === id) || null; }

  async activeMap() {
    try { return JSON.parse(await fs.readFile(this.dir('active.json'), 'utf8')); } catch { return {}; }
  }
  async setActive(language, id) {
    if (!LANGUAGE_INFO[language]) throw new Error('지원하지 않는 언어입니다.');
    if (id !== null) {
      const item = await this.get(id);
      if (!item || item.language !== language || !item.healthy) throw new Error('사용할 수 있는 툴체인이 아닙니다.');
    }
    const map = await this.activeMap();
    if (id === null) delete map[language]; else map[language] = id;
    await writeAtomic(this.dir('active.json'), JSON.stringify(map, null, 2));
    return map;
  }
  /** The toolchain ClassTime runs for a language: the chosen one, else the newest healthy one. */
  async active(language) {
    const list = (await this.list()).filter(item => item.language === language && item.healthy);
    const chosen = (await this.activeMap())[language];
    return list.find(item => item.id === chosen) || list[0] || null;
  }

  /**
   * Move a verified staging folder into the store. The id carries a content fingerprint so
   * two different builds of the "same" version never collide.
   */
  async commit(stagingDir, meta) {
    this.inside(stagingDir, this.dir('staging'));
    const fingerprint = createHash('sha256').update(JSON.stringify(meta.source)).update(meta.version).digest('hex').slice(0, 8);
    const id = `${meta.base}-${fingerprint}`;
    if (!validId(id)) throw new Error('툴체인 ID 오류');
    const destination = this.dir(meta.language, id);
    if (fsSync.existsSync(destination)) {
      const existing = await this.get(id);
      if (existing?.healthy) { await fs.rm(stagingDir, { recursive: true, force: true }); return existing; }
      await this.removeFolder(destination); // a broken copy of the same build is replaced
    }
    const record = { schemaVersion: 1, id, language: meta.language, version: meta.version, vendor: meta.vendor || null,
      source: meta.source, features: meta.features || {}, files: meta.files, bytes: meta.bytes, installedAt: new Date().toISOString(), smoke: meta.smoke || null };
    await fs.writeFile(path.join(stagingDir, META), JSON.stringify(record, null, 2), { flag: 'wx' });
    await fs.writeFile(path.join(stagingDir, READY), id, { flag: 'wx' });
    await fs.rename(stagingDir, destination);
    let protectedFolder = false;
    try { protectedFolder = await this.protector.protect(destination); } catch { /* best effort: reported via `protected` */ }
    return { ...record, root: destination, healthy: true, problems: [], protected: protectedFolder };
  }

  async removeFolder(folder) {
    this.inside(folder);
    try { await this.protector.unprotect(folder); } catch {}
    await fs.rm(folder, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
  }
  async remove(id) {
    if (!validId(id)) throw new Error('툴체인 ID 오류');
    const item = await this.get(id);
    if (!item) throw new Error('설치된 툴체인이 없습니다.');
    await this.removeFolder(item.root);
    const map = await this.activeMap();
    if (map[item.language] === id) await this.setActive(item.language, null);
    return item;
  }

  /** Cross-process lock (Student and Editor share the store). */
  async lock(name) {
    const file = this.dir('locks', `${name}.lock`);
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const handle = await fs.open(file, 'wx'); await handle.writeFile(String(process.pid)); await handle.close();
        return async () => { await fs.rm(file, { force: true }); };
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        const stat = await fs.stat(file).catch(() => null);
        if (stat && Date.now() - stat.mtimeMs > LOCK_STALE_MS) { await fs.rm(file, { force: true }); continue; }
        throw new Error('다른 ClassTime 창에서 같은 실행 환경을 설치하고 있습니다. 잠시 후 다시 시도하세요.');
      }
    }
    throw new Error('설치 잠금을 얻지 못했습니다.');
  }
}

module.exports = { ToolchainStore, createProtector, META, READY };
