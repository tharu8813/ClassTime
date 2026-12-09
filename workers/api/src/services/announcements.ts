import { Announcement } from '../../../../packages/api-contract/src/index.ts';
import type { AnnouncementRow } from '../db/announcements.ts';
import { isoTimestamp } from '../db/upstream.ts';

export function toAnnouncement(row: AnnouncementRow): Announcement {
  return Announcement.parse({
    id: row.id,
    publicationId: row.publication_id,
    authorId: row.author_id,
    authorDisplayName: row.author_display_name,
    title: row.title,
    body: row.body,
    createdAt: isoTimestamp(row.created_at),
    withdrawnAt: row.withdrawn_at ? isoTimestamp(row.withdrawn_at) : null,
  });
}
