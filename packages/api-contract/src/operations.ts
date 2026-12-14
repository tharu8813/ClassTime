import { z } from 'zod';
import { Timestamp, Uuid } from './common.ts';

// --- Service Status & Announcements (Public & Admin) ---

export const ServiceComponentStatus = z.enum(['unknown', 'operational', 'degraded', 'outage', 'maintenance']);
export type ServiceComponentStatus = z.infer<typeof ServiceComponentStatus>;

export const ServiceComponent = z.object({
  code: z.string(),
  name: z.string(),
  status: ServiceComponentStatus,
  observedAt: Timestamp.nullable(),
});
export type ServiceComponent = z.infer<typeof ServiceComponent>;

export const ServiceIncidentSeverity = z.enum(['minor', 'major', 'critical']);
export type ServiceIncidentSeverity = z.infer<typeof ServiceIncidentSeverity>;

export const ServiceIncidentStatus = z.enum(['investigating', 'identified', 'monitoring', 'resolved']);
export type ServiceIncidentStatus = z.infer<typeof ServiceIncidentStatus>;

export const ServiceIncidentUpdate = z.object({
  id: Uuid,
  incidentId: Uuid,
  body: z.string(),
  publicVisible: z.boolean(),
  createdAt: Timestamp,
});
export type ServiceIncidentUpdate = z.infer<typeof ServiceIncidentUpdate>;

export const ServiceIncident = z.object({
  id: Uuid,
  componentCode: z.string(),
  title: z.string(),
  severity: ServiceIncidentSeverity,
  status: ServiceIncidentStatus,
  publicVisible: z.boolean(),
  openedAt: Timestamp,
  resolvedAt: Timestamp.nullable(),
  updates: z.array(ServiceIncidentUpdate),
});
export type ServiceIncident = z.infer<typeof ServiceIncident>;

export const ServiceAnnouncementAudience = z.enum(['all', 'student', 'teacher', 'institution']);
export type ServiceAnnouncementAudience = z.infer<typeof ServiceAnnouncementAudience>;

export const ServiceAnnouncementKind = z.enum(['general', 'release', 'maintenance', 'security']);
export type ServiceAnnouncementKind = z.infer<typeof ServiceAnnouncementKind>;

export const ServiceAnnouncementStatus = z.enum(['draft', 'published', 'withdrawn']);
export type ServiceAnnouncementStatus = z.infer<typeof ServiceAnnouncementStatus>;

export const ServiceAnnouncement = z.object({
  id: Uuid,
  title: z.string(),
  body: z.string(),
  audience: ServiceAnnouncementAudience,
  kind: ServiceAnnouncementKind,
  status: ServiceAnnouncementStatus,
  startsAt: Timestamp,
  endsAt: Timestamp.nullable(),
  updatedAt: Timestamp,
});
export type ServiceAnnouncement = z.infer<typeof ServiceAnnouncement>;

export const ServiceStatusResponse = z.object({
  overallStatus: z.enum(['operational', 'degraded', 'outage', 'maintenance']),
  maintenanceMode: z.boolean(),
  components: z.array(ServiceComponent),
  incidents: z.array(ServiceIncident),
  announcements: z.array(ServiceAnnouncement),
});
export type ServiceStatusResponse = z.infer<typeof ServiceStatusResponse>;

// --- Customer Support Tickets (User & Admin) ---

export const SupportTicketCategory = z.enum(['question', 'bug', 'feature', 'billing', 'account', 'security', 'other']);
export type SupportTicketCategory = z.infer<typeof SupportTicketCategory>;

export const SupportTicketStatus = z.enum(['open', 'in_progress', 'waiting_user', 'resolved', 'closed']);
export type SupportTicketStatus = z.infer<typeof SupportTicketStatus>;

export const SupportMessageVisibility = z.enum(['customer', 'internal']);
export type SupportMessageVisibility = z.infer<typeof SupportMessageVisibility>;

export const SupportMessageSenderKind = z.enum(['requester', 'admin', 'ai', 'system']);
export type SupportMessageSenderKind = z.infer<typeof SupportMessageSenderKind>;

export const SupportTicketCreate = z.strictObject({
  category: SupportTicketCategory,
  subject: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(20000),
});
export type SupportTicketCreate = z.infer<typeof SupportTicketCreate>;

export const SupportTicketSummary = z.object({
  id: Uuid,
  category: SupportTicketCategory,
  subject: z.string(),
  status: SupportTicketStatus,
  priority: z.int().min(0).max(2),
  createdAt: Timestamp,
  updatedAt: Timestamp,
  resolvedAt: Timestamp.nullable(),
  closedAt: Timestamp.nullable(),
});
export type SupportTicketSummary = z.infer<typeof SupportTicketSummary>;

export const SupportMessageCreate = z.strictObject({
  body: z.string().trim().min(1).max(20000),
});
export type SupportMessageCreate = z.infer<typeof SupportMessageCreate>;

