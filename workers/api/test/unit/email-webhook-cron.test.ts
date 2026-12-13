import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';
import { createResendWebhookRoutes } from '../../src/routes/webhooks-resend.ts';
import { sha256Hex, signSvixPayload } from '../../src/email/svix.ts';
import { JobRegistry } from '../../src/jobs/registry.ts';
import { handleScheduled } from '../../src/jobs/scheduled.ts';
import { makeTestApp } from '../helpers/app.ts';

const TEST_WEBHOOK_SECRET = 'whsec_dGVzdC1zZWNyZXQta2V5LWZvci1zdml4LXRlc3Rz';

describe('POST /v1/webhooks/resend', () => {
  it('verifies Svix signature and processes delivered, bounced, complained, and duplicate events', async () => {
    const seenEvents = new Set<string>();
    const dbCalls: Array<{ path: string; body: unknown }> = [];

    const testApp = await makeTestApp({
      fetch: async (input, init) => {
        const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
        const body = init?.body ? JSON.parse(String(init.body)) : null;
        dbCalls.push({ path: url.pathname, body });

        if (url.pathname === '/rest/v1/rpc/apply_resend_webhook') {
          const args = body as { p_event_id: string; p_event_type: string };
          if (seenEvents.has(args.p_event_id)) {
            return Response.json([{ duplicate: true, applied: false, delivery_status: null }]);
          }
          seenEvents.add(args.p_event_id);
          const status = args.p_event_type === 'email.delivered' ? 'delivered' : 'bounced';
          return Response.json([{ duplicate: false, applied: true, delivery_status: status }]);
        }
        return new Response('not found', { status: 404 });
      },
    });

    const bindings: Env = {
      ...env,
      SUPABASE_SECRET_KEY: 'sb_secret_test',
      RESEND_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
    };

    const payload = JSON.stringify({
      type: 'email.bounced',
      data: { email_id: 're_msg_123' },
    });
    const ts = Math.floor(Date.now() / 1000);
    const sig = await signSvixPayload(TEST_WEBHOOK_SECRET, 'msg_evt_1', ts, payload);

    const res1 = await testApp.request(
      '/v1/webhooks/resend',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(new TextEncoder().encode(payload).byteLength),
          'svix-id': 'msg_evt_1',
          'svix-timestamp': String(ts),
          'svix-signature': sig,
        },
        body: payload,
      },
      bindings,
    );
    expect(res1.status).toBe(200);
    expect(await res1.json()).toMatchObject({
      data: { received: true, duplicate: false, applied: true, deliveryStatus: 'bounced' },
    });

    // Replay same svix-id -> 200 duplicate: true.
    const res2 = await testApp.request(
      '/v1/webhooks/resend',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(new TextEncoder().encode(payload).byteLength),
          'svix-id': 'msg_evt_1',
          'svix-timestamp': String(ts),
          'svix-signature': sig,
        },
        body: payload,
      },
      bindings,
    );
    expect(res2.status).toBe(200);
    expect(await res2.json()).toMatchObject({
      data: { received: true, duplicate: true, applied: false },
    });
    expect(dbCalls).toHaveLength(2);
  });

  it('rejects invalid signature, tampered body, and expired timestamp with 400 and zero DB calls', async () => {
    const dbCalls: string[] = [];
    const testApp = await makeTestApp({
      fetch: async (input) => {
        dbCalls.push(String(input));
        return new Response('should not be called', { status: 500 });
      },
    });

    const bindings: Env = {
      ...env,
      SUPABASE_SECRET_KEY: 'sb_secret_test',
      RESEND_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
    };

    const payload = JSON.stringify({ type: 'email.delivered', data: { email_id: 're_1' } });
    const nowSec = Math.floor(Date.now() / 1000);
    const validSig = await signSvixPayload(TEST_WEBHOOK_SECRET, 'evt_bad', nowSec, payload);

    // Tampered body
    const tampered = await testApp.request(
      '/v1/webhooks/resend',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(new TextEncoder().encode(JSON.stringify({ type: 'email.delivered', data: { email_id: 're_tampered' } })).byteLength),
          'svix-id': 'evt_bad',
          'svix-timestamp': String(nowSec),
          'svix-signature': validSig,
        },
        body: JSON.stringify({ type: 'email.delivered', data: { email_id: 're_tampered' } }),
      },
      bindings,
    );
    expect(tampered.status).toBe(400);

    // Expired timestamp (>5 min)
    const oldTs = nowSec - 600;
    const oldSig = await signSvixPayload(TEST_WEBHOOK_SECRET, 'evt_old', oldTs, payload);
    const expired = await testApp.request(
      '/v1/webhooks/resend',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(new TextEncoder().encode(payload).byteLength),
          'svix-id': 'evt_old',
          'svix-timestamp': String(oldTs),
          'svix-signature': oldSig,
        },
        body: payload,
      },
      bindings,
    );
    expect(expired.status).toBe(400);

    // Missing headers
    const missing = await testApp.request(
      '/v1/webhooks/resend',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(new TextEncoder().encode(payload).byteLength),
        },
        body: payload,
      },
      bindings,
    );
    expect(missing.status).toBe(400);
    expect(dbCalls).toHaveLength(0);
  });

  it('fails closed with 503 when RESEND_WEBHOOK_SECRET is missing', async () => {
    const dbCalls: string[] = [];
    const testApp = await makeTestApp({
      fetch: async (input) => {
        dbCalls.push(String(input));
        return new Response('should not be called', { status: 500 });
      },
    });
    const res = await testApp.request(
      '/v1/webhooks/resend',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': '2',
        },
        body: '{}',
      },
      { ...env, RESEND_WEBHOOK_SECRET: undefined },
    );
    expect(res.status).toBe(503);
    expect(dbCalls).toHaveLength(0);
  });
});

