import { el, labeled } from './dom.mjs';

export function askSubmissionIdentity(previous = {}) {
  return new Promise(resolve => {
    const focused = document.activeElement;
    const dialog = el('dialog', 'app-settings-dialog');
    dialog.setAttribute('aria-label', '제출자 확인');
    const form = el('form', 'profile-form');
    const fields = Object.fromEntries([['name', '이름'], ['className', '반'], ['number', '번호']].map(([key, label]) => [key, labeled(label)]));
    for (const [key, field] of Object.entries(fields)) {
      field.input.value = previous[key] || '';
      field.input.required = true;
      field.input.maxLength = 100;
      form.append(field.wrap);
    }
    const error = el('p', 'field-warning'); error.setAttribute('role', 'alert');
    const buttons = el('div', 'row-buttons');
    const save = el('button', 'button primary', '파일 저장 계속'); save.type = 'submit';
    const cancel = el('button', 'button subtle', '취소'); cancel.type = 'button';
    buttons.append(save, cancel); form.append(error, buttons);
    dialog.append(el('h2', '', '제출자 확인'), el('p', 'muted', '제출 파일에 기록할 이름·반·번호를 입력하세요.'), form);
    let closed = false;
    function finish(identity) {
      if (closed) return;
      closed = true;
      dialog.close(); dialog.remove();
      if (focused?.isConnected) focused.focus();
      resolve(identity);
    }
    cancel.addEventListener('click', () => finish(null));
    dialog.addEventListener('cancel', event => { event.preventDefault(); finish(null); });
    dialog.addEventListener('close', () => finish(null));
    form.addEventListener('submit', event => {
      event.preventDefault();
      const identity = Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.input.value.trim()]));
      const missing = Object.keys(fields).find(key => !identity[key]);
      if (missing) { error.textContent = '이름·반·번호를 모두 입력해 주세요.'; fields[missing].input.focus(); return; }
      finish(identity);
    });
    document.body.append(dialog);
    dialog.showModal();
    fields.name.input.focus();
  });
}
