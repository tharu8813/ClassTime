revoke truncate on all tables in schema public from public,anon,authenticated,service_role;
revoke execute on function public.rls_auto_enable() from public,anon,authenticated;
