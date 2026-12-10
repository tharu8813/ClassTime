-- REVIEW ONLY: after admin_email_bounce.sql. Prevent reverse and same-channel provider-ID collision.
create or replace function private.review_complete_outbox(e uuid,n integer,l timestamptz,outcome text,provider_id text,error_code text,next_at timestamptz)
returns boolean language plpgsql security definer set search_path='' as $complete$
declare reserved boolean;
begin
 if outcome is null or outcome not in ('sent','retry','failed','cancelled') then return false; end if;
 perform pg_advisory_xact_lock(27495,11902);
 perform 1 from public.email_deliveries x where x.id=e and x.status='sending'
   and x.attempt_count=n and x.lease_until=l and x.lease_until>clock_timestamp() for update;
 if not found then return false; end if;
 select exists(select 1 from private.review_email_send_permits p where p.kind='outbox' and p.entity_id=e and p.attempt=n) into reserved;
 if (outcome='cancelled')=reserved then return false; end if;
 -- Both provider channels use the same advisory lock. Refuse any duplicate
 -- provider ID before associating the response with a different delivery.
 -- Keep the spent permit and active lease; recovery quarantines ambiguity.
 if outcome='sent' then
   if provider_id is null or length(provider_id) not between 1 and 255 or btrim(provider_id)=''
     or exists(select 1 from private.review_admin_provider_messages a where a.provider_message_id=provider_id)
     or exists(select 1 from public.email_deliveries d where d.provider='resend'
       and d.provider_message_id=provider_id and d.id<>e)
   then return false; end if;
 end if;
 perform api.complete_email_delivery(e,outcome,provider_id,error_code,next_at);
 return true;
end $complete$;
