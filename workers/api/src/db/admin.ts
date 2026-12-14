import { ApiError } from '../errors.ts';
import type { DbContext, SystemDbContext } from './context.ts';
import { privilegedDb } from './privileged.ts';
import type {
  ServiceComponentRow,
  ServiceIncidentRow,
  ServiceIncidentUpdateRow,
} from './service-status.ts';
import type { SupportMessageRow, SupportTicketRow } from './support.ts';
import { inList } from './upstream.ts';

export type AuditReasonCode =
  | 'permission_denied'
  | 'validation_error'
  | 'quota_exceeded'
  | 'conflict'
  | 'not_found'
  | 'timeout'
  | 'provider_error'
  | 'internal_error'
  | 'user_requested'
  | 'policy_retention'
  | 'completed';

export interface AuditDetails {
  count?: number | undefined;
  duration_ms?: number | undefined;
  attempt?: number | undefined;
  size_bytes?: number | undefined;
  revision?: number | undefined;
  success?: boolean | undefined;
  retry?: boolean | undefined;
  redacted?: boolean | undefined;
  reason_code?: AuditReasonCode | undefined;
}

export interface AuditLogRow {
  id: number;
  actor_user_id: string | null;
  actor_kind: 'user' | 'admin' | 'system';
  action: string;
  target_type: string;
  target_id: string | null;
  result: 'success' | 'denied' | 'failure';
  request_id: string | null;
  details: Record<string, unknown>;
  created_at: string;
}

export interface ServiceFeatureFlagRow {
  code: string;
  description: string;
  enabled: boolean;
  updated_by: string | null;
  updated_at: string;
}

export interface ServiceAnnouncementRow {
  id: string;
  title: string;
  body: string;
  audience: 'all' | 'student' | 'teacher' | 'institution';
  kind: 'general' | 'release' | 'maintenance' | 'security';
  status: 'draft' | 'published' | 'withdrawn';
  starts_at: string;
  ends_at: string | null;
  updated_by: string;
  updated_at: string;
}

export interface OperationsQueueSummaryRow {
  support_pending: number;
  support_waiting_user: number;
  email_pending: number;
  email_stale_sends: number;
  stale_jobs: number;
  active_incidents: number;
  budget_alerts: number;
}

export interface ServiceBudgetStatusRow {
  id: string;
  component_code: string;
  metric: string;
  unit: string;
  period_start: string;
  period_end: string;
  source: 'provider' | 'estimate' | 'internal';
  limit_amount: number | string;
  warning_percent: number;
  observed_amount: number | string | null;
  collected_at: string | null;
  budget_status: 'no_data' | 'normal' | 'warning' | 'exceeded';
}

export interface ProfileMinimalRow {
  id: string;
  display_name: string;
  locale: string;
  created_at: string;
}

export interface PrivacyRequestRow {
  id: string;
  subject_user_id: string;
  request_id: string;
  kind: 'access' | 'correction' | 'deletion' | 'restriction' | 'withdrawal';
  status: 'received' | 'verified' | 'processing' | 'completed' | 'denied' | 'withdrawn';
  verified_by: string | null;
  verified_at: string | null;
  resolved_by: string | null;
  resolved_at: string | null;
  resolution_code: 'fulfilled' | 'identity_unverified' | 'legal_retention' | 'out_of_scope' | 'request_withdrawn' | 'partially_fulfilled' | null;
  created_at: string;
  updated_at: string;
}

export interface FailedAutomationRunRow {
  id: string;
  job_code: string;
  status: string;
  error_code: string | null;
  started_at: string;
  finished_at: string | null;
}

export interface FailedEmailDeliveryRow {
  id: string;
  template_code: string;
  status: string;
  attempt_count: number;
  last_error_code: string | null;
  updated_at: string;
}

