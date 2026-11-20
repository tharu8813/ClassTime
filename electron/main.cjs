'use strict';
const { app, BrowserWindow, dialog, ipcMain, protocol, net, session } = require('electron');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { normalizeLesson, normalizeResult, createLesson, createResult, gradeSummary, LANGUAGES } = require('../core/course-v2.cjs');
const { executeCode, gradeCode } = require('../core/multi-runner.cjs');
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
protocol.registerSchemesAsPrivileged([{
  scheme: 'classtime', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true }
}]);
const MAX_FILE_BYTES = 5_000_000;
let javaLanguageServer = null;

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
  const result = await dialog.showSaveDialog({ defaultPath: suggested,
    filters: [{ name: `ClassTime ${ext}`, extensions: [ext] }] });
  if (result.canceled || !result.filePath) return null;
  const filename = result.filePath.toLowerCase().endsWith(`.${ext}`) ? result.filePath : `${result.filePath}.${ext}`;
  await writeAtomic(filename, data, json);
  return filename;
}
function getToolchains() {
  if (!app.isPackaged) return {};
  const vendor = process.resourcesPath;
  // The distributable is checked by scripts/check-toolchains.cjs before packaging.
  return { jdk: path.join(vendor, 'jdk'), python: path.join(vendor, 'python'),
    c: path.join(vendor, 'mingw', 'bin'), cpp: path.join(vendor, 'mingw', 'bin'),
    csharp: path.join(vendor, 'dotnet') };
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
    const paths = bundled ? [subdir] : (process.env.PATH || '').split(path.delimiter);
    const available = names.every(name => paths.some(dir => dir && fsSync.existsSync(path.join(dir, name + exe))));
    return [language, { available, label: LANGUAGES[language].label }];
  }));
}
function registerHandlers() {
  ipcMain.handle('app:info', () => ({ role: ROLE, version: app.getVersion(), packaged: app.isPackaged }));
  ipcMain.handle('lesson:open', () => chooseOpen('classtime', normalizeLesson));
  if (ROLE === 'student') {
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
      // Neutralize spreadsheet formula execution in exported cells.
      const cell = value => {
        let s = String(value ?? '').replace(/\0/g, '');
        if (/^[\s\t\r\n]*[=+@\-]/.test(s)) s = `'${s}`;
        return `"${s.replace(/"/g, '""')}"`;
      };
      const rows = [['학생', '수업', '통과', '전체', '점수', '만점', '제출일']];
      for (const entry of records) {
        if (!entry?.result) continue;
        const result = normalizeResult(entry.result);
        const stats = gradeSummary(result);
        rows.push([result.studentName, result.lessonTitle, stats.passed, stats.total, stats.score, stats.max, result.submittedAt || '']);
      }
      return chooseSave('csv', 'ClassTime_채점결과.csv', '\ufeff' + rows.map(row => row.map(cell).join(',')).join('\r\n'), false);
    });
  }
}
function configureOffline() {
  const sess = session.defaultSession;
  sess.setPermissionRequestHandler((_w, _p, callback) => callback(false));
  sess.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (_details, callback) => callback({ cancel: true }));
}
app.whenReady().then(async () => {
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
  registerHandlers();
  const win = new BrowserWindow({
    width: 1380, height: 900, minWidth: 960, minHeight: 640, backgroundColor: '#0d1420',
    title: ROLE === 'teacher' ? 'ClassTime Teacher' : 'ClassTime Student',
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true }
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  if (javaLanguageServer) javaLanguageServer.on('diagnostics', result => {
    if (!win.isDestroyed()) win.webContents.send('java:lsp:diagnostics', result);
  });
  await win.loadURL(appPageUrl(ROLE));
  // Developer tools only in explicit debug sessions. No network-dependent UI.
  if (!app.isPackaged && process.argv.includes('--devtools')) win.webContents.openDevTools({ mode: 'detach' });
}).catch(error => { dialog.showErrorBox('ClassTime 실행 오류', error.stack || String(error)); app.quit(); });
app.on('before-quit', () => javaLanguageServer?.stop());
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
