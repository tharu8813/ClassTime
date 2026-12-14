CREATE SCHEMA rehearsal;
CREATE TABLE rehearsal.enrollments (
  id integer PRIMARY KEY,
  student text NOT NULL,
  status text NOT NULL CHECK (status IN ('active', 'blocked'))
);
CREATE TABLE rehearsal.objects (
  id integer PRIMARY KEY,
  bytes integer NOT NULL CHECK (bytes >= 0),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$')
);
CREATE TABLE rehearsal.submissions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  enrollment_id integer NOT NULL REFERENCES rehearsal.enrollments,
  object_id integer NOT NULL REFERENCES rehearsal.objects,
  score integer NOT NULL CHECK (score BETWEEN 0 AND 100)
);
CREATE TABLE rehearsal.private_materials (id integer PRIMARY KEY, material text NOT NULL);
CREATE TABLE rehearsal.fixture_ledger (version text PRIMARY KEY);
INSERT INTO rehearsal.enrollments VALUES (1, 'fixture-a', 'active'), (2, 'fixture-b', 'blocked');
INSERT INTO rehearsal.objects VALUES
  (1, octet_length('synthetic A'), encode(sha256(convert_to('synthetic A', 'UTF8')), 'hex')),
  (2, octet_length('synthetic B'), encode(sha256(convert_to('synthetic B', 'UTF8')), 'hex'));
INSERT INTO rehearsal.submissions (enrollment_id, object_id, score) VALUES (1,1,90),(2,2,80);
INSERT INTO rehearsal.private_materials VALUES (1,'synthetic private fixture');
INSERT INTO rehearsal.fixture_ledger VALUES ('fixture-001'),('fixture-002');
ALTER TABLE rehearsal.enrollments ENABLE ROW LEVEL SECURITY;
ALTER TABLE rehearsal.submissions ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_enrollment ON rehearsal.enrollments FOR SELECT TO fixture_student
  USING (student = current_setting('rehearsal.actor', true));
CREATE POLICY own_active_submission ON rehearsal.submissions FOR SELECT TO fixture_student
  USING (EXISTS (SELECT 1 FROM rehearsal.enrollments e
    WHERE e.id = enrollment_id AND e.status = 'active'
      AND e.student = current_setting('rehearsal.actor', true)));
CREATE POLICY teacher_enrollments ON rehearsal.enrollments FOR SELECT TO fixture_teacher USING (true);
CREATE POLICY teacher_submissions ON rehearsal.submissions FOR SELECT TO fixture_teacher USING (true);
REVOKE ALL ON SCHEMA rehearsal FROM PUBLIC;
GRANT USAGE ON SCHEMA rehearsal TO fixture_student, fixture_teacher;
GRANT SELECT ON rehearsal.enrollments, rehearsal.submissions TO fixture_student;
GRANT SELECT ON ALL TABLES IN SCHEMA rehearsal TO fixture_teacher;
