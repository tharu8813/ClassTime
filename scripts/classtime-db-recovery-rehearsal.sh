#!/usr/bin/env bash
set -euo pipefail
# Only the freshly created GitHub-hosted replay stack; never use a linked URL.
[[ $# -eq 0 && "$GITHUB_ACTIONS" == true && "$RUNNER_OS" == Linux ]]
root="$(cd -- "$(dirname -- "$0")/.." && pwd)"
cd "$root"
mapfile -t db < <(docker ps --filter name=supabase_db_ --format '{{.ID}}')
[[ ${#db[@]} -eq 1 ]]
container_id="${db[0]}"
# Use only the disposable container's own initialization password. Never
# export it to the runner, print it, or read any linked project credentials.
local_db_exec() {
  docker exec -i "$container_id" sh -c '
    if [ "$1" = supabase_admin ]; then
      export PGPASSWORD="${POSTGRES_PASSWORD:?Missing disposable initialization password}"
    fi
    shift
    exec "$@"
  ' sh "$db_role" "$@"
}
sql() { local_db_exec psql -X --no-password -U "$db_role" -d "$1" -v ON_ERROR_STOP=1 "${@:2}"; }
db_role=postgres
if [[ "$(sql postgres -Atc "select rolsuper from pg_roles where rolname=current_user")" != t ]]; then
  db_role=supabase_admin
fi
[[ "$(sql postgres -Atc "select rolsuper from pg_roles where rolname=current_user")" == t ]]
sql postgres -c "do \$\$ begin
  if (select count(*) from supabase_migrations.schema_migrations) <> 55
     or not exists(select 1 from supabase_migrations.schema_migrations where version='20261210042218')
     or to_regclass('private.classroom_owner') is null
     or exists(select 1 from private.classroom_owner)
     or exists(select 1 from auth.users)
     or exists(select 1 from public.workspaces)
     or exists(select 1 from public.payments)
  then raise exception 'Not the clean post-migration rehearsal database'; end if;
end \$\$;"
temp="$(mktemp -d)"
target=classtime_recovery_fixture
created=0
restore_lists=""
cleanup() {
  if [[ "$created" == 1 ]]; then local_db_exec dropdb --no-password -U "$db_role" --if-exists "$target" >/dev/null 2>&1 || true; fi
  if [[ -n "$restore_lists" ]]; then docker exec "$container_id" rm -rf -- "$restore_lists" >/dev/null 2>&1 || true; fi
  rm -rf -- "$temp"
}
trap cleanup EXIT
fixture=supabase/review/private_classroom_promoted_regression.sql
[[ "$(grep -cx 'rollback;' "$fixture")" == 1 ]]
sed 's/^rollback;$/commit;/' "$fixture" | sql postgres
sql postgres < supabase/review/backup_recovery_verify.sql
# Preserve database ownership: public schema may be owned by pg_database_owner,
# whose implicit membership is specific to the current database.
source_owner="$(sql postgres -Atc "select pg_get_userbyid(datdba) from pg_database where datname=current_database()")"
[[ "$source_owner" =~ ^[a-zA-Z_][a-zA-Z_0-9]*$ ]]
# Exercise the same authorized DDL role against both source and restored DB.
probe_rls() {
  sql "$1" <<'SQL'
BEGIN;
SET LOCAL ROLE postgres;
CREATE TABLE public.backup_recovery_rls_probe(id integer);
DO $$ BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.backup_recovery_rls_probe'::regclass)
    THEN RAISE EXCEPTION 'Automatic RLS event trigger did not fire'; END IF;
END $$;
ROLLBACK;
SQL
}
probe_rls postgres
sql postgres -At < supabase/review/backup_recovery_snapshot.sql > "$temp/source.snapshot"
test -s "$temp/source.snapshot"
# Supabase's managed GraphQL wrapper is initialized outside CREATE EXTENSION;
# an empty database cannot reconstruct it via pg_dump alone. Explicitly
# scope this application recovery drill to the database excluding GraphQL.
# Do not drop or change GraphQL on the source, or ignore restore errors.
local_db_exec pg_dump -U "$db_role" --no-password -Fc \
  --exclude-extension=pg_graphql --exclude-schema=graphql --exclude-schema=graphql_public \
  postgres > "$temp/classtime.dump"
test -s "$temp/classtime.dump"
(cd "$temp" && sha256sum classtime.dump > checksum && sha256sum -c checksum)
local_db_exec createdb --no-password -U "$db_role" --owner="$source_owner" --template=template0 "$target"
created=1
[[ "$(sql "$target" -Atc "select to_regclass('public.workspaces') is null")" == t ]]
# Supautils requires event triggers and their functions to have matching
# privilege classes. Restore non-superuser-owned event triggers under their
# original owner after all dependencies have been restored as administrator.
# Preserve the exact archive TOC records (including comments), not rewritten DDL.
local_db_exec pg_restore --list < "$temp/classtime.dump" > "$temp/toc"
sql postgres -At -F '|' -c "select e.evtname, r.rolname from pg_event_trigger e join pg_roles r on r.oid=e.evtowner where not r.rolsuper order by e.evtname" > "$temp/event-owners"
test -s "$temp/event-owners"
cp "$temp/toc" "$temp/main-list"
restore_lists="$(docker exec "$container_id" mktemp -d)"
while IFS='|' read -r name owner; do
  [[ "$name" =~ ^[a-zA-Z_][a-zA-Z_0-9]*$ && "$owner" =~ ^[a-zA-Z_][a-zA-Z_0-9]*$ ]]
  # Exactly one trigger TOC entry must exist. Other associated entries are
  # restored with the same role. No unrelated TOC entry is discarded.
  awk -v n="$name" -v o="$owner" '$0 ~ (" EVENT TRIGGER - " n " " o "$") {print}' "$temp/main-list" > "$temp/trigger-$name"
  [[ "$(wc -l < "$temp/trigger-$name")" -eq 1 ]]
  awk -v n="$name" '$0 ~ (" (COMMENT|SECURITY LABEL) - EVENT TRIGGER " n "( |$)") {print}' "$temp/main-list" >> "$temp/trigger-$name"
  awk 'NR==FNR {a[$0]=1;next} !($0 in a)' "$temp/trigger-$name" "$temp/main-list" > "$temp/next-list"
  mv "$temp/next-list" "$temp/main-list"
  docker exec -i "$container_id" sh -c 'cat > "$1"' sh "$restore_lists/$name.list" < "$temp/trigger-$name"
done < "$temp/event-owners"
docker exec -i "$container_id" sh -c 'cat > "$1"' sh "$restore_lists/main.list" < "$temp/main-list"
local_db_exec pg_restore -U "$db_role" --no-password --exit-on-error --single-transaction --use-list="$restore_lists/main.list" -d "$target" < "$temp/classtime.dump"
while IFS='|' read -r name owner; do
  local_db_exec pg_restore -U "$db_role" --no-password --exit-on-error --single-transaction --role="$owner" --use-list="$restore_lists/$name.list" -d "$target" < "$temp/classtime.dump"
done < "$temp/event-owners"
# Compare fingerprints before probing restored DDL.
sql "$target" -At < supabase/review/backup_recovery_snapshot.sql > "$temp/target.snapshot"
if ! cmp -s "$temp/source.snapshot" "$temp/target.snapshot"; then
  # Only table names, counts and hashes, never raw fixture rows.
  diff -u "$temp/source.snapshot" "$temp/target.snapshot" || true
  exit 1
fi
probe_rls "$target"
sql "$target" < supabase/review/backup_recovery_verify.sql
echo 'PASS: ClassTime 55-migration logical backup/restore, data fingerprints, ACL, RLS and owner/student RPC regression.'
# Read-only aggregate inventory and rollback rehearsal on the populated clone.
docker exec -i "$container_id" psql -X -U postgres -d "$target" -v ON_ERROR_STOP=1 < supabase/review/multi_teacher_migration_preflight.sql
{
  printf 'BEGIN;\n'
  cat supabase/review/student_progress_history_conflict_fix.sql
  cat supabase/review/multi_teacher_migration_learning_before.sql
  cat supabase/review/multi_teacher_migration_before.sql
  for name in multi_teacher_foundation multi_teacher_approval_lifecycle multi_teacher_course_collaboration admin_email_challenge_lifecycle admin_email_challenge_bridge multi_teacher_bridge multi_teacher_workspace_cutover multi_teacher_storage_cutover multi_teacher_worker_gate multi_teacher_mixed_access shared_email_budget shared_email_outbox_lifecycle shared_email_outbox_recovery shared_email_outbox_webhook admin_email_bounce shared_email_provider_integrity; do
    cat "supabase/review/$name.sql"
  done
  cat supabase/review/multi_teacher_migration_after.sql
  cat supabase/review/multi_teacher_legacy_owner_bootstrap.sql
  cat supabase/review/multi_teacher_legacy_status.sql
  cat supabase/review/multi_teacher_migration_learning_verify.sql
  cat supabase/review/multi_teacher_legacy_owner_bootstrap_regression.sql
  # The historical legacy-owner proof regression intentionally uses the
  # baseline permit. Apply quota and collector AFTER that proof, BEFORE
  # testing the strengthened online promotion gate, all within rollback.
  cat supabase/review/shared_email_quota_retry_guard.sql
  cat supabase/review/shared_email_usage_collector.sql
  cat supabase/review/promotion-candidates/20261212000000_classtime_multi_teacher_promotion_gate.sql
  cat supabase/review/promotion-candidates/promotion_gate_regression.sql
  printf 'ROLLBACK;\n'
} | docker exec -i "$container_id" psql -X -U postgres -d "$target" -v ON_ERROR_STOP=1
sql "$target" -At < supabase/review/backup_recovery_snapshot.sql > "$temp/post-migration-review.snapshot"
cmp "$temp/target.snapshot" "$temp/post-migration-review.snapshot"
sql "$target" < supabase/review/backup_recovery_verify.sql
echo 'PASS: populated migration rehearsal rolled back; legacy fingerprints and access restored.'

# Only AFTER backup/restore fingerprint equality has been proven. Independent
# connections require committed schema/fixtures; the restored DB is disposable
# and the enclosing EXIT trap drops it. Never commit review DDL on postgres.
[[ "$target" == classtime_recovery_fixture ]]
[[ "$(docker exec -i "$container_id" psql -X -U postgres -d "$target" -Atc 'select current_database()')" == "$target" ]]
{
  printf 'BEGIN;\n'
  for name in multi_teacher_foundation multi_teacher_approval_lifecycle multi_teacher_course_collaboration admin_email_challenge_lifecycle admin_email_challenge_bridge multi_teacher_bridge shared_email_budget shared_email_outbox_lifecycle shared_email_outbox_recovery shared_email_outbox_webhook admin_email_bounce shared_email_provider_integrity concurrent_email_fixture; do
    cat "supabase/review/$name.sql"
  done
  printf 'COMMIT;\n'
} | docker exec -i "$container_id" psql -X -U postgres -d "$target" -v ON_ERROR_STOP=1
python3 supabase/review/concurrent_email_replay.py "$container_id"
sql postgres -Atc "select to_regclass('private.review_email_send_permits') is null and to_regclass('private.review_admin_provider_messages') is null and to_regclass('private.teacher_applications') is null and to_regprocedure('api.review_teacher_bridge(uuid,uuid,text,uuid,uuid,text)') is null and not exists(select 1 from public.email_deliveries) and not exists(select 1 from public.email_webhook_events);" | grep -qx t
# Make cleanup failure a hard failure on the successful path too.
local_db_exec dropdb --no-password -U "$db_role" "$target"
created=0
[[ "$(sql postgres -Atc "select count(*) from pg_database where datname='classtime_recovery_fixture'")" == 0 ]]
echo 'PASS: multi-session review DB removed; original database contains no email review fixtures.'

