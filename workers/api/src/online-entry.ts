import type { Hono } from 'hono';
import type { AppEnv } from './context.ts';
import { sendAdminChallengeEmail } from './email/admin-challenge.ts';
import { handleScheduled } from './jobs/scheduled.ts';
import { createOnlineCandidate } from './online-candidate.ts';

/**
 * Online multi-teacher Worker entry (wrangler.online-candidate.jsonc only).
 * The default entry (src/index.ts, wrangler.jsonc) is unchanged and never
 * mounts these routes. Selecting this entry is a deployment decision that
 * requires explicit user approval; nothing at request time can select it.
 *
 * Fail closed: without a valid challenge secret every request is 503 and the
 * health endpoint does not advertise the online profile, so installed
 * online Editors refuse to send credentials (electron/cloud/online-contract.cjs).
 * Mail delivery still requires EMAIL_FROM_NOTICE, RESEND_API_KEY, the
 * email_dispatch service flag, the owner check and the shared review permit.
 */
let cached: { secret: string; app: Hono<AppEnv> } | null = null;

export function onlineAppFor(env: Env): Hono<AppEnv> | null {
  const secret = (env as unknown as Record<string, unknown>).REVIEW_ADMIN_CHALLENGE_SECRET;
  if (typeof secret !== 'string' || !/^[a-f0-9]{64}$/.test(secret) || /^0+$/.test(secret)) return null;
  if (cached?.secret !== secret) {
    cached = { secret, app: createOnlineCandidate({}, {
      secretHex: secret,
      send: (input, ctx) => sendAdminChallengeEmail(ctx, true, input),
    }) };
  }
  return cached.app;
}

export default {
  fetch(request, env, ctx) {
    const app = onlineAppFor(env);
    if (!app) {
      return Response.json({ error: { code: 'upstream_unavailable' } },
        { status: 503, headers: { 'Cache-Control': 'no-store' } });
    }
    return app.fetch(request, env, ctx);
  },
  scheduled: (controller, env, ctx) => {
    ctx.waitUntil(handleScheduled(controller, env, ctx));
  },
} satisfies ExportedHandler<Env>;