/** Checks global `public.user_roles` for `role = 'admin'`. Organization admins do NOT satisfy this. */
export async function isServiceAdmin(ctx: DbContext): Promise<boolean> {
  const rows = await privilegedDb(ctx).select<{ role: string }>('user_roles', {
    select: 'role',
    user_id: `eq.${ctx.actorId}`,
    role: 'eq.admin',
    limit: '1',
  });
  return rows.some((r) => r.role === 'admin');
}

export async function insertAuditLog(ctx: DbContext | SystemDbContext,
  entry: {
    actorKind: 'user' | 'admin' | 'system';
    actorUserId: string | null;
    action: string;
    targetType: string;
    targetId: string | null;
    result: 'success' | 'denied' | 'failure';
    details?: AuditDetails | undefined;
  },
): Promise<void> {
  const cleanDetails: Record<string, unknown> = {};
  if (entry.details) {
    for (const [k, v] of Object.entries(entry.details)) {
      if (v !== undefined) cleanDetails[k] = v;
    }
  }
  await privilegedDb(ctx).insert(
    'audit_logs',
    {
      actor_user_id: entry.actorKind === 'system' ? null : entry.actorUserId,
      actor_kind: entry.actorKind,
      action: entry.action,
      target_type: entry.targetType,
      target_id: entry.targetId,
      result: entry.result,
      request_id: ctx.requestId,
      details: cleanDetails,
    },
    { returnRepresentation: false },
  );
}

export async function getOperationsOverviewData(ctx: DbContext): Promise<{
  queues: OperationsQueueSummaryRow | null;
  budgets: ServiceBudgetStatusRow[];
  components: ServiceComponentRow[];
  profilesCount: number;
  recentActiveUsers: number;
  publishedWorkspaces: number;
  totalStorageBytes: number;
  recentDeniedAudits: number;
  recentFailedEmails: number;
}> {
  const [queuesRows, budgets, components, profiles, publications, storageObjects, deniedAudits, failedEmails] =
    await Promise.all([
      privilegedDb(ctx).select<OperationsQueueSummaryRow>('operations_queue_summary', {
        select: 'support_pending,support_waiting_user,email_pending,email_stale_sends,stale_jobs,active_incidents,budget_alerts',
        limit: '1',
      }),
      privilegedDb(ctx).select<ServiceBudgetStatusRow>('service_budget_status', {
        select: 'id,component_code,metric,unit,period_start,period_end,source,limit_amount,warning_percent,observed_amount,collected_at,budget_status',
        order: 'component_code.asc',
        limit: '50',
      }),
      privilegedDb(ctx).select<ServiceComponentRow>('service_components', {
        select: 'code,name,status,observed_at',
        order: 'code.asc',
      }),
      privilegedDb(ctx).select<{ id: string; created_at: string }>('profiles', {
        select: 'id,created_at',
        limit: '1000',
      }),
      privilegedDb(ctx).select<{ id: string }>('publications', {
        select: 'id',
        status: 'eq.published',
        limit: '1000',
      }),
      privilegedDb(ctx).select<{ size_bytes: number }>('storage_objects', {
        select: 'size_bytes',
        status: 'eq.ready',
        limit: '1000',
      }),
      privilegedDb(ctx).select<{ id: number }>('audit_logs', {
        select: 'id',
        result: 'eq.denied',
        order: 'created_at.desc',
        limit: '100',
      }),
      privilegedDb(ctx).select<{ id: string }>('email_deliveries', {
        select: 'id',
        status: 'in.(failed,bounced)',
        limit: '100',
      }),
    ]);

  const cutoffMs = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const recentActiveUsers = profiles.filter((p) => {
    const t = Date.parse(p.created_at);
    return Number.isFinite(t) && t >= cutoffMs;
  }).length;
  const totalStorageBytes = storageObjects.reduce((sum, obj) => sum + Number(obj.size_bytes || 0), 0);

  return {
    queues: queuesRows[0] ?? null,
    budgets,
    components,
    profilesCount: profiles.length,
    recentActiveUsers,
    publishedWorkspaces: publications.length,
    totalStorageBytes,
    recentDeniedAudits: deniedAudits.length,
    recentFailedEmails: failedEmails.length,
  };
}

