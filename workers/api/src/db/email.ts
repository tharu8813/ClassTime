import type { SystemDbContext } from './context.ts';
import { privilegedDb } from './privileged.ts';
import { ApiError } from '../errors.ts';

/**
 * Grade S/R repository for Phase 7A email outbox, suppressions, Resend webhooks, and automation_runs.
 * Every exported function takes `ctx: SystemDbContext` first. Never log raw email addresses.
 */

export interface EnqueueEmailInput {
  recipientUserId: string;
  templateCode: string;
  requestId: string;
  relatedEntityId?: string | null;
  nextAttemptAt?: string | null;
}

export interface EnqueueEmailRow {
  delivery_id: string | null;
  status: string;
  already_existed: boolean;
}

export interface LeasedEmailDelivery {
  id: string;
  recipient_user_id: string;
  template_code: string;
  request_id: string;
  related_entity_id: string | null;
  attempt_count: number;
  lease_until: string;
  created_at: string;
}

export interface CompleteEmailInput {
  deliveryId: string;
  outcome: 'sent' | 'retry' | 'failed' | 'cancelled';
  providerMessageId?: string | null;
  errorCode?: string | null;
  nextAttemptAt?: string | null;
}

export interface CompleteEmailRow {
  id: string;
  status: string;
  attempt_count: number;
  next_attempt_at: string | null;
}

export interface ApplyWebhookInput {
  eventId: string;
  eventType: string;
  providerMessageId: string | null;
  payloadSha256: string;
}

export interface ApplyWebhookRow {
  duplicate: boolean;
  applied: boolean;
  delivery_status: string | null;
}

export interface StartAutomationRunRow {
  acquired: boolean;
  run_id: string | null;
  attempt_number: number;
}

export interface AuthUserEmailResult {
  email: string | null;
  emailConfirmed: boolean;
}

export async function enqueueEmailDelivery(
  ctx: SystemDbContext,
  input: EnqueueEmailInput,
): Promise<EnqueueEmailRow> {
  const rows = await privilegedDb(ctx).rpc<EnqueueEmailRow[]>(
    'enqueue_email_delivery',
    {
      p_recipient_user_id: input.recipientUserId,
      p_template_code: input.templateCode,
      p_request_id: input.requestId,
      p_related_entity_id: input.relatedEntityId ?? null,
      p_next_attempt_at: input.nextAttemptAt ?? null,
    },
    { schema: 'api', readOnly: false },
  );
  return rows[0] ?? { delivery_id: null, status: 'suppressed', already_existed: false };
}

export async function leaseEmailDeliveries(
  ctx: SystemDbContext,
  options: { limit?: number; leaseSeconds?: number; maxAttempts?: number; allowNonCritical?: boolean } = {},
): Promise<LeasedEmailDelivery[]> {
  return privilegedDb(ctx).rpc<LeasedEmailDelivery[]>(
    'lease_email_deliveries',
    {
      p_limit: options.limit ?? 20,
      p_lease_seconds: options.leaseSeconds ?? 120,
      p_max_attempts: options.maxAttempts ?? 5,
      p_allow_non_critical: options.allowNonCritical ?? true,
    },
    { schema: 'api', readOnly: false },
  );
}

export async function completeEmailDelivery(
  ctx: SystemDbContext,
  input: CompleteEmailInput,
): Promise<CompleteEmailRow | null> {
  const rows = await privilegedDb(ctx).rpc<CompleteEmailRow[]>(
    'complete_email_delivery',
    {
      p_delivery_id: input.deliveryId,
      p_outcome: input.outcome,
      p_provider_message_id: input.providerMessageId ?? null,
      p_error_code: input.errorCode ?? null,
      p_next_attempt_at: input.nextAttemptAt ?? null,
    },
    { schema: 'api', readOnly: false },
  );
  return rows[0] ?? null;
}

export async function applyResendWebhook(
  ctx: SystemDbContext,
  input: ApplyWebhookInput,
): Promise<ApplyWebhookRow> {
  const rows = await privilegedDb(ctx).rpc<ApplyWebhookRow[]>(
    'apply_resend_webhook',
    {
      p_event_id: input.eventId,
      p_event_type: input.eventType,
      p_provider_message_id: input.providerMessageId ?? null,
      p_payload_sha256: input.payloadSha256,
    },
    { schema: 'api', readOnly: false },
  );
  return rows[0] ?? { duplicate: false, applied: false, delivery_status: null };
}

