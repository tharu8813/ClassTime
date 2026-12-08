import { GLOBAL_ROLES, type GlobalRole, type Me } from '../../../../packages/api-contract/src/index.ts';
import type { DbContext } from './context.ts';
import { selectAsUser, updateAsUser, type UserDbContext } from './user-client.ts';

/** Grade U repository: the caller's own `public.profiles` row and `public.user_roles` (RLS + live session in policy). */

interface ProfileRow {
  id: string;
  display_name: string;
  avatar_url: string | null;
  locale: string;
}

interface RoleRow {
  role: string;
}

/** Columns the caller may change (column UPDATE grant kept by decision M-02, DATABASE_ACCESS.md 6). */
export interface ProfileChanges {
  displayName?: string;
  avatarUrl?: string | null;
  locale?: string;
}

const PROFILE_COLUMNS = 'id,display_name,avatar_url,locale';

const asUser = (ctx: DbContext): UserDbContext => ({ env: ctx.env, deps: ctx.deps, accessToken: ctx.accessToken });

/**
 * `Me.revision` for `ETag`/`If-Match`. `public.profiles` has no revision or updated_at column, so the
 * revision is a 31-bit FNV-1a hash of the editable columns: equal state ⇒ equal revision. It is only
 * compared for equality, never ordered.
 */
export function profileRevision(row: Pick<ProfileRow, 'display_name' | 'avatar_url' | 'locale'>): number {
  const input = JSON.stringify([row.display_name, row.avatar_url, row.locale]);
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 1) & 0x7fffffff;
}

function toMe(profile: ProfileRow, roles: readonly string[]): Me {
  const held = new Set(roles);
  return {
    id: profile.id,
    displayName: profile.display_name,
    avatarUrl: profile.avatar_url,
    locale: profile.locale,
    roles: GLOBAL_ROLES.filter((role): role is GlobalRole => held.has(role)),
    revision: profileRevision(profile),
  };
}

/** Reads the caller's own profile and global roles through RLS (`profiles_select_own`, `roles_select_own`). */
export async function loadMe(ctx: DbContext): Promise<Me | null> {
  const [profiles, roles] = await Promise.all([
    selectAsUser<ProfileRow>(asUser(ctx), 'profiles', { select: PROFILE_COLUMNS, id: `eq.${ctx.actorId}`, limit: '1' }),
    selectAsUser<RoleRow>(asUser(ctx), 'user_roles', { select: 'role', user_id: `eq.${ctx.actorId}` }),
  ]);
  const profile = profiles[0];
  if (!profile || profile.id !== ctx.actorId) return null;
  return toMe(profile, roles.map((row) => row.role));
}

/**
 * Updates the caller's own profile with the caller's token (column grant `display_name, avatar_url, locale` +
 * policy `profiles_update_own`). The filter is the verified actor id; RLS would hide any other row anyway.
 * Returns null when RLS hid the row (signed-out session).
 */
export async function updateMyProfile(ctx: DbContext, changes: ProfileChanges, roles: readonly string[]): Promise<Me | null> {
  const values: Record<string, unknown> = {};
  if (changes.displayName !== undefined) values['display_name'] = changes.displayName;
  if (changes.avatarUrl !== undefined) values['avatar_url'] = changes.avatarUrl;
  if (changes.locale !== undefined) values['locale'] = changes.locale;
  const updated = await updateAsUser<ProfileRow>(asUser(ctx), 'profiles', { id: `eq.${ctx.actorId}` }, values, PROFILE_COLUMNS);
  const profile = updated[0];
  if (!profile || profile.id !== ctx.actorId) return null;
  return toMe(profile, roles);
}
