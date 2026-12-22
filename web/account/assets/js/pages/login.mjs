// 웹사이트 로그인. 로그인하면 이 사이트의 다른 페이지(상단 계정 메뉴, 계정 관리, 고객지원)가 같은 계정으로 동작한다.
// ?next= 는 아래 목록의 이름만 받는다(임의 주소로 돌려보내지 않음).
import { startPage } from './common.mjs';
import { signInAccount } from '../flows.mjs';
import { maskEmail } from '../validate.mjs';
import { $, bindPasswordToggles, clearFormErrors, resetFieldErrorOnInput, setBusy, showFieldErrors, showFormAlert, showView } from '../ui.mjs';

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
  const { auth } = page;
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
