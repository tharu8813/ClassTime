import { z } from 'zod';
import { ErrorCode } from './errors.ts';

/** `components.schemas.Uuid` */
export const Uuid = z.uuid();

/** `components.schemas.Timestamp` (ISO 8601 UTC) */
export const Timestamp = z.iso.datetime();

/** One entry of `error.details` (`components.schemas.ErrorResponse`). */
export const ErrorDetail = z.object({
  field: z.string().optional(),
  issue: z.string(),
  currentRevision: z.int().optional(),
});
export type ErrorDetail = z.infer<typeof ErrorDetail>;

/** `components.schemas.ErrorResponse` */
export const ErrorResponse = z.object({
  error: z.object({
    code: ErrorCode,
    message: z.string(),
    requestId: z.string(),
    details: z.array(ErrorDetail).max(50).optional(),
  }),
});
export type ErrorResponse = z.infer<typeof ErrorResponse>;

/** `components.schemas.PageInfo` */
export const PageInfo = z.object({
  nextCursor: z.string().nullable(),
});
export type PageInfo = z.infer<typeof PageInfo>;

/** Success envelope `{ "data": … }` used by every operation. */
export const dataEnvelope = <T extends z.ZodType>(schema: T) => z.object({ data: schema });

/** List envelope `{ "data": [...], "page": { "nextCursor": … } }`. */
export const pageEnvelope = <T extends z.ZodType>(item: T) =>
  z.object({ data: z.array(item), page: PageInfo });

/** `components.parameters.Limit` (default 50, max 200). */
export const PageLimit = z.coerce.number().int().min(1).max(200).default(50);

/** `components.parameters.Cursor` */
export const PageCursor = z.string().max(512);
