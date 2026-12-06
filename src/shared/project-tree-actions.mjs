import { el, action, confirmAction, showError, createDialog, closeDialog } from './dom.mjs';
import { fileIcon } from './file-types.mjs';
import { svgIcon } from './icons.mjs';
import { projectMoveDestinations } from './project-move.mjs';

// Every sibling reserves one chevron column, whether or not it can expand.
export function projectChevronSlot(expandable = false) {
  if (expandable) return svgIcon('right', 'project-chevron');
  const slot = el('span', 'project-chevron project-chevron-spacer');
  slot.setAttribute('aria-hidden', 'true');
  return slot;
}
import { removeFocusedPopup, menuIndex } from './context-menu.mjs';

export function nameSelection(name, folder = false) {
  const dot = name.lastIndexOf('.');
  return [0, !folder && dot > 0 ? dot : name.length];
}
export function extensionOf(name) {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot) : '';
}
export function projectFileKinds(language, forms = false) {
  const code = { java: [['Java 클래스', '.java', 'NewClass', 'class']], csharp: [['C# 클래스', '.cs', 'NewClass', 'class']], python: [['Python 파일', '.py', 'new_file', 'file']],
    c: [['C 소스 파일', '.c', 'new_file', 'file'], ['C 헤더 파일', '.h', 'new_header', 'file']],
    cpp: [['C++ 소스 파일', '.cpp', 'new_file', 'file'], ['C++ 헤더 파일', '.hpp', 'new_header', 'file']] }[language] || [];
  return [...code, ...(forms ? [['화면 폼', '.cs', 'Form', 'form']] : []),
    ['일반 텍스트', '.txt', 'NewFile', 'file'], ['JSON', '.json', 'config', 'file'], ['XML', '.xml', 'config', 'file'],
    ['Markdown', '.md', 'README', 'file'], ['SQL', '.sql', 'query', 'file'], ['설정 파일', '.config', 'App', 'file'],
    ['Properties', '.properties', 'config', 'file'], ['YAML', '.yaml', 'config', 'file'],
    ['기타 파일', '', 'NewFile', 'file']].filter(Boolean).map(([label, ext, name, kind]) => ({ label, ext, name, kind }));
}
export function chooseProjectFile(language, forms, { folder = '', create } = {}) {
  return new Promise(resolve => {
    const previous = document.activeElement;
    const dialog = createDialog('app-settings-dialog add-problem-dialog new-project-file-dialog', { label: '새 파일' });
    const form = el('form', 'add-problem-form new-project-file-form'); form.method = 'dialog';
    const head = el('header', 'add-problem-head');
    head.append(el('h2', '', '새 파일'), el('p', 'small-muted', '파일 종류와 이름을 지정하세요.'));
    const kinds = projectFileKinds(language, forms);
    const select = el('select', 'field-input'); select.setAttribute('aria-label', '파일 종류');
    select.size = Math.min(7, kinds.length);
    kinds.forEach((kind, i) => { const opt = el('option', '', kind.label + (kind.ext ? ' (' + kind.ext + ')' : '')); opt.value = String(i); select.append(opt); });
    select.value = '0';
    const name = el('input', 'field-input'); name.setAttribute('aria-label', '파일 이름'); name.maxLength = 240; name.spellcheck = false;
    const nameField = el('label', 'field'); nameField.append(el('span', 'field-label', '파일 이름'), name);
    const typeField = el('label', 'field'); typeField.append(el('span', 'field-label', '파일 종류'), select);
    const location = el('div', 'new-project-file-location');
    location.append(svgIcon('folderOpen'), el('span', 'small-muted', '생성 위치'), el('strong', '', folder || '프로젝트 루트'));
    const preview = el('div', 'new-project-file-preview'), previewPath = el('strong'), previewIcon = el('span', 'new-project-file-icon');
    const hint = el('p', 'small-muted'), error = el('p', 'field-warning');
    error.setAttribute('role', 'alert'); error.hidden = true;
    preview.setAttribute('role', 'status');
    preview.append(previewIcon, previewPath);
    const footer = el('footer', 'row-buttons add-problem-foot');
    const add = el('button', 'button primary', '파일 생성'); add.type = 'submit';
    const cancel = el('button', 'button subtle', '취소'); cancel.type = 'button';
    footer.append(cancel, add);
    let done = false, busy = false;
    const choice = () => kinds[Number(select.value)] || kinds[0];
    const fileName = () => { const value = name.value.trim(), k = choice(); return value && k.ext && !extensionOf(value) ? value + k.ext : value; };
    const update = () => {
      const k = choice(), value = fileName();
      previewPath.textContent = value ? (folder ? folder + '/' : '') + value : '파일 이름을 입력하세요.';
      previewIcon.replaceChildren(fileIcon(value || k.name + k.ext));
      hint.textContent = k.kind === 'form' ? '화면 폼과 Designer.cs, resx 파일이 함께 생성됩니다.' : k.kind === 'class' ? '클래스 기본 코드가 자동으로 생성됩니다.' : k.ext ? '확장자를 생략하면 ' + k.ext + '가 자동으로 추가됩니다.' : '원하는 확장자를 직접 입력할 수 있습니다.';
      error.hidden = true;
      add.disabled = busy || !value;
    };
    const resetName = () => { const k = choice(); name.value = k.name + k.ext; update(); };
    resetName();
    select.addEventListener('change', resetName); name.addEventListener('input', update);
    const finish = value => { if (done) return; done = true; closeDialog(dialog, previous); resolve(value); };
    form.addEventListener('submit', async event => {
      event.preventDefault(); if (busy || done) return;
      const k = choice(), value = fileName();
      if (!value) { name.focus(); return; }
      busy = true; add.disabled = cancel.disabled = select.disabled = name.disabled = true; error.hidden = true;
      try {
        if (k.ext && extensionOf(value).toLowerCase() !== k.ext.toLowerCase() &&
            !await confirmAction('파일 확장명을 변경할까요?', '변경', { detail: '파일 형식과 실행 결과에 영향을 줄 수 있습니다.', warning: true })) return;
        const result = { ...k, initial: value };
        if (create && await create(result) === false) return;
        finish(result);
      } catch (cause) {
        error.textContent = cause?.message || String(cause); error.hidden = false;
      } finally {
        busy = false;
        if (!done) { add.disabled = !fileName(); cancel.disabled = select.disabled = name.disabled = false; name.focus(); }
      }
    });
    cancel.addEventListener('click', () => { if (!busy) finish(null); });
    dialog.addEventListener('cancel', event => { event.preventDefault(); if (!busy) finish(null); });
    dialog.addEventListener('close', () => finish(null));
    const fields = el('div', 'new-project-file-fields'), details = el('div', 'new-project-file-details');
    details.append(nameField, hint, location, preview, error);
    fields.append(typeField, details);
    form.append(head, fields, footer);
    dialog.append(form); document.body.append(dialog); dialog.showModal(); name.focus(); name.setSelectionRange?.(...nameSelection(name.value));
  });
}

