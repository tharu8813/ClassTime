import { Hono } from 'hono';
import {
  DeletionRequestCreate,
  PrivacyExportSummary,
  PrivacyRequest,
  PrivacyRequestList,
} from '../../../../packages/api-contract/src/index.ts';
import type { AppEnv } from '../context.ts';
import { dbContext } from '../db/context.ts';
import { createDeletionRequest, getMyPrivacyExportSummary, listMyPrivacyRequests } from '../db/privacy.ts';
import { loadMe } from '../db/profiles.ts';
import { listMySessions } from '../db/sessions.ts';
import { ApiError } from '../errors.ts';
import { readJsonBody } from '../http/body.ts';
import { requireAuth } from '../middleware/auth.ts';
import { userRateLimit } from '../middleware/rate-limit.ts';
import { parseIdempotencyKey } from '../services/idempotency.ts';

/**
 * Optional Phase 7A outbox hook interface: when Phase 7A activates `account_deletion_received`,
 * callers can enable `enqueueEmail` without coupling Phase 7B to Phase 7A's email module.
 */
export interface PrivacyEmailHook {
  enqueueDeletionReceived: boolean;
}

const DEFAULT_PRIVACY_EMAIL_HOOK: PrivacyEmailHook = {
  enqueueDeletionReceived: false,
};

const LOCAL_DATA_NOTICE =
  '내 PC에 저장된 수업 파일(.classtime), 워크스페이스(.classworkspace), 제출 파일(.classresult)은 온라인 계정과 별도이며 탈퇴 요청 시에도 삭제되지 않습니다.';

/**
 * `/v1/me/deletion-request`, `/v1/me/privacy-requests`, `/v1/me/privacy-export` (Phase 7B).
 * Every route requires a verified live session and scopes all DB access to `dbContext(c).actorId`.
 */
export function createPrivacyRoutes(hook: PrivacyEmailHook = DEFAULT_PRIVACY_EMAIL_HOOK): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();

  /** POST /v1/me/deletion-request — idempotently records an account deletion workflow request. */
  routes.post('/v1/me/deletion-request', requireAuth({ liveSession: true }), userRateLimit, async (c) => {
    const requestId = parseIdempotencyKey(c.req.header('Idempotency-Key'));
    await readJsonBody(c, DeletionRequestCreate);
    const ctx = dbContext(c);
    const result = await createDeletionRequest(ctx, {
      requestId,
      enqueueEmail: hook.enqueueDeletionReceived,
    });
    const data = PrivacyRequest.parse(result.request);
    if (result.replayed) {
      return c.json({ data }, 200, { 'X-Idempotency-Replayed': 'true' });
    }
    return c.json({ data }, 201);
  });

  /** GET /v1/me/privacy-requests — caller's own privacy requests, newest first. */
  routes.get('/v1/me/privacy-requests', requireAuth({ liveSession: true }), userRateLimit, async (c) => {
    const items = await listMyPrivacyRequests(dbContext(c));
    const data = PrivacyRequestList.parse({ items });
    return c.json({ data });
  });

  /** GET /v1/me/privacy-export — caller's own profile, sessions, privacy requests, and record counts. */
  routes.get('/v1/me/privacy-export', requireAuth({ liveSession: true }), userRateLimit, async (c) => {
    const ctx = dbContext(c);
    const [account, sessions, privacyRequests, dataSummary] = await Promise.all([
      loadMe(ctx),
      listMySessions(ctx),
      listMyPrivacyRequests(ctx),
      getMyPrivacyExportSummary(ctx),
    ]);
    if (!account) throw new ApiError('not_found');
    const data = PrivacyExportSummary.parse({
      exportedAt: new Date().toISOString(),
      account,
      sessions: sessions.map((row) => ({ ...row, current: row.id === ctx.sessionId })),
      privacyRequests,
      dataSummary,
      localDataNotice: LOCAL_DATA_NOTICE,
    });
    return c.json({ data }, 200, { 'Cache-Control': 'no-store' });
  });

  return routes;
}

export const privacyRoutes = createPrivacyRoutes();
