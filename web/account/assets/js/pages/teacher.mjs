import { readConfig, startPage } from './common.mjs';
import { signInAccount } from '../flows.mjs';
import { applicationView, createTeacherPreview } from '../teacher-preview.mjs';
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
  function render() {
    const result = preview.getStatus();
    const view = applicationView(result.ok ? result.data : null);
    $('[data-teacher-title]').textContent = view.title;
    $('[data-teacher-description]').textContent = view.description;
    apply.disabled = !view.canApply;
    picker.disabled = !result.ok;
    if (result.ok) picker.value = view.state;
    announce(view.title);
  }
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
      render();
      showView('application');
    } catch {
      showFormAlert(form, '로그인할 수 없습니다.');
    } finally {
      form.elements.namedItem('password').value = '';
      setBusy(btn, false);
    }
  });
  apply.addEventListener('click', () => {
    const result = preview.request();
    $('[data-teacher-error]').textContent = result.ok ? '' : '신청할 수 없습니다. 현재 상태를 확인하세요.';
    $('[data-teacher-error]').hidden = result.ok;
    render();
  });
  $('#refresh-btn').addEventListener('click', () => {
    $('[data-teacher-error]').hidden = true;
    render();
  });
  picker.addEventListener('change', () => {
    preview.simulate(picker.value);
    $('[data-teacher-error]').hidden = true;
    render();
  });
  $('#signout-btn').addEventListener('click', async () => {
    apply.disabled = true;
    picker.disabled = true;
    await auth.signOut();
    preview.clear();
    form.reset();
    $('[data-teacher-error]').hidden = true;
    render();
    showView('signin');
  });
}
main();