describe('review-only signed Resend webhook routing', () => {
  const bindings: Env = {
    ...env, SUPABASE_SECRET_KEY: 'sb_secret_test', RESEND_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
  };
  const payload = JSON.stringify({
    type: 'email.bounced',
    data: { email_id: 'fake-otp-provider-id', to: ['synthetic@example.invalid'], subject: 'not persisted' },
  });
  async function fixture(reply: unknown, upstreamStatus=200) {
    const calls: Array<{path:string;body:unknown}> = [];
    const app = await makeTestApp({
      fetch: async (input, init) => {
        const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
        calls.push({ path: url.pathname, body: init?.body ? JSON.parse(String(init.body)) : null });
        return Response.json(reply,{status:upstreamStatus});
      },
    }, undefined, deps => createApp(deps, undefined, {resendWebhook:createResendWebhookRoutes(true)}));
    return { app, calls };
  }
  async function request(app: Awaited<ReturnType<typeof makeTestApp>>, body=payload, signedBody=body, offset=0, config=bindings) {
    const ts = Math.floor(Date.now()/1000)+offset;
    const id='review-event-1';
    const signature=await signSvixPayload(TEST_WEBHOOK_SECRET,id,ts,signedBody);
    return app.request('/v1/webhooks/resend',{
      method:'POST',body,headers:{
        'Content-Type':'application/json',
        'Content-Length':String(new TextEncoder().encode(body).byteLength),
        'svix-id':id,'svix-timestamp':String(ts),'svix-signature':signature,
      },
    },config);
  }
  it('routes verified negative events and duplicate replies through review RPC only; forwards minimal metadata',async()=>{
    for(const duplicate of [false,true]){
      const f=await fixture([{duplicate,applied:!duplicate,delivery_status:null}]);
      const res=await request(f.app);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({data:{received:true,duplicate,applied:!duplicate,deliveryStatus:null}});
      expect(f.calls).toEqual([{path:'/rest/v1/rpc/review_apply_outbox_webhook',body:{
        p_event_id:'review-event-1',p_event_type:'email.bounced',p_provider_message_id:'fake-otp-provider-id',
        p_payload_sha256:await sha256Hex(payload),
      }}]);
      expect(JSON.stringify(f.calls)).not.toContain('synthetic@example.invalid');
    }
  });
  it('rejects tampered, expired, malformed signed payloads and missing secret before DB',async()=>{
    const f=await fixture([]);
    expect((await request(f.app,payload+' ',payload)).status).toBe(400);
    expect((await request(f.app,payload,payload,-600)).status).toBe(400);
    expect((await request(f.app,'{')).status).toBe(400);
    expect((await request(f.app,'{}')).status).toBe(400);
    expect((await request(f.app,payload,payload,0,{...bindings,RESEND_WEBHOOK_SECRET:undefined})).status).toBe(503);
    expect(f.calls).toHaveLength(0);
  });
  it('does not acknowledge malformed replies or fall back on upstream failure',async()=>{
    for(const reply of [[],{},[{duplicate:false,applied:'yes',delivery_status:null}],
      [{duplicate:true,applied:true,delivery_status:null}],
      [{duplicate:false,applied:false,delivery_status:'unknown'}]]){
      const f=await fixture(reply);
      expect((await request(f.app)).status).toBe(502);
      expect(f.calls.map(x=>x.path)).toEqual(['/rest/v1/rpc/review_apply_outbox_webhook']);
    }
    const f=await fixture({message:'not available'},503);
    expect((await request(f.app)).status).toBeGreaterThanOrEqual(500);
    expect(f.calls.map(x=>x.path)).toEqual(['/rest/v1/rpc/review_apply_outbox_webhook']);
  });
});

