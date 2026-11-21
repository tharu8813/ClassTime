'use strict';
const { app, BrowserWindow, dialog, ipcMain, protocol, net, session } = require('electron');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { normalizeLesson, normalizeResult, createLesson, createResult, gradeSummary, LANGUAGES } = require('../core/course-v2.cjs');
const { executeCode, gradeCode, runBinary } = require('../core/multi-runner.cjs');
const { JavaLanguageServer } = require('../core/java-language-server.cjs');
const { determineRole } = require('./role.cjs');
const { appPageUrl } = require('./app-page.cjs');

// Bind the Chromium debugger to localhost only for explicit VS Code sessions.
if (!app.isPackaged && process.argv.includes('--classtime-vscode-debug')) {
  app.commandLine.appendSwitch('remote-debugging-port', '9222');
  app.commandLine.appendSwitch('remote-debugging-address', '127.0.0.1');
}
const ROLE = determineRole({ packaged: app.isPackaged });
app.setName(ROLE === 'teacher' ? 'ClassTime Teacher' : 'ClassTime Student');
// Keep the teacher data directory stable across the Editor rename.
if (!app.isPackaged) {
  const dataArgument = process.argv.find(value => value.startsWith('--classtime-data='));
  if (dataArgument) {
    const directory = path.resolve(dataArgument.slice('--classtime-data='.length)); fsSync.mkdirSync(directory, { recursive: true }); app.setPath('userData', directory);
  }
}
protocol.registerSchemesAsPrivileged([{
  scheme: 'classtime', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true }
}]);
const MAX_FILE_BYTES = 5_000_000;
let javaLanguageServer = null;
let learning = null;
let externalJdk = null;
let fileDialogs = dialog, settingsService = null, workspaceApi = null;

