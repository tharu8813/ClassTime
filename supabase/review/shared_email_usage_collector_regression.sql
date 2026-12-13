-- Disposable rollback-only test, after existing quota regression.
do $test$
declare g uuid; newer uuid; t timestamptz; h text:=repeat('a',64);
begin
 insert into private.review_email_usage_source(account_label,environment_label,credential_sha256)
 values('synthetic-account','review',h);
 if private.review_email_account_budget(clock_timestamp()) is distinct from 'disabled'
 then raise exception 'Source binding did not invalidate existing sample'; end if;
 if private.review_begin_email_usage('wrong','review',h) is not null
 then raise exception 'Wrong source accepted'; end if;
 g:=private.review_begin_email_usage('synthetic-account','review',h);
 if g is null then raise exception 'Expected collector generation'; end if;
 newer:=private.review_begin_email_usage('synthetic-account','review',h);
 t:=clock_timestamp();
 if newer is null or newer=g
 or private.review_finish_email_usage(g,0,100,0,3000,t+interval '12 hours',t+interval '10 days')
 then raise exception 'Stale generation accepted'; end if;
 if private.review_email_account_budget(clock_timestamp()) is distinct from 'disabled'
 then raise exception 'Pending refresh did not close permit gate'; end if;
 if not private.review_finish_email_usage(newer,1,100,0,3000,t+interval '12 hours',t+interval '10 days')
 or private.review_email_account_budget(clock_timestamp()) is distinct from 'allowed'
 then raise exception 'Fresh collector sample rejected'; end if;
 if private.review_finish_email_usage(newer,0,100,0,3000,t+interval '12 hours',t+interval '10 days')
 or (select daily_used from private.review_email_account_usage where singleton) is distinct from 1
 then raise exception 'Replay changed committed sample'; end if;
 g:=private.review_begin_email_usage('synthetic-account','review',h);
 if private.review_finish_email_usage(g,0,101,0,3000,t+interval '12 hours',t+interval '10 days')
 or private.review_email_account_budget(clock_timestamp()) is distinct from 'disabled'
 then raise exception 'Invalid plan allowed'; end if;
 g:=private.review_begin_email_usage('synthetic-account','review',h);
 update private.review_email_usage_refresh set started_at=clock_timestamp()-interval '31 seconds';
 if private.review_finish_email_usage(g,0,100,0,3000,t+interval '12 hours',t+interval '10 days')
 then raise exception 'Expired refresh accepted'; end if;
 g:=private.review_begin_email_usage('synthetic-account','review',h);
 update private.review_email_usage_source set credential_sha256=repeat('b',64);
 if private.review_finish_email_usage(g,0,100,0,3000,t+interval '12 hours',t+interval '10 days')
 or private.review_email_account_budget(clock_timestamp()) is distinct from 'disabled'
 then raise exception 'Old credential generation survived rotation'; end if;
 if exists(select 1 from unnest(array['anon','authenticated','service_role']) r
  where has_table_privilege(r,'private.review_email_usage_source','SELECT,INSERT,UPDATE,DELETE')
  or has_table_privilege(r,'private.review_email_usage_refresh','SELECT,INSERT,UPDATE,DELETE')
  or has_function_privilege(r,'private.review_begin_email_usage(text,text,text)','execute')
  or has_function_privilege(r,'private.review_finish_email_usage(uuid,integer,integer,integer,integer,timestamptz,timestamptz)','execute'))
 then raise exception 'Collector write boundary exposed'; end if;
end $test$;
select 'PASS: owner-only collector refresh, source binding, expiry and replay rejection' as result;
