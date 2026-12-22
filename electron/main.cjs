'use strict';
// Do not forward legacy classroom credentials into student code runner environments.
delete process.env.CLASSTIME_WORKERS_AI_KEY;
delete process.env.CLASSTIME_WORKERS_AI_URL;
const { app, BrowserWindow, Menu, WebContentsView, dialog: electronDialog, ipcMain, protocol, net, session, safeStorage, nativeImage, clipboard } = require('electron');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { normalizeLesson, createResult, LANGUAGES } = require('../core/course-v2.cjs');
const { executeCode, gradeCode, runBinary } = require('../core/multi-runner.cjs');
const { JavaLanguageServer } = require('../core/java-language-server.cjs');
const { CSharpCompletionServer } = require('../core/csharp-completion.cjs');
const { determineRole } = require('./role.cjs');
const { appPageUrl } = require('./app-page.cjs');
const { createNativeDialogs, createConfirm } = require('./native-dialogs.cjs');
const { createAppDialogs } = require('./app-dialogs.cjs');
const { resetOptions, resetSelection, applyReset, clearManagedRuntimes } = require('./app-reset.cjs');
const { createAppUpdater, installerArguments, INSTALLER_SPAWN_OPTIONS } = require('./app-update.cjs');
const { createOllamaManager } = require('../core/ai/ollama.cjs');

// Bind the Chromium debugger to localhost only for explicit VS Code sessions.
// A launcher that already chose a port (VS Code debug host, dev:online) keeps it, so both can run at once.
if (!app.isPackaged && process.argv.includes('--classtime-vscode-debug') && !app.commandLine.hasSwitch('remote-debugging-port')) {
  app.commandLine.appendSwitch('remote-debugging-port', process.argv.includes('--teacher') ? '9223' : '9222');
  app.commandLine.appendSwitch('remote-debugging-address', '127.0.0.1');
}
// Installed (packaged) apps refuse debugger switches: attaching Chrome DevTools or the Node inspector to the
// student app would let anyone edit attempt counts, unlock problems or read the open file's data key.
// Node-level switches (--inspect, NODE_OPTIONS, ELECTRON_RUN_AS_NODE) are also turned off by the
// Electron fuses set at packaging time (config/electron-builder.cjs). --user-data-dir is refused too, because
// an empty app-data folder would bypass the login lockout and the check ledger. (Development keeps
// --classtime-data=, see below.)
const { blockedSwitch } = require('./packaged-guards.cjs');
const { writeAtomic: writeAtomicFile } = require('../core/atomic-file.cjs');
if (app.isPackaged && blockedSwitch({ hasSwitch: name => app.commandLine.hasSwitch(name), argv: process.argv })) app.exit(1);
const ROLE = determineRole({ packaged: app.isPackaged });
const { allowsLocalCollaborationReview, registerLocalCollaborationReview } = require('./cloud/sync/collaboration-review-bootstrap.cjs');
let collaborationReviewIsolatedProfile = false, collaborationReviewEnabled = false;
const APP_TITLE = ROLE === 'teacher' ? 'ClassTime Editor' : 'ClassTime Student';
const APP_ICON = path.join(__dirname, 'icons', `${ROLE}.png`);
app.setName(ROLE === 'teacher' ? 'ClassTime Teacher' : 'ClassTime Student');
const openMainWindow = () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null);
// Every message box is drawn inside the ClassTime window (app-dialogs.cjs). Windows' own box is only the fallback.
const windowsDialogs = createNativeDialogs(electronDialog, {
  title: APP_TITLE, icon: nativeImage.createFromPath(APP_ICON),
  getFocusedWindow: () => BrowserWindow.getFocusedWindow() || openMainWindow()
});
const appDialogs = createAppDialogs({ WebContentsView, BrowserWindow, ipcMain, native: windowsDialogs.showMessageBox,
  role: ROLE, title: APP_TITLE, icon: APP_ICON, devTools: !app.isPackaged,
  getOwner: () => [BrowserWindow.getFocusedWindow(), openMainWindow()], log: message => settingsService?.log(message) });
const nativeDialogs = { showMessageBox: appDialogs.showMessageBox, confirm: createConfirm(appDialogs.showMessageBox) };
const dialog = {
  showOpenDialog: (...args) => electronDialog.showOpenDialog(...args),
  showSaveDialog: (...args) => electronDialog.showSaveDialog(...args),
  showMessageBox: nativeDialogs.showMessageBox
};
// Keep the teacher data directory stable across the Editor rename.
if (!app.isPackaged) {
  const dataArgument = process.argv.find(value => value.startsWith('--classtime-data='));
  if (dataArgument) {
    const directory = path.resolve(dataArgument.slice('--classtime-data='.length)); fsSync.mkdirSync(directory, { recursive: true }); app.setPath('userData', directory);
  }
  // Development only: where external-IDE projects go (default: the user's Documents), for test runs.
  const documentsArgument = process.argv.find(value => value.startsWith('--classtime-documents='));
  if (documentsArgument) {
    const directory = path.resolve(documentsArgument.slice('--classtime-documents='.length)); fsSync.mkdirSync(directory, { recursive: true }); app.setPath('documents', directory);
  }
}
// A fresh profile prevents review traffic from reusing a real saved session or cache.
// No automatic deletion: the temporary directory can be inspected after shutdown.
if (allowsLocalCollaborationReview({packaged:app.isPackaged,role:ROLE,env:process.env,
    config:require('./cloud/config.cjs').safeResolveCloudConfig({packaged:app.isPackaged})})) {
  const profile = fsSync.mkdtempSync(path.join(require('node:os').tmpdir(),'classtime-teacher-review-'));
  app.setPath('userData',profile);
  collaborationReviewIsolatedProfile = true;
}
protocol.registerSchemesAsPrivileged([{
  scheme: 'classtime', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true }
}]);
const MAX_FILE_BYTES = 5_000_000;
/** A .classtime file passed by Windows (double-click on the file) or on the command line. */
const lessonArgument = argv => argv.slice(1).find(value => typeof value === 'string' && !value.startsWith('--') && /\.classtime$/i.test(value)) || null;
const teacherFileArgument = argv => argv.slice(1).find(value => !value.startsWith('--') && /\.(classworkspace|classresult)$/i.test(value));
// One student window: a second start (another double-clicked file) opens the file in the running app.
if (ROLE === 'student' && !process.argv.includes('--install-runtime') && !app.requestSingleInstanceLock()) app.exit(0);
app.on('second-instance', (_event, argv) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
  const filename = lessonArgument(argv); if (filename && learning) learning.openPath(filename);
});
let javaLanguageServer = null;
let csharpCompletion = null;
let learning = null;
let externalJdk = null;
let toolchains = null; // ToolchainManager (core/toolchain/manager.cjs)
let externalIde = null; // electron/external-ide-ipc.cjs service
let dbService = null; // electron/db-ipc.cjs service (teacher authoring, student DB tools)
let fileDialogs = dialog, settingsService = null, workspaceApi = null, gradebookApi = null;
let aiService = null; // electron/ai-ipc.cjs (optional AI help; docs/AI_ASSIST.md)
let cloudServices = null; // electron/cloud (optional ClassTime account; docs/backend/AUTH_ARCHITECTURE.md)
let cloudWorkspaceSync = null; // electron/cloud/sync (teacher cloud workspace storage & sync engine)
let cloudEnrollment = null; // electron/cloud/enrollment (student online enrollment & lesson sync)
let cloudLearning = null; // electron/cloud/learning (Phase 6B: student online sync & submissions)
let localAi = null; // core/ai/ollama.cjs (embedded local AI runtime and model store)
let mainWindow = null, resetPending = null, resetClosing = false;
const trustedTeacherContents = new WeakSet();
const trustedAppPages = new WeakMap();
let updater = null, updatePending = null, updatePreparing = false, updateLaunching = false, updateStage = null;
const resetMarker = () => path.join(app.getPath('userData'), 'app-reset.json');
const updateRecoveryFile = () => path.join(app.getPath('userData'), 'app-update-recovery.json');
const fromMainWindow = event => {
  if (event?.sender !== mainWindow?.webContents) return false;
  try { return require('./ipc-security.cjs').assertAppCaller(event, trustedAppPages) === ROLE; } catch { return false; }
};
const dataQuitGuard = require('./data-quit-guard.cjs').createDataQuitGuard(
  () => workspaceApi?.busyReason?.() || gradebookApi?.busyReason?.() || cloudWorkspaceSync?.busyReason?.(),
  reason => {
    const options = { type: 'info', message: '데이터 작업이 진행 중입니다.', detail: reason + ' 완료하거나 취소한 뒤 다시 종료해 주세요.', buttons: ['확인'] };
    return mainWindow && !mainWindow.isDestroyed() ? dialog.showMessageBox(options, mainWindow) : dialog.showMessageBox(options);
  });

