import type {
  AdminAbuseIndicator,
  AdminAuditLogItem,
  AdminBudgetStatusItem,
  AdminErrorLogItem,
  AdminFeatureFlag,
  AdminOverview,
  AdminPrivacyRequest,
  AdminSupportTicketDetail,
  AdminSupportTicketItem,
  AdminUserSummary,
  AdminUserRoleFilter,
  ServiceAnnouncement,
  ServiceComponent,
  ServiceIncident,
  ServiceIncidentUpdate,
  SupportMessage,
} from '../../../../packages/api-contract/src/index.ts';
import {
  addAdminSupportMessage,
  addIncidentUpdate,
  createIncident,
  createServiceAnnouncement,
  getAdminSupportTicket,
  getOperationsOverviewData,
  getUserRoles,
  insertAuditLog,
  isServiceAdmin,
  listAdminAnnouncements,
  listAdminIncidents,
  listAdminSupportTickets,
  listAllComponents,
  listAuditLogs,
  listErrorLogs,
  listFeatureFlags,
  listPrivacyRequests,
  searchUsersMinimal,
  getAuthUserStates,
  setUserSuspension,
  updateAdminSupportTicket,
  updateComponentStatus,
  updateFeatureFlag,
  updateIncident,
  updatePrivacyRequest,
  updateServiceAnnouncement,
  type AuditLogRow,
  type PrivacyRequestRow,
  type ServiceAnnouncementRow,
  type ServiceBudgetStatusRow,
  type ServiceFeatureFlagRow,
} from '../db/admin.ts';
import type { DbContext } from '../db/context.ts';
import type {
  ServiceComponentRow,
  ServiceIncidentRow,
  ServiceIncidentUpdateRow,
} from '../db/service-status.ts';
import { isoTimestamp } from '../db/upstream.ts';
import { ApiError } from '../errors.ts';
import { hasClassroomOwnerAgreement } from '../middleware/classroom-owner.ts';
import { redactSensitiveText, toSupportMessage, toSupportTicketSummary } from './support.ts';

/**
 * Enforces the configured owner UUID AND global service operator role (`public.user_roles` with `role = 'admin'`).
 * Organization admins (`organization_members`) are NOT service admins and receive 403.
 * Denied attempts are recorded in `audit_logs`.
 */
export async function assertServiceAdmin(
  ctx: DbContext,
  waitUntil?: (promise: Promise<unknown>) => void,
): Promise<void> {
  const ok = await hasClassroomOwnerAgreement(ctx) && await isServiceAdmin(ctx);
  if (!ok) {
    const logPromise = insertAuditLog(ctx, {
      actorKind: 'user',
      actorUserId: ctx.actorId,
      action: 'admin.access.denied',
      targetType: 'admin_api',
      targetId: null,
      result: 'denied',
      details: { reason_code: 'permission_denied' },
    }).catch(() => undefined);
    if (waitUntil) waitUntil(logPromise);
    else await logPromise;
    throw new ApiError('forbidden');
  }
}

export function toServiceComponent(row: ServiceComponentRow): ServiceComponent {
  return {
    code: row.code,
    name: row.name,
    status: row.status,
    observedAt: row.observed_at ? isoTimestamp(row.observed_at) : null,
  };
}

export function toIncidentUpdate(row: ServiceIncidentUpdateRow): ServiceIncidentUpdate {
  return {
    id: row.id,
    incidentId: row.incident_id,
    body: row.body,
    publicVisible: row.public_visible,
    createdAt: isoTimestamp(row.created_at),
  };
}

export function toServiceIncident(
  row: ServiceIncidentRow,
  updates: ServiceIncidentUpdateRow[],
): ServiceIncident {
  return {
    id: row.id,
    componentCode: row.component_code,
    title: row.title,
    severity: row.severity,
    status: row.status,
    publicVisible: row.public_visible,
    openedAt: isoTimestamp(row.opened_at),
    resolvedAt: row.resolved_at ? isoTimestamp(row.resolved_at) : null,
    updates: updates.map(toIncidentUpdate),
  };
}

export function toServiceAnnouncement(row: ServiceAnnouncementRow): ServiceAnnouncement {
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    audience: row.audience,
    kind: row.kind,
    status: row.status,
    startsAt: isoTimestamp(row.starts_at),
    endsAt: row.ends_at ? isoTimestamp(row.ends_at) : null,
    updatedAt: isoTimestamp(row.updated_at),
  };
}

