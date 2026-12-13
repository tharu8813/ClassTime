import type { ErrorCode } from '../../../../packages/api-contract/src/index.ts';
import { ApiError } from '../errors.ts';

/**
 * Supabase / Postgres error → API error mapping (docs/backend/API_CONTRACT.md 1.5, DATABASE_ACCESS.md 2.1-5).
 *
 * - DB guard triggers raise English messages (`raise exception '…'`, SQLSTATE P0001). The table below turns the ones
 *   an API can hit into a common error code plus a stable `details[].issue` slug. The raw message never reaches the
 *   client and is not logged either: logs get the SQLSTATE and a short fingerprint only.
 * - Anything not in the table is 500 `internal`.
 * - Roadmap 2.1: other phases may only ADD rows here.
 */

/** DB access grade of the call (DATABASE_ACCESS.md 2). Decides how 401/403 from the gateway are read. */
export type DbGrade = 'P' | 'U' | 'S' | 'R' | 'A';

export interface GuardRule {
  match: RegExp;
  code: ErrorCode;
  issue: string;
}

/** Guard-trigger / function messages (P0001). First match wins, so specific rules come first. */
export const DB_GUARD_ERRORS: readonly GuardRule[] = [
  // Roles and permissions
  { match: /^Teacher role required/, code: 'role_required', issue: 'teacher_role_required' },
  { match: /^Student role required$/, code: 'role_required', issue: 'student_role_required' },
  { match: /^Licensed institution teacher required$/, code: 'role_required', issue: 'licensed_teacher_required' },
  { match: /^Matching global account role required$/, code: 'role_required', issue: 'global_role_required' },
  { match: /^Administrator required/, code: 'forbidden', issue: 'admin_required' },
  { match: /^Authorized (workspace editor|workspace grader|grader) required$/, code: 'forbidden', issue: 'workspace_permission_required' },
  { match: /^Teacher approval required$/, code: 'forbidden', issue: 'teacher_approval_required' },
  { match: /^Active organization required$/, code: 'forbidden', issue: 'active_organization_required' },
  { match: /^(Student file scope mismatch|Private object in student publication|Private or unsupported student dependency)$/, code: 'forbidden', issue: 'storage_scope_violation' },
  { match: /^Submission deadline passed$/, code: 'forbidden', issue: 'deadline_passed' },
  // Billing state and limits
  { match: /^Billing account is read-only$/, code: 'read_only_account', issue: 'read_only_account' },
  { match: /^Workspace storage quota exceeded$/, code: 'quota_exceeded', issue: 'workspace_storage_quota_exceeded' },
  { match: /^Storage quota exceeded$/, code: 'quota_exceeded', issue: 'storage_quota_exceeded' },
  { match: /^File size limit exceeded$/, code: 'payload_too_large', issue: 'max_file_bytes_exceeded' },
  { match: /^Workspace limit exceeded$/, code: 'limit_exceeded', issue: 'workspace_limit' },
  { match: /^Teacher seat limit exceeded$/, code: 'limit_exceeded', issue: 'teacher_seat_limit' },
  { match: /^Student limit exceeded$/, code: 'limit_exceeded', issue: 'student_limit' },
  { match: /^Published workspace limit exceeded$/, code: 'limit_exceeded', issue: 'published_workspace_limit' },
  { match: /^Attempt limit exceeded$/, code: 'limit_exceeded', issue: 'attempt_limit' },
  { match: /^Promotion limit exceeded$/, code: 'limit_exceeded', issue: 'promotion_limit' },
  { match: /^Scheduled (publication|end) requires eligible plan$/, code: 'plan_required', issue: 'plan_required' },
  { match: /^History not available for plan$/, code: 'plan_required', issue: 'history_not_available' },
  { match: /^Hidden tests? (require|editing requires) eligible plan$/, code: 'plan_required', issue: 'hidden_tests_plan_required' },
  // Benefits (trial / beta)
  { match: /^Trial already claimed$/, code: 'state_conflict', issue: 'trial_already_claimed' },
  { match: /^Beta already granted$/, code: 'state_conflict', issue: 'beta_already_granted' },
  { match: /^Existing subscription must be resolved first$/, code: 'state_conflict', issue: 'subscription_exists' },
  { match: /^Unresolved payment requires reconciliation$/, code: 'state_conflict', issue: 'payment_unresolved' },
  { match: /^Manual grants disabled pending policy$/, code: 'state_conflict', issue: 'manual_grants_disabled' },
  // Workspace & storage guards (Phase 4A)
  { match: /^Idempotency parameter mismatch$/, code: 'idempotency_conflict', issue: 'idempotency_conflict' },
  // Email outbox guards (Phase 7A)
  { match: /^Email template disabled$/, code: 'forbidden', issue: 'email_template_disabled' },
  { match: /^Auth email managed by Supabase Auth$/, code: 'invalid_request', issue: 'auth_email_managed_by_supabase' },
  { match: /^Email dispatch disabled$/, code: 'state_conflict', issue: 'email_dispatch_disabled' },
  { match: /^(Invalid reservation request|Storage object key required)$/, code: 'invalid_request', issue: 'invalid_request' },
  { match: /^Invalid (personal|organization) workspace owner$/, code: 'forbidden', issue: 'workspace_owner_invalid' },
  { match: /^Active workspace required$/, code: 'not_found', issue: 'workspace_not_active' },
  { match: /^Active code problem required$/, code: 'invalid_request', issue: 'code_problem_required' },
  { match: /^Project file\/folder path collision$/, code: 'conflict', issue: 'path_collision' },
  { match: /^Remove code project data before changing problem type$/, code: 'state_conflict', issue: 'problem_type_has_code_data' },
  { match: /^Ready storage object in matching scope required$/, code: 'invalid_request', issue: 'storage_object_not_ready' },
  { match: /^Storage object metadata mismatch$/, code: 'invalid_request', issue: 'storage_metadata_mismatch' },
  { match: /^(Reservation still active|Object cleanup grace period active)$/, code: 'state_conflict', issue: 'cleanup_not_eligible' },
  // Publication & enrollment guards (Phase 5A)
  { match: /^Joining disabled$/, code: 'forbidden', issue: 'joining_disabled' },
  { match: /^Publication required for join code$/, code: 'state_conflict', issue: 'publication_required' },
  { match: /^Deleted workspace cannot be published$/, code: 'state_conflict', issue: 'workspace_deleted' },
  { match: /^Sealed snapshot required$/, code: 'state_conflict', issue: 'sealed_snapshot_required' },
  { match: /^Schedule must start in future$/, code: 'invalid_request', issue: 'invalid_schedule' },
  { match: /^(Published timestamp cannot be in future|Scheduled start not reached|Publication end already passed)$/, code: 'invalid_request', issue: 'invalid_schedule' },
  { match: /^Snapshot requires at least one problem$/, code: 'invalid_request', issue: 'empty_snapshot' },
  { match: /^Join code rate limit exceeded$/, code: 'rate_limited', issue: 'join_code_locked' },
  { match: /^Enrollment blocked$/, code: 'forbidden', issue: 'enrollment_blocked' },
  { match: /^Enrollment not active$/, code: 'forbidden', issue: 'enrollment_not_active' },
  { match: /^(Invalid join request|Invalid submission list request)$/, code: 'invalid_request', issue: 'invalid_request' },
  // Learning, submission, and grading guards (Phase 6A)
  { match: /^(Draft revision conflict|Revision conflict)$/, code: 'revision_conflict', issue: 'revision_conflict' },
  { match: /^Resubmission request already open$/, code: 'state_conflict', issue: 'resubmission_already_open' },
  { match: /^Manual grade reason required$/, code: 'invalid_request', issue: 'reason_required' },
  { match: /^(Score exceeds published maximum|Reported score exceeds maximum)$/, code: 'invalid_request', issue: 'score_exceeds_max' },
  { match: /^Current visible live problem required$/, code: 'forbidden', issue: 'learning_context_invalid' },
  { match: /^Deferred grading problem required$/, code: 'invalid_request', issue: 'deferred_grading_required' },
  { match: /^Synced draft required$/, code: 'state_conflict', issue: 'synced_draft_required' },
  { match: /^Invalid live review request$/, code: 'invalid_request', issue: 'invalid_request' },
  { match: /^(Practice mode not available|Practice cannot record a score)$/, code: 'invalid_request', issue: 'practice_not_available' },
  { match: /^Active time cannot decrease$/, code: 'invalid_request', issue: 'active_time_decreased' },
  { match: /^Authorized teacher required$/, code: 'forbidden', issue: 'workspace_permission_required' },
  { match: /^Cross-student or cross-problem dependency denied|Invalid student manifest scope$/, code: 'forbidden', issue: 'storage_scope_violation' },
  // Privacy & deletion requests (Phase 7B)
  { match: /^Active deletion request already exists$/, code: 'conflict', issue: 'deletion_request_already_active' },
  { match: /^Invalid privacy request$/, code: 'invalid_request', issue: 'invalid_privacy_request' },
  // Support, operations & privacy guards (Phase 8C)
  { match: /^Administrator (identity verification|resolution) required$/, code: 'forbidden', issue: 'admin_required' },
  { match: /^Closed ticket immutable$/, code: 'state_conflict', issue: 'ticket_closed' },
  { match: /^Resolve ticket before closing$/, code: 'state_conflict', issue: 'resolve_before_closing' },
  { match: /^Open ticket required$/, code: 'state_conflict', issue: 'open_ticket_required' },
  { match: /^Ticket requester mismatch$/, code: 'forbidden', issue: 'ticket_requester_mismatch' },
  { match: /^Resolved privacy request immutable$/, code: 'state_conflict', issue: 'privacy_request_resolved' },
  { match: /^Invalid privacy request transition$/, code: 'state_conflict', issue: 'invalid_privacy_transition' },
  { match: /^Verified fulfillment required$/, code: 'invalid_request', issue: 'verified_fulfillment_required' },
  { match: /^Denial reason required$/, code: 'invalid_request', issue: 'denial_reason_required' },
  { match: /^Withdrawal reason required$/, code: 'invalid_request', issue: 'withdrawal_reason_required' },
  { match: /^AI support disabled$/, code: 'state_conflict', issue: 'ai_support_disabled' },
  // Revisions and lifecycle
  { match: /^(Stale or missing (draft revision|problem version)|Current workspace revision required)$/, code: 'revision_conflict', issue: 'stale_revision' },
  { match: /^(Upload reservation expired|Workspace restore period expired)$/, code: 'gone', issue: 'expired' },
  { match: /^Object is still referenced$/, code: 'state_conflict', issue: 'object_referenced' },
  { match: /^Publication not live$/, code: 'state_conflict', issue: 'publication_not_live' },
  { match: /immutable/i, code: 'state_conflict', issue: 'immutable' },
  { match: /^(Workspace unavailable|[A-Z][a-z]+( [a-z]+)* missing)$/, code: 'not_found', issue: 'not_found' },
];

