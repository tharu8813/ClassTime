export const api = window.classTime;
export function el(tag, className = '', content) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (content !== undefined && content !== null) element.textContent = String(content);
  return element;
}
export function action(label, handler, className = 'button') {
  const element = el('button', className, label);
  element.type = 'button';
  element.addEventListener('click', () => Promise.resolve().then(handler).catch(showError));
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
export function showError(error) { toast(error?.message || String(error), 'error'); }
export function toast(message, type = 'info') {
  const box = document.getElementById('toast-host') || document.body;
  const item = el('div', `toast ${type}`, message);
  item.setAttribute('role', type === 'error' ? 'alert' : 'status');
  item.setAttribute('aria-atomic', 'true');
  box.append(item);
  setTimeout(() => item.remove(), 6000);
}
export function shell(role, title, tagline) {
  const outer = el('div', 'app-shell');
  const header = el('header', 'app-header');
  const brand = el('div', 'app-brand');
  brand.append(el('span', 'brand-glyph', 'C'), el('span', 'brand-name', 'ClassTime'), el('span', 'role-tag', title));
  const detail = el('div', 'header-detail');
  detail.append(el('span', 'offline-marker', '● 오프라인'), el('span', 'header-tagline', tagline));
  header.append(brand, detail);
  const host = el('div', 'toast-host'); host.id = 'toast-host';
  outer.append(header, host);
  document.body.dataset.role = role;
  return outer;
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
