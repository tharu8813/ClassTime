-- REVIEW ONLY: narrow service_role bridge, not a deployed migration.
-- The server key is trusted; client roles cannot call either function.
-- Keep privileged implementation in non-exposed private schema.
create function private.review_admin_challenge_bridge(a uuid,s uuid,op text,ch uuid,d text,matched boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r private.review_admin_email_challenges%rowtype; id_new uuid; outcome text; result jsonb;
begin
  if private.is_service_admin(a) is distinct from true or private.review_confirmed_identity(a,s) is distinct from true then
    return jsonb_build_object('status','denied');
  end if;
  if op='authorize' then return jsonb_build_object('status','authorized'); end if;
  if op='proof' then return jsonb_build_object('status',case when private.review_admin_verified(a,s) then 'verified' else 'unavailable' end); end if;
  if op='reserve' then
    begin
      id_new:=private.review_reserve_admin_challenge(a,s);
    exception when raise_exception then
      if sqlerrm='Challenge cooldown' then return jsonb_build_object('status','cooldown');
      elsif sqlerrm='Challenge daily limit' then return jsonb_build_object('status','daily_limit');
      else raise; end if;
    end;
    select jsonb_build_object('status','reserved','actorId',c.user_id,'sessionId',c.session_id,
      'challengeId',c.id,'emailRevision',c.email_revision,'expiresAtMs',c.expires_at_ms,'recipient',u.email)
      into strict result from private.review_admin_email_challenges c join auth.users u on u.id=c.user_id
      where c.id=id_new and c.user_id=a and c.session_id=s;
    return result;
  end if;
  if ch is null then return jsonb_build_object('status','unavailable'); end if;
  if op='read' then
    select c.* into r from private.review_admin_email_challenges c
      join private.review_admin_email_identities i on i.user_id=c.user_id and i.revision=c.email_revision
      where c.id=ch and c.user_id=a and c.session_id=s and c.status='delivered';
    if not found then return jsonb_build_object('status','unavailable'); end if;
    return jsonb_build_object('status','delivered','actorId',r.user_id,'sessionId',r.session_id,
      'challengeId',r.id,'emailRevision',r.email_revision,'expiresAtMs',r.expires_at_ms,'digest',encode(r.digest,'hex'));
  end if;
  if op='finish' then
    if matched is true and (d is null or d !~ '^[0-9a-f]{64}$') then return jsonb_build_object('status','unavailable'); end if;
    outcome:=private.review_finish_admin_delivery(a,s,ch,case when matched is true then decode(d,'hex') else null end,matched);
  elsif op='consume' then
    if d is null or d !~ '^[0-9a-f]{64}$' then return jsonb_build_object('status','unavailable'); end if;
    outcome:=private.review_consume_admin_challenge(a,s,ch,decode(d,'hex'),matched);
  else
    return jsonb_build_object('status','unavailable');
  end if;
  return jsonb_build_object('status',outcome);
end $$;
revoke all on function private.review_admin_challenge_bridge(uuid,uuid,text,uuid,text,boolean) from public,anon,authenticated,service_role;
grant execute on function private.review_admin_challenge_bridge(uuid,uuid,text,uuid,text,boolean) to service_role;
create function api.review_admin_challenge_bridge(p_actor_id uuid,p_session_id uuid,p_action text,
  p_challenge_id uuid,p_digest text,p_match boolean)
returns jsonb language sql security invoker set search_path='' as $$
  select private.review_admin_challenge_bridge(p_actor_id,p_session_id,p_action,p_challenge_id,p_digest,p_match)
$$;
revoke all on function api.review_admin_challenge_bridge(uuid,uuid,text,uuid,text,boolean) from public,anon,authenticated,service_role;
grant execute on function api.review_admin_challenge_bridge(uuid,uuid,text,uuid,text,boolean) to service_role;
