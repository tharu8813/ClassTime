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
const { spawn } = require('node:child_process');
const { buildProject, materializeProject, projectName } = require('../core/external-ide/project.cjs');
const { detectVisualStudio, detectEclipse } = require('../core/external-ide/ide-detect.cjs');
const { resolveSettings } = require('../core/workspace.cjs');
const { writeAtomic } = require('../core/atomic-file.cjs');
const { ensureEclipseImportPlugin, parseImportResult, projectRegistered, workspaceLocked, IMPORT_MARKER, IMPORT_RESULT } = require('../core/external-ide/eclipse-import.cjs');

const MARKER = '.classtime';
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
  const name = database?.engine === 'mssql' && database.name ? database.name : '문제의 데이터베이스';
  return [
    '솔루션 탐색기에서 프로젝트를 마우스 오른쪽 단추로 클릭합니다.',
    '추가 › 새 항목…에서 ADO.NET 엔티티 데이터 모델을 고르고 [추가]를 누릅니다.',
    '데이터베이스의 EF 디자이너를 선택합니다.',
    `새 연결에서 서버 이름은 .\\SQLEXPRESS, 인증은 SQL Server 인증, 사용자는 sa 입니다. 데이터베이스는 ${name} 입니다.`,
    '포함할 테이블을 고르고 [마침]을 누릅니다. 이 안내는 문제마다 한 번만 표시됩니다.'
  ];
}

function createExternalIdeService({ userData, documents, launch = (exe, args) => { const child = spawn(exe, args, { detached: true, stdio: 'ignore', windowsHide: false }); child.on('error', () => {}); child.unref(); },
  detect = { visualStudio: detectVisualStudio, eclipse: detectEclipse }, coach = () => {}, prepareEclipse, javac } = {}) {
  const settingsFile = path.join(userData, 'external-ide.json');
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
    const base = path.join(documents, 'ClassTime', 'Projects', safeName(owner), `${safeName(workspace.title)}-${workspace.id.slice(0, 8)}`);
    const eclipseWorkspace = path.join(base, 'eclipse-workspace');
    const root = language === 'java' ? path.join(eclipseWorkspace, name) : path.join(base, name);
    let ready = false;
    try { ready = JSON.parse(fsSync.readFileSync(path.join(root, MARKER), 'utf8')).problemId === problem.id; } catch {}
    return { language, name, root, eclipseWorkspace, ready };
  }

  async function open({ owner, workspace, lesson, problem, sources, notify = () => {} }) {
    const { language, root, eclipseWorkspace } = locate({ owner, workspace, lesson, problem });
    const project = buildProject({ workspace, lesson, problem, sources });
    // A folder made for a different problem with the same project name is never reused.
    const markerFile = path.join(root, MARKER);
    if (fsSync.existsSync(markerFile)) {
      const marker = JSON.parse(await fs.readFile(markerFile, 'utf8'));
      if (marker.problemId !== problem.id) throw new Error(`같은 프로젝트 이름(${project.name})을 쓰는 다른 문제의 폴더가 이미 있습니다. 교사에게 프로젝트 이름을 바꿔 달라고 요청하세요.\n${root}`);
    } else if (fsSync.existsSync(root) && (await fs.readdir(root)).length) {
      throw new Error(`ClassTime이 만들지 않은 폴더가 이미 있습니다. 폴더를 옮기거나 지운 뒤 다시 시도하세요.\n${root}`);
    }
    const written = await materializeProject(project, root);
    if (!fsSync.existsSync(markerFile)) await fs.writeFile(markerFile, JSON.stringify({ workspaceId: workspace.id, problemId: problem.id, createdAt: new Date().toISOString() }), { flag: 'wx' });

    const ide = await status({ framework: problem.externalIde.csharp?.framework });
    const result = { language, kind: project.kind, name: project.name, root, open: written.open, created: written.written.length > 0 && written.kept.length === 0,
      written: written.written.length, kept: written.kept.length, launched: false, warnings: [], guide: [], importing: false };
    if (language === 'csharp') {
      result.ide = ide.visualStudio;
      result.warnings.push(...(ide.visualStudio.problems || []));
      if (ide.visualStudio.found && ide.visualStudio.devenv) { launch(ide.visualStudio.devenv, [written.open]); result.launched = true; }
      if (result.launched && problem.externalIde.csharp?.efModel !== 'provided') await showEfCoach(workspace, problem);
    } else {
      result.ide = ide.eclipse;
      result.eclipseWorkspace = eclipseWorkspace;
      if (problem.externalIde.java?.windowBuilder !== false) result.warnings.push(...(ide.eclipse.problems || []));
      else result.warnings.push(...(ide.eclipse.problems || []).filter(item => !item.includes('WindowBuilder')));
      const registered = projectRegistered(eclipseWorkspace, project.name);
      let prepared = { ok: false, reason: '' };
      if (!registered && ide.eclipse.found) prepared = (await prepare(ide.eclipse.exe)) || { ok: false, reason: '준비 실패' };
      const locked = workspaceLocked(eclipseWorkspace);
      if (ide.eclipse.found && !locked) {
        const args = ['-data', eclipseWorkspace];
        if (prepared.clean) args.push('-clean');
        launch(ide.eclipse.exe, args);
        result.launched = true;
      } else if (locked) result.warnings.push('Eclipse가 이미 이 작업 공간으로 실행 중입니다.');
      if (registered) result.imported = true;
      else if (!ide.eclipse.found) result.guide = eclipseImportGuide(root, project.name);
      else if (!prepared.ok) {
        result.guide = eclipseImportGuide(root, project.name);
        result.warnings.push(`프로젝트를 자동으로 열지 못했습니다${prepared.reason ? ` (${prepared.reason})` : ''}. 아래 순서로 한 번 가져오세요.`);
        if (result.launched || locked) coach({ ide: 'eclipse', title: 'Eclipse에서 프로젝트 가져오기', steps: result.guide });
      } else {
        await fs.mkdir(eclipseWorkspace, { recursive: true });
        const marker = path.join(eclipseWorkspace, IMPORT_MARKER), resultFile = path.join(eclipseWorkspace, IMPORT_RESULT);
        try { await fs.unlink(resultFile); } catch { /* no previous result */ }
        await fs.writeFile(marker, root);
        result.importing = true;
        watchImport({ eclipseWorkspace, name: project.name, root, notify });
      }
    }
    const eclipseBusy = language === 'java' && workspaceLocked(eclipseWorkspace);
    if (!result.launched && !eclipseBusy) result.warnings.unshift(language === 'csharp' ? 'Visual Studio를 찾지 못해 프로젝트 폴더만 만들었습니다.' : 'Eclipse를 찾지 못해 프로젝트 폴더만 만들었습니다. 앱 설정에서 Eclipse 위치를 지정하세요.');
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

  return { status, setEclipse, open, locate, projectName };
}

function registerExternalIdeHandlers(ipcMain, dialog, service) {
  ipcMain.handle('externalide:status', (_event, payload) => service.status({ framework: payload?.framework }));
  ipcMain.handle('externalide:choose-eclipse', async () => {
    const choice = await dialog.showOpenDialog({ title: 'eclipse.exe 선택', properties: ['openFile'], filters: [{ name: 'Eclipse', extensions: ['exe'] }] });
    if (choice.canceled || !choice.filePaths[0]) return null;
    return service.setEclipse(choice.filePaths[0]);
  });
}

module.exports = { createExternalIdeService, registerExternalIdeHandlers, safeName, eclipseImportGuide };
