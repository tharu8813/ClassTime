import { collectReviewUsage } from '../../src/email/review-usage.ts';
import { reviewFingerprint } from '../../src/email/resend-client.ts';
import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { defaultDeps } from '../../src/deps.ts';
import type { SystemDbContext } from '../../src/db/context.ts';
import { enqueueEssentialEmail, processEmailOutbox } from '../../src/email/outbox.ts';
import { ApiError } from '../../src/errors.ts';

interface OutboxRow {
  id: string;
  recipient_user_id: string;
  template_code: string;
  request_id: string;
  related_entity_id: string | null;
  status: 'queued' | 'sending' | 'sent' | 'delivered' | 'failed' | 'bounced' | 'cancelled';
  attempt_count: number;
  next_attempt_at: string | null;
  lease_until: string | null;
  last_error_code: string | null;
  provider_message_id: string | null;
  sent_at: string | null;
  created_at: string;
}

interface MockState {
  emailDispatchEnabled: boolean;
  sentTodayOverride?: number;
  rows: OutboxRow[];
  suppressedUserIds: Set<string>;
  authEmails: Map<string, { email: string; confirmed: boolean }>;
  usageSamples: number[];
  firstAt?: string;
  permitReplies?: string[];
  reviewLeaseFailure?: boolean;
  reviewLeaseMalformed?: boolean;
  reviewLeases?: Map<string, { attempt:number; leaseUntil:string }>;
  reviewPermits?: Set<string>;
  resendResponses: Array<
    | { ok: true; id: string }
    | { ok: false; status: number; name?: string; retryAfter?: string; throwError?: Error }
  >;
}

