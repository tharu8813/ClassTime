import { Hono, type Context } from 'hono';
import { z } from 'zod';
import {
  AdminAnnouncementCreate,
  AdminAnnouncementPatch,
  AdminComponentPatch,
  AdminFeatureFlagCode,
  AdminFeatureFlagPatch,
  AdminIncidentCreate,
  AdminIncidentPatch,
  AdminIncidentUpdateCreate,
  AdminPrivacyRequestPatch,
  AdminPrivacyRequestStatus,
  AdminSupportMessageCreate,
  AdminSupportTicketPatch,
  AdminUserRestrictionRequest,
  SupportTicketStatus,
  AdminUserRoleFilter,
} from '../../../../packages/api-contract/src/index.ts';
import type { AppEnv } from '../context.ts';
import { dbContext } from '../db/context.ts';
import { hasReviewAdminProof } from '../db/admin-email-challenge.ts';
import { ApiError } from '../errors.ts';
import { readJsonBody } from '../http/body.ts';
import { decodeCursor, encodeCursor, parsePageLimit, parseUuidParam } from '../http/headers.ts';
import { requireAuth } from '../middleware/auth.ts';
import { userRateLimit } from '../middleware/rate-limit.ts';
import {
  assertServiceAdmin,
  createAdminAnnouncement,
  createAdminIncident,
  createAdminIncidentUpdate,
  getAdminAnnouncements,
  getAdminAuditLogs,
  getAdminComponents,
  getAdminErrorLogs,
  getAdminFeatureFlags,
  getAdminIncidents,
  getAdminOverview,
  getAdminPrivacyRequests,
  getAdminSupportTicketDetail,
  getAdminSupportTickets,
  getAdminUsers,
  patchAdminAnnouncement,
  patchAdminIncident,
  patchAdminPrivacyRequest,
  patchAdminSupportTicket,
  postAdminSupportMessage,
  restrictAdminUser,
  setAdminComponentStatus,
  setAdminFeatureFlag,
} from '../services/admin.ts';
import { parseIdempotencyKey } from '../services/idempotency.ts';
import { collectDailyUsageMetrics } from '../services/usage.ts';
import { waitUntilFor } from '../services/wait-until.ts';

/**
 * Minimal service operator routes (`/v1/admin/*`).
 * Strictly requires global `user_roles.role = 'admin'` and live session.
 * Never exposes student source code, submission bodies, or grades.
 */
const AuditCursor = z.strictObject({ id: z.number().int().positive() });

/** The existing singleton path remains the default. Only a disposable review
 * app explicitly chooses the additional proof gate. No client toggle.
 */
