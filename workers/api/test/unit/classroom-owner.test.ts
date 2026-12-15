import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { ErrorResponse } from '../../../../packages/api-contract/src/index.ts';
import { isClassroomOwner } from '../../src/middleware/classroom-owner.ts';
import { makeTestApp, bearer } from '../helpers/app.ts';
import { fakeDb, OTHER_USER_ID } from '../helpers/fake-db.ts';
import { TEST_USER_ID, validClaims } from '../helpers/tokens.ts';

const WS = '22222222-2222-4222-8222-222222222222';
const SUB = '33333333-3333-4333-8333-333333333333';
const bindings = () => ({ ...env, PRIVATE_CLASSROOM_OWNER_ID: TEST_USER_ID } as Env);

describe('private classroom staff boundary', () => {
  it('matches only a single valid server UUID, case-insensitively', () => {
    expect(isClassroomOwner({ PRIVATE_CLASSROOM_OWNER_ID: TEST_USER_ID.toUpperCase() }, TEST_USER_ID)).toBe(true);
    expect(isClassroomOwner({ PRIVATE_CLASSROOM_OWNER_ID: TEST_USER_ID }, OTHER_USER_ID)).toBe(false);
    expect(isClassroomOwner({}, TEST_USER_ID)).toBe(false);
    for (const invalid of ['', 'not-a-uuid', TEST_USER_ID + ',' + OTHER_USER_ID, '00000000-0000-0000-0000-000000000000']) {
      expect(isClassroomOwner({ PRIVATE_CLASSROOM_OWNER_ID: invalid }, TEST_USER_ID)).toBe(false);
    }
  });

  it('rejects a different authenticated staff identity before staff RPCs, including forged metadata', async () => {
    const db = fakeDb({ roles: ['teacher', 'admin'] });
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const headers = bearer(await signer.sign(validClaims({ sub: OTHER_USER_ID, user_metadata: { ownerId: TEST_USER_ID, role: 'teacher' } })));
    const routes: [string, string][] = [
      ['GET', '/v1/workspaces'],
      ['POST', '/v1/workspaces'],
      ['POST', '/v1/workspaces/' + WS + ':clone'],
      ['POST', '/v1/workspaces/' + WS + ':restore'],
      ['POST', '/v1/workspaces/' + WS + ':purge'],
      ['PATCH', '/v1/workspaces/' + WS + '/draft'],
      ['POST', '/v1/workspaces/' + WS + '/publication:publish'],
      ['GET', '/v1/workspaces/' + WS + '/enrollments'],
      ['GET', '/v1/workspaces/' + WS + '/submissions/' + SUB + '/manifest'],
      ['GET', '/v1/workspaces/' + WS + '/gradebook'],
      ['POST', '/v1/workspaces/' + WS + '/publication/announcements'],
    ];
    for (const [method, path] of routes) {
      const response = await request(path, {
        method,
        headers: { ...headers, 'X-Actor-Id': TEST_USER_ID, ...(method === 'GET' ? {} : { 'Content-Type': 'application/json', 'Content-Length': '2' }) },
        ...(method === 'GET' ? {} : { body: '{}' }),
      }, bindings());
      expect(response.status, method + ' ' + path).toBe(403);
      expect(ErrorResponse.parse(await response.json()).error.code).toBe('role_required');
    }
    const staffRpcCalls = db.calls.filter(c => c.url.pathname.includes('/rpc/') && !c.url.pathname.endsWith('/verify_live_session'));
    expect(staffRpcCalls).toHaveLength(0);
  });

  it('requires exact DB agreement before staff access and never caches a prior match', async () => {
    const db = fakeDb({ roles: ['teacher', 'admin'], ownerAgreement: false });
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const headers = bearer(await signer.sign(validClaims()));
    for (const path of ['/v1/workspaces', '/v1/workspaces/' + WS + '/gradebook', '/v1/admin/overview']) {
      expect((await request(path, { headers }, bindings())).status).toBe(403);
    }
    const calls = db.callsTo('POST', '/rest/v1/rpc/classroom_owner_matches');
    expect(calls).toHaveLength(3);
    for (const call of calls) {
      expect(call.body).toEqual({ p_actor_id: TEST_USER_ID });
      expect(call.headers.get('Content-Profile')).toBe('api');
      expect(call.headers.get('apikey')).toBe('test-server-key-not-real');
    }
    expect(db.callsTo('GET', '/rest/v1/user_roles')).toHaveLength(0);
    expect(db.callsTo('POST', '/rest/v1/rpc/list_workspaces')).toHaveLength(0);
    expect((await request('/v1/me', { headers }, bindings())).status).toBe(200);
    db.state.ownerAgreement = true;
    // The fake lacks the downstream listing RPC, but reaches it only on agreement.
    await request('/v1/workspaces', { headers }, bindings());
    expect(db.callsTo('POST', '/rest/v1/rpc/list_workspaces')).toHaveLength(1);
    db.state.ownerAgreement = false;
    expect((await request('/v1/workspaces', { headers }, bindings())).status).toBe(403);
    expect(db.callsTo('POST', '/rest/v1/rpc/list_workspaces')).toHaveLength(1);
  });

  it('fails closed if DB agreement is unavailable or not a boolean', async () => {
    for (const response of [
      () => Response.json('true'),
      () => Response.json(null),
      () => Response.json({ code: 'PGRST202', message: 'Missing RPC' }, { status: 404 }),
      () => Response.json({ code: 'XX000', message: 'Unavailable' }, { status: 500 }),
    ]) {
      const db = fakeDb({ roles: ['teacher'] }, { 'POST /rest/v1/rpc/classroom_owner_matches': response });
      const { request, signer } = await makeTestApp({ fetch: db.fetch });
      const headers = bearer(await signer.sign(validClaims()));
      expect((await request('/v1/workspaces', { headers }, bindings())).status).toBeGreaterThanOrEqual(500);
      expect(db.callsTo('POST', '/rest/v1/rpc/list_workspaces')).toHaveLength(0);
    }
  });

  it('denies unconfigured staff access without blocking the student account endpoint', async () => {
    const db = fakeDb({ roles: ['student'] });
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const headers = bearer(await signer.sign(validClaims()));
    const unconfigured = bindings();
    delete unconfigured.PRIVATE_CLASSROOM_OWNER_ID;
    const staff = await request('/v1/workspaces', { headers }, unconfigured);
    expect(staff.status).toBe(403);
    expect((await request('/v1/me', { headers }, unconfigured)).status).toBe(200);
    db.state.live = false;
    const revoked = await request('/v1/workspaces', { headers }, bindings());
    expect(revoked.status).toBe(401);
  });
});