// Native select and dialog affordances keep the alternative usable without a pointer.
export function chooseProjectDestination(target, paths, folderLabel) {
  const destinations = projectMoveDestinations(target, paths);
  if (!destinations.length) return Promise.resolve(null);
  return new Promise(resolve => {
    const dialog = createDialog('app-settings-dialog add-problem-dialog', { label: '프로젝트 항목 이동' });
    const previous = document.activeElement;
    const form = el('form', 'add-problem-form');
    form.method = 'dialog';
    const select = el('select', 'field-input');
    select.setAttribute('aria-label', '대상 ' + folderLabel);
    select.size = Math.min(8, destinations.length);
    for (const [index, path] of destinations.entries()) {
      const option = el('option', '', path || '프로젝트 루트');
      option.value = String(index); select.append(option);
    }
    select.value = '0';
    const move = el('button', 'button primary', '이동'); move.type = 'submit';
    const cancel = el('button', 'button subtle', '취소'); cancel.type = 'button';
    const footer = el('footer', 'row-buttons add-problem-foot'); footer.append(cancel, move);
    const preview = el('p', 'small-muted');
    preview.setAttribute('role', 'status');
    const updatePreview = () => {
      const folder = destinations[Number(select.value)];
      const name = target.path.split('/').at(-1);
      preview.textContent = folder === undefined ? '' : '이동 후 경로: ' + (folder ? folder + '/' : '') + name;
    };
    select.addEventListener('change', updatePreview);
    updatePreview();
    form.append(el('h2', '', '항목 이동'), el('p', 'small-muted', '현재 경로: ' + target.path),
      el('p', 'small-muted', '이동할 ' + folderLabel + '를 선택하세요. 다음 확인 화면에서 참조 변경을 검토합니다.'), select, preview, footer);
    let done = false;
    const finish = value => {
      if (done) return; done = true;
      closeDialog(dialog, previous);
      resolve(value);
    };
    form.addEventListener('submit', e => { e.preventDefault(); finish(destinations[Number(select.value)] ?? null); });
    cancel.addEventListener('click', () => finish(null));
    dialog.addEventListener('cancel', e => { e.preventDefault(); finish(null); });
    dialog.addEventListener('close', () => finish(null));
    dialog.append(form); document.body.append(dialog); dialog.showModal(); select.focus();
  });
}

