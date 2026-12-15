// Dialogs for the student's .classtime file (docs/FILE_FORMAT.md): first-time setup, login, password change
// and carrying over work from an older ClassTime. Each dialog runs its request itself and stays open on an
// error (wrong password, too many attempts) so the student can try again.
import { el, createDialog, closeDialog } from './dom.mjs';
import { svgIcon } from './icons.mjs';

const field = ({ key, label, type = 'text', value = '', autocomplete = 'off', maxLength = 100, required = true, hint, inputMode, placeholder }) => {
  const wrap = el('label', `field auth-field auth-${key}`);
  const input = el('input', 'field-input');
  Object.assign(input, { type, value, maxLength, required, autocomplete, name: key, spellcheck: false });
  if (inputMode) input.inputMode = inputMode;
  if (placeholder) input.placeholder = placeholder;
  wrap.append(el('span', 'field-label', label), input);
  if (hint) wrap.append(el('span', 'field-hint small-muted', hint));
  return { key, wrap, input };
};
const checkbox = (label, { checked = false, disabled = false, hint } = {}) => {
  const wrap = el('label', 'auth-check'), input = el('input');
  Object.assign(input, { type: 'checkbox', checked: checked && !disabled, disabled });
  wrap.append(input, el('span', '', label));
  if (hint) wrap.append(el('span', 'small-muted auth-check-hint', hint));
  return { wrap, input };
};

/**
 * @param submit  async (values, checks) → result; a thrown error is shown in the dialog. The dialog resolves
 *                with the result, or null when cancelled.
 */
export function formDialog({ title, lead, icon = 'lock', groups, checks = [], notes = [], submitLabel, submit, validate = () => null, resetProgress, alternative = null }) {
  return new Promise(resolve => {
    const focused = document.activeElement;
    const dialog = createDialog('app-settings-dialog auth-dialog', { label: title });
    const heading = el('header', 'auth-heading');
    heading.append(svgIcon(icon, 'auth-icon'), el('h2', '', title));
    const form = el('form', 'auth-form'), fields = {};
    for (const group of groups) {
      const row = el('div', group.length > 1 ? 'auth-row' : 'auth-single');
      for (const spec of group) { const made = field(spec); fields[spec.key] = made.input; row.append(made.wrap); }
      form.append(row);
    }
    const boxes = checks.map(([key, label, options]) => [key, checkbox(label, options)]);
    for (const [, box] of boxes) form.append(box.wrap);
    for (const note of notes) form.append(el('p', 'small-muted auth-note', note));
    const error = el('p', 'field-warning auth-error'); error.setAttribute('role', 'alert');
    const buttons = el('div', 'row-buttons dialog-actions');
    const ok = el('button', 'button primary', submitLabel); ok.type = 'submit';
    const cancel = el('button', 'button subtle', '취소'); cancel.type = 'button';
    // One rarely used way out at the left edge: start the file over, or another way to open it.
    const resetLabel = alternative?.label || '진행 상황 초기화', resetRun = alternative?.run || resetProgress;
    const reset = resetRun && el('button', `button subtle dialog-actions-start${alternative ? '' : ' danger-text'}`, resetLabel);
    if (reset) { reset.type = 'button'; buttons.append(reset); }
    buttons.append(cancel, ok); form.append(error, buttons);
    dialog.append(heading);
    if (lead) dialog.append(el('p', 'muted auth-lead', lead));
    dialog.append(form);
    let closed = false, working = false;
    function finish(result) {
      if (closed) return; closed = true;
      for (const input of Object.values(fields)) if (input.type === 'password') input.value = '';
      closeDialog(dialog, focused);
      resolve(result);
    }
    cancel.addEventListener('click', () => { if (!working) finish(null); });
    dialog.addEventListener('cancel', event => { event.preventDefault(); if (!working) finish(null); });
    dialog.addEventListener('close', () => finish(null));
    async function run(request, button, label) {
      if (working) return;
      working = true; ok.disabled = cancel.disabled = true; if (reset) reset.disabled = true;
      button.textContent = '확인하는 중…'; error.textContent = '';
      dialog.classList.add('is-working');
      try {
        const result = await request();
        if (result || button === ok) finish(result);
      } catch (failure) {
        error.textContent = failure?.message || String(failure);
        dialog.classList.add('shake');
        setTimeout(() => dialog.classList.remove('shake'), 400);
        const password = Object.values(fields).find(input => input.type === 'password');
        if (button === ok && password) { password.value = ''; password.focus(); }
      } finally {
        dialog.classList.remove('is-working');
        working = false; ok.disabled = cancel.disabled = false; if (reset) reset.disabled = false;
        button.textContent = label;
        if (button === reset && !closed) reset.focus();
      }
    }
    reset?.addEventListener('click', () => run(resetRun, reset, resetLabel));
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (working) return;
      const values = Object.fromEntries(Object.entries(fields).map(([key, input]) => [key, input.type === 'password' ? input.value : input.value.trim()]));
      const checked = Object.fromEntries(boxes.map(([key, box]) => [key, box.input.checked]));
      const missing = Object.entries(fields).find(([key, input]) => input.required && !values[key]);
      if (missing) { error.textContent = '빈 칸을 모두 채워 주세요.'; missing[1].focus(); return; }
      const problem = validate(values, checked);
      if (problem) { error.textContent = problem.message; fields[problem.field]?.focus(); return; }
      await run(() => submit(values, checked), ok, submitLabel);
    });
    document.body.append(dialog);
    dialog.showModal();
    (Object.values(fields).find(input => !input.value) || Object.values(fields)[0])?.focus();
  });
}