function validateName(name) {
  if (typeof name !== 'string' || !name.trim() || name.length > 100) throw new Error('학생 이름을 100자 이내로 입력하세요.');
  return name.trim();
}
function progressFile(lessonId, studentName) {
  if (typeof lessonId !== 'string' || !lessonId || lessonId.length > 100) throw new Error('수업 ID 오류');
  const hash = crypto.createHash('sha256').update(`${lessonId}\0${validateName(studentName)}`).digest('hex');
  return path.join(app.getPath('userData'), 'progress', `${hash}.classprogress`);
}
async function writeAtomic(filename, data, json = true) {
  await fs.mkdir(path.dirname(filename), { recursive: true });
  const temp = `${filename}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    await fs.writeFile(temp, json ? JSON.stringify(data, null, 2) : data, { encoding: 'utf8', flag: 'wx' });
    await fs.rename(temp, filename);
  } finally { await fs.rm(temp, { force: true }).catch(() => {}); }
}
async function readDocument(filename, parse) {
  const stat = await fs.stat(filename);
  if (stat.size > MAX_FILE_BYTES) throw new Error('파일 크기가 5MB를 초과합니다.');
  return parse(await fs.readFile(filename, 'utf8'));
}
async function chooseOpen(ext, parse) {
  const result = await dialog.showOpenDialog({ properties: ['openFile'],
    filters: [{ name: `ClassTime ${ext}`, extensions: [ext] }] });
  return result.canceled || !result.filePaths[0] ? null : readDocument(result.filePaths[0], parse);
}
async function chooseSave(ext, suggested, data, json = true) {
  const result = await fileDialogs.showSaveDialog({ defaultPath: suggested,
    filters: [{ name: `ClassTime ${ext}`, extensions: [ext] }] });
  if (result.canceled || !result.filePath) return null;
  const filename = result.filePath.toLowerCase().endsWith(`.${ext}`) ? result.filePath : `${result.filePath}.${ext}`;
  await writeAtomic(filename, data, json);
  return filename;
}
function getToolchains() {
  const isolation = { requireIsolation: true, junitJar: app.isPackaged ? path.join(process.resourcesPath, 'junit', 'junit-platform-console-standalone-1.14.4.jar') : path.resolve(__dirname, '..', 'vendor', 'junit', 'junit-platform-console-standalone-1.14.4.jar'), ...(process.platform === 'win32' ? {
    sandboxRoot: path.join(app.getPath('userData'), 'isolated-runtime'),
    sandboxHelper: app.isPackaged ? path.join(process.resourcesPath, 'native', 'ClassTimeSandbox.exe') : path.resolve(__dirname, '..', 'native-bin', 'ClassTimeSandbox.exe')
  } : {}) };
  const localJdk = path.resolve(__dirname, '..', 'vendor', 'jdk');
  if (!app.isPackaged) return { ...isolation, ...(externalJdk || fsSync.existsSync(path.join(localJdk, 'bin', 'java.exe')) ? { jdk: externalJdk || localJdk } : {}) };
  const vendor = process.resourcesPath;
  // The distributable is checked by scripts/check-toolchains.cjs before packaging.
  const optional = (folder, binary) => fsSync.existsSync(path.join(vendor, folder, binary)) ? path.join(vendor, folder) : undefined;
  return { ...isolation, jdk: externalJdk || path.join(vendor, 'jdk'), python: optional('python', 'python.exe'),
    c: optional(path.join('mingw', 'bin'), 'gcc.exe'), cpp: optional(path.join('mingw', 'bin'), 'g++.exe'), csharp: optional('dotnet', 'dotnet.exe') };
}
function toolchainStatus() {
  const toolchains = getToolchains();
  const exe = process.platform === 'win32' ? '.exe' : '';
  const checks = {
    java: ['javac', 'java'], python: ['python'], c: ['gcc'], cpp: ['g++'], csharp: ['dotnet']
  };
  return Object.fromEntries(Object.entries(checks).map(([language, names]) => {
    const bundled = app.isPackaged;
    const subdir = language === 'java' ? path.join(toolchains.jdk || '', 'bin') :
      language === 'python' ? toolchains.python : language === 'csharp' ? toolchains.csharp : toolchains.c;
    const paths = [...(subdir ? [subdir] : []), ...(!bundled ? (process.env.PATH || '').split(path.delimiter) : [])];
    const available = names.every(name => paths.some(dir => dir && fsSync.existsSync(path.join(dir, name + exe))));
    return [language, { available, label: LANGUAGES[language].label }];
  }));
}
async function registerHandlers() {
  settingsService = require('./settings-ipc.cjs').registerSettingsHandlers(ipcMain, dialog, { userData: app.getPath('userData'), role: ROLE,
    version: app.getVersion(), toolchainStatus, getWorkspaceFilename: () => { try { return workspaceApi?.getFilename(); } catch { return null; } } });
  fileDialogs = settingsService.dialogs;
  ipcMain.handle('app:info', () => ({ role: ROLE, version: app.getVersion(), packaged: app.isPackaged }));
  ipcMain.handle('lesson:open', () => chooseOpen('classtime', normalizeLesson));
  ipcMain.handle('toolchains:select-jdk', async () => {
    const choice = await dialog.showOpenDialog({ properties: ['openDirectory'] });
    if (choice.canceled || !choice.filePaths[0]) return null;
    const candidate = choice.filePaths[0], suffix = process.platform === 'win32' ? '.exe' : '';
    const [java, javac] = await Promise.all(['java', 'javac'].map(name => runBinary(path.join(candidate, 'bin', name + suffix), ['-version'], app.getPath('userData'), '', 5000)));
    if (java.error || javac.error || java.exitCode !== 0 || javac.exitCode !== 0 || java.timedOut || javac.timedOut) throw new Error('bin/java와 bin/javac를 실행할 수 있는 JDK 폴더를 선택하세요.');
    externalJdk = candidate; await writeAtomic(path.join(app.getPath('userData'), 'java-runtime.json'), { jdk: candidate });
    return { path: candidate, javaVersion: java.stderr || java.stdout, compilerVersion: javac.stderr || javac.stdout };
  });
  if (ROLE === 'student') {
    try { learning = require('./learning-ipc.cjs').registerLearningHandlers(ipcMain, fileDialogs, app.getPath('userData'), getToolchains); }
    catch (error) {
      const decision = await dialog.showMessageBox({ type: 'error', buttons: ['백업 파일로 복구', '종료'], defaultId: 1, cancelId: 1, message: '학생 학습 저장소를 읽지 못했습니다.', detail: error.message });
      if (decision.response !== 0) throw error;
      const choice = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: 'ClassTime 학습 DB 백업', extensions: ['classworkspace', 'sqlite'] }] });
      if (choice.canceled || !choice.filePaths[0]) throw error;
      require('../core/learning-store.cjs').validateLearningDatabase(choice.filePaths[0]);
      const current = path.join(app.getPath('userData'), 'learning.sqlite');
      await fs.copyFile(current, `${current}.damaged-${crypto.randomUUID()}`);
      await require('../core/atomic-file.cjs').writeAtomic(current, await fs.readFile(choice.filePaths[0]));
      learning = require('./learning-ipc.cjs').registerLearningHandlers(ipcMain, fileDialogs, app.getPath('userData'), getToolchains);
    }
    ipcMain.handle('toolchains:status', toolchainStatus);
    ipcMain.handle('progress:load', async (_event, { lessonId, studentName }) => {
      try {
        const raw = JSON.parse(await fs.readFile(progressFile(lessonId, studentName), 'utf8'));
        return raw.lessonId === lessonId && raw.studentName === studentName ? raw : null;
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw new Error('진도 파일을 읽을 수 없습니다. 파일 복구가 필요할 수 있습니다.');
      }
    });
    ipcMain.handle('progress:save', async (_event, payload) => {
      const { lessonId, studentName, codes } = payload || {};
      if (!codes || typeof codes !== 'object' || Array.isArray(codes) || Object.keys(codes).length > 100) throw new Error('진도 데이터 오류');
      for (const [id, code] of Object.entries(codes)) {
        if (id.length > 100 || typeof code !== 'string' || code.length > 150000) throw new Error('코드 저장 한도 초과');
      }
      await writeAtomic(progressFile(lessonId, studentName), {
        kind: 'classtime.progress', schemaVersion: 2, lessonId, studentName, codes,
        updatedAt: new Date().toISOString()
      });
      return true;
    });
    ipcMain.handle('code:run', (_event, p) => executeCode({ ...p, toolchains: getToolchains() }));
    ipcMain.handle('code:grade', (_event, p) => gradeCode({ ...p, toolchains: getToolchains() }));
    ipcMain.handle('result:save', async (_event, p) => {
      const lesson = normalizeLesson(p.lesson);
      const result = createResult({ lesson, studentName: p.studentName, codes: p.codes, grades: p.grades });
      const safe = result.studentName.replace(/[^\p{L}\p{N}_-]/gu, '_').slice(0, 60);
      return chooseSave('classresult', `${safe}_제출.classresult`, result);
    });
    ipcMain.handle('java:lsp:status', () => javaLanguageServer.status());
    ipcMain.handle('java:lsp:open', (_event, data) => javaLanguageServer.open(data?.text));
    ipcMain.handle('java:lsp:change', (_event, data) => javaLanguageServer.change(data?.text));
    ipcMain.handle('java:lsp:complete', (_event, data) => javaLanguageServer.complete(data));
    ipcMain.handle('java:lsp:close', () => javaLanguageServer.closeDocument());
  } else {
    workspaceApi = require('./workspace-ipc.cjs').registerWorkspaceHandlers(ipcMain, fileDialogs, getToolchains, app.getPath('userData'));
    require('./gradebook-ipc.cjs').registerGradebookHandlers(ipcMain, fileDialogs, workspaceApi, getToolchains);
    require('./preview-ipc.cjs').registerPreviewHandlers(ipcMain, workspaceApi, getToolchains, parent => {
      const preview = new BrowserWindow({ parent, width: 1280, height: 900, minWidth: 960, minHeight: 640, backgroundColor: '#1e1e1e', autoHideMenuBar: true,
        webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, additionalArguments: ['--classtime-preview'] } });
      preview.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      preview.loadURL(appPageUrl('student')).catch(error => { dialog.showErrorBox('미리보기 오류', error.message); preview.close(); });
      return preview;
    });
    ipcMain.handle('lesson:save', async (_event, draft) => {
      const lesson = createLesson(draft);
      const filename = await chooseSave('classtime', 'ClassTime_수업.classtime', lesson);
      return filename ? { path: filename, lesson } : null;
    });
    ipcMain.handle('result:open-many', async () => {
      const selection = await dialog.showOpenDialog({ properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'ClassTime 제출 파일', extensions: ['classresult'] }] });
      if (selection.canceled) return null;
      const entries = [];
      for (const filename of selection.filePaths.slice(0, 300)) {
        try { const result = await readDocument(filename, normalizeResult); entries.push({ filename, result, summary: gradeSummary(result) }); }
        catch (err) { entries.push({ filename, error: err.message }); }
      }
      return entries;
    });
    ipcMain.handle('report:csv', async (_event, records) => {
      if (!Array.isArray(records) || records.length > 300) throw new Error('결과 목록이 너무 큽니다.');
      const rows = [['학생', '수업', '통과', '전체', '점수', '만점', '제출일']];
      for (const entry of records) {
        if (!entry?.result) continue;
        const result = normalizeResult(entry.result);
        const stats = gradeSummary(result);
        rows.push([result.studentName, result.lessonTitle, stats.passed, stats.total, stats.score, stats.max, result.submittedAt || '']);
      }
      return chooseSave('csv', 'ClassTime_채점결과.csv', require('../core/csv.cjs').encodeCsv(rows), false);
    });
  }
}
function configureOffline() {
  const sess = session.defaultSession;
  sess.setPermissionRequestHandler((_w, _p, callback) => callback(false));
  sess.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (_details, callback) => callback({ cancel: true }));
}
app.whenReady().then(async () => {
  try {
    const preferences = JSON.parse(await fs.readFile(path.join(app.getPath('userData'), 'java-runtime.json'), 'utf8'));
    if (typeof preferences.jdk === 'string' && preferences.jdk.length <= 1000) externalJdk = preferences.jdk;
  } catch (error) { if (error.code !== 'ENOENT') console.warn('Java 환경 설정을 읽지 못해 기본 환경을 사용합니다.'); }
  const distRoot = path.resolve(__dirname, '..', 'dist');
  protocol.handle('classtime', request => {
    try {
      const url = new URL(request.url);
      if (url.hostname !== 'app') return new Response('Not found', { status: 404 });
      const resource = path.resolve(distRoot, decodeURIComponent(url.pathname.slice(1)));
      if (!resource.startsWith(distRoot + path.sep)) return new Response('Forbidden', { status: 403 });
      return net.fetch(pathToFileURL(resource).href);
    } catch { return new Response('Bad request', { status: 400 }); }
  });
  configureOffline();
  if (ROLE === 'student') {
    javaLanguageServer = new JavaLanguageServer({ userData: app.getPath('userData'), packaged: app.isPackaged,
      resourcePath: process.resourcesPath, projectPath: path.resolve(__dirname, '..') });
  }
  await registerHandlers();
  const win = new BrowserWindow({
    width: 1380, height: 900, minWidth: 960, minHeight: 640, backgroundColor: '#1e1e1e',
    title: ROLE === 'teacher' ? 'ClassTime Editor' : 'ClassTime Student',
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true }
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('console-message', event => { if (event.level === 'error') settingsService?.log(event.message); });
  win.webContents.on('render-process-gone', (_event, details) => settingsService?.log(`화면 프로세스 종료: ${details.reason}`));
  if (!app.isPackaged) {
    win.webContents.on('console-message', event => { if (event.level === 'error') console.error(`[renderer] ${event.message}`); });
    win.webContents.on('render-process-gone', (_event, details) => console.error('[renderer stopped]', details.reason));
    win.webContents.on('did-fail-load', (_event, code, message) => console.error('[page load failed]', code, message));
    win.webContents.on('did-finish-load', () => console.log('[ClassTime] UI loaded'));
  }
  if (javaLanguageServer) javaLanguageServer.on('diagnostics', result => {
    if (!win.isDestroyed()) win.webContents.send('java:lsp:diagnostics', result);
  });
  await win.loadURL(appPageUrl(ROLE));
  // Developer tools only in explicit debug sessions. No network-dependent UI.
  if (!app.isPackaged && process.argv.includes('--devtools')) win.webContents.openDevTools({ mode: 'detach' });
  // Development-only UI smoke capture: `electron . --teacher --capture=<png>` writes the
  // first painted frame and exits, so Windows layout checks need no manual screenshots.
  const capture = app.isPackaged ? null : process.argv.find(argument => argument.startsWith('--capture='));
  if (capture) {
    const target = path.resolve(capture.slice('--capture='.length));
    setTimeout(async () => {
      try {
        const image = await win.capturePage();
        await fs.writeFile(target, image.toPNG());
        console.log(`[ClassTime] UI capture saved to ${target}`);
      } catch (error) { console.error('[ClassTime] UI capture failed', error); }
      app.quit();
    }, Number(process.env.CLASSTIME_CAPTURE_DELAY_MS || 2500));
  }
}).catch(error => { dialog.showErrorBox('ClassTime 실행 오류', error.stack || String(error)); app.quit(); });
app.on('before-quit', () => { javaLanguageServer?.stop(); learning?.close(); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