/** SQLSTATE → code for errors that are not guard messages. */
export const SQLSTATE_ERRORS: Readonly<Record<string, { code: ErrorCode; issue: string }>> = {
  '23505': { code: 'conflict', issue: 'unique_violation' },
  '23503': { code: 'conflict', issue: 'reference_violation' },
  '23514': { code: 'invalid_request', issue: 'check_violation' },
  '23502': { code: 'invalid_request', issue: 'not_null_violation' },
  '22P02': { code: 'invalid_request', issue: 'invalid_value' },
  '22001': { code: 'invalid_request', issue: 'value_too_long' },
  '40001': { code: 'conflict', issue: 'serialization_failure' },
  '40P01': { code: 'conflict', issue: 'deadlock' },
  '55P03': { code: 'conflict', issue: 'lock_not_available' },
  '57014': { code: 'upstream_timeout', issue: 'statement_timeout' },
};

/** PostgREST errors meaning "this schema/function/table is not deployed (yet)": a server-side gap, not a client bug. */
const NOT_DEPLOYED = new Set(['PGRST106', 'PGRST202', 'PGRST205', '42883', '42P01', '3F000']);

/** A cause whose `name` carries only the SQLSTATE and a fingerprint; the error handler logs `cause.name` only. */
export class DbErrorCause extends Error {
  constructor(status: number, sqlstate: string | undefined, message: string | undefined) {
    super('db error');
    this.name = `DbError[${status}:${sqlstate ?? '-'}:${fingerprint(message ?? '')}]`;
  }
}