function toFeatureFlag(row: ServiceFeatureFlagRow): AdminFeatureFlag {
  return {
    code: row.code,
    description: row.description,
    enabled: row.enabled,
    updatedAt: isoTimestamp(row.updated_at),
  };
}

function toBudgetItem(row: ServiceBudgetStatusRow): AdminBudgetStatusItem {
  return {
    id: row.id,
    componentCode: row.component_code,
    metric: row.metric,
    unit: row.unit,
    limitAmount: Number(row.limit_amount),
    warningPercent: row.warning_percent,
    observedAmount: row.observed_amount === null ? null : Number(row.observed_amount),
    budgetStatus: row.budget_status,
    collectedAt: row.collected_at ? isoTimestamp(row.collected_at) : null,
  };
}

function toAuditLogItem(row: AuditLogRow): AdminAuditLogItem {
  return {
    id: row.id,
    actorUserId: row.actor_user_id,
    actorKind: row.actor_kind,
    action: row.action,
    targetType: row.target_type,
    targetId: row.target_id,
    result: row.result,
    requestId: row.request_id,
    details: row.details ?? {},
    createdAt: isoTimestamp(row.created_at),
  };
}

function toPrivacyRequest(row: PrivacyRequestRow): AdminPrivacyRequest {
  return {
    id: row.id,
    subjectUserId: row.subject_user_id,
    kind: row.kind,
    status: row.status,
    verifiedBy: row.verified_by,
    verifiedAt: row.verified_at ? isoTimestamp(row.verified_at) : null,
    resolvedBy: row.resolved_by,
    resolvedAt: row.resolved_at ? isoTimestamp(row.resolved_at) : null,
    resolutionCode: row.resolution_code,
    createdAt: isoTimestamp(row.created_at),
    updatedAt: isoTimestamp(row.updated_at),
  };
}

export async function getAdminOverview(ctx: DbContext): Promise<AdminOverview> {
  const raw = await getOperationsOverviewData(ctx);
  const budgets = raw.budgets.map(toBudgetItem);
  const abuseIndicators: AdminAbuseIndicator[] = [];

  if (raw.recentDeniedAudits >= 10) {
    abuseIndicators.push({
      code: 'elevated_denied_requests',
      severity: raw.recentDeniedAudits >= 30 ? 'critical' : 'warning',
      count: raw.recentDeniedAudits,
      message: '최근 권한 거부(denied) 요청이 증가했습니다.',
    });
  }
  if (raw.recentFailedEmails >= 5) {
    abuseIndicators.push({
      code: 'email_delivery_failures',
      severity: 'warning',
      count: raw.recentFailedEmails,
      message: '이메일 발송 실패 또는 반송 건수가 누적되었습니다.',
    });
  }
  const exceededBudgets = budgets.filter((b) => b.budgetStatus === 'exceeded').length;
  const warningBudgets = budgets.filter((b) => b.budgetStatus === 'warning').length;
  if (exceededBudgets > 0 || warningBudgets > 0) {
    abuseIndicators.push({
      code: 'free_tier_budget_alert',
      severity: exceededBudgets > 0 ? 'critical' : 'warning',
      count: exceededBudgets + warningBudgets,
      message: '무료 한도 임계치(80% 이상)에 도달한 리소스가 있습니다.',
    });
  }

  return {
    metrics: {
      registeredUsers: raw.profilesCount,
      recentActiveUsers: raw.recentActiveUsers,
      publishedWorkspaces: raw.publishedWorkspaces,
      totalStorageBytes: raw.totalStorageBytes,
    },
    queues: {
      supportPending: raw.queues?.support_pending ?? 0,
      supportWaitingUser: raw.queues?.support_waiting_user ?? 0,
      emailPending: raw.queues?.email_pending ?? 0,
      emailStaleSends: raw.queues?.email_stale_sends ?? 0,
      staleJobs: raw.queues?.stale_jobs ?? 0,
      activeIncidents: raw.queues?.active_incidents ?? 0,
      budgetAlerts: raw.queues?.budget_alerts ?? 0,
    },
    components: raw.components.map(toServiceComponent),
    budgets,
    abuseIndicators,
  };
}

