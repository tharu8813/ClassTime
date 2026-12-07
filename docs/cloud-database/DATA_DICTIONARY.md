# ClassTime 2.0 실제 스키마 인벤토리

STEP 8-6 완료 시점의 classtime-dev PostgreSQL 카탈로그에서 추출. 사용자 데이터가 아닌 구조 정보만 포함한다. 이 파일은 참고용이며 실행 가능한 마이그레이션은 `supabase/migrations/`에 있다.

총 테이블 78개, View 17개, 컬럼 859개(뷰 포함).

## addons (table)

~~~text
column | type | nullability | default / identity
code | text | NOT NULL | 
name_ko | text | NOT NULL | 
metric | text | NOT NULL | 
increment | bigint | NOT NULL | 
monthly_price | integer | NOT NULL | 
annual_price | integer | NOT NULL | 
active | boolean | NOT NULL | true
~~~

## audit_logs (table)

Append-only for normal backend role. Store redacted structured metadata only, never secrets or student source code. Retention/anonymization requires dedicated privacy policy.

~~~text
column | type | nullability | default / identity
id | bigint | NOT NULL | IDENTITY a
actor_user_id | uuid | NULL | 
actor_kind | text | NOT NULL | 
action | text | NOT NULL | 
target_type | text | NOT NULL | 
target_id | text | NULL | 
result | text | NOT NULL | 
request_id | uuid | NULL | 
details | jsonb | NOT NULL | '{}'::jsonb
created_at | timestamp with time zone | NOT NULL | now()
~~~

## automation_runs (table)

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
job_code | text | NOT NULL | 
idempotency_key | text | NOT NULL | 
attempt_number | integer | NOT NULL | 1
status | text | NOT NULL | 'running'::text
started_at | timestamp with time zone | NOT NULL | now()
lease_until | timestamp with time zone | NOT NULL | 
finished_at | timestamp with time zone | NULL | 
processed_count | bigint | NOT NULL | 0
error_code | text | NULL | 
~~~

## beta_grants (table)

~~~text
column | type | nullability | default / identity
user_id | uuid | NOT NULL | 
subscription_id | uuid | NOT NULL | 
granted_by | uuid | NOT NULL | 
granted_at | timestamp with time zone | NOT NULL | now()
~~~

## billing_accounts (table)

Organization account will be linked one-to-one to organizations in step 7-4. No organization account provisioned yet.

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
scope | text | NOT NULL | 
owner_user_id | uuid | NULL | 
created_at | timestamp with time zone | NOT NULL | now()
seat_revision | bigint | NOT NULL | 0
publication_revision | bigint | NOT NULL | 0
storage_revision | bigint | NOT NULL | 0
payment_revision | bigint | NOT NULL | 0
~~~

## billing_invoice_fulfillments (table)

Insert atomically with subscription and addon activation after verified provider payment. Unique invoice ID prevents duplicate application records. No automatic charging, activation, or refund entitlement changes in this schema.

~~~text
column | type | nullability | default / identity
invoice_id | uuid | NOT NULL | 
billing_account_id | uuid | NOT NULL | 
subscription_id | uuid | NOT NULL | 
applied_at | timestamp with time zone | NOT NULL | now()
~~~

## billing_invoice_items (table)

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
invoice_id | uuid | NOT NULL | 
item_type | text | NOT NULL | 
addon_code | text | NULL | 
quantity | integer | NOT NULL | 
unit_price_krw | bigint | NOT NULL | 
line_total_krw | bigint | NULL | ((quantity)::bigint * unit_price_krw)
~~~

## billing_invoices (table)

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
billing_account_id | uuid | NOT NULL | 
billing_scope | text | NOT NULL | 
plan_code | text | NOT NULL | 
subscription_id | uuid | NULL | 
request_id | uuid | NOT NULL | 
kind | text | NOT NULL | 
billing_cycle | text | NOT NULL | 
status | text | NOT NULL | 'draft'::text
currency | text | NOT NULL | 'KRW'::text
period_start | timestamp with time zone | NOT NULL | 
period_end | timestamp with time zone | NOT NULL | 
subtotal_krw | bigint | NOT NULL | 0
discount_krw | bigint | NOT NULL | 0
total_krw | bigint | NULL | (subtotal_krw - discount_krw)
created_at | timestamp with time zone | NOT NULL | now()
issued_at | timestamp with time zone | NULL | 
paid_at | timestamp with time zone | NULL | 
voided_at | timestamp with time zone | NULL | 
~~~

## billing_payment_methods (table)

Opaque provider references only; never store card number, CVV, bank credentials, or provider API secrets. Provider credential storage/recurring charge consent handled by backend.

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
billing_account_id | uuid | NOT NULL | 
provider | text | NOT NULL | 
provider_customer_ref | text | NOT NULL | 
provider_method_ref | text | NOT NULL | 
status | text | NOT NULL | 'active'::text
created_at | timestamp with time zone | NOT NULL | now()
revoked_at | timestamp with time zone | NULL | 
~~~

## classroom_announcements (table)

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
publication_id | uuid | NOT NULL | 
author_id | uuid | NOT NULL | 
title | text | NOT NULL | 
body | text | NOT NULL | 
created_at | timestamp with time zone | NOT NULL | now()
withdrawn_at | timestamp with time zone | NULL | 
~~~

## email_deliveries (table)

Template and user reference only; backend resolves verified email, authorization, consent and content. Never store API key, password reset token, raw email body, or SMTP credentials here.

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
recipient_user_id | uuid | NOT NULL | 
template_code | text | NOT NULL | 
request_id | uuid | NOT NULL | 
related_entity_id | uuid | NULL | 
provider | text | NOT NULL | 'resend'::text
provider_message_id | text | NULL | 
status | text | NOT NULL | 'queued'::text
attempt_count | integer | NOT NULL | 0
next_attempt_at | timestamp with time zone | NULL | 
lease_until | timestamp with time zone | NULL | 
last_error_code | text | NULL | 
created_at | timestamp with time zone | NOT NULL | now()
updated_at | timestamp with time zone | NOT NULL | now()
sent_at | timestamp with time zone | NULL | 
~~~

