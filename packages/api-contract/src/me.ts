import { z } from 'zod';
import { Timestamp, Uuid } from './common.ts';

/* Phase 3 schemas for `/v1/me/*` (account.ts stays Phase 1's file, README 소유와 변경 규칙). */

const LOCALE = /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8}){0,3}$/;
/** Same rules as the DB CHECK constraints on `public.profiles` (no control characters, HTTPS avatar). */
const NO_CONTROL = /^[^\p{Cc}]*$/u;
const HTTPS_URL = /^https:\/\/[^\s\p{Cc}]+$/u;
/** Introduction text: line breaks and tabs allowed, other control characters not (DB profile_bio_format). */
const BIO_TEXT = /^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]*$/u;

/** Which role may set which profile field (PATCH /v1/me/profile). schoolName: student or teacher. */
export const STUDENT_PROFILE_FIELDS = ['gradeLevel', 'className', 'studentNumber'] as const;
export const TEACHER_PROFILE_FIELDS = ['subject', 'bio'] as const;

/** `components.schemas.ProfilePatch` (JSON Merge Patch; `avatarUrl: null` clears the avatar). */
export const ProfilePatch = z
  .strictObject({
    displayName: z.string().trim().min(1).max(100).regex(NO_CONTROL).optional(),
    locale: z.string().max(35).regex(LOCALE).optional(),
    avatarUrl: z.string().max(2048).regex(HTTPS_URL).nullable().optional(),
    // Role profile fields; null clears. Students: school, grade, class, number. Teachers: school, subject, bio.
    schoolName: z.string().trim().min(1).max(100).regex(NO_CONTROL).nullable().optional(),
    gradeLevel: z.int().min(1).max(12).nullable().optional(),
    className: z.string().trim().min(1).max(20).regex(NO_CONTROL).nullable().optional(),
    studentNumber: z.int().min(1).max(999).nullable().optional(),
    subject: z.string().trim().min(1).max(60).regex(NO_CONTROL).nullable().optional(),
    bio: z.string().max(500).regex(BIO_TEXT).nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: 'at least one field is required' });
export type ProfilePatch = z.infer<typeof ProfilePatch>;

export const PLAN_CODES = ['free', 'pro', 'education'] as const;
export const ACCESS_STATES = ['free', 'active', 'organization_grace', 'read_only'] as const;
export const SERVICE_MODES = ['standard', 'free_open_launch'] as const;

/** `components.schemas.Entitlements` — display only; every API re-checks on the server. */
export const Entitlements = z.object({
  billingAccountId: Uuid.nullable().optional(),
  planCode: z.enum(PLAN_CODES),
  accessState: z.enum(ACCESS_STATES),
  accessEnd: Timestamp.nullable().optional(),
  canWrite: z.boolean(),
  serviceMode: z.enum(SERVICE_MODES).optional(),
  launchNotice: z.string().nullable().optional(),
  features: z.array(z.string()),
  limits: z.record(z.string(), z.int().nullable()),
});
export type Entitlements = z.infer<typeof Entitlements>;

/** `components.schemas.DeviceSession` — no IP address, no token data. */
export const DeviceSession = z.object({
  id: Uuid,
  createdAt: Timestamp,
  userAgent: z.string().nullable().optional(),
  current: z.boolean(),
});
export type DeviceSession = z.infer<typeof DeviceSession>;

/** Website pages a desktop one-time sign-in link may open (POST /v1/me/web-sign-in-link). */
export const WEB_SIGN_IN_PAGES = ['profile', 'support'] as const;
export const WebSignInLinkRequest = z.object({ page: z.enum(WEB_SIGN_IN_PAGES) }).strict();
export type WebSignInLinkRequest = z.infer<typeof WebSignInLinkRequest>;
/** One-time link to the website confirm page; holds a single-use Auth token, never logged or stored. */
export const WebSignInLink = z.object({ url: z.string().url().startsWith('https://') });
export type WebSignInLink = z.infer<typeof WebSignInLink>;
