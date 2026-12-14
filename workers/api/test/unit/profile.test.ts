import { describe, expect, it } from 'vitest';
import { ErrorResponse, Me, dataEnvelope } from '../../../../packages/api-contract/src/index.ts';
import { profileRevision } from '../../src/db/profiles.ts';
import { fakeDb, OTHER_USER_ID, pgError } from '../helpers/fake-db.ts';
import { bearer, makeTestApp } from '../helpers/app.ts';
import { TEST_SESSION_ID, TEST_USER_ID, validClaims } from '../helpers/tokens.ts';

const initialRevision = profileRevision({ display_name: '테스트 사용자', avatar_url: null, locale: 'ko-KR' });

async function patch(body: unknown, headers: Record<string, string> = {}, db = fakeDb()) {
  const { request, signer } = await makeTestApp({ fetch: db.fetch });
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  const res = await request('/v1/me/profile', {
    method: 'PATCH',
    headers: {
      ...bearer(await signer.sign(validClaims())),
      'Content-Type': 'application/json',
      'Content-Length': String(new TextEncoder().encode(text).byteLength),
      'If-Match': `"${initialRevision}"`,
      ...headers,
    },
    body: text,
  });
  return { res, db };
}

describe('PATCH /v1/me/profile', () => {
  it('updates the caller’s own row with the caller token and returns the new revision', async () => {
    const { res, db } = await patch({ displayName: '  새 이름  ', locale: 'en-US' });
    expect(res.status).toBe(200);
    const me = dataEnvelope(Me).parse(await res.json()).data;
    expect(me).toMatchObject({ id: TEST_USER_ID, displayName: '새 이름', locale: 'en-US', roles: ['student'] });
    expect(res.headers.get('ETag')).toBe(`"${me.revision}"`);
    expect(me.revision).not.toBe(initialRevision);

    const [update] = db.callsTo('PATCH', '/rest/v1/profiles');
    expect(update?.url.searchParams.get('id')).toBe(`eq.${TEST_USER_ID}`);
    expect(update?.body).toEqual({ display_name: '새 이름', locale: 'en-US' });
    // Grade U: the user token, never the server key.
    expect(update?.headers.get('Authorization')).toMatch(/^Bearer ey/);
    expect(update?.headers.get('apikey')).toBe('sb_publishable_test_only');
    // Live session checked with the verified claims (grade S).
    const [live] = db.callsTo('POST', '/rest/v1/rpc/verify_live_session');
    expect(live?.body).toEqual({ p_user_id: TEST_USER_ID, p_session_id: TEST_SESSION_ID });
    expect(live?.headers.get('apikey')).toBe('test-server-key-not-real');
    expect(live?.headers.get('Authorization')).toBeNull();
  });

  it('clears the avatar with null', async () => {
    const { res, db } = await patch({ avatarUrl: null });
    expect(res.status).toBe(200);
    expect(db.callsTo('PATCH', '/rest/v1/profiles')[0]?.body).toEqual({ avatar_url: null });
  });

  it('rejects fields outside the three editable columns (mass assignment)', async () => {
    for (const body of [{ id: OTHER_USER_ID }, { displayName: 'A', roles: ['admin'] }, { userId: OTHER_USER_ID, locale: 'ko-KR' }]) {
      const { res, db } = await patch(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(db.callsTo('PATCH', '/rest/v1/profiles')).toHaveLength(0);
    }
  });

  it.each([
    [{}, 'empty patch'],
    [{ displayName: '' }, 'blank name'],
    [{ displayName: 'a'.repeat(101) }, 'name over 100'],
    [{ displayName: 'bad\u0007name' }, 'control character'],
    [{ locale: 'not a locale' }, 'locale format'],
    [{ avatarUrl: 'http://example.invalid/a.png' }, 'non-HTTPS avatar'],
    [{ avatarUrl: 'https://exa mple.invalid' }, 'space in avatar'],
  ] as [Record<string, unknown>, string][])('answers 400 for %j (%s)', async (body, _label) => {
    const { res, db } = await patch(body);
    expect(res.status).toBe(400);
    expect(ErrorResponse.parse(await res.json()).error.code).toBe('invalid_request');
    expect(db.callsTo('PATCH', '/rest/v1/profiles')).toHaveLength(0);
  });

  it('requires If-Match (412) and a well-formed one (400)', async () => {
    const { request, signer } = await makeTestApp({ fetch: fakeDb().fetch });
    const body = JSON.stringify({ locale: 'en-US' });
    const res = await request('/v1/me/profile', {
      method: 'PATCH',
      headers: { ...bearer(await signer.sign(validClaims())), 'Content-Type': 'application/json', 'Content-Length': String(body.length) },
      body,
    });
    expect(res.status).toBe(412);
    expect(ErrorResponse.parse(await res.json()).error.code).toBe('precondition_failed');
    const bad = await patch({ locale: 'en-US' }, { 'If-Match': 'W/"abc"' });
    expect(bad.res.status).toBe(400);
  });

  it('answers 409 revision_conflict with the current revision when If-Match is stale', async () => {
    const { res, db } = await patch({ locale: 'en-US' }, { 'If-Match': '"1"' });
    expect(res.status).toBe(409);
    const error = ErrorResponse.parse(await res.json()).error;
    expect(error.code).toBe('revision_conflict');
    expect(error.details?.[0]?.currentRevision).toBe(initialRevision);
    expect(db.callsTo('PATCH', '/rest/v1/profiles')).toHaveLength(0);
  });

  it('answers 401 session_revoked and writes nothing when the session was signed out', async () => {
    const { res, db } = await patch({ locale: 'en-US' }, {}, fakeDb({ live: false }));
    expect(res.status).toBe(401);
    expect(ErrorResponse.parse(await res.json()).error.code).toBe('session_revoked');
    expect(db.callsTo('GET', '/rest/v1/profiles')).toHaveLength(0);
    expect(db.callsTo('PATCH', '/rest/v1/profiles')).toHaveLength(0);
  });

  it('maps a DB CHECK violation to 400 without upstream text', async () => {
    const db = fakeDb({}, {
      'PATCH /rest/v1/profiles': () => Response.json({ code: '23514', message: 'new row violates check constraint "profile_display_name_length"' }, { status: 400 }),
    });
    const { res } = await patch({ displayName: 'ok' }, {}, db);
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(text).not.toMatch(/profile_display_name_length|violates/);
    expect(ErrorResponse.parse(JSON.parse(text)).error.details).toEqual([{ issue: 'check_violation' }]);
  });

  it('answers 404 when RLS hides the row during the update', async () => {
    const db = fakeDb({}, { 'PATCH /rest/v1/profiles': () => Response.json([]) });
    const { res } = await patch({ locale: 'en-US' }, {}, db);
    expect(res.status).toBe(404);
  });
});

describe('role profile fields (migration 20261215090000)', () => {
  const withColumns = { school_name: null, grade_level: null, class_name: null, student_number: null, subject: null, bio: null };

  it('lets a student set school, grade, class and number and returns them', async () => {
    const db = fakeDb({ profile: { id: TEST_USER_ID, display_name: '테스트 사용자', avatar_url: null, locale: 'ko-KR', ...withColumns } as never });
    const { res } = await patch({ schoolName: '한빛고', gradeLevel: 2, className: '3', studentNumber: 14 }, {}, db);
    expect(res.status).toBe(200);
    const me = dataEnvelope(Me).parse(await res.json()).data;
    expect(me).toMatchObject({ schoolName: '한빛고', gradeLevel: 2, className: '3', studentNumber: 14, subject: null, bio: null });
    expect(db.callsTo('PATCH', '/rest/v1/profiles')[0]?.body).toEqual({ school_name: '한빛고', grade_level: 2, class_name: '3', student_number: 14 });
  });

  it('refuses teacher fields from a student and student fields from a teacher-only account', async () => {
    const student = await patch({ subject: '정보' });
    expect(student.res.status).toBe(403);
    expect(student.db.callsTo('PATCH', '/rest/v1/profiles')).toHaveLength(0);
    const teacherDb = fakeDb({ roles: ['teacher'] });
    const teacher = await patch({ gradeLevel: 1 }, {}, teacherDb);
    expect(teacher.res.status).toBe(403);
    expect(teacherDb.callsTo('PATCH', '/rest/v1/profiles')).toHaveLength(0);
  });

  it('lets a teacher set school, subject and a multi-line introduction', async () => {
    const db = fakeDb({ roles: ['student', 'teacher'], profile: { id: TEST_USER_ID, display_name: '테스트 사용자', avatar_url: null, locale: 'ko-KR', ...withColumns } as never });
    const { res } = await patch({ schoolName: '한빛고', subject: '정보', bio: '안녕하세요.\n정보 교사입니다.' }, {}, db);
    expect(res.status).toBe(200);
    const me = dataEnvelope(Me).parse(await res.json()).data;
    expect(me).toMatchObject({ subject: '정보', bio: '안녕하세요.\n정보 교사입니다.' });
  });

  it('rejects out-of-range values before writing', async () => {
    for (const body of [{ gradeLevel: 13 }, { studentNumber: 0 }, { className: 'x'.repeat(21) }, { bio: 'a\u0007b' }]) {
      const { res, db } = await patch(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(db.callsTo('PATCH', '/rest/v1/profiles')).toHaveLength(0);
    }
  });

  it('keeps working on a server where the migration is not applied yet', async () => {
    const missing = (call: { url: URL }) => (call.url.searchParams.get('select')?.includes('school_name')
      ? pgError(400, '42703', 'column profiles.school_name does not exist') : undefined);
    const db = fakeDb({}, {
      'GET /rest/v1/profiles': (call) => missing(call) ?? Response.json([{ id: TEST_USER_ID, display_name: '테스트 사용자', avatar_url: null, locale: 'ko-KR' }]),
      'PATCH /rest/v1/profiles': (call) => missing(call) ?? Response.json([{ id: TEST_USER_ID, display_name: '새 이름', avatar_url: null, locale: 'ko-KR' }]),
    });
    const { request, signer } = await makeTestApp({ fetch: db.fetch });
    const me = await request('/v1/me', { headers: bearer(await signer.sign(validClaims())) });
    expect(me.status).toBe(200);
    const body = dataEnvelope(Me).parse(await me.json()).data;
    expect(body.schoolName).toBeUndefined();
    expect(body.revision).toBe(initialRevision);

    const renamed = await patch({ displayName: '새 이름' }, {}, db);
    expect(renamed.res.status).toBe(200);
    const roleField = await patch({ schoolName: '한빛고' }, {}, db);
    expect(roleField.res.status).toBe(503);
  });
});

