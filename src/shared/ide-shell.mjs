import { el, clear, showError } from './dom.mjs';
import { readIdeSettings, writeIdeSettings, applyIdeChrome, matchesShortcut, PANEL_TABS, SIDE_VIEWS, watchIdeSettings } from './ide-settings.mjs';
import { openAppSettings } from './app-settings.mjs';
import { createCommandPalette } from './command-palette.mjs';

// A single IDE frame for both roles: menu bar, activity bar, dockable side panel,
// editor area with file tabs, bottom output panel and a status bar (REWORK 5.1, Q38).
const PANEL_LABELS = { console: '콘솔', problems: '문제 설명', tests: '테스트 결과', diagnostics: '진단', database: 'DB' };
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
  handle.setAttribute('aria-label', orientation === 'vertical' ? '사이드 패널 너비 조절' : '하단 패널 높이 조절');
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
    event.preventDefault?.();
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
  menubar.setAttribute('role', 'menubar');
  menubar.setAttribute('aria-label', '주 메뉴');
  const titleCenter = el('div', 'ide-window-title', subtitle);
  const titleActions = el('div', 'ide-title-actions');
  titleActions.append(icon('⚙', '앱 설정', () => openAppSettings({ role })));
  titlebar.append(brand, menubar, titleCenter, titleActions);

  const toasts = el('div', 'toast-host');
  toasts.id = 'toast-host';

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
  sidebar.append(sidebarTitle, sidebarBody);

  const main = el('div', 'ide-main');
  const tabStrip = el('div', 'ide-tabstrip');
  const breadcrumb = el('div', 'ide-breadcrumb');
  const editorArea = el('div', 'ide-editor-area');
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
    for (const [key, button] of viewButtons) {
      button.classList?.toggle('active', key === id);
      button.setAttribute?.('aria-selected', String(key === id));
    }
    applyLayout();
  }
  for (const id of views) {
    const view = el('div', 'ide-view');
    view.dataset.view = id;
    view.id = `ide-view-${id}`;
    view.setAttribute('role', 'tabpanel');
    view.setAttribute('aria-label', VIEW_LABELS[id] || id);
    view.hidden = true;
    viewBodies.set(id, view);
    sidebarBody.append(view);
    const button = icon(VIEW_ICONS[id] || '•', VIEW_LABELS[id] || id, () => {
      if (settings.activeView === id && !settings.sidebarCollapsed) toggleSidebar();
      else showView(id);
    }, 'ide-activity-item');
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-controls', `ide-view-${id}`);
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
    for (const [key, button] of panelButtons) {
      button.classList?.toggle('active', key === id);
      button.setAttribute?.('aria-selected', String(key === id));
    }
    applyLayout();
  }
  for (const id of panels) {
    const content = el('div', 'ide-panel-view');
    content.dataset.panel = id;
    content.id = `ide-panel-${id}`;
    content.setAttribute('role', 'tabpanel');
    content.setAttribute('aria-label', PANEL_LABELS[id] || id);
    content.hidden = true;
    panelBodies.set(id, content);
    panelBody.append(content);
    const button = el('button', 'ide-panel-tab', PANEL_LABELS[id] || id);
    button.type = 'button';
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-controls', `ide-panel-${id}`);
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
    panelFold.setAttribute?.('aria-expanded', String(!settings.panelCollapsed));
    sideSplit.handle.setAttribute?.('aria-valuenow', String(settings.sidebarWidth));
    sideSplit.handle.setAttribute?.('aria-valuemin', '180');
    sideSplit.handle.setAttribute?.('aria-valuemax', '620');
    panelSplit.handle.setAttribute?.('aria-valuenow', String(settings.outputHeight));
    panelSplit.handle.setAttribute?.('aria-valuemin', '90');
    panelSplit.handle.setAttribute?.('aria-valuemax', '640');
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
  const palette = createCommandPalette();
  let openMenu = null, openMenuButton = null, menuCommands = [];
  function closeMenus() {
    if (openMenu) {
      openMenu.hidden = true;
      const pane = menuPanes.find(entry => entry.list === openMenu);
      if (pane) pane.activeItem = null;
      openMenu = null;
    }
    if (openMenuButton) { openMenuButton.setAttribute?.('aria-expanded', 'false'); openMenuButton = null; }
  }
  // Layout commands belong to the frame itself, so the palette offers them in every role.
  // Each carries the words a role's own menu would use for the same action, so a role
  // that already offers it in its menus does not appear twice in the palette.
  function frameCommands() {
    const list = [
      { group: '설정', label: '앱 설정', shortcut: 'Ctrl+,', run: () => openAppSettings({ role }) },
      { group: '보기', label: '사이드 패널 접기/펼치기', shortcut: 'Ctrl+B', run: toggleSidebar, like: ['사이드패널', '탐색기'] },
      { group: '보기', label: '하단 패널 접기/펼치기', shortcut: 'Ctrl+J', run: togglePanel, like: ['하단패널', '패널표시'] },
      { group: '보기', label: `사이드 패널을 ${settings.panelSide === 'left' ? '오른쪽' : '왼쪽'}으로 이동`, run: () => dockSidebar(settings.panelSide === 'left' ? 'right' : 'left'), like: ['좌우이동'] }
    ];
    for (const id of viewBodies.keys()) list.push({ group: '보기', label: `${VIEW_LABELS[id] || id} 뷰 열기`, run: () => showView(id), like: [squeeze(VIEW_LABELS[id] || id)] });
    for (const id of panelBodies.keys()) list.push({ group: '패널', label: `${PANEL_LABELS[id] || id} 패널 열기`, run: () => showPanelTab(id), like: [squeeze(PANEL_LABELS[id] || id)] });
    return list;
  }
  const squeeze = text => String(text || '').replace(/\s+/g, '');
  function refreshCommands() {
    const taken = menuCommands.map(command => squeeze(command.label));
    const extra = frameCommands().filter(command => {
      const label = squeeze(command.label);
      const hints = [label, ...(command.like || [])];
      return !taken.some(existing => hints.some(hint => existing === label || existing.includes(hint)));
    }).map(({ like, ...command }) => command);
    palette.setCommands([...menuCommands, ...extra]);
  }
  const outsideClick = event => { if (openMenu && !menubar.contains?.(event.target)) closeMenus(); };
  const escapeMenu = event => { if (event.key === 'Escape') closeMenus(); };
  window.addEventListener('click', outsideClick);
  window.addEventListener('keydown', escapeMenu);
  const paletteKey = event => {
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
  function openMenuPane(pane, { focusFirst = false } = {}) {
    closeMenus();
    pane.list.hidden = false;
    openMenu = pane.list;
    openMenuButton = pane.button;
    pane.button.setAttribute('aria-expanded', 'true');
    focusMenuButton(menuPanes.indexOf(pane));
    if (focusFirst) focusMenuItem(pane, 0);
  }
  function enabledItems(pane) { return pane.items.filter(item => !item.disabled); }
  function focusMenuItem(pane, index) {
    const items = enabledItems(pane);
    if (!items.length) return;
    const target = items[(index + items.length) % items.length];
    pane.activeItem = target;
    target.focus?.();
  }
  function stepMenuItem(pane, delta) {
    const items = enabledItems(pane);
    if (!items.length) return;
    const current = items.indexOf(pane.activeItem);
    focusMenuItem(pane, current < 0 ? (delta > 0 ? 0 : items.length - 1) : current + delta);
  }
  function siblingMenu(pane, delta, { keepOpen }) {
    const next = menuPanes[(menuPanes.indexOf(pane) + delta + menuPanes.length) % menuPanes.length];
    if (!next) return;
    if (keepOpen) openMenuPane(next, { focusFirst: true });
    else { closeMenus(); focusMenuButton(menuPanes.indexOf(next)); }
  }
  function setMenus(definitions) {
    clear(menubar);
    menuPanes.length = 0;
    for (const menu of definitions) {
      const wrap = el('div', 'ide-menu');
      const button = el('button', 'ide-menu-button', menu.label);
      button.type = 'button';
      button.setAttribute('aria-haspopup', 'true');
      button.setAttribute('aria-expanded', 'false');
      const list = el('div', 'ide-menu-list');
      list.setAttribute('role', 'menu');
      list.setAttribute('aria-label', menu.label);
      list.hidden = true;
      for (const item of menu.items || []) {
        if (item.separator) { list.append(el('div', 'ide-menu-separator')); continue; }
        const entry = el('button', 'ide-menu-item');
        entry.type = 'button';
        entry.append(el('span', 'ide-menu-label', item.label));
        if (item.shortcut) entry.append(el('span', 'ide-menu-shortcut', item.shortcut));
        entry.setAttribute('role', 'menuitem');
        if (item.checked !== undefined) {
          entry.classList?.add(item.checked ? 'checked' : 'unchecked');
          entry.setAttribute('aria-checked', String(item.checked === true));
        }
        entry.disabled = item.disabled === true;
        entry.tabIndex = -1;
        entry.addEventListener('click', () => {
          closeMenus();
          Promise.resolve().then(item.run).catch(showError);
        });
        list.append(entry);
      }
      button.addEventListener('click', () => {
        const wasOpen = openMenu === list;
        closeMenus();
        if (!wasOpen) {
          list.hidden = false; openMenu = list; openMenuButton = button;
          button.setAttribute('aria-expanded', 'true');
        }
      });
      const pane = { button, list, items: list.children ? [...list.children].filter(node => node.tag === 'button' || node.tagName === 'BUTTON') : [], activeItem: null };
      menuPanes.push(pane);
      button.tabIndex = menuPanes.length === 1 ? 0 : -1;
      button.addEventListener('keydown', event => {
        if (event.key === 'ArrowRight') { event.preventDefault?.(); siblingMenu(pane, 1, { keepOpen: openMenu === pane.list }); }
        else if (event.key === 'ArrowLeft') { event.preventDefault?.(); siblingMenu(pane, -1, { keepOpen: openMenu === pane.list }); }
        else if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
          event.preventDefault?.();
          if (openMenu === pane.list) focusMenuItem(pane, 0);
          else openMenuPane(pane, { focusFirst: true });
        } else if (event.key === 'Escape' && openMenu === pane.list) { event.preventDefault?.(); closeMenus(); }
      });
      list.addEventListener('keydown', event => {
        if (event.key === 'ArrowDown') { event.preventDefault?.(); stepMenuItem(pane, 1); }
        else if (event.key === 'ArrowUp') { event.preventDefault?.(); stepMenuItem(pane, -1); }
        else if (event.key === 'Home') { event.preventDefault?.(); focusMenuItem(pane, 0); }
        else if (event.key === 'End') { event.preventDefault?.(); focusMenuItem(pane, enabledItems(pane).length - 1); }
        else if (event.key === 'ArrowRight') { event.preventDefault?.(); siblingMenu(pane, 1, { keepOpen: true }); }
        else if (event.key === 'ArrowLeft') { event.preventDefault?.(); siblingMenu(pane, -1, { keepOpen: true }); }
        else if (event.key === 'Escape' || event.key === 'Tab') { closeMenus(); pane.button.focus?.(); }
      });
      wrap.append(button, list);
      menubar.append(wrap);
    }
    // The palette mirrors the menus, so each role declares its commands only once.
    menuCommands = (definitions || []).flatMap(menu => (menu.items || [])
      .filter(item => !item.separator && typeof item.run === 'function')
      .map(item => ({ group: menu.label, label: item.label, shortcut: item.shortcut, disabled: item.disabled === true, run: item.run })));
    refreshCommands();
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

  outer.append(titlebar, toasts, body, statusBar, palette.element);
  showView(settings.activeView, { restore: true });
  showPanelTab(panelBodies.has(settings.activePanelTab) ? settings.activePanelTab : panels[0], { restore: true });
  applyLayout();

  const stopSettings = watchIdeSettings(next => {
    Object.assign(settings, next); applyLayout();
    for (const [key, node] of viewBodies) node.hidden = key !== settings.activeView;
    for (const [key, button] of viewButtons) { button.classList?.toggle('active', key === settings.activeView); button.setAttribute('aria-selected', String(key === settings.activeView)); }
    for (const [key, node] of panelBodies) node.hidden = key !== settings.activePanelTab;
    for (const [key, button] of panelButtons) { button.classList?.toggle('active', key === settings.activePanelTab); button.setAttribute('aria-selected', String(key === settings.activePanelTab)); }
  });
  return {
    element: outer, settings, titlebar, titleActions, activityBar, sidebar, sidebarTools, editorArea,
    tabStrip, breadcrumb, panel, panelTools, statusBar,
    view: id => viewBodies.get(id),
    panelView: id => panelBodies.get(id),
    showView, showPanelTab, setMenus, setStatus, toggleSidebar, togglePanel, dockSidebar,
    palette, openPalette: () => { refreshCommands(); palette.open(); },
    openSettings: () => openAppSettings({ role }),
    setSubtitle: text => { titleCenter.textContent = text || ''; },
    sidebarHeading: text => { sidebarHeading.textContent = text; },
    clearView(id) { const node = viewBodies.get(id); if (node) clear(node); return node; },
    clearPanel(id) { const node = panelBodies.get(id); if (node) clear(node); return node; },
    dispose() {
      stopSettings();
      sideSplit.release(); panelSplit.release(); closeMenus(); palette.close();
      globalThis.window?.removeEventListener?.('keydown', paletteKey);
      globalThis.window?.removeEventListener?.('click', outsideClick);
      globalThis.window?.removeEventListener?.('keydown', escapeMenu);
    }
  };
}

export { PANEL_LABELS, VIEW_LABELS };
