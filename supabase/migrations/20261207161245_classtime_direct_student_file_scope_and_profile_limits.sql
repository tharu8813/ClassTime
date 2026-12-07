
create function private.guard_student_file_scope() returns trigger language plpgsql security invoker set search_path='' as $$
declare k text; prefix text;
begin
 if TG_TABLE_NAME='submissions' then
  k:=new.manifest_object_key; prefix:='submissions/'||new.workspace_id||'/'||new.enrollment_id||'/'||new.problem_id||'/'||new.id||'/';
 elsif TG_TABLE_NAME='student_progress' then
  k:=new.draft_object_key; prefix:='student-progress/'||new.workspace_id||'/'||new.enrollment_id||'/'||new.problem_id||'/';
 else
  k:=new.object_key; prefix:='student-progress/'||new.workspace_id||'/'||new.enrollment_id||'/'||new.problem_id||'/';
 end if;
 if k is not null and (not starts_with(k,prefix) or length(k)<=length(prefix)) then raise exception 'Student file scope mismatch'; end if;
 return new;
end $$;
create trigger guard_student_draft_scope before insert or update on public.student_progress for each row execute function private.guard_student_file_scope();
create trigger guard_submission_scope before insert on public.submissions for each row execute function private.guard_student_file_scope();
create trigger guard_student_version_scope before insert on public.student_code_versions for each row execute function private.guard_student_file_scope();
revoke all on function private.guard_student_file_scope() from public,anon,authenticated;
grant execute on function private.guard_student_file_scope() to service_role;
alter table public.profiles add constraint profile_display_name_length check(length(display_name)<=100 and display_name !~ '[[:cntrl:]]');
alter table public.profiles add constraint profile_avatar_url_format check(avatar_url is null or (length(avatar_url)<=2048 and avatar_url ~ '^https://[^[:space:][:cntrl:]]+$'));
alter table public.profiles add constraint profile_locale_format check(locale ~ '^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8}){0,3}$');
comment on column public.profiles.avatar_url is 'HTTPS only; clients must not automatically fetch arbitrary remote URLs, proxy without SSRF checks, or send auth headers. Prefer managed avatars in production.';
