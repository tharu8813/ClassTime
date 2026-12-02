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

const MARKER = '.classtime';
// Folder names on Windows: no reserved characters, no trailing dot/space, bounded length.
function safeName(value, fallback = 'ClassTime') {
  const cleaned = String(value || '').normalize('NFC').replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 60);
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(cleaned) || !cleaned ? fallback : cleaned;
}

/** Eclipse cannot import a project from its command line, so the one-time import is shown step by step. */
function eclipseImportGuide(projectDir, name) {
  return [
    'Eclipse가 열리면 메뉴에서 File › Import... 를 선택합니다.',
    'General › Existing Projects into Workspace를 선택하고 [Next]를 누릅니다.',
    `Select root directory 옆의 [Browse...]를 눌러 다음 폴더를 선택합니다: ${projectDir}`,
    `Projects 목록에 ${name}이(가) 체크되어 있는지 확인하고 [Finish]를 누릅니다.`,
    '가져오기는 처음 한 번만 하면 됩니다. 다음부터는 Eclipse를 열면 프로젝트가 그대로 있습니다.'
  ];
}

function createExternalIdeService({ userData, documents, launch = (exe, args) => { const child = spawn(exe, args, { detached: true, stdio: 'ignore', windowsHide: false }); child.on('error', () => {}); child.unref(); },
  detect = { visualStudio: detectVisualStudio, eclipse: detectEclipse } } = {}) {
  const settingsFile = path.join(userData, 'external-ide.json');
  async function readSettings() { try { return JSON.parse(await fs.readFile(settingsFile, 'utf8')); } catch { return {}; } }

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

  async function open({ owner, workspace, lesson, problem, sources }) {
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
      written: written.written.length, kept: written.kept.length, launched: false, warnings: [], guide: [] };
    if (language === 'csharp') {
      result.ide = ide.visualStudio;
      result.warnings.push(...(ide.visualStudio.problems || []));
      if (ide.visualStudio.found && ide.visualStudio.devenv) { launch(ide.visualStudio.devenv, [written.open]); result.launched = true; }
    } else {
      result.ide = ide.eclipse;
      if (problem.externalIde.java?.windowBuilder !== false) result.warnings.push(...(ide.eclipse.problems || []));
      else result.warnings.push(...(ide.eclipse.problems || []).filter(p => !p.includes('WindowBuilder')));
      if (ide.eclipse.found) { launch(ide.eclipse.exe, ['-data', eclipseWorkspace]); result.launched = true; }
      result.eclipseWorkspace = eclipseWorkspace;
      // Eclipse keeps imported projects in .metadata; before the first import it has no record of this one.
      const imported = fsSync.existsSync(path.join(eclipseWorkspace, '.metadata', '.plugins', 'org.eclipse.core.resources', '.projects', project.name));
      if (!imported) result.guide = eclipseImportGuide(root, project.name);
    }
    if (!result.launched) result.warnings.unshift(language === 'csharp' ? 'Visual Studio를 찾지 못해 프로젝트 폴더만 만들었습니다.' : 'Eclipse를 찾지 못해 프로젝트 폴더만 만들었습니다. 앱 설정에서 Eclipse 위치를 지정하세요.');
    return result;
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