## enrollment_problem_visibility (table)

~~~text
column | type | nullability | default / identity
workspace_id | uuid | NOT NULL | 
enrollment_id | uuid | NOT NULL | 
problem_id | uuid | NOT NULL | 
visible | boolean | NOT NULL | 
changed_by | uuid | NOT NULL | 
updated_at | timestamp with time zone | NOT NULL | now()
~~~

## enrollments (table)

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
publication_id | uuid | NOT NULL | 
workspace_id | uuid | NOT NULL | 
student_id | uuid | NOT NULL | 
status | text | NOT NULL | 'pending'::text
requested_at | timestamp with time zone | NOT NULL | now()
approved_at | timestamp with time zone | NULL | 
status_changed_at | timestamp with time zone | NOT NULL | now()
~~~

## features (table)

~~~text
column | type | nullability | default / identity
code | text | NOT NULL | 
category | text | NOT NULL | 
name_ko | text | NOT NULL | 
sort_order | integer | NOT NULL | 
~~~

## grades (table)

~~~text
column | type | nullability | default / identity
id | bigint | NOT NULL | IDENTITY a
submission_id | uuid | NOT NULL | 
grading_run_id | uuid | NULL | 
source | text | NOT NULL | 
recorded_by | uuid | NOT NULL | 
score | numeric(12,4) | NOT NULL | 
passed | boolean | NOT NULL | 
reason | text | NOT NULL | ''::text
recorded_at | timestamp with time zone | NOT NULL | now()
~~~

## grading_runs (table)

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
submission_id | uuid | NOT NULL | 
request_id | uuid | NOT NULL | 
source | text | NOT NULL | 
grader_user_id | uuid | NULL | 
outcome | text | NOT NULL | 
score | numeric(12,4) | NULL | 
passed | boolean | NULL | 
engine_version | text | NOT NULL | 
details_object_key | text | NULL | 
details_sha256 | text | NULL | 
graded_at | timestamp with time zone | NOT NULL | now()
~~~

## grading_test_results (table)

Trusted evaluator records results from immutable private manifest; hidden test details never returned to student API.

~~~text
column | type | nullability | default / identity
grading_run_id | uuid | NOT NULL | 
test_ref | text | NOT NULL | 
visibility | text | NOT NULL | 
outcome | text | NOT NULL | 
earned_points | numeric(12,4) | NOT NULL | 0
max_points | numeric(12,4) | NOT NULL | 
duration_ms | bigint | NULL | 
~~~

## help_articles (table)

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
slug | text | NOT NULL | 
locale | text | NOT NULL | 'ko-KR'::text
category | text | NOT NULL | 
title | text | NOT NULL | 
body | text | NOT NULL | 
status | text | NOT NULL | 'draft'::text
updated_by | uuid | NOT NULL | 
updated_at | timestamp with time zone | NOT NULL | now()
published_at | timestamp with time zone | NULL | 
~~~

## join_codes (table)

HMAC-SHA256 of six digit string with server-only secret. API generates cryptographically random code, rate limits guesses, handles collisions and rotates codes transactionally. Expired codes require revocation before reuse.

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
publication_id | uuid | NOT NULL | 
code_digest | text | NOT NULL | 
issued_by | uuid | NOT NULL | 
created_at | timestamp with time zone | NOT NULL | now()
expires_at | timestamp with time zone | NULL | 
revoked_at | timestamp with time zone | NULL | 
~~~

## lessons (table)

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
workspace_id | uuid | NOT NULL | 
legacy_id | text | NULL | 
title | text | NOT NULL | 
settings | jsonb | NOT NULL | '{}'::jsonb
position | integer | NOT NULL | 
created_at | timestamp with time zone | NOT NULL | now()
updated_at | timestamp with time zone | NOT NULL | now()
deleted_at | timestamp with time zone | NULL | 
~~~

## licenses (table)

Teacher seat assignment only. Backend must check teacher role, organization membership and effective seat cap in a serialized transaction. Management-only accounts do not receive seats.

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
billing_account_id | uuid | NOT NULL | 
user_id | uuid | NOT NULL | 
assigned_at | timestamp with time zone | NOT NULL | now()
revoked_at | timestamp with time zone | NULL | 
~~~

## organization_academic_years (table)

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
organization_id | uuid | NOT NULL | 
name | text | NOT NULL | 
starts_on | date | NOT NULL | 
ends_on | date | NOT NULL | 
archived_at | timestamp with time zone | NULL | 
~~~

## organization_audit_logs (table)

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
organization_id | uuid | NOT NULL | 
actor_user_id | uuid | NULL | 
action | text | NOT NULL | 
target_type | text | NOT NULL | 
target_id | uuid | NULL | 
details | jsonb | NOT NULL | '{}'::jsonb
created_at | timestamp with time zone | NOT NULL | now()
~~~

## organization_class_members (table)

~~~text
column | type | nullability | default / identity
organization_id | uuid | NOT NULL | 
class_id | uuid | NOT NULL | 
user_id | uuid | NOT NULL | 
role | text | NOT NULL | 
assigned_at | timestamp with time zone | NOT NULL | now()
revoked_at | timestamp with time zone | NULL | 
~~~

## organization_classes (table)

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
organization_id | uuid | NOT NULL | 
academic_year_id | uuid | NOT NULL | 
grade_id | uuid | NOT NULL | 
name | text | NOT NULL | 
archived_at | timestamp with time zone | NULL | 
~~~

