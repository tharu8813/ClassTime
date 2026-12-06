import { el, labeled, action, createDialog, closeDialog } from './dom.mjs';

let backupDialogSequence = 0;

// No password in application settings, logs, or recent files. Clear fields on every exit.
export function requestBackupPassword(restore = false, inspect = false) {
  return new Promise(resolve => {
    const previous = document.activeElement;
    const id = 'portable-backup-' + (++backupDialogSequence);
    const dialog = createDialog('app-settings-dialog lesson-settings-dialog', { labelledBy: id + '-title' });
    const form = el('form', 'lesson-settings-form');
    const header = el('header', 'add-problem-head');
    const heading = el('h2', '', inspect ? '암호화 백업 검사' : restore ? '암호화 백업 복원' : '암호화 백업 만들기');
    heading.id = id + '-title'; header.append(heading);
    const body = el('div', 'lesson-settings-body');
    body.append(el('p', 'muted', inspect ? '암호와 백업 데이터가 정상인지 검사합니다. 원본과 현재 작업은 변경하지 않습니다.' : restore ? '백업을 새 파일로 복원합니다. 기존 원본은 덮어쓰지 않습니다. 복구 키는 이 PC의 보호 저장소로 이전됩니다.' : '학생 제출물과 복구 키까지 암호화합니다. 다른 PC에서 복원할 때 이 암호가 필요합니다. 잊으면 복원할 수 없습니다. 12자 이상의 긴 암호를 사용하세요.'));
    const password = labeled('백업 암호', '');
    password.input.type = 'password'; password.input.required = true; password.input.minLength = 12;
    password.input.maxLength = 256; password.input.autocomplete = restore ? 'current-password' : 'new-password';
    const confirm = labeled('백업 암호 확인', '');
    confirm.input.type = 'password'; confirm.input.required = !restore; confirm.input.autocomplete = 'new-password';
    confirm.input.maxLength = 256;
    body.append(password.wrap); if (!restore) body.append(confirm.wrap);
    const error = el('p', 'field-warning'); error.id = id + '-error'; error.setAttribute('role', 'alert'); body.append(error);
    for (const input of [password.input, confirm.input]) {
      input.setAttribute('aria-describedby', error.id);
      input.addEventListener('input', () => {
        error.textContent = '';
        password.input.removeAttribute('aria-invalid'); confirm.input.removeAttribute('aria-invalid');
      });
    }
    const invalid = (input, message) => {
      input.setAttribute('aria-invalid', 'true'); error.textContent = message; input.focus();
    };
    const footer = el('footer', 'lesson-settings-foot');
    const submit = el('button', 'button primary', inspect ? '백업 선택 및 검사' : restore ? '백업 선택 및 복원' : '저장 위치 선택'); submit.type = 'submit';
    let done = false;
    function finish(value) {
      if (done) return; done = true;
      password.input.value = confirm.input.value = '';
      closeDialog(dialog, previous);
      resolve(value);
    }
    footer.append(action('취소', () => finish(null), 'button subtle'), submit);
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (password.input.value.length < 12 || !password.input.value.trim()) { invalid(password.input, '백업 암호는 12자 이상이어야 합니다.'); return; }
      if (!restore && password.input.value !== confirm.input.value) { invalid(confirm.input, '암호 확인이 일치하지 않습니다.'); return; }
      finish(password.input.value);
    });
    dialog.addEventListener('cancel', event => { event.preventDefault(); finish(null); });
    dialog.addEventListener('close', () => finish(null));
    form.append(header, body, footer); dialog.append(form); document.body.append(dialog); dialog.showModal(); password.input.focus();
  });
}
