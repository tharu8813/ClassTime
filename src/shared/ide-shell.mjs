import { el, clear, showError, iconButton } from './dom.mjs';
import { svgIcon } from './icons.mjs';
import { readIdeSettings, writeIdeSettings, applyIdeChrome, defaultPanelLayout, matchesShortcut, PANEL_TABS, SIDE_VIEWS, watchIdeSettings } from './ide-settings.mjs';
import { openAppSettings } from './app-settings.mjs';
import { createCommandPalette } from './command-palette.mjs';
import { createResizeHandle } from './resize-handle.mjs';
import { createPanelDocking } from './panel-docking.mjs';

// A single IDE frame for both roles: menu bar, activity bar, dockable side panel,
// editor area with file tabs, bottom output panel and a status bar (REWORK 5.1, Q38).
const PANEL_LABELS = { console: '콘솔', problems: '문제 설명', tests: '테스트 결과', diagnostics: '진단', database: 'DB' };
const VIEW_ICONS = { explorer: 'folder', project: 'folderOpen', properties: 'settings', tests: 'checkCircle', workspace: 'settings', packs: 'box' };
const PANEL_ICONS = { console: 'terminal', problems: 'book', tests: 'checkCircle', diagnostics: 'warning', database: 'database' };
const VIEW_LABELS = { explorer: '탐색기', properties: '속성', tests: '테스트', run: '실행', workspace: '워크스페이스 설정', packs: '실행 환경 팩' };

const frameButton = (icon, label, handler, className = '') => iconButton(icon, label, handler, `ide-icon-button ${className}`);

function updateTabs(bodies, buttons, active, floating) {
  for (const [id, body] of bodies) body.hidden = !floating(id) && id !== active;
  for (const [id, button] of buttons) {
    button.classList.toggle('active', id === active);
    button.setAttribute('aria-selected', String(id === active));
    button.tabIndex = id === active ? 0 : -1;
  }
}