/** 32-bit FNV-1a, hex. Lets operators correlate repeated errors without logging the text. */
export function fingerprint(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export interface UpstreamFailure {
  status: number;
  /** SQLSTATE or PostgREST/Auth error code from the response body. */
  code?: string | undefined;
  message?: string | undefined;
  grade: DbGrade;
}

export function lookupGuardRule(message: string): GuardRule | undefined {
  return DB_GUARD_ERRORS.find((rule) => rule.match.test(message));
}

/** Maps a non-2xx Supabase response to an ApiError. Never copies upstream text into the error. */
export function mapDbError(failure: UpstreamFailure): ApiError {
  const { status, code, message, grade } = failure;
  const cause = new DbErrorCause(status, code, message);
  const userGrade = grade === 'U';

  if (code === 'P0001' && message) {
    const rule = lookupGuardRule(message);
    if (rule) return new ApiError(rule.code, { cause, details: [{ issue: rule.issue }] });
    return new ApiError('internal', { cause });
  }
  if (status >= 500 && code !== '57014') return new ApiError('upstream_unavailable', { status: 502, cause });
  if (status === 401 || code === 'PGRST301' || code === 'PGRST302') {
    // U: Supabase rejected the caller's token. S/R/P: our own key was rejected (misconfiguration).
    return userGrade ? new ApiError('unauthorized', { cause }) : new ApiError('upstream_unavailable', { status: 503, cause });
  }
  if (status === 403) {
    // 42501 for a server key means a missing GRANT: a server bug, never the caller's fault.
    return userGrade && code !== '42501' ? new ApiError('unauthorized', { cause }) : new ApiError('internal', { cause });
  }
  if (code && SQLSTATE_ERRORS[code]) {
    const mapped = SQLSTATE_ERRORS[code];
    return new ApiError(mapped.code, { cause, details: [{ issue: mapped.issue }] });
  }
  if (code && NOT_DEPLOYED.has(code)) {
    return new ApiError('upstream_unavailable', { status: 503, cause });
  }
  if (code === 'PGRST116') return new ApiError('not_found', { cause });
  if (status === 408 || status === 504) return new ApiError('upstream_timeout', { cause });
  if (status === 429) return new ApiError('upstream_unavailable', { status: 503, cause, headers: { 'Retry-After': '30' } });
  return new ApiError('internal', { cause });
}
