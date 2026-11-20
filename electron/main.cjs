'use strict';
const { app, BrowserWindow, dialog, ipcMain, protocol, net, session } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { parseLesson, parseResult, makeLesson, RESULT, VERSION } = require('../core/formats.cjs');
const { executeJava, evaluateTask } = require('../core/java-runner.cjs');
const { JavaLanguageServer } = require('../core/java-language-server.cjs');

protocol.registerSchemesAsPrivileged([{
  scheme: 'classtime', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true }
}]);

const MAX_FILE_BYTES = 3_000_000;
const MAX_STUDENT_NAME = 100;
let javaLanguageServer = null;
function limitedJavaText(value) {
  if (typeof value !== 'string' || value.length > 150000) throw new Error('Java 코드 크기가 올바르지 않습니다.');
  return value;
}

function validateStudentName(name) {
  if (typeof name !== 'string' || !name.trim() || name.length > MAX_STUDENT_NAME) {
    throw new Error('학생 이름을 입력하세요 (100자 이내).');
  }
  return name.trim();
}
function progressFile(lessonId, studentName) {
  if (typeof lessonId !== 'string' || lessonId.length > 80 || !lessonId) throw new Error('수업 ID 오류');
  validateStudentName(studentName);
  const digest = crypto.createHash('sha256').update(`${lessonId}\0${studentName}`).digest('hex');
  return path.join(app.getPath('userData'), 'progress', `${digest}.classprogress`);
}
async function writeAtomic(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    await fs.writeFile(temp, JSON.stringify(data, null, 2), { encoding: 'utf8', flag: 'wx' });
    await fs.rename(temp, file);
  } finally { await fs.rm(temp, { force: true }).catch(() => {}); }
}
async function openJson(ext, parser) {
  const response = await dialog.showOpenDialog({
    properties: ['openFile'], filters: [{ name: `ClassTime ${ext}`, extensions: [ext] }]
  });
  if (response.canceled || !response.filePaths[0]) return null;
  const filename = response.filePaths[0];
  const stat = await fs.stat(filename);
  if (stat.size > MAX_FILE_BYTES) throw new Error('3MB보다 큰 파일은 열 수 없습니다.');
  return parser(await fs.readFile(filename, 'utf8'));
}
async function saveJson(ext, suggested, value) {
  const response = await dialog.showSaveDialog({
    defaultPath: suggested, filters: [{ name: `ClassTime ${ext}`, extensions: [ext] }]
  });
  if (response.canceled || !response.filePath) return null;
  const output = response.filePath.endsWith(`.${ext}`) ? response.filePath : `${response.filePath}.${ext}`;
  await writeAtomic(output, value);
  return output;
}
function findJdk() {
  if (!app.isPackaged) return null; // Development uses locally installed javac/java.
  return path.join(process.resourcesPath, 'jdk');
}
function registerHandlers() {
  ipcMain.handle('java:lsp:status', () => javaLanguageServer.status());
  ipcMain.handle('java:lsp:open', (_event, data) => javaLanguageServer.open(limitedJavaText(data?.text)));
  ipcMain.handle('java:lsp:change', (_event, data) => javaLanguageServer.change(limitedJavaText(data?.text)));
  ipcMain.handle('java:lsp:complete', (_event, data) => javaLanguageServer.complete({
    text: limitedJavaText(data?.text), line: data?.line, character: data?.character }));
  ipcMain.handle('java:lsp:close', () => javaLanguageServer.closeDocument());
  ipcMain.handle('lesson:open', () => openJson('classtime', parseLesson));
  ipcMain.handle('lesson:save', async (_event, data) => {
    const lesson = makeLesson(data);
    const output = await saveJson('classtime', '새 수업.classtime', lesson);
    return output ? { path: output, lesson } : null;
  });
  ipcMain.handle('result:open', () => openJson('classresult', parseResult));
  ipcMain.handle('progress:load', async (_event, { lessonId, studentName }) => {
    const location = progressFile(lessonId, studentName);
    try {
      const data = JSON.parse(await fs.readFile(location, 'utf8'));
      if (data.lessonId !== lessonId || data.studentName !== studentName) return null;
      return data;
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw new Error('진도 파일을 읽을 수 없습니다. 원본을 확인하세요.');
    }
  });
  ipcMain.handle('progress:save', async (_event, data) => {
    const file = progressFile(data.lessonId, data.studentName);
    if (!data.codes || typeof data.codes !== 'object' || Array.isArray(data.codes) || Object.keys(data.codes).length > 100) {
      throw new Error('진도 데이터 형식이 잘못되었습니다.');
    }
    for (const [id, code] of Object.entries(data.codes)) {
      if (id.length > 80 || typeof code !== 'string' || code.length > 150000) throw new Error('저장 코드 형식 오류');
    }
    await writeAtomic(file, { kind: 'classtime.progress', schemaVersion: VERSION,
      lessonId: data.lessonId, studentName: data.studentName, codes: data.codes,
      updatedAt: new Date().toISOString() });
    return true;
  });
  ipcMain.handle('java:run', (_event, payload) => executeJava({
    code: payload.code, input: payload.input || '', jdkPath: findJdk()
  }));
  ipcMain.handle('java:grade', (_event, payload) => evaluateTask({
    code: payload.code, tests: payload.tests, jdkPath: findJdk()
  }));
  ipcMain.handle('result:save', async (_event, data) => {
    const result = parseResult({ ...data, kind: RESULT, schemaVersion: VERSION });
    const safeName = result.studentName.replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 60) || 'student';
    return saveJson('classresult', `${safeName}_제출.classresult`, result);
  });
}
function configureOfflineOnly() {
  const sess = session.defaultSession;
  sess.setPermissionRequestHandler((_wc, _permission, cb) => cb(false));
  // Prevent accidental HTTP(S) / WebSocket traffic at runtime.
  sess.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (_details, cb) => cb({ cancel: true }));
}

app.whenReady().then(async () => {
  const distRoot = path.resolve(__dirname, '../dist');
  protocol.handle('classtime', request => {
    try {
      const url = new URL(request.url);
      if (url.hostname !== 'app') return new Response('Not found', { status: 404 });
      const name = decodeURIComponent(url.pathname.slice(1) || 'index.html');
      const resource = path.resolve(distRoot, name);
      if (resource !== distRoot && !resource.startsWith(distRoot + path.sep)) {
        return new Response('Forbidden', { status: 403 });
      }
      return net.fetch(pathToFileURL(resource).toString());
    } catch (_) { return new Response('Bad request', { status: 400 }); }
  });
  configureOfflineOnly();
  javaLanguageServer = new JavaLanguageServer({ userData: app.getPath('userData'),
    packaged: app.isPackaged, resourcePath: process.resourcesPath,
    projectPath: path.resolve(__dirname, '..') });
  registerHandlers();
  const win = new BrowserWindow({
    width: 1220, height: 800, minWidth: 900, minHeight: 600,
    autoHideMenuBar: true,
    title: 'ClassTime', backgroundColor: '#101923',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true,
      nodeIntegration: false, sandbox: true, webSecurity: true
    }
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  javaLanguageServer.on('diagnostics', data => {
    if (!win.isDestroyed()) win.webContents.send('java:lsp:diagnostics', data);
  });
  await win.loadURL('classtime://app/index.html');
});
app.on('before-quit', () => javaLanguageServer?.stop());
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