export async function listErrorLogs(ctx: DbContext,
  limit: number,
): Promise<{
  automationRuns: FailedAutomationRunRow[];
  emailDeliveries: FailedEmailDeliveryRow[];
  auditLogs: AuditLogRow[];
}> {
  const perSource = Math.max(1, Math.min(limit, 50));
  const [automationRuns, emailDeliveries, auditLogs] = await Promise.all([
    privilegedDb(ctx).select<FailedAutomationRunRow>('automation_runs', {
      select: 'id,job_code,status,error_code,started_at,finished_at',
      status: 'eq.failed',
      order: 'started_at.desc',
      limit: String(perSource),
    }),
    privilegedDb(ctx).select<FailedEmailDeliveryRow>('email_deliveries', {
      select: 'id,template_code,status,attempt_count,last_error_code,updated_at',
      status: 'in.(failed,bounced)',
      order: 'updated_at.desc',
      limit: String(perSource),
    }),
    privilegedDb(ctx).select<AuditLogRow>('audit_logs', {
      select: 'id,actor_user_id,actor_kind,action,target_type,target_id,result,request_id,details,created_at',
      result: 'in.(failure,denied)',
      order: 'created_at.desc',
      limit: String(perSource),
    }),
  ]);
  return { automationRuns, emailDeliveries, auditLogs };
}

export async function listAuditLogs(ctx: DbContext,
  filter: { limit: number; cursorId?: number | undefined; result?: 'success' | 'denied' | 'failure' | undefined; action?: string | undefined },
): Promise<AuditLogRow[]> {
  const query: Record<string, string> = {
    select: 'id,actor_user_id,actor_kind,action,target_type,target_id,result,request_id,details,created_at',
    order: 'id.desc',
    limit: String(filter.limit + 1),
  };
  if (filter.cursorId !== undefined) query['id'] = `lt.${filter.cursorId}`;
  if (filter.result) query['result'] = `eq.${filter.result}`;
  if (filter.action) query['action'] = `eq.${filter.action}`;
  return privilegedDb(ctx).select<AuditLogRow>('audit_logs', query);
}

export async function listFeatureFlags(ctx: DbContext): Promise<ServiceFeatureFlagRow[]> {
  return privilegedDb(ctx).select<ServiceFeatureFlagRow>('service_feature_flags', {
    select: 'code,description,enabled,updated_by,updated_at',
    order: 'code.asc',
  });
}

export async function updateFeatureFlag(ctx: DbContext,
  code: string,
  enabled: boolean,
): Promise<ServiceFeatureFlagRow> {
  const rows = await privilegedDb(ctx).patch<ServiceFeatureFlagRow>(
    'service_feature_flags',
    { code: `eq.${code}` },
    { enabled, updated_by: ctx.actorId },
  );
  if (!rows[0]) throw new ApiError('not_found');
  return rows[0];
}

export async function listAllComponents(ctx: DbContext): Promise<ServiceComponentRow[]> {
  return privilegedDb(ctx).select<ServiceComponentRow>('service_components', {
    select: 'code,name,status,observed_at',
    order: 'code.asc',
  });
}

export async function updateComponentStatus(ctx: DbContext,
  code: string,
  status: ServiceComponentRow['status'],
): Promise<ServiceComponentRow> {
  const rows = await privilegedDb(ctx).patch<ServiceComponentRow>(
    'service_components',
    { code: `eq.${code}` },
    { status, observed_at: new Date().toISOString() },
  );
  if (!rows[0]) throw new ApiError('not_found');
  return rows[0];
}

