import { bindContextMenu, menuAction, buttonMenuAction, buttonMenuActions, copyMenuAction, textMenuActions, visibleText } from './context-menu.mjs';
import { el, clear, showError, iconButton, appendAppBrand, createToastHost, normalizeStatusTone } from './dom.mjs';
import { svgIcon } from './icons.mjs';
import { readIdeSettings, writeIdeSettings, applyIdeChrome, matchesShortcut, PANEL_TABS, SIDE_VIEWS, watchIdeSettings, syncWindowChrome } from './ide-settings.mjs';
import { openAppSettings } from './app-settings.mjs';
import { createCommandPalette, isCommandDisabled } from './command-palette.mjs';
import { mountAppUpdateButton } from './app-update.mjs';
import { mountCloudAccountButton, openCloudAccountDialog } from './cloud-account.mjs';
import { mountNotificationButton } from './notification-center.mjs';
import { openUsageGuide } from './usage-guide.mjs';
import { openStartupWizard } from './startup-wizard.mjs';

// A single IDE frame for both roles: menu bar, activity bar, dockable side panel,
// editor area with file tabs, bottom output panel and a status bar (REWORK 5.1, Q38).
const PANEL_LABELS = { console: '콘솔', problems: '문제 설명', tests: '테스트 결과', diagnostics: '진단', database: 'DB' };
const VIEW_ICONS = { explorer: 'folder', project: 'folderOpen', properties: 'settings', tests: 'checkCircle', workspace: 'settings', packs: 'box',
  dashboard: 'chart', students: 'user', submissions: 'file', stats: 'checkCircle', distribute: 'export',
  'online-publish': 'cloud', 'online-students': 'user', 'online-live': 'chart', 'online-grading': 'checkCircle', 'online-gradebook': 'file', 'online-notices': 'bell' };
const PANEL_ICONS = { console: 'terminal', problems: 'book', tests: 'checkCircle', diagnostics: 'warning', database: 'database' };
const VIEW_LABELS = { explorer: '탐색기', properties: '속성', tests: '테스트', run: '실행', workspace: '워크스페이스 설정', packs: '실행 환경 팩',
  dashboard: '대시보드', students: '학생 관리', submissions: '제출 기록', stats: '통계' };

const frameButton = (icon, label, handler, className = '') => iconButton(icon, label, handler, `ide-icon-button ${className}`);

export function updateTabs(bodies, buttons, active) {
  for (const [id, body] of bodies) body.hidden = id !== active;
  for (const [id, button] of buttons) {
    button.classList.toggle('active', id === active);
    button.setAttribute('aria-selected', String(id === active));
    button.tabIndex = id === active ? 0 : -1;
  }
}

export function bindTabKeys(container, buttons, { vertical = false, select }) {
  container.addEventListener('keydown', event => {
    const ordered = [...container.children];
    const entries = [...buttons].filter(([, button]) => !button.hidden).sort(([, a], [, b]) => ordered.indexOf(a) - ordered.indexOf(b));
    const index = entries.findIndex(([, button]) => button === event.target);
    if (index < 0 || event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey) return;
    const previous = vertical ? 'ArrowUp' : 'ArrowLeft';
    const next = vertical ? 'ArrowDown' : 'ArrowRight';
    const target = event.key === 'Home' ? 0 : event.key === 'End' ? entries.length - 1
      : event.key === previous ? index - 1 : event.key === next ? index + 1 : null;
    if (target === null) return;
    event.preventDefault();
    const [id, button] = entries[(target + entries.length) % entries.length];
    select(id);
    button.focus();
  });
}

function dragHandle(className, onMove, onDone, orientation, onStart) {
  const handle = el('div', `ide-splitter ${className}`);
  handle.setAttribute('role', 'separator');
  handle.setAttribute('aria-orientation', orientation);
  handle.setAttribute('aria-label', orientation === 'vertical' ? '사이드 패널 너비 조절' : '하단 패널 높이 조절');
  handle.tabIndex = 0;
  let active = false, origin = null;
  const move = event => { if (active) { onMove(event, origin); event.preventDefault?.(); } };
  const stop = () => { if (!active) return; active = false; origin = null; handle.classList.remove('is-dragging'); document.body.classList?.remove('ide-dragging'); onDone(); };
  handle.addEventListener('mousedown', event => {
    if (active || (event.button !== undefined && event.button !== 0)) return;
    origin = onStart?.(event); active = true; handle.classList.add('is-dragging'); document.body.classList?.add('ide-dragging'); event.preventDefault?.();
  });
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', stop);
  window.addEventListener('blur', stop);
  handle.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.ctrlKey || event.altKey || event.metaKey) return;
    const previous = orientation === 'vertical' ? 'ArrowLeft' : 'ArrowUp';
    const next = orientation === 'vertical' ? 'ArrowRight' : 'ArrowDown';
    const step = event.key === previous ? -16 : event.key === next ? 16 : 0;
    if (!step) return;
    event.preventDefault?.();
    onMove({ keyStep: step });
    onDone();
  });
  return { handle, release: () => {
    if (active) document.body.classList?.remove('ide-dragging');
    active = false; origin = null; handle.classList.remove('is-dragging');
    globalThis.window?.removeEventListener?.('blur', stop);
    globalThis.window?.removeEventListener?.('mousemove', move);
    globalThis.window?.removeEventListener?.('mouseup', stop);
  } };
}

export function addStatementSplitter(row, statement, { side = 'left', defaultWidth = 50 } = {}) {
  const initialWidth = readIdeSettings().statementWidth;
  let width = initialWidth ?? defaultWidth;
  const fromLeft = side === 'left';
  const split = dragHandle('ide-splitter-vertical', event => {
    const rect = row.getBoundingClientRect();
    const rowWidth = rect.right - rect.left;
    if (rowWidth <= 0) return;
    const statementRect = statement.getBoundingClientRect();
    const next = event.keyStep === undefined
      ? fromLeft ? event.clientX - rect.left : rect.right - event.clientX
      : statementRect.right - statementRect.left + (fromLeft ? event.keyStep : -event.keyStep);
    width = Math.max(25, Math.min(70, Math.round(100 * next / rowWidth)));
    row.style.setProperty('--statement-width', `${width}%`);
    split.handle.setAttribute('aria-valuenow', String(width));
  }, () => writeIdeSettings({ ...readIdeSettings(), statementWidth: width }), 'vertical');
  split.handle.setAttribute('aria-label', '문제 설명 너비 조절');
  split.handle.setAttribute('aria-valuemin', '25');
  split.handle.setAttribute('aria-valuemax', '70');
  split.handle.setAttribute('aria-valuenow', String(width));
  if (initialWidth !== null) row.style.setProperty('--statement-width', `${initialWidth}%`);
  if (fromLeft) row.append(split.handle);
  else row.insertBefore(split.handle, statement);
  return split.release;
}

