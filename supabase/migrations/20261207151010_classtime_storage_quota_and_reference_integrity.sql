
create function private.guard_storage_object() returns trigger language plpgsql security invoker set search_path='' as $$
declare e record; u record;
begin
 if TG_OP='INSERT' then
  if new.status<>'reserved' or new.reservation_expires_at<=now() or new.verified_at is not null then raise exception 'New object requires active reservation'; end if;
  update public.billing_accounts set storage_revision=storage_revision+1 where id=new.billing_account_id;
  if not found then raise exception 'Billing account missing'; end if;
  select * into e from public.billing_entitlements where billing_account_id=new.billing_account_id;
  select * into u from public.storage_usage where billing_account_id=new.billing_account_id;
  if e.can_write is not true then raise exception 'Billing account is read-only'; end if;
  if new.reserved_bytes>0 and new.reserved_bytes>u.available_bytes then raise exception 'Storage quota exceeded'; end if;
  if new.purpose='organization_logo' and not exists(select 1 from public.organizations where billing_account_id=new.billing_account_id and archived_at is null) then raise exception 'Active organization required'; end if;
  if new.workspace_id is not null and not exists(select 1 from public.workspaces where id=new.workspace_id and billing_account_id=new.billing_account_id and deleted_at is null) then raise exception 'Active workspace required'; end if;
  return new;
 end if;
 if (new.object_key,new.billing_account_id,new.workspace_id,new.request_id,new.purpose,new.reserved_bytes,new.created_at,new.reservation_expires_at) is distinct from (old.object_key,old.billing_account_id,old.workspace_id,old.request_id,old.purpose,old.reserved_bytes,old.created_at,old.reservation_expires_at) then raise exception 'Storage object identity is immutable'; end if;
 if old.status='reserved' and new.status='ready' then
  if old.reservation_expires_at<=now() then raise exception 'Upload reservation expired'; end if;
  if new.size_bytes is null or new.sha256 is null then raise exception 'Verified size and hash required'; end if;
  new.verified_at:=now();
  return new;
 end if;
 if (new.size_bytes,new.sha256,new.verified_at) is distinct from (old.size_bytes,old.sha256,old.verified_at) then raise exception 'Verified object metadata is immutable'; end if;
 if old.status in ('reserved','ready') and new.status='delete_pending' then
  if old.status='reserved' and old.reservation_expires_at>now() then raise exception 'Reservation still active'; end if;
  if old.status='ready' and old.verified_at>now()-interval '24 hours' then raise exception 'Object cleanup grace period active'; end if;
  if exists(select 1 from public.storage_live_references where object_key=old.object_key) then raise exception 'Object is still referenced'; end if;
  new.delete_requested_at:=now();
  return new;
 end if;
 if old.status='delete_pending' and new.status='deleted' then
  if new.delete_requested_at is distinct from old.delete_requested_at then raise exception 'Deletion request is immutable'; end if;
  if exists(select 1 from public.storage_live_references where object_key=old.object_key) then raise exception 'Object is still referenced'; end if;
  new.deleted_at:=now();
  return new;
 end if;
 raise exception 'Invalid storage state transition';
end $$;
create trigger guard_storage_object before insert or update on public.storage_objects for each row execute function private.guard_storage_object();

create function private.require_ready_object(k text,a uuid,w uuid,expected_hash text,expected_size bigint,allowed_purposes text[]) returns void language plpgsql security invoker set search_path='' as $$
declare o public.storage_objects%rowtype;
begin
 if k is null then return; end if;
 select * into o from public.storage_objects where object_key=k for update;
 if not found or o.status<>'ready' or o.billing_account_id is distinct from a or o.workspace_id is distinct from w or not (o.purpose=any(allowed_purposes)) then raise exception 'Ready storage object in matching scope required'; end if;
 if (expected_hash is not null and o.sha256 is distinct from expected_hash) or (expected_size is not null and o.size_bytes is distinct from expected_size) then raise exception 'Storage object metadata mismatch'; end if;
end $$;

create function private.guard_storage_reference() returns trigger language plpgsql security invoker set search_path='' as $$
declare j jsonb:=to_jsonb(new); k text; h text; sz bigint; a uuid; w uuid; purpose text;
begin
 k:=j->>TG_ARGV[0];
 if k is null then return new; end if;
 if TG_OP='UPDATE' and (to_jsonb(old)->>TG_ARGV[0]) is not distinct from k and (to_jsonb(old)->>TG_ARGV[1]) is not distinct from (j->>TG_ARGV[1]) and (to_jsonb(old)->>TG_ARGV[2]) is not distinct from (j->>TG_ARGV[2]) and (to_jsonb(old)->>'workspace_id') is not distinct from (j->>'workspace_id') and (to_jsonb(old)->>'billing_account_id') is not distinct from (j->>'billing_account_id') and (to_jsonb(old)->>'submission_id') is not distinct from (j->>'submission_id') then return new; end if;
 h:=j->>TG_ARGV[1]; sz:=(j->>TG_ARGV[2])::bigint; purpose:=TG_ARGV[3];
 if TG_TABLE_NAME='organizations' then a:=new.billing_account_id; w:=null;
 elsif TG_TABLE_NAME='grading_runs' then select workspace_id into w from public.submissions where id=new.submission_id; 
 else w:=new.workspace_id; end if;
 if w is not null then select billing_account_id into a from public.workspaces where id=w; end if;
 if a is null then raise exception 'Storage billing scope missing'; end if;
 perform private.require_ready_object(k,a,w,h,sz,array[purpose]);
 return new;
