import { Hono } from 'hono';
import { z } from 'zod';
import { AnnouncementCreate, Uuid } from '../../../../packages/api-contract/src/index.ts';
import { dbContext } from '../db/context.ts';
import { createAnnouncement, listAnnouncements, reviewListAnnouncements, withdrawAnnouncement } from '../db/announcements.ts';
import { readJsonBody } from '../http/body.ts';
import { CursorTimestamp, decodeCursor, encodeCursor, parsePageLimit, parseUuidParam } from '../http/headers.ts';
import { requireAuth } from '../middleware/auth.ts';
import { requireClassroomOwner, assertMixedReadOwnerAgreement } from '../middleware/classroom-owner.ts';
import { requireReviewStaff } from '../middleware/review-staff-access.ts';
import { userRateLimit } from '../middleware/rate-limit.ts';
import { toAnnouncement } from '../services/announcements.ts';
import { parseIdempotencyKey, withIdempotency } from '../services/idempotency.ts';
import { waitUntilFor } from '../services/wait-until.ts';
import type { AppEnv } from '../context.ts';

/**
 * `/v1/workspaces/:wsId/publication/announcements*`
 * (LEARNING_SUBMISSION_API_CONTRACT.md §1.3).
 */


const AnnouncementCursor = z.strictObject({ createdAt: CursorTimestamp, id: Uuid });

/** Shared routes; review mode is chosen only by isolated app construction. */
export function createAnnouncementRoutes(review = false): Hono<AppEnv> {
const announcementRoutes = new Hono<AppEnv>();
const gate = (action:'edit') => review === true ? requireReviewStaff(true,action) : requireClassroomOwner;
const operation = (name:string) => review === true ? 'review-multi-teacher:'+name : name;
/** GET /v1/workspaces/:wsId/publication/announcements — list announcements (staff or enrolled student). */
announcementRoutes.get(
  '/v1/workspaces/:wsId/publication/announcements',
  requireAuth({ liveSession: true }),
  userRateLimit,
  async (c) => {
    const workspaceId = parseUuidParam(c.req.param('wsId'), 'wsId');
    const limit = parsePageLimit(c.req.query('limit'));
    const rawCursor = c.req.query('cursor');
    const cursor = rawCursor ? decodeCursor(rawCursor, AnnouncementCursor) : undefined;

    const ctx = dbContext(c);
    if(review!==true)await assertMixedReadOwnerAgreement(ctx);
    else c.header('Cache-Control','private, no-store');
    const rows = await (review===true?reviewListAnnouncements:listAnnouncements)(ctx, {
      workspaceId,
      limit,
      cursorCreatedAt: cursor?.createdAt,
      cursorId: cursor?.id,
    });

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const data = pageRows.map(toAnnouncement);
    const last = pageRows[pageRows.length - 1];
    const nextCursor = hasMore && last ? encodeCursor({ createdAt: last.created_at, id: last.id }) : null;

    return c.json({ data, page: { nextCursor } }, 200);
  },
);

/** POST /v1/workspaces/:wsId/publication/announcements — create classroom announcement (editor). */
announcementRoutes.post(
  '/v1/workspaces/:wsId/publication/announcements',
  requireAuth({ liveSession: true }),
  userRateLimit,
  gate('edit'),
  async (c) => {
    const workspaceId = parseUuidParam(c.req.param('wsId'), 'wsId');
    const key = parseIdempotencyKey(c.req.header('Idempotency-Key'));
    const body = await readJsonBody(c, AnnouncementCreate);

    const { status, data } = await withIdempotency(
      {
        actorId: c.get('auth').actorId,
        operation: operation(`announcement:${workspaceId}`),
        key,
        body: JSON.stringify(body),
        waitUntil: waitUntilFor(c),
      },
      async () => {
        const row = await createAnnouncement(dbContext(c), {
          workspaceId,
          title: body.title,
          body: body.body,
        });
        return { status: 201, data: toAnnouncement(row) };
      },
    );

    return c.json({ data }, status as 200 | 201);
  },
);

/** DELETE /v1/workspaces/:wsId/publication/announcements/:announcementId — withdraw announcement (editor). */
announcementRoutes.delete(
  '/v1/workspaces/:wsId/publication/announcements/:announcementId',
  requireAuth({ liveSession: true }),
  userRateLimit,
  gate('edit'),
  async (c) => {
    const workspaceId = parseUuidParam(c.req.param('wsId'), 'wsId');
    const announcementId = parseUuidParam(c.req.param('announcementId'), 'announcementId');
    const row = await withdrawAnnouncement(dbContext(c), workspaceId, announcementId);
    return c.json({ data: toAnnouncement(row) }, 200);
  },
);

return announcementRoutes;
}

export const announcementRoutes = createAnnouncementRoutes();