/** Review-only, invoked after signed webhook verification. Never fall back
 * to legacy processing, and never acknowledge a malformed RPC response. */
export async function applyReviewResendWebhook(
  ctx: SystemDbContext, input: ApplyWebhookInput,
): Promise<ApplyWebhookRow> {
  const rows = await privilegedDb(ctx).rpc<unknown>('review_apply_outbox_webhook', {
    p_event_id: input.eventId, p_event_type: input.eventType,
    p_provider_message_id: input.providerMessageId, p_payload_sha256: input.payloadSha256,
  }, { schema: 'api', readOnly: false });
  if (!Array.isArray(rows) || rows.length !== 1 || !rows[0] || typeof rows[0] !== 'object') {
    throw new ApiError('upstream_unavailable', { status: 502 });
  }
  const { duplicate, applied, delivery_status } = rows[0] as Record<string, unknown>;
  if (typeof duplicate !== 'boolean' || typeof applied !== 'boolean' ||
      (duplicate && (applied || delivery_status !== null)) ||
      !(delivery_status === null || (typeof delivery_status === 'string' &&
        ['queued','sending','sent','delivered','failed','bounced','cancelled'].includes(delivery_status)))) {
    throw new ApiError('upstream_unavailable', { status: 502 });
  }
  return { duplicate, applied, delivery_status } as ApplyWebhookRow;
}

export async function getEmailDailyUsage(
  ctx: SystemDbContext,
  dayStart: string,
  dayEnd: string,
): Promise<number> {
  const rows = await privilegedDb(ctx).rpc<{ sent_today: number | string }[]>(
    'get_email_daily_usage',
    { p_day_start: dayStart, p_day_end: dayEnd },
    { schema: 'api', readOnly: true },
  );
  const raw = rows[0]?.sent_today ?? 0;
  return Number(raw) || 0;
}

export async function recordEmailUsageSample(
  ctx: SystemDbContext,
  dayStart: string,
  dayEnd: string,
  amount: number,
): Promise<void> {
  await privilegedDb(ctx).rpc<void>(
    'record_email_usage_sample',
    { p_day_start: dayStart, p_day_end: dayEnd, p_amount: amount },
    { schema: 'api', readOnly: false },
  );
}

export async function startAutomationRun(
  ctx: SystemDbContext,
  jobCode: string,
  idempotencyKey: string,
  leaseSeconds = 240,
): Promise<StartAutomationRunRow> {
  const rows = await privilegedDb(ctx).rpc<StartAutomationRunRow[]>(
    'start_automation_run',
    { p_job_code: jobCode, p_idempotency_key: idempotencyKey, p_lease_seconds: leaseSeconds },
    { schema: 'api', readOnly: false },
  );
  return rows[0] ?? { acquired: false, run_id: null, attempt_number: 0 };
}

export async function finishAutomationRun(
  ctx: SystemDbContext,
  runId: string,
  status: 'succeeded' | 'failed' | 'cancelled',
  processedCount = 0,
  errorCode: string | null = null,
): Promise<void> {
  await privilegedDb(ctx).rpc<void>(
    'finish_automation_run',
    {
      p_run_id: runId,
      p_status: status,
      p_processed_count: processedCount,
      p_error_code: errorCode,
    },
    { schema: 'api', readOnly: false },
  );
}

export async function lookupAuthUserEmail(
  ctx: SystemDbContext,
  userId: string,
): Promise<AuthUserEmailResult> {
  const user = await privilegedDb(ctx).authAdminGet<{
    email?: string | null;
    email_confirmed_at?: string | null;
    confirmed_at?: string | null;
  } | null>(`/auth/v1/admin/users/${encodeURIComponent(userId)}`);
  if (!user || typeof user.email !== 'string' || !user.email.includes('@')) {
    return { email: null, emailConfirmed: false };
  }
  const emailConfirmed = Boolean(user.email_confirmed_at || user.confirmed_at);
  return { email: user.email, emailConfirmed };
}
