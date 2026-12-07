'use strict';
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const readline = require('node:readline');

// A warm Roslyn helper answers in well under a second. The first answer after the helper starts
// also pays for .NET start-up, JIT and loading every reference assembly, which can take several
// seconds on a cold or slow machine, so it gets a longer budget.
const WARM_REQUEST_TIMEOUT_MS = 5000;
const COLD_REQUEST_TIMEOUT_MS = 30000;

const hash = value => createHash('sha256').update(value).digest('hex');
const safePackageId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(value);
const safePackageVersion = value => typeof value === 'string' && /^\d+(?:\.\d+){1,3}(?:[-+][0-9A-Za-z.-]+)?$/.test(value);

function runCommand(binary, args, { cwd, timeout = 120000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { cwd, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '', settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      if (error) reject(error); else resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(new Error(`${path.basename(binary)} 실행 시간 제한 초과`));
    }, timeout);
    child.stdout.on('data', data => { stdout = (stdout + data.toString('utf8')).slice(-16000); });
    child.stderr.on('data', data => { stderr = (stderr + data.toString('utf8')).slice(-16000); });
    child.on('error', error => finish(error));
    child.on('close', (code, signal) => {
      if (code !== 0) finish(new Error(`${path.basename(binary)} 실패 (${code ?? signal}): ${(stderr || stdout).trim().slice(-4000)}`));
      else finish(null, { stdout, stderr });
    });
  });
}

