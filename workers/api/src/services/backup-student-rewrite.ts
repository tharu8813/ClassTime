import { z } from 'zod';
import { Uuid } from '../../../../packages/api-contract/src/index.ts';
import { ApiError } from '../errors.ts';
import { invalidBackupSource } from './backup-draft-source.ts';
import { parseReviewBackupClosureSource } from './backup-closure-source.ts';
import { verifyReviewBackupPublicationManifests } from './backup-publication-manifest.ts';
import { verifyReviewBackupStudentManifests } from './backup-student-manifest.ts';
import { buildReviewRestoreIdPlan } from './backup-restore-id-plan.ts';

const LocalId=z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);
const Hash=z.string().regex(/^[a-f0-9]{64}$/);
const Path=z.string().min(1).max(240).refine(path=>
  !/[\\:\x00-\x1f\x7f<>"|?*]/.test(path) &&
  path.split('/').every(part=>part!==''&&part!=='.'&&part!=='..'&&
    !/[. ]$/.test(part)&&!/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part)));
const Empty=z.strictObject({});
const Student=z.strictObject({
  format:z.literal('classtime.manifest'),version:z.literal(1),kind:z.enum(['student_draft','submission']),
  workspaceId:Uuid,enrollmentId:Uuid,problemId:Uuid,snapshotId:Uuid,
  gradingVersion:z.int().positive().max(Number.MAX_SAFE_INTEGER),
  createdAt:z.string().datetime({offset:true}),
  files:z.array(z.strictObject({fileId:LocalId,path:Path,origin:z.literal('starter'),
    objectId:z.string().regex(/^[A-Za-z0-9_-]{22}$/),sha256:Hash,sizeBytes:z.int().min(0).max(10_000_000),
    encoding:z.literal('utf-8')})).max(5000),
  sourceEdits:Empty,studentProject:z.strictObject({files:z.tuple([]),folders:z.tuple([])}),
  externalProject:z.null(),quizAnswer:z.null(),
});
const Public=z.object({
  problems:z.array(z.object({id:Uuid})).max(5000),
  projectNodes:z.array(z.object({id:Uuid,problemId:Uuid,legacyId:LocalId.nullable(),
    nodeType:z.enum(['file','folder']),path:Path})).max(5000),
});
type Plan=ReturnType<typeof buildReviewRestoreIdPlan>;
type Rewritten={sourceKey:string;targetKey:string;bytes:Uint8Array;sha256:string;sizeBytes:number};
const cell=(snapshotId:string,problemId:string)=>snapshotId+'/'+problemId;

/**
 * Review-only bounded student manifest rewrite candidate. Only unmodified
 * starter-file structure is supported, not quiz, external or student-created
 * projects. The immutable publication supplies the historical file IDs.
 * No R2/DB write, no account mapping, no publication rewrite or restore claim.
 */
export async function prepareReviewStudentManifestRewrites(
  bucket:Pick<R2Bucket,'get'>,workspaceId:string,raw:unknown,allocate?:()=>string,
) {
  const closure=parseReviewBackupClosureSource(workspaceId,raw);
  // Existing publication and student validators each verify the whole inventory.
  // Bound both passes before any R2 read; production needs a streaming job.
  if(closure.objectCount>20||closure.totalBytes>25_000_000)throw new ApiError('payload_too_large');
  const plan=buildReviewRestoreIdPlan(workspaceId,closure,allocate);
  const ids=new Map(plan.ids.map(x=>[x.kind+'/'+x.sourceId,x.targetId]));
  const get=(kind:Plan['ids'][number]['kind'],id:string)=>{
    const value=ids.get(kind+'/'+id);
    if(value===undefined)return invalidBackupSource();
    return value;
  };
  const byKey=new Map(plan.objects.map(o=>[o.sourceKey,o]));
  const byOpaque=new Map(plan.objects.map(o=>[o.sourceOpaqueId,o]));
  const starter=new Map<string,Map<string,{targetFileId:string;path:string}>>();
  await verifyReviewBackupPublicationManifests(bucket,workspaceId,closure,(snapshotId,rawPublic)=>{
    const parsed=Public.safeParse(rawPublic);
    if(!parsed.success)return invalidBackupSource();
    for(const p of parsed.data.problems)starter.set(cell(snapshotId,p.id),new Map());
    for(const n of parsed.data.projectNodes) {
      if(n.nodeType!=='file')continue;
      const group=starter.get(cell(snapshotId,n.problemId));
      const localId=n.legacyId??n.id;
      // Even with a legacy ID, require a mapped historical node. The
      // publication rewrite must later preserve the same local identity.
      const mapped=get('projectNode',n.id);
      if(!group||group.has(localId))return invalidBackupSource();
      group.set(localId,{targetFileId:n.legacyId??mapped,path:n.path});
    }
  });
  const rewritten:Rewritten[]=[];
  const leaves=new Set<string>();
  const roots=new Set<string>();
  let outputBytes=0;
  await verifyReviewBackupStudentManifests(bucket,workspaceId,closure,async(key,rawStudent)=>{
    const parsed=Student.safeParse(rawStudent);
    if(!parsed.success)return invalidBackupSource();
    const m=parsed.data,root=byKey.get(key),group=starter.get(cell(m.snapshotId,m.problemId));
    if(!root||!group||m.files.length!==group.size)return invalidBackupSource();
    const paths=new Set<string>(),targetFileIds=new Set<string>();
    const files=m.files.map(file=>{
      const node=group.get(file.fileId),child=byOpaque.get(file.objectId);
      if(!node||node.path!==file.path||!child||child.purpose!=='student_draft'||
        paths.has(file.path.toLowerCase())||targetFileIds.has(node.targetFileId))return invalidBackupSource();
      paths.add(file.path.toLowerCase());targetFileIds.add(node.targetFileId);leaves.add(child.sourceKey);
      return {...file,fileId:node.targetFileId,objectId:child.targetOpaqueId};
    });
    const target={...m,workspaceId:plan.targetWorkspaceId,enrollmentId:get('enrollment',m.enrollmentId),
      problemId:get('problem',m.problemId),snapshotId:get('snapshot',m.snapshotId),files};
    const bytes=new TextEncoder().encode(JSON.stringify(target));
    outputBytes+=bytes.byteLength;
    if(bytes.byteLength>10_000_000||outputBytes>10_000_000)throw new ApiError('payload_too_large');
    const sha256=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(x=>x.toString(16).padStart(2,'0')).join('');
    roots.add(key);
    rewritten.push({sourceKey:key,targetKey:root.targetKey,bytes,sha256,sizeBytes:bytes.byteLength});
  });
  for(const o of plan.objects)if(o.purpose==='student_draft'&&!roots.has(o.sourceKey)&&!leaves.has(o.sourceKey))
    return invalidBackupSource();
  const unchangedStudentFiles=plan.objects.filter(o=>leaves.has(o.sourceKey)).map(o=>({
    sourceKey:o.sourceKey,targetKey:o.targetKey,sha256:o.sourceSha256,sizeBytes:o.sourceSizeBytes,
  }));
  return {plan,rewritten,unchangedStudentFiles,canRestore:false as const};
}
