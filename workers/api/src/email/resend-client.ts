import type { SystemDbContext } from '../db/context.ts';

export const RESEND_API_URL = 'https://api.resend.com/emails';
export const RESEND_TIMEOUT_MS = 8000;
export function approvedNoticeSender(value?: string): boolean {
  return value === 'ClassTime <notice@notify.class-time.app>' || value === 'notice@notify.class-time.app';
}

export interface SendResendEmailInput {
  to: string;
  subject: string;
  html: string;
  text: string;
  requestId: string;
  templateCode: string;
}

export type ResendSendOutcome =
  | { ok: true; providerMessageId: string }
  | { ok: false; retryable: boolean; errorCode: string; retryAfterSeconds?: number };

function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  const parsed = Date.parse(trimmed);
  if (!Number.isNaN(parsed)) {
    const diff = Math.ceil((parsed - Date.now()) / 1000);
    return diff > 0 ? diff : undefined;
  }
  return undefined;
}

function classifyHttpError(status: number, bodyName?: string): { retryable: boolean; errorCode: string } {
  if (status === 429) {
    if (bodyName === 'rate_limit_exceeded') return { retryable: true, errorCode: 'resend_rate_limited' };
    if (bodyName === 'daily_quota_exceeded' || bodyName === 'monthly_quota_exceeded')
      return { retryable: false, errorCode: 'resend_' + bodyName };
    return { retryable: false, errorCode: 'resend_unknown_limit' };
  }
  return { retryable: status >= 500, errorCode: 'resend_http_' + status };
}

/**
 * Calls Resend `POST /emails` with `Idempotency-Key = request_id`.
 * Never logs recipient email addresses or API keys.
 */
export async function sendEmailViaResend(
  ctx: SystemDbContext,
  input: SendResendEmailInput,
): Promise<ResendSendOutcome> {
  const apiKey = ctx.env.RESEND_API_KEY;
  if (!apiKey) {
    return { ok: false, retryable: true, errorCode: 'resend_key_missing' };
  }

  if (!approvedNoticeSender(ctx.env.EMAIL_FROM_NOTICE))
    return { ok: false, retryable: false, errorCode: 'resend_sender_denied' };

  let response: Response;
  try {
    response = await ctx.deps.fetch(RESEND_API_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'Idempotency-Key': input.requestId,
      },
      body: resendBody(ctx, input),
      redirect: 'error',
      signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
    });
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    return {
      ok: false,
      retryable: true,
      errorCode: timedOut ? 'resend_timeout' : 'resend_network_error',
    };
  }

  if (response.ok) {
    try {
      const data = (await response.json()) as { id?: unknown };
      if (typeof data?.id === 'string' && /^[A-Za-z0-9_-]{1,255}$/.test(data.id)) {
        return { ok: true, providerMessageId: data.id };
      }
      return { ok: false, retryable: false, errorCode: 'resend_invalid_response' };
    } catch {
      return { ok: false, retryable: false, errorCode: 'resend_invalid_response' };
    }
  }

  let bodyName: string | undefined;
  try {
    const parsed = (await response.json()) as { name?: unknown };
    if (typeof parsed?.name === 'string') bodyName = parsed.name;
  } catch {
    // Ignore non-JSON error bodies.
  }

  const classified = classifyHttpError(response.status, bodyName);
  const retryAfterSeconds = response.status === 429 ? parseRetryAfter(response.headers.get('Retry-After')) : undefined;
  return {
    ok: false,
    retryable: classified.retryable,
    errorCode: classified.errorCode,
    ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
  };
}

function resendBody(ctx: SystemDbContext, input: SendResendEmailInput): string {
  const from = ctx.env.EMAIL_FROM_NOTICE;
  const replyTo = ctx.env.EMAIL_REPLY_TO && ctx.env.EMAIL_REPLY_TO.trim();

  const payload: Record<string, unknown> = {
    from,
    to: [input.to],
    subject: input.subject,
    html: input.html,
    text: input.text,
    tags: [{ name: 'template_code', value: input.templateCode }],
  };
  if (replyTo) payload['reply_to'] = replyTo;

  return JSON.stringify(payload);
}

// Isolated contract. Provision separately before promotion, never reuse a sending credential.
export async function reviewFingerprint(ctx: SystemDbContext, input: SendResendEmailInput): Promise<string> {
  const secret = (ctx.env as Env & { REVIEW_EMAIL_HMAC?: string }).REVIEW_EMAIL_HMAC;
  if (!secret || secret.length < 32) throw new Error('review_email_fingerprint_unavailable');
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const bytes = JSON.stringify(['outbox-v1', input.requestId, resendBody(ctx, input)]);
  const mac = await crypto.subtle.sign('HMAC', key, encoder.encode(bytes));
  return Array.from(new Uint8Array(mac), b => b.toString(16).padStart(2,'0')).join('');
}
