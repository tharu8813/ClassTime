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
  return verifyLink({ auth, tokenHash: link.tokenHash, type: link.type, linkType: link.linkType, next: link.next });
}

export async function verifyLink({ auth, tokenHash, type, linkType, next = '' }) {
  const result = await auth.verifyOtp({ tokenHash, type });
  if (!result.ok) {
    const error = describeError(result.error);
    if (error.code === 'otp_expired') return { view: 'expired', linkType };
    if (error.retryable) {
      return { view: 'error', linkType, error, retry: () => verifyLink({ auth, tokenHash, type, linkType, next }) };
    }
    return { view: 'invalid', reason: error.code, linkType };
  }
  if (linkType === 'recovery') return { view: 'new-password', linkType };
  // 프로그램에서 연 일회용 웹 로그인: 세션을 유지하고 요청한 페이지로 보낸다.
  if (linkType === 'magiclink') return { view: 'web-signed-in', linkType, next: next || 'profile' };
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

/** 계정 삭제 요청. 실제 API가 연결되지 않았으면 disabled. */
export async function submitDeletionRequest({ auth, config, deletionApi, input }) {
  const mode = config.features.accountDeletion;
  if ((mode !== 'mock' && mode !== 'live') || !deletionApi) {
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
  const idempotencyKey = input.idempotencyKey || crypto.randomUUID();
  const result = await deletionApi.requestDeletion({
    signedIn: true,
    idempotencyKey,
    acknowledge: true,
  });
  if (!result.ok) {
    await auth.signOut();
    return { view: 'form', error: describeError(result.error), idempotencyKey };
  }
  await auth.signOut();
  return result.data ? { view: 'received', request: result.data } : { view: 'received' };
}

/** 계정 관리 페이지 로그인. 웹 세션은 탭 메모리에만 유지한다. */
export async function signInAccount({ auth, input }) {
  const email = normalizeEmail(input.email);
  const fieldErrors = {
    email: checkEmail(email),
    password: input.password ? '' : '비밀번호를 입력하세요.',
  };
  if (hasErrors(fieldErrors)) return { ok: false, fieldErrors };
  const result = await auth.signInWithPassword({ email, password: input.password });
  if (!result.ok) return { ok: false, error: describeError(result.error) };
  return { ok: true, email };
}

const NO_CONTROL = /^[^\u0000-\u001f\u007f]*$/;
const BIO_TEXT = /^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]*$/;

/**
 * 역할별 프로필 값(학생: 학교·학년·반·번호, 교사: 학교·담당 과목·소개). 빈칸은 지움(null).
 * role이 'student'|'teacher'가 아니면 아무것도 보내지 않는다(서버가 아직 준비되지 않은 경우).
 */
export function roleProfileChanges(role, input) {
  const changes = {};
  const fieldErrors = {};
  if (role !== 'student' && role !== 'teacher') return { changes, fieldErrors };
  const text = (name, max, label, pattern = NO_CONTROL) => {
    const value = typeof input[name] === 'string' ? input[name].trim() : '';
    if (!value) { changes[name] = null; return; }
    if (value.length > max || !pattern.test(value)) { fieldErrors[name] = `${label}은(는) ${max}자 이하로 입력하세요.`; return; }
    changes[name] = value;
  };
  const number = (name, min, max, label) => {
    const raw = typeof input[name] === 'string' ? input[name].trim() : String(input[name] ?? '').trim();
    if (!raw) { changes[name] = null; return; }
    const value = Number(raw);
    if (!Number.isInteger(value) || value < min || value > max) { fieldErrors[name] = `${label}은(는) ${min}~${max} 사이 숫자로 입력하세요.`; return; }
    changes[name] = value;
  };
  text('schoolName', 100, '학교·기관');
  if (role === 'student') {
    number('gradeLevel', 1, 12, '학년');
    text('className', 20, '반');
    number('studentNumber', 1, 999, '번호');
  } else {
    text('subject', 60, '담당 과목');
    text('bio', 500, '소개', BIO_TEXT);
  }
  return { changes, fieldErrors };
}

/** 프로필 표시 이름·언어 수정(If-Match 낙관적 잠금). */
export async function submitProfileUpdate({ accountApi, input, revision }) {
  const displayName = typeof input.displayName === 'string' ? input.displayName.trim() : '';
  const locale = typeof input.locale === 'string' ? input.locale.trim() : '';
  const fieldErrors = {
    displayName: displayName.length >= 1 && displayName.length <= 100 ? '' : '표시 이름은 1~100자로 입력하세요.',
    locale: /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8}){0,3}$/.test(locale) ? '' : '언어 코드 형식을 확인하세요. 예: ko-KR',
  };
  const role = roleProfileChanges(input.role, input);
  Object.assign(fieldErrors, role.fieldErrors);
  if (hasErrors(fieldErrors)) return { ok: false, fieldErrors };
  const result = await accountApi.updateProfile({ displayName, locale, revision, ...role.changes });
  if (!result.ok) return { ok: false, error: describeError(result.error) };
  return { ok: true, data: result.data };
}

