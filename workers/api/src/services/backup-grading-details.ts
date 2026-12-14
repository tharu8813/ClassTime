import { z } from 'zod';
import { Uuid } from '../../../../packages/api-contract/src/index.ts';
import { buildStorageObjectKey } from '../storage/keys.ts';
import { invalidBackupSource, verifyR2ObjectBytes } from './backup-draft-source.ts';
import { parseReviewBackupClosureSource } from './backup-closure-source.ts';

const Hash = z.string().regex(/^[0-9a-f]{64}$/);
const Points = z.number().min(0).max(99999999.9999);
const Duration = z.string().regex(/^(0|[1-9][0-9]{0,18})$/)
  .refine(s => s.length < 19 || (s.length === 19 && s <= '9223372036854775807')).nullable();
const Result = {
  outcome: z.enum(['completed','failed']),
  score: Points.nullable(),
  passed: z.boolean().nullable(),
};
const TestFields = {
  visibility: z.enum(['public','hidden']),
  outcome: z.enum(['passed','failed','skipped','error']),
};
const TestRow = z.object({
  grading_run_id: Uuid, test_ref: z.string().min(1).max(100), ...TestFields,
  earned_points: Points, max_points: Points, duration_ms: Duration,
});
const Test = z.strictObject({
  testRef: z.string().min(1).max(100), ...TestFields,
  earnedPoints: Points, maxPoints: Points, durationMs: Duration,
});
const Run = z.object({
  id: Uuid, submission_id: Uuid, ...Result,
  engine_version: z.string().min(1).max(100),
  details_object_key: z.string().max(1024).nullable(), details_sha256: Hash.nullable(),
});
const Records = z.object({
  submissions: z.array(z.object({id: Uuid, workspace_id: Uuid})).max(5000),
  grading_runs: z.array(Run).max(5000),
  grading_test_results: z.array(TestRow).max(5000),
});
const Detail = z.strictObject({
  format: z.literal('classtime.review.grading-detail.v1'),
  workspaceId: Uuid, submissionId: Uuid, gradingRunId: Uuid,
  ...Result, engineVersion: z.string().min(1).max(100),
  tests: z.array(Test).max(500),
});
export type ReviewGradingDetail = z.infer<typeof Detail>;
type RunRow = z.infer<typeof Run>;
type TestValue = z.infer<typeof Test>;

/**
 * Internal review-only normalized detail format. The current desktop producer
 * writes DB results and no detail object. Never require an invented file for
 * those records or treat unknown historical blobs as restorable JSON.
 * No raw output, student source, hidden expected values or local paths are
 * part of this candidate format. Do not expose captured payloads over HTTP.
 */
export async function verifyReviewBackupGradingDetails(
  bucket: Pick<R2Bucket,'get'>, workspaceId: string, raw: unknown,
  visitVerified?: (key:string,detail:ReviewGradingDetail)=>void|Promise<void>,
) {
  const source = parseReviewBackupClosureSource(workspaceId, raw);
  const parsed = Records.safeParse(source.learningSource.records);
  if (!parsed.success) return invalidBackupSource();
  const records = parsed.data;
  const submissions = new Set<string>();
  for (const s of records.submissions) {
    if (s.workspace_id !== workspaceId || submissions.has(s.id)) return invalidBackupSource();
    submissions.add(s.id);
  }
  const runs = new Map<string,RunRow>();
  const roots = new Map<string,RunRow>();
  const objects = new Map(source.objects.map(o => [o.key,o]));
  const parents = new Set(source.dependencies.map(e => e.parent));
  const children = new Set(source.dependencies.map(e => e.child));
  for (const r of records.grading_runs) {
    if (runs.has(r.id) || !submissions.has(r.submission_id) ||
        (r.outcome === 'completed' ? r.score === null || r.passed === null : r.score !== null || r.passed !== null))
      return invalidBackupSource();
    runs.set(r.id,r);
    if (r.details_object_key === null) {
      if (r.details_sha256 !== null) return invalidBackupSource();
      continue;
    }
    const o = objects.get(r.details_object_key);
    if (!o || o.purpose !== 'grading' || r.details_sha256 !== o.sha256 ||
        roots.has(o.key) || parents.has(o.key) || children.has(o.key) ||
        o.key !== buildStorageObjectKey({purpose:'grading',submissionId:r.submission_id,gradingRunId:r.id,objectUuid:o.objectRequestId}))
      return invalidBackupSource();
    roots.set(o.key,r);
  }
  const tests = new Map<string,Map<string,TestValue>>();
  for (const t of records.grading_test_results) {
    if (!runs.has(t.grading_run_id) || t.earned_points > t.max_points) return invalidBackupSource();
    const map = tests.get(t.grading_run_id) ?? new Map<string,TestValue>();
    if (map.has(t.test_ref)) return invalidBackupSource();
    map.set(t.test_ref,{testRef:t.test_ref,visibility:t.visibility,outcome:t.outcome,
      earnedPoints:t.earned_points,maxPoints:t.max_points,durationMs:t.duration_ms});
    tests.set(t.grading_run_id,map);
  }
  for (const o of source.objects)
    if (o.purpose === 'grading' && !roots.has(o.key)) return invalidBackupSource();
  let detailTestCount = 0;
  // Other object types are verified by their own review helpers.
  for (const [key,r] of roots) {
    const bytes = await verifyR2ObjectBytes(bucket,objects.get(key)!);
    let json: unknown;
    try { json = JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)); }
    catch { return invalidBackupSource(); }
    const result = Detail.safeParse(json);
    if (!result.success) return invalidBackupSource();
    const m = result.data;
    if (m.workspaceId !== workspaceId || m.submissionId !== r.submission_id || m.gradingRunId !== r.id ||
        m.outcome !== r.outcome || m.score !== r.score || m.passed !== r.passed || m.engineVersion !== r.engine_version)
      return invalidBackupSource();
    const expected = tests.get(r.id) ?? new Map<string,TestValue>();
    const seen = new Set<string>();
    if (m.tests.length !== expected.size) return invalidBackupSource();
    for (const t of m.tests) {
      const e = expected.get(t.testRef);
      if (!e || seen.has(t.testRef) || t.visibility !== e.visibility || t.outcome !== e.outcome ||
          t.earnedPoints !== e.earnedPoints || t.maxPoints !== e.maxPoints || t.durationMs !== e.durationMs)
        return invalidBackupSource();
      seen.add(t.testRef);
      detailTestCount++;
    }
    await visitVerified?.(key,m);
  }
  return {draftRevision:source.draftRevision,gradingRunCount:runs.size,
    gradingTestCount:records.grading_test_results.length,gradingDetailCount:roots.size,detailTestCount};
}
