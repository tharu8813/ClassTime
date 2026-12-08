import { GLOBAL_ROLES, type GlobalRole, type Me } from '../../../../packages/api-contract/src/index.ts';
import { selectAsUser, type UserDbContext } from './user-client.ts';

interface ProfileRow {
  id: string;
  display_name: string;
  avatar_url: string | null;
  locale: string;
}

interface RoleRow {
  role: string;
}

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

/** Reads the caller's own profile and global roles through RLS (`profiles_select_own`, `roles_select_own`). */
export async function loadMe(ctx: UserDbContext, actorId: string): Promise<Me | null> {
  const [profiles, roles] = await Promise.all([
    selectAsUser<ProfileRow>(ctx, 'profiles', {
      select: 'id,display_name,avatar_url,locale',
      id: `eq.${actorId}`,
      limit: '1',
    }),
    selectAsUser<RoleRow>(ctx, 'user_roles', { select: 'role', user_id: `eq.${actorId}` }),
  ]);
  const profile = profiles[0];
  if (!profile || profile.id !== actorId) return null;
  const held = new Set(roles.map((row) => row.role));
  return {
    id: profile.id,
    displayName: profile.display_name,
    avatarUrl: profile.avatar_url,
    locale: profile.locale,
    roles: GLOBAL_ROLES.filter((role): role is GlobalRole => held.has(role)),
    revision: profileRevision(profile),
  };
}
