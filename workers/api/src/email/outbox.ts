import { ApiError } from '../errors.ts';
import type { SystemDbContext } from '../db/context.ts';
import {
  completeEmailDelivery,
  enqueueEmailDelivery,
  getEmailDailyUsage,
  leaseEmailDeliveries,
  lookupAuthUserEmail,
  recordEmailUsageSample,
  type EnqueueEmailRow,
  type CompleteEmailInput,
} from '../db/email.ts';
import { reserveReviewEmailPermit, deferReviewOutbox, completeReviewOutbox, leaseReviewOutbox } from '../db/review-email-budget.ts';
import { readServiceFlag } from '../db/service-flags.ts';
import { evaluateDailyBudget } from './budget.ts';
import { approvedNoticeSender, RESEND_TIMEOUT_MS, reviewFingerprint, sendEmailViaResend } from './resend-client.ts';
import { computeNextAttemptAt, MAX_EMAIL_ATTEMPTS } from './retry.ts';
import {
  isAuthManagedTemplateCode,
  isDeferredBillingTemplateCode,
  isEssentialTemplateCode,
  renderEssentialEmail,
} from './templates.ts';
import type { OutboxProcessOptions, OutboxProcessResult } from './types.ts';

export interface EnqueueEssentialEmailInput {
  recipientUserId: string;
  templateCode: string;
  requestId: string;
  relatedEntityId?: string | null;
  nextAttemptAt?: string | null;
}

/**
 * Enqueues a service/security email into `public.email_deliveries` with:
 * - Strict template allowlist (rejects deferred billing and Supabase Auth-managed emails)
 * - Per-recipient abuse rate limit (`email-enqueue:<userId>`)
 * - Idempotency on `requestId`
 */
export async function enqueueEssentialEmail(
  ctx: SystemDbContext,
  input: EnqueueEssentialEmailInput,
): Promise<EnqueueEmailRow> {
  if (isDeferredBillingTemplateCode(input.templateCode)) {
    throw new ApiError('forbidden', { details: [{ field: 'templateCode', issue: 'email_template_disabled' }] });
  }
  if (isAuthManagedTemplateCode(input.templateCode)) {
    throw new ApiError('invalid_request', {
      details: [{ field: 'templateCode', issue: 'auth_email_managed_by_supabase' }],
    });
  }
  if (!isEssentialTemplateCode(input.templateCode)) {
    throw new ApiError('invalid_request', { details: [{ field: 'templateCode', issue: 'unsupported_template' }] });
  }

  const allowed = await ctx.deps.rateLimit(ctx.env, 'user', `email-enqueue:${input.recipientUserId}`);
  if (!allowed) {
    throw new ApiError('rate_limited', { headers: { 'Retry-After': '60' } });
  }

  return enqueueEmailDelivery(ctx, {
    recipientUserId: input.recipientUserId,
    templateCode: input.templateCode,
    requestId: input.requestId,
    relatedEntityId: input.relatedEntityId ?? null,
    nextAttemptAt: input.nextAttemptAt ?? null,
  });
}

/**
 * Cron worker processor for `public.email_deliveries`.
 * Never stores or logs recipient email addresses or auth tokens.
 */
