'use strict';
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { createHash } = require('node:crypto');
const { LspJsonRpc } = require('./lsp-jsonrpc.cjs');
const { validSourcePath } = require('./workspace.cjs');

function locateJdtls(home) {
  try {
    const launchers = fsSync.readdirSync(path.join(home, 'plugins'))
      .filter(n => /^org\.eclipse\.equinox\.launcher_[\w.\-]+\.jar$/.test(n)).sort();
    const conf = { win32: 'config_win', linux: 'config_linux', darwin: 'config_mac' }[process.platform];
    if (!launchers.length || !conf || !fsSync.existsSync(path.join(home, conf))) return null;
    return { home, launcher: path.join(home, 'plugins', launchers.at(-1)), config: path.join(home, conf) };
  } catch (_) { return null; }
}
function validJava25(binary) {
  try {
    const run = spawnSync(binary, ['-version'], { encoding: 'utf8', windowsHide: true, timeout: 3500 });
    const out = `${run.stdout || ''}\n${run.stderr || ''}`;
    const match = out.match(/(?:openjdk|java) version\s+"(\d+)/i);
    return run.status === 0 && match && Number(match[1]) >= 25;
  } catch (_) { return false; }
}
function selectJdtJava({ packaged = false, resourcePath = '', projectPath = '' } = {}) {
  const ext = process.platform === 'win32' ? '.exe' : '';
  const candidates = [process.env.CLASSTIME_JDTLS_JAVA];
  if (packaged) candidates.push(path.join(resourcePath, 'jdk', 'bin', `java${ext}`));
  else if (projectPath) candidates.push(path.join(projectPath, 'vendor', 'jdk', 'bin', `java${ext}`));
  if (process.env.JAVA_HOME) candidates.push(path.join(process.env.JAVA_HOME, 'bin', `java${ext}`));
  candidates.push('java');
  return candidates.find(candidate => candidate && validJava25(candidate)) || null;
}
function jdtlsConfigPath({ packaged = false, resourcePath = '', projectPath = '' } = {}) {
  const home = process.env.CLASSTIME_JDTLS_HOME ||
    (packaged ? path.join(resourcePath, 'jdtls') : path.join(projectPath, 'vendor', 'jdtls'));
  return locateJdtls(home);
}
const SOURCE_ROOTS = ['sources/main', 'sources/swap'];
const JAVA_SETTINGS = {
  java: {
    import: { maven: { enabled: false }, gradle: { enabled: false } },
    configuration: { updateBuildConfiguration: 'disabled' },
    project: { sourcePaths: SOURCE_ROOTS },
    edit: { validateAllOpenBuffersOnChanges: true },
    autobuild: { enabled: true },
    maxConcurrentBuilds: 1
  }
};

const JAVA_IDENTIFIER = String.raw`[\p{ID_Start}\p{Sc}_$][\p{ID_Continue}\p{Sc}_$]*`;
const JAVA_PACKAGE = new RegExp(`\\bpackage\\s+(${JAVA_IDENTIFIER}(?:\\s*\\.\\s*${JAVA_IDENTIFIER})*)\\s*;`, 'u');
function packageDirectory(content) {
  const code = content.replace(/\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\r\n]*|"""[\s\S]*?(?:"""|$)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, ' ');
  return JAVA_PACKAGE.exec(code)?.[1].replace(/\s+/g, '').replaceAll('.', '/') || '';
}
function sourceLayout(files, base, previous) {
  const paths = new Set(), locations = new Set(), sourcePaths = new Set(SOURCE_ROOTS);
  const documents = files.map(({ path: name, content }) => {
    if (!validSourcePath(name) || !name.endsWith('.java') || paths.has(name.toLowerCase())
      || typeof content !== 'string' || content.length > 150000) throw new Error('Java 소스 파일 형식 오류');
    paths.add(name.toLowerCase());
    // javac accepts a source submitted outside its package directory. Eclipse expects a package-aligned source root.
    const old = previous?.get(name);
    const directory = old?.content === content ? old.directory : packageDirectory(content);
    const filename = path.posix.basename(name);
    const relative = directory && validSourcePath(directory) ? directory + '/' + filename : filename;
    let root = base;
    for (let index = 2; locations.has((root + '/' + relative).toLowerCase()); index++) root = base + '-' + index;
    const location = root + '/' + relative;
    locations.add(location.toLowerCase());
    sourcePaths.add(root);
    return { name, content, directory, location };
  });
  return { documents, sourcePaths: [...sourcePaths] };
}

