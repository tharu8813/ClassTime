SELECT jsonb_build_object(
  'enrollments', (SELECT jsonb_agg(to_jsonb(e) ORDER BY id) FROM rehearsal.enrollments e),
  'objects', (SELECT jsonb_agg(to_jsonb(o) ORDER BY id) FROM rehearsal.objects o),
  'submissions', (SELECT jsonb_agg(to_jsonb(s) ORDER BY id) FROM rehearsal.submissions s),
  'private', (SELECT jsonb_agg(to_jsonb(p) ORDER BY id) FROM rehearsal.private_materials p),
  'ledger', (SELECT jsonb_agg(version ORDER BY version) FROM rehearsal.fixture_ledger),
  'sequence', (SELECT last_value FROM rehearsal.submissions_id_seq)
);
