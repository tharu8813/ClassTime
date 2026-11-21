import { el, clear, showError } from './dom.mjs';
import { readIdeSettings, writeIdeSettings, applyIdeChrome, PANEL_TABS, SIDE_VIEWS } from './ide-settings.mjs';

// A single IDE frame for both roles: menu bar, activity bar, dockable side panel,
// editor area with file tabs, bottom output panel and a status bar (REWORK 5.1, Q38).
const PANEL_LABELS = { console: '콘솔', problems: '문제 설명', tests: '테스트 결과', diagnostics: '진단' };
const VIEW_ICONS = { explorer: '🗂', properties: '⚙', tests: '✓', run: '▶' };
const VIEW_LABELS = { explorer: '탐색기', properties: '속성', tests: '테스트', run: '실행' };

function icon(glyph, label, handler, className = '') {
  const button = el('button', `ide-icon-button ${className}`, glyph);
  button.type = 'button';
  button.title = label;
  button.setAttribute('aria-label', label);
  if (handler) button.addEventListener('click', () => Promise.resolve().then(handler).catch(showError));
  return button;
}

function dragHandle(className, onMove, onDone, orientation) {
  const handle = el('div', `ide-splitter ${className}`);
  handle.setAttribute('role', 'separator');
  handle.setAttribute('aria-orientation', orientation);
  handle.tabIndex = 0;
  let active = false;
  const move = event => { if (active) { onMove(event); event.preventDefault?.(); } };
  const stop = () => { if (!active) return; active = false; document.body.classList?.remove('ide-dragging'); onDone(); };
  handle.addEventListener('mousedown', event => { active = true; document.body.classList?.add('ide-dragging'); event.preventDefault?.(); });
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', stop);
  handle.addEventListener('keydown', event => {
    const step = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -16 : event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 16 : 0;
    if (!step) return;
    onMove({ keyStep: step });
    onDone();
  });
  return { handle, release: () => {
    globalThis.window?.removeEventListener?.('mousemove', move);
    globalThis.window?.removeEventListener?.('mouseup', stop);
  } };
}

