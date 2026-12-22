import { startPage } from './common.mjs';
import { submitSignup, resendSignupEmail } from '../flows.mjs';
import { signupAllowed } from '../config.mjs';
import { maskEmail } from '../validate.mjs';
import { $, $$, showView, clearFormErrors, showFieldErrors, showFormAlert, setBusy, startCooldown, bindPasswordToggles, resetFieldErrorOnInput, announce } from '../ui.mjs';

const RESEND_COOLDOWN_SECONDS = 60;

function bindConsents(form) {
  const all = form.elements.namedItem('consentAll');
  const items = $$('[data-consent-item]', form);
  const sync = () => {
    const checked = items.filter(item => item.checked).length;
    all.checked = checked === items.length;
    all.indeterminate = checked > 0 && checked < items.length;
  };
  all.addEventListener('change', () => {
    for (const item of items) item.checked = all.checked;
    sync();
  });
  for (const item of items) item.addEventListener('change', sync);
}

async function main() {
  const page = await startPage();
  if (!page) return;
  const { config, auth } = page;
  const form = $('#signup-form');
  const submit = $('button[type="submit"]', form);
  let sentTo = '';

  $('[data-min-length]').textContent = String(config.minPasswordLength);
  bindPasswordToggles(form);
  resetFieldErrorOnInput(form);
  bindConsents(form);
  // The account kind only changes the guidance on this page: the server never takes a role from sign-up,
  // and teacher access is granted by the operator afterwards.
  const kindNote = $('[data-kind-note="teacher"]', form);
  const syncKind = () => { kindNote.hidden = form.elements.namedItem('accountKind').value !== 'teacher'; };
  for (const radio of $$('input[name="accountKind"]', form)) radio.addEventListener('change', syncKind);
  syncKind();
  if (!signupAllowed(config)) {
    $('[data-policy-blocked]').hidden = false;
    submit.disabled = true;
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    clearFormErrors(form);
    setBusy(submit, true, '계정을 만드는 중…');
    const result = await submitSignup({
      auth,
      config,
      input: {
        email: form.elements.namedItem('email').value,
        password: form.elements.namedItem('password').value,
        passwordConfirm: form.elements.namedItem('passwordConfirm').value,
        consents: {
          terms: form.elements.namedItem('consentTerms').checked,
          privacy: form.elements.namedItem('consentPrivacy').checked,
        },
      },
    });
    setBusy(submit, false);
    if (result.view === 'check-email') {
      sentTo = result.email;
      form.elements.namedItem('password').value = '';
      form.elements.namedItem('passwordConfirm').value = '';
      $('[data-email-masked]').textContent = maskEmail(sentTo);
      showView('check-email');
      return;
    }
    if (result.fieldErrors) showFieldErrors(form, result.fieldErrors);
    else if (result.error) showFormAlert(form, result.error.message);
    else if (result.blocked) showFormAlert(form, '지금은 가입을 받을 수 없습니다.');
  });

  const resendForm = $('#resend-form');
  const resendButton = $('button', resendForm);
  resendForm.addEventListener('submit', async event => {
    event.preventDefault();
    clearFormErrors(resendForm);
    setBusy(resendButton, true, '보내는 중…');
    const result = await resendSignupEmail({ auth, config, email: sentTo });
    setBusy(resendButton, false);
    if (result.ok) {
      announce('확인 메일을 다시 보냈습니다. 메일함을 확인하세요.');
      $('[data-resend-status]').hidden = false;
      startCooldown(resendButton, RESEND_COOLDOWN_SECONDS, '메일 다시 보내기');
    } else {
      $('[data-resend-status]').hidden = true;
      showFormAlert(resendForm, result.error?.message || result.fieldError);
    }
  });

  $('[data-edit-email]').addEventListener('click', () => {
    showView('form');
    form.elements.namedItem('email').focus();
  });
}

main();
