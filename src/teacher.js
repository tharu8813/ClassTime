import * as monaco from 'monaco-editor/editor';
import 'monaco-editor/features/register.all';
import 'monaco-editor/languages/definitions/java/register';
import 'monaco-editor/languages/definitions/python/register';
import 'monaco-editor/languages/definitions/cpp/register';
import 'monaco-editor/languages/definitions/csharp/register';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import { el, action, clear, showError } from './shared/dom.mjs';
import { createIdeShell } from './shared/ide-shell.mjs';
import './workspace.css';
import { renderTeacherWorkspace, flushWorkspace, disposeWorkspaceEditor } from './teacher-workspace.mjs';
import { renderGradebook, disposeGradebook } from './teacher-gradebook.mjs';
import { registerJavaCompletion } from './java-completion.mjs';
import { registerLanguageAssist } from './language-assist.mjs';
import { readIdeSettings } from './shared/ide-settings.mjs';
import { applySyntaxTheme } from './shared/editor-style.mjs';
import { openAppSettings } from './shared/app-settings.mjs';
import { renderRuntimePack } from './shared/runtime-settings.mjs';
import { showFirstRunWizard } from './shared/startup-wizard.mjs';
self.MonacoEnvironment = { getWorker: () => new EditorWorker() };
registerJavaCompletion(monaco);
registerLanguageAssist(monaco);
applySyntaxTheme(monaco, readIdeSettings());

// Two places: the workspace (lessons, problems, tests, grading rules, publishing .classtime files) and the
// official gradebook (importing .classresult files, re-grading, approvals). docs/FILE_FORMAT.md
const MODE_LABELS = { workspace: '워크스페이스', gradebook: '공식 성적' };
const MODE_ICONS = { workspace: 'folder', gradebook: 'chart' };
const root = document.getElementById('app');
let mode, ide = null, disposePack = () => {};
function layout() {
  disposeWorkspaceEditor();
  disposeGradebook();
  disposePack(); disposePack = () => {};
  ide?.dispose(); clear(root);
  const authoring = mode === 'workspace';
  ide = createIdeShell({ role: 'teacher', roleLabel: '교사용',
    views: authoring ? ['explorer', 'workspace', 'run', 'packs'] : ['packs'],
    panels: authoring ? ['console', 'diagnostics'] : [] });
  const packHost = ide.view('packs');
  if (packHost) disposePack = renderRuntimePack(packHost, {
    compact: true,
    onOpenSettings: () => openAppSettings({ role: 'teacher', focus: 'runtime' })
  });
  const tabs = el('nav', 'mode-switch');
  tabs.setAttribute('aria-label', '교사 작업 전환');
  for (const [id, label] of Object.entries(MODE_LABELS)) {
    const tab = action(label, () => switchMode(id), `switch-tab ${mode === id ? 'active' : ''}`, MODE_ICONS[id]);
    if (mode === id) tab.setAttribute('aria-current', 'page');
    tabs.append(tab);
  }
  ide.navigation.append(tabs);
  ide.setStatus('offline', '오프라인', { side: 'right', tone: 'ok', icon: 'offline', title: '모든 기능이 인터넷 없이 동작합니다.' });
  if (mode === 'workspace') renderTeacherWorkspace(ide, monaco);
  else {
    const host = el('div', 'ide-page-host view-enter');
    ide.editorArea.append(host);
    ide.setMenus([viewMenu(), gotoMenu()]);
    renderGradebook(host, monaco).catch(showError);
  }
  root.append(ide.element);
}
const switchMode = async next => { if (next === mode) return; await flushWorkspace(); mode = next; layout(); };
// Every mode gets the same view and navigation menus, so the menu bar is never empty
// and the command palette (Ctrl+Shift+P) can reach each command by name.
function viewMenu() {
  return { label: '보기', items: [
    { label: '명령 팔레트', shortcut: 'Ctrl+Shift+P', run: () => ide.openPalette() },
    ...(mode === 'workspace' ? [
      { label: '사이드 패널 접기/펼치기', shortcut: 'Ctrl+B', run: () => ide.toggleSidebar() },
      { label: '하단 패널 접기/펼치기', shortcut: 'Ctrl+J', run: () => ide.togglePanel() },
      { label: '사이드 패널 좌우 이동', run: () => ide.dockSidebar(ide.settings.panelSide === 'left' ? 'right' : 'left') },
      { separator: true },
      { label: '수업과 문제', run: () => ide.showView('explorer') },
      { label: '실행 환경 팩', run: () => ide.showView('packs') }
    ] : [
      { label: '실행 환경 팩', run: () => ide.showView('packs') }
    ])
  ] };
}
function gotoMenu() {
  return { label: '이동', items: Object.entries(MODE_LABELS)
    .map(([id, label]) => ({ label, checked: mode === id, run: () => switchMode(id) })) };
}
// Layout shortcuts are registered once at boot so re-rendering never stacks listeners.
window.addEventListener('keydown', event => {
  if (!ide || !event.ctrlKey || event.shiftKey || event.altKey) return;
  if (event.key === 'b') { event.preventDefault(); ide.toggleSidebar(); }
  if (event.key === 'j') { event.preventDefault(); ide.togglePanel(); }
});
window.addEventListener('classtime:settings', event => { applySyntaxTheme(monaco, event.detail.settings); });
showFirstRunWizard('teacher').then(() => {
  mode = readIdeSettings().teacherStart;
  layout();
}).catch(showError);
