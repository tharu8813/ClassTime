'use strict';
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { LspJsonRpc } = require('./lsp-jsonrpc.cjs');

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
function selectJdtJava({ packaged = false, resourcePath = '' } = {}) {
  const ext = process.platform === 'win32' ? '.exe' : '';
  const candidates = [process.env.CLASSTIME_JDTLS_JAVA];
  if (packaged) candidates.push(path.join(resourcePath, 'jdk', 'bin', `java${ext}`));
  if (process.env.JAVA_HOME) candidates.push(path.join(process.env.JAVA_HOME, 'bin', `java${ext}`));
  candidates.push('java');
  return candidates.find(candidate => candidate && validJava25(candidate)) || null;
}
function jdtlsConfigPath({ packaged = false, resourcePath = '', projectPath = '' } = {}) {
  const home = process.env.CLASSTIME_JDTLS_HOME ||
    (packaged ? path.join(resourcePath, 'jdtls') : path.join(projectPath, 'vendor', 'jdtls'));
  return locateJdtls(home);
}
const JAVA_SETTINGS = {
  java: {
    import: { maven: { enabled: false }, gradle: { enabled: false } },
    configuration: { updateBuildConfiguration: 'disabled' },
    autobuild: { enabled: true },
    maxConcurrentBuilds: 1
  }
};

// One isolated workspace and one document (Main.java) per ClassTime app window.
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
    this.documentOpen = false;
    this.documentText = '';
    this.documentVersion = 0;
    this.sessionEpoch = 0;
    this.lastError = '';
    this.workspace = path.join(userData, 'jdtls', 'student-project');
    this.uri = pathToFileURL(path.join(this.workspace, 'Main.java')).href;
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
  async ensureStarted() {
    if (this.ready) return this.status();
    if (this.starting) return this.starting;
    const config = this.configuration;
    const java = this.java;
    if (!config || !java) return this.status();
    this.starting = this._start(config, java).then(() => this.status()).catch(error => {
      this.lastError = `언어 서버 시작 실패: ${error.message}`;
      this.emit('status', this.status());
      this.stop();
      return this.status();
    }).finally(() => { this.starting = null; });
    return this.starting;
  }
  async _start(config, java) {
    await fs.mkdir(this.workspace, { recursive: true });
    const metadata = path.join(this.userData, 'jdtls', 'metadata');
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
          const result = (message.params?.items || []).map(item => item.section === 'java' ? JAVA_SETTINGS.java : JAVA_SETTINGS);
          rpc.respond(message.id, result);
        } else if (message.method === 'window/workDoneProgress/create'
          || message.method === 'client/registerCapability'
          || message.method === 'client/unregisterCapability') rpc.respond(message.id, null);
        else if (message.method === 'workspace/applyEdit') rpc.respond(message.id, { applied: false });
        else rpc.respond(message.id, null);
      } catch (_) { /* Process may have exited. */ }
    });
    rpc.on('notification', message => {
      if (message.method === 'textDocument/publishDiagnostics'
        && message.params?.uri === this.uri) this.emit('diagnostics', message.params);
    });
    rpc.on('closed', error => {
      this.ready = false;
      this.documentOpen = false;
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
      initializationOptions: { bundles: [], settings: JAVA_SETTINGS },
      trace: 'off'
    }, 30000);
    if (!initialized) throw new Error('초기화 응답이 비어 있습니다.');
    rpc.notify('initialized', {});
    rpc.notify('workspace/didChangeConfiguration', { settings: JAVA_SETTINGS });
    this.ready = true;
    this.lastError = '';
    this.emit('status', this.status());
  }
  async open(text) {
    const epoch = ++this.sessionEpoch;
    const status = await this.ensureStarted();
    if (!status.ready || epoch !== this.sessionEpoch) return status;
    if (typeof text !== 'string' || text.length > 150000) throw new Error('Java 코드 크기 제한 초과');
    if (this.documentOpen) this.rpc.notify('textDocument/didClose', { textDocument: { uri: this.uri } });
    // JDT LS expects a real file URI, not Monaco's in-memory:// scheme.
    await fs.mkdir(this.workspace, { recursive: true });
    await fs.writeFile(path.join(this.workspace, 'Main.java'), text, 'utf8');
    this.documentText = text;
    this.documentVersion += 1;
    this.rpc.notify('textDocument/didOpen', { textDocument: {
      uri: this.uri, languageId: 'java', version: this.documentVersion, text } });
    this.documentOpen = true;
    return this.status();
  }
  async change(text) {
    if (!this.ready || !this.documentOpen) return this.status();
    if (typeof text !== 'string' || text.length > 150000) throw new Error('Java 코드 크기 제한 초과');
    if (text === this.documentText) return this.status();
    this.documentText = text;
    this.documentVersion += 1;
    this.rpc.notify('textDocument/didChange', { textDocument: {
      uri: this.uri, version: this.documentVersion }, contentChanges: [{ text }] });
    return this.status();
  }
  async complete({ text, line, character }) {
    if (!this.ready || !this.documentOpen) return [];
    if (!Number.isInteger(line) || line < 0 || !Number.isInteger(character) || character < 0) return [];
    await this.change(text);
    const result = await this.rpc.request('textDocument/completion', {
      textDocument: { uri: this.uri }, position: { line, character }, context: { triggerKind: 1 }
    }, 9000);
    return Array.isArray(result) ? result.slice(0, 150) : (result?.items || []).slice(0, 150);
  }
  closeDocument() {
    ++this.sessionEpoch;
    if (!this.ready || !this.documentOpen) return;
    this.documentOpen = false;
    this.rpc.notify('textDocument/didClose', { textDocument: { uri: this.uri } });
    this.emit('diagnostics', { uri: this.uri, diagnostics: [] });
  }
  stop() {
    try { this.rpc?.close(new Error('언어 서버 중지')); } catch (_) {}
    try { this.process?.kill(); } catch (_) {}
    this.process = null;
    this.rpc = null;
    this.ready = false;
    this.documentOpen = false;
  }
}
module.exports = { JavaLanguageServer, locateJdtls, selectJdtJava, jdtlsConfigPath };
