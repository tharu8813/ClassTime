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

export async function createSupportTicket(ctx: DbContext,
  input: {
    requestId: string;
    category: SupportTicketRow['category'];
    subject: string;
    body: string;
  },
): Promise<{ ticket: SupportTicketRow; initialMessage: SupportMessageRow }> {
  const tickets = await privilegedDb(ctx).insert<SupportTicketRow>('support_tickets', {
    requester_id: ctx.actorId,
    request_id: input.requestId,
    category: input.category,
    subject: input.subject,
  });
  const ticket = tickets[0];
  if (!ticket) {
    throw new ApiError('upstream_unavailable', { status: 502, cause: new Error('support_tickets insert returned empty') });
  }

  const messages = await privilegedDb(ctx).insert<SupportMessageRow>('support_messages', {
    ticket_id: ticket.id,
    request_id: input.requestId,
    sender_kind: 'requester',
    sender_user_id: ctx.actorId,
    visibility: 'customer',
    body: input.body,
  });
  const initialMessage = messages[0];
  if (!initialMessage) {
    throw new ApiError('upstream_unavailable', { status: 502, cause: new Error('support_messages insert returned empty') });
  }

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
    select: 'id,requester_id,category,subject,status,priority,assigned_admin_id,created_at,updated_at,resolved_at,closed_at',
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
    select: 'id,requester_id,category,subject,status,priority,assigned_admin_id,created_at,updated_at,resolved_at,closed_at',
    id: `eq.${ticketId}`,
    requester_id: `eq.${ctx.actorId}`,
    limit: '1',
  });
  const ticket = tickets[0];
  if (!ticket) return null;

  const messages = await privilegedDb(ctx).select<SupportMessageRow>('support_messages', {
    select: 'id,ticket_id,sender_kind,visibility,body,created_at',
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

  const messages = await privilegedDb(ctx).insert<SupportMessageRow>('support_messages', {
    ticket_id: input.ticketId,
    request_id: input.requestId,
    sender_kind: 'requester',
    sender_user_id: ctx.actorId,
    visibility: 'customer',
    body: input.body,
  });
  const message = messages[0];
  if (!message) {
    throw new ApiError('upstream_unavailable', { status: 502, cause: new Error('support_messages insert returned empty') });
  }
  return message;
}
