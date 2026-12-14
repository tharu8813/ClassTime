-- Rollback-only; reuse the synthetic administrator and its reserved permit.
do $bounce$
declare a uuid; s uuid; ch uuid; ch2 uuid; r record; h text:=repeat('a',64); d bytea:=decode(repeat('ab',32),'hex'); ev text:=gen_random_uuid()::text;
begin
 select id into strict a from auth.users where email='admin@example.invalid';
 select id into strict s from auth.sessions where user_id=a;
 select id into strict ch from private.review_admin_email_challenges where user_id=a;
 if private.review_finish_admin_delivery(a,s,ch,d,true) is distinct from 'unavailable' then raise exception 'Unbound provider accepted'; end if;
 if api.review_bind_admin_provider(a,gen_random_uuid(),ch,'otp-message') is distinct from false then raise exception 'Wrong session binding accepted'; end if;
 if api.review_bind_admin_provider(a,s,ch,'synthetic-id') is distinct from false then raise exception 'Outbox provider collision accepted'; end if;
 if api.review_bind_admin_provider(a,s,ch,'otp-message') is distinct from true then raise exception 'Admin provider binding failed'; end if;
 if private.review_finish_admin_delivery(a,s,ch,d,true) is distinct from 'delivered' then raise exception 'Bound OTP unavailable'; end if;
 if private.review_consume_admin_challenge(a,s,ch,d,true) is distinct from 'verified' then raise exception 'OTP consumption failed'; end if;
 if private.review_admin_verified(a,s) is distinct from true then raise exception 'Missing initial proof'; end if;
 select * into strict r from api.review_apply_outbox_webhook(ev,'email.bounced','otp-message',h);
 if r.duplicate or not r.applied then raise exception 'Admin bounce not applied'; end if;
 if private.review_admin_verified(a,s) is distinct from false then raise exception 'Bounced proof still valid'; end if;
 if not exists(select 1 from public.email_suppressions where user_id=a and reason='bounced') then raise exception 'Admin suppression missing'; end if;
 select * into strict r from api.review_apply_outbox_webhook(ev,'email.bounced','otp-message',h);
 if not r.duplicate or r.applied then raise exception 'Admin bounce replay applied'; end if;
 -- Synthetic cooldown advancement, no live clock or provider.
 delete from public.email_suppressions where user_id=a;
 update private.review_admin_email_challenges set issued_at_ms=issued_at_ms-61000,expires_at_ms=expires_at_ms-61000 where id=ch;
 ch2:=private.review_reserve_admin_challenge(a,s);
 if api.review_email_send_permit('admin',ch2,1,a,s,encode(sha256(convert_to('admin@example.invalid','UTF8')),'hex'),85) is distinct from 'allowed' then raise exception 'Second fixture permit denied'; end if;
 ev:=gen_random_uuid()::text;
 select * into strict r from api.review_apply_outbox_webhook(ev,'email.complained','otp-early',h);
 if r.applied then raise exception 'Unbound early bounce applied'; end if;
 if api.review_bind_admin_provider(a,s,ch2,'otp-early') is distinct from false then raise exception 'Early bounce did not block code'; end if;
 if not exists(select 1 from private.review_admin_email_challenges where id=ch2 and status='invalidated' and digest is null) then raise exception 'Early bounce challenge not invalidated'; end if;
 if not exists(select 1 from public.email_webhook_events where event_id=ev and status='processed') then raise exception 'Early bounce not reconciled'; end if;
 if private.review_finish_admin_delivery(a,s,ch2,d,true) is distinct from 'unavailable' then raise exception 'Invalidated code revived'; end if;
 if has_function_privilege('anon','api.review_bind_admin_provider(uuid,uuid,uuid,text)','execute')
 or has_function_privilege('authenticated','api.review_bind_admin_provider(uuid,uuid,uuid,text)','execute')
 or not has_function_privilege('service_role','api.review_bind_admin_provider(uuid,uuid,uuid,text)','execute')
 or has_table_privilege('service_role','private.review_admin_provider_messages','SELECT,INSERT,UPDATE,DELETE')
 then raise exception 'Admin correlation ACL mismatch'; end if;
end $bounce$;
select 'PASS: review admin provider correlation, bounced proof revocation and early event reconciliation' as result;