## organization_grades (table)

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
organization_id | uuid | NOT NULL | 
academic_year_id | uuid | NOT NULL | 
name | text | NOT NULL | 
sort_order | integer | NOT NULL | 0
~~~

## organization_invitations (table)

Only SHA-256 token digest is stored. Backend must verify inviter role, verified email, expiry, and consume invitation transactionally; delivery and acceptance endpoint pending.

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
organization_id | uuid | NOT NULL | 
invited_by | uuid | NOT NULL | 
email | text | NULL | 
role | text | NOT NULL | 
token_hash | text | NOT NULL | 
created_at | timestamp with time zone | NOT NULL | now()
expires_at | timestamp with time zone | NOT NULL | 
accepted_at | timestamp with time zone | NULL | 
accepted_by | uuid | NULL | 
revoked_at | timestamp with time zone | NULL | 
email_redacted_at | timestamp with time zone | NULL | 
~~~

## organization_members (table)

Multiple roles per user permitted. Owner/admin alone do not consume a teacher seat; teaching requires active teacher membership plus license. Owner transfer and minimum-one-owner lifecycle must be handled atomically by trusted backend.

~~~text
column | type | nullability | default / identity
organization_id | uuid | NOT NULL | 
user_id | uuid | NOT NULL | 
role | text | NOT NULL | 
joined_at | timestamp with time zone | NOT NULL | now()
revoked_at | timestamp with time zone | NULL | 
~~~

## organizations (table)

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
billing_account_id | uuid | NOT NULL | 
billing_scope | text | NOT NULL | 'organization'::text
name | text | NOT NULL | 
organization_type | text | NOT NULL | 
logo_object_key | text | NULL | 
created_at | timestamp with time zone | NOT NULL | now()
archived_at | timestamp with time zone | NULL | 
~~~

## payment_refunds (table)

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
payment_id | uuid | NOT NULL | 
provider | text | NOT NULL | 
idempotency_key | uuid | NOT NULL | 
provider_refund_ref | text | NULL | 
amount_krw | bigint | NOT NULL | 
status | text | NOT NULL | 'pending'::text
reason | text | NOT NULL | ''::text
created_at | timestamp with time zone | NOT NULL | now()
completed_at | timestamp with time zone | NULL | 
~~~

## payment_webhook_events (table)

Only verified event identity and digest stored; signature and authoritative provider API amount/status verification required in backend. Do not store raw card or sensitive webhook payloads.

~~~text
column | type | nullability | default / identity
provider | text | NOT NULL | 
event_id | text | NOT NULL | 
event_type | text | NOT NULL | 
payload_sha256 | text | NOT NULL | 
verified_at | timestamp with time zone | NOT NULL | 
received_at | timestamp with time zone | NOT NULL | now()
status | text | NOT NULL | 'received'::text
processed_at | timestamp with time zone | NULL | 
last_error_code | text | NULL | 
~~~

## payments (table)

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
invoice_id | uuid | NOT NULL | 
billing_account_id | uuid | NOT NULL | 
provider | text | NOT NULL | 
payment_method_id | uuid | NULL | 
idempotency_key | uuid | NOT NULL | 
provider_payment_ref | text | NULL | 
status | text | NOT NULL | 'pending'::text
amount_krw | bigint | NOT NULL | 
created_at | timestamp with time zone | NOT NULL | now()
completed_at | timestamp with time zone | NULL | 
failure_code | text | NULL | 
retry_after | timestamp with time zone | NULL | 
~~~

## plan_addons (table)

~~~text
column | type | nullability | default / identity
plan_code | text | NOT NULL | 
addon_code | text | NOT NULL | 
~~~

## plan_features (table)

~~~text
column | type | nullability | default / identity
plan_code | text | NOT NULL | 
feature_code | text | NOT NULL | 
enabled | boolean | NOT NULL | 
~~~

## plans (table)

Public product catalog only. Nullable count limits and submission retention mean unlimited; history retention 0 means not provided. Storage uses decimal GB (1 GB = 1,000,000,000 bytes).

~~~text
column | type | nullability | default / identity
code | text | NOT NULL | 
name | text | NOT NULL | 
billing_scope | text | NOT NULL | 
currency | text | NOT NULL | 'KRW'::text
monthly_price | integer | NOT NULL | 
annual_price | integer | NOT NULL | 
teacher_seats | integer | NOT NULL | 
max_workspaces | integer | NULL | 
max_published_workspaces | integer | NULL | 
max_students_per_workspace | integer | NULL | 
max_lessons_per_workspace | integer | NULL | 
max_problems_per_lesson | integer | NULL | 
storage_bytes | bigint | NOT NULL | 
trash_retention_days | integer | NOT NULL | 
backup_retention_days | integer | NOT NULL | 
workspace_history_days | integer | NOT NULL | 
student_history_days | integer | NOT NULL | 
submission_retention_days | integer | NULL | 
addons_allowed | boolean | NOT NULL | 
support_priority | smallint | NOT NULL | 
sort_order | smallint | NOT NULL | 
updated_at | timestamp with time zone | NOT NULL | now()
~~~

## privacy_requests (table)

Workflow only. No export, account deletion, anonymization, consent verification, legal hold, or R2 purge is executed by changing status. Operator must verify identity and actual fulfillment outside this table; do not store identity documents or raw personal data here.

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
subject_user_id | uuid | NOT NULL | 
request_id | uuid | NOT NULL | 
kind | text | NOT NULL | 
status | text | NOT NULL | 'received'::text
verified_by | uuid | NULL | 
verified_at | timestamp with time zone | NULL | 
resolved_by | uuid | NULL | 
resolved_at | timestamp with time zone | NULL | 
resolution_code | text | NULL | 
created_at | timestamp with time zone | NOT NULL | now()
updated_at | timestamp with time zone | NOT NULL | now()
~~~