export const SupportMessage = z.object({
  id: Uuid,
  ticketId: Uuid,
  senderKind: SupportMessageSenderKind,
  visibility: SupportMessageVisibility,
  body: z.string(),
  createdAt: Timestamp,
});
export type SupportMessage = z.infer<typeof SupportMessage>;

export const SupportTicketDetail = z.object({
  ticket: SupportTicketSummary,
  messages: z.array(SupportMessage),
});
export type SupportTicketDetail = z.infer<typeof SupportTicketDetail>;

// --- Admin Operations & Monitoring ---

export const AdminFeatureFlagCode = z.enum([
  'maintenance_mode',
  'ai_support',
  'email_dispatch',
  'payment_checkout',
  'automatic_storage_cleanup',
  'free_launch_mode',
]);
export type AdminFeatureFlagCode = z.infer<typeof AdminFeatureFlagCode>;

export const AdminFeatureFlag = z.object({
  code: z.string(),
  description: z.string(),
  enabled: z.boolean(),
  updatedAt: Timestamp,
});
export type AdminFeatureFlag = z.infer<typeof AdminFeatureFlag>;

export const AdminFeatureFlagPatch = z.strictObject({
  enabled: z.boolean(),
});
export type AdminFeatureFlagPatch = z.infer<typeof AdminFeatureFlagPatch>;

export const AdminComponentPatch = z.strictObject({
  status: ServiceComponentStatus,
});
export type AdminComponentPatch = z.infer<typeof AdminComponentPatch>;

export const AdminIncidentCreate = z.strictObject({
  componentCode: z.string().trim().min(1).max(64),
  title: z.string().trim().min(1).max(200),
  severity: ServiceIncidentSeverity,
  publicVisible: z.boolean().default(true),
  initialMessage: z.string().trim().min(1).max(10000).optional(),
});
export type AdminIncidentCreate = z.infer<typeof AdminIncidentCreate>;

export const AdminIncidentPatch = z.strictObject({
  status: ServiceIncidentStatus.optional(),
  severity: ServiceIncidentSeverity.optional(),
  publicVisible: z.boolean().optional(),
  title: z.string().trim().min(1).max(200).optional(),
});
export type AdminIncidentPatch = z.infer<typeof AdminIncidentPatch>;

export const AdminIncidentUpdateCreate = z.strictObject({
  body: z.string().trim().min(1).max(10000),
  publicVisible: z.boolean().default(true),
});
export type AdminIncidentUpdateCreate = z.infer<typeof AdminIncidentUpdateCreate>;

export const AdminAnnouncementCreate = z.strictObject({
  title: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(30000),
  audience: ServiceAnnouncementAudience.default('all'),
  kind: ServiceAnnouncementKind,
  status: ServiceAnnouncementStatus.default('published'),
  startsAt: Timestamp.optional(),
  endsAt: Timestamp.nullable().optional(),
});
export type AdminAnnouncementCreate = z.infer<typeof AdminAnnouncementCreate>;

export const AdminAnnouncementPatch = z.strictObject({
  title: z.string().trim().min(1).max(200).optional(),
  body: z.string().trim().min(1).max(30000).optional(),
  audience: ServiceAnnouncementAudience.optional(),
  kind: ServiceAnnouncementKind.optional(),
  status: ServiceAnnouncementStatus.optional(),
  endsAt: Timestamp.nullable().optional(),
});
export type AdminAnnouncementPatch = z.infer<typeof AdminAnnouncementPatch>;

export const AdminSupportTicketItem = SupportTicketSummary.extend({
  requesterId: Uuid,
  assignedAdminId: Uuid.nullable(),
  customerMessageCount: z.int().min(0),
});
export type AdminSupportTicketItem = z.infer<typeof AdminSupportTicketItem>;

export const AdminSupportTicketDetail = z.object({
  ticket: AdminSupportTicketItem,
  messages: z.array(SupportMessage),
});
export type AdminSupportTicketDetail = z.infer<typeof AdminSupportTicketDetail>;

export const AdminSupportTicketPatch = z.strictObject({
  status: SupportTicketStatus.optional(),
  assignToMe: z.boolean().optional(),
  unassign: z.boolean().optional(),
});
export type AdminSupportTicketPatch = z.infer<typeof AdminSupportTicketPatch>;

export const AdminSupportMessageCreate = z.strictObject({
  body: z.string().trim().min(1).max(20000),
  visibility: SupportMessageVisibility.default('customer'),
});
export type AdminSupportMessageCreate = z.infer<typeof AdminSupportMessageCreate>;

export const AdminUserSummary = z.object({
  id: Uuid,
  displayName: z.string(),
  locale: z.string(),
  roles: z.array(z.string()),
  createdAt: Timestamp,
  // Sign-in state from Supabase Auth. Absent when the Auth admin lookup was unavailable.
  suspended: z.boolean().optional(),
  emailConfirmed: z.boolean().optional(),
  lastSignInAt: Timestamp.nullable().optional(),
});
export const AdminUserRoleFilter = z.enum(['student', 'teacher', 'admin', 'none']);
export type AdminUserRoleFilter = z.infer<typeof AdminUserRoleFilter>;
export type AdminUserSummary = z.infer<typeof AdminUserSummary>;

