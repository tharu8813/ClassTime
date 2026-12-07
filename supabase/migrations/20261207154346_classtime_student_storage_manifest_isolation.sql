
create function private.guard_manifest_scope() returns trigger language plpgsql security invoker set search_path='' as $$
declare p public.storage_objects%rowtype; c public.storage_objects%rowtype; prefix text;
begin
 select * into p from public.storage_objects where object_key=new.parent_key for update;
 select * into c from public.storage_objects where object_key=new.child_key;
 if not found or p.object_key is null then raise exception 'Manifest objects missing'; end if;
 if exists(select 1 from public.storage_live_references where object_key=p.object_key) then raise exception 'Referenced manifest dependencies immutable'; end if;
 if p.purpose in ('student_draft','submission') then
  if split_part(p.object_key,'/',1)<>(case when p.purpose='student_draft' then 'student-progress' else 'submissions' end) or split_part(p.object_key,'/',2)<>p.workspace_id::text or split_part(p.object_key,'/',3)='' or split_part(p.object_key,'/',4)='' then raise exception 'Invalid student manifest scope'; end if;
  prefix:='student-progress/'||p.workspace_id::text||'/'||split_part(p.object_key,'/',3)||'/'||split_part(p.object_key,'/',4)||'/';
  if c.purpose='student_draft' then
   if not starts_with(c.object_key,prefix) then raise exception 'Cross-student or cross-problem dependency denied'; end if;
  elsif c.purpose not in ('workspace_file','library','publication_student') then raise exception 'Private or unsupported student dependency'; end if;
 end if;
 return new;
end $$;
create trigger z_guard_manifest_scope before insert on public.storage_object_dependencies for each row execute function private.guard_manifest_scope();
revoke all on function private.guard_manifest_scope() from public,anon,authenticated;
grant execute on function private.guard_manifest_scope() to service_role;
create function private.guard_join_code_issuer() returns trigger language plpgsql security invoker set search_path='' as $$
declare w uuid;
begin
 select workspace_id into w from public.publications where id=new.publication_id;
 if not private.can_edit_workspace(w,new.issued_by) then raise exception 'Authorized workspace editor required'; end if;
 return new;
end $$;
create trigger guard_join_code_issuer before insert on public.join_codes for each row execute function private.guard_join_code_issuer();
revoke all on function private.guard_join_code_issuer() from public,anon,authenticated;
grant execute on function private.guard_join_code_issuer() to service_role;
