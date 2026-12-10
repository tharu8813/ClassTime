BEGIN;
DO $$
DECLARE new_id bigint;
BEGIN
  INSERT INTO rehearsal.submissions(enrollment_id,object_id,score) VALUES (1,1,100)
    RETURNING id INTO new_id;
  IF new_id <> 3 THEN RAISE EXCEPTION 'Identity sequence not restored'; END IF;
  BEGIN
    INSERT INTO rehearsal.submissions(enrollment_id,object_id,score) VALUES (999,1,100);
    RAISE EXCEPTION 'Foreign key missing';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO rehearsal.submissions(enrollment_id,object_id,score) VALUES (1,1,101);
    RAISE EXCEPTION 'Score check missing';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;
ROLLBACK;
