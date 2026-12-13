-- Disposable populated fixture AFTER full versioned schema commit and the
-- entry approval/revocation test, BEFORE reset. No real operator approval.
-- No provider IO. The entire synthetic authorization sequence is rolled back.
BEGIN;
DO $succession$
DECLARE
  a uuid; s uuid; other_teacher uuid; w uuid; ref uuid:=gen_random_uuid();
  challenge uuid; generation uuid; email_hash text; t timestamptz;
  data_before text; data_after text;
BEGIN
  IF EXISTS(SELECT 1 FROM auth.users WHERE email IS NULL OR email NOT LIKE '%@example.test')
    OR EXISTS(SELECT 1 FROM private.multi_teacher_promotion)
    OR EXISTS(SELECT 1 FROM private.review_legacy_owner_approval)
    OR EXISTS(SELECT 1 FROM private.review_email_usage_source)
    OR EXISTS(SELECT 1 FROM private.review_admin_email_proofs)
    OR EXISTS(SELECT 1 FROM public.service_feature_flags WHERE code IN ('email_dispatch','automatic_storage_cleanup') AND enabled)
  THEN RAISE EXCEPTION 'Expected clean synthetic authorization fixture'; END IF;

  SELECT o.owner_id INTO STRICT a FROM private.classroom_owner o
    JOIN auth.users u ON u.id=o.owner_id WHERE u.email LIKE 'ct-ws-it-teacher-a-%@example.test';
  SELECT u.id INTO STRICT other_teacher FROM auth.users u WHERE u.email LIKE 'ct-ws-it-teacher-b-%@example.test';
  SELECT x.id INTO STRICT w FROM public.workspaces x WHERE x.created_by=a AND x.legacy_id='it_ws_1';
  SELECT x.id INTO STRICT s FROM auth.sessions x WHERE x.user_id=a AND private.review_confirmed_identity(a,x.id)
    ORDER BY x.created_at DESC,x.id LIMIT 1;
  SELECT encode(sha256(convert_to(u.email,'UTF8')),'hex') INTO STRICT email_hash FROM auth.users u WHERE u.id=a;
  IF private.is_service_admin(a) OR NOT private.review_confirmed_identity(a,s)
     OR NOT EXISTS(SELECT 1 FROM public.user_roles WHERE user_id=a AND role='teacher')
     OR private.review_staff_scope(w,a,'owner') IS DISTINCT FROM false
     OR api.review_worker_staff_access(a,s,w,'owner') IS DISTINCT FROM false
  THEN RAISE EXCEPTION 'Unapproved legacy owner state mismatch'; END IF;
  IF api.review_teacher_bridge(a,s,'my_status',null,null,null)
      IS DISTINCT FROM '{"status":"legacy_owner","teacherStatus":"awaiting_review"}'::jsonb
    OR private.review_bootstrap_legacy_owner(a,s,ref) IS DISTINCT FROM false
  THEN RAISE EXCEPTION 'Legacy owner implicitly approved'; END IF;
  -- Snapshot only synthetic educational tables; no row values emitted.
  SELECT md5(jsonb_build_array(
    (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.id) FROM public.workspaces x),
    (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.id) FROM public.lessons x),
    (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.id) FROM public.problems x),
    (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.object_key) FROM public.storage_objects x)
  )::text) INTO data_before;
  IF NOT EXISTS(SELECT 1 FROM public.lessons WHERE workspace_id=w)
    OR NOT EXISTS(SELECT 1 FROM public.problems WHERE workspace_id=w)
    OR NOT EXISTS(SELECT 1 FROM public.storage_objects WHERE workspace_id=w)
  THEN RAISE EXCEPTION 'Legacy educational fixture incomplete'; END IF;

  -- The configured synthetic owner needs both roles and additional proof.
  INSERT INTO public.user_roles(user_id,role) VALUES(a,'admin');
  IF private.review_bootstrap_legacy_owner(a,s,ref) IS DISTINCT FROM false
  THEN RAISE EXCEPTION 'Bootstrap without additional proof accepted'; END IF;
  UPDATE public.service_feature_flags SET enabled=true,updated_by=a WHERE code='email_dispatch';
  challenge:=private.review_reserve_admin_challenge(a,s);
  IF api.review_email_send_permit('admin',challenge,1,a,s,email_hash,85) IS DISTINCT FROM 'disabled'
  THEN RAISE EXCEPTION 'Missing provider usage accepted'; END IF;
  INSERT INTO private.review_email_usage_source(account_label,environment_label,credential_sha256)
    VALUES('synthetic-succession','review',repeat('a',64));
  generation:=private.review_begin_email_usage('synthetic-succession','review',repeat('a',64));
  t:=clock_timestamp();
  IF generation IS NULL OR private.review_finish_email_usage(generation,0,100,0,3000,t+interval '12 hours',t+interval '10 days') IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Synthetic usage refresh failed'; END IF;
  -- Separate statements guarantee the order of state-changing calls.
  IF api.review_email_send_permit('admin',challenge,1,a,s,email_hash,85) IS DISTINCT FROM 'allowed'
  THEN RAISE EXCEPTION 'Synthetic permit denied'; END IF;
  IF api.review_bind_admin_provider(a,s,challenge,'fixture-online-succession-provider') IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Synthetic provider binding failed'; END IF;
  IF private.review_finish_admin_delivery(a,s,challenge,decode(repeat('ab',32),'hex'),true) IS DISTINCT FROM 'delivered'
  THEN RAISE EXCEPTION 'Synthetic delivery failed'; END IF;
  IF private.review_consume_admin_challenge(a,s,challenge,decode(repeat('ab',32),'hex'),true) IS DISTINCT FROM 'verified'
  THEN RAISE EXCEPTION 'Synthetic additional proof failed'; END IF;

  IF private.review_bootstrap_legacy_owner(other_teacher,s,ref) IS DISTINCT FROM false
    OR private.review_bootstrap_legacy_owner(a,gen_random_uuid(),ref) IS DISTINCT FROM false
    OR private.review_bootstrap_legacy_owner(a,s,null) IS DISTINCT FROM false
    OR api.review_teacher_bridge(a,s,'request',null,null,null)->>'status' IS DISTINCT FROM 'conflict'
  THEN RAISE EXCEPTION 'Independent authorization boundary failed'; END IF;
  IF private.review_bootstrap_legacy_owner(a,s,ref) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Explicit synthetic owner succession failed'; END IF;
  IF api.review_teacher_bridge(a,s,'my_status',null,null,null)
      IS DISTINCT FROM '{"status":"legacy_owner","teacherStatus":"active"}'::jsonb
    OR api.review_worker_staff_access(a,s,w,'owner') IS DISTINCT FROM true
    OR private.can_edit_workspace(w,a) IS DISTINCT FROM true
    OR private.review_staff_scope(w,other_teacher,'read') IS DISTINCT FROM false
    OR api.review_worker_staff_access(a,gen_random_uuid(),w,'owner') IS DISTINCT FROM false
    OR private.review_bootstrap_legacy_owner(a,s,gen_random_uuid()) IS DISTINCT FROM false
    OR EXISTS(SELECT 1 FROM private.approved_teachers)
    OR EXISTS(SELECT 1 FROM private.teacher_applications)
    OR EXISTS(SELECT 1 FROM private.classroom_teacher_invitations)
    OR (SELECT count(*) FROM public.audit_logs WHERE action='teacher.legacy_owner.bootstrap' AND request_id=ref AND actor_kind='system' AND actor_user_id IS NULL)<>1
  THEN RAISE EXCEPTION 'Explicit owner approval scope or provenance mismatch'; END IF;

  DELETE FROM public.user_roles WHERE user_id=a AND role='admin';
  INSERT INTO public.user_roles(user_id,role) VALUES(a,'admin');
  IF private.review_legacy_owner_is_approved(a) IS DISTINCT FROM false
    OR api.review_worker_staff_access(a,s,w,'owner') IS DISTINCT FROM false
    OR api.review_teacher_bridge(a,s,'my_status',null,null,null)
        IS DISTINCT FROM '{"status":"legacy_owner","teacherStatus":"revoked"}'::jsonb
    OR private.review_bootstrap_legacy_owner(a,s,gen_random_uuid()) IS DISTINCT FROM false
    OR NOT EXISTS(SELECT 1 FROM private.review_legacy_owner_approval WHERE user_id=a AND revoked_at IS NOT NULL)
  THEN RAISE EXCEPTION 'Retired legacy authorization revived'; END IF;
  SELECT md5(jsonb_build_array(
    (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.id) FROM public.workspaces x),
    (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.id) FROM public.lessons x),
    (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.id) FROM public.problems x),
    (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.object_key) FROM public.storage_objects x)
  )::text) INTO data_after;
  IF data_before IS DISTINCT FROM data_after THEN RAISE EXCEPTION 'Existing educational rows changed during authorization'; END IF;
  IF has_function_privilege('service_role','private.review_bootstrap_legacy_owner(uuid,uuid,uuid)','execute')
    OR has_function_privilege('authenticated','private.review_bootstrap_legacy_owner(uuid,uuid,uuid)','execute')
    OR has_function_privilege('anon','private.review_bootstrap_legacy_owner(uuid,uuid,uuid)','execute')
    OR EXISTS(SELECT 1 FROM private.multi_teacher_promotion)
  THEN RAISE EXCEPTION 'Legacy succession exposed or online promotion enabled'; END IF;
  RAISE NOTICE 'PASS: populated legacy succession with quota-aware synthetic proof, retained data and permanent retirement';
END $succession$;
ROLLBACK;
