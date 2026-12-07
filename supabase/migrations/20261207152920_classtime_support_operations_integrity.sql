
create function private.is_service_admin(u uuid) returns boolean language sql stable security invoker set search_path='' as $$
 select exists(select 1 from public.user_roles where user_id=u and role='admin')
$$;
create function private.guard_support_ticket() returns trigger language plpgsql security invoker set search_path='' as $$
declare a public.billing_accounts%rowtype; code text;
begin
 if TG_OP='INSERT' then
  if new.status<>'open' or new.assigned_admin_id is not null then raise exception 'New ticket must be open and unassigned'; end if;
  code:='free';
  if new.billing_account_id is not null then
   select * into a from public.billing_accounts where id=new.billing_account_id;
   if not found or not ((a.scope='individual' and a.owner_user_id=new.requester_id) or (a.scope='organization' and exists(select 1 from public.organizations o join public.organization_members m on m.organization_id=o.id where o.billing_account_id=a.id and o.archived_at is null and m.user_id=new.requester_id and m.role in ('owner','admin','teacher') and m.revoked_at is null))) then raise exception 'Authorized billing account required'; end if;
   select case when access_state='read_only' then 'free' else effective_plan_code end into code from public.billing_entitlements where billing_account_id=a.id;
  else
   select e.effective_plan_code into code from public.billing_entitlements e where e.owner_user_id=new.requester_id and e.scope='individual';
  end if;
  new.plan_code:=coalesce(code,'free');
  select support_priority into new.priority from public.plans where plans.code=new.plan_code;
  new.created_at:=now(); new.updated_at:=now();
  return new;
 end if;
 if (new.id,new.requester_id,new.billing_account_id,new.request_id,new.category,new.subject,new.plan_code,new.priority,new.created_at) is distinct from (old.id,old.requester_id,old.billing_account_id,old.request_id,old.category,old.subject,old.plan_code,old.priority,old.created_at) then raise exception 'Ticket identity and priority immutable'; end if;
 if new.assigned_admin_id is not null and not private.is_service_admin(new.assigned_admin_id) then raise exception 'Administrator required for assignment'; end if;
 if old.status='closed' then raise exception 'Closed ticket immutable'; end if;
 if new.status='closed' and old.status<>'resolved' then raise exception 'Resolve ticket before closing'; end if;
 if new.status in ('resolved','closed') then new.resolved_at:=coalesce(old.resolved_at,now()); else new.resolved_at:=null; end if;
 if new.status='closed' then new.closed_at:=now(); else new.closed_at:=null; end if;
 new.updated_at:=now();
 return new;
end $$;
create trigger guard_support_ticket before insert or update on public.support_tickets for each row execute function private.guard_support_ticket();
create function private.record_support_event() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if TG_OP='INSERT' then
  insert into public.support_ticket_events(ticket_id,new_status,new_admin_id) values(new.id,new.status,new.assigned_admin_id);
 elsif (new.status,new.assigned_admin_id) is distinct from (old.status,old.assigned_admin_id) then
  insert into public.support_ticket_events(ticket_id,old_status,new_status,old_admin_id,new_admin_id) values(new.id,old.status,new.status,old.assigned_admin_id,new.assigned_admin_id);
 end if;
 return new;
end $$;
create trigger record_support_event after insert or update on public.support_tickets for each row execute function private.record_support_event();
create function private.guard_support_message() returns trigger language plpgsql security invoker set search_path='' as $$
declare t public.support_tickets%rowtype;
begin
 select * into t from public.support_tickets where id=new.ticket_id for update;
 if not found or t.status='closed' then raise exception 'Open ticket required'; end if;
 if new.sender_kind='requester' and new.sender_user_id is distinct from t.requester_id then raise exception 'Ticket requester mismatch'; end if;
 if new.sender_kind='admin' and not private.is_service_admin(new.sender_user_id) then raise exception 'Administrator required'; end if;
 if new.sender_kind='ai' and not exists(select 1 from public.service_feature_flags where code='ai_support' and enabled) then raise exception 'AI support disabled'; end if;
 new.created_at:=now();
 return new;
