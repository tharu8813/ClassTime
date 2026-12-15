import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';
import * as contract from '../../../../packages/api-contract/src/index.ts';
import { createApp } from '../../src/app.ts';

/**
 * Contract tests (ADR-0003, docs/backend/TEST_STRATEGY.md 1): the registered Hono routes, the
 * `x-status` markers and the shared Zod schemas must agree with docs/backend/openapi.yaml.
 */

type Json = Record<string, unknown>;
const specPath = fileURLToPath(new URL('../../../../docs/backend/openapi.yaml', import.meta.url).href);
const spec = parse(readFileSync(specPath, 'utf8')) as Json;
const paths = spec['paths'] as Record<string, Record<string, Json>>;
const schemas = (spec['components'] as Json)['schemas'] as Record<string, Json>;
const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

interface Operation {
  key: string;
  op: Json;
}

const operations: Operation[] = Object.entries(paths).flatMap(([path, item]) =>
  METHODS.filter((m) => item[m]).map((m) => ({ key: `${m.toUpperCase()} ${path}`, op: item[m] as Json })),
);

/** Hono `/v1/x/:id` → OpenAPI `/v1/x/{id}`. */
const toOpenApiPath = (path: string) => path.replace(/\/:([A-Za-z0-9_]+)/g, '/{$1}');

function registeredRoutes(): string[] {
  const app = createApp();
  const keys = new Set<string>();
  for (const route of app.routes) {
    if (route.method === 'ALL') continue; // middleware
    keys.add(`${route.method} ${toOpenApiPath(route.path)}`);
  }
  return [...keys].sort();
}

function resolve(node: unknown): Json {
  let current = node as Json;
  while (current && typeof current['$ref'] === 'string') {
    const name = (current['$ref'] as string).replace('#/components/schemas/', '');
    current = schemas[name] as Json;
  }
  return current;
}