// One isolated Java project per active ClassTime workbench.
class JavaLanguageServer extends EventEmitter {
  constructor({ userData, packaged = false, resourcePath = '', projectPath = '' }) {
    super();
    this.userData = userData;
    this.packaged = packaged;
    this.resourcePath = resourcePath;
    this.projectPath = projectPath;
    this.rpc = null;
    this.process = null;
    this.starting = null;
    this.ready = false;
    this.documentVersion = 0;
    this.project = null;
    this.sourceRoot = null;
    this.documents = new Map();
    this.queue = Promise.resolve();
    this.sourceCacheReady = false;
    this.lastError = '';
    this.settings = structuredClone(JAVA_SETTINGS);
    this.libraryFiles = new Set();
    this.workspace = path.join(userData, 'jdtls', 'student-project');
    this.configuration = jdtlsConfigPath(this);
    this.java = this.configuration ? selectJdtJava(this) : null;
  }
  status() {
    const config = this.configuration;
    const java = this.java;
    return { ready: this.ready, available: !!(config && java),
      reason: this.ready ? 'JDT LS 연결됨' : !config ? 'JDT LS 파일이 설치되지 않았습니다.'
        : !java ? 'JDT LS 실행에 필요한 JDK 25 이상을 찾지 못했습니다.'
          : (this.lastError || '언어 서버 준비 가능') };
  }
  async ensureStarted(layout = sourceLayout([])) {
    if (this.ready) return this.status();
    if (this.starting) return this.starting;
    const config = this.configuration;
    const java = this.java;
    if (!config || !java) return this.status();
    this.starting = this._start(config, java, layout).then(() => this.status()).catch(error => {
      this.lastError = `언어 서버 시작 실패: ${error.message}`;
      this.emit('status', this.status());
      this.stop();
      return this.status();
    }).finally(() => { this.starting = null; });
    return this.starting;
  }
  async prepareSourceCache({ documents, sourcePaths }) {
    if (this.sourceCacheReady) return;
    // JDT LS only registers source folders that exist when the project is imported.
    // Never delete/recreate the registered source roots after initialization.
    await fs.rm(path.join(this.workspace, 'sources'), { recursive: true, force: true });
    for (const root of sourcePaths) await fs.mkdir(path.join(this.workspace, root), { recursive: true });
    for (const doc of documents) {
      const target = path.join(this.workspace, doc.location);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, doc.content, 'utf8');
    }
    this.settings = { java: { ...JAVA_SETTINGS.java, project: {
      sourcePaths, referencedLibraries: [...this.libraryFiles].map(filename => 'lib/' + filename)
    } } };
    this.sourceCacheReady = true;
  }
  async _start(config, java, layout) {
    await this.prepareSourceCache(layout);
    // Use a fresh Eclipse metadata directory for the corrected source-root layout.
    // The previous analysis cache may contain a classpath rooted at the workspace.
    const metadata = path.join(this.userData, 'jdtls', 'metadata-source-roots-v2');
    await fs.mkdir(metadata, { recursive: true });
    const env = { ...process.env };
    delete env.JAVA_TOOL_OPTIONS; delete env.JDK_JAVA_OPTIONS; delete env._JAVA_OPTIONS;
    // No JDT LS network connection is needed by ClassTime. Imported Maven/Gradle
    // projects are disabled; never fetch a language server during app runtime.
    const args = [
      '-Declipse.application=org.eclipse.jdt.ls.core.id1',
      '-Dosgi.bundles.defaultStartLevel=4',
      '-Declipse.product=org.eclipse.jdt.ls.core.product',
      '-Dfile.encoding=UTF-8', '-Xmx768m', '--add-modules=ALL-SYSTEM',
      '--add-opens=java.base/java.util=ALL-UNNAMED',
      '--add-opens=java.base/java.lang=ALL-UNNAMED',
      '-jar', config.launcher, '-configuration', config.config, '-data', metadata
    ];
    const cp = spawn(java, args, { cwd: config.home, env, shell: false, windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'] });
    this.process = cp;
    let errorLog = '';
    cp.stderr.on('data', bytes => { errorLog = (errorLog + bytes.toString('utf8')).slice(-4096); });
    const rpc = new LspJsonRpc(cp.stdin, cp.stdout);
    this.rpc = rpc;
    cp.on('error', error => rpc.close(error));
    cp.on('exit', () => rpc.close(new Error(errorLog || 'JDT LS 프로세스 종료')));
    rpc.on('request', message => {
      try {
        if (message.method === 'workspace/configuration') {
          const result = (message.params?.items || []).map(item => {
            const value = String(item.section || '').split('.').filter(Boolean).reduce((current, key) => current?.[key], this.settings);
            return value === undefined ? null : value;
          });
          rpc.respond(message.id, result);
        } else if (message.method === 'window/workDoneProgress/create'
          || message.method === 'client/registerCapability'
          || message.method === 'client/unregisterCapability') rpc.respond(message.id, null);
        else if (message.method === 'workspace/applyEdit') rpc.respond(message.id, { applied: false });
        else rpc.respond(message.id, null);
      } catch (_) { /* Process may have exited. */ }
    });
    rpc.on('notification', message => {
      if (message.method !== 'textDocument/publishDiagnostics' || rpc !== this.rpc) return;
      const document = [...this.documents.values()].find(item => item.uri === message.params?.uri);
      if (document && (message.params.version == null || message.params.version === document.version)) {
        this.emit('diagnostics', { ...message.params, project: this.project, path: document.name });
      }
    });
    rpc.on('closed', error => {
      this.ready = false;
      this.project = null;
      this.documents.clear();
      this.sourceCacheReady = false;
      if (this.rpc === rpc) this.rpc = null;
      this.lastError = error.message;
      this.emit('status', this.status());
    });
    const initialized = await rpc.request('initialize', {
      processId: process.pid, clientInfo: { name: 'ClassTime', version: '0.1' },
      rootUri: pathToFileURL(this.workspace).href,
      workspaceFolders: [{ uri: pathToFileURL(this.workspace).href, name: 'ClassTime Practice' }],
      capabilities: { workspace: { configuration: true, workspaceFolders: true },
        textDocument: { synchronization: { didSave: true },
          completion: { completionItem: { snippetSupport: true, documentationFormat: ['markdown', 'plaintext'] } },
          publishDiagnostics: { relatedInformation: true } } },
      initializationOptions: { bundles: [], settings: this.settings,
        triggerFiles: layout.documents.map(doc => pathToFileURL(path.join(this.workspace, doc.location)).href),
        extendedClientCapabilities: { classFileContentsSupport: true } },
      trace: 'off'
    }, 30000);
    if (!initialized) throw new Error('초기화 응답이 비어 있습니다.');
    rpc.notify('initialized', {});
    rpc.notify('workspace/didChangeConfiguration', { settings: this.settings });
    this.ready = true;
    this.lastError = '';
    this.emit('status', this.status());
  }
  enqueue(work) {
    const result = this.queue.then(work);
    this.queue = result.catch(() => {});
    return result;
  }
  open({ project, files, libraries } = {}) {
    return this.enqueue(async () => {
      if (typeof project !== 'string' || !project || project.length > 100 || !Array.isArray(files) || files.length > 100)
        throw new Error('Java 프로젝트 형식 오류');
      const sameProject = project === this.project;
      // JDT diagnostics may omit a document version. Switch roots so the previous problem's URIs stay distinct.
      const root = sameProject ? this.sourceRoot : SOURCE_ROOTS.find(candidate => candidate !== this.sourceRoot);
      const layout = sourceLayout(files, root, sameProject ? this.documents : null);
      const status = await this.ensureStarted(layout);
      if (!status.ready) return status;
      if (libraries !== undefined) await this.writeLibraries(libraries);
      await this.syncSources(project, layout);
      this.sourceRoot = root;
      return this.status();
    });
  }
  async syncSources(project, { documents, sourcePaths }) {
    const rpc = this.rpc, previous = this.documents, sameProject = project === this.project;
    const cache = path.join(this.workspace, 'sources');
    // prepareSourceCache ran before JDT LS initialization; keep both roots stable.
    if (!this.sourceCacheReady) throw new Error('Java 분석용 소스 폴더가 준비되지 않았습니다.');
    const referencedLibraries = [...this.libraryFiles].map(filename => 'lib/' + filename);
    const projectSettings = { sourcePaths, referencedLibraries };
    const next = new Map(), retained = new Set();
    for (const doc of documents) {
      const old = sameProject ? previous.get(doc.name) : null;
      if (old?.location === doc.location) retained.add(old);
      const target = path.join(this.workspace, doc.location);
      next.set(doc.name, { ...doc, target, uri: pathToFileURL(target).href,
        version: retained.has(old) && old.content === doc.content ? old.version : ++this.documentVersion });
    }
    const changes = [], obsoleteRoots = new Set();
    const written = new Set([...next.values()].map(doc => doc.target.toLowerCase()));
    for (const old of previous.values()) {
      if (!retained.has(old)) rpc.notify('textDocument/didClose', { textDocument: { uri: old.uri } });
      if (!written.has(old.target.toLowerCase())) {
        const root = old.location.split('/')[1];
        if (sourcePaths.includes('sources/' + root)) await fs.rm(old.target, { force: true });
        else obsoleteRoots.add(root);
        changes.push({ uri: old.uri, type: 3 });
      }
    }
    for (const root of obsoleteRoots) await fs.rm(path.join(cache, root), { recursive: true, force: true });
    for (const doc of next.values()) {
      const old = previous.get(doc.name);
      if (retained.has(old) && old.content === doc.content) continue;
      await fs.mkdir(path.dirname(doc.target), { recursive: true });
      await fs.writeFile(doc.target, doc.content, 'utf8');
      changes.push({ uri: doc.uri, type: retained.has(old) ? 2 : 1 });
    }
    if (this.rpc !== rpc) throw new Error('Java 언어 서버 연결이 종료됐습니다.');
    if (JSON.stringify(projectSettings) !== JSON.stringify(this.settings.java.project)) {
      this.settings = { java: { ...JAVA_SETTINGS.java, project: projectSettings } };
      rpc.notify('workspace/didChangeConfiguration', { settings: this.settings });
    }
    this.project = project;
    this.documents = next;
    if (changes.length) rpc.notify('workspace/didChangeWatchedFiles', { changes });
    for (const doc of next.values()) {
      const old = previous.get(doc.name);
      if (retained.has(old)) {
        if (old.version !== doc.version) rpc.notify('textDocument/didChange', { textDocument: { uri: doc.uri, version: doc.version },
          contentChanges: [{ text: doc.content }] });
      } else {
        rpc.notify('textDocument/didOpen', { textDocument: { uri: doc.uri, languageId: 'java', version: doc.version, text: doc.content } });
      }
    }
  }
  async writeLibraries(libraries) {
    if (!Array.isArray(libraries) || libraries.length > 30) throw new Error('Java 라이브러리 목록 오류');
    const directory = path.join(this.workspace, 'lib');
    await fs.mkdir(directory, { recursive: true });
    const next = new Set(), referenced = [];
    for (const library of libraries) {
      if (!library || typeof library.id !== 'string' || !/^[\w-]{1,100}$/.test(library.id)
        || typeof library.name !== 'string' || !/\.jar$/i.test(library.name)
        || typeof library.data !== 'string' || library.data.length > 7_000_000) throw new Error('Java JAR 참조 형식 오류');
      const bytes = Buffer.from(library.data, 'base64');
      if (bytes.toString('base64') !== library.data || bytes.length < 4 || bytes.readUInt32LE(0) !== 0x04034b50
        || (library.sha256 && createHash('sha256').update(bytes).digest('hex') !== library.sha256)) {
        throw new Error(`JAR 파일이 올바르지 않습니다: ${library.name}`);
      }
      const filename = `${createHash('sha256').update(bytes).digest('hex')}.jar`;
      const target = path.join(directory, filename);
      if (!next.has(filename)) {
        try { await fs.access(target); }
        catch { await fs.writeFile(target, bytes, { flag: 'wx' }).catch(error => { if (error.code !== 'EEXIST') throw error; }); }
        next.add(filename);
        referenced.push(`lib/${filename}`);
      }
    }
    for (const old of this.libraryFiles) if (!next.has(old)) await fs.rm(path.join(directory, old), { force: true });
    this.libraryFiles = next;
    return referenced;
  }
  requestDocument({ project, path: name, text }) {
    return this.enqueue(async () => {
      if (!this.ready || project !== this.project || !this.documents.has(name)) return null;
      if (this.documents.get(name).content !== text) {
        const files = [...this.documents.values()].map(doc => ({ path: doc.name, content: doc.name === name ? text : doc.content }));
        await this.syncSources(project, sourceLayout(files, this.sourceRoot, this.documents));
      }
      return this.documents.get(name);
    });
  }
  async complete({ line, character, ...source } = {}) {
    if (!Number.isInteger(line) || line < 0 || !Number.isInteger(character) || character < 0) return [];
    const doc = await this.requestDocument(source), rpc = this.rpc;
    if (!doc || !rpc || this.project !== source.project) return [];
    const result = await rpc.request('textDocument/completion', {
      textDocument: { uri: doc.uri }, position: { line, character }, context: { triggerKind: 1 }
    }, 9000);
    if (rpc !== this.rpc || this.project !== source.project || doc.version !== this.documents.get(doc.name)?.version) return [];
    return Array.isArray(result) ? result.slice(0, 150) : (result?.items || []).slice(0, 150);
  }
  async definition({ line, character, ...source } = {}) {
    if (!Number.isInteger(line) || line < 0 || !Number.isInteger(character) || character < 0) return null;
    const doc = await this.requestDocument(source), rpc = this.rpc;
    if (!doc || !rpc || this.project !== source.project) return null;
    const current = () => rpc === this.rpc && this.project === source.project && doc.version === this.documents.get(doc.name)?.version;
    const result = await rpc.request('textDocument/definition', {
      textDocument: { uri: doc.uri }, position: { line, character }
    }, 9000);
    if (!current()) return null;
    for (const location of Array.isArray(result) ? result : result ? [result] : []) {
      const uri = location.targetUri || location.uri;
      const range = location.targetSelectionRange || location.range;
      if (typeof uri !== 'string' || !range) continue;
      const local = [...this.documents.values()].find(item => item.uri === uri);
      if (local) return { path: local.name, range };
      if (!uri.startsWith('jdt://contents/')) continue;
      const content = await rpc.request('java/classFileContents', { uri }, 9000);
      if (typeof content !== 'string' || !content.trim() || content.length > 1_000_000) continue;
      if (!current()) return null;
      const name = decodeURIComponent(new URL(uri).pathname.split('/').at(-1)).replace(/\.class$/, '.java');
      return { id: uri, name, content, range };
    }
    return null;
  }
  closeDocument({ project } = {}) {
    return this.enqueue(async () => {
      if (this.ready && this.project === project) await this.syncSources(null, sourceLayout([]));
    });
  }
  stop() {
    try { this.rpc?.close(new Error('언어 서버 중지')); } catch (_) {}
    try { this.process?.kill(); } catch (_) {}
    this.process = null;
    this.rpc = null;
    this.ready = false;
    this.project = null;
    this.documents.clear();
    this.sourceCacheReady = false;
  }
}
module.exports = { JavaLanguageServer, locateJdtls, selectJdtJava, jdtlsConfigPath };
