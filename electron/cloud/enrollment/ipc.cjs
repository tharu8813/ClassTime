'use strict';
// Student-only cloud:enrollment-* IPC handlers
// (docs/backend/CLOUD_PUBLICATION_ENROLLMENT_IPC.md 3; role boundary enforced by electron/ipc-security.cjs).
const { CloudError, toPublicError } = require('../errors.cjs');
const { createEnrollmentService } = require('./service.cjs');
const { UUID_RE } = require('./client.cjs');

const ENROLLMENT_CLOUD_CHANNELS = Object.freeze([
  'cloud:enrollment-join',
  'cloud:enrollment-list',
  'cloud:enrollment-withdraw',
  'cloud:enrollment-open',
  'cloud:enrollment-sync',
  'cloud:enrollment-status'
]);

const ISSUE_RE = /^[a-z0-9_]{1,64}$/;

const ISSUE_MESSAGES = Object.freeze({
  join_code_not_found: '입장 코드를 찾을 수 없습니다. 숫자를 다시 확인하고, 계속 안 되면 선생님에게 새 코드를 받으세요.',
  join_code_locked: '입장 코드 입력 시도가 너무 많습니다. 잠시 후 다시 시도하세요.',
  student_limit: '이 강의의 정원이 가득 찼습니다. 선생님에게 문의하세요.',
  enrollment_blocked: '선생님이 참여를 차단한 강의입니다. 선생님에게 문의하세요.',
  joining_disabled: '이 강의는 지금 새 학생을 받지 않습니다.'
});

const CODE_MESSAGES = Object.freeze({
  not_found: '입장 코드 또는 강의를 찾을 수 없습니다.',
  rate_limited: '요청이 너무 많습니다. 잠시 후 다시 시도하세요.',
  limit_exceeded: '이 강의의 정원이 가득 찼습니다.',
  unauthorized: 'ClassTime 계정으로 먼저 로그인하세요.',
  session_expired: '로그인이 만료되었습니다. 다시 로그인하세요.',
  network_unavailable: '인터넷에 연결할 수 없습니다. 이 PC에 받아 둔 강의는 계속 열 수 있습니다.',
  network_timeout: '서버 응답 시간이 초과되었습니다. 인터넷 연결을 확인하세요.'
});

const plainObject = value => value === undefined || value === null
  || (typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype);

function assertKeys(payload, allowed) {
  if (!plainObject(payload)) throw new CloudError('invalid_request');
  if (payload && Object.keys(payload).some(key => !allowed.includes(key))) {
    throw new CloudError('invalid_request');
  }
}

function assertUuid(value) {
  if (typeof value !== 'string' || !UUID_RE.test(value)) {
    throw new CloudError('invalid_request', { message: '수강 ID 형식이 올바르지 않습니다.' });
  }
  return value;
}

function extractIssue(error) {
  if (!(error instanceof CloudError)) return null;
  if (Array.isArray(error.details) && error.details[0]?.issue && ISSUE_RE.test(error.details[0].issue)) {
    return error.details[0].issue;
  }
  return null;
}

function failure(error) {
  if (error instanceof CloudError) {
    const pub = toPublicError(error);
    const issue = extractIssue(error);
    const message = (issue && ISSUE_MESSAGES[issue])
      || (error.code && CODE_MESSAGES[error.code])
      || pub.message;
    return {
      ok: false,
      error: {
        ...pub,
        message,
        ...(issue ? { issue } : {})
      }
    };
  }
  return { ok: false, error: toPublicError(error) };
}

function registerCloudEnrollmentHandlers(ipc, options = {}) {
  if (!ipc || typeof ipc.handle !== 'function') throw new TypeError('ipc is required');
  const service = options.service || createEnrollmentService(options);

  ipc.handle('cloud:enrollment-join', async (_event, payload) => {
    try {
      assertKeys(payload, ['code']);
      const result = await service.join({ code: payload?.code });
      return { ok: true, ...result };
    } catch (error) {
      return failure(error);
    }
  });

  ipc.handle('cloud:enrollment-list', async (_event, payload) => {
    try {
      assertKeys(payload, ['cursor', 'limit']);
      const result = await service.list({
        cursor: payload?.cursor,
        limit: payload?.limit
      });
      return { ok: true, ...result };
    } catch (error) {
      return failure(error);
    }
  });

  ipc.handle('cloud:enrollment-withdraw', async (_event, payload) => {
    try {
      assertKeys(payload, ['enrollmentId']);
      const enrollmentId = assertUuid(payload?.enrollmentId);
      const result = await service.withdraw({ enrollmentId });
      return { ok: true, ...result };
    } catch (error) {
      return failure(error);
    }
  });

  ipc.handle('cloud:enrollment-open', async (_event, payload) => {
    try {
      assertKeys(payload, ['enrollmentId', 'password', 'name', 'startOver']);
      const enrollmentId = assertUuid(payload?.enrollmentId);
      const result = await service.open({
        enrollmentId,
        ...(payload?.startOver === true ? { startOver: true } : {}),
        ...(typeof payload?.password === 'string' ? { password: payload.password } : {}),
        ...(typeof payload?.name === 'string' ? { name: payload.name } : {})
      });
      return { ok: true, ...result };
    } catch (error) {
      return failure(error);
    }
  });

  ipc.handle('cloud:enrollment-sync', async (_event, payload) => {
    try {
      assertKeys(payload, ['enrollmentId', 'password', 'name']);
      const enrollmentId = assertUuid(payload?.enrollmentId);
      const result = await service.sync({
        enrollmentId,
        ...(typeof payload?.password === 'string' ? { password: payload.password } : {}),
        ...(typeof payload?.name === 'string' ? { name: payload.name } : {})
      });
      return { ok: true, ...result };
    } catch (error) {
      return failure(error);
    }
  });

  ipc.handle('cloud:enrollment-status', async (_event, payload) => {
    try {
      assertKeys(payload, []);
      return { ok: true, ...service.status() };
    } catch (error) {
      return failure(error);
    }
  });

  return { service, channels: ENROLLMENT_CLOUD_CHANNELS };
}

module.exports = {
  ENROLLMENT_CLOUD_CHANNELS,
  registerCloudEnrollmentHandlers,
  failure
};