## problem_attempts (table)

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
workspace_id | uuid | NOT NULL | 
enrollment_id | uuid | NOT NULL | 
problem_id | uuid | NOT NULL | 
snapshot_id | uuid | NOT NULL | 
request_id | uuid | NOT NULL | 
outcome | text | NOT NULL | 
counted | boolean | NOT NULL | true
reported_score | numeric(12,4) | NULL | 
duration_ms | bigint | NULL | 
recorded_at | timestamp with time zone | NOT NULL | now()
practice | boolean | NOT NULL | false
~~~

## problem_deadlines (table)

~~~text
column | type | nullability | default / identity
workspace_id | uuid | NOT NULL | 
publication_id | uuid | NOT NULL | 
problem_id | uuid | NOT NULL | 
due_at | timestamp with time zone | NOT NULL | 
updated_by | uuid | NOT NULL | 
updated_at | timestamp with time zone | NOT NULL | now()
~~~

## problem_libraries (table)

~~~text
column | type | nullability | default / identity
workspace_id | uuid | NOT NULL | 
problem_id | uuid | NOT NULL | 
library_id | uuid | NOT NULL | 
~~~

## problem_private_materials (table)

~~~text
column | type | nullability | default / identity
problem_id | uuid | NOT NULL | 
workspace_id | uuid | NOT NULL | 
teacher_notes | text | NOT NULL | ''::text
answer_object_key | text | NULL | 
answer_sha256 | text | NULL | 
grading_settings | jsonb | NOT NULL | '{}'::jsonb
~~~

## problem_project_nodes (table)

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
workspace_id | uuid | NOT NULL | 
problem_id | uuid | NOT NULL | 
legacy_id | text | NULL | 
path | text | NOT NULL | 
node_type | text | NOT NULL | 
object_key | text | NULL | 
sha256 | text | NULL | 
size_bytes | bigint | NULL | 
read_only | boolean | NOT NULL | false
allow_student_delete | boolean | NOT NULL | false
allow_student_rename | boolean | NOT NULL | false
required_gui_form | jsonb | NULL | 
~~~

## problem_tests (table)

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
workspace_id | uuid | NOT NULL | 
problem_id | uuid | NOT NULL | 
legacy_id | text | NULL | 
test_type | text | NOT NULL | 
visibility | text | NOT NULL | 'public'::text
official_only | boolean | NOT NULL | false
weight | numeric(12,4) | NOT NULL | 
required | boolean | NOT NULL | false
position | integer | NOT NULL | 
payload_object_key | text | NOT NULL | 
sha256 | text | NOT NULL | 
size_bytes | bigint | NOT NULL | 
~~~

## problems (table)

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
workspace_id | uuid | NOT NULL | 
lesson_id | uuid | NOT NULL | 
legacy_id | text | NULL | 
title | text | NOT NULL | 
description | text | NOT NULL | ''::text
problem_type | text | NOT NULL | 
language | text | NULL | 
points | numeric(12,4) | NOT NULL | 10
position | integer | NOT NULL | 
difficulty | text | NULL | 
learning_objectives | text | NOT NULL | ''::text
hint | text | NOT NULL | ''::text
examples | jsonb | NOT NULL | '[]'::jsonb
settings | jsonb | NOT NULL | '{}'::jsonb
quiz_prompt | jsonb | NULL | 
project_settings | jsonb | NOT NULL | '{}'::jsonb
assessment_mode | text | NOT NULL | 'learning'::text
require_identity_confirmation | boolean | NOT NULL | false
ai_help | boolean | NOT NULL | false
ai_tutor_guidance | text | NOT NULL | ''::text
deferred_grading | boolean | NOT NULL | false
grading_version | bigint | NOT NULL | 1
allow_student_create_file | boolean | NOT NULL | false
allow_student_create_folder | boolean | NOT NULL | false
created_at | timestamp with time zone | NOT NULL | now()
updated_at | timestamp with time zone | NOT NULL | now()
deleted_at | timestamp with time zone | NULL | 
~~~

## profiles (table)

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | 
display_name | text | NOT NULL | ''::text
avatar_url | text | NULL | 
locale | text | NOT NULL | 'ko-KR'::text
created_at | timestamp with time zone | NOT NULL | now()
~~~

## promotion_redemptions (table)

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
invoice_id | uuid | NOT NULL | 
billing_account_id | uuid | NOT NULL | 
promotion_code | text | NOT NULL | 
promotion_kind | text | NOT NULL | 
discount_krw | bigint | NOT NULL | 
status | text | NOT NULL | 'reserved'::text
created_at | timestamp with time zone | NOT NULL | now()
finalized_at | timestamp with time zone | NULL | 
~~~

## promotions (table)

First-payment campaign is seeded disabled pending launch dates, VAT, discount scope and eligibility approval. Base-only and non-stackable are provisional conservative defaults; coupon codes use server-keyed digest.

~~~text
column | type | nullability | default / identity
code | text | NOT NULL | 
kind | text | NOT NULL | 
name | text | NOT NULL | 
discount_percent | integer | NOT NULL | 
discount_scope | text | NOT NULL | 
eligible_plan | text | NULL | 
eligible_cycle | text | NULL | 
coupon_digest | text | NULL | 
active | boolean | NOT NULL | false
starts_at | timestamp with time zone | NULL | 
ends_at | timestamp with time zone | NULL | 
max_redemptions | integer | NULL | 
issued_by | uuid | NULL | 
revision | bigint | NOT NULL | 0
~~~

## publication_snapshot_problems (table)

~~~text
column | type | nullability | default / identity
workspace_id | uuid | NOT NULL | 
snapshot_id | uuid | NOT NULL | 
problem_id | uuid | NOT NULL | 
grading_version | bigint | NOT NULL | 
max_points | numeric(12,4) | NOT NULL | 10
attempt_limit | integer | NOT NULL | 10
exhaustion_action | text | NOT NULL | 'practice'::text
~~~

