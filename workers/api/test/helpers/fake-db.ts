import { TEST_SESSION_ID, TEST_USER_ID } from './tokens.ts';

/**
 * Fake Supabase for Phase 3 tests: PostgREST tables, RPCs and the Auth logout endpoint. Every call is recorded
 * (URL, headers, parsed body) so tests can assert which key was used and which actor filter was sent.
 * Synthetic data only — no real names or e-mail addresses.
 */

export const OTHER_USER_ID = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
export const PERSONAL_ACCOUNT_ID = '11111111-2222-4333-8444-555555555555';
export const ORG_ACCOUNT_ID = '66666666-7777-4888-9999-aaaaaaaaaaaa';
export const ORG_ID = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
export const TRIAL_SUBSCRIPTION_ID = '12345678-1234-4234-8234-123456789abc';

export interface RecordedCall {
  method: string;
  url: URL;
  headers: Headers;
  body: unknown;
}

export type Handler = (call: RecordedCall) => Response | Promise<Response>;

export interface FakeDbState {
  profile: { id: string; display_name: string; avatar_url: string | null; locale: string } | null;
  roles: string[];
  live: boolean;
  /** Synthetic DB response; mismatch and malformed cases override it in tests. */
  ownerAgreement: boolean;
  entitlements: Record<string, unknown>[];
  licenses: { billing_account_id: string }[];
  memberships: { organization_id: string }[];
  organizations: { billing_account_id: string }[];
  sessions: { id: string; created_at: string; user_agent: string | null }[];
  flags: Record<string, boolean>;
}

export const planRow = (code: string, overrides: Record<string, unknown> = {}) => ({
  code,
  name: code === 'free' ? 'Free' : code === 'pro' ? 'Pro' : 'Education',
  billing_scope: code === 'education' ? 'organization' : 'individual',
  monthly_price: code === 'pro' ? 9900 : 0,
  annual_price: code === 'pro' ? 99000 : 0,
  teacher_seats: 1,
  max_workspaces: code === 'free' ? 3 : null,
  max_published_workspaces: code === 'free' ? 1 : 20,
  max_students_per_workspace: code === 'free' ? 40 : 200,
  max_lessons_per_workspace: null,
  max_problems_per_lesson: null,
  storage_bytes: code === 'free' ? 1000000000 : 10000000000,
  trash_retention_days: 30,
  backup_retention_days: 7,
  workspace_history_days: 30,
  student_history_days: 30,
  submission_retention_days: null,
  ...overrides,
});

export const entitlementRow = (overrides: Record<string, unknown> = {}) => ({
  billing_account_id: PERSONAL_ACCOUNT_ID,
  scope: 'individual',
  subscription_id: null,
  access_state: 'free',
  effective_plan_code: 'free',
  access_end: null,
  source: null,
  teacher_seats: 1,
  max_published_workspaces: 1,
  max_students_per_workspace: 40,
  storage_bytes: 1000000000,
  workspace_history_days: 30,
  student_history_days: 30,
  trash_retention_days: 30,
  backup_retention_days: 7,
  submission_retention_days: null,
  can_write: true,
  ...overrides,
});

const json = (value: unknown, status = 200) => Response.json(value, { status });
const pgError = (status: number, code: string, message: string) => json({ code, message, details: null, hint: null }, status);