// pages: the activity bar switches whole pages (onPage(id)) instead of opening a side panel.
export function createIdeShell({ role, roleLabel, title = 'ClassTime', subtitle = '', menus = [], views = SIDE_VIEWS, panels = PANEL_TABS, pages = false, onPage = null, viewLabels = {}, panelNames = {}, appUpdates = false, studentProblemLayout = false, studentPreview = false } = {}) {
  const settings = readIdeSettings();
  applyIdeChrome(settings);
  if (document.body?.dataset) document.body.dataset.role = role;

  const outer = el('div', 'ide');
  const titlebar = el('header', 'ide-titlebar');
  const brand = el('div', 'ide-brand');
  appendAppBrand(brand, role, { title, preview: roleLabel === '미리보기', logoClass: 'ide-logo', nameClass: 'ide-product' });
  const menubar = el('nav', 'ide-menubar');
  menubar.setAttribute('role', 'menubar');
  menubar.setAttribute('aria-label', '주 메뉴');
  const titleCenter = el('div', 'ide-window-title', subtitle);
  const titleActions = el('div', 'ide-title-actions');
  const openHelp = () => { closeMenus(); openUsageGuide(role, { extraActions: [{ label: '시작 마법사 다시 열기', icon: 'refresh', run: () => openStartupWizard(role) }] }); };
  titleActions.append(frameButton('info', '사용 방법', openHelp),
    frameButton('search', '명령 팔레트', () => { refreshCommands(); palette.open(); }),
    frameButton('settings', '앱 설정', () => openAppSettings({ role })));
  if (!studentPreview) mountNotificationButton(titleActions, { role, className: 'ide-icon-button', before: titleActions.lastChild });
  const stopAppUpdates = appUpdates ? mountAppUpdateButton(titleActions) : null;
  const stopCloudAccount = studentPreview ? null : mountCloudAccountButton(titleActions, { onOpen: () => openCloudAccountDialog({ role }) });
  titlebar.append(brand, menubar, titleCenter, titleActions);
  const navigation = el('div', 'ide-navigation');

  const toasts = createToastHost();

  const body = el('div', 'ide-body');
  const activityBar = el('div', 'ide-activitybar');
  activityBar.setAttribute('role', 'tablist');
  activityBar.setAttribute('aria-label', '사이드 뷰 선택');
  activityBar.setAttribute('aria-orientation', 'vertical');
  const sidebar = el('aside', 'ide-sidebar');
  sidebar.setAttribute('aria-label', '사이드 패널');
  const sidebarTitle = el('div', 'ide-sidebar-title');
  const sidebarHeading = el('span', 'ide-sidebar-heading', '탐색기');
  const sidebarTools = el('div', 'ide-sidebar-tools');
  sidebarTitle.append(sidebarHeading, sidebarTools);
  const sidebarBody = el('div', 'ide-sidebar-body');
  const rightPaneTabs = el('div', 'ide-right-pane-tabs');
  rightPaneTabs.setAttribute('role', 'tablist');
  rightPaneTabs.setAttribute('aria-label', '오른쪽 패널');
  const editorPaneTab = el('button', 'ide-right-pane-tab');
  const aiPaneTab = el('button', 'ide-right-pane-tab', 'Clio');
  const rightPaneButtons = new Map([['editor', editorPaneTab], ['ai', aiPaneTab]]);
  const activateRightPane = id => {
    if (id === 'ai' && aiPanel?.hidden && aiPanelActivate) {
      Promise.resolve(aiPanelActivate()).catch(showError);
    } else {
      rightPane = id;
      applyLayout();
    }
  };
  for (const [id, tab] of rightPaneButtons) {
    tab.type = 'button'; tab.setAttribute('role', 'tab'); tab.setAttribute('aria-selected', String(id === 'editor'));
    tab.addEventListener('click', () => activateRightPane(id));
  }
  rightPaneTabs.append(editorPaneTab, aiPaneTab);
  bindTabKeys(rightPaneTabs, rightPaneButtons, { select: activateRightPane });
  sidebar.append(sidebarTitle, sidebarBody);
  const labels = role === 'student' ? { ...VIEW_LABELS, run: '학습 기록',
    ...(views.includes('project') ? { explorer: '문제 목록', project: '프로젝트 탐색기', properties: '문제 도구' } : {}) }
    : { ...VIEW_LABELS, ...(views.includes('properties') ? {} : { explorer: '수업과 문제' }), run: '저장 이력', project: '프로젝트 탐색기' };
  Object.assign(labels, viewLabels);
  const icons = { ...VIEW_ICONS, ...(role === 'student' && views.includes('project') ? { explorer: 'book' } : {}), run: 'history' };

  const main = el('div', 'ide-main');
  const tabStrip = el('div', 'ide-tabstrip');
  const breadcrumb = el('div', 'ide-breadcrumb');
  const editorArea = el('div', 'ide-editor-area');
  // The student problem frame is independent of the current solver/editor.
  const problemHeader = studentProblemLayout ? el('div', 'student-problem-header') : null;
  const problemRow = studentProblemLayout ? el('div', 'student-problem-row') : null;
  const studentPane = studentProblemLayout ? el('aside', 'editor-right-pane student-right-pane') : null;
  const studentStatement = studentProblemLayout ? el('div', 'student-statement-content') : null;
  if (studentPane) {
    studentPane.setAttribute('aria-label', '문제 설명 및 Clio');
    studentPane.hidden = true;
    editorPaneTab.textContent = '문제 설명';
    aiPaneTab.hidden = true;
    studentPane.append(rightPaneTabs, studentStatement);
  }
  const panel = el('div', 'ide-panel');
  const panelTabs = el('div', 'ide-panel-tabs');
  const panelTabList = el('div', 'ide-panel-tablist');
  panelTabList.setAttribute('role', 'tablist');
  panelTabList.setAttribute('aria-label', '하단 패널 탭');
  const panelTools = el('div', 'ide-panel-tools');
  panelTabs.append(panelTabList, panelTools);
  const panelBody = el('div', 'ide-panel-body');
  panel.append(panelTabs, panelBody);

  const statusBar = el('footer', 'ide-statusbar');
  statusBar.setAttribute('role', 'contentinfo');
  statusBar.setAttribute('aria-label', '상태 표시줄');
  const statusLeft = el('div', 'ide-status-left');
  statusLeft.setAttribute('aria-live', 'polite');
  const statusRight = el('div', 'ide-status-right');
  statusBar.append(statusLeft, statusRight);

  // -- side views -------------------------------------------------------
  // The start screen hides workspace chrome without changing persisted layout preferences.
  let workAreaVisible = true;
  const viewBodies = new Map();
  const viewButtons = new Map();
  let studentFocus = false, studentFocusButton = null, studentDockButton = null;
  const isStudentDockOpen = () => !studentFocus && (outer.dataset.studentDockOpen === 'true' || (outer.dataset.studentDockOpen !== 'false' && (globalThis.window?.innerWidth || 1400) > 1100));
  function syncStudentLayoutButtons() {
    studentFocusButton?.setAttribute('aria-pressed', String(studentFocus));
    studentDockButton?.setAttribute('aria-pressed', String(isStudentDockOpen()));
  }
  if (studentProblemLayout) globalThis.window?.addEventListener?.('resize', syncStudentLayoutButtons);
  function setStudentFocus(value) {
    if (!studentProblemLayout) return;
    studentFocus = !!value;
    outer.dataset.studentFocus = String(studentFocus);
    syncStudentLayoutButtons();

  }
  function toggleStudentDock() {
    if (!studentPane) return;
    const open = isStudentDockOpen();
    setStudentFocus(false);
    outer.dataset.studentDockOpen = open ? 'false' : 'true';
    syncStudentLayoutButtons();
  }
  function showView(id, { restore = false } = {}) {
    if (!viewBodies.has(id) || viewButtons.get(id)?.hidden || (!workAreaVisible && !restore)) return;
    if (!restore) setStudentFocus(false);
    settings.activeView = id;
    if (pages) { writeIdeSettings(settings); updateTabs(viewBodies, viewButtons, id); applyLayout(); if (!restore) onPage?.(id); return; }
    // Restoring a saved layout must not expand a panel the user left collapsed.
    if (!restore) settings.sidebarCollapsed = false;
    writeIdeSettings(settings);
    sidebarHeading.textContent = labels[id] || id;
    updateTabs(viewBodies, viewButtons, id);
    applyLayout();
  }
  for (const id of views) {
    const view = el('div', 'ide-view');
    view.dataset.view = id;
    view.id = `ide-view-${id}`;
    view.setAttribute('role', 'tabpanel');
    view.setAttribute('aria-label', labels[id] || id);
    view.hidden = true;
    viewBodies.set(id, view);
    sidebarBody.append(view);
    const button = frameButton(icons[id] || 'panel', labels[id] || id, () => {
      if (pages) showView(id);
      else if (settings.activeView === id && !settings.sidebarCollapsed) toggleSidebar();
      else showView(id);
    }, 'ide-activity-item');
    // Icon on the left, the view's name on the right (both apps), so every side view is readable.
    button.append(el('span', 'ide-activity-label', labels[id] || id));
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-controls', `ide-view-${id}`);
    viewButtons.set(id, button);
    activityBar.append(button);
    bindContextMenu(button, () => [menuAction((labels[id] || id) + ' 열기', () => showView(id)), ...(!pages ? [null, menuAction(settings.sidebarCollapsed ? '사이드 패널 표시' : '사이드 패널 숨기기', toggleSidebar), menuAction('왼쪽에 배치', () => dockSidebar('left'), settings.panelSide === 'left'), menuAction('오른쪽에 배치', () => dockSidebar('right'), settings.panelSide === 'right')] : [])]);
  }
  const activitySpacer = el('div', 'ide-activity-spacer');
  activityBar.append(activitySpacer);
  activityBar.hidden = views.length === 0;
  bindTabKeys(activityBar, viewButtons, { vertical: true, select: showView });

  // -- bottom panel -----------------------------------------------------
  const panelBodies = new Map();
  const panelButtons = new Map();
  // A short window (1366x768 at 125% scaling is about 614px high) leaves the code editor one line or none when the
  // panel is open. There it starts folded and opens when a run, a check or the user asks for it. This is a state of
  // the window, not a preference: it is never saved, and a taller window shows the panel as the user left it.
  const shortWindow = globalThis.window?.matchMedia?.('(max-height: 700px)') ?? null;
  let shortFold = !!shortWindow?.matches;
  const isPanelFolded = () => !!settings.panelCollapsed || shortFold;
  const onShortWindow = event => { shortFold = event.matches; applyLayout(); };
  shortWindow?.addEventListener?.('change', onShortWindow);
  const panelLabels = { ...(role === 'teacher' ? { ...PANEL_LABELS, tests: '테스트 편집' } : PANEL_LABELS), ...panelNames };
  function showPanelTab(id, { restore = false } = {}) {
    if (!panelBodies.has(id) || panelButtons.get(id)?.hidden || (!workAreaVisible && !restore)) return;
    if (!restore) setStudentFocus(false);
    settings.activePanelTab = id;
    if (!restore) { settings.panelCollapsed = false; shortFold = false; }
    writeIdeSettings(settings);
    updateTabs(panelBodies, panelButtons, id);
    applyLayout();
  }
  for (const id of panels) {
    const content = el('div', 'ide-panel-view');
    content.dataset.panel = id;
    content.id = `ide-panel-${id}`;
    content.setAttribute('role', 'tabpanel');
    content.setAttribute('aria-label', panelLabels[id] || id);
    content.hidden = true;
    panelBodies.set(id, content);
    panelBody.append(content);
    const button = el('button', 'ide-panel-tab', panelLabels[id] || id);
    button.append(svgIcon(PANEL_ICONS[id] || 'panel'));
    button.type = 'button';
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-controls', `ide-panel-${id}`);
    button.addEventListener('click', () => showPanelTab(id));
    panelButtons.set(id, button);
    panelTabList.append(button);
    bindContextMenu(button, () => [menuAction((panelLabels[id] || id) + ' 열기', () => showPanelTab(id), button.hidden), menuAction(isPanelFolded() ? '하단 패널 표시' : '하단 패널 숨기기', togglePanel)]);
  }
  panel.hidden = panels.length === 0;
  bindTabKeys(panelTabList, panelButtons, { select: showPanelTab });

  bindContextMenu(sidebarTitle, () => [menuAction('사이드 패널 숨기기', toggleSidebar), menuAction('왼쪽에 배치', () => dockSidebar('left'), settings.panelSide === 'left'), menuAction('오른쪽에 배치', () => dockSidebar('right'), settings.panelSide === 'right')]);
  bindContextMenu(statusBar, () => textMenuActions(statusBar, '상태 정보 복사'));
  function toggleSidebar() {
    if (!workAreaVisible || !viewBodies.size) return;
    if (studentFocus) { setStudentFocus(false); return; }
    settings.sidebarCollapsed = !settings.sidebarCollapsed;
    writeIdeSettings(settings);
    applyLayout();
  }
  function togglePanel() {
    if (!workAreaVisible || !panelBodies.size) return;
    if (studentFocus) { setStudentFocus(false); return; }
    if (isPanelFolded()) settings.panelCollapsed = shortFold = false;
    else if (shortWindow?.matches) shortFold = true;
    else settings.panelCollapsed = true;
    writeIdeSettings(settings);
    applyLayout();
  }
  function dockSidebar(side) {
    if (!workAreaVisible) return;
    settings.panelSide = side === 'right' ? 'right' : 'left';
    writeIdeSettings(settings);
    applyLayout();
  }

  let sidebarSide = 'left', aiPanel = null, aiPanelActivate = null, aiPanelDocked = true, aiPanelVisible = false;
  const editorRightPanes = new Set(), rightPaneBodies = new Map();
  let rightPane = 'editor', activeEditorPane = null;

  function registerEditorRightPane(container, content, label) {
    const entry = { container, content, label };
    editorRightPanes.add(entry);
    applyLayout();
    return () => { editorRightPanes.delete(entry); applyLayout(); };
  }
  function visibleEditorPane({ container }) {
    for (let node = container; node && !node.hidden; node = node.parentElement) {
      if (node === editorArea) return true;
    }
    return false;
  }
  function registerAiPanel(node, { onActivate } = {}) {
    aiPanel = node;
    aiPanelActivate = onActivate;
    aiPanel.hidden = true;
    applyLayout();
    return {
      setDocked(value) {
        if (studentPane && value && !aiPanelDocked && aiPanelVisible) rightPane = 'ai';
        aiPanelDocked = !!value;
        applyLayout();
      },
      setVisible(value, { activate = true } = {}) {
        const wasVisible = aiPanelVisible;
        aiPanelVisible = !!value;
        if (!aiPanelVisible) rightPane = 'editor';
        else if (activate || !wasVisible) { rightPane = 'ai'; if (studentPane) { setStudentFocus(false); outer.dataset.studentDockOpen = 'true'; syncStudentLayoutButtons(); } }
        applyLayout();
      },
      detach() {
        if (aiPanel !== node) return;
        aiPanel.remove();
        if (!studentPane) aiSplit.handle.remove();
        aiPanel = null; aiPanelActivate = null; aiPanelDocked = true; aiPanelVisible = false; rightPane = 'editor';
        applyLayout();
      }
    };
  }
  // Non-modal, resizable statement window. Keep the original live statement (including
  // markdown links and hint state) for code problems; quizzes can supply a separate copy.
  let statementContent = null, statementPopupContent = null, statementPopup = null;
  let statementPopupBody = null, statementPopupTitle = null, statementPopupOpen = false;
  let statementDrag = null, statementResizeObserver = null;
  const statementDockTools = studentPane ? el('div', 'student-statement-tools') : null;
  const statementPopButton = studentPane ? el('button', 'button subtle compact', '팝업 창으로 보기') : null;
  if (statementPopButton) {
    statementPopButton.type = 'button';
    statementPopButton.addEventListener('click', () => statementPopupOpen ? closeProblemStatement() : openProblemStatement());
    statementDockTools.append(statementPopButton);
  }
  function clampStatementPopup(left, top) {
    if (!statementPopup) return;
    const rect = statementPopup.getBoundingClientRect();
    const width = rect.width ?? rect.right - rect.left;
    const height = rect.height ?? rect.bottom - rect.top;
    const viewportWidth = window.innerWidth || document.documentElement?.clientWidth || 1400;
    const viewportHeight = window.innerHeight || document.documentElement?.clientHeight || 900;
    statementPopup.style.left = Math.max(0, Math.min(left, Math.max(0, viewportWidth - width))) + 'px';
    statementPopup.style.top = Math.max(0, Math.min(top, Math.max(0, viewportHeight - height))) + 'px';
  }
  function keepStatementInView() {
    if (!statementPopupOpen || !statementPopup) return;
    const rect = statementPopup.getBoundingClientRect();
    clampStatementPopup(rect.left, rect.top);
  }
  function ensureStatementPopup() {
    if (statementPopup) return;
    statementPopup = el('section', 'student-statement-popup');
    statementPopup.setAttribute('role', 'dialog');
    statementPopup.setAttribute('aria-label', '문제 설명 팝업');
    statementPopup.setAttribute('aria-modal', 'false');
    statementPopup.tabIndex = -1;
    const header = el('header', 'student-statement-popup-header');
    statementPopupTitle = el('strong', '', '문제 설명');
    const dock = el('button', 'button subtle compact', '패널로 돌아가기');
    dock.type = 'button'; dock.addEventListener('click', closeProblemStatement);
    const close = frameButton('close', '문제 설명 팝업 닫기', closeProblemStatement);
    header.append(statementPopupTitle, dock, close);
    statementPopupBody = el('div', 'student-statement-popup-body');
    const resizeHint = el('div', 'student-statement-popup-footer', '오른쪽 아래 모서리를 드래그하여 크기를 조절하세요.');
    statementPopup.append(header, statementPopupBody, resizeHint);
    // Use pointer capture so dragging never affects the Monaco editor underneath.
    statementPopupTitle.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      const rect = statementPopup.getBoundingClientRect();
      statementDrag = { id: event.pointerId, dx: event.clientX - rect.left, dy: event.clientY - rect.top };
      statementPopupTitle.setPointerCapture?.(event.pointerId);
      event.preventDefault?.();
    });
    statementPopupTitle.addEventListener('pointermove', event => {
      if (statementDrag?.id !== event.pointerId) return;
      clampStatementPopup(event.clientX - statementDrag.dx, event.clientY - statementDrag.dy);
    });
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'])
      statementPopupTitle.addEventListener(name, () => { statementDrag = null; });
    statementPopup.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.stopPropagation(); closeProblemStatement(); }
    });
    outer.append(statementPopup);
    window.addEventListener('resize', keepStatementInView);
    if (typeof ResizeObserver === 'function') {
      statementResizeObserver = new ResizeObserver(keepStatementInView);
      statementResizeObserver.observe(statementPopup);
    }
  }
  function renderStatementLocation() {
    clear(studentStatement);
    if (statementPopupBody) clear(statementPopupBody);
    if (!statementContent) return;
    statementPopButton.textContent = statementPopupOpen ? '패널로 돌아가기' : '팝업 창으로 보기';
    studentStatement.append(statementDockTools);
    if (!statementPopupOpen) studentStatement.append(statementContent);
    else {
      statementPopupBody.append(statementPopupContent || statementContent);
      const note = el('p', 'student-statement-popup-note', '문제 설명이 팝업 창에 열려 있습니다.');
      studentStatement.append(note);
      statementPopupTitle.textContent = '문제 설명';
    }
  }
  function openProblemStatement() {
    if (!statementContent) return;
    ensureStatementPopup();
    statementPopupOpen = true;
    statementPopup.hidden = false;
    renderStatementLocation();
    keepStatementInView();
    statementPopup.focus();
  }
  function closeProblemStatement({ focus = true } = {}) {
    if (!statementPopupOpen) return;
    statementPopupOpen = false;
    statementDrag = null;
    statementPopup.hidden = true;
    renderStatementLocation();
    if (focus) {
      rightPane = 'editor';
      layoutAiPanel();
      statementPopButton?.focus();
    }
  }
  function setProblemStatement(content, { allowAi = false, label = '문제 설명', popupContent = null } = {}) {
    if (!studentPane) return;
    statementContent = content;
    statementPopupContent = popupContent;
    if (!content) closeProblemStatement({ focus: false });
    editorPaneTab.textContent = label;
    renderStatementLocation();
    studentPane.hidden = !content;
    aiPaneTab.hidden = studentPreview || !allowAi;
    if (aiPaneTab.hidden) rightPane = 'editor';
    layoutAiPanel();
  }
  function layoutAiPanel() {
    if (studentPane) {
      const docked = !!aiPanel && aiPanelDocked;
      const aiAvailable = docked && aiPanelVisible && !aiPaneTab.hidden;
      if (!aiAvailable) rightPane = 'editor';
      aiSplit.handle.hidden = studentPane.hidden;
      const bodies = new Map([['editor', studentStatement]]);
      if (aiPanel) {
        aiPanel.classList.toggle('is-docked', aiPanelDocked);
        aiPanel.classList.toggle('ide-ai-dock-content', docked);
        if (docked) {
          if (aiPanel.parentElement !== studentPane) studentPane.append(aiPanel);
          if (aiAvailable) bodies.set('ai', aiPanel);
          else aiPanel.hidden = true;
        } else {
          if (aiPanel.parentElement !== body) body.append(aiPanel);
          aiPanel.hidden = !aiPanelVisible;
        }
      }
      updateTabs(bodies, rightPaneButtons, rightPane);
      return;
    }
    const editorPane = aiPanel && aiPanelDocked && aiPanelVisible
      ? [...editorRightPanes].find(visibleEditorPane) ?? null : null;
    if (activeEditorPane !== editorPane) {
      if (activeEditorPane) activeEditorPane.content.hidden = false;
      if (editorPane) {
        editorPane.container.insertBefore(rightPaneTabs, editorPane.content);
        editorPaneTab.textContent = editorPane.label;
        rightPaneBodies.set('editor', editorPane.content);
      } else {
        rightPaneTabs.remove();
        rightPaneBodies.clear();
      }
      activeEditorPane = editorPane;
    }
    aiSplit.handle.hidden = !aiPanel || !aiPanelDocked || !aiPanelVisible || !!editorPane;
    if (!aiPanel) return;
    aiPanel.hidden = !aiPanelVisible || (!!editorPane && rightPane === 'editor');
    aiPanel.classList.toggle('is-docked', aiPanelDocked);
    aiPanel.classList.toggle('ide-ai-dock-content', !!editorPane);
    if (editorPane) {
      updateTabs(rightPaneBodies, rightPaneButtons, rightPane);
      if (aiPanel.parentElement !== editorPane.container) {
        aiSplit.handle.remove();
        editorPane.container.insertBefore(aiPanel, null);
      }
    } else if (aiPanel.parentElement !== body) {
      body.insertBefore(aiSplit.handle, null);
      body.insertBefore(aiPanel, null);
    }
  }

  function applyLayout() {
    const side = settings.panelSide;
    if (sidebarSide !== side) {
      sidebarSide = side;
      if (sidebarSide === 'right') {
        const standaloneClio = aiSplit.handle.parentElement === body ? aiSplit.handle : null;
        body.insertBefore(sideSplit.handle, standaloneClio);
        body.insertBefore(sidebar, standaloneClio);
      } else {
        body.insertBefore(sidebar, main);
        body.insertBefore(sideSplit.handle, main);
      }
    }
    // Preserve independent running/focus state while changing layout classes.
    outer.classList.toggle('side-left', side === 'left');
    outer.classList.toggle('side-right', side === 'right');
    outer.classList.toggle('sidebar-collapsed', !!settings.sidebarCollapsed);
    outer.classList.toggle('panel-collapsed', isPanelFolded());
    outer.style?.setProperty('--ide-sidebar-width', `${settings.sidebarWidth}px`);
    outer.style?.setProperty('--ide-ai-panel-width', `${settings.aiPanelWidth}px`);
    outer.style?.setProperty('--ide-panel-height', `${settings.outputHeight}px`);
    activityBar.hidden = !workAreaVisible || !viewBodies.size;
    sidebar.hidden = sideSplit.handle.hidden = !workAreaVisible || pages || settings.sidebarCollapsed || !viewBodies.size;
    panel.hidden = !workAreaVisible || ![...panelButtons.values()].some(button => !button.hidden);
    layoutAiPanel();
    panelBody.hidden = isPanelFolded();
    panelSplit.handle.hidden = panel.hidden || isPanelFolded();
    panelFold.setAttribute?.('aria-expanded', String(!isPanelFolded()));
    panelFold.title = isPanelFolded() ? '하단 패널 펼치기' : '하단 패널 접기';
    panelFold.setAttribute('aria-label', panelFold.title);
    sideSplit.handle.setAttribute?.('aria-valuenow', String(settings.sidebarWidth));
    sideSplit.handle.setAttribute?.('aria-valuemin', '180');
    sideSplit.handle.setAttribute?.('aria-valuemax', '620');
    aiSplit.handle.setAttribute?.('aria-valuenow', String(settings.aiPanelWidth));
    aiSplit.handle.setAttribute?.('aria-valuemin', '280');
    aiSplit.handle.setAttribute?.('aria-valuemax', '640');
    panelSplit.handle.setAttribute?.('aria-valuenow', String(settings.outputHeight));
    panelSplit.handle.setAttribute?.('aria-valuemin', '90');
    panelSplit.handle.setAttribute?.('aria-valuemax', '640');
  }

  const sideSplit = dragHandle('ide-splitter-vertical', event => {
    // The sidebar starts after the activity bar (172px, or 48px icons-only in narrow windows) when docked left,
    // and ends at the window edge when docked right, so measure from those edges instead of a fixed offset.
    const left = settings.panelSide === 'left';
    const next = event.keyStep !== undefined ? settings.sidebarWidth + (left ? event.keyStep : -event.keyStep)
      : left ? event.clientX - (activityBar.getBoundingClientRect?.()?.right ?? 0)
        : (body.getBoundingClientRect?.()?.right ?? 0) - event.clientX;
    settings.sidebarWidth = Math.max(180, Math.min(620, Math.round(next)));
    outer.style?.setProperty('--ide-sidebar-width', `${settings.sidebarWidth}px`);
    sideSplit.handle.setAttribute?.('aria-valuenow', String(settings.sidebarWidth));
  }, () => writeIdeSettings(settings), 'vertical');

  const aiSplit = dragHandle('ide-splitter-vertical ide-ai-splitter', event => {
    const next = event.keyStep !== undefined ? settings.aiPanelWidth - event.keyStep
      : ((problemRow || body).getBoundingClientRect?.()?.right ?? 0) - event.clientX;
    settings.aiPanelWidth = Math.max(280, Math.min(640, Math.round(next)));
    outer.style?.setProperty('--ide-ai-panel-width', `${settings.aiPanelWidth}px`);
    aiSplit.handle.setAttribute?.('aria-valuenow', String(settings.aiPanelWidth));
  }, () => writeIdeSettings(settings), 'vertical');
  aiSplit.handle.setAttribute('aria-label', studentProblemLayout ? '문제 설명 및 Clio 패널 너비 조절' : 'Clio 패널 너비 조절');

  // outputHeight is the body height, not the panel height including its tab strip.
  // Anchor to the rendered body and the grabbed pointer, even when CSS caps a saved height.
  const renderedPanelHeight = () => panelBody.offsetHeight > 0 ? panelBody.offsetHeight : settings.outputHeight;
  const maxPanelBodyHeight = () => {
    if (!(main.clientHeight > 0) || !(panel.offsetHeight > 0) || !(panelBody.offsetHeight > 0)) return 640;
    const chrome = Math.max(0, panel.offsetHeight - panelBody.offsetHeight);
    // Match .ide-panel's height limit (58%, 40% in a short window), excluding tabs and border.
    return Math.max(90, Math.min(640, Math.floor(main.clientHeight * (shortWindow?.matches ? 0.4 : 0.58) - chrome)));
  };
  const panelSplit = dragHandle('ide-splitter-horizontal', (event, origin) => {
    const max = maxPanelBodyHeight();
    const next = event.keyStep !== undefined ? renderedPanelHeight() - event.keyStep
      : origin && Number.isFinite(origin.y) && Number.isFinite(event.clientY) ? origin.height + origin.y - event.clientY : null;
    if (next === null) return;
    settings.outputHeight = Math.max(90, Math.min(max, Math.round(next)));
    outer.style?.setProperty('--ide-panel-height', `${settings.outputHeight}px`);
    panelSplit.handle.setAttribute?.('aria-valuenow', String(settings.outputHeight));
  }, () => writeIdeSettings(settings), 'horizontal', event => ({ y: event.clientY, height: renderedPanelHeight() }));

  const panelFold = frameButton('expand', '하단 패널 접기', togglePanel, 'ide-panel-fold');
  panelTools.append(frameButton('dock', '사이드 패널 좌우 이동', () => dockSidebar(settings.panelSide === 'left' ? 'right' : 'left'), 'ide-panel-dock'), panelFold);

  if (problemRow) {
    problemRow.append(editorArea, aiSplit.handle, studentPane);
    main.append(tabStrip, breadcrumb, problemHeader, problemRow, panelSplit.handle, panel);
  } else main.append(tabStrip, breadcrumb, editorArea, panelSplit.handle, panel);
  if (settings.panelSide === 'right') body.append(activityBar, main, sideSplit.handle, sidebar);
  else body.append(activityBar, sidebar, sideSplit.handle, main);

  // -- menu bar ---------------------------------------------------------
  const palette = createCommandPalette();
  let openMenu = null, openMenuButton = null, menuCommands = [], readPaletteFiles = null, currentMenus = [];
  const menuEntries = new Map();
  function syncMenuAvailability() { for (const [entry, item] of menuEntries) entry.disabled = isCommandDisabled(item); }
  const commandShortcut = item => item.shortcutKey ? settings.shortcuts[item.shortcutKey] : item.shortcut;
  function closeMenus() {
    if (openMenu) {
      openMenu.hidden = true;
      const pane = menuPanes.find(entry => entry.list === openMenu);
      if (pane) { pane.closeSubmenus?.(); pane.activeItem = null; }
      openMenu = null;
    }
    if (openMenuButton) { openMenuButton.setAttribute?.('aria-expanded', 'false'); openMenuButton = null; }
  }
  // Layout commands belong to the frame itself, so the palette offers them in every role.
  // Each carries the words a role's own menu would use for the same action, so a role
  // that already offers it in its menus does not appear twice in the palette.
  function frameCommands() {
    const list = [
      { group: '설정', label: '앱 설정', shortcut: 'Ctrl+,', run: () => openAppSettings({ role }) }
    ];
    if (!workAreaVisible) return list;
    if (viewBodies.size) list.push(
      { group: '보기', label: '사이드 패널 접기/펼치기', shortcut: 'Ctrl+B', run: toggleSidebar, like: ['사이드패널', '탐색기'] },
      { group: '보기', label: `사이드 패널을 ${settings.panelSide === 'left' ? '오른쪽' : '왼쪽'}으로 이동`, run: () => dockSidebar(settings.panelSide === 'left' ? 'right' : 'left'), like: ['좌우이동'] });
    if (panelBodies.size) list.push({ group: '보기', label: '하단 패널 접기/펼치기', shortcut: 'Ctrl+J', run: togglePanel, like: ['하단패널', '패널표시'] });
    for (const id of viewBodies.keys()) if (!viewButtons.get(id)?.hidden) list.push({ group: '보기', label: `${labels[id] || id} 뷰 열기`, run: () => showView(id), like: [squeeze(labels[id] || id)] });
    for (const [id, button] of panelButtons) if (!button.hidden) list.push({ group: '패널', label: `${panelLabels[id] || id} 패널 열기`, run: () => showPanelTab(id), like: [squeeze(panelLabels[id] || id)] });
    return list;
  }
  const squeeze = text => String(text || '').replace(/\s+/g, '');
  function refreshCommands() {
    syncMenuAvailability();
    const taken = menuCommands.map(command => squeeze(command.label));
    const extra = frameCommands().filter(command => {
      const label = squeeze(command.label);
      const hints = [label, ...(command.like || [])];
      return !taken.some(existing => hints.some(hint => existing === label || existing.includes(hint)));
    }).map(({ like, ...command }) => command);
    const files = (readPaletteFiles?.() || []).map(file => ({ group: '소스 파일', ...file, kind: 'file' }));
    palette.setCommands([...menuCommands, ...extra, ...files]);
  }
  function registerPaletteFiles(readFiles) {
    readPaletteFiles = readFiles;
    refreshCommands();
    return () => {
      if (readPaletteFiles !== readFiles) return;
      readPaletteFiles = null;
      refreshCommands();
    };
  }
  const outsideClick = event => { if (openMenu && !menubar.contains?.(event.target)) closeMenus(); };
  const escapeMenu = event => { if (!event.defaultPrevented && !event.isComposing && event.keyCode !== 229 && event.key === 'Escape') closeMenus(); };
  window.addEventListener('click', outsideClick);
  window.addEventListener('keydown', escapeMenu);
  const resizeMenu = () => { if (openMenu) { positionMenu(openMenu); menuPanes.find(pane => pane.list === openMenu)?.positionSubmenus?.(); } };
  window.addEventListener('resize', resizeMenu);
  const paletteKey = event => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat || document.querySelector?.('dialog[open]')) return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key === ',' && !event.defaultPrevented) {
      event.preventDefault?.(); openAppSettings({ role }); return;
    }
    if (event.key === 'F1' || matchesShortcut(event, settings.shortcuts.palette)) {
      event.preventDefault?.();
      closeMenus();
      refreshCommands();
      palette.toggle();
    }
  };
  window.addEventListener('keydown', paletteKey);
  // Menu bar keyboard model: one tab stop for the whole bar, arrows move between
  // menus and items, Escape returns focus to the menu that was open.
  const menuPanes = [];
  function focusMenuButton(index) {
    const pane = menuPanes[(index + menuPanes.length) % menuPanes.length];
    if (!pane) return;
    for (const other of menuPanes) other.button.tabIndex = other === pane ? 0 : -1;
    pane.button.focus?.();
    return pane;
  }
  function positionMenu(list) {
    list.style.left = '0px';
    list.style.maxHeight = '';
    const rect = list.getBoundingClientRect();
    const width = window.innerWidth, height = window.innerHeight;
    if (Number.isFinite(width) && Number.isFinite(rect.left) && Number.isFinite(rect.right)) {
      const left = Math.max(4, Math.min(rect.left, width - (rect.right - rect.left) - 4));
      list.style.left = (left - rect.left) + 'px';
    }
    if (Number.isFinite(height) && Number.isFinite(rect.top)) list.style.maxHeight = Math.max(40, height - rect.top - 4) + 'px';
  }
  function openMenuPane(pane, { focusFirst = false } = {}) {
    syncMenuAvailability();
    closeMenus();
    pane.resetLevel?.();
    pane.list.hidden = false;
    openMenu = pane.list;
    openMenuButton = pane.button;
    pane.button.setAttribute('aria-expanded', 'true');
    positionMenu(pane.list);
    focusMenuButton(menuPanes.indexOf(pane));
    if (focusFirst) focusMenuItem(pane, 0);
  }
  function enabledItems(pane) { syncMenuAvailability(); return pane.items.filter(item => !item.disabled); }
  function focusMenuItem(pane, index) {
    const items = enabledItems(pane);
    if (!items.length) return;
    const target = items[(index + items.length) % items.length];
    pane.activeItem = target;
    target.focus?.({ preventScroll: true });
    target.scrollIntoView?.({ block: 'nearest' });
  }
  function stepMenuItem(pane, delta) {
    const items = enabledItems(pane);
    if (!items.length) return;
    const current = items.indexOf(document.activeElement || pane.activeItem);
    focusMenuItem(pane, current < 0 ? (delta > 0 ? 0 : items.length - 1) : current + delta);
  }
  function siblingMenu(pane, delta, { keepOpen }) {
    const next = menuPanes[(menuPanes.indexOf(pane) + delta + menuPanes.length) % menuPanes.length];
    if (!next) return;
    if (keepOpen) openMenuPane(next, { focusFirst: true });
    else { closeMenus(); focusMenuButton(menuPanes.indexOf(next)); }
  }
  // Every screen ends with the same 도움말 menu so help is always one click away.
  const helpMenu = () => ({ label: '도움말', icon: 'info', items: [
    { label: '사용 방법 안내', icon: 'info', run: openHelp },
    { label: '시작 마법사 다시 열기', icon: 'refresh', run: () => { closeMenus(); openStartupWizard(role); } },
    { label: '단축키 바꾸기…', icon: 'settings', run: () => openAppSettings({ role, focus: 'shortcuts' }) }
  ] });
  function setMenus(definitions) {
    definitions = (definitions || []).some(menu => menu.label === '도움말') ? definitions : [...(definitions || []), helpMenu()];
    currentMenus = definitions;
    closeMenus();
    clear(menubar);
    menuPanes.length = 0;
    menuEntries.clear();
    for (const menu of definitions) {
      const wrap = el('div', 'ide-menu');
      const button = el('button', 'ide-menu-button');
      if (menu.icon) button.append(svgIcon(menu.icon, 'ide-menu-icon'));
      button.append(el('span', '', menu.label));
      button.type = 'button';
      button.setAttribute('aria-haspopup', 'true');
      button.setAttribute('aria-expanded', 'false');
      const list = el('div', 'ide-menu-list');
      list.setAttribute('role', 'menu');
      list.setAttribute('aria-label', menu.label);
      list.hidden = true;
      const pane = { button, list, items: [], activeItem: null, levels: [], groupEntries: new Map() };
      const root = { list, items: [], groupEntries: new Map() };
      const current = () => pane.levels.at(-1) || root;
      const activate = level => { pane.items = level.items; pane.groupEntries = level.groupEntries; pane.activeItem = null; };
      function positionSubmenu(level) {
        const anchor = level.trigger.getBoundingClientRect(), parent = level.trigger.parentElement.getBoundingClientRect();
        const child = level.list, w = window.innerWidth, h = window.innerHeight;
        child.style.left = '0px'; child.style.top = '0px';
        const rect = child.getBoundingClientRect(), width = rect.right - rect.left, height = rect.bottom - rect.top;
        if (Number.isFinite(w)) {
          const x = parent.right + width <= w - 4 || parent.left - width < 4 ? parent.right - 1 : parent.left - width + 1;
          child.style.left = Math.max(4, Math.min(x, w - width - 4)) + 'px';
        }
        if (Number.isFinite(h)) child.style.top = Math.max(4, Math.min(anchor.top, h - height - 4)) + 'px';
      }
      function closeAfter(level) {
        const keep = level === root ? 0 : pane.levels.indexOf(level) + 1;
        while (pane.levels.length > keep) {
          const child = pane.levels.pop();
          child.trigger.setAttribute('aria-expanded', 'false');
          for (const entry of child.items) menuEntries.delete(entry);
          child.list.remove();
        }
        if (pane.items !== current().items) activate(current());
      }
      pane.closeSubmenus = () => closeAfter(root);
      pane.resetLevel = pane.closeSubmenus;
      pane.positionSubmenus = () => pane.levels.forEach(positionSubmenu);
      function openGroup(level, entry, item, keyboard = false) {
        if (openMenu !== list || isCommandDisabled(item)) return;
        const existing = pane.levels.find(child => child.trigger === entry);
        if (existing) {
          closeAfter(existing); activate(existing);
          if (keyboard) focusMenuItem(pane, 0);
          return;
        }
        closeAfter(level);
        const childList = el('div', 'ide-menu-list ide-menu-submenu');
        childList.setAttribute('role', 'menu'); childList.setAttribute('aria-label', item.label);
        const child = { list: childList, items: [], groupEntries: new Map(), trigger: entry };
        renderLevel(child, item.items);
        childList.addEventListener('keydown', handleMenuKeys);
        childList.addEventListener('scroll', () => pane.positionSubmenus());
        wrap.append(childList);
        pane.levels.push(child); entry.setAttribute('aria-expanded', 'true');
        positionSubmenu(child); activate(child);
        if (keyboard) focusMenuItem(pane, 0);
      }
      function renderLevel(level, items) {
        for (const item of items) {
          if (item.separator) { level.list.append(el('div', 'ide-menu-separator')); continue; }
          const entry = el('button', 'ide-menu-item');
          entry.type = 'button'; entry.tabIndex = -1;
          if (item.icon) entry.append(svgIcon(item.icon, 'ide-menu-icon'));
          entry.append(el('span', 'ide-menu-label', item.label));
          const shortcut = commandShortcut(item);
          if (shortcut) entry.append(el('span', 'ide-menu-shortcut', shortcut));
          const group = Array.isArray(item.items) && item.items.length > 0;
          entry.setAttribute('role', item.checked === undefined ? 'menuitem' : 'menuitemcheckbox');
          if (group) {
            entry.setAttribute('aria-haspopup', 'menu'); entry.setAttribute('aria-expanded', 'false');
            entry.append(svgIcon('right', 'ide-menu-chevron'));
            level.groupEntries.set(entry, item);
          }
          if (item.checked !== undefined) {
            entry.setAttribute('aria-checked', String(item.checked === true));
            if (item.checked) entry.append(svgIcon('check', 'ide-menu-check'));
          }
          menuEntries.set(entry, item); entry.disabled = isCommandDisabled(item);
          entry.addEventListener('mouseenter', () => {
            if (openMenu !== list) return;
            if (group && !isCommandDisabled(item)) openGroup(level, entry, item);
            else { closeAfter(level); activate(level); pane.activeItem = entry; }
          });
          entry.addEventListener('click', () => {
            if (!menuEntries.has(entry) || isCommandDisabled(item)) return;
            if (group) { openGroup(level, entry, item, true); return; }
            const snapshot = currentMenus;
            closeMenus(); button.focus?.({ preventScroll: true });
            Promise.resolve().then(() => { if (currentMenus === snapshot && !isCommandDisabled(item)) return item.run(); }).catch(showError);
          });
          level.list.append(entry); level.items.push(entry);
        }
      }
      renderLevel(root, menu.items || []); activate(root);
      list.addEventListener('scroll', () => pane.positionSubmenus());
      pane.backLevel = () => {
        const child = pane.levels.at(-1);
        if (!child) return;
        const parent = pane.levels.at(-2) || root;
        closeAfter(parent); activate(parent);
        focusMenuItem(pane, Math.max(0, enabledItems(pane).indexOf(child.trigger)));
      };
      button.addEventListener('click', () => {
        const wasOpen = openMenu === list;
        closeMenus();
        if (!wasOpen) {
          pane.resetLevel(); syncMenuAvailability();
          list.hidden = false; openMenu = list; openMenuButton = button;
          button.setAttribute('aria-expanded', 'true');
          positionMenu(list);
        }
      });
      menuPanes.push(pane);
      button.tabIndex = menuPanes.length === 1 ? 0 : -1;
      button.addEventListener('keydown', event => {
        if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.ctrlKey || event.altKey || event.metaKey) return;
        if (event.key === 'Home' || event.key === 'End') { event.preventDefault?.(); closeMenus(); focusMenuButton(event.key === 'Home' ? 0 : menuPanes.length - 1); }
        else if (event.key === 'ArrowRight') { event.preventDefault?.(); siblingMenu(pane, 1, { keepOpen: openMenu === pane.list }); }
        else if (event.key === 'ArrowLeft') { event.preventDefault?.(); siblingMenu(pane, -1, { keepOpen: openMenu === pane.list }); }
        else if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
          event.preventDefault?.();
          if (openMenu === pane.list) focusMenuItem(pane, 0);
          else openMenuPane(pane, { focusFirst: true });
        } else if (event.key === 'Escape' && openMenu === pane.list) { event.preventDefault?.(); closeMenus(); }
      });
      function handleMenuKeys(event) {
        if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.ctrlKey || event.altKey || event.metaKey) return;
        if (event.key === 'ArrowDown') { event.preventDefault?.(); stepMenuItem(pane, 1); }
        else if (event.key === 'ArrowUp') { event.preventDefault?.(); stepMenuItem(pane, -1); }
        else if (event.key === 'Home') { event.preventDefault?.(); focusMenuItem(pane, 0); }
        else if (event.key === 'End') { event.preventDefault?.(); focusMenuItem(pane, enabledItems(pane).length - 1); }
        else if (event.key === 'ArrowRight') {
          event.preventDefault?.();
          const entry = document.activeElement || pane.activeItem;
          const level = [root, ...pane.levels].find(level => level.items.includes(entry)) || current();
          const group = level.groupEntries.get(entry);
          if (group && !isCommandDisabled(group)) openGroup(level, entry, group, true);
          else siblingMenu(pane, 1, { keepOpen: true });
        }
        else if (event.key === 'ArrowLeft' || (event.key === 'Escape' && pane.levels.length)) {
          event.preventDefault?.(); event.stopPropagation?.();
          if (pane.levels.length) pane.backLevel();
          else siblingMenu(pane, -1, { keepOpen: true });
        }
        else if (event.key === 'Escape' || event.key === 'Tab') {
          if (event.key === 'Escape') { event.preventDefault?.(); event.stopPropagation?.(); }
          closeMenus(); pane.button.focus?.({ preventScroll: true });
        }
      }
      list.addEventListener('keydown', handleMenuKeys);
      wrap.append(button, list);
      menubar.append(wrap);
    }
    // The palette mirrors the menus, so each role declares its commands only once.
    const leafItems = items => items.flatMap(item => Array.isArray(item.items) ? leafItems(item.items) : [item]);
    menuCommands = (definitions || []).flatMap(menu => leafItems(menu.items || [])
      .filter(item => !item.separator && typeof item.run === 'function')
      .map(item => ({ group: menu.label, label: item.label, icon: item.icon, shortcut: commandShortcut(item), disabled: item.disabled ?? false, run: item.run })));
    refreshCommands();
  }
  setMenus(menus);

  // -- status bar -------------------------------------------------------
  const statusItems = new Map();
  function setStatus(id, text, { side = 'left', tone = '', title: hint = '', run, icon } = {}) {
    let item = statusItems.get(id);
    const tag = run ? 'button' : 'span';
    if (!item || item.localName !== tag) {
      const replacement = el(tag, 'ide-status-item');
      if (run) replacement.type = 'button';
      if (item) item.replaceWith(replacement);
      else (side === 'right' ? statusRight : statusLeft).append(replacement);
      statusItems.set(id, replacement);
      item = replacement;
    }
    if (run) item.onclick = () => Promise.resolve().then(run).catch(showError);
    const statusTone = normalizeStatusTone(tone);
    item.className = `ide-status-item${statusTone ? ` ${statusTone}` : ''}`;
    item.textContent = text ?? '';
    if (icon) { item.classList.add('has-icon'); item.append(svgIcon(icon)); }
    item.hidden = text === null || text === undefined || text === '';
    item.title = hint;
    return item;
  }

  outer.append(titlebar, navigation, toasts, body, statusBar, palette.element);
  showView(viewBodies.has(settings.activeView) ? settings.activeView : views[0], { restore: true });
  showPanelTab(panelBodies.has(settings.activePanelTab) ? settings.activePanelTab : panels[0], { restore: true });
  applyLayout();

  function setViewAvailable(id, available) {
    const button = viewButtons.get(id);
    if (!button) return;
    button.hidden = !available;
    if (!available && settings.activeView === id) showView([...viewButtons].find(([, item]) => !item.hidden)?.[0], { restore: true });
    refreshCommands();
  }
  function setPanelAvailable(id, available) {
    const button = panelButtons.get(id);
    if (!button || button.hidden === !available) return;
    button.hidden = !available;
    if (!available && settings.activePanelTab === id) {
      const fallback = [...panelButtons].find(([, item]) => !item.hidden)?.[0];
      if (fallback) showPanelTab(fallback, { restore: true });
      else { settings.activePanelTab = undefined; updateTabs(panelBodies, panelButtons, undefined); }
    } else if (available && (!panelButtons.has(settings.activePanelTab) || panelButtons.get(settings.activePanelTab)?.hidden)) showPanelTab(id, { restore: true });
    applyLayout(); refreshCommands();
  }

  const shortcutsChangedForMenu = next => JSON.stringify(settings.shortcuts) !== JSON.stringify(next.shortcuts);
  const stopSettings = watchIdeSettings(next => {
    const shortcutsChanged = shortcutsChangedForMenu(next);
    Object.assign(settings, next);
    if (shortcutsChanged) setMenus(currentMenus);
    if (!viewBodies.has(settings.activeView) || viewButtons.get(settings.activeView)?.hidden) settings.activeView = [...viewButtons].find(([, button]) => !button.hidden)?.[0];
    if (!panelButtons.has(settings.activePanelTab) || panelButtons.get(settings.activePanelTab).hidden) {
      settings.activePanelTab = [...panelButtons].find(([, item]) => !item.hidden)?.[0];
    }
    if (settings.activeView) sidebarHeading.textContent = labels[settings.activeView] || settings.activeView;
    updateTabs(viewBodies, viewButtons, settings.activeView);
    updateTabs(panelBodies, panelButtons, settings.activePanelTab);
    applyLayout();
  });
  function setRunActive(active) {
    outer.classList.toggle('is-running', !!active);
    syncWindowChrome();
  }
  return {
    element: outer, settings, titlebar, titleActions, navigation, activityBar, sidebar, sidebarTools, body, editorArea,
    tabStrip, breadcrumb, panel, panelTools, statusBar, problemHeader,
    setProblemStatement: studentProblemLayout ? setProblemStatement : null,
    openProblemStatement: studentProblemLayout ? openProblemStatement : null,
    closeProblemStatement: studentProblemLayout ? closeProblemStatement : null,
    view: id => viewBodies.get(id),
    viewButton: id => viewButtons.get(id),
    panelView: id => panelBodies.get(id),
    showView, showPanelTab, setMenus, refreshCommandAvailability: refreshCommands, setStatus, setRunActive, toggleSidebar, togglePanel, dockSidebar, setPanelAvailable, setViewAvailable, registerAiPanel,
    toggleStudentFocus: () => setStudentFocus(!studentFocus), toggleStudentDock,
    bindStudentLayoutButtons(focusButton, dockButton) { studentFocusButton = focusButton; studentDockButton = dockButton; syncStudentLayoutButtons(); },
    setWorkAreaVisible(visible) { workAreaVisible = !!visible; applyLayout(); refreshCommands(); },
    registerEditorRightPane, refreshAiDock: layoutAiPanel,
    palette, registerPaletteFiles, openPalette: () => { refreshCommands(); closeMenus(); palette.open(); },
    openSettings: () => openAppSettings({ role }),
    setSubtitle: text => { titleCenter.textContent = text || ''; },
    sidebarHeading: text => { sidebarHeading.textContent = text; },
    clearView(id) { const node = viewBodies.get(id); if (node) clear(node); return node; },
    clearPanel(id) { const node = panelBodies.get(id); if (node) clear(node); return node; },
    dispose() {
      setRunActive(false);
      closeProblemStatement({ focus: false });
      statementResizeObserver?.disconnect();
      statementPopup?.remove();
      globalThis.window?.removeEventListener?.('resize', keepStatementInView);
      globalThis.window?.removeEventListener?.('resize', syncStudentLayoutButtons);
      shortWindow?.removeEventListener?.('change', onShortWindow);
      stopSettings();
      stopAppUpdates?.(); stopCloudAccount?.();
      sideSplit.release(); aiSplit.release(); panelSplit.release(); closeMenus(); palette.close();
      globalThis.window?.removeEventListener?.('keydown', paletteKey);
      globalThis.window?.removeEventListener?.('click', outsideClick);
      globalThis.window?.removeEventListener?.('keydown', escapeMenu);
      globalThis.window?.removeEventListener?.('resize', resizeMenu);
    }
  };
}

export { PANEL_LABELS, VIEW_LABELS };