## publication_snapshots (table)

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
workspace_id | uuid | NOT NULL | 
version_number | bigint | NOT NULL | 
source_draft_revision | bigint | NOT NULL | 
created_by | uuid | NOT NULL | 
student_manifest_key | text | NOT NULL | 
student_manifest_sha256 | text | NOT NULL | 
private_manifest_key | text | NOT NULL | 
private_manifest_sha256 | text | NOT NULL | 
created_at | timestamp with time zone | NOT NULL | now()
sealed_at | timestamp with time zone | NULL | 
~~~

## publications (table)

One stable classroom per workspace. Re-publication changes snapshot pointer only. Scheduled start requires trusted worker; effective end is evaluated by time. Scheduled publication does not reserve quota.

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
workspace_id | uuid | NOT NULL | 
snapshot_id | uuid | NULL | 
status | text | NOT NULL | 'offline'::text
approval_required | boolean | NOT NULL | false
join_enabled | boolean | NOT NULL | true
scheduled_start_at | timestamp with time zone | NULL | 
scheduled_end_at | timestamp with time zone | NULL | 
published_at | timestamp with time zone | NULL | 
updated_at | timestamp with time zone | NOT NULL | now()
enrollment_revision | bigint | NOT NULL | 0
~~~

## resubmission_requests (table)

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
submission_id | uuid | NOT NULL | 
requested_by | uuid | NOT NULL | 
message | text | NOT NULL | ''::text
requested_at | timestamp with time zone | NOT NULL | now()
expires_at | timestamp with time zone | NULL | 
fulfilled_by | uuid | NULL | 
closed_at | timestamp with time zone | NULL | 
~~~

## service_announcements (table)

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
title | text | NOT NULL | 
body | text | NOT NULL | 
audience | text | NOT NULL | 'all'::text
kind | text | NOT NULL | 
status | text | NOT NULL | 'draft'::text
starts_at | timestamp with time zone | NOT NULL | now()
ends_at | timestamp with time zone | NULL | 
updated_by | uuid | NOT NULL | 
updated_at | timestamp with time zone | NOT NULL | now()
~~~

## service_components (table)

~~~text
column | type | nullability | default / identity
code | text | NOT NULL | 
name | text | NOT NULL | 
status | text | NOT NULL | 'unknown'::text
observed_at | timestamp with time zone | NULL | 
~~~

## service_feature_flags (table)

All initial switches disabled. Backend must enforce flags; this table alone does not activate or disable external services.

~~~text
column | type | nullability | default / identity
code | text | NOT NULL | 
description | text | NOT NULL | 
enabled | boolean | NOT NULL | false
updated_by | uuid | NULL | 
updated_at | timestamp with time zone | NOT NULL | now()
~~~

## service_incident_updates (table)

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
incident_id | uuid | NOT NULL | 
author_id | uuid | NOT NULL | 
body | text | NOT NULL | 
public_visible | boolean | NOT NULL | false
created_at | timestamp with time zone | NOT NULL | now()
~~~

## service_incidents (table)

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
component_code | text | NOT NULL | 
title | text | NOT NULL | 
severity | text | NOT NULL | 
status | text | NOT NULL | 'investigating'::text
public_visible | boolean | NOT NULL | false
opened_by | uuid | NOT NULL | 
opened_at | timestamp with time zone | NOT NULL | now()
resolved_at | timestamp with time zone | NULL | 
~~~

## service_usage_budgets (table)

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
component_code | text | NOT NULL | 
metric | text | NOT NULL | 
unit | text | NOT NULL | 
period_start | timestamp with time zone | NOT NULL | 
period_end | timestamp with time zone | NOT NULL | 
source | text | NOT NULL | 
limit_amount | numeric(24,6) | NOT NULL | 
warning_percent | integer | NOT NULL | 80
updated_by | uuid | NOT NULL | 
~~~

## service_usage_samples (table)

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
component_code | text | NOT NULL | 
metric | text | NOT NULL | 
unit | text | NOT NULL | 
period_start | timestamp with time zone | NOT NULL | 
period_end | timestamp with time zone | NOT NULL | 
amount | numeric(24,6) | NOT NULL | 
source | text | NOT NULL | 
collected_at | timestamp with time zone | NOT NULL | now()
~~~

## storage_object_dependencies (table)

Manifest to underlying object pins. All transitive references must be registered before publication or submission is finalized. Do not remove links while parent is still retained.

~~~text
column | type | nullability | default / identity
parent_key | text | NOT NULL | 
child_key | text | NOT NULL | 
~~~

## storage_objects (table)

~~~text
column | type | nullability | default / identity
object_key | text | NOT NULL | 
billing_account_id | uuid | NOT NULL | 
workspace_id | uuid | NULL | 
request_id | uuid | NOT NULL | 
purpose | text | NOT NULL | 
status | text | NOT NULL | 'reserved'::text
reserved_bytes | bigint | NOT NULL | 
size_bytes | bigint | NULL | 
sha256 | text | NULL | 
created_at | timestamp with time zone | NOT NULL | now()
reservation_expires_at | timestamp with time zone | NOT NULL | 
verified_at | timestamp with time zone | NULL | 
delete_requested_at | timestamp with time zone | NULL | 
deleted_at | timestamp with time zone | NULL | 
~~~

## student_code_versions (table)

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
workspace_id | uuid | NOT NULL | 
enrollment_id | uuid | NOT NULL | 
problem_id | uuid | NOT NULL | 
snapshot_id | uuid | NOT NULL | 
draft_revision | bigint | NOT NULL | 
object_key | text | NOT NULL | 
created_at | timestamp with time zone | NOT NULL | now()
retain_until | timestamp with time zone | NOT NULL | 
~~~

