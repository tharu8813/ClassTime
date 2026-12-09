import type { SystemDbContext } from '../db/context.ts';

export const RESEND_API_URL = 'https://api.resend.com/emails';
export const RESEND_TIMEOUT_MS = 8000;
const DEFAULT_FROM_ADDRESS = 'ClassTime <notice@notify.classtime.kr>';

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
  const safeName = typeof bodyName === 'string' && /^[a-z0-9_]{1,40}$/i.test(bodyName)
    ? bodyName.toLowerCase()
    : '';
  if (status === 429) {
    return { retryable: true, errorCode: safeName ? `resend_429_${safeName}` : 'resend_rate_limited' };
  }
  if (status >= 500) {
    return { retryable: true, errorCode: `resend_http_${status}` };
  }
  if (status === 401 || status === 403) {
    return { retryable: false, errorCode: safeName ? `resend_${status}_${safeName}` : `resend_http_${status}` };
  }
  return { retryable: false, errorCode: safeName ? `resend_${status}_${safeName}` : `resend_http_${status}` };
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

  const from = (ctx.env.EMAIL_FROM_NOTICE && ctx.env.EMAIL_FROM_NOTICE.trim()) || DEFAULT_FROM_ADDRESS;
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
      body: JSON.stringify(payload),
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
      if (typeof data?.id === 'string' && data.id.length > 0 && data.id.length <= 255) {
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