export async function listAdminIncidents(ctx: DbContext,
  limit: number,
): Promise<{ incidents: ServiceIncidentRow[]; updates: ServiceIncidentUpdateRow[] }> {
  const incidents = await privilegedDb(ctx).select<ServiceIncidentRow>('service_incidents', {
    select: 'id,component_code,title,severity,status,public_visible,opened_at,resolved_at',
    order: 'opened_at.desc',
    limit: String(limit),
  });
  if (incidents.length === 0) return { incidents: [], updates: [] };
  const updates = await privilegedDb(ctx).select<ServiceIncidentUpdateRow>('service_incident_updates', {
    select: 'id,incident_id,body,public_visible,created_at',
    incident_id: inList(incidents.map((item) => item.id)),
    order: 'created_at.asc',
  });
  return { incidents, updates };
}

export async function createIncident(ctx: DbContext,
  input: {
    componentCode: string;
    title: string;
    severity: ServiceIncidentRow['severity'];
    publicVisible: boolean;
    initialMessage?: string | undefined;
  },
): Promise<{ incident: ServiceIncidentRow; updates: ServiceIncidentUpdateRow[] }> {
  const rows = await privilegedDb(ctx).insert<ServiceIncidentRow>('service_incidents', {
    component_code: input.componentCode,
    title: input.title,
    severity: input.severity,
    status: 'investigating',
    public_visible: input.publicVisible,
    opened_by: ctx.actorId,
  });
  const incident = rows[0];
  if (!incident) throw new ApiError('upstream_unavailable', { status: 502, cause: new Error('service_incidents insert empty') });

  const updates: ServiceIncidentUpdateRow[] = [];
  if (input.initialMessage) {
    const updateRows = await privilegedDb(ctx).insert<ServiceIncidentUpdateRow>('service_incident_updates', {
      incident_id: incident.id,
      author_id: ctx.actorId,
      body: input.initialMessage,
      public_visible: input.publicVisible,
    });
    if (updateRows[0]) updates.push(updateRows[0]);
  }
  return { incident, updates };
}

export async function updateIncident(ctx: DbContext,
  incidentId: string,
  patch: {
    status?: ServiceIncidentRow['status'] | undefined;
    severity?: ServiceIncidentRow['severity'] | undefined;
    publicVisible?: boolean | undefined;
    title?: string | undefined;
  },
): Promise<{ incident: ServiceIncidentRow; updates: ServiceIncidentUpdateRow[] }> {
  const body: Record<string, unknown> = {};
  if (patch.status !== undefined) {
    body['status'] = patch.status;
    body['resolved_at'] = patch.status === 'resolved' ? new Date().toISOString() : null;
  }
  if (patch.severity !== undefined) body['severity'] = patch.severity;
  if (patch.publicVisible !== undefined) body['public_visible'] = patch.publicVisible;
  if (patch.title !== undefined) body['title'] = patch.title;

  const rows = await privilegedDb(ctx).patch<ServiceIncidentRow>(
    'service_incidents',
    { id: `eq.${incidentId}` },
    body,
  );
  const incident = rows[0];
  if (!incident) throw new ApiError('not_found');

  const updates = await privilegedDb(ctx).select<ServiceIncidentUpdateRow>('service_incident_updates', {
    select: 'id,incident_id,body,public_visible,created_at',
    incident_id: `eq.${incident.id}`,
    order: 'created_at.asc',
  });
  return { incident, updates };
}

export async function addIncidentUpdate(ctx: DbContext,
  incidentId: string,
  input: { body: string; publicVisible: boolean },
): Promise<ServiceIncidentUpdateRow> {
  const existing = await privilegedDb(ctx).select<{ id: string }>('service_incidents', {
    select: 'id',
    id: `eq.${incidentId}`,
    limit: '1',
  });
  if (!existing[0]) throw new ApiError('not_found');

  const rows = await privilegedDb(ctx).insert<ServiceIncidentUpdateRow>('service_incident_updates', {
    incident_id: incidentId,
    author_id: ctx.actorId,
    body: input.body,
    public_visible: input.publicVisible,
  });
  if (!rows[0]) throw new ApiError('upstream_unavailable', { status: 502, cause: new Error('incident update insert empty') });
  return rows[0];
}

