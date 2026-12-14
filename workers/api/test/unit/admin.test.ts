import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import {
  AdminErrorLogItem,
  AdminFeatureFlag,
  AdminOverview,
  AdminPrivacyRequest,
  AdminSupportTicketDetail,
  AdminUserRestrictionResult,
  AdminUserSummary,
  ErrorResponse,
  ServiceAnnouncement,
  ServiceIncident,
  SupportMessage,
  dataEnvelope,
} from '../../../../packages/api-contract/src/index.ts';
import { bearer, makeTestApp } from '../helpers/app.ts';
import { OTHER_USER_ID, ORG_ID, fakeDb } from '../helpers/fake-db.ts';
import { TEST_USER_ID, validClaims } from '../helpers/tokens.ts';

const serverEnv = () => ({ ...env, SUPABASE_SECRET_KEY: 'sb_secret_test' } as Env);
const INC_ID = '11111111-1111-4111-8111-111111111111';
const UPD_ID = '22222222-2222-4222-8222-222222222222';
const ANN_ID = '33333333-3333-4333-8333-333333333333';
const TICKET_ID = '44444444-4444-4444-8444-444444444444';
const MSG_ID = '55555555-5555-4555-8555-555555555555';
const PRIV_ID = '66666666-6666-4666-8666-666666666666';
const IDEMP_1 = '77777777-7777-4777-8777-777777777777';
const NOW = '2026-12-09T10:00:00.000Z';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED_AUDIT_KEYS = new Set([
  'count',
  'duration_ms',
  'attempt',
  'size_bytes',
  'revision',
  'success',
  'retry',
  'redacted',
  'reason_code',
]);

function jsonReq(method: string, body: unknown, headers: Record<string, string>): RequestInit {
  const text = JSON.stringify(body);
  return {
    method,
    body: text,
    headers: { ...headers, 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(text)) },
  };
}

function assertValidAuditEntry(entry: Record<string, unknown>) {
  expect(entry['action']).toMatch(/^[a-z][a-z0-9_.:-]{0,99}$/);
  expect(entry['target_type']).toMatch(/^[a-z][a-z0-9_.:-]{0,99}$/);
  if (entry['target_id'] !== null) {
    expect(String(entry['target_id'])).toMatch(UUID_RE);
  }
  const details = entry['details'] as Record<string, unknown>;
  for (const key of Object.keys(details)) {
    expect(ALLOWED_AUDIT_KEYS.has(key), `disallowed audit detail key: ${key}`).toBe(true);
  }
}

