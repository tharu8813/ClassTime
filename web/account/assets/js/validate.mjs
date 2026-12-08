// 입력 검사(브라우저 쪽 안내용). 최종 판단은 Supabase Auth가 한다.

const EMAIL_PATTERN = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/;
const MAX_PASSWORD_BYTES = 72; // Supabase Auth(bcrypt) 상한

export function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** @returns {string} 오류 문구, 문제가 없으면 '' */
export function checkEmail(value) {
  const email = normalizeEmail(value);
  if (!email) return '이메일을 입력하세요.';
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) return '이메일 주소 형식을 확인하세요. 예: name@school.kr';
  return '';
}

function byteLength(text) {
  return new TextEncoder().encode(text).length;
}

export function checkPassword(value, { minLength, email } = {}) {
  const password = typeof value === 'string' ? value : '';
  const min = Number.isInteger(minLength) ? minLength : 10;
  if (!password) return '비밀번호를 입력하세요.';
  if ([...password].length < min) return `비밀번호는 ${min}자 이상이어야 합니다.`;
  if (byteLength(password) > MAX_PASSWORD_BYTES) return '비밀번호가 너무 깁니다. 한글은 24자, 영문·숫자는 72자 이하로 입력하세요.';
  if (password.trim() !== password) return '비밀번호 앞뒤에 공백을 넣을 수 없습니다.';
  const mail = normalizeEmail(email).toLowerCase();
  if (mail && password.toLowerCase() === mail) return '이메일 주소를 비밀번호로 쓸 수 없습니다.';
  return '';
}

export function checkPasswordConfirm(password, confirm) {
  if (!confirm) return '비밀번호를 한 번 더 입력하세요.';
  if (password !== confirm) return '두 비밀번호가 같지 않습니다. 다시 입력하세요.';
  return '';
}

/**
 * @param {{ terms: boolean, privacy: boolean }} consents
 * @returns {{ terms?: string, privacy?: string }}
 */
export function checkConsents(consents) {
  const errors = {};
  if (!consents?.terms) errors.terms = '이용약관에 동의해야 가입할 수 있습니다.';
  if (!consents?.privacy) errors.privacy = '개인정보 수집·이용에 동의해야 가입할 수 있습니다.';
  return errors;
}

/** 화면에 보여 줄 때 이메일 일부를 가린다. 예: st****@school.kr */
export function maskEmail(value) {
  const email = normalizeEmail(value);
  const at = email.lastIndexOf('@');
  if (at < 1) return '';
  const local = email.slice(0, at);
  const shown = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${shown}${'*'.repeat(Math.max(2, local.length - shown.length))}${email.slice(at)}`;
}