## student_feedback (table)

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
submission_id | uuid | NOT NULL | 
author_id | uuid | NOT NULL | 
body | text | NOT NULL | 
file_path | text | NULL | 
line_start | integer | NULL | 
line_end | integer | NULL | 
created_at | timestamp with time zone | NOT NULL | now()
~~~

## student_presence (table)

~~~text
column | type | nullability | default / identity
enrollment_id | uuid | NOT NULL | 
workspace_id | uuid | NOT NULL | 
current_problem_id | uuid | NULL | 
last_seen_at | timestamp with time zone | NOT NULL | now()
~~~

## student_progress (table)

Stable enrollment/problem identity, optimistic draft revision, client-reported active seconds and local learning state; never authoritative grading.

~~~text
column | type | nullability | default / identity
workspace_id | uuid | NOT NULL | 
enrollment_id | uuid | NOT NULL | 
problem_id | uuid | NOT NULL | 
snapshot_id | uuid | NOT NULL | 
state | text | NOT NULL | 'in_progress'::text
draft_revision | bigint | NOT NULL | 1
draft_object_key | text | NULL | 
draft_sha256 | text | NULL | 
draft_size_bytes | bigint | NULL | 
active_seconds | bigint | NOT NULL | 0
started_at | timestamp with time zone | NOT NULL | now()
updated_at | timestamp with time zone | NOT NULL | now()
~~~

## submissions (table)

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
workspace_id | uuid | NOT NULL | 
enrollment_id | uuid | NOT NULL | 
problem_id | uuid | NOT NULL | 
snapshot_id | uuid | NOT NULL | 
request_id | uuid | NOT NULL | 
manifest_object_key | text | NOT NULL | 
manifest_sha256 | text | NOT NULL | 
size_bytes | bigint | NOT NULL | 
submitted_at | timestamp with time zone | NOT NULL | now()
submission_order | bigint | NOT NULL | IDENTITY a
~~~

## subscription_addons (table)

Recurring add-on purchases billed with base plan; quantity supports repeat purchases. Student quota increments apply to every workspace in account.

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
subscription_id | uuid | NOT NULL | 
plan_code | text | NOT NULL | 
source | text | NOT NULL | 'paid'::text
billing_cycle | text | NOT NULL | 
addon_code | text | NOT NULL | 
quantity | integer | NOT NULL | 
unit_price_krw | integer | NOT NULL | 
period_start | timestamp with time zone | NOT NULL | 
period_end | timestamp with time zone | NOT NULL | 
cancel_at_period_end | boolean | NOT NULL | false
revoked_at | timestamp with time zone | NULL | 
created_at | timestamp with time zone | NOT NULL | now()
invoice_item_id | uuid | NOT NULL | 
~~~

## subscription_policies (table)

~~~text
column | type | nullability | default / identity
id | boolean | NOT NULL | true
payment_grace_days | integer | NOT NULL | 
organization_grace_days | integer | NOT NULL | 
pro_trial_days | integer | NOT NULL | 
trial_requires_payment_method | boolean | NOT NULL | 
trial_auto_renews | boolean | NOT NULL | 
trial_addons_allowed | boolean | NOT NULL | 
launch_first_payment_discount_percent | integer | NOT NULL | 
beta_pro_months | integer | NOT NULL | 
~~~

## subscriptions (table)

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
billing_account_id | uuid | NOT NULL | 
billing_scope | text | NOT NULL | 
plan_code | text | NOT NULL | 
source | text | NOT NULL | 
billing_cycle | text | NOT NULL | 
status | text | NOT NULL | 
period_start | timestamp with time zone | NOT NULL | 
period_end | timestamp with time zone | NOT NULL | 
payment_failed_at | timestamp with time zone | NULL | 
payment_grace_until | timestamp with time zone | NULL | 
cancel_at_period_end | boolean | NOT NULL | false
ended_at | timestamp with time zone | NULL | 
closed_at | timestamp with time zone | NULL | 
unit_price_krw | integer | NOT NULL | 
created_at | timestamp with time zone | NOT NULL | now()
last_paid_invoice_id | uuid | NULL | 
~~~

## support_messages (table)

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
ticket_id | uuid | NOT NULL | 
request_id | uuid | NOT NULL | 
sender_kind | text | NOT NULL | 
sender_user_id | uuid | NULL | 
visibility | text | NOT NULL | 'customer'::text
body | text | NOT NULL | 
ai_model | text | NULL | 
created_at | timestamp with time zone | NOT NULL | now()
~~~

## support_ticket_events (table)

~~~text
column | type | nullability | default / identity
id | bigint | NOT NULL | IDENTITY a
ticket_id | uuid | NOT NULL | 
old_status | text | NULL | 
new_status | text | NOT NULL | 
old_admin_id | uuid | NULL | 
new_admin_id | uuid | NULL | 
created_at | timestamp with time zone | NOT NULL | now()
~~~

## support_tickets (table)

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
requester_id | uuid | NOT NULL | 
billing_account_id | uuid | NULL | 
request_id | uuid | NOT NULL | 
category | text | NOT NULL | 
subject | text | NOT NULL | 
status | text | NOT NULL | 'open'::text
plan_code | text | NOT NULL | 'free'::text
priority | smallint | NOT NULL | 0
assigned_admin_id | uuid | NULL | 
created_at | timestamp with time zone | NOT NULL | now()
updated_at | timestamp with time zone | NOT NULL | now()
resolved_at | timestamp with time zone | NULL | 
closed_at | timestamp with time zone | NULL | 
~~~

## trial_claims (table)

Account-level one-time claim. Trusted backend must atomically create matching personal Pro trial and claim; no automatic trial granted.

~~~text
column | type | nullability | default / identity
user_id | uuid | NOT NULL | 
subscription_id | uuid | NOT NULL | 
claimed_at | timestamp with time zone | NOT NULL | now()
~~~