export async function getAdminErrorLogs(ctx: DbContext, limit: number): Promise<AdminErrorLogItem[]> {
  const { automationRuns, emailDeliveries, auditLogs } = await listErrorLogs(ctx, limit);
  const items: AdminErrorLogItem[] = [];

  for (const run of automationRuns) {
    items.push({
      source: 'automation_run',
      id: run.id,
      code: run.error_code ?? 'job_failed',
      summary: redactSensitiveText(`자동화 작업 실패 (${run.job_code})`),
      occurredAt: isoTimestamp(run.finished_at ?? run.started_at),
    });
  }
  for (const mail of emailDeliveries) {
    items.push({
      source: 'email_delivery',
      id: mail.id,
      code: mail.last_error_code ?? mail.status,
      summary: redactSensitiveText(`이메일 발송 ${mail.status} (${mail.template_code}, 시도 ${mail.attempt_count}회)`),
      occurredAt: isoTimestamp(mail.updated_at),
    });
  }
  for (const log of auditLogs) {
    items.push({
      source: 'audit_log',
      id: String(log.id),
      code: `${log.action}:${log.result}`,
      summary: redactSensitiveText(`${log.target_type} (${log.result})`),
      occurredAt: isoTimestamp(log.created_at),
    });
  }

  return items.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt)).slice(0, limit);
}

export async function getAdminAuditLogs(
  ctx: DbContext,
  filter: { limit: number; cursorId?: number | undefined; result?: 'success' | 'denied' | 'failure' | undefined; action?: string | undefined },
): Promise<AdminAuditLogItem[]> {
  const rows = await listAuditLogs(ctx, filter);
  return rows.map(toAuditLogItem);
}

export async function getAdminFeatureFlags(ctx: DbContext): Promise<AdminFeatureFlag[]> {
  const rows = await listFeatureFlags(ctx);
  return rows.map(toFeatureFlag);
}

export async function setAdminFeatureFlag(
  ctx: DbContext,
  code: string,
  enabled: boolean,
): Promise<AdminFeatureFlag> {
  // Do not use the generic admin toggle to bypass the separately approved deployment/retention policy.
  const policyLocked = code === 'free_launch_mode'
    || (enabled && (code === 'email_dispatch' || code === 'automatic_storage_cleanup'));
  if (code === 'payment_checkout' || policyLocked) {
    await insertAuditLog(ctx, {
      actorKind: 'admin',
      actorUserId: ctx.actorId,
      action: 'feature_flag.update',
      targetType: `feature_flag.${code}`,
      targetId: null,
      result: 'denied',
      details: { reason_code: 'permission_denied' },
    });
    throw new ApiError(code === 'payment_checkout' ? 'payment_disabled' : 'forbidden');
  }
  const row = await updateFeatureFlag(ctx, code, enabled);
  await insertAuditLog(ctx, {
    actorKind: 'admin',
    actorUserId: ctx.actorId,
    action: 'feature_flag.update',
    targetType: `feature_flag.${code}`,
    targetId: null,
    result: 'success',
    details: { success: enabled },
  });
  return toFeatureFlag(row);
}

export async function getAdminComponents(ctx: DbContext): Promise<ServiceComponent[]> {
  const rows = await listAllComponents(ctx);
  return rows.map(toServiceComponent);
}

export async function setAdminComponentStatus(
  ctx: DbContext,
  code: string,
  status: ServiceComponentRow['status'],
): Promise<ServiceComponent> {
  const row = await updateComponentStatus(ctx, code, status);
  await insertAuditLog(ctx, {
    actorKind: 'admin',
    actorUserId: ctx.actorId,
    action: 'service_component.update',
    targetType: `service_component.${code}`,
    targetId: null,
    result: 'success',
    details: { success: true },
  });
  return toServiceComponent(row);
}

export async function getAdminIncidents(ctx: DbContext, limit: number): Promise<ServiceIncident[]> {
  const { incidents, updates } = await listAdminIncidents(ctx, limit);
  const byIncident = new Map<string, ServiceIncidentUpdateRow[]>();
  for (const u of updates) {
    const arr = byIncident.get(u.incident_id) ?? [];
    arr.push(u);
    byIncident.set(u.incident_id, arr);
  }
  return incidents.map((inc) => toServiceIncident(inc, byIncident.get(inc.id) ?? []));
}

export async function createAdminIncident(
  ctx: DbContext,
  input: {
    componentCode: string;
    title: string;
    severity: ServiceIncidentRow['severity'];
    publicVisible: boolean;
    initialMessage?: string | undefined;
  },
): Promise<ServiceIncident> {
  const { incident, updates } = await createIncident(ctx, input);
  await insertAuditLog(ctx, {
    actorKind: 'admin',
    actorUserId: ctx.actorId,
    action: 'incident.create',
    targetType: 'service_incident',
    targetId: incident.id,
    result: 'success',
    details: { success: true },
  });
  return toServiceIncident(incident, updates);
}