describe('minimal admin API (/v1/admin/*)', () => {
  it('blocks unauthenticated, revoked-session, student, teacher, and org-admin callers', async () => {
    const auditInserts: Record<string, unknown>[] = [];
    const db = fakeDb(
      {
        roles: ['teacher'],
        memberships: [{ organization_id: ORG_ID }],
      },
      {
        'POST /rest/v1/audit_logs': (call) => {
          auditInserts.push(call.body as Record<string, unknown>);
          return new Response(null, { status: 201 });
        },
      },
    );

    const app = await makeTestApp({ fetch: db.fetch });

    // 1. No token -> 401
    const noAuthRes = await app.request('/v1/admin/overview', {}, serverEnv());
    expect(noAuthRes.status).toBe(401);

    // 2. Teacher (and org member) -> 403 + denied audit log
    const teacherAuth = bearer(await app.signer.sign(validClaims()));
    const teacherRes = await app.request('/v1/admin/overview', { headers: teacherAuth }, serverEnv());
    expect(teacherRes.status).toBe(403);
    expect(ErrorResponse.parse(await teacherRes.json()).error.code).toBe('forbidden');
    expect(auditInserts.length).toBeGreaterThanOrEqual(1);
    expect(auditInserts[0]?.['action']).toBe('admin.access.denied');
    expect(auditInserts[0]?.['result']).toBe('denied');
    assertValidAuditEntry(auditInserts[0]!);

    // 3. Student -> 403
    db.state.roles = ['student'];
    const studentRes = await app.request('/v1/admin/feature-flags', { headers: teacherAuth }, serverEnv());
    expect(studentRes.status).toBe(403);

    // 4. Revoked session even with admin role -> 401 session_revoked
    db.state.roles = ['admin'];
    db.state.live = false;
    const revokedRes = await app.request('/v1/admin/overview', { headers: teacherAuth }, serverEnv());
    expect(revokedRes.status).toBe(401);
    expect(ErrorResponse.parse(await revokedRes.json()).error.code).toBe('session_revoked');
  });

  it('denies another valid admin and missing/invalid owner binding without removing the DB admin check', async () => {
    const db = fakeDb({ roles: ['admin'] }, { 'POST /rest/v1/audit_logs': () => new Response(null, { status: 201 }) });
    const app = await makeTestApp({ fetch: db.fetch });
    const owner = bearer(await app.signer.sign(validClaims()));
    const other = bearer(await app.signer.sign(validClaims({ sub: OTHER_USER_ID, user_metadata: { role: 'admin', ownerId: TEST_USER_ID } })));
    const binding = serverEnv();
    expect((await app.request('/v1/admin/overview', { headers: other }, binding)).status).toBe(403);
    expect((await app.request('/v1/admin/overview', { headers: owner }, { ...binding, PRIVATE_CLASSROOM_OWNER_ID: '' })).status).toBe(403);
    expect((await app.request('/v1/admin/overview', { headers: owner }, { ...binding, PRIVATE_CLASSROOM_OWNER_ID: TEST_USER_ID + ',' + OTHER_USER_ID })).status).toBe(403);
    const missing = { ...binding };
    delete missing.PRIVATE_CLASSROOM_OWNER_ID;
    expect((await app.request('/v1/admin/overview', { headers: owner }, missing)).status).toBe(403);
    expect(db.callsTo('GET', '/rest/v1/user_roles')).toHaveLength(0);
    db.state.roles = ['teacher'];
    expect((await app.request('/v1/admin/overview', { headers: owner }, binding)).status).toBe(403);
    expect(db.callsTo('GET', '/rest/v1/user_roles')).toHaveLength(1);
  });

  it('serves overview & redacted error logs and enforces audit logs on operational mutations', async () => {
    const auditInserts: Record<string, unknown>[] = [];
    const db = fakeDb(
      { roles: ['admin'] },
      {
        'GET /rest/v1/operations_queue_summary': () =>
          Response.json([
            {
              support_pending: 2,
              support_waiting_user: 1,
              email_pending: 0,
              email_stale_sends: 0,
              stale_jobs: 0,
              active_incidents: 1,
              budget_alerts: 1,
            },
          ]),
        'GET /rest/v1/service_budget_status': () =>
          Response.json([
            {
              id: INC_ID,
              component_code: 'storage',
              metric: 'storage_bytes',
              unit: 'bytes',
              period_start: NOW,
              period_end: '2026-12-10T00:00:00.000Z',
              source: 'internal',
              limit_amount: 10_000_000_000,
              warning_percent: 80,
              observed_amount: 8_500_000_000,
              collected_at: NOW,
              budget_status: 'warning',
            },
          ]),
        'GET /rest/v1/service_components': () =>
          Response.json([{ code: 'api', name: 'ClassTime API', status: 'operational', observed_at: NOW }]),
        'GET /rest/v1/profiles': () =>
          Response.json([{ id: TEST_USER_ID, display_name: '운영자', locale: 'ko-KR', created_at: NOW }]),
        'GET /rest/v1/publications': () => Response.json([{ id: INC_ID }]),
        'GET /rest/v1/storage_objects': () => Response.json([{ size_bytes: 1024 }]),
        'GET /rest/v1/audit_logs': () => Response.json([]),
        'GET /rest/v1/automation_runs': () =>
          Response.json([
            {
              id: UPD_ID,
              job_code: 'daily_usage_collect',
              status: 'failed',
              error_code: 'timeout',
              started_at: NOW,
              finished_at: NOW,
            },
          ]),
        'GET /rest/v1/email_deliveries': () =>
          Response.json([
            {
              id: MSG_ID,
              template_code: 'signup_verify',
              status: 'failed',
              attempt_count: 2,
              last_error_code: 'provider_error',
              updated_at: NOW,
            },
          ]),
        'PATCH /rest/v1/service_feature_flags': (call) => {
          const code = call.url.searchParams.get('code')?.replace(/^eq\./, '') ?? 'maintenance_mode';
          return Response.json([
            {
              code,
              description: '유지보수 모드',
              enabled: Boolean((call.body as Record<string, unknown>)['enabled']),
              updated_by: TEST_USER_ID,
              updated_at: NOW,
            },
          ]);
        },
        'POST /rest/v1/service_incidents': (call) =>
          Response.json([
            {
              id: INC_ID,
              component_code: (call.body as Record<string, unknown>)['component_code'],
              title: (call.body as Record<string, unknown>)['title'],
              severity: (call.body as Record<string, unknown>)['severity'],
              status: 'investigating',
              public_visible: true,
              opened_at: NOW,
              resolved_at: null,
            },
          ]),
        'PATCH /rest/v1/service_incidents': () =>
          Response.json([
            {
              id: INC_ID,
              component_code: 'database',
              title: 'DB 지연',
              severity: 'major',
              status: 'resolved',
              public_visible: true,
              opened_at: NOW,
              resolved_at: NOW,
            },
          ]),
        'GET /rest/v1/service_incident_updates': () => Response.json([]),
        'POST /rest/v1/service_announcements': (call) =>
          Response.json([
            {
              id: ANN_ID,
              title: (call.body as Record<string, unknown>)['title'],
              body: (call.body as Record<string, unknown>)['body'],
              audience: 'all',
              kind: 'maintenance',
              status: 'published',
              starts_at: NOW,
              ends_at: null,
              updated_by: TEST_USER_ID,
              updated_at: NOW,
            },
          ]),
        'POST /rest/v1/audit_logs': (call) => {
          const body = call.body as Record<string, unknown>;
          assertValidAuditEntry(body);
          auditInserts.push(body);
          return new Response(null, { status: 201 });
        },
      },
    );

    const app = await makeTestApp({ fetch: db.fetch });
    const adminAuth = bearer(await app.signer.sign(validClaims()));

    // Overview
    const ovRes = await app.request('/v1/admin/overview', { headers: adminAuth }, serverEnv());
    expect(ovRes.status).toBe(200);
    const overview = dataEnvelope(AdminOverview).parse(await ovRes.json());
    expect(overview.data.metrics.registeredUsers).toBe(1);
    expect(overview.data.metrics.totalStorageBytes).toBe(1024);
    expect(overview.data.abuseIndicators.some((i) => i.code === 'free_tier_budget_alert')).toBe(true);

    // Error logs
    const errRes = await app.request('/v1/admin/errors', { headers: adminAuth }, serverEnv());
    expect(errRes.status).toBe(200);
    const errJson = (await errRes.json()) as { data: unknown[] };
    expect(errJson.data.length).toBeGreaterThanOrEqual(2);
    AdminErrorLogItem.parse(errJson.data[0]);

    // Toggle maintenance_mode -> 200 + audit_logs
    const flagRes = await app.request(
      '/v1/admin/feature-flags/maintenance_mode',
      jsonReq('PATCH', { enabled: true }, adminAuth),
      serverEnv(),
    );
    expect(flagRes.status).toBe(200);
    expect(dataEnvelope(AdminFeatureFlag).parse(await flagRes.json()).data.enabled).toBe(true);

    // Block payment_checkout activation -> 403 payment_disabled + denied audit log
    const payRes = await app.request(
      '/v1/admin/feature-flags/payment_checkout',
      jsonReq('PATCH', { enabled: true }, adminAuth),
      serverEnv(),
    );
    expect(payRes.status).toBe(403);
    expect(ErrorResponse.parse(await payRes.json()).error.code).toBe('payment_disabled');

    // Protected flags cannot be enabled via the generic admin API. Disabling an
    // already-enabled automatic operation remains possible as an emergency stop.
    const patchCount = db.callsTo('PATCH', '/rest/v1/service_feature_flags').length;
    for (const [code, enabled] of [
      ['email_dispatch', true],
      ['automatic_storage_cleanup', true],
      ['free_launch_mode', false],
      ['free_launch_mode', true],
    ] as const) {
      const denied = await app.request(
        '/v1/admin/feature-flags/' + code, jsonReq('PATCH', { enabled }, adminAuth), serverEnv(),
      );
      expect(denied.status, code).toBe(403);
      expect(ErrorResponse.parse(await denied.json()).error.code).toBe('forbidden');
      expect(auditInserts.some(a => a['target_type'] === 'feature_flag.' + code && a['result'] === 'denied')).toBe(true);
    }
    expect(db.callsTo('PATCH', '/rest/v1/service_feature_flags')).toHaveLength(patchCount);
    for (const code of ['email_dispatch', 'automatic_storage_cleanup']) {
      const stopped = await app.request(
        '/v1/admin/feature-flags/' + code, jsonReq('PATCH', { enabled: false }, adminAuth), serverEnv(),
      );
      expect(stopped.status, code).toBe(200);
      expect(dataEnvelope(AdminFeatureFlag).parse(await stopped.json()).data.enabled).toBe(false);
    }

    // Create & resolve incident
    const incCreate = await app.request(
      '/v1/admin/incidents',
      jsonReq('POST', { componentCode: 'database', title: 'DB 지연', severity: 'major' }, adminAuth),
      serverEnv(),
    );
    expect(incCreate.status).toBe(201);
    dataEnvelope(ServiceIncident).parse(await incCreate.json());

    const incPatch = await app.request(
      `/v1/admin/incidents/${INC_ID}`,
      jsonReq('PATCH', { status: 'resolved' }, adminAuth),
      serverEnv(),
    );
    expect(incPatch.status).toBe(200);
    expect(dataEnvelope(ServiceIncident).parse(await incPatch.json()).data.status).toBe('resolved');

    // Create announcement
    const annRes = await app.request(
      '/v1/admin/announcements',
      jsonReq('POST', { title: '점검', body: '안내', kind: 'maintenance' }, adminAuth),
      serverEnv(),
    );
    expect(annRes.status).toBe(201);
    dataEnvelope(ServiceAnnouncement).parse(await annRes.json());

    expect(auditInserts.some((a) => a['action'] === 'feature_flag.update' && a['result'] === 'success')).toBe(true);
    expect(auditInserts.some((a) => a['action'] === 'feature_flag.update' && a['result'] === 'denied')).toBe(true);
    expect(auditInserts.some((a) => a['action'] === 'incident.create')).toBe(true);
    expect(auditInserts.some((a) => a['action'] === 'incident.update')).toBe(true);
    expect(auditInserts.some((a) => a['action'] === 'announcement.create')).toBe(true);
  });

  it('enforces user restriction guards, ticket replies, and privacy request transitions with audit logs', async () => {
    const auditInserts: Record<string, unknown>[] = [];
    const db = fakeDb(
      { roles: ['admin'] },
      {
        'GET /rest/v1/user_roles': (call) => {
          const userId = call.url.searchParams.get('user_id');
          if (userId === `eq.${OTHER_USER_ID}`) return Response.json([{ role: 'student' }]);
          return Response.json([{ role: 'admin' }]);
        },
        'PUT /auth/v1/admin/users/9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d': () => Response.json({ id: OTHER_USER_ID }),
        'PATCH /rest/v1/support_tickets': () =>
          Response.json([
            {
              id: TICKET_ID,
              requester_id: OTHER_USER_ID,
              category: 'bug',
              subject: '오류 제보',
              status: 'in_progress',
              priority: 0,
              assigned_admin_id: TEST_USER_ID,
              created_at: NOW,
              updated_at: NOW,
              resolved_at: null,
              closed_at: null,
            },
          ]),
        'GET /rest/v1/support_tickets': () =>
          Response.json([
            {
              id: TICKET_ID,
              requester_id: OTHER_USER_ID,
              category: 'bug',
              subject: '오류 제보',
              status: 'in_progress',
              priority: 0,
              assigned_admin_id: TEST_USER_ID,
              created_at: NOW,
              updated_at: NOW,
              resolved_at: null,
              closed_at: null,
            },
          ]),
        'GET /rest/v1/support_messages': () =>
          Response.json([
            {
              id: MSG_ID,
              ticket_id: TICKET_ID,
              sender_kind: 'admin',
              visibility: 'customer',
              body: '확인 중입니다.',
              created_at: NOW,
            },
          ]),
        'POST /rest/v1/support_messages': (call) =>
          Response.json([
            {
              id: MSG_ID,
              ticket_id: TICKET_ID,
              sender_kind: 'admin',
              visibility: (call.body as Record<string, unknown>)['visibility'],
              body: (call.body as Record<string, unknown>)['body'],
              created_at: NOW,
            },
          ]),
        'PATCH /rest/v1/privacy_requests': () =>
          Response.json([
            {
              id: PRIV_ID,
              subject_user_id: OTHER_USER_ID,
              request_id: IDEMP_1,
              kind: 'deletion',
              status: 'completed',
              verified_by: TEST_USER_ID,
              verified_at: NOW,
              resolved_by: TEST_USER_ID,
              resolved_at: NOW,
              resolution_code: 'fulfilled',
              created_at: NOW,
              updated_at: NOW,
            },
          ]),
        'POST /rest/v1/audit_logs': (call) => {
          const body = call.body as Record<string, unknown>;
          assertValidAuditEntry(body);
          auditInserts.push(body);
          return new Response(null, { status: 201 });
        },
      },
    );

    const app = await makeTestApp({ fetch: db.fetch });
    const adminAuth = bearer(await app.signer.sign(validClaims()));

    // Self-suspension blocked -> 409
    const selfRes = await app.request(
      `/v1/admin/users/${TEST_USER_ID}:suspend`,
      jsonReq('POST', { reason: 'self' }, adminAuth),
      serverEnv(),
    );
    expect(selfRes.status).toBe(409);

    // Suspend student -> 200 + Auth Admin PUT + audit log
    const suspRes = await app.request(
      `/v1/admin/users/${OTHER_USER_ID}:suspend`,
      jsonReq('POST', { reason: 'abuse' }, adminAuth),
      serverEnv(),
    );
    expect(suspRes.status).toBe(200);
    expect(dataEnvelope(AdminUserRestrictionResult).parse(await suspRes.json()).data.suspended).toBe(true);

    // Unsuspend student -> 200
    const unsuspRes = await app.request(
      `/v1/admin/users/${OTHER_USER_ID}:unsuspend`,
      { method: 'POST', headers: adminAuth },
      serverEnv(),
    );
    expect(unsuspRes.status).toBe(200);
    expect(dataEnvelope(AdminUserRestrictionResult).parse(await unsuspRes.json()).data.suspended).toBe(false);

    // Update support ticket & post reply
    const ticketPatch = await app.request(
      `/v1/admin/support-tickets/${TICKET_ID}`,
      jsonReq('PATCH', { status: 'in_progress', assignToMe: true }, adminAuth),
      serverEnv(),
    );
    expect(ticketPatch.status).toBe(200);
    dataEnvelope(AdminSupportTicketDetail).parse(await ticketPatch.json());

    const msgPost = await app.request(
      `/v1/admin/support-tickets/${TICKET_ID}/messages`,
      jsonReq('POST', { body: '조치 완료했습니다.', visibility: 'customer' }, { ...adminAuth, 'Idempotency-Key': IDEMP_1 }),
      serverEnv(),
    );
    expect(msgPost.status).toBe(201);
    dataEnvelope(SupportMessage).parse(await msgPost.json());

    // Privacy request completion
    const privPatch = await app.request(
      `/v1/admin/privacy-requests/${PRIV_ID}`,
      jsonReq('PATCH', { status: 'completed', resolutionCode: 'fulfilled' }, adminAuth),
      serverEnv(),
    );
    expect(privPatch.status).toBe(200);
    expect(dataEnvelope(AdminPrivacyRequest).parse(await privPatch.json()).data.status).toBe('completed');

    expect(auditInserts.some((a) => a['action'] === 'user.suspend')).toBe(true);
    expect(auditInserts.some((a) => a['action'] === 'user.unsuspend')).toBe(true);
    expect(auditInserts.some((a) => a['action'] === 'support_ticket.update')).toBe(true);
    expect(auditInserts.some((a) => a['action'] === 'support_ticket.reply')).toBe(true);
    expect(auditInserts.some((a) => a['action'] === 'privacy_request.update')).toBe(true);
  });
  it('lists every account with role filter, paging and sign-in state, without emails', async () => {
    const STUDENT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const TEACHER_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const profileRows = [
      { id: STUDENT_A, display_name: '학생 A', locale: 'ko-KR', created_at: NOW },
      { id: TEACHER_B, display_name: '교사 B', locale: 'ko-KR', created_at: NOW },
    ];
    const roleRows = [
      { user_id: STUDENT_A, role: 'student' },
      { user_id: TEACHER_B, role: 'teacher' },
    ];
    const db = fakeDb(
      { roles: ['admin'] },
      {
        'GET /rest/v1/user_roles': (call) => {
          const userId = call.url.searchParams.get('user_id');
          const role = call.url.searchParams.get('role');
          // The caller's own admin check.
          if (userId === `eq.${TEST_USER_ID}`) return Response.json([{ role: 'admin' }]);
          if (role) return Response.json(roleRows.filter((row) => `eq.${row.role}` === role).map((row) => ({ user_id: row.user_id })));
          if (userId?.startsWith('in.')) return Response.json(roleRows.filter((row) => userId.includes(row.user_id)));
          return Response.json(roleRows.map((row) => ({ user_id: row.user_id })));
        },
        'GET /rest/v1/profiles': (call) => {
          const id = call.url.searchParams.get('id');
          const limit = Number(call.url.searchParams.get('limit'));
          const offset = Number(call.url.searchParams.get('offset') ?? 0);
          let rows = profileRows;
          if (id?.startsWith('in.')) rows = rows.filter((row) => id.includes(row.id));
          if (id?.startsWith('not.in.')) rows = rows.filter((row) => !id.includes(row.id));
          return Response.json(rows.slice(offset, offset + limit));
        },
        'GET /auth/v1/admin/users': () =>
          Response.json({
            users: [
              { id: STUDENT_A, email: 'student@example.test', banned_until: '2126-01-01T00:00:00Z', email_confirmed_at: NOW, last_sign_in_at: NOW },
              { id: TEACHER_B, email: 'teacher@example.test', banned_until: null, email_confirmed_at: null, last_sign_in_at: null },
            ],
          }),
      },
    );
    const app = await makeTestApp({ fetch: db.fetch });
    const adminAuth = bearer(await app.signer.sign(validClaims()));
    const list = async (query: string) => {
      const res = await app.request(`/v1/admin/users${query}`, { headers: adminAuth }, serverEnv());
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).not.toContain('@example.test');
      return JSON.parse(text) as { data: unknown[]; page: { nextCursor: string | null } };
    };

    // Everyone, with ban / email confirmation / last sign-in from Auth.
    const all = await list('');
    const users = all.data.map((item) => AdminUserSummary.parse(item));
    expect(users.map((u) => u.displayName)).toEqual(['학생 A', '교사 B']);
    expect(users[0]).toMatchObject({ roles: ['student'], suspended: true, emailConfirmed: true, lastSignInAt: NOW });
    expect(users[1]).toMatchObject({ roles: ['teacher'], suspended: false, emailConfirmed: false, lastSignInAt: null });
    expect(all.page.nextCursor).toBeNull();

    // Role filter.
    const teachers = await list('?role=teacher');
    expect(teachers.data.map((u) => (u as { id: string }).id)).toEqual([TEACHER_B]);
    const noRole = await list('?role=none');
    expect(noRole.data).toEqual([]);

    // Paging: a full page returns a cursor that continues after it.
    const first = await list('?limit=1');
    expect(first.data).toHaveLength(1);
    expect(first.page.nextCursor).toBeTruthy();
    const second = await list(`?limit=1&cursor=${first.page.nextCursor}`);
    expect((second.data[0] as { id: string }).id).toBe(TEACHER_B);

    const badRole = await app.request('/v1/admin/users?role=owner', { headers: adminAuth }, serverEnv());
    expect(badRole.status).toBe(400);
    const badCursor = await app.request('/v1/admin/users?cursor=abc$', { headers: adminAuth }, serverEnv());
    expect(badCursor.status).toBe(400);
  });

  it('still lists accounts when Supabase Auth cannot be read', async () => {
    const db = fakeDb(
      { roles: ['admin'] },
      {
        'GET /rest/v1/profiles': () => Response.json([{ id: OTHER_USER_ID, display_name: '학생', locale: 'ko-KR', created_at: NOW }]),
        'GET /auth/v1/admin/users': () => new Response('{}', { status: 500 }),
      },
    );
    const app = await makeTestApp({ fetch: db.fetch });
    const adminAuth = bearer(await app.signer.sign(validClaims()));
    const res = await app.request('/v1/admin/users', { headers: adminAuth }, serverEnv());
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: Record<string, unknown>[] };
    expect(body.data[0]?.['displayName']).toBe('학생');
    expect(body.data[0]).not.toHaveProperty('suspended');
  });
});