## user_roles (table)

~~~text
column | type | nullability | default / identity
user_id | uuid | NOT NULL | 
role | text | NOT NULL | 
created_at | timestamp with time zone | NOT NULL | now()
~~~

## workspace_backups (table)

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
workspace_id | uuid | NOT NULL | 
draft_revision | bigint | NOT NULL | 
object_key | text | NOT NULL | 
kind | text | NOT NULL | 
created_at | timestamp with time zone | NOT NULL | now()
retain_until | timestamp with time zone | NOT NULL | 
~~~

## workspace_libraries (table)

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
workspace_id | uuid | NOT NULL | 
legacy_id | text | NULL | 
name | text | NOT NULL | 
purpose | text | NOT NULL | 
object_key | text | NOT NULL | 
sha256 | text | NOT NULL | 
size_bytes | bigint | NOT NULL | 
~~~

## workspace_shares (table)

Clone sharing is available all tiers; edit/grade requires Education licensed active institution teacher. Backend must validate grantor authority and entitlement on each use.

~~~text
column | type | nullability | default / identity
workspace_id | uuid | NOT NULL | 
grantee_user_id | uuid | NOT NULL | 
granted_by | uuid | NOT NULL | 
permission | text | NOT NULL | 
created_at | timestamp with time zone | NOT NULL | now()
revoked_at | timestamp with time zone | NULL | 
~~~

## workspace_trash (table)

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
workspace_id | uuid | NOT NULL | 
deleted_at | timestamp with time zone | NOT NULL | 
retain_until | timestamp with time zone | NOT NULL | 
restored_at | timestamp with time zone | NULL | 
~~~

## workspace_versions (table)

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
workspace_id | uuid | NOT NULL | 
draft_revision | bigint | NOT NULL | 
object_key | text | NOT NULL | 
created_by | uuid | NOT NULL | 
created_at | timestamp with time zone | NOT NULL | now()
retain_until | timestamp with time zone | NOT NULL | 
label | text | NOT NULL | ''::text
~~~

## workspaces (table)

Draft only; publication uses immutable snapshots, implemented in step 7-6. Organization owns its workspace independently of creator. No tier-based count limit on drafts.

~~~text
column | type | nullability | default / identity
id | uuid | NOT NULL | gen_random_uuid()
billing_account_id | uuid | NOT NULL | 
organization_id | uuid | NULL | 
created_by | uuid | NOT NULL | 
title | text | NOT NULL | 
description | text | NOT NULL | ''::text
settings | jsonb | NOT NULL | '{}'::jsonb
source_schema_version | integer | NULL | 
legacy_id | text | NULL | 
draft_revision | bigint | NOT NULL | 1
created_at | timestamp with time zone | NOT NULL | now()
updated_at | timestamp with time zone | NOT NULL | now()
deleted_at | timestamp with time zone | NULL | 
~~~

## active_service_announcements (view)

~~~text
column | type | nullability | default / identity
id | uuid | NULL | 
title | text | NULL | 
body | text | NULL | 
audience | text | NULL | 
kind | text | NULL | 
starts_at | timestamp with time zone | NULL | 
ends_at | timestamp with time zone | NULL | 
~~~

## billing_entitlements (view)

Backend-only time-based entitlement calculation. Organization read_only overrides catalog features and quota values. Existing content exceptions and quota enforcement are implemented later. No account is automatically created.

~~~text
column | type | nullability | default / identity
billing_account_id | uuid | NULL | 
scope | text | NULL | 
owner_user_id | uuid | NULL | 
subscription_id | uuid | NULL | 
access_state | text | NULL | 
effective_plan_code | text | NULL | 
access_end | timestamp with time zone | NULL | 
source | text | NULL | 
billing_cycle | text | NULL | 
teacher_seats | numeric | NULL | 
max_published_workspaces | numeric | NULL | 
max_students_per_workspace | numeric | NULL | 
storage_bytes | numeric | NULL | 
workspace_history_days | numeric | NULL | 
student_history_days | numeric | NULL | 
trash_retention_days | numeric | NULL | 
backup_retention_days | integer | NULL | 
submission_retention_days | integer | NULL | 
can_purchase_addons | boolean | NULL | 
can_write | boolean | NULL | 
~~~

## billing_fulfillment_queue (view)

~~~text
column | type | nullability | default / identity
invoice_id | uuid | NULL | 
billing_account_id | uuid | NULL | 
subscription_id | uuid | NULL | 
kind | text | NULL | 
plan_code | text | NULL | 
billing_cycle | text | NULL | 
period_start | timestamp with time zone | NULL | 
period_end | timestamp with time zone | NULL | 
paid_at | timestamp with time zone | NULL | 
needs_refund_reconciliation | boolean | NULL | 
~~~

## billing_payment_summary (view)

~~~text
column | type | nullability | default / identity
invoice_id | uuid | NULL | 
billing_account_id | uuid | NULL | 
plan_code | text | NULL | 
billing_cycle | text | NULL | 
kind | text | NULL | 
status | text | NULL | 
subtotal_krw | bigint | NULL | 
discount_krw | bigint | NULL | 
total_krw | bigint | NULL | 
paid_at | timestamp with time zone | NULL | 
captured_krw | bigint | NULL | 
refunded_krw | numeric | NULL | 
refund_pending_krw | numeric | NULL | 
net_paid_krw | numeric | NULL | 
~~~

## billing_refund_review_queue (view)

~~~text
column | type | nullability | default / identity
refund_id | uuid | NULL | 
payment_id | uuid | NULL | 
invoice_id | uuid | NULL | 
billing_account_id | uuid | NULL | 
subscription_id | uuid | NULL | 
status | text | NULL | 
amount_krw | bigint | NULL | 
completed_at | timestamp with time zone | NULL | 
~~~

