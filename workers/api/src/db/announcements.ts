import type { DbContext } from './context.ts';
import { privilegedDb } from './privileged.ts';

export interface AnnouncementRow {
  id: string;
  publication_id: string;
  author_id: string;
  author_display_name: string;
  title: string;
  body: string;
  created_at: string;
  withdrawn_at: string | null;
}

export async function listAnnouncements(ctx: DbContext, input: {
    workspaceId: string;
    limit: number;
    cursorCreatedAt?: string | undefined;
    cursorId?: string | undefined;
  },
): Promise<AnnouncementRow[]> {
  return privilegedDb(ctx).rpc<AnnouncementRow[]>(
    'list_announcements',
    {
      p_actor_id: ctx.actorId,
      p_workspace_id: input.workspaceId,
      p_limit: input.limit,
      p_cursor_created_at: input.cursorCreatedAt ?? null,
      p_cursor_id: input.cursorId ?? null,
    },
    { schema: 'api', readOnly: true },
  );
}

export async function createAnnouncement(ctx: DbContext, input: {
    workspaceId: string;
    title: string;
    body: string;
  },
): Promise<AnnouncementRow> {
  const rows = await privilegedDb(ctx).rpc<AnnouncementRow[]>(
    'create_announcement',
    {
      p_actor_id: ctx.actorId,
      p_workspace_id: input.workspaceId,
      p_title: input.title,
      p_body: input.body,
    },
    { schema: 'api', readOnly: false },
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('create_announcement returned no row');
  }
  return rows[0]!;
}

export async function withdrawAnnouncement(ctx: DbContext, workspaceId: string, announcementId: string): Promise<AnnouncementRow> {
  const rows = await privilegedDb(ctx).rpc<AnnouncementRow[]>(
    'withdraw_announcement',
    {
      p_actor_id: ctx.actorId,
      p_workspace_id: workspaceId,
      p_announcement_id: announcementId,
    },
    { schema: 'api', readOnly: false },
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('withdraw_announcement returned no row');
  }
  return rows[0]!;
}

export async function reviewListAnnouncements(ctx: DbContext, input: { workspaceId: string; limit: number; cursorCreatedAt?: string | undefined; cursorId?: string | undefined }): Promise<AnnouncementRow[]> {
 return privilegedDb(ctx).rpc<AnnouncementRow[]>('review_list_announcements',{
   p_actor_id:ctx.actorId,p_session_id:ctx.sessionId,p_workspace_id:input.workspaceId,p_limit:input.limit,
   p_cursor_created_at:input.cursorCreatedAt??null,p_cursor_id:input.cursorId??null,
 },{schema:'api',readOnly:true});
}