export const AdminUserRestrictionRequest = z.strictObject({
  reason: z.string().trim().min(1).max(500).optional(),
});
export type AdminUserRestrictionRequest = z.infer<typeof AdminUserRestrictionRequest>;

export const AdminUserRestrictionResult = z.object({
  userId: Uuid,
  suspended: z.boolean(),
  updatedAt: Timestamp,
});
export type AdminUserRestrictionResult = z.infer<typeof AdminUserRestrictionResult>;

export const AdminPrivacyRequestKind = z.enum(['access', 'correction', 'deletion', 'restriction', 'withdrawal']);
export type AdminPrivacyRequestKind = z.infer<typeof AdminPrivacyRequestKind>;

export const AdminPrivacyRequestStatus = z.enum([
  'received',
  'verified',
  'processing',
  'completed',
  'denied',
  'withdrawn',
]);
export type AdminPrivacyRequestStatus = z.infer<typeof AdminPrivacyRequestStatus>;

export const AdminPrivacyResolutionCode = z.enum([
  'fulfilled',
  'identity_unverified',
  'legal_retention',
  'out_of_scope',
  'request_withdrawn',
  'partially_fulfilled',
]);
export type AdminPrivacyResolutionCode = z.infer<typeof AdminPrivacyResolutionCode>;

export const AdminPrivacyRequest = z.object({
  id: Uuid,
  subjectUserId: Uuid,
  kind: AdminPrivacyRequestKind,
  status: AdminPrivacyRequestStatus,
  verifiedBy: Uuid.nullable(),
  verifiedAt: Timestamp.nullable(),
  resolvedBy: Uuid.nullable(),
  resolvedAt: Timestamp.nullable(),
  resolutionCode: AdminPrivacyResolutionCode.nullable(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type AdminPrivacyRequest = z.infer<typeof AdminPrivacyRequest>;

export const AdminPrivacyRequestPatch = z.strictObject({
  status: z.enum(['verified', 'processing', 'completed', 'denied', 'withdrawn']),
  resolutionCode: AdminPrivacyResolutionCode.optional(),
});
export type AdminPrivacyRequestPatch = z.infer<typeof AdminPrivacyRequestPatch>;

export const AdminAuditLogItem = z.object({
  id: z.int(),
  actorUserId: Uuid.nullable(),
  actorKind: z.enum(['user', 'admin', 'system']),
  action: z.string(),
  targetType: z.string(),
  targetId: Uuid.nullable(),
  result: z.enum(['success', 'denied', 'failure']),
  requestId: Uuid.nullable(),
  details: z.record(z.string(), z.unknown()),
  createdAt: Timestamp,
});
export type AdminAuditLogItem = z.infer<typeof AdminAuditLogItem>;

export const AdminBudgetStatusItem = z.object({
  id: Uuid,
  componentCode: z.string(),
  metric: z.string(),
  unit: z.string(),
  limitAmount: z.number(),
  warningPercent: z.int(),
  observedAmount: z.number().nullable(),
  budgetStatus: z.enum(['no_data', 'normal', 'warning', 'exceeded']),
  collectedAt: Timestamp.nullable(),
});
export type AdminBudgetStatusItem = z.infer<typeof AdminBudgetStatusItem>;

export const AdminOperationsQueueSummary = z.object({
  supportPending: z.int(),
  supportWaitingUser: z.int(),
  emailPending: z.int(),
  emailStaleSends: z.int(),
  staleJobs: z.int(),
  activeIncidents: z.int(),
  budgetAlerts: z.int(),
});
export type AdminOperationsQueueSummary = z.infer<typeof AdminOperationsQueueSummary>;

export const AdminAbuseIndicator = z.object({
  code: z.string(),
  severity: z.enum(['info', 'warning', 'critical']),
  count: z.int(),
  message: z.string(),
});
export type AdminAbuseIndicator = z.infer<typeof AdminAbuseIndicator>;

export const AdminOverview = z.object({
  metrics: z.object({
    registeredUsers: z.int(),
    recentActiveUsers: z.int(),
    publishedWorkspaces: z.int(),
    totalStorageBytes: z.number(),
  }),
  queues: AdminOperationsQueueSummary,
  components: z.array(ServiceComponent),
  budgets: z.array(AdminBudgetStatusItem),
  abuseIndicators: z.array(AdminAbuseIndicator),
});
export type AdminOverview = z.infer<typeof AdminOverview>;

export const AdminUsageCollectResult = z.object({
  collectedAt: Timestamp,
  samplesWritten: z.int(),
  alertsQueued: z.int(),
  storageBytes: z.number(),
  dailyEmails: z.int(),
});
export type AdminUsageCollectResult = z.infer<typeof AdminUsageCollectResult>;

export const AdminErrorLogItem = z.object({
  source: z.enum(['automation_run', 'email_delivery', 'audit_log']),
  id: z.string(),
  code: z.string(),
  summary: z.string(),
  occurredAt: Timestamp,
});
export type AdminErrorLogItem = z.infer<typeof AdminErrorLogItem>;
