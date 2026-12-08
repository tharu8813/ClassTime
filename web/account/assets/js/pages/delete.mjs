// 계정 삭제 요청. 서버 API(POST /v1/me/deletion-request)는 Phase 9 [계획]이라
// 실제 모드에서는 양식을 잠그고, 로컬 미리보기에서만 Mock으로 흐름을 보여 준다.

import { startPage } from './common.mjs';
import { submitDeletionRequest } from '../flows.mjs';
import { createMockDeletionApi } from '../mock-auth.mjs';
import { $, $$, showView, clearFormErrors, showFieldErrors, showFormAlert, setBusy, bindPasswordToggles, resetFieldErrorOnInput } from '../ui.mjs';

async function main() {
  const page = await startPage();
  if (!page) return;
  const { config, auth } = page;
  const form = $('#delete-form');
  const submit = $('button[type="submit"]', form);
  const enabled = config.features.accountDeletion === 'mock';
  bindPasswordToggles(form);
  resetFieldErrorOnInput(form);

  $('[data-deletion-disabled]').hidden = enabled;
  $('[data-deletion-mock]').hidden = !enabled;
  for (const control of $$('input, button', form)) control.disabled = !enabled;
  if (!enabled) return;

  const deletionApi = createMockDeletionApi();
  form.addEventListener('submit', async event => {
    event.preventDefault();
    clearFormErrors(form);
    setBusy(submit, true, '요청하는 중…');
    const result = await submitDeletionRequest({
      auth,
      config,
      deletionApi,
      input: {
        email: form.elements.namedItem('email').value,
        password: form.elements.namedItem('password').value,
        acknowledge: form.elements.namedItem('acknowledge').checked,
      },
    });
    setBusy(submit, false);
    if (result.view === 'received') {
      form.reset();
      showView('received');
      return;
    }
    if (result.fieldErrors) showFieldErrors(form, result.fieldErrors);
    else if (result.error) showFormAlert(form, result.error.message);
  });
}

main();