export async function listAdminAnnouncements(ctx: DbContext, limit: number): Promise<ServiceAnnouncementRow[]> {
  return privilegedDb(ctx).select<ServiceAnnouncementRow>('service_announcements', {
    select: 'id,title,body,audience,kind,status,starts_at,ends_at,updated_by,updated_at',
    order: 'updated_at.desc',
    limit: String(limit),
  });
}

export async function createServiceAnnouncement(ctx: DbContext,
  input: {
    title: string;
    body: string;
    audience: ServiceAnnouncementRow['audience'];
    kind: ServiceAnnouncementRow['kind'];
    status: ServiceAnnouncementRow['status'];
    startsAt?: string | undefined;
    endsAt?: string | null | undefined;
  },
): Promise<ServiceAnnouncementRow> {
  const rows = await privilegedDb(ctx).insert<ServiceAnnouncementRow>('service_announcements', {
    title: input.title,
    body: input.body,
    audience: input.audience,
    kind: input.kind,
    status: input.status,
    starts_at: input.startsAt ?? new Date().toISOString(),
    ends_at: input.endsAt ?? null,
    updated_by: ctx.actorId,
  });
  if (!rows[0]) throw new ApiError('upstream_unavailable', { status: 502, cause: new Error('announcement insert empty') });
  return rows[0];
}

export async function updateServiceAnnouncement(ctx: DbContext,
  announcementId: string,
  patch: {
    title?: string | undefined;
    body?: string | undefined;
    audience?: ServiceAnnouncementRow['audience'] | undefined;
    kind?: ServiceAnnouncementRow['kind'] | undefined;
    status?: ServiceAnnouncementRow['status'] | undefined;
    endsAt?: string | null | undefined;
  },
): Promise<ServiceAnnouncementRow> {
  const body: Record<string, unknown> = { updated_by: ctx.actorId };
  if (patch.title !== undefined) body['title'] = patch.title;
  if (patch.body !== undefined) body['body'] = patch.body;
  if (patch.audience !== undefined) body['audience'] = patch.audience;
  if (patch.kind !== undefined) body['kind'] = patch.kind;
  if (patch.status !== undefined) body['status'] = patch.status;
  if (patch.endsAt !== undefined) body['ends_at'] = patch.endsAt;

  const rows = await privilegedDb(ctx).patch<ServiceAnnouncementRow>(
    'service_announcements',
    { id: `eq.${announcementId}` },
    body,
  );
  if (!rows[0]) throw new ApiError('not_found');
  return rows[0];
}

// The private classroom has few accounts; role filters read at most this many role rows.
const ROLE_FILTER_MAX = 1000;

export async function searchUsersMinimal(ctx: DbContext,
  input: { q?: string | undefined; limit: number; role?: 'student' | 'teacher' | 'admin' | 'none' | undefined; offset?: number | undefined },
): Promise<{ profiles: ProfileMinimalRow[]; rolesByUserId: Map<string, string[]> }> {
  const query: Record<string, string> = {
    select: 'id,display_name,locale,created_at',
    order: 'created_at.desc,id.desc',
    limit: String(input.limit),
  };
  if (input.offset) query['offset'] = String(input.offset);
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const trimmed = input.q?.trim() ?? '';
  const exactId = uuidPattern.test(trimmed);
  if (exactId) {
    query['id'] = `eq.${trimmed.toLowerCase()}`;
  } else {
    if (trimmed) query['display_name'] = `ilike.*${trimmed.replaceAll('*', '')}*`;
    if (input.role) {
      const roleQuery: Record<string, string> = { select: 'user_id', limit: String(ROLE_FILTER_MAX) };
      if (input.role !== 'none') roleQuery['role'] = `eq.${input.role}`;
      const ids = [...new Set((await privilegedDb(ctx).select<{ user_id: string }>('user_roles', roleQuery)).map((row) => row.user_id))];
      if (input.role !== 'none') {
        if (ids.length === 0) return { profiles: [], rolesByUserId: new Map() };
        query['id'] = inList(ids);
      } else if (ids.length > 0) {
        query['id'] = `not.${inList(ids)}`;
      }
    }
  }
  const profiles = await privilegedDb(ctx).select<ProfileMinimalRow>('profiles', query);
  const rolesByUserId = new Map<string, string[]>();
  if (profiles.length > 0) {
    const roleRows = await privilegedDb(ctx).select<{ user_id: string; role: string }>('user_roles', {
      select: 'user_id,role',
      user_id: inList(profiles.map((p) => p.id)),
    });
    for (const row of roleRows) {
      const list = rolesByUserId.get(row.user_id) ?? [];
      list.push(row.role);
      rolesByUserId.set(row.user_id, list);
    }
  }
  return { profiles, rolesByUserId };
}