function bindTabKeys(container, buttons, { vertical = false, select }) {
  container.addEventListener('keydown', event => {
    const ordered = [...container.children];
    const entries = [...buttons].filter(([, button]) => !button.hidden).sort(([, a], [, b]) => ordered.indexOf(a) - ordered.indexOf(b));
    const index = entries.findIndex(([, button]) => button === event.target);
    if (index < 0 || event.altKey || event.ctrlKey || event.metaKey) return;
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

export function createIdeShell({ role, roleLabel, title = 'ClassTime', subtitle = '', menus = [], views = SIDE_VIEWS, panels = PANEL_TABS } = {}) {
  const settings = readIdeSettings();
  const docking = createPanelDocking();
  const tabGroups = new Map();
  applyIdeChrome(settings);
  if (document.body?.dataset) document.body.dataset.role = role;

  const outer = el('div', 'ide');
  const titlebar = el('header', 'ide-titlebar');
  const brand = el('div', 'ide-brand');
  const logo = el('span', 'ide-logo'); logo.append(svgIcon('code'));
  brand.append(logo, el('span', 'ide-product', title));
  if (roleLabel) brand.append(el('span', 'ide-role', roleLabel));
  const menubar = el('nav', 'ide-menubar');
  menubar.setAttribute('role', 'menubar');
  menubar.setAttribute('aria-label', '주 메뉴');
  const titleCenter = el('div', 'ide-window-title', subtitle);
  const titleActions = el('div', 'ide-title-actions');
  titleActions.append(frameButton('search', '명령 팔레트', () => { refreshCommands(); palette.open(); }),
    frameButton('settings', '앱 설정', () => openAppSettings({ role })));
  titlebar.append(brand, menubar, titleCenter, titleActions);
  const navigation = el('div', 'ide-navigation');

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
  const labels = role === 'student' ? { ...VIEW_LABELS, run: '학습 기록',
    ...(views.includes('project') ? { explorer: '문제 목록', project: '프로젝트 탐색기', properties: '문제 도구' } : {}) }
    : { ...VIEW_LABELS, ...(views.includes('properties') ? {} : { explorer: '수업과 문제' }), run: '저장 이력' };
  const icons = { ...VIEW_ICONS, ...(role === 'student' && views.includes('project') ? { explorer: 'book' } : {}), run: 'history' };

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
    sidebarHeading.textContent = labels[id] || id;
    refreshDockedTabs();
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
      if (docking.get(`sidebar-${id}`)?.popup) docking.open(docking.get(`sidebar-${id}`));
      else if (settings.activeView === id && !settings.sidebarCollapsed) toggleSidebar();
      else showView(id);
    }, 'ide-activity-item');
    // Icon on the left, the view's name on the right (both apps), so every side view is readable.
    button.append(el('span', 'ide-activity-label', labels[id] || id));
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-controls', `ide-view-${id}`);
    viewButtons.set(id, button);
    activityBar.append(button);
  }
  const activitySpacer = el('div', 'ide-activity-spacer');
  activityBar.append(activitySpacer);
  activityBar.hidden = views.length === 0;
  bindTabKeys(activityBar, viewButtons, { vertical: true, select: showView });

  // -- bottom panel -----------------------------------------------------
  const panelBodies = new Map();
  const panelButtons = new Map();
  const panelLabels = role === 'teacher' ? { ...PANEL_LABELS, tests: '테스트 편집' } : PANEL_LABELS;
  function showPanelTab(id, { restore = false } = {}) {
    if (!panelButtons.has(id) || panelButtons.get(id).hidden) return;
    settings.activePanelTab = id;
    if (!restore) settings.panelCollapsed = false;
    writeIdeSettings(settings);
    refreshDockedTabs();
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
    button.addEventListener('click', () => {
      const entry = docking.get(`bottom-${id}`);
      if (entry?.popup) docking.open(entry);
      else showPanelTab(id);
    });
    panelButtons.set(id, button);
    panelTabList.append(button);
  }
  panel.hidden = panels.length === 0;
  bindTabKeys(panelTabList, panelButtons, { select: showPanelTab });

  function toggleSidebar() {
    if (!viewBodies.size) return;
    settings.sidebarCollapsed = !settings.sidebarCollapsed;
    writeIdeSettings(settings);
    applyLayout();
  }
  function togglePanel() {
    if (!panelBodies.size) return;
    settings.panelCollapsed = !settings.panelCollapsed;
    writeIdeSettings(settings);
    applyLayout();
  }
  function dockSidebar(side) {
    settings.panelSide = side === 'right' ? 'right' : 'left';
    writeIdeSettings(settings);
    applyLayout();
  }

  let sidebarSide = 'left';
  function applyLayout() {
    if (sidebarSide !== settings.panelSide) {
      sidebarSide = settings.panelSide;
      if (sidebarSide === 'right') {
        body.insertBefore(sideSplit.handle, null);
        body.insertBefore(sidebar, null);
      } else {
        body.insertBefore(sidebar, main);
        body.insertBefore(sideSplit.handle, main);
      }
    }
    outer.className = `ide side-${settings.panelSide}${settings.sidebarCollapsed ? ' sidebar-collapsed' : ''}${settings.panelCollapsed ? ' panel-collapsed' : ''}`;
    outer.style?.setProperty('--ide-sidebar-width', `${settings.sidebarWidth}px`);
    outer.style?.setProperty('--ide-panel-height', `${settings.outputHeight}px`);
    sidebar.hidden = sideSplit.handle.hidden = settings.sidebarCollapsed || !viewBodies.size;
    panelBody.hidden = settings.panelCollapsed;
    panelSplit.handle.hidden = settings.panelCollapsed || !panelBodies.size;
    panelFold.setAttribute?.('aria-expanded', String(!settings.panelCollapsed));
    panelFold.title = settings.panelCollapsed ? '하단 패널 펼치기' : '하단 패널 접기';
    panelFold.setAttribute('aria-label', panelFold.title);
    sideSplit.refresh();
    panelSplit.refresh();
  }

  const sideSplit = createResizeHandle({
    label: '사이드 패널 너비 조절', container: body, direction: () => settings.panelSide === 'right' ? -1 : 1,
    limits: () => {
      const max = body.clientWidth ? Math.min(620, Math.floor(body.clientWidth * 0.42)) : 620;
      return [Math.min(180, max), max];
    },
    size: () => sidebar.getBoundingClientRect?.().width || settings.sidebarWidth,
    resize: width => { settings.sidebarWidth = width; outer.style?.setProperty('--ide-sidebar-width', `${width}px`); },
    save: () => writeIdeSettings(settings)
  });
  const panelSplit = createResizeHandle({
    label: '하단 패널 높이 조절', orientation: 'horizontal', container: main, direction: () => -1,
    limits: () => [90, 640], size: () => settings.outputHeight,
    resize: height => { settings.outputHeight = height; outer.style?.setProperty('--ide-panel-height', `${height}px`); },
    save: () => writeIdeSettings(settings)
  });

  const panelFold = frameButton('expand', '하단 패널 접기', togglePanel, 'ide-panel-fold');
  const sidebarPop = dockButton(() => docking.get(`sidebar-${settings.activeView}`));
  const panelPop = dockButton(() => docking.get(`bottom-${settings.activePanelTab}`));
  const sidebarNotice = frameButton('popOut', '별도 창으로 이동', () => docking.open(docking.get(`sidebar-${settings.activeView}`)), 'ide-floating-notice');
  const panelNotice = frameButton('popOut', '별도 창으로 이동', () => docking.open(docking.get(`bottom-${settings.activePanelTab}`)), 'ide-floating-notice');
  sidebarNotice.append(el('span', '', '별도 창에서 열려 있습니다'));
  panelNotice.append(el('span', '', '별도 창에서 열려 있습니다'));
  sidebarBody.append(sidebarNotice);
  panelBody.append(panelNotice);
  sidebarTools.append(sidebarPop);
  panelTools.append(panelPop, frameButton('dock', '사이드 패널 좌우 이동', () => dockSidebar(settings.panelSide === 'left' ? 'right' : 'left'), 'ide-panel-dock'), panelFold);

  function dockButton(getEntry) {
    return frameButton('popOut', '별도 창으로 열기', () => {
      const entry = getEntry();
      if (entry?.popup) docking.dock(entry);
      else docking.open(entry);
    }, 'ide-pop-out');
  }
  function labelDockButton(button, entry) {
    button.hidden = !entry;
    if (!entry) return;
    button.title = `${entry.popup ? '기본 창으로 되돌리기' : '별도 창으로 열기'} · ${entry.label}`;
    button.setAttribute('aria-label', button.title);
    button.setAttribute('aria-pressed', String(!!entry.popup));
  }
  function refreshDockedTabs() {
    const floating = (group, id) => !!docking.get(`${group}-${id}`)?.popup;
    updateTabs(viewBodies, viewButtons, settings.activeView, id => floating('sidebar', id));
    updateTabs(panelBodies, panelButtons, settings.activePanelTab, id => floating('bottom', id));
    labelDockButton(sidebarPop, docking.get(`sidebar-${settings.activeView}`));
    labelDockButton(panelPop, docking.get(`bottom-${settings.activePanelTab}`));
    sidebarNotice.hidden = !floating('sidebar', settings.activeView);
    panelNotice.hidden = !floating('bottom', settings.activePanelTab);
  }
  function tabOrder(group) {
    const ids = [...tabGroups.get(group).buttons.keys()];
    const saved = (settings.dockOrder?.[group] || []).filter(id => ids.includes(id));
    return [...saved, ...ids.filter(id => !saved.includes(id))];
  }
  function applyTabOrder(group) {
    const { buttons, container, tail } = tabGroups.get(group);
    let next = tail;
    for (const id of tabOrder(group).reverse()) {
      const button = buttons.get(id);
      const children = [...container.children];
      if ((children[children.indexOf(button) + 1] || null) !== next) container.insertBefore(button, next);
      next = button;
    }
  }
  function bindGroup(group, buttons, container, tail = null, draggable = id => true) {
    tabGroups.set(group, { buttons, container, tail });
    for (const [id, button] of buttons) {
      if (draggable(id)) docking.source(button, `${group}-${id}`);
      docking.dropZone(button, entry => entry.group === group, (entry, event) => {
        if (entry.popup) docking.dock(entry);
        if (entry.id === id) return;
        const ids = tabOrder(group).filter(item => item !== entry.id);
        const bounds = button.getBoundingClientRect();
        const after = group === 'sidebar' ? event.clientY > (bounds.top + bounds.bottom) / 2
          : event.clientX > (bounds.left + bounds.right) / 2;
        ids.splice(ids.indexOf(id) + Number(after), 0, entry.id);
        settings.dockOrder = { ...settings.dockOrder, [group]: ids };
        writeIdeSettings(settings);
        applyTabOrder(group);
      });
    }
    applyTabOrder(group);
  }
  function bindDockGroup(group, nodes, buttons, container, home, notice, names, select, tail) {
    for (const [id, node] of nodes) {
      const key = `${group}-${id}`;
      docking.bind({ key, id, group, node, label: names[id] || id, select,
        attach() {
          if (node.parentElement !== home) home.insertBefore(node, notice);
          refreshDockedTabs();
        }, onMove: refreshDockedTabs });
    }
    bindGroup(group, buttons, container, tail);
  }
  bindDockGroup('sidebar', viewBodies, viewButtons, activityBar, sidebarBody, sidebarNotice, labels, showView, activitySpacer);
  bindDockGroup('bottom', panelBodies, panelButtons, panelTabList, panelBody, panelNotice, panelLabels, showPanelTab);

  function bindStatement(node, home, defaultSide, splitter) {
    const key = 'statement';
    const control = dockButton(() => docking.get(key));
    docking.source(control, key);
    function update(floating) {
      home.classList.toggle('statement-left', (settings.statementSide || defaultSide) === 'left');
      if (splitter) splitter.hidden = floating;
      labelDockButton(control, docking.get(key));
    }
    docking.bind({ key, node, label: '문제 설명', group: 'statement', update,
      attach() { if (node.parentElement !== home) home.append(node); update(false); },
      onMove: update });
    return control;
  }
  function bindAuthoringPanels(container, buttons, tabs, select, sync) {
    const notices = new Map();
    for (const id of ['details', 'tests']) {
      const { node, title } = tabs[id];
      const key = `authoring-${id}`;
      const placeholder = frameButton('popOut', '별도 창으로 이동', () => docking.open(docking.get(key)), 'ide-floating-notice');
      placeholder.append(el('span', '', '별도 창에서 열려 있습니다'));
      placeholder.hidden = true;
      notices.set(id, placeholder);
      node.parentElement.insertBefore(placeholder, node);
      const home = node.parentElement;
      docking.bind({ key, id, group: 'authoring', node, label: title,
        attach() {
          if (node.parentElement !== home && placeholder.parentElement === home) home.insertBefore(node, placeholder);
          sync();
        },
        onMove: sync });
    }
    const control = dockButton(() => docking.get(`authoring-${select()}`));
    bindGroup('authoring', buttons, container, null, id => id !== 'code');
    container.append(control);
    tabGroups.get('authoring').tail = control;
    return () => {
      labelDockButton(control, docking.get(`authoring-${select()}`));
      for (const [id, notice] of notices) notice.hidden = select() !== id || !docking.get(`authoring-${id}`)?.popup;
    };
  }
  function resetPanelLayout() {
    docking.dockAll();
    writeIdeSettings({ ...settings, ...defaultPanelLayout() });
  }
  function setPanelAvailable(id, available) {
    const button = panelButtons.get(id);
    if (!button || button.hidden === !available) return;
    button.hidden = !available;
    if (!available) {
      docking.dock(docking.get(`bottom-${id}`));
      if (settings.activePanelTab === id) {
        const fallback = [...panelButtons].find(([, item]) => !item.hidden)?.[0];
        showPanelTab(fallback, { restore: true });
      }
    }
  }
  for (const [side, label] of [['left', '왼쪽'], ['right', '오른쪽']]) {
    docking.target(`${label} 사이드 패널에 놓기`, entry => entry.group === 'sidebar', entry => {
      docking.dock(entry);
      dockSidebar(side);
      entry.select(entry.id);
    }, side);
    docking.target(`문제 설명을 ${label}에 놓기`, entry => entry.group === 'statement', entry => {
      docking.dock(entry);
      writeIdeSettings({ ...settings, statementSide: side });
    }, side);
  }

  main.append(tabStrip, breadcrumb, editorArea, panelSplit.handle, panel);
  body.append(activityBar, sidebar, sideSplit.handle, main);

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
      { group: '보기', label: '패널 배치 초기화', run: resetPanelLayout }
    ];
    if (viewBodies.size) list.push(
      { group: '보기', label: '사이드 패널 접기/펼치기', shortcut: 'Ctrl+B', run: toggleSidebar, like: ['사이드패널', '탐색기'] },
      { group: '보기', label: `사이드 패널을 ${settings.panelSide === 'left' ? '오른쪽' : '왼쪽'}으로 이동`, run: () => dockSidebar(settings.panelSide === 'left' ? 'right' : 'left'), like: ['좌우이동'] });
    if (panelBodies.size) list.push({ group: '보기', label: '하단 패널 접기/펼치기', shortcut: 'Ctrl+J', run: togglePanel, like: ['하단패널', '패널표시'] });
    for (const id of viewBodies.keys()) list.push({ group: '보기', label: `${labels[id] || id} 뷰 열기`, run: () => showView(id), like: [squeeze(labels[id] || id)] });
    for (const [id, button] of panelButtons) if (!button.hidden) list.push({ group: '패널', label: `${panelLabels[id] || id} 패널 열기`, run: () => showPanelTab(id), like: [squeeze(panelLabels[id] || id)] });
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
    definitions = definitions.map(menu => menu.label === '보기' ? { ...menu, items: [
      ...(menu.items || []), { separator: true }, { label: '패널 배치 초기화', icon: 'refresh', run: resetPanelLayout }
    ] } : menu);
    closeMenus();
    clear(menubar);
    menuPanes.length = 0;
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
      for (const item of menu.items || []) {
        if (item.separator) { list.append(el('div', 'ide-menu-separator')); continue; }
        const entry = el('button', 'ide-menu-item');
        entry.type = 'button';
        if (item.icon) entry.append(svgIcon(item.icon, 'ide-menu-icon'));
        entry.append(el('span', 'ide-menu-label', item.label));
        if (item.shortcut) entry.append(el('span', 'ide-menu-shortcut', item.shortcut));
        entry.setAttribute('role', item.checked === undefined ? 'menuitem' : 'menuitemcheckbox');
        if (item.checked !== undefined) {
          entry.setAttribute('aria-checked', String(item.checked === true));
          if (item.checked) entry.append(svgIcon('check', 'ide-menu-check'));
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
  function setStatus(id, text, { side = 'left', tone = '', title: hint = '', run, icon } = {}) {
    let item = statusItems.get(id);
    if (!item) {
      item = run ? el('button', 'ide-status-item') : el('span', 'ide-status-item');
      if (run) { item.type = 'button'; item.addEventListener('click', () => Promise.resolve().then(run).catch(showError)); }
      statusItems.set(id, item);
      (side === 'right' ? statusRight : statusLeft).append(item);
    }
    item.className = `ide-status-item${tone ? ` ${tone}` : ''}`;
    item.textContent = text ?? '';
    if (icon) { item.classList.add('has-icon'); item.append(svgIcon(icon)); }
    item.hidden = text === null || text === undefined || text === '';
    if (hint) item.title = hint;
    return item;
  }

  outer.append(titlebar, navigation, toasts, body, statusBar, palette.element, docking.targets);
  showView(viewBodies.has(settings.activeView) ? settings.activeView : views[0], { restore: true });
  showPanelTab(panelBodies.has(settings.activePanelTab) ? settings.activePanelTab : panels[0], { restore: true });
  applyLayout();

  const stopSettings = watchIdeSettings(next => {
    Object.assign(settings, next);
    if (!viewBodies.has(settings.activeView)) settings.activeView = views[0];
    if (!panelButtons.has(settings.activePanelTab) || panelButtons.get(settings.activePanelTab).hidden) {
      settings.activePanelTab = [...panelButtons].find(([, item]) => !item.hidden)?.[0];
    }
    if (settings.activeView) sidebarHeading.textContent = labels[settings.activeView] || settings.activeView;
    refreshDockedTabs();
    for (const group of tabGroups.keys()) applyTabOrder(group);
    const statement = docking.get('statement');
    statement?.update(!!statement.popup);
    docking.syncChrome();
    applyLayout();
  });
  return {
    element: outer, settings, titlebar, titleActions, navigation, activityBar, sidebar, sidebarTools, editorArea,
    tabStrip, breadcrumb, panel, panelTools, statusBar,
    view: id => viewBodies.get(id),
    panelView: id => panelBodies.get(id),
    showView, showPanelTab, setMenus, setStatus, toggleSidebar, togglePanel, dockSidebar,
    palette, openPalette: () => { refreshCommands(); palette.open(); },
    openSettings: () => openAppSettings({ role }),
    bindStatement, bindAuthoringPanels, setPanelAvailable,
    floating: key => !!docking.get(key)?.popup,
    focusFloating: key => { const entry = docking.get(key); if (entry?.popup) docking.open(entry); },
    clearStatement: () => docking.remove('statement'),
    clearAuthoringPanels() {
      docking.remove('authoring-details');
      docking.remove('authoring-tests');
      tabGroups.delete('authoring');
    },
    setSubtitle: text => { titleCenter.textContent = text || ''; },
    sidebarHeading: text => { sidebarHeading.textContent = text; },
    clearView(id) { const node = viewBodies.get(id); if (node) clear(node); return node; },
    clearPanel(id) { const node = panelBodies.get(id); if (node) clear(node); return node; },
    dispose() {
      stopSettings();
      docking.dockAll();
      sideSplit.release(); panelSplit.release(); closeMenus(); palette.close();
      globalThis.window?.removeEventListener?.('keydown', paletteKey);
      globalThis.window?.removeEventListener?.('click', outsideClick);
      globalThis.window?.removeEventListener?.('keydown', escapeMenu);
    }
  };
}

export { PANEL_LABELS, VIEW_LABELS };