export function createAdminRoutes(review = false): Hono<AppEnv> {
const adminRoutes = new Hono<AppEnv>();
adminRoutes.use('/v1/admin/*', requireAuth({ liveSession: true }), userRateLimit, async (c, next) => {
  if (review === true) c.header('Cache-Control', 'private, no-store');
  const ctx = dbContext(c);
  await assertServiceAdmin(ctx, waitUntilFor(c));
  if (review === true && !await hasReviewAdminProof(ctx)) {
    throw new ApiError('forbidden', { details: [{ issue: 'admin_email_verification_required' }] });
  }
  return next();
});

adminRoutes.get('/v1/admin/overview', async (c) => {
  const data = await getAdminOverview(dbContext(c));
  return c.json({ data }, 200);
});

adminRoutes.get('/v1/admin/errors', async (c) => {
  const limit = parsePageLimit(c.req.query('limit'));
  const data = await getAdminErrorLogs(dbContext(c), limit);
  return c.json({ data }, 200);
});

adminRoutes.get('/v1/admin/audit-logs', async (c) => {
  const limit = parsePageLimit(c.req.query('limit'));
  const rawCursor = c.req.query('cursor');
  const cursor = rawCursor ? decodeCursor(rawCursor, AuditCursor) : undefined;
  const rawResult = c.req.query('result');
  const resultParsed = rawResult ? z.enum(['success', 'denied', 'failure']).safeParse(rawResult) : undefined;
  if (resultParsed && !resultParsed.success) throw new ApiError('invalid_request');
  const action = c.req.query('action')?.trim() || undefined;

  const rows = await getAdminAuditLogs(dbContext(c), {
    limit,
    cursorId: cursor?.id,
    result: resultParsed?.data,
    action,
  });
  const hasMore = rows.length > limit;
  const data = hasMore ? rows.slice(0, limit) : rows;
  const last = data[data.length - 1];
  const nextCursor = hasMore && last ? encodeCursor({ id: last.id }) : null;
  return c.json({ data, page: { nextCursor } }, 200);
});

adminRoutes.get('/v1/admin/feature-flags', async (c) => {
  const data = await getAdminFeatureFlags(dbContext(c));
  return c.json({ data }, 200);
});

adminRoutes.patch('/v1/admin/feature-flags/:code', async (c) => {
  const parsedCode = AdminFeatureFlagCode.safeParse(c.req.param('code'));
  if (!parsedCode.success) throw new ApiError('invalid_request');
  const body = await readJsonBody(c, AdminFeatureFlagPatch);
  const data = await setAdminFeatureFlag(dbContext(c), parsedCode.data, body.enabled);
  return c.json({ data }, 200);
});

adminRoutes.get('/v1/admin/components', async (c) => {
  const data = await getAdminComponents(dbContext(c));
  return c.json({ data }, 200);
});

adminRoutes.patch('/v1/admin/components/:code', async (c) => {
  const code = c.req.param('code');
  if (!/^[a-z][a-z0-9_]{1,63}$/.test(code)) throw new ApiError('invalid_request');
  const body = await readJsonBody(c, AdminComponentPatch);
  const data = await setAdminComponentStatus(dbContext(c), code, body.status);
  return c.json({ data }, 200);
});

adminRoutes.get('/v1/admin/incidents', async (c) => {
  const limit = parsePageLimit(c.req.query('limit'));
  const data = await getAdminIncidents(dbContext(c), limit);
  return c.json({ data, page: { nextCursor: null } }, 200);
});

adminRoutes.post('/v1/admin/incidents', async (c) => {
  const body = await readJsonBody(c, AdminIncidentCreate);
  const data = await createAdminIncident(dbContext(c), body);
  return c.json({ data }, 201);
});

adminRoutes.patch('/v1/admin/incidents/:incidentId', async (c) => {
  const incidentId = parseUuidParam(c.req.param('incidentId'), 'incidentId');
  const body = await readJsonBody(c, AdminIncidentPatch);
  const data = await patchAdminIncident(dbContext(c), incidentId, body);
  return c.json({ data }, 200);
});

adminRoutes.post('/v1/admin/incidents/:incidentId/updates', async (c) => {
  const incidentId = parseUuidParam(c.req.param('incidentId'), 'incidentId');
  const body = await readJsonBody(c, AdminIncidentUpdateCreate);
  const data = await createAdminIncidentUpdate(dbContext(c), incidentId, body);
  return c.json({ data }, 201);
});

adminRoutes.get('/v1/admin/announcements', async (c) => {
  const limit = parsePageLimit(c.req.query('limit'));
  const data = await getAdminAnnouncements(dbContext(c), limit);
  return c.json({ data, page: { nextCursor: null } }, 200);
});

adminRoutes.post('/v1/admin/announcements', async (c) => {
  const body = await readJsonBody(c, AdminAnnouncementCreate);
  const data = await createAdminAnnouncement(dbContext(c), body);
  return c.json({ data }, 201);
});

adminRoutes.patch('/v1/admin/announcements/:announcementId', async (c) => {
  const announcementId = parseUuidParam(c.req.param('announcementId'), 'announcementId');
  const body = await readJsonBody(c, AdminAnnouncementPatch);
  const data = await patchAdminAnnouncement(dbContext(c), announcementId, body);
  return c.json({ data }, 200);
});

const AdminUsersCursor = z.object({ offset: z.number().int().min(1).max(100_000) });

adminRoutes.get('/v1/admin/users', async (c) => {
  const limit = parsePageLimit(c.req.query('limit'));
  const q = c.req.query('q')?.trim();
  if (q && q.length > 100) throw new ApiError('invalid_request');
  const rawRole = c.req.query('role');
  const roleParsed = rawRole ? AdminUserRoleFilter.safeParse(rawRole) : undefined;
  if (roleParsed && !roleParsed.success) throw new ApiError('invalid_request', { details: [{ field: 'role', issue: 'invalid_enum' }] });
  const rawCursor = c.req.query('cursor');
  const offset = rawCursor ? decodeCursor(rawCursor, AdminUsersCursor).offset : 0;
  const data = await getAdminUsers(dbContext(c), { q, limit, role: roleParsed?.data, offset });
  const nextCursor = data.length === limit ? encodeCursor({ offset: offset + limit }) : null;
  return c.json({ data, page: { nextCursor } }, 200);
});

async function handleUserRestriction(c: Context<AppEnv>, suspend: boolean) {
  const suffix = suspend ? ':suspend' : ':unsuspend';
  const rawUserId = c.req.path.slice('/v1/admin/users/'.length);
  const userId = parseUuidParam(rawUserId.endsWith(suffix) ? rawUserId.slice(0, -suffix.length) : rawUserId, 'userId');
  const rawBody = await c.req.text();
  if (rawBody.trim().length > 0) {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawBody);
    } catch {
      throw new ApiError('invalid_request');
    }
    const parsed = AdminUserRestrictionRequest.safeParse(parsedJson);
    if (!parsed.success) throw new ApiError('invalid_request');
  }
  const data = await restrictAdminUser(dbContext(c), userId, suspend);
  return c.json({ data }, 200);
}