export async function patchAdminIncident(
  ctx: DbContext,
  incidentId: string,
  patch: {
    status?: ServiceIncidentRow['status'] | undefined;
    severity?: ServiceIncidentRow['severity'] | undefined;
    publicVisible?: boolean | undefined;
    title?: string | undefined;
  },
): Promise<ServiceIncident> {
  const { incident, updates } = await updateIncident(ctx, incidentId, patch);
  await insertAuditLog(ctx, {
    actorKind: 'admin',
    actorUserId: ctx.actorId,
    action: 'incident.update',
    targetType: 'service_incident',
    targetId: incident.id,
    result: 'success',
    details: { success: true },
  });
  return toServiceIncident(incident, updates);
}

export async function createAdminIncidentUpdate(
  ctx: DbContext,
  incidentId: string,
  input: { body: string; publicVisible: boolean },
): Promise<ServiceIncidentUpdate> {
  const row = await addIncidentUpdate(ctx, incidentId, input);
  await insertAuditLog(ctx, {
    actorKind: 'admin',
    actorUserId: ctx.actorId,
    action: 'incident.update_note',
    targetType: 'service_incident',
    targetId: incidentId,
    result: 'success',
    details: { success: true },
  });
  return toIncidentUpdate(row);
}

export async function getAdminAnnouncements(ctx: DbContext, limit: number): Promise<ServiceAnnouncement[]> {
  const rows = await listAdminAnnouncements(ctx, limit);
  return rows.map(toServiceAnnouncement);
}

export async function createAdminAnnouncement(
  ctx: DbContext,
  input: {
    title: string;
    body: string;
    audience: ServiceAnnouncementRow['audience'];
    kind: ServiceAnnouncementRow['kind'];
    status: ServiceAnnouncementRow['status'];
    startsAt?: string | undefined;
    endsAt?: string | null | undefined;
  },
): Promise<ServiceAnnouncement> {
  const row = await createServiceAnnouncement(ctx, input);
  await insertAuditLog(ctx, {
    actorKind: 'admin',
    actorUserId: ctx.actorId,
    action: 'announcement.create',
    targetType: 'service_announcement',
    targetId: row.id,
    result: 'success',
    details: { success: true },
  });
  return toServiceAnnouncement(row);
}

export async function patchAdminAnnouncement(
  ctx: DbContext,
  announcementId: string,
  patch: {
    title?: string | undefined;
    body?: string | undefined;
    audience?: ServiceAnnouncementRow['audience'] | undefined;
    kind?: ServiceAnnouncementRow['kind'] | undefined;
    status?: ServiceAnnouncementRow['status'] | undefined;
    endsAt?: string | null | undefined;
  },
): Promise<ServiceAnnouncement> {
  const row = await updateServiceAnnouncement(ctx, announcementId, patch);
  await insertAuditLog(ctx, {
    actorKind: 'admin',
    actorUserId: ctx.actorId,
    action: 'announcement.update',
    targetType: 'service_announcement',
    targetId: row.id,
    result: 'success',
    details: { success: true },
  });
  return toServiceAnnouncement(row);
}

export async function getAdminUsers(
  ctx: DbContext,
  input: { q?: string | undefined; limit: number; role?: AdminUserRoleFilter | undefined; offset?: number | undefined },
): Promise<AdminUserSummary[]> {
  const { profiles, rolesByUserId } = await searchUsersMinimal(ctx, input);
  const states = await getAuthUserStates(ctx, profiles.map((p) => p.id));
  return profiles.map((p) => {
    const state = states?.get(p.id);
    return {
      id: p.id,
      displayName: p.display_name,
      locale: p.locale,
      roles: rolesByUserId.get(p.id) ?? [],
      createdAt: isoTimestamp(p.created_at),
      ...(state ? { suspended: state.suspended, emailConfirmed: state.emailConfirmed, lastSignInAt: state.lastSignInAt } : {}),
    };
  });
}

