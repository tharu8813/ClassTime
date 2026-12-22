import { ApiError } from '../errors.ts';
import type { DbContext } from './context.ts';
import { privilegedDb } from './privileged.ts';

export interface SupportTicketRow {
  id: string;
  requester_id: string;
  category: 'question' | 'bug' | 'feature' | 'billing' | 'account' | 'security' | 'other';
  subject: string;
  status: 'open' | 'in_progress' | 'waiting_user' | 'resolved' | 'closed';
  priority: number;
  assigned_admin_id: string | null;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
  closed_at: string | null;
}

export interface SupportMessageRow {
  id: string;
  ticket_id: string;
  sender_kind: 'requester' | 'admin' | 'ai' | 'system';
  visibility: 'customer' | 'internal';
  body: string;
  created_at: string;
}

const TICKET_COLUMNS = 'id,requester_id,category,subject,status,priority,assigned_admin_id,created_at,updated_at,resolved_at,closed_at';
const MESSAGE_COLUMNS = 'id,ticket_id,sender_kind,visibility,body,created_at';

/** A `unique(...)` violation from PostgREST (`23505` → 409 `conflict`, db/errors.ts). */
function isUniqueViolation(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'conflict'
    && (error.details ?? []).some((detail) => detail.issue === 'unique_violation');
}

/**
 * The requester's message with this request id, or null. A row stored with another body means the same
 * `Idempotency-Key` was reused for a different message (409 `idempotency_conflict`).
 */
async function findRequesterMessage(ctx: DbContext, ticketId: string, requestId: string, body: string): Promise<SupportMessageRow | null> {
  const rows = await privilegedDb(ctx).select<SupportMessageRow>('support_messages', {
    select: MESSAGE_COLUMNS,
    ticket_id: `eq.${ticketId}`,
    request_id: `eq.${requestId}`,
    sender_user_id: `eq.${ctx.actorId}`,
    limit: '1',
  });
  const row = rows[0];
  if (!row) return null;
  if (row.body !== body) throw new ApiError('idempotency_conflict');
  return row;
}

/** Inserts the requester's message once per (ticket, request id); a retried insert returns the stored row. */
async function insertRequesterMessage(ctx: DbContext, ticketId: string, requestId: string, body: string): Promise<SupportMessageRow> {
  let messages: SupportMessageRow[];
  try {
    messages = await privilegedDb(ctx).insert<SupportMessageRow>('support_messages', {
      ticket_id: ticketId,
      request_id: requestId,
      sender_kind: 'requester',
      sender_user_id: ctx.actorId,
      visibility: 'customer',
      body,
    });
  } catch (error) {
    // unique(ticket_id, request_id): an earlier attempt stored it but its response was lost.
    if (!isUniqueViolation(error)) throw error;
    const existing = await findRequesterMessage(ctx, ticketId, requestId, body);
    if (existing) return existing;
    throw error;
  }
  const message = messages[0];
  if (!message) {
    throw new ApiError('upstream_unavailable', { status: 502, cause: new Error('support_messages insert returned empty') });
  }
  return message;
}

/**
 * Creates a ticket and its first message. The two inserts are not one transaction and the Cache API replay is best
 * effort, so the request id (`Idempotency-Key`, unique per requester and per ticket in the DB) makes a retry finish
 * the same ticket instead of failing with 409 `conflict` or leaving a ticket without its first message.
 */
export async function createSupportTicket(ctx: DbContext,
  input: {
    requestId: string;
    category: SupportTicketRow['category'];
    subject: string;
    body: string;
  },
): Promise<{ ticket: SupportTicketRow; initialMessage: SupportMessageRow }> {
  let ticket: SupportTicketRow | undefined;
  try {
    const tickets = await privilegedDb(ctx).insert<SupportTicketRow>('support_tickets', {
      requester_id: ctx.actorId,
      request_id: input.requestId,
      category: input.category,
      subject: input.subject,
    });
    ticket = tickets[0];
  } catch (error) {
    // unique(requester_id, request_id): the same request reached the DB before.
    if (!isUniqueViolation(error)) throw error;
    const existing = await privilegedDb(ctx).select<SupportTicketRow>('support_tickets', {
      select: TICKET_COLUMNS,
      requester_id: `eq.${ctx.actorId}`,
      request_id: `eq.${input.requestId}`,
      limit: '1',
    });
    ticket = existing[0];
    if (!ticket) throw error;
    if (ticket.category !== input.category || ticket.subject !== input.subject) throw new ApiError('idempotency_conflict');
    const stored = await findRequesterMessage(ctx, ticket.id, input.requestId, input.body);
    if (stored) return { ticket, initialMessage: stored };
  }
  if (!ticket) {
    throw new ApiError('upstream_unavailable', { status: 502, cause: new Error('support_tickets insert returned empty') });
  }
  const initialMessage = await insertRequesterMessage(ctx, ticket.id, input.requestId, input.body);
  return { ticket, initialMessage };
}

export async function listMySupportTickets(ctx: DbContext,
  input: {
    status?: SupportTicketRow['status'] | undefined;
    limit: number;
    cursorUpdatedAt?: string | undefined;
    cursorId?: string | undefined;
  },
): Promise<SupportTicketRow[]> {
  const query: Record<string, string> = {
    select: TICKET_COLUMNS,
    requester_id: `eq.${ctx.actorId}`,
    order: 'updated_at.desc,id.desc',
    limit: String(input.limit + 1),
  };
  if (input.status) query['status'] = `eq.${input.status}`;
  if (input.cursorUpdatedAt && input.cursorId) {
    query['or'] = `(updated_at.lt.${input.cursorUpdatedAt},and(updated_at.eq.${input.cursorUpdatedAt},id.lt.${input.cursorId}))`;
  }
  return privilegedDb(ctx).select<SupportTicketRow>('support_tickets', query);
}

export async function getMySupportTicket(ctx: DbContext,
  ticketId: string,
): Promise<{ ticket: SupportTicketRow; messages: SupportMessageRow[] } | null> {
  const tickets = await privilegedDb(ctx).select<SupportTicketRow>('support_tickets', {
    select: TICKET_COLUMNS,
    id: `eq.${ticketId}`,
    requester_id: `eq.${ctx.actorId}`,
    limit: '1',
  });
  const ticket = tickets[0];
  if (!ticket) return null;

  const messages = await privilegedDb(ctx).select<SupportMessageRow>('support_messages', {
    select: MESSAGE_COLUMNS,
    ticket_id: `eq.${ticket.id}`,
    visibility: 'eq.customer',
    order: 'created_at.asc',
  });
  return { ticket, messages };
}

export async function addMySupportMessage(ctx: DbContext,
  input: {
    ticketId: string;
    requestId: string;
    body: string;
  },
): Promise<SupportMessageRow> {
  const tickets = await privilegedDb(ctx).select<Pick<SupportTicketRow, 'id' | 'requester_id'>>('support_tickets', {
    select: 'id,requester_id',
    id: `eq.${input.ticketId}`,
    requester_id: `eq.${ctx.actorId}`,
    limit: '1',
  });
  if (!tickets[0]) {
    throw new ApiError('not_found');
  }

  return insertRequesterMessage(ctx, input.ticketId, input.requestId, input.body);
}
