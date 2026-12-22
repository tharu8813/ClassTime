// 웹사이트 로그인. 로그인하면 이 사이트의 다른 페이지(상단 계정 메뉴, 계정 관리, 고객지원)가 같은 계정으로 동작한다.
// ?next= 는 아래 목록의 이름만 받는다(임의 주소로 돌려보내지 않음).
import { startPage } from './common.mjs';
import { resendSignupEmail, signInAccount } from '../flows.mjs';
import { maskEmail } from '../validate.mjs';
import { $, bindPasswordToggles, clearFormErrors, resetFieldErrorOnInput, setBusy, showFieldErrors, showFormAlert, showView, startCooldown } from '../ui.mjs';

const RESEND_COOLDOWN_SECONDS = 60;

/** 로그인 실패가 '가입 확인 전'이면 확인 메일 다시 보내기를 보여 준다(그 밖의 실패에는 숨긴다). */
export function offersConfirmResend(result) {
  return Boolean(result && !result.ok && result.error?.code === 'email_not_confirmed');
}

export const NEXT_PAGES = Object.freeze({
  profile: '../profile/',
  support: '../support/',
  privacy: '../privacy/',
  home: '../../',
});

/** Where to go after signing in: a known page name only, otherwise null (stay and show the done view). */
export function nextTarget(search) {
  const name = new URLSearchParams(search || '').get('next');
  return name && Object.hasOwn(NEXT_PAGES, name) ? NEXT_PAGES[name] : null;
}

async function main() {
  const page = await startPage();
  if (!page) return;
  const { auth, config } = page;
  const form = $('#signin-form');
  bindPasswordToggles(form);
  resetFieldErrorOnInput(form);
  const next = nextTarget(location.search);

  const done = email => {
    if (next) { location.assign(next); return; }
    $('[data-signed-in-email]').textContent = maskEmail(email);
    showView('done');
  };

  // Loading view first, then the form only when no website session exists (no flash of the form).
  const resumed = await auth.getSessionInfo?.();
  if (resumed?.signedIn) { done(resumed.email); return; }
  showView('signin', { focus: false });

  // 가입 확인을 하지 않은 계정: 로그인 화면에서 바로 확인 메일을 다시 받는다(가입 화면으로 돌아가지 않음).
  const unconfirmed = $('[data-unconfirmed]');
  const resend = $('[data-resend-confirm]');
  const resendStatus = $('[data-unconfirmed-status]');
  resend.addEventListener('click', async () => {
    setBusy(resend, true, '보내는 중…');
    const result = await resendSignupEmail({ auth, config, email: form.elements.namedItem('email').value });
    setBusy(resend, false);
    resendStatus.hidden = false;
    resendStatus.classList.toggle('ok', result.ok);
    resendStatus.classList.toggle('err', !result.ok);
    resendStatus.textContent = result.ok
      ? '확인 메일을 다시 보냈습니다. 가장 최근 메일의 링크를 누른 뒤 다시 로그인하세요.'
      : result.error?.message || result.fieldError || '메일을 다시 보내지 못했습니다.';
    if (result.ok) startCooldown(resend, RESEND_COOLDOWN_SECONDS, '확인 메일 다시 보내기');
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    clearFormErrors(form);
    const btn = $('button[type="submit"]', form);
    setBusy(btn, true, '로그인 중…');
    const result = await signInAccount({
      auth,
      input: {
        email: form.elements.namedItem('email').value,
        password: form.elements.namedItem('password').value,
      },
    });
    setBusy(btn, false);
    unconfirmed.hidden = !offersConfirmResend(result);
    if (!result.ok) {
      if (result.fieldErrors) showFieldErrors(form, result.fieldErrors);
      else if (result.error) showFormAlert(form, result.error.message);
      return;
    }
    form.reset();
    done(result.email);
  });
}

if (typeof document !== 'undefined') main();