end $$;
create trigger guard_support_message before insert on public.support_messages for each row execute function private.guard_support_message();
create function private.touch_support_ticket() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 update public.support_tickets set status=case when new.sender_kind='requester' and status in ('waiting_user','resolved') then 'open' else status end,updated_at=now() where id=new.ticket_id;
 return new;
end $$;
create trigger touch_support_ticket after insert on public.support_messages for each row execute function private.touch_support_ticket();

create function private.guard_admin_content() returns trigger language plpgsql security invoker set search_path='' as $$
declare u uuid; j jsonb:=to_jsonb(new);
begin
 u:=(j->>TG_ARGV[0])::uuid;
 if not private.is_service_admin(u) then raise exception 'Administrator required'; end if;
 if TG_TABLE_NAME='help_articles' then
  if new.status='published' then new.published_at:=coalesce(new.published_at,now()); end if;
  new.updated_at:=now();
 elsif TG_TABLE_NAME in ('service_announcements','service_feature_flags') then new.updated_at:=now();
 elsif TG_TABLE_NAME='service_incidents' then
  if TG_OP='UPDATE' and (new.id,new.opened_by,new.opened_at,new.component_code) is distinct from (old.id,old.opened_by,old.opened_at,old.component_code) then raise exception 'Incident identity immutable'; end if;
  if TG_OP='UPDATE' and old.status='resolved' then raise exception 'Resolved incident immutable'; end if;
  if new.status='resolved' then new.resolved_at:=now(); else new.resolved_at:=null; end if;
 end if;
 return new;
end $$;
create trigger guard_help_article before insert or update on public.help_articles for each row execute function private.guard_admin_content('updated_by');
create trigger guard_service_announcement before insert or update on public.service_announcements for each row execute function private.guard_admin_content('updated_by');
create trigger guard_service_incident before insert or update on public.service_incidents for each row execute function private.guard_admin_content('opened_by');
create trigger guard_incident_update before insert on public.service_incident_updates for each row execute function private.guard_admin_content('author_id');
create trigger guard_service_flag before insert or update on public.service_feature_flags for each row execute function private.guard_admin_content('updated_by');
create trigger guard_usage_budget before insert or update on public.service_usage_budgets for each row execute function private.guard_admin_content('updated_by');

create function private.guard_email_delivery() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if TG_OP='INSERT' then
  if new.status<>'queued' or new.attempt_count<>0 or new.provider_message_id is not null or new.sent_at is not null then raise exception 'New email must be queued'; end if;
  return new;
 end if;
 if (new.id,new.recipient_user_id,new.template_code,new.request_id,new.related_entity_id,new.provider,new.created_at) is distinct from (old.id,old.recipient_user_id,old.template_code,old.request_id,old.related_entity_id,old.provider,old.created_at) or (old.provider_message_id is not null and new.provider_message_id is distinct from old.provider_message_id) then raise exception 'Email identity immutable'; end if;
 if new.status='sending' then
  if old.status not in ('queued','failed') or old.provider_message_id is not null or (old.next_attempt_at is not null and old.next_attempt_at>now()) then raise exception 'Email not eligible for sending'; end if;
  if not exists(select 1 from public.service_feature_flags where code='email_dispatch' and enabled) then raise exception 'Email dispatch disabled'; end if;
  if new.lease_until is null or new.lease_until<=now() then raise exception 'Active send lease required'; end if;
  new.attempt_count:=old.attempt_count+1;
 elsif old.status='sending' and new.status in ('sent','failed') then
  new.lease_until:=null; new.attempt_count:=old.attempt_count;
  if new.status='sent' then new.sent_at:=now(); end if;
 elsif old.status='sent' and new.status in ('delivered','bounced') then
  new.attempt_count:=old.attempt_count; new.sent_at:=old.sent_at;
 elsif old.status in ('queued','failed') and new.status='cancelled' then
  new.attempt_count:=old.attempt_count;
 else raise exception 'Invalid email transition';
 end if;
 new.updated_at:=now(); return new;
