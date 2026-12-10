-- Synthetic digests and trusted verification outcomes, never real OTP or email.
do $$
declare a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid();
  sa uuid:=gen_random_uuid(); sa2 uuid:=gen_random_uuid(); sb uuid:=gen_random_uuid();
  ch uuid; old_ch uuid; old_rev uuid; outcome text; n integer; f regprocedure;
  mac bytea:=decode(repeat('ab',32),'hex'); other_mac bytea:=decode(repeat('cd',32),'hex');
begin
  foreach f in array array['private.review_reserve_admin_challenge(uuid,uuid)'::regprocedure,
    'private.review_finish_admin_delivery(uuid,uuid,uuid,bytea,boolean)'::regprocedure,
    'private.review_consume_admin_challenge(uuid,uuid,uuid,bytea,boolean)'::regprocedure,
    'private.review_invalidate_admin_identity()'::regprocedure] loop
    if has_function_privilege('anon',f,'execute') or has_function_privilege('authenticated',f,'execute')
       or has_function_privilege('service_role',f,'execute') then raise exception 'Review RPC exposed'; end if;
  end loop;
  if has_table_privilege('service_role','private.review_admin_email_challenges','SELECT,INSERT,UPDATE,DELETE')
    or has_table_privilege('authenticated','private.review_admin_email_challenges','SELECT,INSERT,UPDATE,DELETE')
    or has_table_privilege('anon','private.review_admin_email_challenges','SELECT,INSERT,UPDATE,DELETE')
    then raise exception 'Challenge table exposed'; end if;
  insert into auth.users(id,email,email_confirmed_at) values(a,'admin@example.invalid',now()),(b,'other@example.invalid',now());
  insert into auth.sessions(id,user_id,created_at,updated_at) values(sa,a,now(),now()),(sa2,a,now(),now()),(sb,b,now(),now());
  insert into public.user_roles(user_id,role) values(a,'admin'),(b,'admin');
  insert into private.classroom_owner(owner_id) values(a);
  begin perform private.review_reserve_admin_challenge(b,sb); raise exception 'Non-owner issued challenge';
    exception when raise_exception then if sqlerrm<>'Verified administrator required' then raise; end if; end;
  ch:=private.review_reserve_admin_challenge(a,sa);
  begin perform private.review_reserve_admin_challenge(a,sa2); raise exception 'Cross-session cooldown bypass';
    exception when raise_exception then if sqlerrm<>'Challenge cooldown' then raise; end if; end;
  outcome:=private.review_consume_admin_challenge(a,sa,ch,mac,true);
  if outcome is distinct from 'unavailable' then raise exception 'Undelivered code verified'; end if;
  outcome:=private.review_finish_admin_delivery(a,sa,ch,mac,true);
  if outcome is distinct from 'delivered' then raise exception 'Delivery state failed'; end if;
  outcome:=private.review_consume_admin_challenge(a,sa2,ch,mac,true);
  if outcome is distinct from 'unavailable' then raise exception 'Wrong session consumed'; end if;
  outcome:=private.review_consume_admin_challenge(a,sa,ch,other_mac,true);
  if outcome is distinct from 'unavailable' then raise exception 'Stale digest consumed'; end if;
  for n in 1..5 loop
    outcome:=private.review_consume_admin_challenge(a,sa,ch,mac,false);
    if outcome is distinct from (case when n=5 then 'locked' else 'incorrect' end)
      then raise exception 'Attempt count mismatch'; end if;
  end loop;
  outcome:=private.review_consume_admin_challenge(a,sa,ch,mac,true);
  if outcome is distinct from 'unavailable' or private.review_admin_verified(a,sa)
    or not exists(select 1 from private.review_admin_email_challenges where id=ch and attempts=5 and digest is null)
    then raise exception 'Locked challenge bypass'; end if;
  -- Backdate only synthetic issuance timestamps to exercise cooldown/expiry without sleep.
  update private.review_admin_email_challenges set issued_at_ms=issued_at_ms-61000,expires_at_ms=expires_at_ms-61000 where id=ch;
  ch:=private.review_reserve_admin_challenge(a,sa);
  outcome:=private.review_finish_admin_delivery(a,sa,ch,mac,false);
  if outcome is distinct from 'failed' then raise exception 'Failed delivery state missing'; end if;
  outcome:=private.review_consume_admin_challenge(a,sa,ch,mac,true);
  if outcome is distinct from 'unavailable' then raise exception 'Failed delivery verified'; end if;
  update private.review_admin_email_challenges set issued_at_ms=issued_at_ms-61000,expires_at_ms=expires_at_ms-61000 where id=ch;
  ch:=private.review_reserve_admin_challenge(a,sa);
  outcome:=private.review_finish_admin_delivery(a,sa,ch,mac,true);
  if outcome is distinct from 'delivered' then raise exception 'Second delivery failed'; end if;
  update private.review_admin_email_challenges set issued_at_ms=issued_at_ms-301000,expires_at_ms=expires_at_ms-301000 where id=ch;
  outcome:=private.review_consume_admin_challenge(a,sa,ch,mac,true);
  if outcome is distinct from 'expired' then raise exception 'Expired challenge verified'; end if;
  ch:=private.review_reserve_admin_challenge(a,sa);
  outcome:=private.review_finish_admin_delivery(a,sa,ch,mac,true);
  update private.review_admin_email_challenges set issued_at_ms=issued_at_ms-61000,expires_at_ms=expires_at_ms-61000 where id=ch;
  old_ch:=ch;
  ch:=private.review_reserve_admin_challenge(a,sa);
  outcome:=private.review_consume_admin_challenge(a,sa,old_ch,mac,true);
  if outcome is distinct from 'unavailable' then raise exception 'Resend left old code active'; end if;
  outcome:=private.review_finish_admin_delivery(a,sa,ch,mac,true);
  outcome:=private.review_consume_admin_challenge(a,sa,ch,mac,true);
  if outcome is distinct from 'verified' or private.review_admin_verified(a,sa) is distinct from true
      or private.review_admin_verified(a,sa2) then raise exception 'Proof scope mismatch'; end if;
  outcome:=private.review_consume_admin_challenge(a,sa,ch,mac,true);
  if outcome is distinct from 'unavailable' or (select count(*) from public.audit_logs l where l.target_id=ch::text and l.action='admin.email.challenge.verified')<>1
    then raise exception 'One-time code reused'; end if;
  select revision into strict old_rev from private.review_admin_email_identities where user_id=a;
  update auth.users set email='changed@example.invalid' where id=a;
  update auth.users set email='admin@example.invalid' where id=a;
  if private.review_admin_verified(a,sa) or (select revision from private.review_admin_email_identities where user_id=a)=old_rev
    then raise exception 'Email restoration resurrected proof'; end if;
  update private.review_admin_email_challenges set issued_at_ms=issued_at_ms-61000,expires_at_ms=expires_at_ms-61000 where id=ch;
  ch:=private.review_reserve_admin_challenge(a,sa);
  outcome:=private.review_finish_admin_delivery(a,sa,ch,mac,true);
  update auth.users set encrypted_password='synthetic-change-only' where id=a;
  outcome:=private.review_consume_admin_challenge(a,sa,ch,mac,true);
  if outcome is distinct from 'unavailable' then raise exception 'Password change left challenge active'; end if;
  update private.review_admin_email_challenges set issued_at_ms=issued_at_ms-61000,expires_at_ms=expires_at_ms-61000 where id=ch;
  ch:=private.review_reserve_admin_challenge(a,sa);
  outcome:=private.review_finish_admin_delivery(a,sa,ch,mac,true);
  outcome:=private.review_consume_admin_challenge(a,sa,ch,mac,true);
  if outcome is distinct from 'verified' then raise exception 'Final proof failed'; end if;
  delete from auth.sessions where id=sa;
  if private.review_admin_verified(a,sa) then raise exception 'Revoked session retained proof'; end if;
  update private.review_admin_email_challenges set issued_at_ms=issued_at_ms-61000,expires_at_ms=expires_at_ms-61000 where id=ch;
  -- Fill remaining issuance budget using synthetic historical reservations.
  select count(*) into n from private.review_admin_email_challenges where user_id=a;
  insert into private.review_admin_email_challenges(user_id,session_id,email_revision,issued_at_ms,expires_at_ms,status)
    select a,sa2,i.revision,t.ms,t.ms+300000,'failed'
    from private.review_admin_email_identities i
    cross join lateral (select floor(extract(epoch from clock_timestamp())*1000)::bigint-120000 as ms) t
    cross join generate_series(1,10-n) g where i.user_id=a;
  begin perform private.review_reserve_admin_challenge(a,sa2); raise exception 'Daily quota reset by logout';
    exception when raise_exception then if sqlerrm<>'Challenge daily limit' then raise; end if; end;
end $$;
select 'PASS: review-only durable admin challenge limits, consumption and identity invalidation' as result;
