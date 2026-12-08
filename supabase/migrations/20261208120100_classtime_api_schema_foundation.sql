-- M-03 (docs/backend/DATABASE_ACCESS.md 2, 6; ADR-0005 grade R): schema for atomic server RPCs.
-- Rules for every function in this schema:
--  * called only by the Worker with the server key (service_role); never by anon/authenticated
--  * first argument p_actor_id = the verified JWT subject; the function scopes everything to it
--  * search_path = '' and fully qualified names
-- PostgREST must expose this schema ("api") before the Worker can call it. On the hosted project that is a
-- dashboard setting (Settings > API > Exposed schemas) and needs user approval; the CI stack sets it in config.toml.
create schema if not exists api;
comment on schema api is 'ClassTime Worker RPCs (grade R). service_role only; every function takes the verified actor id.';
revoke all on schema api from public, anon, authenticated;
grant usage on schema api to service_role;
alter default privileges for role postgres in schema api revoke execute on functions from public;
alter default privileges for role postgres in schema api revoke execute on functions from anon, authenticated, service_role;
alter default privileges for role postgres in schema api revoke all on tables from public, anon, authenticated, service_role;
alter default privileges for role postgres in schema api revoke all on sequences from public, anon, authenticated, service_role;
