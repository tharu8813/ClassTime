-- These are mock application identities, not Supabase Auth users.
DO $$
BEGIN
  IF (SELECT count(*) FROM pg_roles
      WHERE rolname IN ('fixture_student','fixture_teacher')
        AND NOT (rolcanlogin OR rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication)) <> 2
     OR EXISTS (SELECT FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member
                WHERE r.rolname IN ('fixture_student','fixture_teacher')) THEN
    RAISE EXCEPTION 'Unexpected role attributes or memberships';
  END IF;
  IF (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='rehearsal' AND c.relname IN ('enrollments','submissions') AND c.relrowsecurity) <> 2 THEN
    RAISE EXCEPTION 'RLS missing';
  END IF;
  IF has_table_privilege('fixture_student','rehearsal.private_materials','SELECT')
     OR has_table_privilege('fixture_student','rehearsal.submissions','INSERT,UPDATE,DELETE')
     OR has_table_privilege('fixture_student','rehearsal.objects','SELECT') THEN
    RAISE EXCEPTION 'Unexpected student grants';
  END IF;
END $$;
BEGIN;
SET LOCAL ROLE fixture_student;
SELECT set_config('rehearsal.actor','fixture-a',true);
DO $$
BEGIN
  IF (SELECT array_agg(id ORDER BY id) FROM rehearsal.enrollments) IS DISTINCT FROM ARRAY[1]
     OR (SELECT array_agg(id ORDER BY id) FROM rehearsal.submissions) IS DISTINCT FROM ARRAY[1]::bigint[] THEN
    RAISE EXCEPTION 'Active student isolation failed';
  END IF;
END $$;
SELECT set_config('rehearsal.actor','fixture-b',true);
DO $$
BEGIN
  IF (SELECT array_agg(id ORDER BY id) FROM rehearsal.enrollments) IS DISTINCT FROM ARRAY[2]
     OR EXISTS (SELECT 1 FROM rehearsal.submissions) THEN
    RAISE EXCEPTION 'Blocked student isolation failed';
  END IF;
END $$;
SELECT set_config('rehearsal.actor','fixture-unknown',true);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM rehearsal.enrollments) OR EXISTS (SELECT 1 FROM rehearsal.submissions) THEN
    RAISE EXCEPTION 'Unknown student isolation failed';
  END IF;
END $$;
ROLLBACK;
BEGIN;
SET LOCAL ROLE fixture_teacher;
DO $$
BEGIN
  IF (SELECT count(*) FROM rehearsal.submissions) <> 2
     OR (SELECT count(*) FROM rehearsal.private_materials) <> 1 THEN
    RAISE EXCEPTION 'Teacher grants or policy missing';
  END IF;
END $$;
ROLLBACK;
