import type { DbContext } from './context.ts';
import { privilegedDb } from './privileged.ts';
import { ApiError } from '../errors.ts';
import type { LanguageCountRow } from './workspaces.ts';

/**
 * Grade R repository for student enrollments, join code attempts, withdrawal, and lesson manifest lookup.
 * Every exported function takes `ctx: DbContext` first and passes `ctx.actorId` to `api.*` RPCs.
 */

export interface StudentEnrollmentRow {
  id: string;
  workspace_id: string;
  lesson_title: string;
  status: 'pending' | 'active' | 'blocked' | 'withdrawn' | 'rejected';
  is_live: boolean;
  approval_required: boolean;
  snapshot_id: string | null;
  version_number: number | string | null;
  requested_at: string;
  approved_at: string | null;
  status_changed_at: string;
}

export type JoinPublicationResult =
  | { outcome: 'not_found'; locked: boolean }
  | { outcome: 'blocked' }
  | { outcome: 'existing' | 'joined'; created: boolean; enrollment: StudentEnrollmentRow };

export interface StudentLessonRow {
  enrollment_id: string;
  workspace_id: string;
  snapshot_id: string;
  version_number: number | string;
  manifest_request_id: string;
  manifest_sha256: string;
  problems: {
    problemId: string;
    visible: boolean;
    dueAt: string | null;
    attemptLimit: number;
    exhaustionAction: 'auto' | 'manual' | 'practice';
  }[];
}

export async function joinPublication(ctx: DbContext, codeDigest: string): Promise<JoinPublicationResult> {
  return privilegedDb(ctx).rpc<JoinPublicationResult>(
    'join_publication',
    {
      p_actor_id: ctx.actorId,
      p_code_digest: codeDigest,
    },
    { schema: 'api', readOnly: false },
  );
}

export async function listMyEnrollments(ctx: DbContext, input: {
    limit: number;
    cursorRequestedAt?: string | undefined;
    cursorId?: string | undefined;
  },
): Promise<StudentEnrollmentRow[]> {
  return privilegedDb(ctx).rpc<StudentEnrollmentRow[]>(
    'list_my_enrollments',
    {
      p_actor_id: ctx.actorId,
      p_limit: input.limit,
      p_cursor_requested_at: input.cursorRequestedAt ?? null,
      p_cursor_id: input.cursorId ?? null,
    },
    { schema: 'api', readOnly: true },
  );
}

/** Languages of the published problems the student may see, for the listed enrollments. */
export async function listEnrollmentLanguages(ctx: DbContext, enrollmentIds: string[]): Promise<(LanguageCountRow & { enrollment_id: string })[]> {
  return privilegedDb(ctx).rpc<(LanguageCountRow & { enrollment_id: string })[]>(
    'list_enrollment_languages',
    { p_actor_id: ctx.actorId, p_enrollment_ids: enrollmentIds },
    { schema: 'api', readOnly: true },
  );
}

/** Read the current actor's enrollment for a cached action, without repeating its state mutation.
 * Reuse the role-checked RPC. Bound the search to five pages (1000 records) for the private classroom;
 * fail closed rather than return stale state if the limit is exhausted.
 */
export async function findMyEnrollmentForReplay(ctx: DbContext, enrollmentId: string): Promise<StudentEnrollmentRow | null> {
  const limit = 200;
  let cursorRequestedAt: string | undefined;
  let cursorId: string | undefined;
  for (let page = 0; page < 5; page++) {
    const rows = await listMyEnrollments(ctx, { limit, cursorRequestedAt, cursorId });
    if (!Array.isArray(rows)) throw new ApiError('upstream_unavailable', { status: 502 });
    const pageRows = rows.slice(0, limit);
    const found = pageRows.find(row => row.id === enrollmentId);
    if (found) return found;
    if (rows.length <= limit) return null;
    const last = pageRows[pageRows.length - 1]!;
    if (last.requested_at === cursorRequestedAt && last.id === cursorId) {
      throw new ApiError('upstream_unavailable', { status: 502 });
    }
    cursorRequestedAt = last.requested_at;
    cursorId = last.id;
  }
  throw new ApiError('upstream_unavailable', { status: 503 });
}

export async function withdrawEnrollment(ctx: DbContext, enrollmentId: string): Promise<StudentEnrollmentRow> {
  const rows = await privilegedDb(ctx).rpc<StudentEnrollmentRow[]>(
    'withdraw_enrollment',
    {
      p_actor_id: ctx.actorId,
      p_enrollment_id: enrollmentId,
    },
    { schema: 'api', readOnly: false },
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('withdraw_enrollment returned no row');
  }
  return rows[0]!;
}

export async function getStudentLesson(ctx: DbContext, enrollmentId: string): Promise<StudentLessonRow | null> {
  const rows = await privilegedDb(ctx).rpc<StudentLessonRow[]>(
    'get_student_lesson',
    {
      p_actor_id: ctx.actorId,
      p_enrollment_id: enrollmentId,
    },
    { schema: 'api', readOnly: true },
  );
  return Array.isArray(rows) && rows.length > 0 ? rows[0]! : null;
}
