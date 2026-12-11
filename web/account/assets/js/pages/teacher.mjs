import { readConfig, startPage } from './common.mjs';
import { signInAccount } from '../flows.mjs';
import { createTeacherPreview } from '../teacher-preview.mjs';
import { createTeacherApplicationSession } from '../teacher-review-api.mjs';
import { $, showView, clearFormErrors, bindPasswordToggles, resetFieldErrorOnInput,
  showFieldErrors, showFormAlert, setBusy, announce } from '../ui.mjs';

async function main() {
  // Do not even initialize the live Auth SDK on this review-only page.
  if (readConfig().mode !== 'mock') return;
  const page = await startPage();
  if (!page || page.config.mode !== 'mock' || page.auth.kind !== 'mock') return;
  const { auth, config } = page;
  const preview = createTeacherPreview({ mode: config.mode, auth });
  const form = $('#signin-form');
  const apply = $('#apply-btn');
  const picker = $('#preview-state');
  bindPasswordToggles(form);
  resetFieldErrorOnInput(form);
  const refresh = $('#refresh-btn');
  const errorText = $('[data-teacher-error]');
  const messages = {
    unauthorized: '로그인이 만료되었습니다. 다시 로그인하세요.',
    forbidden: '교사 신청 권한을 확인할 수 없습니다.',
    state_conflict: '신청 상태가 변경되었습니다. 최신 상태를 확인하세요.',
    rate_limited: '요청이 너무 많습니다. 잠시 후 다시 시도하세요.',
  };
  const session = createTeacherApplicationSession(preview, ({ signedIn, busy, view, error }) => {
    $('[data-teacher-title]').textContent = busy ? '상태 확인 중' : view.title;
    $('[data-teacher-description]').textContent = busy ? '신청 상태를 확인하고 있습니다.' : view.description;
    apply.disabled = !signedIn || busy || !view.canApply;
    refresh.disabled = !signedIn || busy;
    picker.disabled = !signedIn || busy || view.state === 'unavailable';
    if (!picker.disabled) picker.value = view.state;
    errorText.textContent = error ? (messages[error] || '상태를 확인하지 못했습니다. 다시 확인하세요.') : '';
    errorText.hidden = !error;
    if (!busy && signedIn) announce(view.title);
  });
  showView('signin', { focus: false });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const btn = $('button[type="submit"]', form);
    if (btn.disabled) return;
    clearFormErrors(form);
    setBusy(btn, true, '미리보기 로그인 중…');
    try {
      const result = await signInAccount({ auth, input: {
        email: form.elements.namedItem('email').value,
        password: form.elements.namedItem('password').value,
      } });
      if (!result.ok) {
        if (result.fieldErrors) showFieldErrors(form, result.fieldErrors);
        else showFormAlert(form, result.error?.message || '로그인할 수 없습니다.');
        return;
      }
      preview.clear();
      form.reset();
      showView('application');
      await session.start();
    } catch {
      showFormAlert(form, '로그인할 수 없습니다.');
    } finally {
      form.elements.namedItem('password').value = '';
      setBusy(btn, false);
    }
  });
  apply.addEventListener('click', () => session.request());
  refresh.addEventListener('click', () => session.refresh());
  picker.addEventListener('change', () => {
    if (session.snapshot().busy || !session.snapshot().signedIn) return;
    preview.simulate(picker.value);
    session.refresh();
  });
  $('#signout-btn').addEventListener('click', async () => {
    session.stop();
    preview.clear();
    form.reset();
    await auth.signOut();
    showView('signin');
  });
}
main();