end $$;
create trigger guard_email_delivery before insert or update on public.email_deliveries for each row execute function private.guard_email_delivery();
create function private.guard_automation_run() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if TG_OP='INSERT' then
  if new.status<>'running' or new.lease_until<=now() then raise exception 'Active job lease required'; end if;
  if new.attempt_number<>1+coalesce((select max(attempt_number) from public.automation_runs where job_code=new.job_code and idempotency_key=new.idempotency_key),0) then raise exception 'Invalid job attempt number'; end if;
  return new;
 end if;
 if (new.id,new.job_code,new.idempotency_key,new.attempt_number,new.started_at) is distinct from (old.id,old.job_code,old.idempotency_key,old.attempt_number,old.started_at) or old.status<>'running' or new.processed_count<old.processed_count then raise exception 'Invalid automation transition'; end if;
 if new.status='running' then
  if old.lease_until<=now() or new.lease_until<old.lease_until then raise exception 'Invalid lease renewal'; end if;
 else new.finished_at:=now(); end if;
 return new;
end $$;
create trigger guard_automation_run before insert or update on public.automation_runs for each row execute function private.guard_automation_run();
create function private.guard_audit_log() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if new.actor_kind='admin' and not private.is_service_admin(new.actor_user_id) then raise exception 'Administrator required for admin audit event'; end if;
 new.created_at:=now(); return new;
end $$;
create trigger guard_audit_log before insert on public.audit_logs for each row execute function private.guard_audit_log();
revoke all on function private.is_service_admin(uuid) from public,anon,authenticated;
grant execute on function private.is_service_admin(uuid) to service_role;
do $$ declare f text; begin foreach f in array array['guard_support_ticket','record_support_event','guard_support_message','touch_support_ticket','guard_admin_content','guard_email_delivery','guard_automation_run','guard_audit_log'] loop execute format('revoke all on function private.%I() from public,anon,authenticated',f); execute format('grant execute on function private.%I() to service_role',f); end loop; end $$;

create view public.support_queue with(security_invoker=true) as
select t.id,t.requester_id,t.subject,t.category,t.status,t.plan_code,t.priority,t.assigned_admin_id,t.created_at,t.updated_at,
 (select count(*) from public.support_messages m where m.ticket_id=t.id and m.visibility='customer') as customer_message_count
from public.support_tickets t where t.status in ('open','in_progress','waiting_user');
create view public.active_service_announcements with(security_invoker=true) as
select id,title,body,audience,kind,starts_at,ends_at from public.service_announcements where status='published' and starts_at<=now() and (ends_at is null or ends_at>now());
create view public.service_budget_status with(security_invoker=true) as
select b.id,b.component_code,b.metric,b.unit,b.period_start,b.period_end,b.source,b.limit_amount,b.warning_percent,s.amount as observed_amount,s.collected_at,
 case when s.amount is null then 'no_data' when s.amount>=b.limit_amount then 'exceeded' when s.amount>=b.limit_amount*b.warning_percent/100 then 'warning' else 'normal' end as budget_status
from public.service_usage_budgets b left join public.service_usage_samples s on s.component_code=b.component_code and s.metric=b.metric and s.unit=b.unit and s.period_start=b.period_start and s.period_end=b.period_end and s.source=b.source;
create view public.operations_queue_summary with(security_invoker=true) as
select (select count(*) from public.support_tickets where status in ('open','in_progress')) as support_pending,
 (select count(*) from public.support_tickets where status='waiting_user') as support_waiting_user,
 (select count(*) from public.email_deliveries where status in ('queued','failed') and provider_message_id is null and (next_attempt_at is null or next_attempt_at<=now())) as email_pending,
 (select count(*) from public.email_deliveries where status='sending' and lease_until<=now()) as email_stale_sends,
 (select count(*) from public.automation_runs where status='running' and lease_until<=now()) as stale_jobs,
 (select count(*) from public.service_incidents where status<>'resolved') as active_incidents,
 (select count(*) from public.service_budget_status where budget_status in ('warning','exceeded')) as budget_alerts;
revoke all on public.support_queue,public.active_service_announcements,public.service_budget_status,public.operations_queue_summary from public,anon,authenticated;
grant select on public.support_queue,public.active_service_announcements,public.service_budget_status,public.operations_queue_summary to service_role;