/** How a student is shown. An online lesson's file has only the account name (electron/cloud/enrollment/service.cjs). */
export function studentLabel(profile, { nameFirst = false } = {}) {
  if (!profile) return '';
  if (profile.className === '-' && profile.number === '-') return profile.name;
  const place = `${profile.grade && profile.grade !== '-' ? `${profile.grade}학년 ` : ''}${profile.className}반 ${profile.number}번`;
  return nameFirst ? `${profile.name} · ${place}` : `${place} ${profile.name}`;
}

// Match core/classtime-file.cjs. Existing login passwords are not subject to the new-password policy.
export const PASSWORD_HINT = '숫자 6자리 PIN 또는 12~128자의 긴 비밀번호. 파일을 다른 곳으로 옮길 때에는 긴 비밀번호를 권장합니다.';
export const SIX_DIGITS = /^[0-9]{6}$/;
export const PASSWORD_MESSAGE = '비밀번호는 숫자 6자리 또는 12~128자의 긴 비밀번호로 정하세요.';
export const validNewPassword = value => typeof value === 'string' && (SIX_DIGITS.test(value) ||
  (value.length >= 12 && value.length <= 128 && value.trim().length > 0 && !value.includes('\0')));
export const newPassword = (key, label, hint) => ({ key, label, type: 'password', autocomplete: 'new-password', maxLength: 128, placeholder: 'PIN 또는 긴 비밀번호', ...(hint ? { hint } : {}) });
const currentPassword = (key, label) => ({ key, label, type: 'password', autocomplete: 'current-password', maxLength: 128, placeholder: '비밀번호 입력' });
export const passwordsMatch = (a, b) => (values) => {
  if (!validNewPassword(values[a])) return { field: a, message: PASSWORD_MESSAGE };
  if (values[a] !== values[b]) return { field: b, message: '비밀번호 확인이 다릅니다.' };
  return null;
};
const rememberCheck = info => ['remember', '이 PC에 로그인 정보 저장', { disabled: !info.canRemember,
  hint: info.canRemember ? '내 PC에서만 켜세요. 다른 PC에서 열면 다시 로그인해야 합니다.' : '이 PC에서는 Windows 보안 저장소를 쓸 수 없어 저장할 수 없습니다.' }];

/** First opening of a file from the teacher. */
export function askSetup(info, invoke, previous = {}) {
  return formDialog({
    title: '학생 정보 설정', icon: 'user', submitLabel: '설정하고 시작',
    lead: `「${info.title}」 수업 파일을 처음 열었습니다. 이 파일에 내 코드와 학습 기록이 저장되며, 아래 이름과 비밀번호로 잠깁니다.`,
    groups: [
      [{ key: 'name', label: '이름', value: previous.name || '', autocomplete: 'name' }],
      [{ key: 'grade', label: '학년', value: previous.grade || '', maxLength: 20 }, { key: 'className', label: '반', value: previous.className || '' }, { key: 'number', label: '번호', value: previous.number || '' }],
      [newPassword('password', '비밀번호', PASSWORD_HINT)],
      [newPassword('confirm', '비밀번호 확인')]
    ],
    checks: [rememberCheck(info)],
    notes: ['이름·학년·반·번호는 제출 파일에 함께 기록됩니다. 숫자 6자리 PIN은 파일을 복사한 다른 사람이 추측하기 쉽습니다. 가능하면 긴 비밀번호를 사용하세요. 선생님이 이 수업의 복구 키를 가진 경우에만 비밀번호를 다시 설정할 수 있습니다.'],
    validate: passwordsMatch('password', 'confirm'),
    submit: ({ name, grade, className, number, password }, { remember }) =>
      invoke('student:file', { op: 'setup', path: info.path, identity: { name, grade, className, number }, password, remember })
  });
}

