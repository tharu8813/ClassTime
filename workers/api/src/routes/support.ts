import { Hono } from 'hono';
import { z } from 'zod';
import {
  SupportMessageCreate,
  SupportTicketCreate,
  SupportTicketStatus,
  Uuid,
} from '../../../../packages/api-contract/src/index.ts';
import type { AppEnv } from '../context.ts';
import { dbContext } from '../db/context.ts';
import {
  addMySupportMessage,
  createSupportTicket,
  getMySupportTicket,
  listMySupportTickets,
} from '../db/support.ts';
import { ApiError } from '../errors.ts';
import { readJsonBody } from '../http/body.ts';
import { CursorTimestamp, decodeCursor, encodeCursor, parsePageLimit, parseUuidParam } from '../http/headers.ts';
import { requireAuth } from '../middleware/auth.ts';
import { userRateLimit } from '../middleware/rate-limit.ts';
import { parseIdempotencyKey, withIdempotency } from '../services/idempotency.ts';
import { toSupportMessage, toSupportTicketDetail, toSupportTicketSummary } from '../services/support.ts';
import { waitUntilFor } from '../services/wait-until.ts';

export const supportRoutes = new Hono<AppEnv>();

const TicketCursor = z.strictObject({ updatedAt: CursorTimestamp, id: Uuid });

/** POST /v1/support/tickets — create support ticket / bug report (authenticated user). */
supportRoutes.post('/v1/support/tickets', requireAuth({ liveSession: true }), userRateLimit, async (c) => {
  const key = parseIdempotencyKey(c.req.header('Idempotency-Key'));
  const body = await readJsonBody(c, SupportTicketCreate);
  const ctx = dbContext(c);

  const { status, data, replayed } = await withIdempotency(
    {
      actorId: ctx.actorId,
      operation: 'support_ticket:create',
      key,
      body: JSON.stringify(body),
      waitUntil: waitUntilFor(c),
    },
    async () => {
      const created = await createSupportTicket(ctx, {
        requestId: key,
        category: body.category,
        subject: body.subject,
        body: body.body,
      });
      return { status: 201, data: toSupportTicketDetail(created.ticket, [created.initialMessage]) };
    },
  );

  return c.json({ data }, status as 200 | 201, replayed ? { 'Idempotent-Replayed': 'true' } : {});
});

/** GET /v1/support/tickets — list caller's own support tickets. */
supportRoutes.get('/v1/support/tickets', requireAuth({ liveSession: true }), userRateLimit, async (c) => {
  const limit = parsePageLimit(c.req.query('limit'));
  const rawStatus = c.req.query('status');
  const statusParsed = rawStatus ? SupportTicketStatus.safeParse(rawStatus) : undefined;
  if (statusParsed && !statusParsed.success) throw new ApiError('invalid_request');
  const rawCursor = c.req.query('cursor');
  const cursor = rawCursor ? decodeCursor(rawCursor, TicketCursor) : undefined;

  const rows = await listMySupportTickets(dbContext(c), {
    status: statusParsed?.data,
    limit,
    cursorUpdatedAt: cursor?.updatedAt,
    cursorId: cursor?.id,
  });

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const data = pageRows.map(toSupportTicketSummary);
  const last = pageRows[pageRows.length - 1];
  const nextCursor = hasMore && last ? encodeCursor({ updatedAt: last.updated_at, id: last.id }) : null;

  return c.json({ data, page: { nextCursor } }, 200);
});

/** GET /v1/support/tickets/:ticketId — caller's ticket detail + customer-visible messages only. */
supportRoutes.get('/v1/support/tickets/:ticketId', requireAuth({ liveSession: true }), userRateLimit, async (c) => {
  const ticketId = parseUuidParam(c.req.param('ticketId'), 'ticketId');
  const found = await getMySupportTicket(dbContext(c), ticketId);
  if (!found) throw new ApiError('not_found');
  return c.json({ data: toSupportTicketDetail(found.ticket, found.messages) }, 200);
});

/** POST /v1/support/tickets/:ticketId/messages — add customer reply to own ticket. */
supportRoutes.post(
  '/v1/support/tickets/:ticketId/messages',
  requireAuth({ liveSession: true }),
  userRateLimit,
  async (c) => {
    const ticketId = parseUuidParam(c.req.param('ticketId'), 'ticketId');
    const key = parseIdempotencyKey(c.req.header('Idempotency-Key'));
    const body = await readJsonBody(c, SupportMessageCreate);
    const ctx = dbContext(c);

    const { status, data, replayed } = await withIdempotency(
      {
        actorId: ctx.actorId,
        operation: `support_message:${ticketId}`,
        key,
        body: JSON.stringify(body),
        waitUntil: waitUntilFor(c),
      },
      async () => {
        const message = await addMySupportMessage(ctx, {
          ticketId,
          requestId: key,
          body: body.body,
        });
        return { status: 201, data: toSupportMessage(message) };
      },
    );

    return c.json({ data }, status as 200 | 201, replayed ? { 'Idempotent-Replayed': 'true' } : {});
  },
);
