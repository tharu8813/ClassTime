// /auth/confirm — 가입 확인·이메일 변경·비밀번호 재설정 링크 처리.
// link-capture.js가 <head>에서 이미 주소창의 token_hash를 지웠다. 여기서는 메모리 값만 쓴다.

import { startPage } from './common.mjs';
import { handleConfirmLink, submitNewPassword } from '../flows.mjs';
import { isAuthFragment, WEB_SIGN_IN_NEXT } from '../link.mjs';
import { $, showView, clearFormErrors, showFieldErrors, showFormAlert, setBusy, bindPasswordToggles, resetFieldErrorOnInput } from '../ui.mjs';

const REASONS = {
  missing_token: '주소에 확인 정보가 없습니다. 메일의 링크를 다시 눌러 주세요. 링크가 여러 줄로 나뉘어 일부만 복사되었을 수 있습니다.',
  malformed_token: '링크 주소가 손상되었습니다. 메일에 있는 버튼이나 링크를 직접 눌러 주세요.',
  unsupported_type: 'ClassTime 계정 메일의 링크가 아닙니다.',
  unsupported_link: '지원하지 않는 형식의 링크입니다. 가장 최근에 받은 ClassTime 메일의 링크를 사용하세요.',
  provider_error: '링크를 확인하지 못했습니다. 메일을 다시 요청하세요.',
};

function takeLink() {
  const capture = globalThis.ClassTimeAuthLink;
  // link-capture.js가 없으면(잘못된 배포) 주소를 직접 읽고 바로 지운다.
  if (!capture) {
    const raw = { search: location.search, hash: location.hash };
    if (raw.search || raw.hash) history.replaceState(null, '', location.pathname);
    return raw;
  }
  return capture.take();
}

function renderResult(result, page) {
  if (result.view === 'expired') {
    const recovery = result.linkType === 'recovery';
    $('[data-expired-signup]').hidden = recovery;
    $('[data-expired-recovery]').hidden = !recovery;
  }
  if (result.view === 'invalid') {
    $('[data-invalid-reason]').textContent = REASONS[result.reason] || REASONS.provider_error;
  }
  if (result.view === 'error') {
    $('[data-error-text]').textContent = result.error.message;
    const retry = $('[data-retry]');
    retry.onclick = async () => {
      setBusy(retry, true, '다시 확인하는 중…');
      const next = await result.retry();
      setBusy(retry, false);
      renderResult(next, page);
    };
  }
  if (result.view === 'web-signed-in') {
    const target = WEB_SIGN_IN_NEXT[result.next] || WEB_SIGN_IN_NEXT.profile;
    $('[data-web-next]').href = target;
    showView(result.view);
    location.replace(target);
    return;
  }
  showView(result.view);
}

// 이 페이지가 열린 상태에서 #조각만 인증 값으로 바뀌면(같은 문서 이동) 문서를 다시 읽어
// link-capture.js가 새 값을 옮기고 주소창을 다시 지우게 한다. #main 같은 일반 조각은 무시한다.
globalThis.addEventListener('hashchange', () => {
  if (isAuthFragment(location.hash)) location.reload();
});

async function main() {
  const raw = takeLink();
  const page = await startPage();
  if (!page) return;
  const { config, auth } = page;
  $('[data-min-length]').textContent = String(config.minPasswordLength);

  const form = $('#new-password-form');
  const submit = $('button[type="submit"]', form);
  bindPasswordToggles(form);
  resetFieldErrorOnInput(form);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    clearFormErrors(form);
    setBusy(submit, true, '저장하는 중…');
    const result = await submitNewPassword({
      auth,
      config,
      input: {
        password: form.elements.namedItem('password').value,
        passwordConfirm: form.elements.namedItem('passwordConfirm').value,
      },
    });
    setBusy(submit, false);
    if (result.view === 'new-password') {
      if (result.fieldErrors) showFieldErrors(form, result.fieldErrors);
      else if (result.error) showFormAlert(form, result.error.message);
      return;
    }
    form.reset();
    renderResult(result, page);
  });

  const result = await handleConfirmLink({ auth, raw });
  renderResult(result, page);
}

main();