/** 이메일 변경 요청: 현재 비밀번호 재인증 후 새 이메일로 확인 메일 발송. */
export async function submitEmailChange({ auth, config, input }) {
  const currentEmail = normalizeEmail(input.currentEmail);
  const newEmail = normalizeEmail(input.newEmail);
  const fieldErrors = {
    currentEmail: checkEmail(currentEmail),
    currentPassword: input.currentPassword ? '' : '현재 비밀번호를 입력하세요.',
    newEmail: checkEmail(newEmail),
  };
  if (!fieldErrors.newEmail && newEmail.toLowerCase() === currentEmail.toLowerCase()) {
    fieldErrors.newEmail = '현재 이메일과 다른 새 이메일 주소를 입력하세요.';
  }
  if (hasErrors(fieldErrors)) return { ok: false, fieldErrors };

  const reauth = await auth.signInWithPassword({ email: currentEmail, password: input.currentPassword });
  if (!reauth.ok) return { ok: false, error: describeError(reauth.error) };
  const updated = await auth.updateEmail({ email: newEmail, redirectTo: config.confirmUrl });
  if (!updated.ok) return { ok: false, error: describeError(updated.error) };
  return { ok: true, newEmail };
}

/** 비밀번호 변경: 현재 비밀번호 재인증 후 새 비밀번호 저장 → 웹 세션 로그아웃. */
export async function submitPasswordChange({ auth, config, input }) {
  const currentEmail = normalizeEmail(input.currentEmail);
  const fieldErrors = {
    currentEmail: checkEmail(currentEmail),
    currentPassword: input.currentPassword ? '' : '현재 비밀번호를 입력하세요.',
    newPassword: checkPassword(input.newPassword, { minLength: config.minPasswordLength, email: currentEmail }),
    newPasswordConfirm: '',
  };
  if (!fieldErrors.newPassword) {
    fieldErrors.newPasswordConfirm = checkPasswordConfirm(input.newPassword, input.newPasswordConfirm);
  }
  if (hasErrors(fieldErrors)) return { ok: false, fieldErrors };

  const reauth = await auth.signInWithPassword({ email: currentEmail, password: input.currentPassword });
  if (!reauth.ok) return { ok: false, error: describeError(reauth.error) };
  const updated = await auth.updatePassword({ password: input.newPassword });
  if (!updated.ok) {
    const error = describeError(updated.error);
    if (error.code === 'weak_password' || error.code === 'same_password') {
      return { ok: false, fieldErrors: { newPassword: error.message } };
    }
    return { ok: false, error };
  }
  await auth.signOut();
  return { ok: true };
}

/** 모든 기기 로그아웃. */
export async function revokeAllSessionsFlow({ accountApi, auth }) {
  const result = await accountApi.revokeAllSessions();
  if (!result.ok) return { ok: false, error: describeError(result.error) };
  if (auth) await auth.signOut();
  return { ok: true };
}

/**
 * 개인정보·탈퇴 페이지의 최종 확인 탈퇴 신청.
 * 체크박스 + 확인 문구('탈퇴 요청') + 비밀번호 재인증을 거치며,
 * 일시적 네트워크 오류 시 재시도에 같은 Idempotency-Key를 재사용한다.
 */
export async function submitPrivacyDeletionFlow({ auth, accountApi, config, input }) {
  const mode = config.features.accountDeletion;
  if ((mode !== 'mock' && mode !== 'live') || !accountApi) {
    return { ok: false, error: describeError({ code: 'feature_disabled', status: 403 }) };
  }
  const email = normalizeEmail(input.email);
  const confirmText = typeof input.confirmText === 'string' ? input.confirmText.trim() : '';
  const fieldErrors = {
    email: checkEmail(email),
    password: input.password ? '' : '본인 확인을 위해 비밀번호를 입력하세요.',
    confirmText: confirmText === '탈퇴 요청' ? '' : "'탈퇴 요청'을 정확히 입력하세요.",
    acknowledge: input.acknowledge ? '' : '탈퇴 안내를 확인했다고 표시하세요.',
  };
  if (hasErrors(fieldErrors)) return { ok: false, fieldErrors };

  const reauth = await auth.signInWithPassword({ email, password: input.password });
  if (!reauth.ok) return { ok: false, error: describeError(reauth.error) };

  const idempotencyKey = input.idempotencyKey || crypto.randomUUID();
  const result = await accountApi.requestDeletion({ idempotencyKey, acknowledge: true });
  if (!result.ok) {
    return { ok: false, error: describeError(result.error), idempotencyKey };
  }
  await auth.signOut();
  return { ok: true, request: result.data, idempotencyKey };
}
