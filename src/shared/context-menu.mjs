import { api, el, showError, toast, restorePopupFocus } from './dom.mjs';

// Menus are opt-in, so Monaco, editable inputs and unrelated native controls keep their own behavior.
let current = null;
export const menuAction = (label, run, disabled = false) => ({ label, run, disabled });
export function buttonMenuAction(button, label) {
  return menuAction(label || button.getAttribute('aria-label') || button.textContent.trim() || button.title,
    () => { if (!button.disabled && button.getAttribute('aria-disabled') !== 'true') button.click(); }, button.disabled || button.getAttribute('aria-disabled') === 'true');
}
export function buttonMenuActions(container) {
  return Array.from(container.querySelectorAll('button')).filter(button => !button.hidden).map(button => buttonMenuAction(button));
}
export function visibleText(node) {
  return (node?.innerText ?? node?.textContent ?? '').trim();
}
export function copyMenuAction(label, value) {
  return menuAction(label, async () => {
    const text = typeof value === 'function' ? value() : value;
    if (!text) return;
    // Electron denies renderer clipboard permission; use the existing main-window IPC allowlist.
    if (api.invoke) await api.invoke('clipboard:write-text', String(text));
    else await navigator.clipboard.writeText(String(text));
    toast('클립보드에 복사했습니다.', 'success');
  });
}
export function textMenuActions(node, label = '내용 전체 복사') {
  const selection = node.ownerDocument.getSelection?.();
  const selected = selection && !selection.isCollapsed && node.contains(selection.anchorNode) &&
    node.contains(selection.focusNode) ? selection.toString() : '';
  return [
    ...(selected ? [copyMenuAction('선택한 텍스트 복사', selected)] : []),
    { ...copyMenuAction(label, () => visibleText(node)), disabled: !visibleText(node) }
  ];
}
export function menuPosition(x, y, width, height, viewportWidth, viewportHeight) {
  return { left: Math.max(4, Math.min(x, viewportWidth - width - 4)),
    top: Math.max(4, Math.min(y, viewportHeight - height - 4)) };
}
export function menuIndex(index, length, key) {
  if (!length) return -1;
  if (key === 'Home') return 0;
  if (key === 'End') return length - 1;
  if (key === 'ArrowDown') return (index + 1 + length) % length;
  if (key === 'ArrowUp') return (index < 0 ? length - 1 : (index - 1 + length) % length);
  return index;
}
// Chromium can synchronously dispatch blur/focusout during Element.remove().
// Release the focused descendant while the popup is still attached, then recheck its parent.
export function removeFocusedPopup(popup) {
  if (!popup?.parentNode) return;
  const focused = popup.ownerDocument.activeElement;
  if (focused && popup.contains(focused)) focused.blur?.();
  if (popup.parentNode) popup.remove();
}
function showMenu(anchor, entries, x, y) {
  current?.(false);
  const doc = anchor.ownerDocument, win = doc.defaultView;
  const menu = el('div', 'ct-context-menu');
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', '바로 가기 메뉴');
  menu.tabIndex = -1;
  const previous = doc.activeElement;
  const enabled = [];
  let closed = false;
  const close = (restore = false) => {
    if (closed) return false;
    // Invalidate before touching focus or DOM; either can synchronously re-enter close().
    closed = true;
    if (current === close) current = null;
    doc.removeEventListener('pointerdown', outside, true);
    doc.removeEventListener('contextmenu', outside, true);
    doc.removeEventListener('scroll', scrolled, true);
    win.removeEventListener('resize', dismiss);
    win.removeEventListener('blur', dismiss);
    removeFocusedPopup(menu);
    if (restore && !current) restorePopupFocus(previous, doc);
    return true;
  };
  const outside = event => { if (!menu.contains(event.target)) close(false); };
  const scrolled = event => { if (!menu.contains(event.target)) close(false); };
  const dismiss = () => close(false);
  for (const entry of entries) {
    if (!entry) {
      const separator = el('div', 'ct-context-separator');
      separator.setAttribute('role', 'separator'); menu.append(separator); continue;
    }
    if (!entry.label || typeof entry.run !== 'function') continue;
    const button = el('button', 'ct-context-item', entry.label);
    button.type = 'button'; button.tabIndex = -1; button.setAttribute('role', 'menuitem');
    button.disabled = !!entry.disabled;
    button.addEventListener('click', () => {
      if (closed || button.disabled) return;
      if (!anchor.isConnected) { close(false); return; }
      if (close(true)) Promise.resolve().then(entry.run).catch(showError);
    });
    menu.append(button);
    if (!button.disabled) enabled.push(button);
  }
  if (!enabled.length && !menu.children.length) return;
  menu.addEventListener('focusout', event => {
    if (!closed && event.relatedTarget && !menu.contains(event.relatedTarget)) close(false);
  });
  menu.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault(); event.stopPropagation(); close(true); return;
    }
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault(); event.stopPropagation();
      enabled[menuIndex(enabled.indexOf(doc.activeElement), enabled.length, event.key)]?.focus();
    }
  });
  // An open native dialog is a top layer; keep its menu within that dialog.
  (anchor.closest('dialog[open]') || doc.body).append(menu);
  const rect = menu.getBoundingClientRect();
  const pos = menuPosition(x, y, rect.width, rect.height, win.innerWidth, win.innerHeight);
  menu.style.left = pos.left + 'px'; menu.style.top = pos.top + 'px';
  current = close;
  doc.addEventListener('pointerdown', outside, true);
  doc.addEventListener('contextmenu', outside, true);
  doc.addEventListener('scroll', scrolled, true);
  win.addEventListener('resize', dismiss); win.addEventListener('blur', dismiss);
  (enabled[0] || menu).focus({ preventScroll: true });
}
export function bindContextMenu(anchor, getEntries) {
  const open = (event, keyboard = false) => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.target?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"]), .monaco-editor, .ct-context-menu')) return;
    const entries = getEntries(event);
    if (!entries?.some(Boolean)) return;
    event.preventDefault(); event.stopPropagation();
    const rect = anchor.getBoundingClientRect();
    showMenu(anchor, entries, keyboard ? rect.left : event.clientX, keyboard ? rect.bottom : event.clientY);
  };
  anchor.addEventListener('contextmenu', event => open(event, event.clientX === 0 && event.clientY === 0));
  anchor.addEventListener('keydown', event => {
    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) open(event, true);
  });
  return anchor;
}
