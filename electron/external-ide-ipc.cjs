'use strict';
// "외부 IDE로 풀이" (docs/COMPETITION_DESIGN.md §3): create the problem's real project and open
// it in Visual Studio / Eclipse. Students and teachers (preview) share this service.
//
// Layout under Documents\ClassTime\Projects\<owner>\<workspace>\
//   eclipse-workspace\<ProjectName>\   Java — the Eclipse workspace holds the project folder
//   <ProjectName>\<ProjectName>.sln    C#   — a normal Visual Studio solution folder
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const { buildProject, materializeProject, projectName } = require('../core/external-ide/project.cjs');
const { gradingFiles } = require('../core/external-ide/project-sync.cjs');
const { detectVisualStudio, detectEclipse } = require('../core/external-ide/ide-detect.cjs');
const { resolveSettings } = require('../core/workspace.cjs');
const { writeAtomic } = require('../core/atomic-file.cjs');
const { ensureEclipseImportPlugin, parseImportResult, projectRegistered, workspaceLocked, IMPORT_MARKER, IMPORT_RESULT } = require('../core/external-ide/eclipse-import.cjs');

const MARKER = '.classtime';
const runFile = promisify(execFile);

function launchDetached(exe, args) {
  const child = spawn(exe, args, { detached: true, stdio: 'ignore', windowsHide: false });
  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.once('spawn', () => { child.unref(); resolve(child); });
  });
}

// A launcher can hand the project to another instance. Keep the folder until that editor is gone too.
async function editorRunning(exe) {
  if (process.platform !== 'win32') return false;
  const image = path.basename(exe);
  const { stdout } = await runFile(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tasklist.exe'),
    ['/fi', `IMAGENAME eq ${image}`, '/fo', 'csv', '/nh'], { windowsHide: true, timeout: 5000 });
  return stdout.split(/\r?\n/).some(line => line.toLowerCase().startsWith(`"${image.toLowerCase()}",`));
}
// Folder names on Windows: no reserved characters, no trailing dot/space, bounded length.
function safeName(value, fallback = 'ClassTime') {
  const cleaned = String(value || '').normalize('NFC').replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 60);
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(cleaned) || !cleaned ? fallback : cleaned;
}

/** Shown when automatic import cannot register the project. Eclipse menus follow the IDE language, so both are named. */
function eclipseImportGuide(projectDir, name) {
  return [
    'Eclipse 메뉴에서 File › Import… (파일 › 가져오기…)를 선택합니다.',
    'General › Existing Projects into Workspace(일반 › 작업 공간으로 기존 프로젝트 가져오기)를 선택하고 [Next]를 누릅니다.',
    `Select root directory(루트 디렉터리 선택) 옆 [Browse…]로 다음 폴더를 선택합니다: ${projectDir}`,
    `목록에 ${name}이(가) 체크되어 있는지 확인하고 [Finish]를 누릅니다.`,
    '가져오기는 이 프로젝트에서 처음 한 번만 하면 됩니다.'
  ];
}

function efCoachSteps(problem) {
  const database = problem.externalIde?.database;
  const name = database?.name || '문제의 데이터베이스';
  return [
    '솔루션 탐색기에서 프로젝트를 마우스 오른쪽 단추로 클릭합니다.',
    '추가 › 새 항목…에서 ADO.NET 엔티티 데이터 모델을 고르고 [추가]를 누릅니다.',
    '데이터베이스의 EF 디자이너를 선택합니다.',
    database?.engine === 'mysql'
      ? `MySQL용 EF6 데이터 공급자가 설치되어 있는지 확인하고, 새 연결에서 MySQL 서버(localhost:3306)와 데이터베이스 ${name}을 선택합니다. 연결 정보는 교사의 안내를 따릅니다.`
      : `새 연결에서 서버 이름은 .\\SQLEXPRESS, 인증은 SQL Server 인증, 사용자는 sa 입니다. 데이터베이스는 ${name} 입니다.`,
    '포함할 테이블을 고르고 [마침]을 누릅니다. 이 안내는 문제마다 한 번만 표시됩니다.'
  ];
}

