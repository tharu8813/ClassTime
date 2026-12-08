// 화면과 분리한 계정 흐름. 결과는 { view, ... } 객체로 돌려주고 화면 전환은 페이지 모듈이 한다.
// 테스트는 Mock Auth로 이 함수들을 직접 부른다.

import { readAuthLink, classifyLink } from './link.mjs';
import { describeError } from './errors.mjs';
import { checkEmail, checkPassword, checkPasswordConfirm, checkConsents, normalizeEmail } from './validate.mjs';
import { signupAllowed } from './config.mjs';

const hasErrors = errors => Object.values(errors).some(Boolean);

/** 회원가입 입력 검사 + signUp. */
export async function submitSignup({ auth, config, input }) {
  if (!signupAllowed(config)) return { view: 'form', blocked: true };
  const email = normalizeEmail(input.email);
  const consentErrors = checkConsents(input.consents);
  // 키는 양식 요소 name과 같다(화면이 그대로 표시).
  const fieldErrors = {
    email: checkEmail(email),
    password: checkPassword(input.password, { minLength: config.minPasswordLength, email }),
    passwordConfirm: '',
    consentTerms: consentErrors.terms || '',
    consentPrivacy: consentErrors.privacy || '',
  };
  if (!fieldErrors.password) fieldErrors.passwordConfirm = checkPasswordConfirm(input.password, input.passwordConfirm);
  if (hasErrors(fieldErrors)) return { view: 'form', fieldErrors };

  const result = await auth.signUp({ email, password: input.password, redirectTo: config.confirmUrl });
  if (!result.ok) {
    const error = describeError(result.error);
    if (error.code === 'weak_password') return { view: 'form', fieldErrors: { password: error.message } };
    if (error.code === 'email_address_invalid') return { view: 'form', fieldErrors: { email: error.message } };
    return { view: 'form', error };
  }
  // 이미 가입된 주소인지 여부는 알려 주지 않는다. 같은 안내 화면으로 보낸다.
  return { view: 'check-email', email };
}

/** 가입 확인 메일 다시 보내기. */
export async function resendSignupEmail({ auth, config, email }) {
  const problem = checkEmail(email);
  if (problem) return { ok: false, fieldError: problem };
  const result = await auth.resend({ email: normalizeEmail(email), redirectTo: config.confirmUrl });
  if (!result.ok) return { ok: false, error: describeError(result.error) };
  return { ok: true };
}

/** 비밀번호 재설정 메일 요청. 계정이 없어도 같은 결과를 보여 준다. */
export async function requestPasswordReset({ auth, config, email }) {
  const problem = checkEmail(email);
  if (problem) return { view: 'form', fieldErrors: { email: problem } };
  const result = await auth.resetPasswordForEmail({ email: normalizeEmail(email), redirectTo: config.confirmUrl });
  if (!result.ok) return { view: 'form', error: describeError(result.error) };
  return { view: 'sent', email: normalizeEmail(email) };
}

/**
 * 메일 링크 처리. raw는 link-capture.js가 주소창에서 옮겨 둔 원문이다.
 * 반환된 retry()는 연결 오류일 때 같은 링크로 한 번 더 확인한다(주소창에는 이미 없음).
 */
export async function handleConfirmLink({ auth, raw }) {
  const link = classifyLink(readAuthLink(raw));
  if (link.kind === 'expired') return { view: 'expired', linkType: link.linkType };
  if (link.kind === 'invalid') return { view: 'invalid', reason: link.reason, linkType: link.linkType };
  return verifyLink({ auth, tokenHash: link.tokenHash, type: link.type, linkType: link.linkType });
}

export async function verifyLink({ auth, tokenHash, type, linkType }) {
  const result = await auth.verifyOtp({ tokenHash, type });
  if (!result.ok) {
    const error = describeError(result.error);
    if (error.code === 'otp_expired') return { view: 'expired', linkType };
    if (error.retryable) {
      return { view: 'error', linkType, error, retry: () => verifyLink({ auth, tokenHash, type, linkType }) };
    }
    return { view: 'invalid', reason: error.code, linkType };
  }
  if (linkType === 'recovery') return { view: 'new-password', linkType };
  // 가입·이메일 변경 확인 뒤 웹 세션은 바로 끝낸다. 앱으로 넘기지 않는다.
  await auth.signOut();
  return { view: linkType === 'email_change' ? 'email-changed' : 'signup-done', linkType };
}

/** 재설정 링크 확인 뒤 새 비밀번호 저장 → 웹 세션 로그아웃. */
export async function submitNewPassword({ auth, config, input }) {
  const fieldErrors = {
    password: checkPassword(input.password, { minLength: config.minPasswordLength }),
    passwordConfirm: '',
  };
  if (!fieldErrors.password) fieldErrors.passwordConfirm = checkPasswordConfirm(input.password, input.passwordConfirm);
  if (hasErrors(fieldErrors)) return { view: 'new-password', fieldErrors };

  const result = await auth.updatePassword({ password: input.password });
  if (!result.ok) {
    const error = describeError(result.error);
    if (error.code === 'weak_password' || error.code === 'same_password') {
      return { view: 'new-password', fieldErrors: { password: error.message } };
    }
    if (error.code === 'session_not_found' || error.code === 'session_expired') {
      return { view: 'expired', linkType: 'recovery' };
    }
    return { view: 'new-password', error };
  }
  await auth.signOut();
  return { view: 'password-updated' };
}

/** 계정 삭제 요청. 실제 API 전에는 disabled, 미리보기에서만 Mock. */
export async function submitDeletionRequest({ auth, config, deletionApi, input }) {
  if (config.features.accountDeletion !== 'mock' || !deletionApi) {
    return { view: 'form', error: describeError({ code: 'feature_disabled', status: 403 }) };
  }
  const email = normalizeEmail(input.email);
  const fieldErrors = {
    email: checkEmail(email),
    password: input.password ? '' : '비밀번호를 입력하세요.',
    acknowledge: input.acknowledge ? '' : '안내 내용을 확인했다고 표시하세요.',
  };
  if (hasErrors(fieldErrors)) return { view: 'form', fieldErrors };

  const signIn = await auth.signInWithPassword({ email, password: input.password });
  if (!signIn.ok) return { view: 'form', error: describeError(signIn.error) };
  const result = await deletionApi.requestDeletion({ signedIn: true });
  await auth.signOut();
  if (!result.ok) return { view: 'form', error: describeError(result.error) };
  return { view: 'received' };
}