describe('routes ↔ openapi.yaml', () => {
  it('every operation has x-status and x-phase', () => {
    for (const { key, op } of operations) {
      expect(['planned', 'implemented', 'deprecated'], key).toContain(op['x-status']);
      expect(op['x-phase'], key).toBeDefined();
    }
  });

  it('operationIds are unique', () => {
    const ids = operations.map(({ op }) => op['operationId']);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('the implemented operations are exactly the registered routes', () => {
    const implemented = operations.filter(({ op }) => op['x-status'] === 'implemented').map(({ key }) => key).sort();
    expect(registeredRoutes()).toEqual(implemented);
  });

  it('Phase 1–8C implemented routes are registered', () => {
    expect(registeredRoutes()).toEqual([
      'DELETE /v1/storage/objects/{objectId}',
      'DELETE /v1/workspaces/{wsId}',
      'DELETE /v1/workspaces/{wsId}/publication/announcements/{announcementId}',
      'DELETE /v1/workspaces/{wsId}/publication/join-codes/{joinCodeId}',
      'DELETE /v1/workspaces/{wsId}/submissions/{submissionId}/resubmission-requests/{requestId}',
      'GET /v1/admin/announcements',
      'GET /v1/admin/audit-logs',
      'GET /v1/admin/components',
      'GET /v1/admin/errors',
      'GET /v1/admin/feature-flags',
      'GET /v1/admin/incidents',
      'GET /v1/admin/overview',
      'GET /v1/admin/privacy-requests',
      'GET /v1/admin/support-tickets',
      'GET /v1/admin/support-tickets/{ticketId}',
      'GET /v1/admin/users',
      'GET /v1/catalog/addons',
      'GET /v1/catalog/features',
      'GET /v1/catalog/plans',
      'GET /v1/client-compat',
      'GET /v1/enrollments',
      'GET /v1/enrollments/{enrollmentId}/lesson',
      'GET /v1/enrollments/{enrollmentId}/live-grades',
      'GET /v1/enrollments/{enrollmentId}/progress',
      'GET /v1/enrollments/{enrollmentId}/progress/{problemId}',
      'GET /v1/enrollments/{enrollmentId}/progress/{problemId}/versions',
      'GET /v1/enrollments/{enrollmentId}/submissions',
      'GET /v1/enrollments/{enrollmentId}/submissions/{submissionId}',
      'GET /v1/health',
      'GET /v1/me',
      'GET /v1/me/entitlements',
      'GET /v1/me/privacy-export',
      'GET /v1/me/privacy-requests',
      'GET /v1/me/sessions',
      'GET /v1/service-status',
      'GET /v1/storage/objects/{objectId}',
      'GET /v1/storage/usage',
      'GET /v1/support/tickets',
      'GET /v1/support/tickets/{ticketId}',
      'GET /v1/version',
      'GET /v1/workspaces',
      'GET /v1/workspaces/trash',
      'GET /v1/workspaces/{wsId}',
      'GET /v1/workspaces/{wsId}/draft',
      'GET /v1/workspaces/{wsId}/enrollments',
      'GET /v1/workspaces/{wsId}/gradebook',
      'GET /v1/workspaces/{wsId}/live-learning',
      'GET /v1/workspaces/{wsId}/live-learning/{enrollmentId}',
      'GET /v1/workspaces/{wsId}/live-learning/{enrollmentId}/problems/{problemId}/grades',
      'GET /v1/workspaces/{wsId}/publication',
      'GET /v1/workspaces/{wsId}/publication/announcements',
      'GET /v1/workspaces/{wsId}/publication/lessons',
      'GET /v1/workspaces/{wsId}/snapshots',
      'GET /v1/workspaces/{wsId}/submissions',
      'GET /v1/workspaces/{wsId}/submissions/{submissionId}',
      'GET /v1/workspaces/{wsId}/submissions/{submissionId}/manifest',
      'GET /v1/workspaces/{wsId}/versions',
      'PATCH /v1/admin/announcements/{announcementId}',
      'PATCH /v1/admin/components/{code}',
      'PATCH /v1/admin/feature-flags/{code}',
      'PATCH /v1/admin/incidents/{incidentId}',
      'PATCH /v1/admin/privacy-requests/{requestId}',
      'PATCH /v1/admin/support-tickets/{ticketId}',
      'PATCH /v1/me/profile',
      'PATCH /v1/workspaces/{wsId}',
      'PATCH /v1/workspaces/{wsId}/draft',
      'PATCH /v1/workspaces/{wsId}/enrollments/{enrollmentId}',
      'PATCH /v1/workspaces/{wsId}/publication',
      'POST /v1/admin/announcements',
      'POST /v1/admin/incidents',
      'POST /v1/admin/incidents/{incidentId}/updates',
      'POST /v1/admin/support-tickets/{ticketId}/messages',
      'POST /v1/admin/usage:collect',
      'POST /v1/admin/users/{userId}:suspend',
      'POST /v1/admin/users/{userId}:unsuspend',
      'POST /v1/billing/trial:claim',
      'POST /v1/enrollments/{enrollmentId}/attempts',
      'POST /v1/enrollments/{enrollmentId}/submissions',
      'POST /v1/enrollments/{enrollmentId}:withdraw',
      'POST /v1/enrollments:join',
      'POST /v1/me/deletion-request',
      'POST /v1/me/roles:request-teacher',
      'POST /v1/me/sessions:revoke-all',
      'POST /v1/me/web-sign-in-link',
      'POST /v1/storage/uploads',
      'POST /v1/support/tickets',
      'POST /v1/support/tickets/{ticketId}/messages',
      'POST /v1/webhooks/resend',
      'POST /v1/workspaces',
      'POST /v1/workspaces/{wsId}/grading-runs:batch',
      'POST /v1/workspaces/{wsId}/live-learning/{enrollmentId}/problems/{problemId}/grades',
      'POST /v1/workspaces/{wsId}/publication/announcements',
      'POST /v1/workspaces/{wsId}/publication/join-codes',
      'POST /v1/workspaces/{wsId}/publication:publish',
      'POST /v1/workspaces/{wsId}/publication:unpublish',
      'POST /v1/workspaces/{wsId}/snapshots',
      'POST /v1/workspaces/{wsId}/submissions/{submissionId}/feedback',
      'POST /v1/workspaces/{wsId}/submissions/{submissionId}/grades',
      'POST /v1/workspaces/{wsId}/submissions/{submissionId}/grading-runs',
      'POST /v1/workspaces/{wsId}/submissions/{submissionId}/resubmission-requests',
      'POST /v1/workspaces/{wsId}/versions',
      'POST /v1/workspaces/{wsId}:clone',
      'POST /v1/workspaces/{wsId}:purge',
      'POST /v1/workspaces/{wsId}:restore',
      'PUT /v1/enrollments/{enrollmentId}/presence',
      'PUT /v1/enrollments/{enrollmentId}/progress/{problemId}',
      'PUT /v1/storage/uploads/{uploadId}',
      'PUT /v1/workspaces/{wsId}/enrollments/{enrollmentId}/visibility/{problemId}',
      'PUT /v1/workspaces/{wsId}/publication/deadlines/{problemId}',
    ]);
  });

  it('every non-public implemented operation documents 401', () => {
    for (const { key, op } of operations) {
      if (op['x-status'] !== 'implemented') continue;
      const isPublic = Array.isArray(op['security']) && (op['security'] as unknown[]).length === 0;
      if (!isPublic) expect(Object.keys(op['responses'] as Json), key).toContain('401');
    }
  });
});

describe('packages/api-contract ↔ components.schemas', () => {
  it('ErrorCode enum matches', () => {
    expect([...contract.ERROR_CODES]).toEqual(schemas['ErrorCode']?.['enum']);
  });

  it('every error code has a status and a Korean message', () => {
    for (const code of contract.ERROR_CODES) {
      expect(contract.ERROR_HTTP_STATUS[code]).toBeGreaterThanOrEqual(400);
      expect(contract.ERROR_MESSAGES_KO[code]).toMatch(/[가-힣]/);
    }
  });

  const compared: [string, z.ZodType][] = [
    ['ErrorResponse', contract.ErrorResponse],
    ['PageInfo', contract.PageInfo],
    ['Health', contract.Health],
    ['ApiVersion', contract.ApiVersion],
    ['ClientCompat', contract.ClientCompat],
    ['Me', contract.Me],
    ['ProfilePatch', contract.ProfilePatch],
    ['Entitlements', contract.Entitlements],
    ['DeviceSession', contract.DeviceSession],
    ['Plan', contract.Plan],
    ['Feature', contract.Feature],
    ['Addon', contract.Addon],
    ['Subscription', contract.Subscription],
    ['UploadReservationCreate', contract.UploadReservationCreate],
    ['UploadReservation', contract.UploadReservation],
    ['StoredObject', contract.StoredObject],
    ['StorageUsage', contract.StorageUsage],
    ['WorkspaceCreate', contract.WorkspaceCreate],
    ['WorkspacePatch', contract.WorkspacePatch],
    ['WorkspaceCloneRequest', contract.WorkspaceCloneRequest],
    ['Workspace', contract.Workspace],
    ['WorkspaceCloneResult', contract.WorkspaceCloneResult],
    ['WorkspaceTrashEntry', contract.WorkspaceTrashEntry],
    ['WorkspacePurgeResult', contract.WorkspacePurgeResult],
    ['LanguageCount', contract.LanguageCount],
    ['WorkspaceVersionCreate', contract.WorkspaceVersionCreate],
    ['WorkspaceVersion', contract.WorkspaceVersion],
    ['WorkspaceDraft', contract.WorkspaceDraft],
    ['DraftChangeBatch', contract.DraftChangeBatch],
    ['DraftSyncResult', contract.DraftSyncResult],
    ['PublicationSnapshot', contract.PublicationSnapshot],
    ['PublicationSnapshotPage', contract.PublicationSnapshotPage],
    ['PublishedLessonSelection', contract.PublishedLessonSelection],
    ['PublishRequest', contract.PublishRequest],
    ['PublicationPatch', contract.PublicationPatch],
    ['ActiveJoinCodeMeta', contract.ActiveJoinCodeMeta],
    ['PublicationDetail', contract.PublicationDetail],
    ['JoinCodeCreate', contract.JoinCodeCreate],
    ['JoinCodeIssued', contract.JoinCodeIssued],
    ['JoinCodeRevoked', contract.JoinCodeRevoked],
    ['WorkspaceEnrollment', contract.WorkspaceEnrollment],
    ['WorkspaceEnrollmentPage', contract.WorkspaceEnrollmentPage],
    ['EnrollmentStatusPatch', contract.EnrollmentStatusPatch],
    ['ProblemVisibilityPut', contract.ProblemVisibilityPut],
    ['ProblemVisibility', contract.ProblemVisibility],
    ['ProblemDeadlinePut', contract.ProblemDeadlinePut],
    ['ProblemDeadline', contract.ProblemDeadline],
    ['JoinWithCodeRequest', contract.JoinWithCodeRequest],
    ['Enrollment', contract.Enrollment],
    ['EnrollmentPage', contract.EnrollmentPage],
    ['StudentLessonProblem', contract.StudentLessonProblem],
    ['StudentLesson', contract.StudentLesson],
    ['EnrollmentProgressItem', contract.EnrollmentProgressItem],
    ['EnrollmentProgressList', contract.EnrollmentProgressList],
    ['StudentProgressDetail', contract.StudentProgressDetail],
    ['StudentProgressPut', contract.StudentProgressPut],
    ['StudentProgress', contract.StudentProgress],
    ['StudentCodeVersion', contract.StudentCodeVersion],
    ['StudentCodeVersionPage', contract.StudentCodeVersionPage],
    ['ProblemAttemptCreate', contract.ProblemAttemptCreate],
    ['ProblemAttempt', contract.ProblemAttempt],
    ['OfficialGradeSummary', contract.OfficialGradeSummary],
    ['SubmissionCreate', contract.SubmissionCreate],
    ['Submission', contract.Submission],
    ['StudentSubmissionSummary', contract.StudentSubmissionSummary],
    ['StudentSubmissionPage', contract.StudentSubmissionPage],
    ['PublicTestResult', contract.PublicTestResult],
    ['StudentFeedback', contract.StudentFeedback],
    ['StudentFeedbackCreate', contract.StudentFeedbackCreate],
    ['ResubmissionRequest', contract.ResubmissionRequest],
    ['ResubmissionRequestCreate', contract.ResubmissionRequestCreate],
    ['StudentSubmissionDetail', contract.StudentSubmissionDetail],
    ['WorkspaceSubmissionItem', contract.WorkspaceSubmissionItem],
    ['WorkspaceSubmissionPage', contract.WorkspaceSubmissionPage],
    ['SubmissionManifestRef', contract.SubmissionManifestRef],
    ['GradingTestResultInput', contract.GradingTestResultInput],
    ['GradingTestResult', contract.GradingTestResult],
    ['GradingRunCreate', contract.GradingRunCreate],
    ['GradingRun', contract.GradingRun],
    ['OfficialGrade', contract.OfficialGrade],
    ['WorkspaceSubmissionDetail', contract.WorkspaceSubmissionDetail],
    ['BatchGradingRunItem', contract.BatchGradingRunItem],
    ['BatchGradingRunCreate', contract.BatchGradingRunCreate],
    ['BatchGradingRunItemResult', contract.BatchGradingRunItemResult],
    ['BatchGradingRunResult', contract.BatchGradingRunResult],
    ['ManualGradeCreate', contract.ManualGradeCreate],
    ['GradebookProblemCell', contract.GradebookProblemCell],
    ['GradebookStudentRow', contract.GradebookStudentRow],
    ['GradebookProblemStat', contract.GradebookProblemStat],
    ['WorkspaceGradebook', contract.WorkspaceGradebook],
    ['AnnouncementCreate', contract.AnnouncementCreate],
    ['Announcement', contract.Announcement],
    ['AnnouncementPage', contract.AnnouncementPage],
    ['DeletionRequestCreate', contract.DeletionRequestCreate],
    ['PrivacyRequest', contract.PrivacyRequest],
    ['PrivacyRequestList', contract.PrivacyRequestList],
    ['PrivacyDataSummary', contract.PrivacyDataSummary],
    ['PrivacyExportSummary', contract.PrivacyExportSummary],
    ['ServiceComponent', contract.ServiceComponent],
    ['ServiceIncidentUpdate', contract.ServiceIncidentUpdate],
    ['ServiceIncident', contract.ServiceIncident],
    ['ServiceAnnouncement', contract.ServiceAnnouncement],
    ['ServiceStatusResponse', contract.ServiceStatusResponse],
    ['SupportTicketCreate', contract.SupportTicketCreate],
    ['SupportTicketSummary', contract.SupportTicketSummary],
    ['SupportMessageCreate', contract.SupportMessageCreate],
    ['SupportMessage', contract.SupportMessage],
    ['SupportTicketDetail', contract.SupportTicketDetail],
    ['AdminFeatureFlag', contract.AdminFeatureFlag],
    ['AdminFeatureFlagPatch', contract.AdminFeatureFlagPatch],
    ['AdminComponentPatch', contract.AdminComponentPatch],
    ['AdminIncidentCreate', contract.AdminIncidentCreate],
    ['AdminIncidentPatch', contract.AdminIncidentPatch],
    ['AdminIncidentUpdateCreate', contract.AdminIncidentUpdateCreate],
    ['AdminAnnouncementCreate', contract.AdminAnnouncementCreate],
    ['AdminAnnouncementPatch', contract.AdminAnnouncementPatch],
    ['AdminSupportTicketItem', contract.AdminSupportTicketItem],
    ['AdminSupportTicketDetail', contract.AdminSupportTicketDetail],
    ['AdminSupportTicketPatch', contract.AdminSupportTicketPatch],
    ['AdminSupportMessageCreate', contract.AdminSupportMessageCreate],
    ['AdminUserSummary', contract.AdminUserSummary],
    ['AdminUserRestrictionRequest', contract.AdminUserRestrictionRequest],
    ['AdminUserRestrictionResult', contract.AdminUserRestrictionResult],
    ['AdminPrivacyRequest', contract.AdminPrivacyRequest],
    ['AdminPrivacyRequestPatch', contract.AdminPrivacyRequestPatch],
    ['AdminAuditLogItem', contract.AdminAuditLogItem],
    ['AdminBudgetStatusItem', contract.AdminBudgetStatusItem],
    ['AdminOperationsQueueSummary', contract.AdminOperationsQueueSummary],
    ['AdminAbuseIndicator', contract.AdminAbuseIndicator],
    ['AdminOverview', contract.AdminOverview],
    ['AdminUsageCollectResult', contract.AdminUsageCollectResult],
    ['AdminErrorLogItem', contract.AdminErrorLogItem],
  ];

  it.each(compared)('%s has the same properties and required fields', (name, schema) => {
    const yaml = resolve(schemas[name]);
    const zodJson = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Json;
    const shape = (node: Json): { props: string[]; required: string[] } => ({
      props: Object.keys((node['properties'] as Json | undefined) ?? {}).sort(),
      required: [...((node['required'] as string[] | undefined) ?? [])].sort(),
    });
    expect(shape(zodJson), name).toEqual(shape(yaml));
    // One level down for nested objects (ErrorResponse.error).
    for (const prop of Object.keys((yaml['properties'] as Json | undefined) ?? {})) {
      const yamlProp = resolve((yaml['properties'] as Json)[prop]);
      if (yamlProp?.['type'] !== 'object' || !yamlProp['properties']) continue;
      expect(shape((zodJson['properties'] as Json)[prop] as Json), `${name}.${prop}`).toEqual(shape(yamlProp));
    }
  });

  it('Me.roles and Health.status enums match', () => {
    const me = schemas['Me'] as Json;
    const roles = ((me['properties'] as Json)['roles'] as Json)['items'] as Json;
    expect([...contract.GLOBAL_ROLES]).toEqual(roles['enum']);
    const health = schemas['Health'] as Json;
    expect(contract.Health.shape.status.options).toEqual(((health['properties'] as Json)['status'] as Json)['enum']);
  });
});
