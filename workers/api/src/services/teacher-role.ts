/**
 * Teacher role request policy (AUTH_ARCHITECTURE.md 6, 10-5). The approval method is a user decision that has not
 * been made, so the request route stays registered but disabled. Enabling it later needs:
 *  1. the decided policy (self-service, school e-mail check or organization invitation only),
 *  2. an `api.*` RPC (grade R) that grants `public.user_roles(teacher)` for `p_actor_id` and writes
 *     `public.audit_logs` (action `role.grant`) in one transaction, with an idempotent request id,
 *  3. user approval to apply that migration.
 */
export const TEACHER_ROLE_REQUEST_POLICY: 'disabled' = 'disabled';