function createFakeEmailEnv(state: MockState, rateLimitFn: typeof defaultDeps.rateLimit = async () => true) {
  const leaseCalls: string[] = [];
  const reviewLeases = state.reviewLeases ??= new Map();
  const reviewPermits = state.reviewPermits ??= new Set();
  const resendCalls: Array<{ idempotencyKey: string | null; to: string[]; subject: string }> = [];

  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const headers = new Headers(init?.headers);

    if (url.hostname === 'api.resend.com' && url.pathname === '/emails') {
      const body = JSON.parse(String(init?.body ?? '{}')) as { to: string[]; subject: string };
      resendCalls.push({
        idempotencyKey: headers.get('Idempotency-Key'),
        to: body.to,
        subject: body.subject,
      });
      const next = state.resendResponses.shift() ?? { ok: true, id: `re_msg_${resendCalls.length}` };
      if (!next.ok && next.throwError) throw next.throwError;
      if (next.ok) return Response.json({ id: next.id }, { status: 200 });
      return Response.json(
        { name: next.name ?? 'api_error' },
        {
          status: next.status,
          headers: next.retryAfter ? { 'Retry-After': next.retryAfter } : {},
        },
      );
    }

    if (url.pathname === '/rest/v1/service_feature_flags') {
      return Response.json([{ enabled: state.emailDispatchEnabled }]);
    }

    if (url.pathname.startsWith('/auth/v1/admin/users/')) {
      const userId = decodeURIComponent(url.pathname.split('/').pop() ?? '');
      const user = state.authEmails.get(userId);
      if (!user) return Response.json({ message: 'not found' }, { status: 404 });
      return Response.json({
        id: userId,
        email: user.email,
        email_confirmed_at: user.confirmed ? '2026-12-09T00:00:00Z' : null,
      });
    }

    if (url.pathname === '/rest/v1/rpc/get_email_daily_usage') {
      const count =
        state.sentTodayOverride ??
        state.rows.filter((r) => r.sent_at !== null).length;
      return Response.json([{ sent_today: count }]);
    }

    if (url.pathname === '/rest/v1/rpc/record_email_usage_sample') {
      const args = JSON.parse(String(init?.body ?? '{}')) as { p_amount: number };
      state.usageSamples.push(args.p_amount);
      return Response.json(null);
    }

    if (url.pathname === '/rest/v1/rpc/enqueue_email_delivery') {
      const args = JSON.parse(String(init?.body ?? '{}')) as {
        p_recipient_user_id: string;
        p_template_code: string;
        p_request_id: string;
        p_related_entity_id: string | null;
      };
      const existing = state.rows.find((r) => r.request_id === args.p_request_id);
      if (existing) {
        return Response.json([{ delivery_id: existing.id, status: existing.status, already_existed: true }]);
      }
      if (state.suppressedUserIds.has(args.p_recipient_user_id)) {
        return Response.json([{ delivery_id: null, status: 'suppressed', already_existed: false }]);
      }
      const row: OutboxRow = {
        id: `deliv-${state.rows.length + 1}`,
        recipient_user_id: args.p_recipient_user_id,
        template_code: args.p_template_code,
        request_id: args.p_request_id,
        related_entity_id: args.p_related_entity_id,
        status: 'queued',
        attempt_count: 0,
        next_attempt_at: null,
        lease_until: null,
        last_error_code: null,
        provider_message_id: null,
        sent_at: null,
        created_at: new Date().toISOString(),
      };
      state.rows.push(row);
      return Response.json([{ delivery_id: row.id, status: 'queued', already_existed: false }]);
    }

    if (url.pathname === '/rest/v1/rpc/lease_email_deliveries' || url.pathname === '/rest/v1/rpc/review_lease_outbox') {
      const review = url.pathname.endsWith('/review_lease_outbox');
      leaseCalls.push(review?'review':'legacy');
      if(review&&state.reviewLeaseFailure)return Response.json({message:'unavailable'},{status:503});
      if(review&&state.reviewLeaseMalformed)return Response.json([{id:'incomplete'}]);
      const args = JSON.parse(String(init?.body ?? '{}')) as {
        p_limit: number;
        p_lease_seconds: number;
        p_max_attempts: number;
        p_allow_non_critical: boolean;
      };
      if (!state.emailDispatchEnabled) return Response.json([]);

      const nowMs = Date.now();
      for (const r of state.rows) {
        if (r.status === 'sending' && r.lease_until && Date.parse(r.lease_until) <= nowMs && !r.provider_message_id) {
          const marker=reviewLeases.get(r.id);
          const recoverable=marker?.attempt===r.attempt_count&&marker.leaseUntil===r.lease_until
            &&!reviewPermits.has(r.id+':'+r.attempt_count);
          r.status = 'failed';
          r.lease_until = null;
          if(review){
            if(recoverable)r.attempt_count-=1;
            r.last_error_code=recoverable?'review_expired_before_permit':'review_delivery_unknown';
            r.next_attempt_at=recoverable?new Date(nowMs+5000).toISOString():null;
            reviewLeases.delete(r.id);
          }else{
            r.last_error_code='lease_expired';
            r.next_attempt_at=r.attempt_count<args.p_max_attempts?new Date(nowMs).toISOString():null;
          }
        }
        if ((r.status === 'queued' || r.status === 'failed') && state.suppressedUserIds.has(r.recipient_user_id)) {
          r.status = 'cancelled';
          r.last_error_code = 'recipient_suppressed';
          r.next_attempt_at = null;
        }
      }

      const critical = new Set(['security_alert', 'account_deletion_received']);
      const eligible = state.rows
        .filter((r) => {
          if (r.status !== 'queued' && r.status !== 'failed') return false;
          if (review && r.status==='failed' && r.next_attempt_at===null) return false;
          if (r.provider_message_id !== null) return false;
          if (r.attempt_count >= args.p_max_attempts) return false;
          if (r.next_attempt_at && Date.parse(r.next_attempt_at) > nowMs) return false;
          if (!args.p_allow_non_critical && !critical.has(r.template_code)) return false;
          return true;
        })
        .slice(0, args.p_limit);

      const leaseUntil = new Date(nowMs + args.p_lease_seconds * 1000).toISOString();
      for (const r of eligible) {
        r.status = 'sending';
        r.lease_until = leaseUntil;
        r.attempt_count += 1;
        if(review)reviewLeases.set(r.id,{attempt:r.attempt_count,leaseUntil});
      }
      return Response.json(eligible);
    }

    if(url.pathname==='/rest/v1/rpc/review_bound_outbox_permit'){
      const args=JSON.parse(String(init?.body)) as {p_delivery_id:string;p_attempt:number;p_lease_until:string};
      const r=state.rows.find(x=>x.id===args.p_delivery_id);
      if(!r||r.status!=='sending'||r.attempt_count!==args.p_attempt||r.lease_until!==args.p_lease_until)return Response.json('stale');
      const reply=state.permitReplies?.shift()??'allowed';
      if(reply==='allowed')reviewPermits.add(r.id+':'+r.attempt_count);
      return Response.json(reply==='allowed'?{status:reply,firstAt:state.firstAt??new Date().toISOString()}:reply);
    }
    if(url.pathname==='/rest/v1/rpc/review_defer_outbox'){
      const args=JSON.parse(String(init?.body)) as {p_delivery_id:string;p_attempt:number;p_lease_until:string;p_reason:string};
      const r=state.rows.find(x=>x.id===args.p_delivery_id);
      if(!r||r.status!=='sending'||r.attempt_count!==args.p_attempt||r.lease_until!==args.p_lease_until)return Response.json('stale');
      r.status='failed';r.attempt_count-=1;r.lease_until=null;r.next_attempt_at=new Date(Date.now()+3600000).toISOString();r.last_error_code=args.p_reason;
      return Response.json('deferred');
    }
    if (url.pathname === '/rest/v1/rpc/complete_email_delivery' || url.pathname === '/rest/v1/rpc/review_complete_outbox') {
      const args = JSON.parse(String(init?.body ?? '{}')) as {
        p_delivery_id: string;
        p_attempt?:number;
        p_lease_until?:string;
        p_outcome: 'sent' | 'retry' | 'failed' | 'cancelled';
        p_provider_message_id: string | null;
        p_error_code: string | null;
        p_next_attempt_at: string | null;
      };
      const row = state.rows.find((r) => r.id === args.p_delivery_id);
      if (!row) return Response.json([], { status: 400 });
      const review=url.pathname.endsWith('/review_complete_outbox');
      if(review&&(row.status!=='sending'||row.attempt_count!==args.p_attempt||row.lease_until!==args.p_lease_until))return Response.json(false);
      row.lease_until = null;
      if (args.p_outcome === 'sent') {
        row.status = 'sent';
        row.provider_message_id = args.p_provider_message_id;
        row.sent_at = new Date().toISOString();
        row.last_error_code = null;
        row.next_attempt_at = null;
      } else if (args.p_outcome === 'retry') {
        row.status = 'failed';
        row.last_error_code = args.p_error_code;
        row.next_attempt_at = args.p_next_attempt_at;
      } else if (args.p_outcome === 'failed') {
        row.status = 'failed';
        row.last_error_code = args.p_error_code;
        row.next_attempt_at = null;
      } else {
        row.status = 'cancelled';
        row.last_error_code = args.p_error_code;
        row.next_attempt_at = null;
      }
      if(review)return Response.json(true);
      return Response.json([
        {
          id: row.id,
          status: row.status,
          attempt_count: row.attempt_count,
          next_attempt_at: row.next_attempt_at,
        },
      ]);
    }

    return new Response('unexpected path', { status: 404 });
  };

  const ctx: SystemDbContext = {
    requestId: 'req-test-1',
    env: { ...env, ...{ REVIEW_EMAIL_HMAC: 'synthetic'.repeat(5) }, EMAIL_FROM_NOTICE:'ClassTime <notice@notify.class-time.app>', RESEND_API_KEY: 're_test_mock_key', SUPABASE_SECRET_KEY: 'sb_secret_test' },
    deps: { ...defaultDeps, fetch: fetchImpl, rateLimit: rateLimitFn },
  };

  return { ctx, resendCalls, leaseCalls };
}

