import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeError, describeError } from '../assets/js/errors.mjs';
import { checkEmail, checkPassword, checkPasswordConfirm, maskEmail } from '../assets/js/validate.mjs';

test('오류 정규화: 서버 message 원문을 버리고 코드만 남긴다', () => {
  const normalized = normalizeError({ name: 'AuthApiError', code: 'otp_expired', status: 403, message: 'Token has expired for student@school.kr' });
  assert.deepEqual(normalized, { code: 'otp_expired', status: 403 });
  assert.deepEqual(normalizeError({ name: 'AuthRetryableFetchError', status: 0 }), { code: 'network_error', status: 0 });
  assert.deepEqual(normalizeError(new TypeError('Failed to fetch')), { code: 'network_error', status: 0 });
  assert.deepEqual(normalizeError({ name: 'AuthWeakPasswordError', status: 422 }), { code: 'weak_password', status: 422 });
  assert.deepEqual(normalizeError({ status: 429 }), { code: 'over_request_rate_limit', status: 429 });
  assert.deepEqual(normalizeError({ code: 'Bad Code!<', status: 400 }), { code: 'unknown', status: 400 });
  // JSON이 아닌 서버 응답(AuthUnknownError, status 없음)은 연결 실패로 오인하지 않는다.
  assert.deepEqual(normalizeError({ name: 'AuthUnknownError', message: 'Unexpected token <' }), { code: 'unknown', status: 0 });
});

test('사용자 문구: 한국어 해결 방법 안내, 알 수 없는 코드는 코드만 노출', () => {
  for (const code of ['network_error', 'over_email_send_rate_limit', 'otp_expired', 'flow_state_expired', 'otp_disabled', 'email_provider_disabled', 'user_banned', 'reauthentication_needed', 'unexpected_failure', 'weak_password', 'same_password', 'invalid_credentials', 'email_not_confirmed', 'signup_disabled']) {
    const { message } = describeError({ code, status: 400 });
    assert.match(message, /[가-힣]/, code);
    assert.ok(message.endsWith('.') || message.endsWith('요.'), code);
  }
  const unknown = describeError({ code: 'brand_new_code', status: 500 });
  assert.match(unknown.message, /오류 코드\(brand_new_code\)/);
  assert.equal(describeError({ name: 'AuthRetryableFetchError' }).retryable, true);
  assert.equal(describeError({ code: 'otp_expired', status: 403 }).retryable, false);
});

test('계정 존재 여부를 드러내는 문구를 쓰지 않는다', () => {
  for (const code of ['invalid_credentials', 'email_exists', 'user_already_exists']) {
    const { message } = describeError({ code, status: 400 });
    assert.doesNotMatch(message, /존재하지 않|없는 계정|등록되지 않은/);
  }
});

test('이메일 검사', () => {
  assert.equal(checkEmail(' student@school.kr '), '');
  assert.equal(checkEmail('first.last+tag@sub.school.ac.kr'), '');
  assert.match(checkEmail(''), /입력/);
  for (const bad of ['a', 'a@', '@b.kr', 'a@b', 'a b@c.kr', 'a@b..kr', `${'x'.repeat(250)}@b.kr`]) assert.notEqual(checkEmail(bad), '', bad);
});

test('비밀번호 검사', () => {
  assert.equal(checkPassword('Correct-Horse-42', { minLength: 10 }), '');
  assert.match(checkPassword('', { minLength: 10 }), /입력/);
  assert.match(checkPassword('123456789', { minLength: 10 }), /10자 이상/);
  assert.match(checkPassword('123456789012', { minLength: 12 }), /^$/);
  assert.match(checkPassword(' leading-space-pw', { minLength: 10 }), /공백/);
  assert.match(checkPassword('가'.repeat(25), { minLength: 10 }), /너무 깁니다/);
  assert.equal(checkPassword('가'.repeat(24), { minLength: 10 }), '');
  assert.match(checkPasswordConfirm('a', ''), /한 번 더/);
  assert.match(checkPasswordConfirm('a', 'b'), /같지 않습니다/);
  assert.equal(checkPasswordConfirm('a', 'a'), '');
});

test('이메일 가리기', () => {
  assert.equal(maskEmail('student@school.kr'), 'st*****@school.kr');
  assert.equal(maskEmail('ab@x.kr'), 'a**@x.kr');
  assert.equal(maskEmail('bad'), '');
});
