import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../context.ts';
import { systemDbContext } from '../db/context.ts';
import { applyResendWebhook, applyReviewResendWebhook } from '../db/email.ts';
import { sha256Hex, verifySvixSignature } from '../email/svix.ts';
import { ApiError } from '../errors.ts';
import { publicRateLimit } from '../middleware/rate-limit.ts';

const ResendWebhookPayload = z.object({
  type: z.string().min(1).max(100),
  data: z
    .object({
      email_id: z.string().min(1).max(255).optional(),
    })
    .passthrough()
    .optional(),
});

/** Explicit factory opt-in is for isolated review only; default production router stays legacy. */
export function createResendWebhookRoutes(review = false): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  /**
   * POST /v1/webhooks/resend — receives Resend delivery/bounce/complaint events.
   * Verifies Svix signature on raw body BEFORE parsing JSON or touching the DB.
   */
  routes.post('/v1/webhooks/resend', publicRateLimit, async (c) => {
    const secret = c.env.RESEND_WEBHOOK_SECRET?.trim();
    if (!secret) {
      throw new ApiError('upstream_unavailable', {
        status: 503,
        details: [{ field: 'RESEND_WEBHOOK_SECRET', issue: 'not_configured' }],
      });
    }

    const rawBody = await c.req.text();
    const verification = await verifySvixSignature({
      rawBody,
      headers: {
        svixId: c.req.header('svix-id') ?? null,
        svixTimestamp: c.req.header('svix-timestamp') ?? null,
        svixSignature: c.req.header('svix-signature') ?? null,
      },
      secret,
    });

    if (!verification.ok) {
      throw new ApiError('invalid_request', {
        details: [{ field: 'svix-signature', issue: verification.reason }],
      });
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawBody);
    } catch {
      throw new ApiError('invalid_request', {
        details: [{ field: 'body', issue: 'invalid_json' }],
      });
    }

    const parsed = ResendWebhookPayload.safeParse(parsedJson);
    if (!parsed.success) {
      throw new ApiError('invalid_request', {
        details: [{ field: 'body', issue: 'invalid_webhook_payload' }],
      });
    }

    const payloadSha256 = await sha256Hex(rawBody);
    const apply = review === true ? applyReviewResendWebhook : applyResendWebhook;
    const result = await apply(systemDbContext(c), {
      eventId: verification.eventId,
      eventType: parsed.data.type,
      providerMessageId: parsed.data.data?.email_id ?? null,
      payloadSha256,
    });

    return c.json({
      data: {
        received: true,
        duplicate: result.duplicate,
        applied: result.applied,
        deliveryStatus: result.delivery_status,
      },
    });
  });
  return routes;
}

export const resendWebhookRoutes = createResendWebhookRoutes();