end $$;

create function private.guard_storage_dependency() returns trigger language plpgsql security invoker set search_path='' as $$
declare p public.storage_objects%rowtype; c public.storage_objects%rowtype;
begin
 select * into p from public.storage_objects where object_key=new.parent_key;
 if not found then raise exception 'Parent object missing'; end if;
 update public.billing_accounts set storage_revision=storage_revision+1 where id=p.billing_account_id;
 perform 1 from public.storage_objects where object_key in(new.parent_key,new.child_key) order by object_key for update;
 select * into p from public.storage_objects where object_key=new.parent_key;
 select * into c from public.storage_objects where object_key=new.child_key;
 if not found or p.status<>'ready' or c.status<>'ready' or p.billing_account_id<>c.billing_account_id or p.workspace_id is distinct from c.workspace_id then raise exception 'Matching ready dependency required'; end if;
 if p.purpose not in ('publication_student','publication_private','student_draft','submission','workspace_version','student_version','backup') then raise exception 'Parent must be a manifest object'; end if;
 if p.purpose='publication_student' and c.purpose not in ('workspace_file','library','attachment','publication_student') then raise exception 'Private object in student publication'; end if;
 if exists(with recursive chain(k) as (select new.child_key union select d.child_key from public.storage_object_dependencies d join chain x on d.parent_key=x.k) select 1 from chain where k=new.parent_key) then raise exception 'Cyclic storage dependency'; end if;
 return new;
end $$;
create trigger guard_storage_dependency before insert on public.storage_object_dependencies for each row execute function private.guard_storage_dependency();

create trigger storage_ref_project_node before insert or update on public.problem_project_nodes for each row execute function private.guard_storage_reference('object_key','sha256','size_bytes','workspace_file');
create trigger storage_ref_private_material before insert or update on public.problem_private_materials for each row execute function private.guard_storage_reference('answer_object_key','answer_sha256','','private_material');
create trigger storage_ref_test before insert or update on public.problem_tests for each row execute function private.guard_storage_reference('payload_object_key','sha256','size_bytes','test');
create trigger storage_ref_library before insert or update on public.workspace_libraries for each row execute function private.guard_storage_reference('object_key','sha256','size_bytes','library');
create trigger storage_ref_publication_student before insert or update on public.publication_snapshots for each row execute function private.guard_storage_reference('student_manifest_key','student_manifest_sha256','','publication_student');
create trigger storage_ref_publication_private before insert or update on public.publication_snapshots for each row execute function private.guard_storage_reference('private_manifest_key','private_manifest_sha256','','publication_private');
create trigger storage_ref_student_draft before insert or update on public.student_progress for each row execute function private.guard_storage_reference('draft_object_key','draft_sha256','draft_size_bytes','student_draft');
create trigger storage_ref_submission before insert or update on public.submissions for each row execute function private.guard_storage_reference('manifest_object_key','manifest_sha256','size_bytes','submission');
create trigger storage_ref_grading before insert or update on public.grading_runs for each row execute function private.guard_storage_reference('details_object_key','details_sha256','','grading');
create trigger storage_ref_org_logo before insert or update on public.organizations for each row execute function private.guard_storage_reference('logo_object_key','','','organization_logo');
alter table public.problem_project_nodes add foreign key(object_key) references public.storage_objects(object_key);
alter table public.problem_private_materials add foreign key(answer_object_key) references public.storage_objects(object_key);
alter table public.problem_tests add foreign key(payload_object_key) references public.storage_objects(object_key);
alter table public.workspace_libraries add foreign key(object_key) references public.storage_objects(object_key);
alter table public.publication_snapshots add foreign key(student_manifest_key) references public.storage_objects(object_key),add foreign key(private_manifest_key) references public.storage_objects(object_key);
alter table public.student_progress add foreign key(draft_object_key) references public.storage_objects(object_key);
alter table public.submissions add foreign key(manifest_object_key) references public.storage_objects(object_key);
alter table public.grading_runs add foreign key(details_object_key) references public.storage_objects(object_key);
alter table public.organizations add foreign key(logo_object_key) references public.storage_objects(object_key);
create index storage_ref_nodes_idx on public.problem_project_nodes(object_key) where object_key is not null;
create index storage_ref_private_idx on public.problem_private_materials(answer_object_key) where answer_object_key is not null;
create index storage_ref_tests_idx on public.problem_tests(payload_object_key);
create index storage_ref_libraries_idx on public.workspace_libraries(object_key);
create index storage_ref_snapshot_student_idx on public.publication_snapshots(student_manifest_key);
create index storage_ref_snapshot_private_idx on public.publication_snapshots(private_manifest_key);
create index storage_ref_progress_idx on public.student_progress(draft_object_key) where draft_object_key is not null;
create index storage_ref_submission_idx on public.submissions(manifest_object_key);
create index storage_ref_grading_idx on public.grading_runs(details_object_key) where details_object_key is not null;
create index storage_ref_logo_idx on public.organizations(logo_object_key) where logo_object_key is not null;
revoke all on function private.guard_storage_object(),private.require_ready_object(text,uuid,uuid,text,bigint,text[]),private.guard_storage_reference(),private.guard_storage_dependency() from public,anon,authenticated;
grant execute on function private.guard_storage_object(),private.require_ready_object(text,uuid,uuid,text,bigint,text[]),private.guard_storage_reference(),private.guard_storage_dependency() to service_role;
