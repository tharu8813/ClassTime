import { z } from 'zod';

/** `components.schemas.Health` — binding presence only, never values. */
export const Health = z.object({
  status: z.enum(['ok', 'degraded']),
  bindings: z.record(z.string(), z.boolean()),
});
export type Health = z.infer<typeof Health>;

/** `components.schemas.ApiVersion` */
export const ApiVersion = z.object({
  apiVersion: z.string(),
  build: z.string(),
});
export type ApiVersion = z.infer<typeof ApiVersion>;

/** `components.schemas.ClientCompat` */
export const ClientCompat = z.object({
  minimumVersion: z.string(),
  recommendedVersion: z.string(),
  maintenance: z.boolean(),
  upgradeRequired: z.boolean().optional(),
});
export type ClientCompat = z.infer<typeof ClientCompat>;
