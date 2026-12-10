#!/usr/bin/env bash
set -euo pipefail
# Only fixed synthetic fixtures, two new network-disabled containers, no host mounts.
# Refuse arguments rather than accepting a connection URL, project, or data input.
if [[ $# -ne 0 ]]; then
  echo 'Synthetic PostgreSQL rehearsal accepts no arguments.' >&2
  exit 1
fi
root="$(cd -- "$(dirname -- "$0")/.." && pwd)"
fixture="$root/tests/fixtures/backup-db"
temp="$(mktemp -d)"
source_id=''
target_id=''
cleanup() {
  if [[ -n "$source_id" ]]; then docker rm -f "$source_id" >/dev/null 2>&1 || true; fi
  if [[ -n "$target_id" ]]; then docker rm -f "$target_id" >/dev/null 2>&1 || true; fi
  rm -rf -- "$temp"
}
trap cleanup EXIT
# Fixed synthetic password; no actual credentials or remote DB environment passed.
# An explicit pull resolves a maintained PostgreSQL 17 patch release for this run.
docker pull postgres:17
image="$(docker image inspect postgres:17 --format '{{.Id}}')"
echo "Synthetic PostgreSQL image: $image"
source_id="$(docker run -d --network none -e POSTGRES_PASSWORD=classtime-rehearsal-only "$image")"
target_id="$(docker run -d --network none -e POSTGRES_PASSWORD=classtime-rehearsal-only "$image")"
wait_ready() {
  local id="$1"
  for ((i=0; i<60; i++)); do
    if docker exec "$id" sh -c 'test "$(cat /proc/1/comm)" = postgres && pg_isready -U postgres -d postgres' >/dev/null 2>&1; then
      return
    fi
    sleep 1
  done
  echo 'Disposable database failed to start' >&2
  docker logs "$id" >&2
  return 1
}
sql() {
  local id="$1"
  local db="$2"
  shift 2
  docker exec -i "$id" psql -X --no-password -v ON_ERROR_STOP=1 -U postgres -d "$db" "$@"
}
for id in "$source_id" "$target_id"; do
  wait_ready "$id"
  sql "$id" postgres -c 'CREATE DATABASE classtime_fixture'
  sql "$id" postgres < "$fixture/roles.sql"
done
sql "$source_id" classtime_fixture < "$fixture/source.sql"
sql "$source_id" classtime_fixture < "$fixture/verify.sql"
sql "$source_id" classtime_fixture -At < "$fixture/snapshot.sql" > "$temp/source.json"

# Dump only the newly created fixture database; the target database must be empty.
docker exec "$source_id" pg_dump -U postgres --no-password -Fc classtime_fixture > "$temp/fixture.dump"
test -s "$temp/fixture.dump"
(cd "$temp" && sha256sum fixture.dump > checksum && sha256sum -c checksum)
test "$(sql "$target_id" classtime_fixture -Atc "SELECT to_regnamespace('rehearsal') IS NULL")" = t
docker exec -i "$target_id" pg_restore -U postgres --no-password --exit-on-error --single-transaction -d classtime_fixture < "$temp/fixture.dump"
sql "$target_id" classtime_fixture -At < "$fixture/snapshot.sql" > "$temp/target.json"
cmp "$temp/source.json" "$temp/target.json"
sql "$target_id" classtime_fixture < "$fixture/verify.sql"
# Test sequence restore and foreign-key enforcement on restored target only.
sql "$target_id" classtime_fixture < "$fixture/target-write.sql"
echo 'PASS: independent synthetic PostgreSQL dump/restore, row snapshot, RLS, grants, constraints and sequence.'