## current_official_grades (view)

Latest graded submission wins; latest grade event on it wins. New ungraded submissions retain prior official grade until grading. Scores use original submitted snapshot.

~~~text
column | type | nullability | default / identity
workspace_id | uuid | NULL | 
enrollment_id | uuid | NULL | 
problem_id | uuid | NULL | 
submission_id | uuid | NULL | 
snapshot_id | uuid | NULL | 
grade_id | bigint | NULL | 
score | numeric(12,4) | NULL | 
max_points | numeric(12,4) | NULL | 
passed | boolean | NULL | 
source | text | NULL | 
recorded_by | uuid | NULL | 
recorded_at | timestamp with time zone | NULL | 
~~~

## operations_queue_summary (view)

~~~text
column | type | nullability | default / identity
support_pending | bigint | NULL | 
support_waiting_user | bigint | NULL | 
email_pending | bigint | NULL | 
email_stale_sends | bigint | NULL | 
stale_jobs | bigint | NULL | 
active_incidents | bigint | NULL | 
budget_alerts | bigint | NULL | 
~~~

## organization_license_summary (view)

~~~text
column | type | nullability | default / identity
organization_id | uuid | NULL | 
billing_account_id | uuid | NULL | 
access_state | text | NULL | 
storage_bytes | numeric | NULL | 
teacher_seats | numeric | NULL | 
assigned_seats | bigint | NULL | 
available_seats | numeric | NULL | 
over_limit_seats | numeric | NULL | 
can_write | boolean | NULL | 
~~~

## publication_status (view)

~~~text
column | type | nullability | default / identity
publication_id | uuid | NULL | 
workspace_id | uuid | NULL | 
snapshot_id | uuid | NULL | 
status | text | NULL | 
approval_required | boolean | NULL | 
is_live | boolean | NULL | 
can_join | boolean | NULL | 
scheduled_start_at | timestamp with time zone | NULL | 
scheduled_end_at | timestamp with time zone | NULL | 
max_students_per_workspace | numeric | NULL | 
max_published_workspaces | numeric | NULL | 
active_students | bigint | NULL | 
pending_students | bigint | NULL | 
~~~

## service_budget_status (view)

~~~text
column | type | nullability | default / identity
id | uuid | NULL | 
component_code | text | NULL | 
metric | text | NULL | 
unit | text | NULL | 
period_start | timestamp with time zone | NULL | 
period_end | timestamp with time zone | NULL | 
source | text | NULL | 
limit_amount | numeric(24,6) | NULL | 
warning_percent | integer | NULL | 
observed_amount | numeric(24,6) | NULL | 
collected_at | timestamp with time zone | NULL | 
budget_status | text | NULL | 
~~~

## storage_cleanup_candidates (view)

~~~text
column | type | nullability | default / identity
object_key | text | NULL | 
billing_account_id | uuid | NULL | 
workspace_id | uuid | NULL | 
status | text | NULL | 
charged_bytes | bigint | NULL | 
~~~

## storage_live_references (view)

~~~text
column | type | nullability | default / identity
object_key | text | NULL | 
source | text | NULL | 
~~~

## storage_retention_status (view)

~~~text
column | type | nullability | default / identity
kind | text | NULL | 
id | uuid | NULL | 
workspace_id | uuid | NULL | 
object_key | text | NULL | 
retain_until | timestamp with time zone | NULL | 
can_restore | boolean | NULL | 
~~~

## storage_usage (view)

~~~text
column | type | nullability | default / identity
billing_account_id | uuid | NULL | 
effective_plan_code | text | NULL | 
access_state | text | NULL | 
limit_bytes | numeric | NULL | 
used_bytes | numeric | NULL | 
reserved_bytes | numeric | NULL | 
cleanup_pending_bytes | numeric | NULL | 
available_bytes | numeric | NULL | 
over_limit_bytes | numeric | NULL | 
~~~

## student_grade_summary (view)

~~~text
column | type | nullability | default / identity
workspace_id | uuid | NULL | 
enrollment_id | uuid | NULL | 
student_id | uuid | NULL | 
visible_problems | bigint | NULL | 
completed_or_graded_problems | bigint | NULL | 
graded_problems | bigint | NULL | 
officially_passed_problems | bigint | NULL | 
official_score_total | numeric | NULL | 
graded_max_points_total | numeric | NULL | 
current_max_points_total | numeric | NULL | 
reported_active_seconds | numeric | NULL | 
counted_attempts | numeric | NULL | 
~~~

## student_problem_summary (view)

~~~text
column | type | nullability | default / identity
workspace_id | uuid | NULL | 
enrollment_id | uuid | NULL | 
student_id | uuid | NULL | 
snapshot_id | uuid | NULL | 
problem_id | uuid | NULL | 
current_max_points | numeric(12,4) | NULL | 
attempt_limit | integer | NULL | 
learning_state | text | NULL | 
draft_revision | bigint | NULL | 
reported_active_seconds | bigint | NULL | 
attempts | bigint | NULL | 
counted_attempts | bigint | NULL | 
grade_id | bigint | NULL | 
official_score | numeric(12,4) | NULL | 
official_max_points | numeric(12,4) | NULL | 
official_passed | boolean | NULL | 
graded_snapshot_id | uuid | NULL | 
~~~

## support_queue (view)

~~~text
column | type | nullability | default / identity
id | uuid | NULL | 
requester_id | uuid | NULL | 
subject | text | NULL | 
category | text | NULL | 
status | text | NULL | 
plan_code | text | NULL | 
priority | smallint | NULL | 
assigned_admin_id | uuid | NULL | 
created_at | timestamp with time zone | NULL | 
updated_at | timestamp with time zone | NULL | 
customer_message_count | bigint | NULL | 
~~~
