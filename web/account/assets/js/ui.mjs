// 화면 도우미. 입력값(이메일·비밀번호)은 DOM 밖으로 내보내지 않고 로그에 쓰지 않는다.

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

/** data-view 영역 하나만 보이고 그 제목으로 초점을 옮긴다(화면 읽기 프로그램 안내). */
export function showView(name, { focus = true } = {}) {
  let shown = null;
  for (const view of $$('[data-view]')) {
    const active = view.dataset.view === name;
    view.hidden = !active;
    if (active) shown = view;
  }
  if (!shown) return;
  if (shown.dataset.title) document.title = `${shown.dataset.title} | ClassTime 계정`;
  const heading = $('h1, h2', shown);
  if (focus && heading) {
    heading.setAttribute('tabindex', '-1');
    heading.focus({ preventScroll: false });
  }
}

function errorNode(input) {
  return input ? document.getElementById(`${input.id}-error`) : null;
}

/** 오류가 표시된 칸을 고치기 시작하면 그 칸의 오류 문구를 지운다. */
export function resetFieldErrorOnInput(form) {
  form.addEventListener('input', event => {
    const input = event.target;
    if (input?.getAttribute?.('aria-invalid') !== 'true') return;
    input.removeAttribute('aria-invalid');
    const node = errorNode(input);
    if (node) {
      node.hidden = true;
      node.textContent = '';
    }
  });
}

export function clearFormErrors(form) {
  for (const input of $$('[aria-invalid="true"]', form)) input.removeAttribute('aria-invalid');
  for (const node of $$('.field-error', form)) {
    node.textContent = '';
    node.hidden = true;
  }
  const alert = $('[data-form-alert]', form);
  if (alert) {
    alert.hidden = true;
    alert.textContent = '';
  }
}

/** @param {Record<string,string>} fieldErrors name → 문구 */
export function showFieldErrors(form, fieldErrors) {
  let first = null;
  let count = 0;
  for (const [name, message] of Object.entries(fieldErrors || {})) {
    if (!message) continue;
    const input = form.elements.namedItem(name);
    const node = errorNode(input);
    if (!input || !node) continue;
    input.setAttribute('aria-invalid', 'true');
    node.textContent = message;
    node.hidden = false;
    count += 1;
    first ??= input;
  }
  if (count > 0) {
    showFormAlert(form, count === 1 ? '입력한 내용을 확인하세요.' : `입력한 내용 ${count}곳을 확인하세요.`, { focus: false });
    first.focus();
  }
  return count;
}

export function showFormAlert(form, message, { focus = true } = {}) {
  const alert = $('[data-form-alert]', form);
  if (!alert) return;
  alert.textContent = message;
  alert.hidden = false;
  if (focus) {
    alert.setAttribute('tabindex', '-1');
    alert.focus();
  }
}

export function setBusy(button, busy, busyLabel = '처리 중…') {
  if (!button) return;
  if (busy) {
    button.dataset.label ??= button.textContent;
    button.textContent = busyLabel;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
  } else {
    if (button.dataset.label) button.textContent = button.dataset.label;
    button.disabled = false;
    button.removeAttribute('aria-busy');
  }
}

/** 같은 버튼을 잠시 막는다(메일 다시 보내기 남용 방지). */
export function startCooldown(button, seconds, label) {
  if (!button) return;
  const original = button.dataset.label ?? button.textContent;
  button.dataset.label = original;
  let left = seconds;
  button.disabled = true;
  const tick = () => {
    if (left <= 0) {
      button.disabled = false;
      button.textContent = original;
      return;
    }
    button.textContent = `${label} (${left}초 후 가능)`;
    left -= 1;
    setTimeout(tick, 1000);
  };
  tick();
}

export function bindPasswordToggles(root = document) {
  for (const button of $$('[data-toggle-password]', root)) {
    const input = document.getElementById(button.dataset.togglePassword);
    if (!input) continue;
    button.setAttribute('aria-pressed', 'false');
    button.addEventListener('click', () => {
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      button.setAttribute('aria-pressed', String(show));
      button.textContent = show ? '숨기기' : '보기';
    });
  }
}

/** 상태 문구(aria-live polite). */
export function announce(message) {
  const live = $('[data-live]');
  if (!live) return;
  live.textContent = '';
  setTimeout(() => { live.textContent = message; }, 30);
}
