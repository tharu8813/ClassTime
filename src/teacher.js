import { initializeEditor } from './shared/editor-bootstrap.mjs';
import { api, el, action, clear, showError, toast, confirmAction } from './shared/dom.mjs';
import { createIdeShell } from './shared/ide-shell.mjs';
import './workspace.css';
import './shared/context-menu.css';
import { renderTeacherWorkspace, flushWorkspace, withWorkspaceSwitch, disposeWorkspaceEditor, hasOpenWorkspace, onWorkspaceStateChange, aiWorkspaceContext, applyAiWorkspace,
  saveAiWorkspace, restoreAiWorkspace, checkAiWorkspaceTarget, revealAiWorkspaceTarget, setOpenedWorkspace, setPreferOnline,
  onlineManageContext, notePublication } from './teacher-workspace.mjs';
import { renderOnlineManage, leaveManageModeOnClose, ONLINE_MANAGE_PAGES, ONLINE_MANAGE_LABELS } from './teacher-online-manage.mjs';
import { createAiAssistant } from './shared/ai-assistant.mjs';
import { renderGradebook, disposeGradebook, GRADEBOOK_PAGES } from './teacher-gradebook.mjs';
import { renderReviewWindow } from './teacher-review.mjs';
import { readIdeSettings, writeIdeSettings } from './shared/ide-settings.mjs';
import { applySyntaxTheme } from './shared/editor-style.mjs';
import { openAppSettings } from './shared/app-settings.mjs';
import { renderRuntimePack } from './shared/runtime-settings.mjs';
import { showFirstRunWizard } from './shared/startup-wizard.mjs';
import { startLoginGate } from './shared/login-screen.mjs';
import { startNotificationCenter } from './shared/notification-center.mjs';
import { enableFileDrop } from './shared/file-drop.mjs';
const { monaco, javaLsp, csharpLsp } = initializeEditor(api);
applySyntaxTheme(monaco, readIdeSettings());

