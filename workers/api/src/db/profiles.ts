import { GLOBAL_ROLES, type GlobalRole, type Me } from '../../../../packages/api-contract/src/index.ts';
import { ApiError } from '../errors.ts';
import type { DbContext } from './context.ts';
import { selectAsUser, updateAsUser, type UserDbContext } from './user-client.ts';

/** Grade U repository: the caller's own `public.profiles` row and `public.user_roles` (RLS + live session in policy). */

interface ProfileRow {
  id: string;
  display_name: string;
  avatar_url: string | null;
  locale: string;
  // Role profile fields (migration 20261215090000); undefined while that migration is not applied.
  school_name?: string | null;
  grade_level?: number | null;
  class_name?: string | null;
  student_number?: number | null;
  subject?: string | null;
  bio?: string | null;
}

interface RoleRow {
  role: string;
}

/** Columns the caller may change (column UPDATE grants, DATABASE_ACCESS.md 6 and migration 20261215090000). */
export interface ProfileChanges {
  displayName?: string;
  avatarUrl?: string | null;
  locale?: string;
  schoolName?: string | null;
  gradeLevel?: number | null;
  className?: string | null;
  studentNumber?: number | null;
  subject?: string | null;
  bio?: string | null;
}

const BASE_COLUMNS = 'id,display_name,avatar_url,locale';
const ROLE_FIELD_COLUMNS = {
  schoolName: 'school_name',
  gradeLevel: 'grade_level',
  className: 'class_name',
  studentNumber: 'student_number',
  subject: 'subject',
  bio: 'bio',
} as const;
const FULL_COLUMNS = `${BASE_COLUMNS},${Object.values(ROLE_FIELD_COLUMNS).join(',')}`;

const asUser = (ctx: DbContext): UserDbContext => ({ env: ctx.env, deps: ctx.deps, accessToken: ctx.accessToken });

/** PostgREST/Postgres answer for a column that does not exist yet (migration not applied on this server). */
export function isMissingColumn(error: unknown): boolean {
  const name = error instanceof ApiError ? (error.cause as Error | undefined)?.name ?? '' : '';
  return /:(42703|PGRST204):/.test(name);
}

/**
 * `Me.revision` for `ETag`/`If-Match`. `public.profiles` has no revision or updated_at column, so the
 * revision is a 31-bit FNV-1a hash of the editable columns: equal state ⇒ equal revision. It is only
 * compared for equality, never ordered. A missing role column counts as null, so the revision is the same
 * before and after the role-field migration while those fields are empty.
 */
export function profileRevision(row: Pick<ProfileRow, 'display_name' | 'avatar_url' | 'locale'> & Partial<ProfileRow>): number {
  const role = Object.values(ROLE_FIELD_COLUMNS).map((column) => row[column] ?? null);
  const input = JSON.stringify(role.every((value) => value === null)
    ? [row.display_name, row.avatar_url, row.locale]
    : [row.display_name, row.avatar_url, row.locale, ...role]);
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 1) & 0x7fffffff;
}

function toMe(profile: ProfileRow, roles: readonly string[]): Me {
  const held = new Set(roles);
  const me: Me = {
    id: profile.id,
    displayName: profile.display_name,
    avatarUrl: profile.avatar_url,
    locale: profile.locale,
    roles: GLOBAL_ROLES.filter((role): role is GlobalRole => held.has(role)),
    revision: profileRevision(profile),
  };
  if (profile.school_name !== undefined) {
    me.schoolName = profile.school_name ?? null;
    me.gradeLevel = profile.grade_level ?? null;
    me.className = profile.class_name ?? null;
    me.studentNumber = profile.student_number ?? null;
    me.subject = profile.subject ?? null;
    me.bio = profile.bio ?? null;
  }
  return me;
}

async function selectProfile(ctx: DbContext): Promise<ProfileRow[]> {
  const query = (select: string) => ({ select, id: `eq.${ctx.actorId}`, limit: '1' });
  try {
    return await selectAsUser<ProfileRow>(asUser(ctx), 'profiles', query(FULL_COLUMNS));
  } catch (error) {
    if (!isMissingColumn(error)) throw error;
    return selectAsUser<ProfileRow>(asUser(ctx), 'profiles', query(BASE_COLUMNS));
  }
}

/** Reads the caller's own profile and global roles through RLS (`profiles_select_own`, `roles_select_own`). */
export async function loadMe(ctx: DbContext): Promise<Me | null> {
  const [profiles, roles] = await Promise.all([
    selectProfile(ctx),
    selectAsUser<RoleRow>(asUser(ctx), 'user_roles', { select: 'role', user_id: `eq.${ctx.actorId}` }),
  ]);
  const profile = profiles[0];
  if (!profile || profile.id !== ctx.actorId) return null;
  return toMe(profile, roles.map((row) => row.role));
}

/**
 * Updates the caller's own profile with the caller's token (column grants + policy `profiles_update_own`).
 * The filter is the verified actor id; RLS would hide any other row anyway. Which role may set which
 * role field is checked by the route (`assertRoleFields`). Returns null when RLS hid the row.
 */
export async function updateMyProfile(ctx: DbContext, changes: ProfileChanges, roles: readonly string[]): Promise<Me | null> {
  const values: Record<string, unknown> = {};
  if (changes.displayName !== undefined) values['display_name'] = changes.displayName;
  if (changes.avatarUrl !== undefined) values['avatar_url'] = changes.avatarUrl;
  if (changes.locale !== undefined) values['locale'] = changes.locale;
  let roleFields = false;
  for (const [field, column] of Object.entries(ROLE_FIELD_COLUMNS) as [keyof typeof ROLE_FIELD_COLUMNS, string][]) {
    if (changes[field] !== undefined) { values[column] = changes[field]; roleFields = true; }
  }
  const patch = (select: string) => updateAsUser<ProfileRow>(asUser(ctx), 'profiles', { id: `eq.${ctx.actorId}` }, values, select);
  let updated: ProfileRow[];
  try {
    updated = await patch(FULL_COLUMNS);
  } catch (error) {
    if (!isMissingColumn(error)) throw error;
    // The role-field migration is not applied on this server yet; the failed statement changed nothing.
    if (roleFields) throw new ApiError('upstream_unavailable', { status: 503, cause: error as Error });
    updated = await patch(BASE_COLUMNS);
  }
  const profile = updated[0];
  if (!profile || profile.id !== ctx.actorId) return null;
  return toMe(profile, roles);
}