const USER_1 = '11111111-1111-4111-8111-111111111111';
const USER_2 = '22222222-2222-4222-8222-222222222222';

describe('email outbox processing and abuse protection', () => {
  it('does not lease or send when email_dispatch flag is disabled', async () => {
    const state: MockState = {
      emailDispatchEnabled: false,
      rows: [
        {
          id: 'd1',
          recipient_user_id: USER_1,
          template_code: 'security_alert',
          request_id: 'req-1',
          related_entity_id: null,
          status: 'queued',
          attempt_count: 0,
          next_attempt_at: null,
          lease_until: null,
          last_error_code: null,
          provider_message_id: null,
          sent_at: null,
          created_at: '2026-12-09T00:00:00Z',
        },
      ],
      suppressedUserIds: new Set(),
      authEmails: new Map([[USER_1, { email: 'user1@example.test', confirmed: true }]]),
      usageSamples: [],
      resendResponses: [],
    };
    const { ctx, resendCalls } = createFakeEmailEnv(state);
    const res = await processEmailOutbox(ctx);
    expect(res.dispatched).toBe(false);
    expect(res.reason).toBe('flag_disabled');
    expect(resendCalls).toHaveLength(0);
    expect(state.rows[0]!.status).toBe('queued');
  });

  it('sends once per request_id with Idempotency-Key and avoids leaking raw email addresses in result', async () => {
    const state: MockState = {
      emailDispatchEnabled: true,
      rows: [],
      suppressedUserIds: new Set(),
      authEmails: new Map([[USER_1, { email: 'teacher@example.test', confirmed: true }]]),
      usageSamples: [],
      resendResponses: [{ ok: true, id: 're_sent_100' }],
    };
    const { ctx, resendCalls } = createFakeEmailEnv(state);

    const first = await enqueueEssentialEmail(ctx, {
      recipientUserId: USER_1,
      templateCode: 'security_alert',
      requestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    });
    const second = await enqueueEssentialEmail(ctx, {
      recipientUserId: USER_1,
      templateCode: 'security_alert',
      requestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    });
    expect(first.already_existed).toBe(false);
    expect(second.already_existed).toBe(true);
    expect(state.rows).toHaveLength(1);

    const result = await processEmailOutbox(ctx);
    expect(result).toMatchObject({ dispatched: true, leased: 1, sent: 1, retried: 0, failed: 0 });
    expect(JSON.stringify(result)).not.toContain('teacher@example.test');
    expect(resendCalls).toHaveLength(1);
    expect(resendCalls[0]!.idempotencyKey).toBe('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    expect(state.rows[0]!.status).toBe('sent');
    expect(state.rows[0]!.provider_message_id).toBe('re_sent_100');
  });

  it('reclaims expired leases and retries 429/5xx with backoff, while failing 4xx immediately', async () => {
    const state: MockState = {
      emailDispatchEnabled: true,
      rows: [
        {
          id: 'd-stale',
          recipient_user_id: USER_1,
          template_code: 'security_alert',
          request_id: 'req-stale',
          related_entity_id: null,
          status: 'sending',
          attempt_count: 1,
          next_attempt_at: null,
          lease_until: '2020-01-01T00:00:00Z',
          last_error_code: null,
          provider_message_id: null,
          sent_at: null,
          created_at: '2026-12-09T00:00:00Z',
        },
        {
          id: 'd-4xx',
          recipient_user_id: USER_2,
          template_code: 'service_notice',
          request_id: 'req-4xx',
          related_entity_id: null,
          status: 'queued',
          attempt_count: 0,
          next_attempt_at: null,
          lease_until: null,
          last_error_code: null,
          provider_message_id: null,
          sent_at: null,
          created_at: '2026-12-09T00:01:00Z',
        },
      ],
      suppressedUserIds: new Set(),
      authEmails: new Map([
        [USER_1, { email: 'u1@example.test', confirmed: true }],
        [USER_2, { email: 'u2@example.test', confirmed: true }],
      ]),
      usageSamples: [],
      resendResponses: [
        { ok: false, status: 429, name: 'rate_limit_exceeded', retryAfter: '120' },
        { ok: false, status: 422, name: 'validation_error' },
      ],
    };
    const { ctx } = createFakeEmailEnv(state);
    const fixedNow = new Date('2026-12-09T12:00:00Z');
    const result = await processEmailOutbox(ctx, { now: fixedNow });

    expect(result).toMatchObject({ dispatched: true, leased: 2, sent: 0, retried: 1, failed: 1 });
    // Stale lease reclaimed (attempt_count 1 -> 2) and scheduled for retry with backoff >= 300s (or Retry-After).
    expect(state.rows[0]!.status).toBe('failed');
    expect(state.rows[0]!.attempt_count).toBe(2);
    expect(state.rows[0]!.next_attempt_at).toBe('2026-12-09T12:05:00.000Z');
    // 4xx does not schedule a retry.
    expect(state.rows[1]!.status).toBe('failed');
    expect(state.rows[1]!.next_attempt_at).toBeNull();
  });

  it('defers non-critical notifications at 90% daily budget and pauses all sends at 100%', async () => {
    const state: MockState = {
      emailDispatchEnabled: true,
      sentTodayOverride: 77, // >= 90% of 85 (ceil(76.5) = 77)
      rows: [
        {
          id: 'd-noncrit',
          recipient_user_id: USER_2,
          template_code: 'lesson_published',
          request_id: 'req-noncrit',
          related_entity_id: null,
          status: 'queued',
          attempt_count: 0,
          next_attempt_at: null,
          lease_until: null,
          last_error_code: null,
          provider_message_id: null,
          sent_at: null,
          created_at: '2026-12-09T00:00:00Z',
        },
        {
          id: 'd-crit',
          recipient_user_id: USER_1,
          template_code: 'security_alert',
          request_id: 'req-crit',
          related_entity_id: null,
          status: 'queued',
          attempt_count: 0,
          next_attempt_at: null,
          lease_until: null,
          last_error_code: null,
          provider_message_id: null,
          sent_at: null,
          created_at: '2026-12-09T00:01:00Z',
        },
      ],
      suppressedUserIds: new Set(),
      authEmails: new Map([
        [USER_1, { email: 'u1@example.test', confirmed: true }],
        [USER_2, { email: 'u2@example.test', confirmed: true }],
      ]),
      usageSamples: [],
      resendResponses: [{ ok: true, id: 're_crit_1' }],
    };
    const { ctx, resendCalls } = createFakeEmailEnv(state);
    const at90 = await processEmailOutbox(ctx);
    expect(at90.leased).toBe(1);
    expect(at90.sent).toBe(1);
    expect(state.rows[0]!.status).toBe('queued');
    expect(state.rows[1]!.status).toBe('sent');

    state.sentTodayOverride = 85; // 100% of 85
    const at100 = await processEmailOutbox(ctx);
    expect(at100.dispatched).toBe(false);
    expect(at100.reason).toBe('budget_exhausted');
    expect(resendCalls).toHaveLength(1);
  });

  it('rejects deferred billing, Auth-managed templates, and rate-limited enqueue requests', async () => {
    const state: MockState = {
      emailDispatchEnabled: true,
      rows: [],
      suppressedUserIds: new Set(),
      authEmails: new Map(),
      usageSamples: [],
      resendResponses: [],
    };
    const { ctx } = createFakeEmailEnv(state, async () => false);

    await expect(
      enqueueEssentialEmail(ctx, {
        recipientUserId: USER_1,
        templateCode: 'trial_ending',
        requestId: 'req-bill',
      }),
    ).rejects.toMatchObject({ code: 'forbidden', status: 403 });

    await expect(
      enqueueEssentialEmail(ctx, {
        recipientUserId: USER_1,
        templateCode: 'password_reset',
        requestId: 'req-auth',
      }),
    ).rejects.toMatchObject({ code: 'invalid_request', status: 400 });

    await expect(
      enqueueEssentialEmail(ctx, {
        recipientUserId: USER_1,
        templateCode: 'security_alert',
        requestId: 'req-rl',
      }),
    ).rejects.toBeInstanceOf(ApiError);
  });
});

describe('review outbox lease-bound permit and deferral',()=>{
  async function fixture(permitReplies:string[]){
    const state:MockState={emailDispatchEnabled:true,rows:[],suppressedUserIds:new Set(),
      authEmails:new Map([[USER_1,{email:'review@example.invalid',confirmed:true}]]),usageSamples:[],resendResponses:[],permitReplies};
    const f=createFakeEmailEnv(state);
    await enqueueEssentialEmail(f.ctx,{recipientUserId:USER_1,templateCode:'security_alert',requestId:crypto.randomUUID()});
    return {...f,state};
  }
  it('budget and disabled deferral preserve attempt count, including final attempt',async()=>{
    for(const status of ['budget_exhausted','disabled']){
      const f=await fixture([status]);f.state.rows[0]!.attempt_count=4;
      const r=await processEmailOutbox(f.ctx,{},true);
      expect(r).toMatchObject({deferred:1,retried:0,sent:0,failed:0});
      expect(f.resendCalls).toHaveLength(0);expect(f.state.rows[0]).toMatchObject({status:'failed',attempt_count:4,lease_until:null});
      expect(f.state.rows[0]!.next_attempt_at).not.toBeNull();
      // Simulate passage of time, then actual provider attempt.
      f.state.rows[0]!.next_attempt_at='2020-01-01T00:00:00Z';f.state.permitReplies=['allowed'];
      expect(await processEmailOutbox(f.ctx,{},true)).toMatchObject({sent:1,deferred:0});
      expect(f.state.rows[0]!.attempt_count).toBe(5);
    }
  });
  it('stale or duplicate permit does not send or complete another worker lease',async()=>{
    for(const status of ['stale','duplicate']){
      const f=await fixture([status]);const r=await processEmailOutbox(f.ctx,{},true);
      expect(r).toMatchObject({sent:0,deferred:0,retried:0,cancelled:0});
      expect(f.resendCalls).toHaveLength(0);
      expect(f.state.rows[0]).toMatchObject({status:'sending',attempt_count:1});
    }
  });
  it('binds the original recipient and serialized content to the request', async()=>{
    const {ctx}=await fixture([]);
    const msg={to:'a@example.invalid',subject:'subject',html:'html',text:'text',requestId:'id',templateCode:'security_alert'};
    const first=await reviewFingerprint(ctx,msg);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(await reviewFingerprint(ctx,msg)).toBe(first);
    for(const key of Object.keys(msg)){
      expect(await reviewFingerprint(ctx,{...msg,[key]:'different'})).not.toBe(first);
    }
    ctx.env.EMAIL_REPLY_TO='support@example.invalid';
    expect(await reviewFingerprint(ctx,msg)).not.toBe(first);
    ctx.env.EMAIL_FROM_NOTICE='notice@notify.class-time.app.example.invalid';
    await expect(processEmailOutbox(ctx,{},true)).rejects.toBeInstanceOf(ApiError);
  });
  it('quarantines unknown results and never schedules at the deadline',async()=>{
    for(const timeout of [true,false]){
      const f=await fixture([]);
      const now=new Date();
      f.state.firstAt=new Date(now.getTime()-(23*60+54)*60_000).toISOString();
      f.state.resendResponses=[timeout?{ok:false,status:0,throwError:new Error()}:{ok:false,status:503}];
      expect(await processEmailOutbox(f.ctx,{now},true)).toMatchObject({failed:1,retried:0});
      expect(f.state.rows[0]).toMatchObject({next_attempt_at:null,last_error_code:'review_delivery_unknown'});
    }
  });
  it('retries only identified rate limits among 429 responses',async()=>{
    for(const name of ['daily_quota_exceeded','monthly_quota_exceeded','unknown','rate_limit_exceeded']){
      const f=await fixture([]);
      f.state.resendResponses=[{ok:false,status:429,name}];
      expect((await processEmailOutbox(f.ctx,{},true)).retried).toBe(name==='rate_limit_exceeded'?1:0);
    }
  });
  it('actual provider error still consumes attempt and schedules retry',async()=>{
    const f=await fixture(['allowed']);f.state.resendResponses=[{ok:false,status:503}];
    expect(await processEmailOutbox(f.ctx,{},true)).toMatchObject({retried:1,deferred:0});
    expect(f.resendCalls).toHaveLength(1);expect(f.state.rows[0]).toMatchObject({status:'failed',attempt_count:1});
  });
});

describe('review recovery Worker wiring',()=>{
  function setup(){
    const state:MockState={emailDispatchEnabled:true,rows:[],suppressedUserIds:new Set(),
      authEmails:new Map([[USER_1,{email:'review@example.invalid',confirmed:true}]]),usageSamples:[],resendResponses:[]};
    return {...createFakeEmailEnv(state),state};
  }
  async function enqueue(f:ReturnType<typeof setup>){
    await enqueueEssentialEmail(f.ctx,{recipientUserId:USER_1,templateCode:'security_alert',requestId:crypto.randomUUID()});
    return f.state.rows.at(-1)!;
  }
  it('keeps legacy mode separate and fails closed on recovery RPC errors or invalid data',async()=>{
    const f=setup();await enqueue(f);
    f.state.reviewLeaseFailure=true;
    await expect(processEmailOutbox(f.ctx,{},true)).rejects.toBeInstanceOf(ApiError);
    f.state.reviewLeaseFailure=false;f.state.reviewLeaseMalformed=true;
    await expect(processEmailOutbox(f.ctx,{},true)).rejects.toBeInstanceOf(ApiError);
    expect(f.leaseCalls).toEqual(['review','review']);
    expect(f.resendCalls).toHaveLength(0);
    expect(f.state.rows[0]!.status).toBe('queued');
    expect(await processEmailOutbox(f.ctx)).toMatchObject({sent:1});
    expect(f.leaseCalls).toEqual(['review','review','legacy']);
  });
  it('does not resend unknown leases or terminal failures; only restores proven unspent attempts',async()=>{
    const f=setup();
    const safe=await enqueue(f),reserved=await enqueue(f),legacy=await enqueue(f);
    const expired='2020-01-01T00:00:00Z';
    for(const r of [safe,reserved,legacy])Object.assign(r,{status:'sending',attempt_count:1,lease_until:expired});
    f.state.reviewLeases!.set(safe.id,{attempt:1,leaseUntil:expired});
    f.state.reviewLeases!.set(reserved.id,{attempt:1,leaseUntil:expired});
    f.state.reviewPermits!.add(reserved.id+':1');
    const terminal=await enqueue(f);
    Object.assign(terminal,{status:'failed',attempt_count:1,next_attempt_at:null,last_error_code:'resend_http_422'});
    expect(await processEmailOutbox(f.ctx,{},true)).toMatchObject({leased:0,sent:0});
    expect(safe).toMatchObject({status:'failed',attempt_count:0,last_error_code:'review_expired_before_permit'});
    for(const r of [reserved,legacy])expect(r).toMatchObject({status:'failed',attempt_count:1,next_attempt_at:null,last_error_code:'review_delivery_unknown'});
    expect(f.state.reviewPermits!.has(reserved.id+':1')).toBe(true);
    expect(f.resendCalls).toHaveLength(0);
    safe.next_attempt_at=expired;
    expect(await processEmailOutbox(f.ctx,{},true)).toMatchObject({leased:1,sent:1});
    expect(safe.attempt_count).toBe(1);
    expect(f.resendCalls.map(x=>x.idempotencyKey)).toEqual([safe.request_id]);
    expect(terminal.status).toBe('failed');
  });
  it('does not re-lease an actual permanent provider failure on the next run',async()=>{
    const f=setup();const r=await enqueue(f);
    f.state.resendResponses=[{ok:false,status:422}];
    expect(await processEmailOutbox(f.ctx,{},true)).toMatchObject({failed:1});
    expect(r.next_attempt_at).toBeNull();
    expect(await processEmailOutbox(f.ctx,{},true)).toMatchObject({leased:0,sent:0});
    expect(f.resendCalls).toHaveLength(1);
  });
});

it('validates provider evidence against trusted account and environment, independent of UTC month',async()=>{
  const scope={account:'synthetic',environment:'fixture'};
  const now=Date.parse('2026-12-13T10:00:00Z');
  const valid={...scope,source:'resend',observedFrom:now-1,observedAt:now,
    daily:{used:8,limit:100,resetAt:'2026-12-13T23:59:59.999Z'},
    monthly:{used:6,limit:3000,resetAt:'2027-01-07T14:36:53.606Z'}};
  const read=(change:object)=>collectReviewUsage(async()=>({...valid,...change}),scope,()=>now);
  expect(await read({})).toMatchObject({daily_used:8,monthly_used:6,monthly_reset_at:valid.monthly.resetAt});
  for(const invalid of [{source:'other'},{account:'other'},{environment:'other'},{observedAt:now+1},
    {observedFrom:now-300000,observedAt:now-300000},{daily:{...valid.daily,used:-1}},
    {monthly:{...valid.monthly,limit:4000}},{daily:{...valid.daily,resetAt:new Date(now).toISOString()}}]){
    expect(await read(invalid)).toBeNull();
  }
  expect(await collectReviewUsage(async()=>{throw new Error()},scope)).toBeNull();
});