// Two places: the workspace (lessons, problems, tests, grading rules, publishing .classtime files) and the
// second mode, which depends on how the lecture is run:
// - offline (PC file): 성적 관리 — importing .classresult files, re-grading, submission history. docs/FILE_FORMAT.md
// - online lecture: 강의 운영 — 게시, 학생, 학습 현황, 제출·채점, 성적표, 공지 (teacher-online-manage.mjs)
const MODE_ICONS = { workspace: 'folder', gradebook: 'chart' };
const isOnlineLecture = () => Boolean(onlineManageContext());
const modeLabel = id => id === 'workspace' ? '워크스페이스' : isOnlineLecture() ? '강의 운영' : '성적 관리';
const MODES = ['workspace', 'gradebook'];
const root = document.getElementById('app');
let mode, ide = null, disposePack = () => {}, gradebookTab = null, gradebook = { show() {} }, assistant = null, clioLauncher = null;
let onlineManage = null;
// The gradebook reads the open workspace's grade database, so it stays disabled until a
// workspace is open. teacher-workspace reports that change from its render pass.
function updateGradebookTab(open = hasOpenWorkspace()) {
  if (!gradebookTab) return;
  gradebookTab.disabled = !open;
  gradebookTab.classList?.toggle('is-disabled', !open);
  gradebookTab.setAttribute('aria-disabled', String(!open));
  const label = modeLabel('gradebook');
  const text = gradebookTab.querySelector?.('.switch-tab-label');
  if (text) text.textContent = label;
  gradebookTab.title = !open ? '워크스페이스를 먼저 열어 주세요.'
    : isOnlineLecture() ? '강의 운영: 게시, 학생, 학습 현황, 채점, 성적표, 공지' : '성적 관리: 제출 파일 가져오기, 공식 채점, 학생별 성적';
}
function updateClioVisibility(open = hasOpenWorkspace()) {
  if (clioLauncher) clioLauncher.hidden = !open;
  if (!open) assistant?.close?.();
}
onWorkspaceStateChange(open => {
  updateGradebookTab(open); updateClioVisibility(open); assistant?.refreshScope();
  if (ide && leaveManageModeOnClose(mode, open)) { mode = 'workspace'; layout(); }
});
function layout() {
  disposeWorkspaceEditor();
  disposeGradebook();
  onlineManage?.dispose?.(); onlineManage = null;
  disposePack(); disposePack = () => {};
  ide?.dispose(); clear(root);
  gradebookTab = null;
  const authoring = mode === 'workspace';
  const online = authoring ? null : onlineManageContext();
  ide = createIdeShell({ role: 'teacher', roleLabel: '교사용', appUpdates: true,
    // 배포 (학생용 수업 파일, 온라인 게시 상태) is its own side view instead of buttons above the editor.
    views: authoring ? ['explorer', 'project', 'distribute', 'workspace', 'run', 'packs'] : online ? [...ONLINE_MANAGE_PAGES] : [...GRADEBOOK_PAGES],
    viewLabels: authoring ? { distribute: '배포' } : online ? { ...ONLINE_MANAGE_LABELS } : {},
    panels: authoring ? ['console', 'diagnostics'] : [],
    // In the gradebook the left menu switches whole pages that fill the window.
    pages: !authoring, onPage: id => (online ? onlineManage : gradebook)?.show(id) });
  const packHost = ide.view('packs');
  if (packHost) disposePack = renderRuntimePack(packHost, {
    compact: true,
    onOpenSettings: () => openAppSettings({ role: 'teacher', focus: 'runtime' })
  });
  // The workspace/gradebook switch lives in the title bar as one segmented control, so the
  // teacher frame does not spend a whole toolbar row on two buttons.
  const tabs = el('nav', 'mode-switch teacher-mode-switch');
  tabs.setAttribute('aria-label', '교사 작업 전환');
  for (const id of MODES) {
    const tab = action('', () => switchMode(id), `switch-tab ${mode === id ? 'active' : ''}`, MODE_ICONS[id]);
    tab.prepend(el('span', 'switch-tab-label', modeLabel(id)));
    if (mode === id) tab.setAttribute('aria-current', 'page');
    if (id === 'gradebook') { gradebookTab = tab; updateGradebookTab(); }
    tabs.append(tab);
  }
  const titleCenter = ide.titlebar?.querySelector?.('.ide-window-title');
  if (titleCenter) ide.titlebar.insertBefore(tabs, titleCenter);
  else ide.navigation.append(tabs);
  // AI 도우미: one floating window for the whole app; the title-bar button opens and closes it.
  clioLauncher = assistant ? assistant.launcher() : null;
  if (clioLauncher) ide.titleActions.prepend(clioLauncher);
  updateClioVisibility();
  if (mode === 'workspace') renderTeacherWorkspace(ide, monaco, javaLsp, csharpLsp);
  else if (online) {
    const host = el('div', 'ide-page-host online-manage-host view-enter');
    ide.editorArea.append(host);
    ide.setMenus([viewMenu(), gotoMenu()]);
    onlineManage = { show() {} };
    renderOnlineManage(host, { ide, controller: onlineManage, context: online, monaco, onPublication: notePublication });
  } else {
    const host = el('div', 'ide-page-host view-enter');
    ide.editorArea.append(host);
    ide.setMenus([viewMenu(), gotoMenu()]);
    gradebook = { show() {} };
    renderGradebook(host, monaco, { ide, controller: gradebook }).catch(showError);
  }
  root.append(ide.element);
  assistant?.mount(ide);
}
const switchMode = async (next, page = null) => {
  if (next === mode) { if (page) ide?.showView(page); return; }
  if (next === 'gradebook' && !hasOpenWorkspace()) {
    toast('성적 관리는 워크스페이스를 연 뒤에 사용할 수 있습니다.', 'info');
    return;
  }
  // Leaving 강의 운영 drops what was typed and not sent (feedback, a score, a notice).
  if (onlineManage?.hasUnsent?.() && !await confirmAction('보내지 않은 내용을 버리고 이동할까요?', '버리고 이동', {
    detail: '아직 보내지 않은 피드백, 점수 또는 공지가 있습니다.', warning: true })) return;
  await flushWorkspace(); mode = next;
  if (page) writeIdeSettings({ ...readIdeSettings(), activeView: page });
  layout();
};
// The 배포 view and the explorer link straight to one page of 강의 운영.
window.addEventListener('classtime:teacher-manage', event => { void switchMode('gradebook', event.detail?.page || null).catch(showError); });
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
      { label: '배포', run: () => ide.showView('distribute') },
      { label: '실행 환경 팩', run: () => ide.showView('packs') }
    ] : onlineManage ? ONLINE_MANAGE_PAGES.map(id => ({ label: ONLINE_MANAGE_LABELS[id], run: () => ide.showView(id) })) : [
      { label: '대시보드', run: () => ide.showView('dashboard') },
      { label: '학생 관리', run: () => ide.showView('students') },
      { label: '제출 기록', run: () => ide.showView('submissions') },
      { label: '통계', run: () => ide.showView('stats') }
    ])
  ] };
}
function gotoMenu() {
  return { label: '이동', items: MODES
    .map(id => ({ label: modeLabel(id), checked: mode === id, disabled: id === 'gradebook' && !hasOpenWorkspace(), run: () => switchMode(id) })) };
}
// Layout shortcuts are registered once at boot so re-rendering never stacks listeners.
window.addEventListener('keydown', event => {
  if (!ide || !event.ctrlKey || event.shiftKey || event.altKey) return;
  if (event.key === 'b') { event.preventDefault(); ide.toggleSidebar(); }
  if (event.key === 'j') { event.preventDefault(); ide.togglePanel(); }
});
window.addEventListener('classtime:settings', event => { applySyntaxTheme(monaco, event.detail.settings); });
// Signing in later (title-bar badge, settings) or choosing offline switches the start screen.
window.addEventListener('classtime:login-screen', event => { setPreferOnline(event.detail?.mode === 'online', { rerender: true }); });
// 과제 확인 window (opened by the gradebook): one submission in the same IDE frame students use.
const reviewId = /^#review=(.+)$/.exec(location.hash)?.[1];
if (reviewId) {
  renderReviewWindow(root, monaco, decodeURIComponent(reviewId)).catch(error => {
    clear(root); root.append(el('p', 'warning-note', `제출을 열 수 없습니다: ${error.message}`));
  });
} else showFirstRunWizard('teacher').then(async () => {
  assistant = createAiAssistant({ getContext: aiWorkspaceContext, applyWorkspace: applyAiWorkspace,
    saveWorkspace: saveAiWorkspace, checkTarget: checkAiWorkspaceTarget,
    restoreWorkspace: async (workspaceId, checkpoint, label) => {
      if (aiWorkspaceContext()?.workspace.id !== workspaceId) return false;
      await switchMode('workspace');
      return restoreAiWorkspace(workspaceId, checkpoint, label);
    },
    revealTarget: async target => {
      if (aiWorkspaceContext()?.workspace.id !== target.workspaceId) return false;
      await switchMode('workspace');
      return revealAiWorkspaceTarget(target);
    },
    openSettings: () => openAppSettings({ role: 'teacher', focus: 'ai' }) });
  const saved = readIdeSettings().teacherStart;
  const launch = await api.invoke?.('teacher:launch-file').catch(error => { showError(error); return null; });
  // Online first: sign in (or choose offline use) before the start screen, unless a file was opened directly.
  const access = launch ? 'offline' : await startLoginGate('teacher');
  setPreferOnline(access === 'online');
  startNotificationCenter('teacher');
  // A saved gradebook start cannot be honoured before a workspace is open; the tab is
  // disabled in that state, so land on the workspace instead.
  mode = saved === 'gradebook' && !hasOpenWorkspace() ? 'workspace' : saved;
  if (launch) {
    setOpenedWorkspace(launch.workspace);
    mode = launch.submissions ? 'gradebook' : 'workspace';
  }
  layout();
  enableFileDrop('워크스페이스(.classworkspace) 또는 제출 파일(.classresult)을 놓으세요.', (names, open) => withWorkspaceSwitch(async () => {
    const importing = names.every(name => /\.classresult$/i.test(name));
    if (!importing && !(names.length === 1 && /\.classworkspace$/i.test(names[0]))) {
      throw new Error('.classworkspace 파일 한 개 또는 .classresult 제출 파일만 함께 놓아 주세요.');
    }
    const progress = message => ide.setStatus('file-drop', message);
    if (importing) progress('제출 가져오는 중…');
    const unsubscribe = importing && api.onVerificationProgress?.(p => progress(`제출 검증 ${p.completed} / ${p.total}`));
    try {
      const result = await open();
      if (!result) return;
      if (result.workspace) setOpenedWorkspace(result.workspace);
      mode = importing ? 'gradebook' : 'workspace';
      layout();
      if (importing) {
        for (const entry of result.submissions) if (entry.error) toast(entry.error, 'error');
        const added = result.submissions.filter(entry => entry.id && !entry.duplicate).length;
        if (added) toast(`제출 ${added}건을 가져왔습니다. 새 학생은 자동 등록됩니다.`, 'success');
        else if (result.submissions.some(entry => entry.duplicate)) toast('이미 가져온 제출입니다.');
      }
    } finally {
      if (unsubscribe) unsubscribe();
      if (importing) progress('');
    }
  }));
  for (const submission of launch?.submissions ?? []) {
    if (submission.error) toast(submission.error, 'error');
    else toast(submission.duplicate ? '이미 가져온 제출입니다.' : '제출 1건을 가져왔습니다.', submission.duplicate ? 'info' : 'success');
  }
}).catch(showError);
