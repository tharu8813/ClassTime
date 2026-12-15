import { svgIcon } from './icons.mjs';
import { bindKeyboardTooltip } from './keyboard-tooltip.mjs';

// Read classTime at call time. A preview window and the tests replace it after this module loads.
export const api = new Proxy({}, {
  get(_target, property) {
    const bridge = globalThis.window?.classTime;
    const value = bridge?.[property];
    return typeof value === 'function' ? value.bind(bridge) : value;
  }
});
export function el(tag, className = '', content) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (content !== undefined && content !== null) element.textContent = String(content);
  return element;
}
export function action(label, handler, className = 'button', icon) {
  const element = el('button', className, label);
  if (icon) element.append(svgIcon(icon));
  element.type = 'button';
  element.addEventListener('click', () => Promise.resolve().then(handler).catch(showError));
  return element;
}
export function iconButton(icon, label, handler, className = 'button subtle compact', { keyboardTooltip = true } = {}) {
  const element = action('', handler, className, icon);
  element.classList.add('icon-only');
  element.title = label;
  element.setAttribute('aria-label', label);
  if (keyboardTooltip) bindKeyboardTooltip(element);
  return element;
}
export function labeled(label, value = '', multi = false) {
  const wrap = el('label', 'field');
  const text = el('span', 'field-label', label);
  const input = el(multi ? 'textarea' : 'input', 'field-input');
  input.value = value;
  if (multi) input.rows = 3;
  wrap.append(text, input);
  return { wrap, input };
}
export function clear(element) { element.replaceChildren(); }
// Modal callers own their promise/close guard. These helpers preserve native dialog semantics.
export function createDialog(className, { label, labelledBy } = {}) {
  const dialog = el('dialog', className);
  if (labelledBy) dialog.setAttribute('aria-labelledby', labelledBy);
  else if (label) dialog.setAttribute('aria-label', label);
  return dialog;
}
export function restorePopupFocus(previous, doc) {
  if (!previous?.isConnected || previous.disabled || previous.matches?.(':disabled') ||
      previous.getAttribute?.('aria-disabled') === 'true' ||
      previous.closest?.('[inert], [hidden], [aria-hidden="true"]') ||
      (previous.getClientRects && !previous.getClientRects().length)) return false;
  const activeModal = doc?.activeElement?.closest?.('dialog[open]');
  if (activeModal && !activeModal.contains(previous)) return false;
  previous.focus?.({ preventScroll: true });
  return true;
}
export function removeDialog(dialog, previous) {
  dialog.remove();
  restorePopupFocus(previous, dialog.ownerDocument);
}
export function closeDialog(dialog, previous) {
  if (dialog.open) dialog.close();
  removeDialog(dialog, previous);
}
export function normalizeStatusTone(tone) {
  switch (tone) {
    case 'info': case 'running': return 'info';
    case 'success': case 'ok': return 'ok';
    case 'warning': case 'warn': return 'warn';
    case 'error': case 'err': return 'err';
    default: return '';
  }
}
export function confirmAction(message, action, { detail, warning = false } = {}) {
  return api.invoke('window:confirm', { message, action, detail, warning });
}
export function showError(error) { toast(error?.message || String(error), 'error'); }
export function createToastHost() {
  const host = el('div', 'toast-host'); host.id = 'toast-host'; return host;
}
const TOAST_TONES = Object.freeze({ info: 'info', success: 'checkCircle', warning: 'warning', error: 'error' });
const TOAST_LABELS = Object.freeze({ info: '안내', success: '완료', warning: '주의', error: '오류' });
export function toastTarget(doc = document) {
  const modal = doc.activeElement?.closest?.('dialog[open]');
  if (modal) {
    let host = modal.querySelector(':scope > .toast-host');
    if (!host) {
      host = doc.createElement('div'); host.className = 'toast-host';
      modal.append(host);
    }
    return host;
  }
  return doc.getElementById('toast-host') || doc.body;
}
export function toast(message, type = 'info') {
  const box = toastTarget();
  const tone = Object.hasOwn(TOAST_TONES, type) ? type : 'info';
  const item = el('div', `toast ${tone}`);
  const content = el('span');
  content.append(el('strong', '', TOAST_LABELS[tone] + ': '), el('span', '', message));
  item.append(svgIcon(TOAST_TONES[tone]), content);
  item.setAttribute('role', tone === 'error' ? 'alert' : 'status');
  item.setAttribute('aria-atomic', 'true');
  box.append(item);
  // A long instruction (a leftover edit lock, for example) needs more than the usual six seconds to read.
  setTimeout(() => item.remove(), Math.min(20000, Math.max(6000, String(message ?? '').length * 120)));
}
// Use the same role artwork as the native Electron windows and installers.
export function appendAppBrand(brand, role, { title = 'ClassTime', preview = false, logoClass, nameClass } = {}) {
  const icon = el('img', logoClass);
  icon.src = role === 'student'
    ? new URL('../../electron/icons/student.png', import.meta.url).href
    : new URL('../../electron/icons/teacher.png', import.meta.url).href;
  icon.alt = '';
  icon.draggable = false;
  const name = role === 'student' ? 'Student' : 'Editor';
  const version = el('span', 'app-brand-version');
  version.hidden = true;
  brand.append(icon, el('span', nameClass, `${title} ${name}`), version);
  if (preview) brand.append(el('span', 'app-brand-preview', '미리보기'));
  if (typeof api.invoke === 'function') Promise.resolve().then(() => api.invoke('app:info')).then(info => {
    if (info?.version) { version.textContent = `v${info.version}`; version.hidden = false; }
  }).catch(() => {});
}
export function shell(role, title, tagline) {
  const outer = el('div', 'app-shell');
  const header = el('header', 'app-header');
  const brand = el('div', 'app-brand');
  appendAppBrand(brand, role, { preview: title === '미리보기', logoClass: 'brand-glyph', nameClass: 'brand-name' });
  const detail = el('div', 'header-detail');
  detail.append(el('span', 'header-tagline', tagline));
  header.append(brand, detail);
  const host = createToastHost();
  outer.append(header, host);
  document.body.dataset.role = role;
  return outer;
}
/** "12월 2일 오후 8:05" (the year only when it is not this year). Lists and tables use this instead of
 *  toLocaleString(), whose "2026. 12. 2. 오후 8:05:00" is long and shows seconds nobody needs. */
export function formatWhen(value, { seconds = false } = {}) {
  const time = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(time.getTime())) return '';
  const options = { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}) };
  if (time.getFullYear() !== new Date().getFullYear()) options.year = 'numeric';
  return time.toLocaleString('ko-KR', options);
}
export function badge(text, cls = '') { return el('span', `pill ${cls}`, text); }
export function validateName(name) { if (!name?.trim()) throw new Error('학생 이름을 먼저 입력해 주세요.'); return name.trim(); }
export function formatError(result) {
  if (result.error) return `실행 도구 오류: ${result.error}`;
  let message = result.stage === 'compile' ? '컴파일 오류' : '실행 결과';
  message += `\n${result.stdout || '(출력 없음)'}`;
  if (result.stderr) message += `\n\n오류 출력\n${result.stderr}`;
  if (result.timedOut) message += '\n시간 제한을 초과했어요.';
  if (result.overflow) message += '\n출력 크기 제한을 초과했어요.';
  message += `\n\n종료 코드: ${result.exitCode}`;
  return message;
}
