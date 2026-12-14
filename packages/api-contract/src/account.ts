import { z } from 'zod';
import { Uuid } from './common.ts';

export const GLOBAL_ROLES = ['student', 'teacher', 'admin'] as const;
export const GlobalRole = z.enum(GLOBAL_ROLES);
export type GlobalRole = z.infer<typeof GlobalRole>;

/** `components.schemas.Me` */
export const Me = z.object({
  id: Uuid,
  displayName: z.string().max(100),
  avatarUrl: z.string().max(2048).nullable().optional(),
  locale: z.string(),
  roles: z.array(GlobalRole),
  revision: z.int(),
  // Role profile fields (migration 20261215090000). Absent when the server has not applied it yet.
  schoolName: z.string().max(100).nullable().optional(),
  gradeLevel: z.int().min(1).max(12).nullable().optional(),
  className: z.string().max(20).nullable().optional(),
  studentNumber: z.int().min(1).max(999).nullable().optional(),
  subject: z.string().max(60).nullable().optional(),
  bio: z.string().max(500).nullable().optional(),
});
export type Me = z.infer<typeof Me>;