export function createIdeShell({ role, roleLabel, title = 'ClassTime', subtitle = '', menus = [], views = SIDE_VIEWS, panels = PANEL_TABS } = {}) {
  const settings = readIdeSettings();
  applyIdeChrome(settings);
  if (document.body?.dataset) document.body.dataset.role = role;

  const outer = el('div', 'ide');
  const titlebar = el('header', 'ide-titlebar');
  const brand = el('div', 'ide-brand');
  brand.append(el('span', 'ide-logo', 'CT'), el('span', 'ide-product', title));
  if (roleLabel) brand.append(el('span', 'ide-role', roleLabel));
  const menubar = el('nav', 'ide-menubar');
  const titleCenter = el('div', 'ide-window-title', subtitle);
  const titleActions = el('div', 'ide-title-actions');
  titlebar.append(brand, menubar, titleCenter, titleActions);

  const toasts = el('div', 'toast-host');
  toasts.id = 'toast-host';

  const body = el('div', 'ide-body');
  const activityBar = el('div', 'ide-activitybar');
  const sidebar = el('aside', 'ide-sidebar');
  const sidebarTitle = el('div', 'ide-sidebar-title');
  const sidebarHeading = el('span', 'ide-sidebar-heading', '탐색기');
  const sidebarTools = el('div', 'ide-sidebar-tools');
  sidebarTitle.append(sidebarHeading, sidebarTools);
  const sidebarBody = el('div', 'ide-sidebar-body');
  sidebar.append(sidebarTitle, sidebarBody);

  const main = el('div', 'ide-main');
  const tabStrip = el('div', 'ide-tabstrip');
  const breadcrumb = el('div', 'ide-breadcrumb');
  const editorArea = el('div', 'ide-editor-area');
  const panel = el('div', 'ide-panel');
  const panelTabs = el('div', 'ide-panel-tabs');
  const panelTabList = el('div', 'ide-panel-tablist');
  const panelTools = el('div', 'ide-panel-tools');
  panelTabs.append(panelTabList, panelTools);
  const panelBody = el('div', 'ide-panel-body');
  panel.append(panelTabs, panelBody);

  const statusBar = el('footer', 'ide-statusbar');
  const statusLeft = el('div', 'ide-status-left');
  const statusRight = el('div', 'ide-status-right');
  statusBar.append(statusLeft, statusRight);

  // -- side views -------------------------------------------------------
  const viewBodies = new Map();
  const viewButtons = new Map();
  function showView(id, { restore = false } = {}) {
    if (!viewBodies.has(id)) return;
    settings.activeView = id;
    // Restoring a saved layout must not expand a panel the user left collapsed.
    if (!restore) settings.sidebarCollapsed = false;
    writeIdeSettings(settings);
    sidebarHeading.textContent = VIEW_LABELS[id] || id;
    for (const [key, node] of viewBodies) node.hidden = key !== id;
    for (const [key, button] of viewButtons) button.classList?.toggle('active', key === id);
    applyLayout();
  }
  for (const id of views) {
    const view = el('div', 'ide-view');
    view.dataset.view = id;
    view.hidden = true;
    viewBodies.set(id, view);
    sidebarBody.append(view);
    const button = icon(VIEW_ICONS[id] || '•', VIEW_LABELS[id] || id, () => {
      if (settings.activeView === id && !settings.sidebarCollapsed) toggleSidebar();
      else showView(id);
    }, 'ide-activity-item');
    viewButtons.set(id, button);
    activityBar.append(button);
  }
  const activitySpacer = el('div', 'ide-activity-spacer');
  activityBar.append(activitySpacer);

  // -- bottom panel -----------------------------------------------------
  const panelBodies = new Map();
  const panelButtons = new Map();
  function showPanelTab(id, { restore = false } = {}) {
    if (!panelBodies.has(id)) return;
    settings.activePanelTab = id;
    if (!restore) settings.panelCollapsed = false;
    writeIdeSettings(settings);
    for (const [key, node] of panelBodies) node.hidden = key !== id;
    for (const [key, button] of panelButtons) button.classList?.toggle('active', key === id);
    applyLayout();
  }
  for (const id of panels) {
    const content = el('div', 'ide-panel-view');
    content.dataset.panel = id;
    content.hidden = true;
    panelBodies.set(id, content);
    panelBody.append(content);
    const button = el('button', 'ide-panel-tab', PANEL_LABELS[id] || id);
    button.type = 'button';
    button.addEventListener('click', () => showPanelTab(id));
    panelButtons.set(id, button);
    panelTabList.append(button);
  }

  function toggleSidebar() {
    settings.sidebarCollapsed = !settings.sidebarCollapsed;
    writeIdeSettings(settings);
    applyLayout();
  }
  function togglePanel() {
    settings.panelCollapsed = !settings.panelCollapsed;
    writeIdeSettings(settings);
    applyLayout();
  }
  function dockSidebar(side) {
    settings.panelSide = side === 'right' ? 'right' : 'left';
    writeIdeSettings(settings);
    applyLayout();
  }

  function applyLayout() {
    outer.className = `ide side-${settings.panelSide}${settings.sidebarCollapsed ? ' sidebar-collapsed' : ''}${settings.panelCollapsed ? ' panel-collapsed' : ''}`;
    outer.style?.setProperty('--ide-sidebar-width', `${settings.sidebarWidth}px`);
    outer.style?.setProperty('--ide-panel-height', `${settings.outputHeight}px`);
    sidebar.hidden = settings.sidebarCollapsed;
    sideSplit.handle.hidden = settings.sidebarCollapsed;
    panelBody.hidden = settings.panelCollapsed;
    panelSplit.handle.hidden = settings.panelCollapsed;
    panelFold.textContent = settings.panelCollapsed ? '▲' : '▼';
  }

  const sideSplit = dragHandle('ide-splitter-vertical', event => {
    const rect = outer.getBoundingClientRect?.();
    const next = event.keyStep !== undefined ? settings.sidebarWidth + event.keyStep
      : settings.panelSide === 'left' ? event.clientX - (rect?.left || 0) - 48 : (rect?.right || 0) - event.clientX - 48;
    settings.sidebarWidth = Math.max(180, Math.min(620, Math.round(next)));
    outer.style?.setProperty('--ide-sidebar-width', `${settings.sidebarWidth}px`);
  }, () => writeIdeSettings(settings), 'vertical');

  const panelSplit = dragHandle('ide-splitter-horizontal', event => {
    const rect = main.getBoundingClientRect?.();
    const next = event.keyStep !== undefined ? settings.outputHeight - event.keyStep : (rect?.bottom || 0) - event.clientY;
    settings.outputHeight = Math.max(90, Math.min(640, Math.round(next)));
    outer.style?.setProperty('--ide-panel-height', `${settings.outputHeight}px`);
  }, () => writeIdeSettings(settings), 'horizontal');

  const panelFold = icon('▼', '패널 접기/펼치기', togglePanel, 'ide-panel-fold');
  panelTools.append(icon('⇄', '패널 좌우 이동', () => dockSidebar(settings.panelSide === 'left' ? 'right' : 'left'), 'ide-panel-dock'), panelFold);

  main.append(tabStrip, breadcrumb, editorArea, panelSplit.handle, panel);
  if (settings.panelSide === 'right') body.append(activityBar, main, sideSplit.handle, sidebar);
  else body.append(activityBar, sidebar, sideSplit.handle, main);

  // -- menu bar ---------------------------------------------------------
  let openMenu = null;
  function closeMenus() { if (openMenu) { openMenu.hidden = true; openMenu = null; } }
  window.addEventListener('click', event => { if (openMenu && !menubar.contains?.(event.target)) closeMenus(); });
  window.addEventListener('keydown', event => { if (event.key === 'Escape') closeMenus(); });
  function setMenus(definitions) {
    clear(menubar);
    for (const menu of definitions) {
      const wrap = el('div', 'ide-menu');
      const button = el('button', 'ide-menu-button', menu.label);
      button.type = 'button';
      const list = el('div', 'ide-menu-list');
      list.hidden = true;
      for (const item of menu.items || []) {
        if (item.separator) { list.append(el('div', 'ide-menu-separator')); continue; }
        const entry = el('button', 'ide-menu-item');
        entry.type = 'button';
        entry.append(el('span', 'ide-menu-label', item.label));
        if (item.shortcut) entry.append(el('span', 'ide-menu-shortcut', item.shortcut));
        if (item.checked !== undefined) entry.classList?.add(item.checked ? 'checked' : 'unchecked');
        entry.disabled = item.disabled === true;
        entry.addEventListener('click', () => {
          closeMenus();
          Promise.resolve().then(item.run).catch(showError);
        });
        list.append(entry);
      }
      button.addEventListener('click', () => {
        const wasOpen = openMenu === list;
        closeMenus();
        if (!wasOpen) { list.hidden = false; openMenu = list; }
      });
      wrap.append(button, list);
      menubar.append(wrap);
    }
  }
  setMenus(menus);

  // -- status bar -------------------------------------------------------
  const statusItems = new Map();
  function setStatus(id, text, { side = 'left', tone = '', title: hint = '', run } = {}) {
    let item = statusItems.get(id);
    if (!item) {
      item = run ? el('button', 'ide-status-item') : el('span', 'ide-status-item');
      if (run) { item.type = 'button'; item.addEventListener('click', () => Promise.resolve().then(run).catch(showError)); }
      statusItems.set(id, item);
      (side === 'right' ? statusRight : statusLeft).append(item);
    }
    item.className = `ide-status-item${tone ? ` ${tone}` : ''}`;
    item.textContent = text ?? '';
    item.hidden = text === null || text === undefined || text === '';
    if (hint) item.title = hint;
    return item;
  }

  outer.append(titlebar, toasts, body, statusBar);
  showView(settings.activeView, { restore: true });
  showPanelTab(settings.activePanelTab, { restore: true });
  applyLayout();

  return {
    element: outer, settings, titlebar, titleActions, activityBar, sidebar, sidebarTools, editorArea,
    tabStrip, breadcrumb, panel, panelTools, statusBar,
    view: id => viewBodies.get(id),
    panelView: id => panelBodies.get(id),
    showView, showPanelTab, setMenus, setStatus, toggleSidebar, togglePanel, dockSidebar,
    setSubtitle: text => { titleCenter.textContent = text || ''; },
    sidebarHeading: text => { sidebarHeading.textContent = text; },
    clearView(id) { const node = viewBodies.get(id); if (node) clear(node); return node; },
    clearPanel(id) { const node = panelBodies.get(id); if (node) clear(node); return node; },
    dispose() { sideSplit.release(); panelSplit.release(); closeMenus(); }
  };
}

export { PANEL_LABELS, VIEW_LABELS };