export interface AuthUserState { suspended: boolean; emailConfirmed: boolean; lastSignInAt: string | null }

/**
 * Sign-in state of the listed accounts from Supabase Auth, in one admin request. Only the ban, email
 * confirmation and last sign-in times leave this function: emails and other Auth fields are dropped here.
 * Returns null when Auth cannot be read, so the list still loads without these fields.
 */
export async function getAuthUserStates(ctx: DbContext, userIds: string[], now = Date.now()): Promise<Map<string, AuthUserState> | null> {
  if (userIds.length === 0) return new Map();
  let result: { users?: Array<{ id?: unknown; banned_until?: unknown; email_confirmed_at?: unknown; last_sign_in_at?: unknown }> };
  try {
    result = await privilegedDb(ctx).authAdmin('GET', `/auth/v1/admin/users?page=1&per_page=${ROLE_FILTER_MAX}`);
  } catch {
    return null;
  }
  const wanted = new Set(userIds);
  const states = new Map<string, AuthUserState>();
  for (const user of result?.users ?? []) {
    if (typeof user.id !== 'string' || !wanted.has(user.id)) continue;
    const bannedUntil = typeof user.banned_until === 'string' ? Date.parse(user.banned_until) : NaN;
    const last = typeof user.last_sign_in_at === 'string' && !Number.isNaN(Date.parse(user.last_sign_in_at)) ? new Date(user.last_sign_in_at).toISOString() : null;
    states.set(user.id, {
      suspended: Number.isFinite(bannedUntil) && bannedUntil > now,
      emailConfirmed: typeof user.email_confirmed_at === 'string' && user.email_confirmed_at.length > 0,
      lastSignInAt: last,
    });
  }
  return states;
}

export async function getUserRoles(ctx: DbContext, userId: string): Promise<string[]> {
  const rows = await privilegedDb(ctx).select<{ role: string }>('user_roles', {
    select: 'role',
    user_id: `eq.${userId}`,
  });
  return rows.map((r) => r.role);
}

export async function setUserSuspension(ctx: DbContext, userId: string, suspend: boolean): Promise<void> {
  await privilegedDb(ctx).authAdmin('PUT', `/auth/v1/admin/users/${userId}`, {
    ban_duration: suspend ? '876000h' : 'none',
  });
}

export async function listAdminSupportTickets(ctx: DbContext,
  filter: { status?: SupportTicketRow['status'] | undefined; limit: number },
): Promise<(SupportTicketRow & { customer_message_count: number })[]> {
  const query: Record<string, string> = {
    select: 'id,requester_id,category,subject,status,priority,assigned_admin_id,created_at,updated_at,resolved_at,closed_at',
    order: 'priority.desc,updated_at.desc',
    limit: String(filter.limit),
  };
  if (filter.status) query['status'] = `eq.${filter.status}`;
  const tickets = await privilegedDb(ctx).select<SupportTicketRow>('support_tickets', query);
  if (tickets.length === 0) return [];

  const customerMsgs = await privilegedDb(ctx).select<{ ticket_id: string }>('support_messages', {
    select: 'ticket_id',
    ticket_id: inList(tickets.map((t) => t.id)),
    visibility: 'eq.customer',
  });
  const countMap = new Map<string, number>();
  for (const m of customerMsgs) {
    countMap.set(m.ticket_id, (countMap.get(m.ticket_id) ?? 0) + 1);
  }
  return tickets.map((t) => ({
    ...t,
    customer_message_count: countMap.get(t.id) ?? 0,
  }));
}

