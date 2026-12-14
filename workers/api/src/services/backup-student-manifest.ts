import { z } from 'zod';
import { Uuid } from '../../../../packages/api-contract/src/index.ts';
import { uuidToOpaqueId } from '../storage/opaque-id.ts';
import { invalidBackupSource, verifyR2ObjectBytes } from './backup-draft-source.ts';
import { parseReviewBackupClosureSource } from './backup-closure-source.ts';

const Hash = z.string().regex(/^[a-f0-9]{64}$/);
const Size = z.string().regex(/^(0|[1-9][0-9]{0,7})$/);
const Scope = z.object({
  workspace_id: Uuid, enrollment_id: Uuid, problem_id: Uuid, snapshot_id: Uuid,
});
const Revision = z.string().regex(/^[1-9][0-9]{0,18}$/);
const Records = z.object({
  student_progress: z.array(Scope.extend({
    draft_object_key: z.string().nullable(),
    draft_sha256: Hash.nullable(),
    draft_size_bytes: Size.nullable(),
  })).max(5_000),
  student_code_versions: z.array(Scope.extend({
    id: Uuid, draft_revision: Revision, object_key: z.string(),
  })).max(5_000),
  submissions: z.array(Scope.extend({
    id: Uuid, manifest_object_key: z.string(), manifest_sha256: Hash, size_bytes: Size,
  })).max(5_000),
});
const Manifest = z.object({
  format: z.literal('classtime.manifest'),
  version: z.literal(1),
  kind: z.enum(['student_draft','submission']),
  workspaceId: Uuid, enrollmentId: Uuid, problemId: Uuid, snapshotId: Uuid,
  files: z.array(z.object({
    fileId: z.string().min(1).max(1024),
    path: z.string().min(1).max(4096),
    origin: z.enum(['starter','student','external']),
    objectId: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
    sha256: Hash, sizeBytes: z.int().min(0).max(10_000_000),
    encoding: z.literal('utf-8'),
  })).max(5_000),
});
type ScopeRow = z.infer<typeof Scope>;
type Claim = ScopeRow & { kind: 'student_draft'|'submission'; key: string; sha256: string; sizeBytes: number; submissionId?: string };

/**
 * Review-only student manifest reconciliation. This is not full archive
 * validation: publication, workspace/version and grading formats still need
 * their own validators. Do not expose the captured DTO or diagnostics on HTTP.
 */
