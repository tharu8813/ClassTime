import type {
  SupportMessage,
  SupportTicketDetail,
  SupportTicketSummary,
} from '../../../../packages/api-contract/src/index.ts';
import type { SupportMessageRow, SupportTicketRow } from '../db/support.ts';
import { isoTimestamp } from '../db/upstream.ts';

const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const SUPABASE_KEY_RE = /\bsb_(?:secret|publishable)_[A-Za-z0-9_-]{6,}\b/g;
const RESEND_KEY_RE = /\bre_[A-Za-z0-9]{6,}_[A-Za-z0-9]{6,}\b/g;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

/** Strips tokens, API keys, and email addresses from diagnostic/log summaries. */
export function redactSensitiveText(text: string): string {
  return text
    .replace(JWT_RE, '[REDACTED_JWT]')
    .replace(SUPABASE_KEY_RE, '[REDACTED_SUPABASE_KEY]')
    .replace(RESEND_KEY_RE, '[REDACTED_RESEND_KEY]')
    .replace(EMAIL_RE, '[REDACTED_EMAIL]');
}

export function toSupportTicketSummary(row: SupportTicketRow): SupportTicketSummary {
  return {
    id: row.id,
    category: row.category,
    subject: row.subject,
    status: row.status,
    priority: row.priority,
    createdAt: isoTimestamp(row.created_at),
    updatedAt: isoTimestamp(row.updated_at),
    resolvedAt: row.resolved_at ? isoTimestamp(row.resolved_at) : null,
    closedAt: row.closed_at ? isoTimestamp(row.closed_at) : null,
  };
}

export function toSupportMessage(row: SupportMessageRow): SupportMessage {
  return {
    id: row.id,
    ticketId: row.ticket_id,
    senderKind: row.sender_kind,
    visibility: row.visibility,
    body: row.body,
    createdAt: isoTimestamp(row.created_at),
  };
}

export function toSupportTicketDetail(
  ticket: SupportTicketRow,
  messages: SupportMessageRow[],
): SupportTicketDetail {
  return {
    ticket: toSupportTicketSummary(ticket),
    messages: messages.map(toSupportMessage),
  };
}