describe('Cron JobRegistry and handleScheduled', () => {
  it('records automation_runs, skips duplicate windows, and isolates failing jobs', async () => {
    const runs = new Map<string, { status: string; processed: number }>();

    const fetchImpl: typeof fetch = async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      const body = init?.body ? JSON.parse(String(init.body)) : {};

      if (url.pathname === '/rest/v1/rpc/start_automation_run') {
        const key = `${body.p_job_code}:${body.p_idempotency_key}`;
        if (runs.has(key)) {
          return Response.json([{ acquired: false, run_id: null, attempt_number: 0 }]);
        }
        const runId = `run-${runs.size + 1}`;
        runs.set(runId, { status: 'running', processed: 0 });
        runs.set(key, { status: 'running', processed: 0 });
        return Response.json([{ acquired: true, run_id: runId, attempt_number: 1 }]);
      }

      if (url.pathname === '/rest/v1/rpc/finish_automation_run') {
        const entry = runs.get(body.p_run_id);
        if (entry) {
          entry.status = body.p_status;
          entry.processed = body.p_processed_count;
        }
        return Response.json(null);
      }

      if (url.pathname === '/rest/v1/service_feature_flags') {
        return Response.json([{ enabled: false }]);
      }

      return new Response('not found', { status: 404 });
    };

    const registry = new JobRegistry()
      .register({
        code: 'failing_job',
        idempotencyKey: (t) => `fail:${t}`,
        async run() {
          throw new Error('boom');
        },
      })
      .register({
        code: 'healthy_job',
        idempotencyKey: (t) => `ok:${t}`,
        async run() {
          return { processedCount: 4 };
        },
      });

    const controller = { scheduledTime: Date.parse('2026-12-09T12:00:00Z'), cron: '*/5 * * * *' };
    const bindings: Env = { ...env, SUPABASE_SECRET_KEY: 'sb_secret_test' };

    const first = await handleScheduled(controller, bindings, undefined, {
      deps: { fetch: fetchImpl },
      registry,
    });
    expect(first).toEqual([
      {
        jobCode: 'failing_job',
        idempotencyKey: `fail:${controller.scheduledTime}`,
        status: 'failed',
        processedCount: 0,
        errorCode: 'Error',
      },
      {
        jobCode: 'healthy_job',
        idempotencyKey: `ok:${controller.scheduledTime}`,
        status: 'succeeded',
        processedCount: 4,
      },
    ]);

    // Second invocation in same window is skipped as duplicate.
    const second = await handleScheduled(controller, bindings, undefined, {
      deps: { fetch: fetchImpl },
      registry,
    });
    expect(second.every((o) => o.status === 'skipped_duplicate')).toBe(true);
  });
});