class CSharpCompletionServer {
  constructor({ userData, getToolchains }) {
    this.userData = userData;
    this.getToolchains = getToolchains;
    this.root = path.join(userData, 'csharp-completion');
    this.references = [];
    this.useRuntimeReferences = true;
    this.referenceWarning = '';
    this.dotnet = null;
    this.helper = null;
    this.helperBuild = null;
    this.helperBuildKey = null;
    this.sdkFramework = null;
    this.sdkFrameworkDotnet = null;
    this.openQueue = Promise.resolve();
    this.process = null;
    this.lines = null;
    this.nextRequestId = 0;
    this.pending = new Map();
    this.stderr = '';
    this.warm = false;
  }
  resolveDotnet() {
    const root = this.getToolchains()?.csharp;
    const candidate = root && path.join(root, process.platform === 'win32' ? 'dotnet.exe' : 'dotnet');
    if (candidate && fsSync.existsSync(candidate)) return candidate;
    return 'dotnet';
  }
  async getSdkFramework(dotnet) {
    if (this.sdkFramework && this.sdkFrameworkDotnet === dotnet) return this.sdkFramework;
    const { stdout } = await runCommand(dotnet, ['--version']);
    const major = Number(/^(\d+)\./.exec(stdout.trim())?.[1]);
    if (!Number.isInteger(major) || major < 8) throw new Error('.NET SDK 8 이상이 필요합니다.');
    this.sdkFramework = `net${major}.0`;
    this.sdkFrameworkDotnet = dotnet;
    return this.sdkFramework;
  }
  async ensureHelper(dotnet, sdkFramework) {
    const key = `${dotnet}:${sdkFramework}`;
    if (this.helperBuildKey === key && this.helperBuild) return this.helperBuild;
    this.helperBuildKey = key;
    this.helperBuild = (async () => {
      const source = path.join(__dirname, 'csharp-completion-helper');
      const target = path.join(this.root, 'helper', sdkFramework);
      await fs.mkdir(target, { recursive: true });
      for (const filename of ['ClassTime.CSharpCompletion.csproj', 'Program.cs']) {
        await fs.copyFile(path.join(source, filename), path.join(target, filename));
      }
      const project = path.join(target, 'ClassTime.CSharpCompletion.csproj');
      await runCommand(dotnet, ['restore', project, '--nologo', '--verbosity', 'quiet', '--ignore-failed-sources',
        `-p:TargetFramework=${sdkFramework}`], { cwd: target });
      await runCommand(dotnet, ['build', project, '--configuration', 'Release', '--nologo', '--verbosity', 'quiet',
        '--no-restore', `-p:TargetFramework=${sdkFramework}`], { cwd: target });
      this.helper = path.join(target, 'bin', 'Release', sdkFramework, 'ClassTime.CSharpCompletion.dll');
      if (!fsSync.existsSync(this.helper)) throw new Error('C# 자동완성 도구가 생성되지 않았습니다.');
    })().catch(error => { this.helperBuild = null; throw error; });
    return this.helperBuild;
  }
  async resolvePackages(packages, dotnet, targetFramework) {
    if (!Array.isArray(packages) || packages.length > 30
      || packages.some(pkg => !safePackageId(pkg?.id) || !safePackageVersion(pkg?.version))) {
      throw new Error('NuGet 패키지 참조 형식 오류');
    }
    if (!packages.length) return [];
    const key = hash(JSON.stringify([targetFramework, packages.map(pkg => [pkg.id.toLowerCase(), pkg.version]).sort()]));
    const directory = path.join(this.root, 'packages', key);
    const project = path.join(directory, 'ClassTime.Packages.csproj');
    const assetsFile = path.join(directory, 'obj', 'project.assets.json');
    await fs.mkdir(directory, { recursive: true });
    if (!fsSync.existsSync(assetsFile)) {
      const refs = packages.map(pkg => `    <PackageReference Include="${pkg.id}" Version="${pkg.version}" />`).join('\n');
      await fs.writeFile(project, `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup><TargetFramework>${targetFramework}</TargetFramework><RestoreProjectStyle>PackageReference</RestoreProjectStyle></PropertyGroup>
  <ItemGroup>
${refs}
  </ItemGroup>
</Project>
`, 'utf8');
      await runCommand(dotnet, ['restore', project, '--nologo', '--verbosity', 'quiet', '--ignore-failed-sources'], { cwd: directory });
    }
    const assets = JSON.parse(await fs.readFile(assetsFile, 'utf8'));
    const targetKey = Object.keys(assets.targets || {}).find(name => name === targetFramework || name.startsWith(`${targetFramework}-`));
    if (!targetKey) throw new Error(`복원된 NuGet 참조에서 ${targetFramework} 대상 자산을 찾지 못했습니다.`);
    const packageFolders = Object.keys(assets.packageFolders || {});
    const references = [];
    for (const [identity, library] of Object.entries(assets.targets[targetKey])) {
      if (library.type !== 'package') continue;
      const [id, version] = identity.split('/');
      for (const relative of Object.keys(library.compile || {})) {
        if (!relative.toLowerCase().endsWith('.dll') || relative === '_._') continue;
        for (const folder of packageFolders) {
          const packageRoot = path.resolve(folder, id.toLowerCase(), version);
          const file = path.resolve(packageRoot, relative);
          if (file.startsWith(packageRoot + path.sep) && fsSync.existsSync(file)) { references.push(file); break; }
        }
      }
    }
    return references;
  }
  open(context = {}) {
    const pending = this.openQueue.then(() => this.openContext(context));
    this.openQueue = pending.catch(() => {});
    return pending;
  }
  async openContext(context = {}) {
    const dotnet = this.resolveDotnet();
    this.dotnet = dotnet;
    if (context.libraries === undefined && context.nugetPackages === undefined) {
      if (!this.process || this.process.exitCode !== null) throw new Error('C# 자동완성 참조가 아직 설정되지 않았습니다.');
      return { ready: true, referenceCount: this.references.length, warning: this.referenceWarning };
    }
    const libraries = context.libraries ?? [], nugetPackages = context.nugetPackages ?? [];
    await fs.mkdir(path.join(this.root, 'references'), { recursive: true });
    const references = [];
    if (!Array.isArray(libraries) || libraries.length > 30) throw new Error('C# DLL 참조 목록 오류');
    for (const library of libraries) {
      if (!library || typeof library.name !== 'string' || !/\.dll$/i.test(library.name)
        || typeof library.data !== 'string' || library.data.length > 7_000_000) throw new Error('C# DLL 참조 형식 오류');
      const bytes = Buffer.from(library.data, 'base64');
      if (bytes.toString('base64') !== library.data || bytes.length < 64 || bytes.readUInt16LE(0) !== 0x5a4d
        || (library.sha256 && hash(bytes) !== library.sha256)) throw new Error(`DLL 파일이 올바르지 않습니다: ${library.name}`);
      const filename = `${hash(bytes)}.dll`, target = path.join(this.root, 'references', filename);
      try { await fs.access(target); }
      catch { await fs.writeFile(target, bytes, { flag: 'wx' }).catch(error => { if (error.code !== 'EEXIST') throw error; }); }
      references.push(target);
    }
    const sdkFramework = await this.getSdkFramework(dotnet);
    const frameworkMap = { 'v4.7.2': 'net472', 'v4.8': 'net48', 'v4.8.1': 'net481' };
    const targetFramework = frameworkMap[context.targetFramework] || context.targetFramework || sdkFramework;
    if (!/^net(?:\d+\.\d+|\d{2,3})$/.test(targetFramework)) throw new Error('C# 자동완성 대상 프레임워크 형식 오류');
    const legacyFramework = Object.keys(frameworkMap).find(key => frameworkMap[key] === targetFramework);
    const frameworkReferences = legacyFramework ? frameworkReferenceFiles(legacyFramework) : [];
    references.unshift(...frameworkReferences);
    references.push(...await this.resolvePackages(nugetPackages, dotnet, targetFramework));
    await this.ensureHelper(dotnet, sdkFramework);
    this.references = [...new Set(references)];
    this.useRuntimeReferences = frameworkReferences.length === 0;
    this.referenceWarning = legacyFramework && !frameworkReferences.length
      ? `${legacyFramework} 대상 팩을 찾지 못했습니다. Visual Studio에서 해당 .NET Framework 개발자 팩을 설치하세요.` : '';
    await this.startHelper();
    return { ready: true, referenceCount: this.references.length, warning: this.referenceWarning };
  }
  async startHelper() {
    if (this.process && this.process.exitCode === null) return;
    const child = spawn(this.dotnet, [this.helper], { cwd: this.root, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'] });
    this.process = child;
    this.warm = false;
    this.lines = readline.createInterface({ input: child.stdout });
    this.lines.on('line', line => {
      let result;
      try { result = JSON.parse(line); } catch { return; }
      const pending = this.pending.get(result.id);
      if (!pending) return;
      clearTimeout(pending.timer); this.pending.delete(result.id);
      this.warm = true;
      if (result.error) pending.reject(new Error(result.error));
      else pending.resolve(pending.operation === 'definition' ? result.definition ?? null : result.items || []);
    });
    child.stderr.on('data', data => { this.stderr = (this.stderr + data.toString('utf8')).slice(-4000); });
    child.on('error', error => this.failPending(error));
    child.on('close', code => {
      if (this.process === child) this.process = null;
      this.failPending(new Error(`C# 자동완성 도구가 종료되었습니다 (${code ?? 'unknown'}): ${this.stderr}`));
    });
  }
  failPending(error) {
    for (const request of this.pending.values()) { clearTimeout(request.timer); request.reject(error); }
    this.pending.clear();
  }
  requestTimeoutMs() { return this.warm ? WARM_REQUEST_TIMEOUT_MS : COLD_REQUEST_TIMEOUT_MS; }
  complete(data) { return this.request(data, 'completion'); }
  definition(data) { return this.request(data, 'definition'); }
  async request({ source, offset, prefix = '', sources = [] } = {}, operation) {
    if (!this.process || this.process.exitCode !== null) throw new Error('C# 자동완성 서비스가 준비되지 않았습니다.');
    if (typeof source !== 'string' || source.length > 150000 || !Number.isInteger(offset) || offset < 0 || offset > source.length
      || typeof prefix !== 'string' || prefix.length > 200 || !Array.isArray(sources) || sources.length > 100
      || sources.some(item => typeof item !== 'string' || item.length > 150000)
      || sources.reduce((length, item) => length + item.length, 0) > 1_000_000) throw new Error('C# 분석 요청 형식 오류');
    const id = ++this.nextRequestId;
    const result = new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('C# 자동완성 응답 시간 제한 초과')); }, this.requestTimeoutMs());
      this.pending.set(id, { resolve, reject, timer, operation });
    });
    this.process.stdin.write(`${JSON.stringify({ id, source, offset, prefix, references: this.references, useRuntimeReferences: this.useRuntimeReferences, operation, sources })}\n`);
    return result;
  }
  close() {
    this.failPending(new Error('C# 자동완성 서비스가 닫혔습니다.'));
    this.lines?.close();
    this.process?.kill();
    this.process = null;
    this.references = [];
  }
}

// Use the same installed targeting pack as Visual Studio, not .NET Core runtime DLLs.
function frameworkReferenceFiles(framework, env = process.env) {
  if (!['v4.7.2', 'v4.8', 'v4.8.1'].includes(framework)) return [];
  const root = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const directory = path.join(root, 'Reference Assemblies', 'Microsoft', 'Framework', '.NETFramework', framework);
  try {
    if (!fsSync.existsSync(path.join(directory, 'mscorlib.dll'))) return [];
    const names = fsSync.readdirSync(directory, { withFileTypes: true });
    return names.filter(item => item.isFile() && /\.dll$/i.test(item.name)).map(item => path.join(directory, item.name));
  } catch (_) { return []; }
}

module.exports = { CSharpCompletionServer, WARM_REQUEST_TIMEOUT_MS, COLD_REQUEST_TIMEOUT_MS, safePackageId, safePackageVersion, frameworkReferenceFiles };