export async function restrictAdminUser(
  ctx: DbContext,
  targetUserId: string,
  suspend: boolean,
): Promise<{ userId: string; suspended: boolean; updatedAt: string }> {
  if (targetUserId === ctx.actorId) {
    throw new ApiError('state_conflict');
  }
  if (suspend) {
    const targetRoles = await getUserRoles(ctx, targetUserId);
    if (targetRoles.includes('admin')) {
      await insertAuditLog(ctx, {
        actorKind: 'admin',
        actorUserId: ctx.actorId,
        action: 'user.suspend',
        targetType: 'user_account',
        targetId: targetUserId,
        result: 'denied',
        details: { reason_code: 'permission_denied' },
      });
      throw new ApiError('forbidden');
    }
  }

  await setUserSuspension(ctx, targetUserId, suspend);
  await insertAuditLog(ctx, {
    actorKind: 'admin',
    actorUserId: ctx.actorId,
    action: suspend ? 'user.suspend' : 'user.unsuspend',
    targetType: 'user_account',
    targetId: targetUserId,
    result: 'success',
    details: { success: true },
  });

  return {
    userId: targetUserId,
    suspended: suspend,
    updatedAt: new Date().toISOString(),
  };
}

export async function getAdminSupportTickets(
  ctx: DbContext,
  filter: { status?: 'open' | 'in_progress' | 'waiting_user' | 'resolved' | 'closed' | undefined; limit: number },
): Promise<AdminSupportTicketItem[]> {
  const rows = await listAdminSupportTickets(ctx, filter);
  return rows.map((row) => ({
    ...toSupportTicketSummary(row),
    requesterId: row.requester_id,
    assignedAdminId: row.assigned_admin_id,
    customerMessageCount: row.customer_message_count,
  }));
}

export async function getAdminSupportTicketDetail(
  ctx: DbContext,
  ticketId: string,
): Promise<AdminSupportTicketDetail> {
  const found = await getAdminSupportTicket(ctx, ticketId);
  if (!found) throw new ApiError('not_found');
  return {
    ticket: {
      ...toSupportTicketSummary(found.ticket),
      requesterId: found.ticket.requester_id,
      assignedAdminId: found.ticket.assigned_admin_id,
      customerMessageCount: found.ticket.customer_message_count,
    },
    messages: found.messages.map(toSupportMessage),
  };
}

export async function patchAdminSupportTicket(
  ctx: DbContext,
  ticketId: string,
  patch: {
    status?: 'open' | 'in_progress' | 'waiting_user' | 'resolved' | 'closed' | undefined;
    assignToMe?: boolean | undefined;
    unassign?: boolean | undefined;
  },
): Promise<AdminSupportTicketDetail> {
  await updateAdminSupportTicket(ctx, ticketId, patch);
  await insertAuditLog(ctx, {
    actorKind: 'admin',
    actorUserId: ctx.actorId,
    action: 'support_ticket.update',
    targetType: 'support_ticket',
    targetId: ticketId,
    result: 'success',
    details: { success: true },
  });
  return getAdminSupportTicketDetail(ctx, ticketId);
}

export async function postAdminSupportMessage(
  ctx: DbContext,
  ticketId: string,
  input: { requestId: string; body: string; visibility: 'customer' | 'internal' },
): Promise<SupportMessage> {
  const msg = await addAdminSupportMessage(ctx, ticketId, input);
  await insertAuditLog(ctx, {
    actorKind: 'admin',
    actorUserId: ctx.actorId,
    action: 'support_ticket.reply',
    targetType: 'support_ticket',
    targetId: ticketId,
    result: 'success',
    details: { success: true },
  });
  return toSupportMessage(msg);
}

export async function getAdminPrivacyRequests(
  ctx: DbContext,
  filter: { status?: PrivacyRequestRow['status'] | undefined; limit: number },
): Promise<AdminPrivacyRequest[]> {
  const rows = await listPrivacyRequests(ctx, filter);
  return rows.map(toPrivacyRequest);
}

export async function patchAdminPrivacyRequest(
  ctx: DbContext,
  requestId: string,
  patch: {
    status: 'verified' | 'processing' | 'completed' | 'denied' | 'withdrawn';
    resolutionCode?: PrivacyRequestRow['resolution_code'] | undefined;
  },
): Promise<AdminPrivacyRequest> {
  const row = await updatePrivacyRequest(ctx, requestId, patch);
  await insertAuditLog(ctx, {
    actorKind: 'admin',
    actorUserId: ctx.actorId,
    action: 'privacy_request.update',
    targetType: 'privacy_request',
    targetId: row.id,
    result: 'success',
    details: { reason_code: patch.status === 'completed' ? 'completed' : 'user_requested' },
  });
  return toPrivacyRequest(row);
}