export function fakeDb(initial: Partial<FakeDbState> = {}, overrides: Record<string, Handler> = {}) {
  const state: FakeDbState = {
    profile: { id: TEST_USER_ID, display_name: '테스트 사용자', avatar_url: null, locale: 'ko-KR' },
    roles: ['student'],
    live: true,
    ownerAgreement: true,
    entitlements: [],
    licenses: [],
    memberships: [],
    organizations: [],
    sessions: [
      { id: TEST_SESSION_ID, created_at: '2026-12-08 03:00:00.123456+00', user_agent: 'ClassTime editor/2.0.1' },
      { id: '3c3c3c3c-4d4d-4e4e-8f8f-909090909090', created_at: '2026-12-07 01:00:00+00', user_agent: null },
    ],
    flags: { maintenance_mode: false },
    ...initial,
  };
  const calls: RecordedCall[] = [];

  const handlers: Record<string, Handler> = {
    'GET /rest/v1/profiles': () => json(state.profile ? [state.profile] : []),
    'PATCH /rest/v1/profiles': (call) => {
      if (!state.profile) return json([]);
      state.profile = { ...state.profile, ...(call.body as Record<string, unknown>) } as FakeDbState['profile'];
      return json([state.profile]);
    },
    'GET /rest/v1/user_roles': () => json(state.roles.map((role) => ({ role }))),
    'POST /rest/v1/rpc/verify_live_session': () => json(state.live),
    'POST /rest/v1/rpc/classroom_owner_matches': () => json(state.ownerAgreement),
    'GET /rest/v1/billing_entitlements': (call) => {
      const scope = call.url.searchParams.get('scope');
      return json(state.entitlements.filter((row) => `eq.${row['scope']}` === scope));
    },
    'GET /rest/v1/licenses': () => json(state.licenses),
    'GET /rest/v1/organization_members': () => json(state.memberships),
    'GET /rest/v1/organizations': () => json(state.organizations),
    'GET /rest/v1/plans': (call) => {
      const filter = call.url.searchParams.get('code');
      const rows = ['free', 'pro', 'education'].map((code) => planRow(code));
      return json(filter ? rows.filter((row) => `eq.${row.code}` === filter) : rows);
    },
    'GET /rest/v1/plan_features': (call) => {
      const rows = [
        { plan_code: 'free', feature_code: 'local_editor' },
        { plan_code: 'pro', feature_code: 'local_editor' },
        { plan_code: 'pro', feature_code: 'cloud_sync' },
        { plan_code: 'education', feature_code: 'local_editor' },
      ];
      const filter = call.url.searchParams.get('plan_code');
      return json(filter ? rows.filter((row) => `eq.${row.plan_code}` === filter) : rows);
    },
    'GET /rest/v1/plan_addons': () => json([{ plan_code: 'pro', addon_code: 'storage_5gb' }]),
    'GET /rest/v1/features': () => json([
      { code: 'local_editor', category: 'editor', name_ko: '로컬 편집기' },
      { code: 'cloud_sync', category: 'cloud', name_ko: '클라우드 동기화' },
    ]),
    'GET /rest/v1/addons': () => json([
      { code: 'storage_5gb', name_ko: '저장 공간 5GB', metric: 'storage_bytes', increment: 5000000000, monthly_price: 990, annual_price: 9900 },
    ]),
    'POST /rest/v1/rpc/list_my_sessions': () => json(state.sessions),
    'POST /rest/v1/rpc/claim_pro_trial': () => {
      if (!state.roles.includes('teacher')) return pgError(400, 'P0001', 'Teacher role required');
      return json(TRIAL_SUBSCRIPTION_ID);
    },
    'GET /rest/v1/billing_accounts': () => json([{ id: PERSONAL_ACCOUNT_ID }]),
    'GET /rest/v1/subscriptions': () => json([{
      id: TRIAL_SUBSCRIPTION_ID,
      plan_code: 'pro',
      source: 'trial',
      billing_cycle: 'none',
      status: 'active',
      period_start: '2026-12-08 03:00:00+00',
      period_end: '2027-01-07 03:00:00+00',
      cancel_at_period_end: true,
    }]),
    'GET /rest/v1/service_feature_flags': (call) => {
      const code = call.url.searchParams.get('code')?.replace(/^eq\./, '') ?? '';
      return json(code in state.flags ? [{ enabled: state.flags[code] }] : []);
    },
    'POST /auth/v1/logout': () => new Response(null, { status: 204 }),
    ...overrides,
  };

  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = (init?.method ?? 'GET').toUpperCase();
    const raw = typeof init?.body === 'string' ? init.body : undefined;
    const call: RecordedCall = { method, url, headers: new Headers(init?.headers), body: raw ? JSON.parse(raw) : undefined };
    calls.push(call);
    const handler = handlers[`${method} ${url.pathname}`];
    if (!handler) return pgError(404, 'PGRST205', 'Could not find the table in the schema cache');
    return handler(call);
  };

  const callsTo = (method: string, pathname: string) => calls.filter((c) => c.method === method && c.url.pathname === pathname);
  return { fetch: fetchImpl, calls, state, callsTo, pgError };
}

export { pgError };
