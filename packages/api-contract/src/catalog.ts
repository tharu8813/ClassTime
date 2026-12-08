import { z } from 'zod';

/** `components.schemas.Plan` (public catalog, `public.plans` + `plan_features` + `plan_addons`). Prices in KRW. */
export const Plan = z.object({
  code: z.string(),
  name: z.string(),
  billingScope: z.enum(['individual', 'organization']),
  monthlyPrice: z.int(),
  annualPrice: z.int(),
  teacherSeats: z.int().optional(),
  storageBytes: z.int(),
  maxWorkspaces: z.int().nullable().optional(),
  maxPublishedWorkspaces: z.int().nullable().optional(),
  maxStudentsPerWorkspace: z.int().nullable().optional(),
  features: z.array(z.string()),
  addons: z.array(z.string()).optional(),
});
export type Plan = z.infer<typeof Plan>;

/** `components.schemas.Feature` (`public.features`). */
export const Feature = z.object({
  code: z.string(),
  category: z.string(),
  nameKo: z.string(),
});
export type Feature = z.infer<typeof Feature>;

/** `components.schemas.Addon` (`public.addons`, active only). Prices in KRW. */
export const Addon = z.object({
  code: z.string(),
  nameKo: z.string(),
  metric: z.string(),
  increment: z.int(),
  monthlyPrice: z.int(),
  annualPrice: z.int(),
});
export type Addon = z.infer<typeof Addon>;