export async function verifyReviewBackupStudentManifests(
  bucket: Pick<R2Bucket,'get'>, workspaceId: string, raw: unknown,
  visitRoot?: (key:string,manifest:unknown)=>void|Promise<void>,
) {
  const source = parseReviewBackupClosureSource(workspaceId, raw);
  const parsed = Records.safeParse(source.learningSource.records);
  if (!parsed.success) return invalidBackupSource();
  const objects = new Map(source.objects.map(o=>[o.key,o]));
  const byOpaque = new Map(source.objects.map(o=>[uuidToOpaqueId(o.objectRequestId),o]));
  const children = new Map<string,Set<string>>();
  for (const edge of source.dependencies) {
    const set = children.get(edge.parent) ?? new Set<string>();
    set.add(edge.child);
    children.set(edge.parent,set);
  }
  const roots = new Map<string,Claim>();
  function addRoot(claim: Claim, allowSharedHistory = false) {
    const object = objects.get(claim.key);
    if (claim.workspace_id !== workspaceId || !object || object.purpose !== claim.kind ||
        object.sha256 !== claim.sha256 || object.sizeBytes !== claim.sizeBytes) return invalidBackupSource();
    const scope = [workspaceId,claim.enrollment_id,claim.problem_id].join('/');
    const prefix = claim.kind === 'submission'
      ? 'submissions/'+scope+'/'+claim.submissionId+'/'
      : 'student-progress/'+scope+'/';
    if (claim.key !== prefix+object.objectRequestId.toLowerCase()) return invalidBackupSource();
    const previous=roots.get(claim.key);
    if(previous) {
      // History rows can reuse the same immutable current/older draft bytes.
      // Never silently merge conflicting snapshot or student identity claims.
      if(!allowSharedHistory || previous.kind!=='student_draft' || claim.kind!=='student_draft' ||
         previous.enrollment_id!==claim.enrollment_id || previous.problem_id!==claim.problem_id ||
         previous.snapshot_id!==claim.snapshot_id) return invalidBackupSource();
      return;
    }
    roots.set(claim.key,claim);
  }
  for (const row of parsed.data.student_progress) {
    if (row.workspace_id !== workspaceId) return invalidBackupSource();
    if (row.draft_object_key === null) {
      if (row.draft_sha256 !== null || row.draft_size_bytes !== null) return invalidBackupSource();
      continue;
    }
    if (row.draft_sha256 === null || row.draft_size_bytes === null) return invalidBackupSource();
    addRoot({...row,kind:'student_draft',key:row.draft_object_key,
      sha256:row.draft_sha256,sizeBytes:Number(row.draft_size_bytes)});
  }
  for (const row of parsed.data.submissions) {
    addRoot({...row,kind:'submission',key:row.manifest_object_key,
      sha256:row.manifest_sha256,sizeBytes:Number(row.size_bytes),submissionId:row.id});
  }
  const historyIds=new Set<string>();
  const historyRevisions=new Set<string>();
  for(const row of parsed.data.student_code_versions) {
    const identity=row.enrollment_id+'/'+row.problem_id+'/'+row.draft_revision;
    if(historyIds.has(row.id)||historyRevisions.has(identity) ||
       BigInt(row.draft_revision)>9223372036854775807n) return invalidBackupSource();
    historyIds.add(row.id);historyRevisions.add(identity);
    const object=objects.get(row.object_key);
    if(!object) return invalidBackupSource();
    addRoot({...row,kind:'student_draft',key:row.object_key,
      sha256:object.sha256,sizeBytes:object.sizeBytes},true);
  }
  // Dedicated student_version objects have no supported producer/retention
  // contract here. Do not silently count them as validated history.
  if(source.objects.some(o=>o.purpose==='student_version')) return invalidBackupSource();
  // Every submission in the captured inventory must have its source record.
  for (const object of source.objects) {
    if (object.purpose === 'submission' && !roots.has(object.key)) return invalidBackupSource();
  }
  let studentFileReferenceCount = 0;
  for (const object of source.objects) {
    const bytes = await verifyR2ObjectBytes(bucket,object);
    const claim = roots.get(object.key);
    if (!claim) continue;
    let json: unknown;
    try { json = JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)); }
    catch { return invalidBackupSource(); }
    const result = Manifest.safeParse(json);
    if (!result.success) return invalidBackupSource();
    const manifest = result.data;
    if (manifest.kind !== claim.kind || manifest.workspaceId !== workspaceId ||
        manifest.enrollmentId !== claim.enrollment_id || manifest.problemId !== claim.problem_id ||
        manifest.snapshotId !== claim.snapshot_id) return invalidBackupSource();
    const fileIds = new Set<string>();
    const actual = new Set<string>();
    const registered = children.get(object.key) ?? new Set<string>();
    const leafPrefix = 'student-progress/'+workspaceId+'/'+claim.enrollment_id+'/'+claim.problem_id+'/';
    for (const file of manifest.files) {
      const child = byOpaque.get(file.objectId);
      if (fileIds.has(file.fileId) || !child || child.purpose !== 'student_draft' ||
          child.key !== leafPrefix+child.objectRequestId.toLowerCase() ||
          child.sha256 !== file.sha256 || child.sizeBytes !== file.sizeBytes ||
          roots.has(child.key) || (children.get(child.key)?.size ?? 0) !== 0 ||
          !registered.has(child.key)) return invalidBackupSource();
      fileIds.add(file.fileId);
      actual.add(child.key);
      studentFileReferenceCount++;
    }
    // Identical bytes may be reused by multiple files, but the set of
    // registered edges must equal the distinct manifest references.
    if (actual.size !== registered.size) return invalidBackupSource();
    await visitRoot?.(object.key,json);
  }
  return { draftRevision:source.draftRevision, objectCount:source.objectCount,
    studentManifestCount:roots.size, studentFileReferenceCount,
    studentHistoryRecordCount:historyIds.size };
}