export async function processEmailOutbox(
  ctx: SystemDbContext,
  options: OutboxProcessOptions = {},
  reviewSharedBudget = false,
): Promise<OutboxProcessResult> {
  const now = options.now ?? new Date();
  const limit = options.limit ?? 20;
  const leaseSeconds = options.leaseSeconds ?? 120;
  const maxAttempts = options.maxAttempts ?? MAX_EMAIL_ATTEMPTS;

  const enabled = await readServiceFlag(ctx, 'email_dispatch');
  if (enabled !== true) {
    return {
      dispatched: false,
      reason: 'flag_disabled',
      leased: 0,
      sent: 0,
      retried: 0,
      failed: 0,
      cancelled: 0,
      sentToday: 0,
    };
  }

  const preBudget = evaluateDailyBudget(0, ctx.env.EMAIL_DAILY_BUDGET_LIMIT, now);
  const initialSentToday = await getEmailDailyUsage(ctx, preBudget.dayStart, preBudget.dayEnd);
  const budget = evaluateDailyBudget(initialSentToday, ctx.env.EMAIL_DAILY_BUDGET_LIMIT, now);

  if (!budget.allowAny) {
    await recordEmailUsageSample(ctx, budget.dayStart, budget.dayEnd, budget.sentToday);
    return {
      dispatched: false,
      reason: 'budget_exhausted',
      leased: 0,
      sent: 0,
      retried: 0,
      failed: 0,
      cancelled: 0,
      sentToday: budget.sentToday,
    };
  }

  const leaseOptions = { limit, leaseSeconds, maxAttempts, allowNonCritical: budget.allowNonCritical };
  // Review-only mode must use the provenance-aware lease RPC. Do not mix
  // legacy reclamation with review permits or terminal failure semantics.
  const leased = reviewSharedBudget === true
    ? await leaseReviewOutbox(ctx, leaseOptions)
    : await leaseEmailDeliveries(ctx, leaseOptions);

  let sent = 0;
  let retried = 0;
  let failed = 0;
  let cancelled = 0;
  let deferred = 0;

  for (const item of leased) {
    const complete = async (input: CompleteEmailInput): Promise<boolean> => {
      if(reviewSharedBudget===true)return completeReviewOutbox(ctx,{...input,attempt:item.attempt_count,leaseUntil:item.lease_until});
      await completeEmailDelivery(ctx,input);
      return true;
    };
    if (!isEssentialTemplateCode(item.template_code)) {
      if (await complete({
        deliveryId: item.id,
        outcome: 'cancelled',
        errorCode: 'template_disabled',
      })) cancelled += 1;
      continue;
    }

    const recipient = await lookupAuthUserEmail(ctx, item.recipient_user_id);
    if (!recipient.email || !recipient.emailConfirmed) {
      if (await complete({
        deliveryId: item.id,
        outcome: 'cancelled',
        errorCode: recipient.email ? 'email_not_confirmed' : 'recipient_email_missing',
      })) cancelled += 1;
      continue;
    }

    const rendered = renderEssentialEmail(item.template_code, {
      ...(ctx.env.ACCOUNT_WEB_URL ? { accountWebUrl: ctx.env.ACCOUNT_WEB_URL } : {}),
    });

    const message = {
      to: recipient.email,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      requestId: item.request_id,
      templateCode: item.template_code,
    };

    let deadline = Infinity;
    if(reviewSharedBudget===true){
      if(!approvedNoticeSender(ctx.env.EMAIL_FROM_NOTICE))throw new ApiError('upstream_unavailable',{status:502});
      const fingerprint = await reviewFingerprint(ctx, message);
      const permit=await reserveReviewEmailPermit(ctx,{kind:'outbox',entityId:item.id,attempt:item.attempt_count,leaseUntil:item.lease_until,recipient:recipient.email,fingerprint});
      if(typeof permit==='string'){
        if(permit==='suppressed'||permit==='denied'){
          if(await complete({deliveryId:item.id,outcome:'cancelled',errorCode:'recipient_'+permit}))cancelled+=1;
        }else if(permit==='budget_exhausted'||permit==='disabled'){
          if(await deferReviewOutbox(ctx,{deliveryId:item.id,attempt:item.attempt_count,leaseUntil:item.lease_until,reason:permit}))deferred+=1;
        }
        // Stale/duplicate lease: do not finish, defer or send.
        continue;
      }
      deadline = permit.firstAt + (23*60+55)*60_000;
      if(Date.now() >= deadline || Date.now() + RESEND_TIMEOUT_MS >= Date.parse(item.lease_until)){
        if(await complete({deliveryId:item.id,outcome:'failed',errorCode:'review_delivery_unknown'})) failed++;
        continue;
      }
    }
    const outcome = await sendEmailViaResend(ctx, message);
    if (outcome.ok) {
      if (await complete({
        deliveryId: item.id,
        outcome: 'sent',
        providerMessageId: outcome.providerMessageId,
      })) sent += 1;
      continue;
    }

    const unknownDelivery = reviewSharedBudget && ['resend_timeout','resend_network_error','resend_invalid_response','resend_http_409'].includes(outcome.errorCode);
    if (!unknownDelivery && outcome.retryable && item.attempt_count < maxAttempts) {
      const nextAttemptAt = computeNextAttemptAt(item.attempt_count, options.now ?? new Date(), outcome.retryAfterSeconds);
      if (nextAttemptAt && Date.parse(nextAttemptAt) < deadline) {
        if (await complete({
          deliveryId: item.id,
          outcome: 'retry',
          errorCode: outcome.errorCode,
          nextAttemptAt,
        })) retried += 1;
        continue;
      }
    }

    if (await complete({
      deliveryId: item.id,
      outcome: 'failed',
      errorCode: unknownDelivery || (reviewSharedBudget && outcome.retryable) ? 'review_delivery_unknown' : outcome.errorCode,
    })) failed += 1;
  }

  const totalSentToday = budget.sentToday + sent;
  await recordEmailUsageSample(ctx, budget.dayStart, budget.dayEnd, totalSentToday);

  return {
    dispatched: true,
    leased: leased.length,
    sent,
    retried,
    failed,
    cancelled,
    sentToday: totalSentToday,
    ...(reviewSharedBudget===true?{deferred}:{}),
  };
}
