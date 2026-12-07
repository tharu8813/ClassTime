-- STEP 8-8 organization and seat regression; paid setup must use verified invoice ledger.
do $$ declare u uuid; v uuid; ad uuid; a uuid; o uuid; i uuid; pay uuid; sub uuid; w uuid; z record; j int; begin begin
 insert into auth.users(id) values(gen_random_uuid()) returning id into u;
 insert into auth.users(id) values(gen_random_uuid()) returning id into ad;
 execute 'set local role service_role';
 insert into public.user_roles(user_id,role) values(u,'teacher'),(ad,'admin');
 insert into public.billing_accounts(scope) values('organization') returning id into a;
 insert into public.organizations(billing_account_id,name,organization_type) values(a,'8-8 organization','school') returning id into o;
 insert into public.organization_members(organization_id,user_id,role) values(o,ad,'owner'),(o,u,'teacher');
 if not exists(select 1 from public.billing_entitlements where billing_account_id=a and access_state='read_only' and not can_write) then raise exception 'Unpaid organization writable'; end if;
 insert into public.billing_invoices(billing_account_id,billing_scope,plan_code,request_id,kind,billing_cycle,period_start,period_end) values(a,'organization','education',gen_random_uuid(),'initial','annual',now(),now()+interval '1 year') returning id into i;
 insert into public.billing_invoice_items(invoice_id,item_type,quantity,unit_price_krw) values(i,'base_plan',1,690000);
 update public.billing_invoices set status='open' where id=i;
 insert into public.payments(invoice_id,billing_account_id,provider,idempotency_key,amount_krw) values(i,a,'test',gen_random_uuid(),690000) returning id into pay;
 update public.payments set status='succeeded',provider_payment_ref='test-'||pay where id=pay;
 sub:=public.fulfill_paid_invoice(i);
 set constraints all immediate;
 select * into z from public.organization_license_summary where organization_id=o;
 if z.assigned_seats<>0 or z.available_seats<>10 then raise exception 'Management seat mismatch'; end if;
 insert into public.licenses(billing_account_id,user_id) values(a,u);
 insert into public.workspaces(billing_account_id,organization_id,created_by,title) values(a,o,u,'8-8 organization workspace') returning id into w;
 execute 'reset role';
 for j in 2..11 loop
  insert into auth.users(id) values(gen_random_uuid()) returning id into v;
  execute 'set local role service_role';
  insert into public.user_roles(user_id,role) values(v,'teacher');
  insert into public.organization_members(organization_id,user_id,role) values(o,v,'teacher');
  if j=11 then
   begin insert into public.licenses(billing_account_id,user_id) values(a,v); raise exception 'Seat cap bypass'; exception when raise_exception then if sqlerrm<>'Teacher seat limit exceeded' then raise; end if; end;
  else insert into public.licenses(billing_account_id,user_id) values(a,v); end if;
  execute 'reset role';
 end loop;
 execute 'set local role service_role';
 update public.organizations set archived_at=now() where id=o;
 if private.can_grade_workspace(w,u) or not exists(select 1 from public.billing_entitlements where billing_account_id=a and access_state='read_only' and not can_write) then raise exception 'Archived organization write permission'; end if;
 update public.organizations set archived_at=null where id=o;
 if not private.can_grade_workspace(w,u) then raise exception 'Unarchive failed'; end if;
 begin delete from public.organization_members where organization_id=o and user_id=u and role='teacher'; raise exception 'Direct membership delete'; exception when insufficient_privilege then null; end;
 update public.organization_members set revoked_at=now() where organization_id=o and user_id=u and role='teacher';
 if exists(select 1 from public.licenses where billing_account_id=a and user_id=u and revoked_at is null) or private.can_grade_workspace(w,u) then raise exception 'Membership revocation failed'; end if;
 if not exists(select 1 from public.workspaces where id=w) or not exists(select 1 from public.subscriptions where id=sub and status='active') then raise exception 'Organization data loss'; end if;
 insert into public.licenses(billing_account_id,user_id) values(a,v);
 select * into z from public.organization_license_summary where organization_id=o;
 if z.assigned_seats<>10 then raise exception 'Seat reuse failed'; end if;
 execute 'reset role';
 raise exception using errcode='ZX001',message='rollback fixture';
 exception when sqlstate 'ZX001' then null; end;
end $$;
select 'organization regression passed' as result;