export async function getAdminSupportTicket(ctx: DbContext,
  ticketId: string,
): Promise<{ ticket: SupportTicketRow & { customer_message_count: number }; messages: SupportMessageRow[] } | null> {
  const tickets = await privilegedDb(ctx).select<SupportTicketRow>('support_tickets', {
    select: 'id,requester_id,category,subject,status,priority,assigned_admin_id,created_at,updated_at,resolved_at,closed_at',
    id: `eq.${ticketId}`,
    limit: '1',
  });
  const ticket = tickets[0];
  if (!ticket) return null;

  const messages = await privilegedDb(ctx).select<SupportMessageRow>('support_messages', {
    select: 'id,ticket_id,sender_kind,visibility,body,created_at',
    ticket_id: `eq.${ticket.id}`,
    order: 'created_at.asc',
  });
  const customerCount = messages.filter((m) => m.visibility === 'customer').length;
  return { ticket: { ...ticket, customer_message_count: customerCount }, messages };
}

export async function updateAdminSupportTicket(ctx: DbContext,
  ticketId: string,
  patch: {
    status?: SupportTicketRow['status'] | undefined;
    assignToMe?: boolean | undefined;
    unassign?: boolean | undefined;
  },
): Promise<SupportTicketRow> {
  const body: Record<string, unknown> = {};
  if (patch.status !== undefined) body['status'] = patch.status;
  if (patch.assignToMe) body['assigned_admin_id'] = ctx.actorId;
  else if (patch.unassign) body['assigned_admin_id'] = null;

  const rows = await privilegedDb(ctx).patch<SupportTicketRow>(
    'support_tickets',
    { id: `eq.${ticketId}` },
    body,
  );
  if (!rows[0]) throw new ApiError('not_found');
  return rows[0];
}

export async function addAdminSupportMessage(ctx: DbContext,
  ticketId: string,
  input: { requestId: string; body: string; visibility: 'customer' | 'internal' },
): Promise<SupportMessageRow> {
  const rows = await privilegedDb(ctx).insert<SupportMessageRow>('support_messages', {
    ticket_id: ticketId,
    request_id: input.requestId,
    sender_kind: 'admin',
    sender_user_id: ctx.actorId,
    visibility: input.visibility,
    body: input.body,
  });
  if (!rows[0]) throw new ApiError('upstream_unavailable', { status: 502, cause: new Error('support_messages insert empty') });
  return rows[0];
}

export async function listPrivacyRequests(ctx: DbContext,
  filter: { status?: PrivacyRequestRow['status'] | undefined; limit: number },
): Promise<PrivacyRequestRow[]> {
  const query: Record<string, string> = {
    select: 'id,subject_user_id,request_id,kind,status,verified_by,verified_at,resolved_by,resolved_at,resolution_code,created_at,updated_at',
    order: 'created_at.desc',
    limit: String(filter.limit),
  };
  if (filter.status) query['status'] = `eq.${filter.status}`;
  return privilegedDb(ctx).select<PrivacyRequestRow>('privacy_requests', query);
}

export async function updatePrivacyRequest(ctx: DbContext,
  requestId: string,
  patch: {
    status: 'verified' | 'processing' | 'completed' | 'denied' | 'withdrawn';
    resolutionCode?: PrivacyRequestRow['resolution_code'] | undefined;
  },
): Promise<PrivacyRequestRow> {
  const body: Record<string, unknown> = { status: patch.status };
  if (patch.status === 'verified') {
    body['verified_by'] = ctx.actorId;
  }
  if (patch.status === 'completed' || patch.status === 'denied' || patch.status === 'withdrawn') {
    body['resolved_by'] = ctx.actorId;
    body['resolution_code'] = patch.resolutionCode ?? (patch.status === 'withdrawn' ? 'request_withdrawn' : null);
  }
  const rows = await privilegedDb(ctx).patch<PrivacyRequestRow>(
    'privacy_requests',
    { id: `eq.${requestId}` },
    body,
  );
  if (!rows[0]) throw new ApiError('not_found');
  return rows[0];
}