export function attachTreeActions(host, { language, operations, containers, revealFolder }) {
  const folderLabel = language === 'java' ? '패키지' : '폴더';
  let menu, editing;
  const closeMenu = (popup = menu) => {
    if (!popup || popup !== menu) return false;
    // focusout is synchronous on Chromium. Clear the active reference before blurring/removing.
    menu = null;
    removeFocusedPopup(popup);
    return true;
  };
  function editName(row, label, initial, folder, commit, temporary = false) {
    editing?.(); closeMenu();
    const input = el('input', 'project-inline-name'); input.value = initial; input.maxLength = 240; input.spellcheck = false;
    input.setAttribute('aria-label', folder ? folderLabel + ' 이름' : '파일 이름');
    input.title = 'Enter: 확정 · Esc: 취소';
    label.hidden = true; label.after(input);
    let finished = false, busy = false;
    const finish = (restoreFocus = false) => {
      if (finished) return;
      finished = true; input.remove(); label.hidden = false;
      const parent = row.parentElement;
      if (temporary) row.remove();
      if (editing === finish) editing = null;
      if (restoreFocus) {
        const target = temporary ? parent?.closest?.('details')?.querySelector?.('summary') || host.querySelector?.('.project-root-label') : row;
        if (target?.isConnected) target.focus?.({ preventScroll: true });
      }
    };
    editing = finish;
    for (const type of ['click', 'mousedown', 'contextmenu']) input.addEventListener(type, e => e.stopPropagation());
    input.addEventListener('keydown', async e => {
      e.stopPropagation();
      if (e.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
      if (e.key === 'Escape') { e.preventDefault(); if (!busy) finish(true); return; }
      if (e.key !== 'Enter' || busy) return;
      e.preventDefault(); busy = true;
      try {
        const value = input.value.trim();
        if (!value) throw new Error('이름을 입력하세요.');
        if (temporary && !folder && extensionOf(initial) !== extensionOf(value) &&
            !await confirmAction('파일 확장명을 변경할까요?', '변경', { detail: '파일 형식과 실행 결과에 영향을 줄 수 있습니다.', warning: true })) { input.focus(); return; }
        const committed = await commit(value);
        if (committed === false) { input.focus(); return; }
        finish(true);
      } catch (error) { showError(error); input.focus(); }
      finally { busy = false; }
    });
    input.addEventListener('blur', () => { if (!busy) finish(); });
    input.focus(); input.setSelectionRange(...nameSelection(initial, folder)); input.scrollIntoView?.({ block: 'nearest' });
  }
  const canCreate = folder => !operations.restricted || operations.canCreate?.(folder ? 'folder' : 'file') === true;
  async function create(path, folder) {
    closeMenu();
    if (!canCreate(folder)) return;
    if (!folder) {
      await chooseProjectFile(language, operations.forms, { folder: path, create: async kind => {
        if (!host.isConnected || !containers.has(path) || !canCreate(false)) throw new Error('프로젝트 또는 생성 권한이 변경되었습니다. 다시 시도하세요.');
        return operations.create(path, kind, kind.initial);
      } });
      return;
    }
    const kind = { kind: 'folder', initial: language === 'java' ? 'newpackage' : 'NewFolder' };
    if (!host.isConnected) return;
    revealFolder(path);
    const parent = containers.get(path); if (!parent) return;
    const row = el('div', 'project-pending-row'), label = el('span', 'project-file-name', kind.initial);
    row.append(projectChevronSlot(), folder ? svgIcon(language === 'java' ? 'box' : 'folder', 'project-folder-icon') : fileIcon(kind.initial));
    row.append(label); parent.prepend(row);
    editName(row, label, kind.initial, folder, value => operations.create(path, kind, value), true);
  }
  function showMenu(row, label, target, event, addOnly = false) {
    event.preventDefault(); event.stopPropagation(); closeMenu();
    const previous = document.activeElement;
    const popup = el('div', 'project-row-menu'); menu = popup; popup.setAttribute('role', 'menu'); popup.tabIndex = -1;
    const directory = target.kind === 'folder' ? target.path : target.path.split('/').slice(0, -1).join('/');
    const item = (title, run, disabled = false, checked, hint) => {
      const button = action(title, async () => { if (closeMenu(popup) && host.isConnected && row.isConnected) { row.focus?.({ preventScroll: true }); try { await run(); } catch (error) { showError(error); } } }, 'button subtle compact');
      button.disabled = disabled; button.setAttribute('role', checked === undefined ? 'menuitem' : 'menuitemcheckbox');
      if (checked !== undefined) {
        button.setAttribute('aria-checked', String(checked));
        button.prepend(svgIcon(checked ? 'check' : 'file', 'project-menu-check' + (checked ? '' : ' unchecked')));
      }
      if (hint) button.title = hint;
      popup.append(button);
    };
    if (canCreate(false)) item('새 파일', () => create(directory, false));
    if (canCreate(true)) item('새 ' + folderLabel, () => create(directory, true));
    if (!addOnly) {
      if (target.path && (!operations.restricted || target.kind === 'file')) {
        item('이름 변경', () => editName(row, label, target.path.split('/').at(-1), target.kind === 'folder', value => operations.rename(target, value)), operations.canRename?.(target) === false);
        if (!operations.restricted) {
          if (operations.move) item('다른 ' + folderLabel + '로 이동…', async () => {
            const path = await chooseProjectDestination(target, containers.keys(), folderLabel);
            if (path !== null && host.isConnected && row.isConnected) await operations.move(target, path);
          }, !projectMoveDestinations(target, containers.keys()).length);
          item('잘라내기', () => operations.copy(target, true));
          item('복사', () => operations.copy(target, false));
        }
      }
      if (!operations.restricted) item('붙여넣기', () => operations.paste(directory), !operations.canPaste());
      if (target.kind === 'file' && !operations.restricted && operations.fileSettings) {
        const settings = operations.fileSettings(target);
        if (settings?.permissions?.length) {
          popup.append(el('div', 'project-menu-section', '학생 권한'));
          for (const permission of settings.permissions) item(permission.label, permission.run, permission.disabled, permission.checked, permission.hint);
        }
        if (settings?.controls) {
          popup.append(el('div', 'project-menu-section', 'GUI 설정'));
          item(settings.controls.label, settings.controls.run);
        }
      }
      if (target.path && (!operations.restricted || target.kind === 'file')) item('삭제', () => operations.remove(target), operations.canRemove?.(target) === false);
    }
    // Keep the popup in the tree: rebuilding the view also disposes stale menus.
    host.append(popup);
    const rect = row.getBoundingClientRect();
    const pointer = event.type === 'contextmenu' && (event.clientX !== 0 || event.clientY !== 0);
    const x = pointer ? event.clientX : rect.right;
    const y = pointer ? event.clientY : rect.bottom;
    popup.style.left = Math.max(4, Math.min(x, window.innerWidth - popup.offsetWidth - 4)) + 'px';
    popup.style.top = Math.max(4, Math.min(y, window.innerHeight - popup.offsetHeight - 4)) + 'px';
    popup.addEventListener('keydown', e => {
      if (e.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (closeMenu(popup) && previous?.isConnected) previous.focus?.({ preventScroll: true }); return; }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault(); e.stopPropagation();
      const enabled = [...popup.querySelectorAll('button:not(:disabled)')], i = enabled.indexOf(document.activeElement);
      enabled[menuIndex(i, enabled.length, e.key)]?.focus({ preventScroll: true });
    });
    popup.addEventListener('focusout', e => { if (!popup.contains(e.relatedTarget)) closeMenu(popup); });
    (popup.querySelector('button:not(:disabled)') || popup).focus();
  }
  return function bind(row, label, target) {
    if (operations.restricted && target.kind !== 'file' && !canCreate(false) && !canCreate(true)) return;
    row.addEventListener('contextmenu', e => showMenu(row, label, target, e));
    row.addEventListener('keydown', e => {
      if (e.target !== row || e.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
      if (e.key === 'F2' && target.path && (!operations.restricted || target.kind === 'file') && operations.canRename?.(target) !== false) { e.preventDefault(); e.stopPropagation(); editName(row, label, target.path.split('/').at(-1), target.kind === 'folder', v => operations.rename(target, v)); }
      if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) { showMenu(row, label, target, e); return; }
      if (operations.restricted || e.repeat || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
      const key = e.key.toLowerCase();
      if (target.path && operations.copy && (key === 'x' || key === 'c')) {
        e.preventDefault(); e.stopPropagation(); operations.copy(target, key === 'x');
      } else if (key === 'v' && operations.paste && operations.canPaste?.()) {
        e.preventDefault(); e.stopPropagation();
        const directory = target.kind === 'folder' ? target.path : target.path.split('/').slice(0, -1).join('/');
        Promise.resolve().then(() => operations.paste(directory)).catch(showError);
      }
    });
    if (target.kind === 'folder' && (canCreate(false) || canCreate(true))) {
      const plus = el('button', 'project-row-add', '+'); plus.type = 'button'; plus.title = '새 항목'; plus.setAttribute('aria-label', '새 항목');
      plus.addEventListener('click', e => showMenu(row, label, target, e, true)); row.append(plus);
    }
  };
}
