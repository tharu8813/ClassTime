import { z } from 'zod';

/**
 * Error codes shared by every ClassTime API response.
 * Must match `components.schemas.ErrorCode` in docs/backend/openapi.yaml (contract test).
 * Other phases may only ADD codes (roadmap 2.1). Never delete or change the meaning of a code.
 */
export const ERROR_CODES = [
  'invalid_request',
  'unauthorized',
  'token_expired',
  'session_revoked',
  'forbidden',
  'role_required',
  'plan_required',
  'read_only_account',
  'payment_disabled',
  'trial_disabled_during_free_launch',
  'not_found',
  'conflict',
  'revision_conflict',
  'idempotency_conflict',
  'state_conflict',
  'gone',
  'precondition_failed',
  'payload_too_large',
  'unsupported_media_type',
  'quota_exceeded',
  'limit_exceeded',
  'client_upgrade_required',
  'rate_limited',
  'internal',
  'upstream_unavailable',
  'upstream_timeout',
  'maintenance',
] as const;

export const ErrorCode = z.enum(ERROR_CODES);
export type ErrorCode = z.infer<typeof ErrorCode>;

/** Default HTTP status per code (docs/backend/API_CONTRACT.md 1.5). */
export const ERROR_HTTP_STATUS = {
  invalid_request: 400,
  unauthorized: 401,
  token_expired: 401,
  session_revoked: 401,
  forbidden: 403,
  role_required: 403,
  plan_required: 403,
  read_only_account: 403,
  payment_disabled: 403,
  trial_disabled_during_free_launch: 403,
  not_found: 404,
  conflict: 409,
  revision_conflict: 409,
  idempotency_conflict: 409,
  state_conflict: 409,
  gone: 410,
  precondition_failed: 412,
  payload_too_large: 413,
  unsupported_media_type: 415,
  quota_exceeded: 422,
  limit_exceeded: 422,
  client_upgrade_required: 426,
  rate_limited: 429,
  internal: 500,
  upstream_unavailable: 503,
  upstream_timeout: 504,
  maintenance: 503,
} as const satisfies Record<ErrorCode, number>;

/**
 * Default user-facing Korean message per code. Short and action oriented (AGENTS.md 5).
 * Never put SQL, stack traces or upstream error text in a message.
 */
export const ERROR_MESSAGES_KO = {
  invalid_request: '요청 형식이 올바르지 않습니다.',
  unauthorized: '로그인이 필요합니다.',
  token_expired: '로그인이 만료되었습니다. 다시 시도하세요.',
  session_revoked: '다른 곳에서 로그아웃되었거나 계정이 정지되었습니다. 다시 로그인하세요.',
  forbidden: '이 작업을 할 권한이 없습니다.',
  role_required: '교사 계정에서만 사용할 수 있습니다.',
  plan_required: '현재 요금제에서는 사용할 수 없는 기능입니다.',
  read_only_account: '결제 계정이 읽기 전용 상태입니다.',
  payment_disabled: '지금은 결제를 진행할 수 없습니다.',
  trial_disabled_during_free_launch: '무료 공개 기간에는 Pro 체험을 별도로 신청할 필요가 없습니다.',
  not_found: '찾을 수 없습니다.',
  conflict: '다른 변경과 충돌했습니다. 새로 고친 뒤 다시 시도하세요.',
  revision_conflict: '다른 곳에서 먼저 수정했습니다. 최신 내용을 확인한 뒤 다시 시도하세요.',
  idempotency_conflict: '같은 요청 키로 다른 내용을 보냈습니다.',
  state_conflict: '지금 상태에서는 이 작업을 할 수 없습니다.',
  gone: '더 이상 사용할 수 없습니다.',
  precondition_failed: '수정하려면 최신 버전 정보가 필요합니다.',
  payload_too_large: '요청이 너무 큽니다.',
  unsupported_media_type: '지원하지 않는 형식입니다.',
  quota_exceeded: '저장 용량을 초과했습니다.',
  limit_exceeded: '허용된 개수를 초과했습니다.',
  client_upgrade_required: 'ClassTime을 최신 버전으로 업데이트하세요.',
  rate_limited: '요청이 너무 많습니다. 잠시 후 다시 시도하세요.',
  internal: '서버에서 문제가 생겼습니다. 잠시 후 다시 시도하세요.',
  upstream_unavailable: '서비스에 일시적으로 연결할 수 없습니다. 잠시 후 다시 시도하세요.',
  upstream_timeout: '서비스 응답이 늦어지고 있습니다. 잠시 후 다시 시도하세요.',
  maintenance: '점검 중입니다. 잠시 후 다시 시도하세요.',
} as const satisfies Record<ErrorCode, string>;
