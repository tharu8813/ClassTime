-- Rollback-only, synthetic recipients and permits. No provider I/O.
do $recovery$
declare u uuid; safe_id uuid; reserved_id uuid; legacy_id uuid; terminal_id uuid; retry_id uuid; r record; expired_at timestamptz:=now()+interval '1 microsecond'; sig text;
begin
 select id into strict u from auth.users where email='student@example.invalid';
 if expired_at>=clock_timestamp() then perform pg_sleep(0.01); end if;
 -- The transaction's stable now() makes these expired leases reproducible
 -- without changing the clock or disabling the delivery guard.
 select delivery_id into strict safe_id from api.enqueue_email_delivery(u,'security_alert',gen_random_uuid(),null,null);
 select delivery_id into strict reserved_id from api.enqueue_email_delivery(u,'security_alert',gen_random_uuid(),null,null);
 select delivery_id into strict legacy_id from api.enqueue_email_delivery(u,'security_alert',gen_random_uuid(),null,null);
 update public.email_deliveries set status='sending',lease_until=expired_at where id in (safe_id,reserved_id,legacy_id);
 insert into private.review_outbox_leases(delivery_id,attempt,lease_until) values(safe_id,1,expired_at),(reserved_id,1,expired_at);
 insert into private.review_email_send_permits(kind,entity_id,attempt) values('outbox',reserved_id,1);
 perform * from api.review_lease_outbox(10,120,5,true);
 if not exists(select 1 from public.email_deliveries d where d.id=safe_id and d.status='failed' and d.attempt_count=0
 and d.lease_until is null and d.next_attempt_at>clock_timestamp() and d.last_error_code='review_expired_before_permit')
 then raise exception 'Unreserved marked lease recovery failed'; end if;
 if (select count(*) from public.email_deliveries d where d.id in (reserved_id,legacy_id) and d.status='failed'
 and d.attempt_count=1 and d.lease_until is null and d.next_attempt_at is null and d.last_error_code='review_delivery_unknown')<>2
 then raise exception 'Ambiguous or legacy lease not quarantined'; end if;
 if not exists(select 1 from private.review_email_send_permits p where p.kind='outbox' and p.entity_id=reserved_id and p.attempt=1)
 then raise exception 'Reserved permit was refunded'; end if;
 if exists(select 1 from private.review_outbox_leases l where l.delivery_id in (safe_id,reserved_id,legacy_id))
 then raise exception 'Expired lease marker retained'; end if;
 select delivery_id into strict terminal_id from api.enqueue_email_delivery(u,'security_alert',gen_random_uuid(),null,null);
 select * into strict r from api.review_lease_outbox(10,120,5,true) x where x.id=terminal_id;
 if not exists(select 1 from private.review_outbox_leases l where l.delivery_id=terminal_id and l.attempt=r.attempt_count and l.lease_until=r.lease_until)
 then raise exception 'New lease provenance missing'; end if;
 if api.review_outbox_permit(terminal_id,r.attempt_count,r.lease_until,encode(sha256(convert_to('student@example.invalid','UTF8')),'hex'),85) is distinct from 'allowed'
 then raise exception 'Terminal fixture permit denied'; end if;
 if api.review_complete_outbox(terminal_id,r.attempt_count,r.lease_until,'failed',null,'synthetic_permanent_error',null) is distinct from true
 then raise exception 'Terminal completion failed'; end if;
 if exists(select 1 from api.review_lease_outbox(10,120,5,true) x where x.id in (terminal_id,reserved_id,legacy_id))
 then raise exception 'Terminal or ambiguous delivery re-leased'; end if;
 select delivery_id into strict retry_id from api.enqueue_email_delivery(u,'security_alert',gen_random_uuid(),null,null);
 select * into strict r from api.review_lease_outbox(10,120,5,true) x where x.id=retry_id;
 if api.review_outbox_permit(retry_id,r.attempt_count,r.lease_until,encode(sha256(convert_to('student@example.invalid','UTF8')),'hex'),85) is distinct from 'allowed'
 then raise exception 'Retry fixture permit denied'; end if;
 if api.review_complete_outbox(retry_id,r.attempt_count,r.lease_until,'retry',null,'synthetic_retry',now()) is distinct from true
 then raise exception 'Retry completion failed'; end if;
 select * into strict r from api.review_lease_outbox(10,120,5,true) x where x.id=retry_id;
 if r.attempt_count<>2 then raise exception 'Scheduled retry not eligible'; end if;
 foreach sig in array array['private.review_lease_outbox(integer,integer,integer,boolean)','api.review_lease_outbox(integer,integer,integer,boolean)'] loop
 if has_function_privilege('anon',sig,'execute') or has_function_privilege('authenticated',sig,'execute')
 or not has_function_privilege('service_role',sig,'execute') then raise exception 'Recovery ACL mismatch: %',sig; end if;
 end loop;
 if has_table_privilege('service_role','private.review_outbox_leases','SELECT,INSERT,UPDATE,DELETE')
 then raise exception 'Lease provenance directly writable or readable'; end if;
end $recovery$;
select 'PASS: review-only expired lease provenance, quarantine and terminal failure' as result;
