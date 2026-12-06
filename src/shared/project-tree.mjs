import { bindContextMenu, menuAction, buttonMenuAction, copyMenuAction } from './context-menu.mjs';
import { el, action, clear } from './dom.mjs';
import { svgIcon } from './icons.mjs';
import { fileIcon } from './file-types.mjs';
import { attachTreeActions, projectChevronSlot } from './project-tree-actions.mjs';
import { attachProjectMove } from './project-move.mjs';

// Paths are relative to the source root; never invent an extra src/ in the saved Java path.
export function projectTree(files, folders = [], language = 'java') {
  const root = { path: '', name: '', folders: [], files: [] };
  const byPath = new Map([['', root]]);
  function ensure(path) {
    const key = path.toLowerCase();
    if (byPath.has(key)) return byPath.get(key);
    const parts = path.split('/'), name = parts.pop(), parent = ensure(parts.join('/'));
    const node = { path, name, folders: [], files: [] }; parent.folders.push(node); byPath.set(key, node);
    return node;
  }
  for (const path of folders) ensure(path);
  for (const file of files) {
    const parts = file.path.split('/'), name = parts.pop();
    ensure(parts.join('/')).files.push({ name, file, children: [] });
  }
  for (const node of byPath.values()) {
    if (language === 'csharp') {
      const owners = new Map(node.files.map(item => [item.name.toLowerCase(), item]));
      node.files = node.files.filter(item => {
        const match = /^(.*)\.(?:designer\.cs|resx)$/i.exec(item.name);
        const owner = match && owners.get(match[1].toLowerCase() + '.cs');
        if (!owner || owner === item) return true;
        owner.children.push(item); return false;
      });
    }
    node.folders.sort((a, b) => a.name.localeCompare(b.name));
    node.files.sort((a, b) => a.name.localeCompare(b.name));
    for (const file of node.files) file.children.sort((a,b) => a.name.localeCompare(b.name));
    node.entries = [...node.folders.map(folder => ({ folder, path: folder.path })), ...node.files.map(item => ({ item, path: item.file.path }))];

  }
  return root;
}
// Key by the caller's problem-specific expansion map, or its source array when no map is provided.
// Do not key by the shared sidebar host: switching problems must not inherit a search.
const treePreferences = new WeakMap();
const paneScrollListeners = new WeakMap();
const hostKeys = new WeakMap();
// Keep permission semantics shared by row decorations and teacher menu entries.
export function projectFilePermissions(file, structuralLocked = false) {
  return [
    { key: 'edit', label: '내용 수정 허용', checked: !file.readOnly, disabled: false, short: '수정' },
    { key: 'allowStudentDelete', label: '파일 삭제 허용', checked: !structuralLocked && !file.guiForm && file.allowStudentDelete === true, disabled: structuralLocked || !!file.guiForm, short: '삭제' },
    { key: 'allowStudentRename', label: '이름 변경 허용', checked: !structuralLocked && !file.guiForm && file.allowStudentRename === true, disabled: structuralLocked || !!file.guiForm, short: '이름' }
  ];
}
export function createProjectTree(host, { title, language, files, folders, onFile, onFolder = () => {}, selectedFolder = '', folderOpen, operations, fileSettings = operations?.fileSettings }) {
  const key = folderOpen || files;
  let preference = treePreferences.get(key);
  if (!preference) { preference = { search: '', scrollTop: 0, rootExpanded: true }; treePreferences.set(key, preference); }
  folderOpen ||= new Map();
  const oldFocus = hostKeys.get(host) === key && host.contains?.(document.activeElement) ? document.activeElement : null;
  hostKeys.set(host, key);
  const focusKey = oldFocus?.classList?.contains('project-search-input') ? 'search' : oldFocus?._projectFocusKey;
  const searchSelection = focusKey === 'search' ? [oldFocus.selectionStart, oldFocus.selectionEnd] : null;
  clear(host);
  const decorations = new Map();
  const buttons = new Map(), folderRows = new Map(), branches = new Map(), ancestors = new Map();
  let selectedId, activeFolder = selectedFolder;
  const navigationRows = [];
  const data = projectTree(files, folders, language);
  const containers = new Map();
  const bindActions = operations ? attachTreeActions(host, { language, operations, containers, revealFolder(path) {
    search.value = ''; preference.rootExpanded = true; filter();
    for (const [key, branch] of branches) if (key === path || path.startsWith(key + '/')) { branch.open = true; folderOpen.set(key, true); }
  } }) : null;
  const header = el('div', 'project-tree-header');
  const heading = el('div', 'project-title');
  heading.append(svgIcon('box'), el('h3', 'project-heading', title));
  const collapse = action('', () => setExpanded(false), 'project-icon-button', 'collapseAll');
  collapse.title = '모두 접기'; collapse.setAttribute('aria-label', collapse.title);
  const expand = action('', () => setExpanded(true), 'project-icon-button', 'expandAll');
  expand.title = '모두 펼치기'; expand.setAttribute('aria-label', expand.title);
  header.append(heading, collapse, expand);
  const searchRow = el('div', 'project-search');
  const search = el('input', 'project-search-input'); search.type = 'search'; search.placeholder = '파일 이름 검색'; search.setAttribute('aria-label', '프로젝트 파일 검색');
  search.value = preference.search;
  searchRow.append(svgIcon('search'), search);
  const mover = operations?.move ? attachProjectMove(host, operations, () => !search.value.trim() && !host.querySelector('.project-inline-name')) : null;
  const root = el('div', 'project-tree-root');
  const rootLabel = operations ? el('div', 'button subtle project-root-label project-editable-row') : action('', toggleRoot, 'button subtle project-root-label');
  if (operations) {
    rootLabel.tabIndex = 0;
    rootLabel.setAttribute('role', 'button');
    rootLabel.addEventListener('click', toggleRoot);
    rootLabel.addEventListener('keydown', event => {
      if (event.target !== rootLabel || event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggleRoot(); }
    });
  }
  const rootName = el('span', '', language === 'java' ? 'src' : '프로젝트 루트');
  rootLabel.append(projectChevronSlot(true), svgIcon('folderOpen', 'project-folder-icon'), rootName, el('span', 'project-count', String(files.length)));
  containers.set('', root); bindActions?.(rootLabel, rootName, { kind: 'folder', path: '' });
  mover?.destination(rootLabel, '', () => setRootExpanded(true));
  if (!operations) bindContextMenu(rootLabel, () => [buttonMenuAction(expand), buttonMenuAction(collapse)]);
  rootLabel.title = '소스 루트 · 파일 ' + files.length + '개';
  const empty = el('p', 'project-tree-empty small-muted'); empty.hidden = true;
  host.append(header, searchRow);
  if (operations?.move && !operations.restricted) {
    host.append(el('p', 'small-muted project-keyboard-help', 'Shift+F10: 메뉴 · Ctrl+X/C/V: 이동·복사·붙여넣기'));
  }
  host.append(rootLabel, root, empty);
  rootLabel._projectFocusKey = 'root';
  navigationRows.push({ row: rootLabel, lineage: [] });
  function setRootExpanded(value, remember = true) {
    if (remember) preference.rootExpanded = value;
    root.hidden = !value;
    rootLabel.setAttribute('aria-expanded', String(value));
    rootLabel.classList.toggle('root-expanded', value);
  }
  function toggleRoot() { chooseFolder(''); setRootExpanded(root.hidden); }
  rootLabel.addEventListener('keydown', event => {
    if (event.target !== rootLabel || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault(); setRootExpanded(event.key === 'ArrowRight');
    }
  });
  function setExpanded(value) {
    setRootExpanded(value);
    for (const [key, branch] of branches) { branch.open = value; folderOpen.set(key, value); }
  }
  function chooseFolder(path) {
    activeFolder = path;
    for (const [key, row] of folderRows) row.classList?.toggle?.('folder-selected', key === path);
    rootLabel.classList?.toggle?.('folder-selected', path === '');
    onFolder(path);
  }
  function branchFor(key, parent) {
    const details = el('details', 'project-folder');
    details.open = folderOpen.get(key) !== false;
    details.addEventListener('toggle', () => { if (!search.value?.trim()) folderOpen.set(key, details.open); });
    branches.set(key, details); parent.append(details); return details;
  }
  function fileButton(item, parent, lineage, form = false) {
    const file = item.file;
    const openFile = () => { chooseFolder(file.path.split('/').slice(0, -1).join('/')); onFile(file); };
    const button = operations ? el('div', 'button subtle project-file project-editable-row') : action('', openFile, 'button subtle project-file');
    if (operations) { button.tabIndex = 0; button.setAttribute('role', 'button'); button.addEventListener('click', openFile); button.addEventListener('keydown', e => { if (e.target === button && !e.isComposing && e.keyCode !== 229 && !e.defaultPrevented && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); e.stopPropagation(); openFile(); } }); }
    const name = el('span', 'project-file-name', item.name);
    // A form summary already owns the chevron slot; other files reserve the same width.
    if (!form) button.append(projectChevronSlot());
    button.append(fileIcon(file.path, { form }), name);
    bindActions?.(button, name, { kind: 'file', path: file.path, id: file.id });
    const status = el('span', 'project-file-status');
    button.append(status);
    const decorate = () => {
      clear(status);
      const settings = fileSettings?.({ kind: 'file', path: file.path, id: file.id });
      const labels = [];
      if (settings) {
        for (const permission of settings.permissions || []) {
          labels.push(permission.label + (permission.checked ? ': 허용' : ': 금지'));
          if (permission.key === 'edit' || permission.checked) {
            const text = permission.key === 'edit' ? (permission.checked ? '편집' : '읽기') : permission.short;
            const badge = el('span', 'project-permission-badge' + (permission.checked ? ' allowed' : ' locked'), text);
            badge.title = labels.at(-1); status.append(badge);
          }
        }
        if (settings.controls) {
          const count = settings.controls.count || 0;
          const badge = el('span', 'project-permission-badge controls', 'GUI ' + count);
          badge.title = '필수 컨트롤 ' + count + '개'; status.append(badge); labels.push(badge.title);
        }
      } else if (file.readOnly) { status.append(svgIcon('lock', 'file-readonly-icon')); labels.push('읽기 전용'); }
      button.title = [file.path, ...labels].join(' · ');
      button.setAttribute('aria-label', button.title);
    };
    decorations.set(file.id, decorate); decorate();
    if (!operations) bindContextMenu(button, () => [buttonMenuAction(button, '파일 열기'), copyMenuAction('파일 이름 복사', item.name), copyMenuAction('상대 경로 복사', file.path)]);
    buttons.set(file.id, button); ancestors.set(file.id, lineage);
    button._projectFocusKey = 'file:' + file.id;
    button.setAttribute('aria-current', 'false');
    navigationRows.push({ row: button, lineage, form });
    parent.append(button); return button;
  }
  function visit(node, parent, lineage = []) {
    for (const entry of node.entries) {
      const dir = entry.folder;
      if (dir) {
      const details = branchFor(dir.path, parent), summary = el('summary', 'project-folder-row');
      const name = el('span', 'project-file-name', dir.name);
      summary.append(projectChevronSlot(true), svgIcon(language === 'java' ? 'box' : 'folder', 'project-folder-icon'), name);
      bindActions?.(summary, name, { kind: 'folder', path: dir.path });
      summary.title = dir.path; folderRows.set(dir.path, summary);
      summary._projectFocusKey = 'folder:' + dir.path;
      navigationRows.push({ row: summary, lineage });
      summary.addEventListener('click', () => chooseFolder(dir.path));
      if (!operations) bindContextMenu(summary, () => [menuAction(details.open ? '접기' : '펼치기', () => { details.open = !details.open; }), copyMenuAction('상대 경로 복사', dir.path)]);
      details.append(summary); const body = el('div', 'project-folder-children'); details.append(body); containers.set(dir.path, body);
      mover?.source(summary, { kind: 'folder', path: dir.path });
      mover?.destination(summary, dir.path, () => { details.open = true; });
      if (!dir.entries.length) {
        const emptyFolder = el('div', 'project-empty-folder');
        emptyFolder.append(projectChevronSlot(), el('span', 'small-muted', '비어있는 폴더'));
        body.append(emptyFolder);
      } else visit(dir, body, [...lineage, details]);
      continue;
      }
      const item = entry.item;
      if (!item.children.length) mover ? mover.source(fileButton(item, parent, lineage), { kind: 'file', path: item.file.path, id: item.file.id }) : fileButton(item, parent, lineage);
      else {
        const key = 'form:' + item.file.path;
        const details = branchFor(key, parent); details.classList.add('project-form-group');
        const summary = el('summary', 'project-form-row');
        summary.append(projectChevronSlot(true));
        const main = fileButton(item, summary, [...lineage, details], true);
        main.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); });
        mover?.source(summary, { kind: 'file', path: item.file.path, id: item.file.id });
        details.append(summary);
        const body = el('div', 'project-folder-children'); details.append(body);
        for (const child of item.children) fileButton(child, body, [...lineage, details]);
      }
    }
  }
  visit(data, root);
  chooseFolder(activeFolder === '' || folderRows.has(activeFolder) ? activeFolder : '');
  function filter() {
    preference.search = search.value || '';
    const query = preference.search.trim().toLowerCase();
    setRootExpanded(!!query || preference.rootExpanded !== false, false);
    const visibleBranches = new Set();
    // A matching folder shows its contents and all parents, even when empty.
    const matchingFolders = new Set([...folderRows.keys()].filter(path => query && path.toLowerCase().includes(query)));
    for (const path of matchingFolders) {
      for (const [key, branch] of branches) if (key === path || path.startsWith(key + '/')) visibleBranches.add(branch);
    }
    let count = 0;
    for (const file of files) {
      const match = !query || file.path.toLowerCase().includes(query);
      const button = buttons.get(file.id); if (button) button.hidden = !match;
      if (match) { count++; for (const branch of ancestors.get(file.id) || []) visibleBranches.add(branch); }
    }
    // A matching nested file must retain its form row as the group label.
    for (const [key, branch] of branches) {
      const visible = !query || visibleBranches.has(branch) || key.toLowerCase().includes(query);
      branch.hidden = !visible;
      if (query && visible) branch.open = true;
      else if (!query) branch.open = folderOpen.get(key) !== false;
      if (query && key.startsWith('form:') && visible) {
        const owner = files.find(file => file.path === key.slice(5));
        if (owner) buttons.get(owner.id).hidden = false;
      }
    }
    empty.hidden = query ? count > 0 || [...branches.values()].some(branch => !branch.hidden) : files.length > 0 || branches.size > 0;
    empty.textContent = query ? '일치하는 파일이나 폴더가 없습니다.' : '아직 파일이 없습니다.';
  }
  search.addEventListener('input', filter);
  for (const { row } of navigationRows) row.addEventListener('keydown', event => {
    if (event.target !== row || event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    const visible = navigationRows.filter(entry => (entry.row === rootLabel || !root.hidden) && !entry.row.hidden && entry.lineage.every((branch, index) => !branch.hidden && (branch.open || (entry.form && index === entry.lineage.length - 1))));
    const index = visible.findIndex(entry => entry.row === row);
    if (index < 0) return;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? visible.length - 1 : Math.max(0, Math.min(visible.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)));
    event.preventDefault();
    visible[next]?.row.focus?.({ preventScroll: true });
    visible[next]?.row.scrollIntoView?.({ block: 'nearest' });
  });
  filter();
  // The sidebar body usually owns scrolling, while standalone trees can scroll themselves.
  const pane = host.closest?.('.ide-sidebar-body') || host.parentElement || host;
  const view = host.closest?.('[role="tabpanel"]');
  paneScrollListeners.get(pane)?.();
  const visible = () => host.isConnected !== false && !view?.hidden;
  const recordScroll = () => { if (visible()) preference.scrollTop = pane.scrollTop || 0; };
  const restoreScroll = () => { if (visible()) pane.scrollTop = preference.scrollTop; };
  const observer = view && typeof globalThis.MutationObserver === 'function' ? new globalThis.MutationObserver(restoreScroll) : null;
  observer?.observe(view, { attributes: true, attributeFilter: ['hidden'] });
  paneScrollListeners.set(pane, () => { pane.removeEventListener('scroll', recordScroll); observer?.disconnect(); });
  pane.addEventListener('scroll', recordScroll);
  restoreScroll();
  if (focusKey) {
    const target = focusKey === 'search' ? search : navigationRows.find(entry => entry.row._projectFocusKey === focusKey && (entry.row === rootLabel || !root.hidden) && !entry.row.hidden && entry.lineage.every(branch => !branch.hidden && branch.open))?.row;
    target?.focus?.({ preventScroll: true });
    if (target === search && searchSelection?.every(Number.isInteger)) search.setSelectionRange?.(...searchSelection);
  }
  return { buttons, refreshFileSettings(fileId) { if (fileId) decorations.get(fileId)?.(); else for (const decorate of decorations.values()) decorate(); }, select(fileId) {
    const changed = selectedId !== fileId;
    if (changed) {
      for (const [id, active] of [[selectedId, false], [fileId, true]]) {
        const button = buttons.get(id);
        if (button) { button.setAttribute('aria-current', String(active)); button.classList?.toggle?.('selected', active); }
      }
      selectedId = fileId;
    }
    if (changed && fileId) for (const branch of ancestors.get(fileId) || []) {
      if (!branch.hidden) branch.open = true;
    }
  } };
}