/** A file that already has a student: name and password. */
export async function askLogin(info, invoke) {
  const recovery = info.recovery ? [['useRecovery', `이 PC에 남은 더 최근 사본으로 열기 (${new Date(info.recovery.savedAt).toLocaleString()})`,
    { checked: true, hint: '지난번에 원래 파일에 저장하지 못했을 때 만든 사본입니다. 열면 원래 파일에 다시 저장합니다.' }]] : [];
  const result = await formDialog({
    title: '로그인', icon: 'lock', submitLabel: '열기',
    lead: `「${info.title}」 학습 파일을 열려면 이 파일을 만든 학생의 이름과 비밀번호를 입력하세요.`,
    groups: [[{ key: 'name', label: '이름', autocomplete: 'name' }], [currentPassword('password', '비밀번호')]],
    checks: [rememberCheck(info), ...recovery],
    notes: ['비밀번호를 잊었다면 선생님에게 먼저 문의하세요. 선생님이 이 수업의 복구 키를 가지고 있을 때만 비밀번호를 다시 설정할 수 있습니다.'],
    resetProgress: () => invoke('student:file', { op: 'reset-progress', path: info.path, studentId: info.studentId }),
    submit: ({ name, password }, { remember, useRecovery }) => invoke('student:file', { op: 'login', path: info.path, name, password, remember, useRecovery: !!useRecovery })
  });
  return result?.state === 'fresh' ? askSetup(result, invoke) : result;
}

/**
 * An online lesson that an older version locked with a hand-made password. Either choice ends the question for good:
 * the password once (this PC keeps the login), or a fresh start from the answers saved online (the old file is kept).
 * Resolves to the open result, or null when cancelled.
 */
export function askOnlineUnlock(info, open) {
  return formDialog({
    title: '예전 비밀번호로 잠긴 강의입니다', icon: 'lock', submitLabel: '비밀번호로 열기',
    lead: `「${info.title}」은 이전 버전에서 정한 이름과 비밀번호로 잠겨 있습니다. 한 번만 확인하면 다음부터는 로그인한 계정으로 바로 열립니다.`,
    groups: [[{ key: 'name', label: '그때 입력한 이름', autocomplete: 'name' }], [currentPassword('password', '그때 정한 비밀번호')]],
    notes: [info.offline ? '비밀번호를 잊었다면 인터넷에 연결한 뒤 다시 열어 주세요. 온라인에 저장된 답안으로 시작할 수 있습니다.'
      : '비밀번호를 잊었다면 온라인에 저장된 답안으로 시작하세요. 온라인에 저장되기 전의 코드는 옮겨지지 않으며, 예전 파일은 이 PC에 남겨 둡니다.'],
    ...(info.offline ? {} : { alternative: { label: '비밀번호 없이 시작', run: () => open({ startOver: true }) } }),
    submit: ({ name, password }) => open({ name, password })
  });
}

export function askChangePassword(invoke) {
  return formDialog({
    title: '비밀번호 변경', icon: 'lock', submitLabel: '변경',
    lead: '새 비밀번호로 바꾸면 파일의 암호화 키도 새로 만듭니다. 이 PC 밖에 저장된 로그인은 더 이상 쓸 수 없습니다.',
    groups: [[currentPassword('current', '지금 비밀번호')],
      [newPassword('next', '새 비밀번호', PASSWORD_HINT), newPassword('confirm', '새 비밀번호 확인')]],
    validate: passwordsMatch('next', 'confirm'),
    submit: ({ current, next }) => invoke('student:file', { op: 'change-password', current, next })
  });
}

/** Work saved by an older ClassTime on this PC → a new .classtime file. */
export function askLegacyConvert(item, invoke) {
  return formDialog({
    title: '이전 학습 기록 옮기기', icon: 'history', submitLabel: '저장 위치 고르기',
    lead: `「${item.title}」의 코드·진도·학습 기록을 새 .classtime 파일로 옮깁니다. 학생 정보와 비밀번호를 설정하세요.`,
    groups: [
      [{ key: 'name', label: '이름', value: item.profile?.name || '' }],
      [{ key: 'grade', label: '학년', maxLength: 20 }, { key: 'className', label: '반', value: item.profile?.className || '' }, { key: 'number', label: '번호', value: item.profile?.number || '' }],
      [newPassword('password', '비밀번호', PASSWORD_HINT), newPassword('confirm', '비밀번호 확인')]
    ],
    checks: [rememberCheck({ canRemember: item.canRemember })],
    validate: passwordsMatch('password', 'confirm'),
    submit: ({ name, grade, className, number, password }, { remember }) =>
      invoke('student:file', { op: 'legacy-convert', ownerId: item.ownerId, id: item.id, identity: { name, grade, className, number }, password, remember })
  });
}
