/**
 * Phase 7A essential email types.
 * Deferred billing templates (`trial_ending`, `payment_failed`, `subscription_renewed`) are
 * explicitly excluded per BILLING_DEFERMENT.md / FREE_LAUNCH_POLICY.md (#106).
 * Auth-owned templates (`signup_confirm`, `password_reset`, `email_change`) are sent by
 * Supabase Auth Custom SMTP only and never queued through the Worker outbox.
 */

export const ESSENTIAL_TEMPLATE_CODES = [
  'security_alert',
  'service_notice',
  'account_deletion_received',
  'lesson_published',
  'feedback_posted',
  'resubmission_requested',
] as const;

export type EssentialTemplateCode = (typeof ESSENTIAL_TEMPLATE_CODES)[number];

/** Security and account deletion emails remain active even when daily budget reaches 90%. */
export const CRITICAL_TEMPLATE_CODES = new Set<EssentialTemplateCode>([
  'security_alert',
  'account_deletion_received',
]);

export const DEFERRED_BILLING_TEMPLATE_CODES = [
  'trial_ending',
  'payment_failed',
  'subscription_renewed',
] as const;

export const AUTH_MANAGED_TEMPLATE_CODES = [
  'signup_confirm',
  'password_reset',
  'email_change',
] as const;

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

export interface EmailRenderOptions {
  accountWebUrl?: string;
  ctaPath?: string;
  locale?: string;
}

export interface OutboxProcessOptions {
  limit?: number;
  leaseSeconds?: number;
  maxAttempts?: number;
  now?: Date;
}

export interface OutboxProcessResult {
  dispatched: boolean;
  reason?: 'flag_disabled' | 'budget_exhausted';
  leased: number;
  sent: number;
  retried: number;
  failed: number;
  cancelled: number;
  sentToday: number;
  /** Review-only: deferred before a provider attempt. */
  deferred?: number;
}