function createExternalIdeService({ userData, documents, launch = launchDetached, isEditorRunning = editorRunning,
  detect = { visualStudio: detectVisualStudio, eclipse: detectEclipse }, coach = () => {}, prepareEclipse, javac } = {}) {
  const settingsFile = path.join(userData, 'external-ide.json');
  const projectsDir = path.join(documents, 'ClassTime', 'Projects');
  const watches = new Map();
  async function readSettings() { try { return JSON.parse(await fs.readFile(settingsFile, 'utf8')); } catch { return {}; } }
  const prepare = prepareEclipse || (exe => ensureEclipseImportPlugin({ eclipseExe: exe, userData, javac }));

  async function status({ framework } = {}) {
    const saved = await readSettings();
    return { visualStudio: await detect.visualStudio({ framework }), eclipse: detect.eclipse({ saved: saved.eclipse || null }) };
  }
  async function setEclipse(exe) {
    const info = require('../core/external-ide/ide-detect.cjs').inspectEclipse(exe);
    if (!info || path.basename(exe).toLowerCase() !== 'eclipse.exe') throw new Error('eclipse.exe 파일을 선택하세요.');
    await writeAtomic(settingsFile, JSON.stringify({ ...(await readSettings()), eclipse: exe }));
    return detect.eclipse({ saved: exe });
  }

  /**
   * @param owner   folder label (student "1반 3번 홍길동" or "교사 미리보기")
   * @param sources current files of the problem (student's latest code or the teacher's starter files)
   */
  /** Where the problem's project folder is (C5 sync), without creating anything. ready = made by ClassTime for this problem. */
  function locate({ owner, workspace, lesson, problem }) {
    if (!problem.externalIde?.enabled) throw new Error('외부 IDE 풀이가 켜진 문제가 아닙니다.');
    const language = resolveSettings(workspace, lesson, problem).language, name = projectName(problem, language);
    const base = path.join(projectsDir, safeName(owner), `${safeName(workspace.title)}-${safeName(workspace.id.slice(0, 8))}`);
    const eclipseWorkspace = path.join(base, 'eclipse-workspace');
    const root = language === 'java' ? path.join(eclipseWorkspace, name) : path.join(base, name);
    let ready = false;
    try {
      const marker = JSON.parse(fsSync.readFileSync(path.join(root, MARKER), 'utf8'));
      ready = marker.problemId === problem.id && marker.workspaceId === workspace.id;
    } catch {}
    return { language, name, root, eclipseWorkspace, ready, exists: fsSync.existsSync(root) };
  }

  async function removeProject({ owner, workspace, lesson, problem }, expectedRoot) {
    const place = locate({ owner, workspace, lesson, problem });
    const relative = path.relative(projectsDir, place.root);
    if (!place.ready || place.root !== expectedRoot || !relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('임시 프로젝트 폴더를 확인할 수 없습니다.');
    const actual = await fs.realpath(place.root), base = await fs.realpath(projectsDir);
    if (path.relative(path.join(base, relative), actual)) throw new Error('프로젝트 폴더가 다른 위치에 연결되어 있습니다.');
    await fs.rm(place.root, { recursive: true, maxRetries: 3, retryDelay: 200 });
  }

  async function open({ owner, workspace, lesson, problem, sources, snapshot = null, trackExit = false, notify = () => {} }) {
    const { language, root, eclipseWorkspace } = locate({ owner, workspace, lesson, problem });
    const project = buildProject({ workspace, lesson, problem, sources });
    // A folder made for a different problem with the same project name is never reused.
    const markerFile = path.join(root, MARKER);
    const existing = fsSync.existsSync(markerFile);
    if (existing) {
      let marker;
      try { marker = JSON.parse(await fs.readFile(markerFile, 'utf8')); } catch {
        throw new Error(`프로젝트 폴더의 ClassTime 표시 파일이 손상되었습니다. 폴더를 옮기거나 지운 뒤 다시 시도하세요.\n${root}`);
      }
      if (!marker || typeof marker !== 'object') throw new Error(`프로젝트 폴더의 ClassTime 표시 파일이 손상되었습니다. 폴더를 옮기거나 지운 뒤 다시 시도하세요.\n${root}`);
      if (marker.problemId !== problem.id || marker.workspaceId !== workspace.id) throw new Error(`같은 프로젝트 이름(${project.name})을 쓰는 다른 문제의 폴더가 이미 있습니다. 교사에게 프로젝트 이름을 바꿔 달라고 요청하세요.\n${root}`);
    } else if (fsSync.existsSync(root) && (await fs.readdir(root)).length) {
      throw new Error(`ClassTime이 만들지 않은 폴더가 이미 있습니다. 폴더를 옮기거나 지운 뒤 다시 시도하세요.\n${root}`);
    }
    if (!existing && snapshot) {
      const restored = gradingFiles({ workspace, lesson, problem, sources, snapshot });
      // Snapshot restoration includes C# binary libraries. Do not convert them to text,
      // and keep the generated IDE settings/JARs when absent from the snapshot.
      const restoredPaths = new Set(restored.map(file => file.path.toLowerCase()));
      const retained = project.files.filter(file => (Buffer.isBuffer(file.data) || file.path.startsWith('.settings/')) && !restoredPaths.has(file.path.toLowerCase()));
      project.files = [...retained, ...restored.map(file => ({ path: file.path,
        data: Buffer.isBuffer(file.data) ? file.data
          : language === 'csharp' && /\.(cs|resx|config|settings)$/i.test(file.path) ? '\uFEFF' + file.content.replace(/\n/g, '\r\n') : file.content }))];
    }
    const written = existing && trackExit ? { open: path.resolve(root, project.open), written: [], kept: [] } : await materializeProject(project, root);
    if (!existing) {
      await fs.mkdir(root, { recursive: true });
      await fs.writeFile(markerFile, JSON.stringify({ workspaceId: workspace.id, problemId: problem.id, createdAt: new Date().toISOString() }), { flag: 'wx' });
    }

    const result = { language, kind: project.kind, name: project.name, root, open: written.open, created: written.written.length > 0 && written.kept.length === 0,
      written: written.written.length, kept: written.kept.length, launched: false, warnings: [], guide: [], importing: false };
    let child, executable;
    if (language === 'csharp') {
      const visualStudio = result.ide = await detect.visualStudio({ framework: problem.externalIde.csharp?.framework });
      result.warnings.push(...(visualStudio.problems || []));
      if (visualStudio.found && visualStudio.devenv) {
        executable = visualStudio.devenv;
        child = await launch(executable, [written.open]);
        result.launched = true;
      }
      if (result.launched && ['mysql', 'mssql'].includes(problem.externalIde.database?.engine) && problem.externalIde.csharp?.efModel !== 'provided') await showEfCoach(workspace, problem)
        .catch(error => result.warnings.push(`EF 모델 안내를 표시하지 못했습니다. ${error.message}`));
    } else {
      const eclipse = result.ide = detect.eclipse({ saved: (await readSettings()).eclipse || null });
      result.eclipseWorkspace = eclipseWorkspace;
      if (problem.externalIde.java?.windowBuilder !== false) result.warnings.push(...(eclipse.problems || []));
      else result.warnings.push(...(eclipse.problems || []).filter(item => !item.includes('WindowBuilder')));
      const registered = projectRegistered(eclipseWorkspace, project.name);
      let prepared = { ok: false, reason: '' };
      if (!registered && eclipse.found) prepared = (await prepare(eclipse.exe)) || { ok: false, reason: '준비 실패' };
      const locked = workspaceLocked(eclipseWorkspace);
      if (registered) result.imported = true;
      else if (!eclipse.found) result.guide = eclipseImportGuide(root, project.name);
      else if (!prepared.ok) {
        result.guide = eclipseImportGuide(root, project.name);
        result.warnings.push(`프로젝트를 자동으로 열지 못했습니다${prepared.reason ? ` (${prepared.reason})` : ''}. 아래 순서로 한 번 가져오세요.`);
      } else {
        await fs.mkdir(eclipseWorkspace, { recursive: true });
        const marker = path.join(eclipseWorkspace, IMPORT_MARKER), resultFile = path.join(eclipseWorkspace, IMPORT_RESULT);
        try { await fs.unlink(resultFile); } catch { /* no previous result */ }
        await fs.writeFile(marker, root);
        result.importing = true;
      }
      if (eclipse.found) {
        executable = eclipse.exe;
        if (!locked) {
          const args = ['-data', eclipseWorkspace];
          if (prepared.clean) args.push('-clean');
          child = await launch(executable, args);
          result.launched = true;
        } else result.warnings.push('Eclipse가 이미 이 작업 공간으로 실행 중입니다.');
      }
      if (result.importing) watchImport({ eclipseWorkspace, name: project.name, root, notify });
      else if (eclipse.found && result.guide.length) coach({ ide: 'eclipse', title: 'Eclipse에서 프로젝트 가져오기', steps: result.guide });
      result.reused = locked && !!executable;
    }
    const eclipseBusy = language === 'java' && workspaceLocked(eclipseWorkspace);
    if (!result.launched && !eclipseBusy) result.warnings.unshift(language === 'csharp' ? 'Visual Studio를 찾지 못해 프로젝트 폴더만 만들었습니다.' : 'Eclipse를 찾지 못해 프로젝트 폴더만 만들었습니다. 앱 설정에서 Eclipse 위치를 지정하세요.');
    if (trackExit && (result.launched || result.reused)) result.isClosed = async () => {
      if (child?.pid && child.exitCode === null && child.signalCode === null) return false;
      if (language === 'java' && workspaceLocked(eclipseWorkspace)) return false;
      return !(await isEditorRunning(executable));
    };
    return result;
  }

  async function showEfCoach(workspace, problem) {
    const key = `${workspace.id}:${problem.id}`;
    const saved = await readSettings();
    if (saved.efCoach?.[key]) return;
    await writeAtomic(settingsFile, JSON.stringify({ ...saved, efCoach: { ...saved.efCoach, [key]: new Date().toISOString() } }));
    coach({ ide: 'visualstudio', title: '엔티티 데이터 모델 만들기', steps: efCoachSteps(problem) });
  }

  function watchImport({ eclipseWorkspace, name, root, notify }) {
    const previous = watches.get(eclipseWorkspace);
    if (previous) clearInterval(previous);
    const started = Date.now();
    const limit = workspaceLocked(eclipseWorkspace) ? 8_000 : 90_000;
    const timer = setInterval(() => {
      let parsed = null;
      try { parsed = parseImportResult(fsSync.readFileSync(path.join(eclipseWorkspace, IMPORT_RESULT), 'utf8')); } catch { /* not written yet */ }
      const registered = projectRegistered(eclipseWorkspace, name);
      if (parsed?.ok || registered) {
        clearInterval(timer); watches.delete(eclipseWorkspace);
        notify({ watchId: root, imported: true });
        return;
      }
      if (parsed?.ok === false || Date.now() - started > limit) {
        clearInterval(timer); watches.delete(eclipseWorkspace);
        const guide = eclipseImportGuide(root, name);
        notify({ watchId: root, imported: false, guide });
        coach({ ide: 'eclipse', title: 'Eclipse에서 프로젝트 가져오기', steps: guide });
      }
    }, 400);
    timer.unref?.();
    watches.set(eclipseWorkspace, timer);
  }

  return { status, setEclipse, open, locate, removeProject, projectName };
}

function registerExternalIdeHandlers(ipcMain, dialog, service) {
  ipcMain.handle('externalide:status', (_event, payload) => service.status({ framework: payload?.framework }));
  ipcMain.handle('externalide:nuget-offline', async (_event, payload) => {
    const { lockedPackages, resolveLockedNuget, prepareOfflineCache } = require('../core/external-ide/nuget-offline.cjs');
    const request = { lockText: payload?.lockText, framework: payload?.framework, declared: payload?.declared };
    lockedPackages(request.lockText, request.framework, request.declared);
    if (payload.mode === 'check') {
      const result = await resolveLockedNuget(request);
      return { packages: result.dependencies.map(({ id, version }) => ({ id, version })) };
    }
    if (!['prepare', 'import', 'export'].includes(payload.mode)) throw new Error('지원하지 않는 오프라인 패키지 작업입니다.');
    if (payload.mode === 'prepare') return prepareOfflineCache(request);
    const selected = await dialog.showOpenDialog({ title: payload.mode === 'export' ? '오프라인 NuGet 패키지를 복사할 폴더 선택' : '오프라인 NuGet 패키지 폴더 선택', properties: ['openDirectory'] });
    if (selected.canceled || !selected.filePaths[0]) return null;
    return prepareOfflineCache({ ...request, ...(payload.mode === 'export' ? { destinationRoot: selected.filePaths[0] } : { sourceRoot: selected.filePaths[0] }) });
  });
  ipcMain.handle('externalide:nuget-lock', async (_event, payload) => {
    const selection = await dialog.showOpenDialog({ title: 'Visual Studio packages.lock.json 선택', properties: ['openFile'], filters: [{ name: 'NuGet 잠금 파일', extensions: ['json'] }] });
    if (selection.canceled || !selection.filePaths[0]) return null;
    const filename = selection.filePaths[0];
    if (path.basename(filename).toLowerCase() !== 'packages.lock.json') throw new Error('packages.lock.json 파일을 선택하세요.');
    if ((await fs.stat(filename)).size > 600_000) throw new Error('잠금 파일 크기 제한 초과');
    const bytes = await fs.readFile(filename);
    const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (content.length > 150_000) throw new Error('잠금 파일 크기 제한 초과');
    require('../core/external-ide/nuget-offline.cjs').lockedPackages(content, payload?.framework, payload?.declared);
    return content;
  });
  ipcMain.handle('externalide:choose-eclipse', async () => {
    const choice = await dialog.showOpenDialog({ title: 'eclipse.exe 선택', properties: ['openFile'], filters: [{ name: 'Eclipse', extensions: ['exe'] }] });
    if (choice.canceled || !choice.filePaths[0]) return null;
    return service.setEclipse(choice.filePaths[0]);
  });
}

module.exports = { createExternalIdeService, registerExternalIdeHandlers, safeName, eclipseImportGuide };