const identifier = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const csharpIdentifier = /^[A-Za-z_][A-Za-z0-9_]*$/;
const reserved = new Set('class public private protected internal static void int string namespace package import using new return if else for while switch case default null true false abstract final sealed interface enum struct extends implements this super base'.split(' '));
export function classSource(language, path, namespace = '') {
  const parts = path.split('/'), filename = parts.pop(), ext = language === 'java' ? '.java' : '.cs';
  if (!filename.endsWith(ext)) throw new Error('클래스 파일 확장자가 올바르지 않습니다.');
  const name = filename.slice(0, -ext.length), valid = language === 'java' ? identifier : csharpIdentifier;
  if (![...parts, name].every(part => valid.test(part) && !reserved.has(part))) throw new Error('클래스·패키지 이름에는 유효한 식별자를 사용하세요.');
  if (language === 'java') return (parts.length ? 'package ' + parts.join('.') + ';\n\n' : '') + 'public class ' + name + ' {\n}\n';
  const ns = [namespace, ...parts].filter(Boolean).join('.');
  if (!ns) return 'public class ' + name + '\n{\n}\n';
  if (!ns.split('.').every(part => /^[\p{L}_][\p{L}\p{N}_]*$/u.test(part) && !reserved.has(part))) throw new Error('유효한 C# 네임스페이스를 사용하세요.');
  return 'namespace ' + ns + '\n{\n    public class ' + name + '\n    {\n    }\n}\n';
}
export function canAddProjectPath(path, files, folders = [], isFolder = false) {
  const key = path.toLowerCase(), paths = files.map(file => file.path.toLowerCase());
  if (paths.some(p => key === p || key.startsWith(p + '/') || (!isFolder && p.startsWith(key + '/')))) return false;
  return !folders.some(folder => { const p = folder.toLowerCase(); return p === key || (!isFolder && p.startsWith(key + '/')); });
}