export async function readUsageInputsForCollection(ctx: SystemDbContext | DbContext): Promise<{
  storageBytes: number;
  profilesCount: number;
  workspacesCount: number;
  publicationsCount: number;
  dailyEmailCount: number;
  firstAdminUserId: string | null;
}> {
  const now = new Date();
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0)).toISOString();

  const [storageRows, profileRows, workspaceRows, pubRows, emailRows, adminRows] = await Promise.all([
    privilegedDb(ctx).select<{ size_bytes: number }>('storage_objects', {
      select: 'size_bytes',
      status: 'eq.ready',
      limit: '1000',
    }),
    privilegedDb(ctx).select<{ id: string }>('profiles', { select: 'id', limit: '1000' }),
    privilegedDb(ctx).select<{ id: string }>('workspaces', { select: 'id', deleted_at: 'is.null', limit: '1000' }),
    privilegedDb(ctx).select<{ id: string }>('publications', { select: 'id', status: 'eq.published', limit: '1000' }),
    privilegedDb(ctx).select<{ id: string }>('email_deliveries', {
      select: 'id',
      created_at: `gte.${dayStart}`,
      limit: '1000',
    }),
    privilegedDb(ctx).select<{ user_id: string }>('user_roles', {
      select: 'user_id',
      role: 'eq.admin',
      limit: '1',
    }),
  ]);

  return {
    storageBytes: storageRows.reduce((sum, r) => sum + Number(r.size_bytes || 0), 0),
    profilesCount: profileRows.length,
    workspacesCount: workspaceRows.length,
    publicationsCount: pubRows.length,
    dailyEmailCount: emailRows.length,
    firstAdminUserId: adminRows[0]?.user_id ?? null,
  };
}

export async function upsertUsageSample(ctx: SystemDbContext | DbContext,
  sample: {
    componentCode: string;
    metric: string;
    unit: string;
    periodStart: string;
    periodEnd: string;
    amount: number;
    source: 'provider' | 'estimate' | 'internal';
    collectedAt: string;
  },
): Promise<void> {
  await privilegedDb(ctx).insert(
    'service_usage_samples',
    {
      component_code: sample.componentCode,
      metric: sample.metric,
      unit: sample.unit,
      period_start: sample.periodStart,
      period_end: sample.periodEnd,
      amount: sample.amount,
      source: sample.source,
      collected_at: sample.collectedAt,
    },
    {
      returnRepresentation: false,
      upsertOnConflict: 'component_code,metric,unit,period_start,period_end,source',
    },
  );
}

export async function listUsageBudgets(ctx: SystemDbContext | DbContext): Promise<ServiceBudgetStatusRow[]> {
  return privilegedDb(ctx).select<ServiceBudgetStatusRow>('service_budget_status', {
    select: 'id,component_code,metric,unit,period_start,period_end,source,limit_amount,warning_percent,observed_amount,collected_at,budget_status',
    limit: '100',
  });
}

export async function enqueueOperatorBudgetAlert(ctx: SystemDbContext | DbContext,
  input: { recipientUserId: string; requestId: string; relatedEntityId: string },
): Promise<void> {
  await privilegedDb(ctx).insert(
    'email_deliveries',
    {
      recipient_user_id: input.recipientUserId,
      template_code: 'ops_budget_alert',
      request_id: input.requestId,
      related_entity_id: input.relatedEntityId,
      provider: 'resend',
      status: 'queued',
    },
    { returnRepresentation: false, upsertOnConflict: 'request_id' },
  );
}
