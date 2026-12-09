-- Extend the proven legacy approval fixture before installing the owner boundary.
create temporary table private_owner_fixture (
  other_teacher uuid, other_workspace uuid, manifest_request uuid, private_request uuid
) on commit drop;
do $$
declare
  f private_approval_fixture%rowtype; u uuid; w uuid; m uuid; p uuid; r record;
begin
  select * into strict f from private_approval_fixture;
  insert into auth.users(id) values(gen_random_uuid()) returning id into u;
  insert into public.user_roles(user_id,role) values(u,'teacher'),(u,'admin'),(f.teacher,'admin');
  select * into r from api.create_workspace(u,'Legacy other teacher','','other-owner-review',null,'{}'::jsonb,2);
  w := r.id;
  insert into public.workspace_shares(workspace_id,grantee_user_id,granted_by,permission)
    values(f.workspace,u,f.teacher,'clone');
  select o.request_id into strict m from public.publication_snapshots s
    join public.storage_objects o on o.object_key=s.student_manifest_key where s.id=f.snapshot;
  select o.request_id into strict p from public.publication_snapshots s
    join public.storage_objects o on o.object_key=s.private_manifest_key where s.id=f.snapshot;
  if not private.can_read_workspace(f.workspace,u) or not private.can_edit_workspace(w,u)
     or not private.is_service_admin(u) then raise exception 'Expected legacy staff grants'; end if;
  insert into private_owner_fixture values(u,w,m,p);
end $$;
grant select on private_approval_fixture, private_owner_fixture to service_role;
