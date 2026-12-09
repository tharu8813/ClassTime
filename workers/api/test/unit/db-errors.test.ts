import { describe, expect, it } from 'vitest';
import { DbErrorCause, mapDbError } from '../../src/db/errors.ts';

describe('DB error mapping (db/errors.ts)', () => {
  it.each([
    ['Teacher role required', 'role_required', 403, 'teacher_role_required'],
    ['Teacher role required for sharing', 'role_required', 403, 'teacher_role_required'],
    ['Billing account is read-only', 'read_only_account', 403, 'read_only_account'],
    ['Storage quota exceeded', 'quota_exceeded', 422, 'storage_quota_exceeded'],
    ['Teacher seat limit exceeded', 'limit_exceeded', 422, 'teacher_seat_limit'],
    ['Trial already claimed', 'state_conflict', 409, 'trial_already_claimed'],
    ['Existing subscription must be resolved first', 'state_conflict', 409, 'subscription_exists'],
    ['Stale or missing draft revision', 'revision_conflict', 409, 'stale_revision'],
    ['Upload reservation expired', 'gone', 410, 'expired'],
    ['Sealed snapshot is immutable', 'state_conflict', 409, 'immutable'],
    ['Workspace missing', 'not_found', 404, 'not_found'],
    ['Administrator required for beta grant', 'forbidden', 403, 'admin_required'],
    ['Joining disabled', 'forbidden', 403, 'joining_disabled'],
    ['Publication required for join code', 'state_conflict', 409, 'publication_required'],
    ['Deleted workspace cannot be published', 'state_conflict', 409, 'workspace_deleted'],
    ['Sealed snapshot required', 'state_conflict', 409, 'sealed_snapshot_required'],
    ['Schedule must start in future', 'invalid_request', 400, 'invalid_schedule'],
    ['Published timestamp cannot be in future', 'invalid_request', 400, 'invalid_schedule'],
    ['Scheduled start not reached', 'invalid_request', 400, 'invalid_schedule'],
    ['Publication end already passed', 'invalid_request', 400, 'invalid_schedule'],
    ['Snapshot requires at least one problem', 'invalid_request', 400, 'empty_snapshot'],
    ['Join code rate limit exceeded', 'rate_limited', 429, 'join_code_locked'],
    ['Enrollment blocked', 'forbidden', 403, 'enrollment_blocked'],
    ['Enrollment not active', 'forbidden', 403, 'enrollment_not_active'],
    ['Invalid join request', 'invalid_request', 400, 'invalid_request'],
    ['Invalid submission list request', 'invalid_request', 400, 'invalid_request'],
    ['Authorized workspace grader required', 'forbidden', 403, 'workspace_permission_required'],
    ['Referenced manifest dependencies immutable', 'state_conflict', 409, 'immutable'],
  ])('P0001 %s → %s', (message, code, status, issue) => {
    const error = mapDbError({ status: 400, code: 'P0001', message, grade: 'R' });
    expect(error).toMatchObject({ code, status, details: [{ issue }] });
    expect(error.userMessage).not.toContain(message);
  });

  it('unknown guard messages become 500 internal', () => {
    expect(mapDbError({ status: 400, code: 'P0001', message: 'Something new happened', grade: 'S' }).code).toBe('internal');
  });

  it.each([
    [{ status: 409, code: '23505' }, 'conflict', 409],
    [{ status: 400, code: '23514' }, 'invalid_request', 400],
    [{ status: 400, code: '22P02' }, 'invalid_request', 400],
    [{ status: 500, code: '57014' }, 'upstream_timeout', 504],
    [{ status: 404, code: 'PGRST202' }, 'upstream_unavailable', 503],
    [{ status: 406, code: 'PGRST106' }, 'upstream_unavailable', 503],
    [{ status: 406, code: 'PGRST116' }, 'not_found', 404],
    [{ status: 503 }, 'upstream_unavailable', 502],
    [{ status: 429 }, 'upstream_unavailable', 503],
  ])('%j → %s', (failure, code, status) => {
    expect(mapDbError({ ...failure, grade: 'S' })).toMatchObject({ code, status });
  });

  it('reads 401/403 by grade: the caller’s token (U) vs our own server key (S/R)', () => {
    expect(mapDbError({ status: 401, grade: 'U' }).code).toBe('unauthorized');
    expect(mapDbError({ status: 401, grade: 'S' })).toMatchObject({ code: 'upstream_unavailable', status: 503 });
    expect(mapDbError({ status: 403, code: '42501', grade: 'R' }).code).toBe('internal');
    expect(mapDbError({ status: 403, grade: 'U' }).code).toBe('unauthorized');
  });

  it('keeps only SQLSTATE and a fingerprint in the cause (the error log prints cause.name)', () => {
    const error = mapDbError({ status: 400, code: 'P0001', message: 'Trial already claimed', grade: 'R' });
    expect(error.cause).toBeInstanceOf(DbErrorCause);
    expect((error.cause as Error).name).toMatch(/^DbError\[400:P0001:[0-9a-f]{8}\]$/);
    expect((error.cause as Error).name).not.toContain('Trial');
  });
});
