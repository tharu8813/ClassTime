import { readConfig, startPage } from './common.mjs';
import { signInAccount } from '../flows.mjs';
import { createTeacherPreview } from '../teacher-preview.mjs';
import { teacherPageMode, probeOnlineTeacher } from '../teacher-page-mode.mjs';
import { createTeacherReviewApi, createTeacherApplicationSession } from '../teacher-review-api.mjs';
import { $, showView, clearFormErrors, bindPasswordToggles, resetFieldErrorOnInput,
  showFieldErrors, showFormAlert, setBusy, announce } from '../ui.mjs';

async function main() {
  const initial = readConfig();
  const origin = globalThis.location?.origin;
  const mode = teacherPageMode(initial, origin);
  if (mode === 'disabled') return;
  if (mode === 'online' && !await probeOnlineTeacher(initial, origin)) return;
  const page = await startPage();
  if (!page || teacherPageMode(page.config, origin) !== mode) return;
  const { auth, config } = page;
  if (auth.kind !== (mode === 'mock' ? 'mock' : 'live')) return;
  const preview = mode === 'mock' ? createTeacherPreview({ mode: config.mode, auth }) : null;
  const transport = preview || createTeacherReviewApi({ auth, base: config.apiUrl, review: mode === 'local',
    ...(mode === 'online' ? { onlineConfig: config, documentOrigin: origin } : {}) });
  $('[data-teacher-preview-controls]').hidden = mode !== 'mock';
  $('[data-teacher-mock-example]').hidden = mode !== 'mock';
  if (mode === 'local') {
    $('[data-teacher-signin-description]').textContent = '로컬 검증 전용입니다. 테스트 계정으로만 로그인하세요.';
    $('[data-teacher-mode]').textContent = 'ClassTime Editor · 로컬 검증';
    $('[data-teacher-notice]').textContent = '격리된 로컬 서버의 신청 상태입니다. 운영 서비스에는 반영되지 않습니다.';
  }
  if (mode === 'online') {
    $('[data-teacher-signin-description]').textContent = '비공개 개발 서비스의 교사 권한 신청입니다. 기존 계정으로 로그인하세요.';
    $('[data-teacher-mode]').textContent = 'ClassTime Editor · 비공개 개발 서비스';
    $('[data-teacher-notice]').textContent = '서버에서 확인한 신청 상태입니다. 관리자 승인 후 교사 기능을 사용할 수 있습니다.';
  }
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
  const session = createTeacherApplicationSession(transport, ({ signedIn, busy, view, error }) => {
    $('[data-teacher-title]').textContent = busy ? '상태 확인 중' : view.title;
    $('[data-teacher-description]').textContent = busy ? '신청 상태를 확인하고 있습니다.' : view.description;
    apply.disabled = !signedIn || busy || !view.canApply;
    refresh.disabled = !signedIn || busy;
    picker.disabled = mode !== 'mock' || !signedIn || busy || view.state === 'unavailable';
    if (!picker.disabled) picker.value = view.state;
    errorText.textContent = error ? (messages[error] || '상태를 확인하지 못했습니다. 다시 확인하세요.') : '';
    errorText.hidden = !error;
    if (!busy && signedIn) announce(view.title);
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const btn = $('button[type="submit"]', form);
    if (btn.disabled) return;
    clearFormErrors(form);
    setBusy(btn, true, mode === 'mock' ? '미리보기 로그인 중…' : '로그인 중…');
    try {
      if (mode === 'online' && !await probeOnlineTeacher(config, origin)) {
        showFormAlert(form, '온라인 교사 신청 서비스를 확인할 수 없습니다.');
        return;
      }
      const result = await signInAccount({ auth, input: {
        email: form.elements.namedItem('email').value,
        password: form.elements.namedItem('password').value,
      } });
      if (!result.ok) {
        if (result.fieldErrors) showFieldErrors(form, result.fieldErrors);
        else showFormAlert(form, result.error?.message || '로그인할 수 없습니다.');
        return;
      }
      preview?.clear();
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
    if (!preview || session.snapshot().busy || !session.snapshot().signedIn) return;
    preview.simulate(picker.value);
    session.refresh();
  });
  $('#signout-btn').addEventListener('click', async () => {
    session.stop();
    preview?.clear();
    form.reset();
    const btn = $('#signout-btn');
    btn.disabled = true;
    try {
      const result = await auth.signOut();
      if (!result?.ok) { errorText.textContent = '로그아웃을 완료하지 못했습니다. 다시 시도하거나 탭을 닫으세요.'; errorText.hidden = false; return; }
      showView('signin');
    } catch { errorText.textContent = '로그아웃을 완료하지 못했습니다. 탭을 닫으세요.'; errorText.hidden = false; }
    finally { btn.disabled = false; }
  });
  for (const field of [form.elements.namedItem('email'), form.elements.namedItem('password'), $('button[type="submit"]', form)]) field.disabled = false;
  showView('signin', { focus: false });
}
main();