ipcMain.handle('app-update:status', event => {
  if (!fromMainWindow(event)) return { supported: false };
  if (!updater) return { supported: false, current: app.getVersion() };
  const state = updater.state();
  return { ...state, supported: true, ...(updatePending || updateStage ? { installing: true, installStage: updateStage || 'closing' } : {}) };
});
ipcMain.handle('app-update:check', async event => {
  if (!fromMainWindow(event) || !updater) return null;
  return updater.check({ manual: true });
});
ipcMain.handle('app-update:download', async event => {
  if (!fromMainWindow(event) || !updater) return null;
  return updater.download();
});
ipcMain.handle('app-update:retry', async event => {
  if (!fromMainWindow(event) || !updater) return null;
  return updater.retry();
});
ipcMain.handle('app-update:cancel-download', event => {
  if (!fromMainWindow(event) || !updater) return false;
  return updater.cancelDownload();
});
ipcMain.handle('app-update:settings', async (event, patch) => {
  if (!fromMainWindow(event) || !updater) return null;
  const next = await updater.setSettings(patch || {});
  if (patch?.channel) updater.check({ manual: true }).catch(error => settingsService?.log(`프로그램 업데이트 확인 실패: ${error.message}`));
  return next;
});
ipcMain.handle('app-update:clear-cache', async event => {
  if (!fromMainWindow(event) || !updater) return null;
  return updater.clearCache();
});
async function prepareAppUpdate() {
  if (!updater || updatePending || updatePreparing || resetPending || !mainWindow || mainWindow.isDestroyed()) return;
  dataQuitGuard.assertIdle();
  if (toolchains?.jobs.size) throw new Error('진행 중인 실행 환경 작업을 마친 뒤 업데이트해 주세요.');
  updatePreparing = true;
  mainWindow.setEnabled(false);
  try {
    sendInstallStage('preparing');
    sendInstallStage('saving');
    await mainWindow.webContents.executeJavaScript('window.__classtimeFlush?.(false)', true);
    dataQuitGuard.assertIdle();
    if (toolchains?.jobs.size) throw new Error('진행 중인 실행 환경 작업을 마친 뒤 업데이트해 주세요.');
    sendInstallStage('verifying');
    updatePending = await updater.prepareInstaller();
    sendInstallStage('closing');
    setImmediate(() => app.quit());
  } finally {
    updatePreparing = false;
    if (!updatePending) {
      updateStage = null;
      if (!mainWindow.isDestroyed()) {
        mainWindow.setEnabled(true);
        mainWindow.webContents.send('app-update:status', { ...updater.state(), supported: true });
      }
    }
  }
}
// The title bar names the step in progress; no percentage exists for these steps, so none is shown.
function sendInstallStage(stage) {
  updateStage = stage;
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('app-update:status', { ...updater.state(), supported: true, installing: true, installStage: stage });
}
ipcMain.handle('app-update:install', event => {
  if (!fromMainWindow(event)) return;
  // A second click while saving or verifying must not start a second install.
  if (updatePreparing || updatePending || updateLaunching) return false;
  return prepareAppUpdate();
});
ipcMain.handle('window:confirm', (event, payload) => {
  require('./ipc-security.cjs').assertAppCaller(event, trustedAppPages);
  return nativeDialogs.confirm(BrowserWindow.fromWebContents(event.sender), payload || {});
});
ipcMain.handle('settings:reset-options', event => fromMainWindow(event) ? resetOptions : []);
ipcMain.handle('settings:reset', async (event, id) => {
  if (!fromMainWindow(event)) throw new Error('기본 ClassTime 창에서 초기화해 주세요.');
  resetSelection(id);
  if (resetPending || updatePending || updatePreparing) return false;
  dataQuitGuard.assertIdle();
  if (toolchains?.jobs.size) throw new Error('진행 중인 실행 환경 작업을 마친 뒤 초기화해 주세요.');
  const all = id === 'all';
  const option = resetOptions.find(item => item.id === id);
  const { response, checkboxChecked } = await dialog.showMessageBox({
    type: 'warning', buttons: [all ? '완전 초기화 후 재시작' : '초기화 후 재시작', '취소'], defaultId: 1, cancelId: 1,
    message: all ? 'ClassTime을 완전히 초기화할까요?' : `${option.label}을(를) 초기화할까요?`,
    detail: all
      ? '이 앱의 모든 프로필 설정, 시작 마법사 기록, 내보내기 위치, 최근 목록, 로그인, 복구 사본·이전 진도, 외부 도구 설정, 캐시·로그와 공유 실행 환경 사본을 지웁니다. 복구 사본에만 있는 작업은 사라집니다. 다른 ClassTime 창을 먼저 닫아 주세요.\n\n직접 저장한 수업·워크스페이스·제출 파일과 외부 DB는 보존됩니다.'
      : option.detail,
    ...(all ? { checkboxLabel: '삭제 범위를 확인했습니다.', checkboxRequired: true } : {})
  }, mainWindow);
  if (response !== 0 || resetPending || updatePending || updatePreparing || mainWindow?.isDestroyed()) return false;
  if (all && !checkboxChecked) throw new Error('완전 초기화 확인 창에서 삭제 범위를 확인해 주세요.');
  dataQuitGuard.assertIdle();
  if (toolchains?.jobs.size) throw new Error('진행 중인 실행 환경 작업을 마친 뒤 초기화해 주세요.');
  resetPending = id;
  setImmediate(() => { if (!mainWindow.isDestroyed()) mainWindow.close(); });
  return true;
});
ipcMain.handle('settings:reset-cancel', event => {
  if (!fromMainWindow(event) || !resetPending) return false;
  resetPending = null;
  return true;
});

