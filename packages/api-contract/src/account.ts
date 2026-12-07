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
});
export type Me = z.infer<typeof Me>;