adminRoutes.post('/v1/admin/users/:userId:suspend', async (c, next) => {
  if (!c.req.path.endsWith(':suspend')) return next();
  return handleUserRestriction(c, true);
});

adminRoutes.post('/v1/admin/users/:userId:unsuspend', async (c, next) => {
  if (!c.req.path.endsWith(':unsuspend')) return next();
  return handleUserRestriction(c, false);
});

adminRoutes.get('/v1/admin/support-tickets', async (c) => {
  const limit = parsePageLimit(c.req.query('limit'));
  const rawStatus = c.req.query('status');
  const statusParsed = rawStatus ? SupportTicketStatus.safeParse(rawStatus) : undefined;
  if (statusParsed && !statusParsed.success) throw new ApiError('invalid_request');
  const data = await getAdminSupportTickets(dbContext(c), {
    status: statusParsed?.data,
    limit,
  });
  return c.json({ data, page: { nextCursor: null } }, 200);
});

adminRoutes.get('/v1/admin/support-tickets/:ticketId', async (c) => {
  const ticketId = parseUuidParam(c.req.param('ticketId'), 'ticketId');
  const data = await getAdminSupportTicketDetail(dbContext(c), ticketId);
  return c.json({ data }, 200);
});

adminRoutes.patch('/v1/admin/support-tickets/:ticketId', async (c) => {
  const ticketId = parseUuidParam(c.req.param('ticketId'), 'ticketId');
  const body = await readJsonBody(c, AdminSupportTicketPatch);
  const data = await patchAdminSupportTicket(dbContext(c), ticketId, body);
  return c.json({ data }, 200);
});

adminRoutes.post('/v1/admin/support-tickets/:ticketId/messages', async (c) => {
  const ticketId = parseUuidParam(c.req.param('ticketId'), 'ticketId');
  const key = parseIdempotencyKey(c.req.header('Idempotency-Key'));
  const body = await readJsonBody(c, AdminSupportMessageCreate);
  const data = await postAdminSupportMessage(dbContext(c), ticketId, {
    requestId: key,
    body: body.body,
    visibility: body.visibility,
  });
  return c.json({ data }, 201);
});

adminRoutes.get('/v1/admin/privacy-requests', async (c) => {
  const limit = parsePageLimit(c.req.query('limit'));
  const rawStatus = c.req.query('status');
  const statusParsed = rawStatus ? AdminPrivacyRequestStatus.safeParse(rawStatus) : undefined;
  if (statusParsed && !statusParsed.success) throw new ApiError('invalid_request');
  const data = await getAdminPrivacyRequests(dbContext(c), {
    status: statusParsed?.data,
    limit,
  });
  return c.json({ data, page: { nextCursor: null } }, 200);
});

adminRoutes.patch('/v1/admin/privacy-requests/:requestId', async (c) => {
  const requestId = parseUuidParam(c.req.param('requestId'), 'requestId');
  const body = await readJsonBody(c, AdminPrivacyRequestPatch);
  const data = await patchAdminPrivacyRequest(dbContext(c), requestId, body);
  return c.json({ data }, 200);
});

adminRoutes.post('/v1/admin/usage:collect', async (c) => {
  const data = await collectDailyUsageMetrics(dbContext(c));
  return c.json({ data }, 200);
});

return adminRoutes;
}
export const adminRoutes = createAdminRoutes();
