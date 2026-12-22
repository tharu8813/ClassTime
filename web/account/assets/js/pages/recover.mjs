import { startPage } from './common.mjs';
import { requestPasswordReset } from '../flows.mjs';
import { maskEmail } from '../validate.mjs';
import { $, showView, clearFormErrors, showFieldErrors, showFormAlert, setBusy, startCooldown, resetFieldErrorOnInput } from '../ui.mjs';

const RESEND_COOLDOWN_SECONDS = 60;

async function main() {
  const page = await startPage();
  if (!page) return;
  const { config, auth } = page;
  const form = $('#recover-form');
  const submit = $('button[type="submit"]', form);
  let lastEmail = '';
  resetFieldErrorOnInput(form);

  async function send(email, button) {
    clearFormErrors(form);
    setBusy(button, true, '보내는 중…');
    const result = await requestPasswordReset({ auth, config, email });
    setBusy(button, false);
    return result;
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const result = await send(form.elements.namedItem('email').value, submit);
    if (result.view === 'sent') {
      lastEmail = result.email;
      $('[data-email-masked]').textContent = maskEmail(lastEmail);
      showView('sent');
      return;
    }
    if (result.fieldErrors) showFieldErrors(form, result.fieldErrors);
    else if (result.error) showFormAlert(form, result.error.message);
  });

  const again = $('[data-send-again]');
  again.addEventListener('click', async () => {
    const result = await send(lastEmail, again);
    const status = $('[data-sent-status]');
    status.hidden = false;
    // 실패 문구를 성공(초록) 상자에 보여 주지 않는다.
    status.classList.toggle('ok', result.view === 'sent');
    status.classList.toggle('err', result.view !== 'sent');
    status.textContent = result.view === 'sent'
      ? '재설정 메일을 다시 보냈습니다. 가장 최근 메일의 링크만 사용할 수 있습니다.'
      : result.error?.message || '다시 보내지 못했습니다.';
    if (result.view === 'sent') startCooldown(again, RESEND_COOLDOWN_SECONDS, '메일 다시 보내기');
  });

  $('[data-edit-email]').addEventListener('click', () => {
    showView('form');
    form.elements.namedItem('email').focus();
  });
}

main();
