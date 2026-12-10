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
cleanup() {
  if [[ "$created" == 1 ]]; then local_db_exec dropdb --no-password -U "$db_role" --if-exists "$target" >/dev/null 2>&1 || true; fi
  rm -rf -- "$temp"
}
trap cleanup EXIT
fixture=supabase/review/private_classroom_promoted_regression.sql
[[ "$(grep -cx 'rollback;' "$fixture")" == 1 ]]
sed 's/^rollback;$/commit;/' "$fixture" | sql postgres
sql postgres < supabase/review/backup_recovery_verify.sql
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
local_db_exec createdb --no-password -U "$db_role" --template=template0 "$target"
created=1
[[ "$(sql "$target" -Atc "select to_regclass('public.workspaces') is null")" == t ]]
local_db_exec pg_restore -U "$db_role" --no-password --exit-on-error --single-transaction -d "$target" < "$temp/classtime.dump"
sql "$target" -At < supabase/review/backup_recovery_snapshot.sql > "$temp/target.snapshot"
cmp "$temp/source.snapshot" "$temp/target.snapshot"
sql "$target" < supabase/review/backup_recovery_verify.sql
echo 'PASS: ClassTime 55-migration logical backup/restore, data fingerprints, ACL, RLS and owner/student RPC regression.'