function validateName(name) {
  if (typeof name !== 'string' || !name.trim() || name.length > 100) throw new Error('학생 이름을 100자 이내로 입력하세요.');
  return name.trim();
}
function progressFile(lessonId, studentName) {
  if (typeof lessonId !== 'string' || !lessonId || lessonId.length > 100) throw new Error('수업 ID 오류');
  const hash = crypto.createHash('sha256').update(`${lessonId}\0${validateName(studentName)}`).digest('hex');
  return path.join(app.getPath('userData'), 'progress', `${hash}.classprogress`);
}
function writeAtomic(filename, data, json = true) {
  return writeAtomicFile(filename, json ? JSON.stringify(data, null, 2) : data);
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
  const selected = Object.fromEntries(['java', 'python', 'csharp', 'c'].map(language => [language, toolchains?.resolve(language)]));
  const isolation = { requireIsolation: true, junitJar: app.isPackaged ? path.join(process.resourcesPath, 'junit', 'junit-platform-console-standalone-1.14.4.jar') : path.resolve(__dirname, '..', 'vendor', 'junit', 'junit-platform-console-standalone-1.14.4.jar'), ...(process.platform === 'win32' ? {
    sandboxRoot: path.join(app.getPath('userData'), 'isolated-runtime'),
    storeRoot: toolchains?.store.root,
    sandboxHelper: app.isPackaged ? path.join(process.resourcesPath, 'native', 'ClassTimeSandbox.exe') : path.resolve(__dirname, '..', 'native-bin', 'ClassTimeSandbox.exe')
  } : {}), selected, selectForGrading: toolchains && ((language, previous) => toolchains.forGrading(language, previous)) };
  // ClassTime-managed toolchains (docs/RUNTIME_DESIGN.md §4) win over the legacy JDK choice
  // and the vendor folders; the manager itself already falls back to the bundled JDK.
  const managed = language => selected[language]?.root;
  const localJdk = path.resolve(__dirname, '..', 'vendor', 'jdk');
  if (!app.isPackaged) {
    const jdk = managed('java') || externalJdk || (fsSync.existsSync(path.join(localJdk, 'bin', 'java.exe')) ? localJdk : undefined);
    return { ...isolation, ...(jdk ? { jdk } : {}), ...(managed('python') ? { python: managed('python') } : {}), ...(managed('csharp') ? { csharp: managed('csharp') } : {}), ...(managed('c') ? { c: managed('c') } : {}) };
  }
  const vendor = process.resourcesPath;
  // The distributable is checked by scripts/check-toolchains.cjs before packaging.
  const optional = (folder, binary) => fsSync.existsSync(path.join(vendor, folder, binary)) ? path.join(vendor, folder) : undefined;
  return { ...isolation, jdk: managed('java') || externalJdk || path.join(vendor, 'jdk'), python: managed('python') || optional('python', 'python.exe'),
    c: managed('c') || optional('mingw', path.join('bin', 'gcc.exe')), csharp: managed('csharp') || optional('dotnet', 'dotnet.exe') };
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
      language === 'python' ? toolchains.python : language === 'csharp' ? toolchains.csharp : toolchains.c && path.join(toolchains.c, 'bin');
    const paths = [...(subdir ? [subdir] : []), ...(!bundled ? (process.env.PATH || '').split(path.delimiter) : [])];
    const available = names.every(name => paths.some(dir => dir && fsSync.existsSync(path.join(dir, name + exe))));
    const resolved = toolchains?.resolve(language);
    return [language, { available, label: LANGUAGES[language].label, ...(resolved ? { managed: resolved } : {}) }];
  }));
}
async function initToolchains() {
  const { ToolchainManager, defaultStoreRoot } = require('../core/toolchain/manager.cjs');
  const bundled = app.isPackaged ? { java: path.join(process.resourcesPath, 'jdk') } : { java: path.resolve(__dirname, '..', 'vendor', 'jdk') };
  try {
    toolchains = await new ToolchainManager({ root: defaultStoreRoot({ fallback: app.getPath('userData') }), bundled }).init();
  } catch (error) {
    // A broken store must not block learning with the bundled/legacy runtime.
    console.error('[ClassTime] 실행 환경 저장소를 열지 못했습니다.', error);
    settingsService?.log(`실행 환경 저장소 오류: ${error.message}`);
    toolchains = null;
  }
}
// Custom window frame: ClassTime draws its own title bar (menus, title, drag region); Windows keeps
// the caption buttons as an overlay so Snap Layouts, double-click maximise and Windows 11 rounded
// corners keep working. The renderer reports its theme colours so the buttons match (window:chrome).
const TITLEBAR_HEIGHT = 35;
function windowChrome() {
  if (process.platform !== 'win32') return {};
  const icon = path.join(__dirname, 'icons', ROLE === 'teacher' ? 'teacher.ico' : 'student.ico');
  return { icon, titleBarStyle: 'hidden', titleBarOverlay: { color: '#181818', symbolColor: '#cccccc', height: TITLEBAR_HEIGHT }, roundedCorners: true };
}
function allowPanelWindows(win) {
  win.webContents.setWindowOpenHandler(({ url, frameName }) => {
    if (url !== 'about:blank' || !/^classtime-panel-[a-z-]{1,40}$/.test(frameName)) return { action: 'deny' };
    return { action: 'allow', overrideBrowserWindowOptions: {
      minWidth: 300, minHeight: 220, autoHideMenuBar: true, backgroundColor: '#171b24', icon: APP_ICON
    } };
  });
  win.webContents.on('did-create-window', child => {
    child.removeMenu();
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    child.webContents.on('will-frame-navigate', event => event.preventDefault());
  });
}
// Every page (main window, review, preview, panel pop-outs, IDE coach): no developer tools in installed apps
// (Ctrl+Shift+I, F12 or a menu would otherwise open them), and no navigation away from the page it was
// loaded with — a link or script cannot turn a ClassTime window into some other page with the same bridge.
app.on('web-contents-created', (_event, contents) => {
  if (app.isPackaged) contents.on('devtools-opened', () => contents.closeDevTools());
  contents.on('will-navigate', (event, url) => {
    try {
      const target = new URL(url), current = new URL(contents.getURL());
      if (target.protocol === current.protocol && target.host === current.host && target.pathname === current.pathname) return;
    } catch { /* malformed: block */ }
    event.preventDefault();
  });
});
const COLOR = /^#[0-9a-f]{6}$/i;
ipcMain.handle('window:chrome', (event, payload) => {
  try { require('./ipc-security.cjs').assertAppCaller(event,trustedAppPages); } catch { return false; }
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || process.platform !== 'win32' || typeof win.setTitleBarOverlay !== 'function') return false;
  const color = COLOR.test(payload?.color) ? payload.color : '#181818', symbolColor = COLOR.test(payload?.symbolColor) ? payload.symbolColor : '#cccccc';
  win.setTitleBarOverlay({ color, symbolColor, height: TITLEBAR_HEIGHT });
  return true;
});

