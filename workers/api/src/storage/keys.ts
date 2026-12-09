import type { STORAGE_PURPOSES } from '../../../../packages/api-contract/src/index.ts';
import { ApiError } from '../errors.ts';

export type StoragePurpose = (typeof STORAGE_PURPOSES)[number];

export interface KeyInput {
  purpose: StoragePurpose;
  objectUuid: string;
  workspaceId?: string | undefined;
  organizationId?: string | undefined;
  enrollmentId?: string | undefined;
  problemId?: string | undefined;
  snapshotId?: string | undefined;
  submissionId?: string | undefined;
  gradingRunId?: string | undefined;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function reqUuid(value: string | undefined, field: string): string {
  const normalized = value?.toLowerCase() ?? '';
  if (!UUID_RE.test(normalized)) {
    throw new ApiError('invalid_request', { details: [{ field: `scope.${field}`, issue: 'required' }] });
  }
  return normalized;
}

/**
 * Single source of truth for R2 object keys (`STORAGE_ARCHITECTURE.md` 2).
 * Keys contain opaque UUIDs only (never PII, emails, or original file names) and
 * satisfy every Postgres `CHECK` constraint on `problem_project_nodes`,
 * `problem_private_materials`, `problem_tests`, and `workspace_libraries`.
 */
export function buildStorageObjectKey(input: KeyInput): string {
  const oid = reqUuid(input.objectUuid, 'objectUuid');
  switch (input.purpose) {
    case 'workspace_file': {
      const ws = reqUuid(input.workspaceId, 'workspaceId');
      return `workspaces/${ws}/student/files/${oid}`;
    }
    case 'private_material': {
      const ws = reqUuid(input.workspaceId, 'workspaceId');
      return `workspaces/${ws}/private/materials/${oid}`;
    }
    case 'test': {
      const ws = reqUuid(input.workspaceId, 'workspaceId');
      return `workspaces/${ws}/private/tests/${oid}`;
    }
    case 'library': {
      const ws = reqUuid(input.workspaceId, 'workspaceId');
      return `workspaces/${ws}/private/libraries/${oid}`;
    }
    case 'workspace_version': {
      const ws = reqUuid(input.workspaceId, 'workspaceId');
      return `workspaces/${ws}/versions/${oid}`;
    }
    case 'backup': {
      const ws = reqUuid(input.workspaceId, 'workspaceId');
      return `workspaces/${ws}/backups/${oid}`;
    }
    case 'attachment': {
      const ws = reqUuid(input.workspaceId, 'workspaceId');
      return `workspaces/${ws}/attachments/${oid}`;
    }
    case 'organization_logo': {
      const org = reqUuid(input.organizationId, 'organizationId');
      return `organizations/${org}/logo/${oid}`;
    }
    case 'publication_student': {
      const ws = reqUuid(input.workspaceId, 'workspaceId');
      const snap = reqUuid(input.snapshotId, 'snapshotId');
      return `published/${ws}/${snap}/student/${oid}`;
    }
    case 'publication_private': {
      const ws = reqUuid(input.workspaceId, 'workspaceId');
      const snap = reqUuid(input.snapshotId, 'snapshotId');
      return `published/${ws}/${snap}/private/${oid}`;
    }
    case 'student_draft': {
      const ws = reqUuid(input.workspaceId, 'workspaceId');
      const en = reqUuid(input.enrollmentId, 'enrollmentId');
      const pr = reqUuid(input.problemId, 'problemId');
      return `student-progress/${ws}/${en}/${pr}/${oid}`;
    }
    case 'student_version': {
      const ws = reqUuid(input.workspaceId, 'workspaceId');
      const en = reqUuid(input.enrollmentId, 'enrollmentId');
      const pr = reqUuid(input.problemId, 'problemId');
      return `student-progress/${ws}/${en}/${pr}/versions/${oid}`;
    }
    case 'submission': {
      const ws = reqUuid(input.workspaceId, 'workspaceId');
      const en = reqUuid(input.enrollmentId, 'enrollmentId');
      const pr = reqUuid(input.problemId, 'problemId');
      const sub = reqUuid(input.submissionId, 'submissionId');
      return `submissions/${ws}/${en}/${pr}/${sub}/${oid}`;
    }
    case 'grading': {
      const sub = reqUuid(input.submissionId, 'submissionId');
      const run = reqUuid(input.gradingRunId, 'gradingRunId');
      return `grading/${sub}/${run}/private/${oid}`;
    }
  }
}