async function registerHandlers() {
  const guardedIpc = require('./ipc-security.cjs').guardTeacherIpc(ipcMain, ROLE, trustedTeacherContents, trustedAppPages);
  require('./clipboard-ipc.cjs').registerClipboardHandlers(guardedIpc, clipboard, () => mainWindow);
  settingsService = require('./settings-ipc.cjs').registerSettingsHandlers(guardedIpc, dialog, { userData: app.getPath('userData'), role: ROLE,
    version: app.getVersion(), toolchainStatus, getWorkspaceFilename: () => { try { return workspaceApi?.getFilename(); } catch { return null; } } });
  fileDialogs = settingsService.dialogs;
  await initToolchains();
  javaLanguageServer = new JavaLanguageServer({ userData: app.getPath('userData'), packaged: app.isPackaged,
    resourcePath: process.resourcesPath, projectPath: path.resolve(__dirname, '..') });
  guardedIpc.handle('java:lsp:status', () => javaLanguageServer.status());
  guardedIpc.handle('java:lsp:open', (_event, data) => javaLanguageServer.open(data));
  guardedIpc.handle('java:lsp:complete', (_event, data) => javaLanguageServer.complete(data));
  guardedIpc.handle('java:lsp:definition', (_event, data) => javaLanguageServer.definition(data));
  guardedIpc.handle('java:lsp:close', (_event, data) => javaLanguageServer.closeDocument(data));
  csharpCompletion = new CSharpCompletionServer({ userData: app.getPath('userData'), getToolchains });
  guardedIpc.handle('csharp:completion:open', (_event, data) => csharpCompletion.open(data));
  guardedIpc.handle('csharp:completion:complete', (_event, data) => csharpCompletion.complete(data));
  guardedIpc.handle('csharp:completion:definition', (_event, data) => csharpCompletion.definition(data));
  guardedIpc.handle('csharp:completion:close', () => { csharpCompletion.close(); return true; });
  // Eclipse / Visual Studio projects for problems solved in an external IDE (docs/COMPETITION_DESIGN.md §3).
  externalIde = require('./external-ide-ipc.cjs').createExternalIdeService({
    userData: app.getPath('userData'), documents: app.getPath('documents'),
    coach: info => require('./ide-coach.cjs').showIdeCoach(info),
    javac: () => {
      const root = toolchains?.resolve('java')?.root;
      const exe = root && path.join(root, 'bin', process.platform === 'win32' ? 'javac.exe' : 'javac');
      return exe && fsSync.existsSync(exe) ? exe : null;
    }
  });
  require('./external-ide-ipc.cjs').registerExternalIdeHandlers(guardedIpc, dialog, externalIde);
  // Competition DB authoring: DDL inspection, database creation, Excel import (docs/COMPETITION_DESIGN.md §4).
  dbService = require('./db-ipc.cjs').registerDbHandlers(guardedIpc, dialog, { userData: app.getPath('userData'), log: settingsService.log });
  // Competition DB environment check (docs/COMPETITION_DESIGN.md §5): read-only, one engine at a time.
  const dbChecker = require('../core/db/env-check.cjs').createDbEnvironmentChecker();
  let dbCheckRunning = null;
  guardedIpc.handle('dbcheck:run', async (_event, payload) => {
    const engine = payload?.engine;
    if (engine !== 'mssql' && engine !== 'mysql') throw new Error('지원하지 않는 DB입니다.');
    if (dbCheckRunning) throw new Error('DB 점검이 이미 진행 중입니다.');
    dbCheckRunning = engine;
    try { return engine === 'mssql' ? await dbChecker.checkMssql() : await dbChecker.checkMysql(); }
    catch (error) { settingsService.log(`DB 점검 오류 (${engine}): ${error.message}`); throw error; }
    finally { dbCheckRunning = null; }
  });
  if (toolchains) require('./toolchain-ipc.cjs').registerToolchainHandlers(guardedIpc, dialog, toolchains, { log: settingsService.log, appVersion: `ClassTime ${app.getVersion()}` });
  else for (const channel of ['toolchain:overview', 'toolchain:install', 'toolchain:import', 'toolchain:import-folder', 'toolchain:cancel', 'toolchain:activate', 'toolchain:verify', 'toolchain:remove']) {
    guardedIpc.handle(channel, () => { throw new Error('실행 환경 저장소를 열지 못했습니다. 앱 설정 > 고급의 오류 로그를 확인하세요.'); });
  }
  guardedIpc.handle('app:info', () => ({ role: ROLE, version: app.getVersion(), packaged: app.isPackaged, ...(collaborationReviewEnabled ? { collaborationReview: true } : {}) }));
  guardedIpc.handle('lesson:open', () => chooseOpen('classtime', normalizeLesson));
  guardedIpc.handle('toolchains:select-jdk', async () => {
    const choice = await dialog.showOpenDialog({ properties: ['openDirectory'] });
    if (choice.canceled || !choice.filePaths[0]) return null;
    if (toolchains) {
      // The chosen JDK is copied into ClassTime's private store, so later changes or removal
      // of the original installation cannot break lessons.
      const found = toolchains.detector.inspectFolder('java', choice.filePaths[0]).find(item => item.complete);
      if (!found) throw new Error('bin/java와 bin/javac가 있는 JDK 폴더를 선택하세요.');
      const record = await toolchains.importDetected('java', found.root, found.version, { manual: true });
      await toolchains.activate('java', record.id);
      return { path: record.root, javaVersion: `Java ${record.version} (ClassTime 전용 사본)`, compilerVersion: record.smoke?.output || '' };
    }
    const candidate = choice.filePaths[0], suffix = process.platform === 'win32' ? '.exe' : '';
    const [java, javac] = await Promise.all(['java', 'javac'].map(name => runBinary(path.join(candidate, 'bin', name + suffix), ['-version'], app.getPath('userData'), '', 5000)));
    if (java.error || javac.error || java.exitCode !== 0 || javac.exitCode !== 0 || java.timedOut || javac.timedOut) throw new Error('bin/java와 bin/javac를 실행할 수 있는 JDK 폴더를 선택하세요.');
    externalJdk = candidate; await writeAtomic(path.join(app.getPath('userData'), 'java-runtime.json'), { jdk: candidate });
    return { path: candidate, javaVersion: java.stderr || java.stdout, compilerVersion: javac.stderr || javac.stdout };
  });
  // The OS protected store (DPAPI through safeStorage on Windows) keeps this PC's secrets: a remembered student
  // login and the teacher workspace's recovery private key. safeStorage is checked lazily, so this can be built
  // before the role branch and shared by both apps.
  const keyring = { available: () => safeStorage.isEncryptionAvailable(),
    encrypt: buffer => safeStorage.encryptString(buffer.toString('base64')),
    decrypt: buffer => Buffer.from(safeStorage.decryptString(buffer), 'base64') };
  if (ROLE === 'student') {
    // Student work lives in each .classtime file (docs/FILE_FORMAT.md). A login remembered on this PC is kept
    // with the Windows protected store (DPAPI through safeStorage): only this Windows account can read it.
    learning = require('./learning-ipc.cjs').registerLearningHandlers(guardedIpc, fileDialogs, app.getPath('userData'), getToolchains, externalIde, dbService,
      { keyring, documents: app.getPath('documents'), shell: require('electron').shell });
    guardedIpc.handle('file:drop', async (event, paths) => {
      if (!fromMainWindow(event)) return null;
      await require('./file-drop-security.cjs').validateDroppedPaths(paths, { role: ROLE });
      return learning.dropLesson(event, paths[0]);
    });
    const launched = lessonArgument(process.argv); if (launched) learning.openPath(launched);
    guardedIpc.handle('toolchains:status', toolchainStatus);
    guardedIpc.handle('progress:load', async (_event, { lessonId, studentName }) => {
      try {
        const raw = JSON.parse(await fs.readFile(progressFile(lessonId, studentName), 'utf8'));
        return raw.lessonId === lessonId && raw.studentName === studentName ? raw : null;
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw new Error('진도 파일을 읽을 수 없습니다. 파일 복구가 필요할 수 있습니다.');
      }
    });
    guardedIpc.handle('progress:save', async (_event, payload) => {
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
    guardedIpc.handle('code:run', (_event, p) => executeCode({ ...p, toolchains: getToolchains() }));
    guardedIpc.handle('code:grade', (_event, p) => gradeCode({ ...p, toolchains: getToolchains() }));
    guardedIpc.handle('result:save', async (_event, p) => {
      const lesson = normalizeLesson(p.lesson);
      const result = createResult({ lesson, studentName: p.studentName, codes: p.codes, grades: p.grades });
      const safe = result.studentName.replace(/[^\p{L}\p{N}_-]/gu, '_').slice(0, 60);
      return chooseSave('classresult', `${safe}_제출.classresult`, result);
    });
  } else {
    const promptPassword = require('./workspace-password-prompt.cjs').createWorkspacePasswordPrompt({ BrowserWindow, ipcMain, getParent: () => mainWindow });
    workspaceApi = require('./workspace-ipc.cjs').registerWorkspaceHandlers(guardedIpc, fileDialogs, getToolchains, app.getPath('userData'), undefined, externalIde, dbService, require('electron').shell, keyring, promptPassword);
    const gradebook = gradebookApi = require('./gradebook-ipc.cjs').registerGradebookHandlers(guardedIpc, fileDialogs, workspaceApi, getToolchains, dbService, keyring, app.getPath('userData'));
    async function importDroppedResults(event, targets, workspace = null) {
      try {
        return { workspace, submissions: await gradebook.importResults(event, workspaceApi.getFilename(), targets) };
      } catch (error) {
        return { workspace, submissions: [{ error: error.message }] };
      }
    }
    // Null when the user cancelled the password or the leftover edit lock question.
    const openWorkspaceFile = async target => {
      const workspace = await workspaceApi.openPath(target);
      return workspace ? { workspace } : null;
    };
    guardedIpc.handle('file:drop', async (event, targets) => {
      if (!fromMainWindow(event)) return null;
      await require('./file-drop-security.cjs').validateDroppedPaths(targets, { role: ROLE });
      if (targets.length === 1 && /\.classworkspace$/i.test(targets[0])) return openWorkspaceFile(targets[0]);
      if (!targets.every(target => /\.classresult$/i.test(target))) {
        throw new Error('.classworkspace 파일 한 개 또는 .classresult 제출 파일만 함께 놓아 주세요.');
      }
      if (workspaceApi.hasOpenWorkspace()) return importDroppedResults(event, targets);
      const workspace = await workspaceApi.chooseWorkspace('제출을 가져올 워크스페이스 선택');
      return workspace ? importDroppedResults(event, targets, workspace) : null;
    });
    let launchFile = teacherFileArgument(process.argv);
    guardedIpc.handle('teacher:launch-file', async event => {
      if (event.sender !== mainWindow?.webContents || !launchFile) return null;
      const target = path.resolve(launchFile);
      launchFile = null;
      if (/\.classworkspace$/i.test(target)) return openWorkspaceFile(target);
      const workspace = await workspaceApi.chooseWorkspace(`${path.basename(target)} 제출을 가져올 워크스페이스 선택`);
      if (!workspace) return null;
      return importDroppedResults(event, [target], workspace);
    });
    // 과제 확인: one submission opens in its own window (one window per submission; reopening focuses it).
    const reviewWindows = new Map();
    guardedIpc.handle('teacher:open-review', (event, p) => {
      const id = String(p?.id || '');
      if (!/^[\w-]{1,128}$/.test(id)) throw new Error('제출 ID 오류');
      const existing = reviewWindows.get(id);
      if (existing && !existing.isDestroyed()) { if (existing.isMinimized()) existing.restore(); existing.focus(); return true; }
      const review = new BrowserWindow({ width: 1360, height: 900, minWidth: 900, minHeight: 600, backgroundColor: '#171b24', autoHideMenuBar: true,
        title: 'ClassTime 과제 확인', icon: APP_ICON, ...windowChrome(),
        webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, devTools: !app.isPackaged } });
      trustedTeacherContents.add(review.webContents);
      trustedAppPages.set(review.webContents, 'teacher');
      reviewWindows.set(id, review);
      review.on('closed', () => reviewWindows.delete(id));
      review.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      review.loadURL(`${appPageUrl('teacher')}#review=${encodeURIComponent(id)}`).catch(() => { if (!review.isDestroyed()) review.close(); });
      return true;
    });
    require('./preview-ipc.cjs').registerPreviewHandlers(guardedIpc, workspaceApi, getToolchains, parent => {
      const preview = new BrowserWindow({ parent, width: 1280, height: 900, minWidth: 960, minHeight: 640, backgroundColor: '#1e1e1e', autoHideMenuBar: true, ...windowChrome(),
        webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, devTools: !app.isPackaged, additionalArguments: ['--classtime-preview'] } });
      trustedAppPages.set(preview.webContents, 'preview');
      allowPanelWindows(preview);
      preview.loadURL(appPageUrl('student')).catch(async error => {
        if (preview.isDestroyed()) return;
        await dialog.showMessageBox({ type: 'error', message: '학생 미리보기를 열 수 없습니다.', detail: error.message }, preview);
        preview.close();
      });
      return preview;
    });
    // The old JSON lesson editor and result viewer are gone: lessons are published as .classtime from the
    // workspace, and .classresult files are imported into the gradebook (docs/FILE_FORMAT.md).
  }
  // Optional AI help (docs/AI_ASSIST.md): sign-in in 앱 설정, teacher authoring help, the student tutor pop-up.
  localAi = createOllamaManager({
    directory: path.join(app.getPath('userData'), 'ollama'),
    port: ROLE === 'teacher' ? 11536 : 11535,
    onProgress: payload => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('ai:local-progress', payload); },
    onState: payload => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('ai:local-state', payload); }
  });
  aiService = require('./ai-ipc.cjs').registerAiHandlers(guardedIpc, { userData: app.getPath('userData'), role: ROLE, safeStorage, shell: require('electron').shell, BrowserWindow, localAi, dialog,
    getMainWindow: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null), learning, log: message => settingsService?.log(message), appIcon: APP_ICON });
  // Optional ClassTime online account. Requests use their own in-memory session, so the renderer's
  // default session stays fully offline (configureOffline). Tokens never reach a renderer.
  const cloudSession = session.fromPartition('classtime-cloud-api', { cache: false });
  cloudSession.setPermissionRequestHandler((_w, _p, callback) => callback(false));
  let cloudGrading, gradingLoginGeneration;
  cloudServices = require('./cloud/ipc.cjs').createCloudServices({ role: ROLE, version: app.getVersion(), packaged: app.isPackaged,
    userData: app.getPath('userData'), safeStorage, fetch: (url, init) => cloudSession.fetch(url, init), isOnline: () => net.isOnline(),
    log: message => settingsService?.log(message),
    // A new operator announcement joins the window's 알림 센터 (src/shared/notification-center.mjs). When the
    // person is in another program, the taskbar button blinks until they come back.
    onServiceNotice: () => {
      const win = openMainWindow();
      if (!win || win.isFocused()) return;
      win.flashFrame(true);
      win.once('focus', () => { if (!win.isDestroyed()) win.flashFrame(false); });
    },
    notify: payload => {
      if(collaborationReviewEnabled)workspaceApi?.checkActiveCloudAccess?.({offline:payload?.status?.connectivity==='offline'});
      cloudWorkspaceSync?.handleAccountChange?.(cloudServices.auth.getAccountId?.() || null);
      cloudWorkspaceSync?.handleConnectivityChange?.(payload?.status?.connectivity);
      const nextGradingGeneration = cloudServices.auth.getLoginGeneration();
      if (nextGradingGeneration !== gradingLoginGeneration) {
        gradingLoginGeneration = nextGradingGeneration;
        cloudGrading?.service.handleAccountChange();
      }
      cloudEnrollment?.service?.handleAccountChange?.();
      cloudLearning?.service?.handleAccountChange?.(cloudServices.auth.getAccountId?.() || null);
      cloudLearning?.service?.handleConnectivityChange?.(payload?.status?.connectivity);
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('cloud:changed', payload);
    } });
  require('./cloud/ipc.cjs').registerCloudHandlers(guardedIpc, { services: cloudServices, shell: require('electron').shell });
  if (ROLE === 'teacher' && workspaceApi) {
    collaborationReviewEnabled = registerLocalCollaborationReview({
      ipc:guardedIpc,workspaceApi,services:cloudServices,userData:app.getPath('userData'),
      fetch:(url,init)=>cloudSession.fetch(url,init),version:app.getVersion(),
      packaged:app.isPackaged,role:ROLE,env:process.env,isolatedProfile:collaborationReviewIsolatedProfile
    });
    cloudWorkspaceSync = require('./cloud/sync/engine.cjs').createCloudWorkspaceSyncEngine({
      auth: cloudServices.auth,
      api: cloudServices.api,
      status: cloudServices.status,
      collaborationReview: collaborationReviewEnabled,
      // The editor promises that edits of an online lecture are saved online by themselves.
      autoSyncDefault: !collaborationReviewEnabled,
      userData: app.getPath('userData'),
      log: message => settingsService?.log(message),
      onEvent: payload => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('cloud:workspace-event', payload);
          mainWindow.webContents.send('cloud:workspace-changed', payload);
        }
      }
    });
    if(collaborationReviewEnabled){
      workspaceApi.setOnReviewInvalidated(payload=>{
        if(mainWindow&&!mainWindow.isDestroyed())mainWindow.webContents.send('cloud:workspace-changed',{reviewAccessInvalidated:payload});
      });
      // Short-lived permission checks are local-review only. No overlapping
      // revalidation for the same open file and no background production traffic.
      const reviewCheck=setInterval(()=>{void workspaceApi.revalidateActiveCloudAccess().catch(()=>{});},5000);
      reviewCheck.unref?.();
      app.once('before-quit',()=>clearInterval(reviewCheck));
    }
    cloudWorkspaceSync.recoverOnStartup();
    cloudServices.status.setQueueProvider(() => cloudWorkspaceSync.getQueueSummary());
    workspaceApi.setOnSaved(saved => cloudWorkspaceSync.notifyLocalSave(saved));
    require('./cloud/sync/ipc.cjs').registerCloudWorkspaceHandlers(guardedIpc, { engine: cloudWorkspaceSync, workspaceApi, dialog: fileDialogs, reviewAuth: collaborationReviewEnabled ? cloudServices.auth : null });
    require('./cloud/publish/ipc.cjs').registerCloudPublishHandlers(guardedIpc, { api: cloudServices.api, auth: cloudServices.auth, syncEngine: cloudWorkspaceSync, workspaceApi, log: message => settingsService?.log(message), onEvent: payload => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('cloud:publish-event', payload); } });
    // Phase 6C: online submission management and official regrading with the shared core/gradebook.cjs engine.
    cloudGrading = require('./cloud/grading/ipc.cjs').registerCloudGradingHandlers(guardedIpc, { api: cloudServices.api, auth: cloudServices.auth, syncEngine: cloudWorkspaceSync, workspaceApi, gradebookApi, getToolchains, dbService, dialog: fileDialogs, appVersion: app.getVersion(), log: message => settingsService?.log(message), onEvent: payload => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('cloud:grading-event', payload); } });
  }
  if (ROLE === 'student' && learning) {
    ({ cloudEnrollment, cloudLearning } = require('./cloud/student-ipc.cjs').registerStudentCloudHandlers(guardedIpc, {
      services: cloudServices,
      userData: app.getPath('userData'),
      learning,
      log: message => settingsService?.log(message),
      onEnrollmentEvent: payload => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('cloud:enrollment-event', payload); },
      onLearningEvent: payload => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('cloud:learning-event', payload); }
    }));
  }
}
// Renderer pages stay offline. The main process handles app updates, requested toolchain downloads
// and optional AI requests. Running and grading never use the network.
function configureOffline() {
  const sess = session.defaultSession;
  sess.setPermissionRequestHandler((_w, _p, callback) => callback(false));
  sess.setPermissionCheckHandler(() => false);
  sess.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (_details, callback) => callback({ cancel: true }));
}
// R6: "ClassTime Student.exe --install-runtime <pack.ctpack> [--allow-unverified]" for school IT admins.
// No window; result in the exit code (0 ok · 1 failed · 2 bad arguments/pack · 3 unverified items left out)
// and in install-runtime.log next to the toolchain store.
async function installRuntimeFromCommandLine(file) {
  const { ToolchainManager, defaultStoreRoot } = require('../core/toolchain/manager.cjs');
  const root = defaultStoreRoot({ fallback: app.getPath('userData') });
  const lines = [`[${new Date().toISOString()}] ClassTime ${app.getVersion()} --install-runtime ${file || ''}`];
  const say = line => { lines.push(line); try { process.stdout.write(`${line}\n`); } catch {} };
  let code = 0;
  try {
    if (!file || !fsSync.existsSync(file)) { say('팩 파일이 없습니다. 사용법: --install-runtime <파일.ctpack> [--allow-unverified]'); code = 2; }
    else {
      const manager = await new ToolchainManager({ root }).init();
      let outcome;
      try { outcome = await manager.installPack(path.resolve(file), { allowUnverified: process.argv.includes('--allow-unverified') }); }
      catch (error) { say(`팩을 읽지 못했습니다: ${error.message}`); code = 2; }
      for (const r of outcome?.results || []) {
        say(`${r.status.padEnd(9)} ${r.language} ${r.version}${r.verified ? ' (공식 배포본 확인)' : ''}${r.error ? ` — ${r.error}` : ''}`);
        if (r.status === 'failed') code = 1;
        else if (r.status === 'skipped' && code === 0) code = 3;
      }
    }
  } catch (error) { say(`오류: ${error.message}`); code = 1; }
  try { await fs.mkdir(root, { recursive: true }); await fs.appendFile(path.join(root, 'install-runtime.log'), lines.join('\n') + '\n'); } catch {}
  app.exit(code);
}
app.whenReady().then(async () => {
  require('./app-menu.cjs').installAppMenu({ Menu, packaged: app.isPackaged });
  const installArgument = process.argv.indexOf('--install-runtime');
  if (installArgument >= 0) { await installRuntimeFromCommandLine(process.argv[installArgument + 1]); return; }
  let resetNotice = null;
  try {
    // Remove the marker before parsing: a damaged marker must fail once, not on every launch.
    const text = await fs.readFile(resetMarker(), 'utf8');
    await fs.unlink(resetMarker());
    const id = JSON.parse(text);
    const userData = app.getPath('userData');
    const failures = await applyReset(resetSelection(id), {
      userData,
      clearProfiles: () => session.defaultSession.clearStorageData({ storages: ['localstorage'] }),
      clearCache: () => session.defaultSession.clearCache(),
      clearRuntimes: () => clearManagedRuntimes(userData)
    });
    resetNotice = failures.length
      ? { type: 'warning', message: '일부 항목을 초기화하지 못했습니다.', detail: failures.map(({ label, message }) => `${label} — ${message}`).join('\n') }
      : { type: 'info', message: id === 'all' ? 'ClassTime을 완전히 초기화했습니다.' : '선택한 항목을 초기화했습니다.' };
  } catch (error) {
    if (error.code !== 'ENOENT') resetNotice = { type: 'error', message: '초기화를 적용할 수 없습니다.', detail: error.message };
  }
  try {
    const preferences = JSON.parse(await fs.readFile(path.join(app.getPath('userData'), 'java-runtime.json'), 'utf8'));
    if (typeof preferences.jdk === 'string' && preferences.jdk.length <= 1000) externalJdk = preferences.jdk;
  } catch (error) { if (error.code !== 'ENOENT') console.warn('Java 환경 설정을 읽지 못해 기본 환경을 사용합니다.'); }
  const distRoot = path.resolve(__dirname, '..', 'dist');
  protocol.handle('classtime', request => {
    try {
      const url = new URL(request.url);
      if (url.host !== 'app' || url.username || url.password) return new Response('Not found', { status: 404 });
      const resource = path.resolve(distRoot, decodeURIComponent(url.pathname.slice(1)));
      if (!resource.startsWith(distRoot + path.sep) || !require('./app-page.cjs').canServeAppResource(ROLE,distRoot,resource)) return new Response('Forbidden', { status: 403 });
      return net.fetch(pathToFileURL(resource).href);
    } catch { return new Response('Bad request', { status: 400 }); }
  });
  configureOffline();
  await registerHandlers();
  // The app remains available for reading/editing if a previous sandbox cannot be recovered.
  // Protected execution checks the same journal again before allocating a drive.
  try {
    await require('../core/windows-sandbox.cjs').recoverSandbox(getToolchains().sandboxHelper);
    const recovered=await require('../core/temp-recovery.cjs').recoverHostMetadata();
    if(recovered.removed)settingsService?.log('이전 실행 임시 정보 '+recovered.removed+'개 정리');
  } catch (error) { settingsService?.log(error.message); }
  const win = mainWindow = new BrowserWindow({
    width: 1380, height: 900, minWidth: 960, minHeight: 640, backgroundColor: '#1e1e1e', ...windowChrome(),
    title: APP_TITLE,
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, devTools: !app.isPackaged }
  });
  trustedAppPages.set(win.webContents, ROLE);
  if (ROLE === 'teacher') trustedTeacherContents.add(win.webContents);
  win.on('close', event => {
    if (dataQuitGuard.prevent(event)) {
      resetPending = null;
      if (updatePending) { updatePending = null; updateStage = null; updater?.cancelInstall(); }
      if (!win.isDestroyed()) win.setEnabled(true);
    }
  });
  win.on('closed', () => { aiService?.closeTutors?.(); if (resetPending || updatePending) setImmediate(() => app.quit()); });
  allowPanelWindows(win);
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
  if (app.isPackaged && process.platform === 'win32' && process.arch === 'x64'
    && require('./cloud/config.cjs').allowsPublicAppUpdates()) {
    updater = createAppUpdater({ role: ROLE, version: app.getVersion(), directory: path.join(app.getPath('userData'), 'app-updates'),
      onChange: state => { if (!win.isDestroyed()) win.webContents.send('app-update:status', { ...state, supported: true, ...(updateStage ? { installing: true, installStage: updateStage } : {}) }); } });
  }
  await win.loadURL(appPageUrl(ROLE));
  // Remembered account: read from disk now, verified with the server in the background (never blocks start-up).
  cloudServices?.start().catch(error => settingsService?.log(`ClassTime 계정 복구 실패: ${error.message}`));
  // Local AI used last time starts in the background; a failure is reported in AI settings, never as a start-up error.
  localAi?.refresh().then(state => {
    if (state?.autoStart && !state.externalUrl && state.installed) return localAi.start();
  }).catch(error => settingsService?.log(`로컬 AI 자동 시작 실패: ${error.message}`));
  if (updater) {
    const checkForUpdate = () => {
      if (updater.settings().autoCheck !== true) return;
      updater.check().catch(error => settingsService?.log(`프로그램 업데이트 확인 실패: ${error.message}`));
    };
    const initialCheck = setTimeout(checkForUpdate, 5_000);
    const periodicCheck = setInterval(checkForUpdate, 60 * 60_000);
    win.once('closed', () => { clearTimeout(initialCheck); clearInterval(periodicCheck); });
    // A previous install that did not finish: say so, keep the old version usable, and offer a fresh download.
    void (async () => {
      try {
        // Consume the record first so a damaged file is reported once, not on every launch.
        const text = await fs.readFile(updateRecoveryFile(), 'utf8');
        await fs.unlink(updateRecoveryFile()).catch(() => {});
        const recovery = JSON.parse(text);
        if (recovery?.to && recovery.to === app.getVersion()) return;
        const { response } = await dialog.showMessageBox(win, {
          type: 'warning', buttons: ['다시 시도', '나중에'], defaultId: 0, cancelId: 1,
          message: '업데이트 설치를 마치지 못했습니다.',
          detail: `이전 버전(${recovery?.from || '알 수 없음'})으로 계속 실행합니다. 저장한 작업과 설정은 그대로 있습니다.${recovery?.failed ? `\n\n설치 프로그램: ${String(recovery.failed).slice(0, 500)}` : ''}${typeof recovery?.log === 'string' ? `\n\n설치 기록: ${recovery.log.slice(0, 500)}` : ''}`
        });
        if (response === 0) updater.check({ manual: true }).catch(error => settingsService?.log(`업데이트 재시도 실패: ${error.message}`));
      } catch (error) { if (error.code !== 'ENOENT') settingsService?.log(`업데이트 복구 정보를 읽지 못했습니다: ${error.message}`); }
    })();
  }
  if (resetNotice) void dialog.showMessageBox({ ...resetNotice, buttons: ['닫기'] }, win);
  // Developer tools only in explicit debug sessions.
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
}).catch(async error => {
  try { await dialog.showMessageBox({ type: 'error', message: 'ClassTime을 시작할 수 없습니다.', detail: error.message || String(error), buttons: ['닫기'] }); }
  finally { app.quit(); }
});
// The open .classtime file is written before quitting.
let quitting = false;
function relaunchArguments() {
  const fileArgument = ROLE === 'teacher' ? teacherFileArgument : lessonArgument;
  return process.argv.slice(1).filter(arg => !fileArgument(['', arg]));
}
// 종료 시 업데이트: a fully downloaded update installs when the person closes the app, after their work is saved.
async function installUpdateOnQuit() {
  if (!updater || updatePending || updatePreparing || resetPending) return;
  if (updater.settings().installOnQuit !== true || updater.state()?.status !== 'ready') return;
  if (toolchains?.jobs.size) return;
  updatePreparing = true;
  try { updatePending = await updater.prepareInstaller(); }
  catch (error) {
    settingsService?.log(`종료 시 업데이트 준비 실패: ${error.message}`);
    await dialog.showMessageBox({ type: 'error', message: '업데이트를 준비하지 못했습니다.', detail: `${error.message}\n\n이전 버전으로 계속 사용할 수 있습니다.`, buttons: ['닫기'] }).catch(() => {});
  } finally { updatePreparing = false; }
}
app.on('before-quit', event => {
  if (dataQuitGuard.prevent(event)) {
    quitting = false; resetPending = null;
    if (updatePending) { updatePending = null; updateStage = null; updater?.cancelInstall(); }
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setEnabled(true);
    return;
  }
  javaLanguageServer?.stop();
  csharpCompletion?.close();
  localAi?.dispose().catch(() => {});
  if (quitting) return;
  const pageOpen = mainWindow && !mainWindow.isDestroyed();
  const installOnQuit = !!updater && !updatePending && !resetPending && updater.settings().installOnQuit === true && updater.state()?.status === 'ready';
  if (!learning && !pageOpen && !installOnQuit) return;
  // The renderer's last keystrokes are not in the file until it flushes. Quit used to skip that
  // whenever the window was still open, so a forced quit dropped the last edit.
  event.preventDefault(); quitting = true;
  const page = pageOpen
    ? mainWindow.webContents.executeJavaScript('window.__classtimeFlush?.()', true)
    : Promise.resolve();
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('작업 저장 시간이 초과되었습니다.')), 10_000); });
  Promise.race([page.then(() => learning?.close()), timeout])
    .then(() => installUpdateOnQuit())
    .then(() => app.quit(), async error => {
      settingsService?.log(`종료 전 작업 저장 실패: ${error.message}`);
      if (updatePending || installOnQuit) {
        updatePending = null; updateStage = null;
        updater?.cancelInstall();
      }
      if (!mainWindow || mainWindow.isDestroyed()) { app.quit(); return; }
      quitting = false;
      mainWindow.setEnabled(true);
      await dialog.showMessageBox({ type: 'error', message: '작업을 저장하지 못했습니다.', detail: error.message, buttons: ['닫기'] }, mainWindow);
    }).finally(() => clearTimeout(timer));
});
// The installer must run after this process is gone: Windows cannot replace a running .exe. So the installer is
// started detached and this process quits at once. Inno Setup relaunches the new version [Run] (Tasks: relaunch),
// and a recovery marker lets the next start explain a failed install and offer a retry.
app.on('will-quit', event => {
  if (resetClosing) { event.preventDefault(); return; }
  if (updatePending) {
    event.preventDefault();
    if (updateLaunching) return;
    updateLaunching = true;
    const installer = updatePending;
    const relaunch = updater?.settings().relaunchAfterInstall !== false;
    const log = path.join(app.getPath('userData'), 'app-update-install.log');
    const marker = { from: app.getVersion(), to: installer.version, file: installer.file, log, at: new Date().toISOString() };
    void (async () => {
      try {
        await writeAtomic(updateRecoveryFile(), JSON.stringify(marker));
        await installer.verify();
        // Setup shows its own progress window, which stays after this process exits (see installerArguments).
        const args = installerArguments({ directory: path.dirname(process.execPath), relaunch, logFile: log });
        const child = spawn(installer.file, args, INSTALLER_SPAWN_OPTIONS);
        await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
        child.unref();
      } catch (error) {
        await writeAtomic(updateRecoveryFile(), JSON.stringify({ ...marker, failed: error.message })).catch(() => {});
        settingsService?.log(`업데이트 설치를 시작하지 못했습니다: ${error.message}`);
        await dialog.showMessageBox({ type: 'error', buttons: ['닫기'], message: '업데이트 설치를 시작하지 못했습니다.',
          detail: `${error.message}\n\n현재 버전은 그대로 있습니다. ClassTime을 다시 열면 업데이트를 다시 시도할 수 있습니다.` }).catch(() => {});
      } finally { updatePending = null; updateStage = null; updateLaunching = false; app.quit(); }
    })();
    return;
  }
  if (!resetPending) return;
  event.preventDefault();
  resetClosing = true;
  writeAtomic(resetMarker(), resetPending).then(() => {
    app.relaunch({ args: relaunchArguments() });
  }).catch(async error => {
    await dialog.showMessageBox({ type: 'error', message: '초기화를 예약할 수 없습니다.', detail: error.message, buttons: ['닫기'] });
  }).finally(() => { resetPending = null; resetClosing = false; app.quit(); });
});
// quit runs after the cancellable shutdown/update guards, so pending saves keep their leases.
app.on('quit', () => { cloudLearning?.service?.close?.(); cloudWorkspaceSync?.close?.(); workspaceApi?.close(); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
