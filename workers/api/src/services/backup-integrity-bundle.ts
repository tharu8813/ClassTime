import { z } from 'zod';
import { Uuid } from '../../../../packages/api-contract/src/index.ts';
import { ApiError } from '../errors.ts';
import { invalidBackupSource, verifyR2ObjectBytes, verifyReviewBackupDraftSource } from './backup-draft-source.ts';
import { parseReviewBackupClosureSource } from './backup-closure-source.ts';
import { verifyReviewBackupLearningRelations } from './backup-learning-relations.ts';
import { verifyReviewBackupStudentManifests } from './backup-student-manifest.ts';
import { verifyReviewBackupPublicationManifests } from './backup-publication-manifest.ts';
import { verifyReviewBackupWorkspaceVersions } from './workspace-version-source.ts';
import { verifyReviewBackupGradingDetails } from './backup-grading-details.ts';

const Hash=z.string().regex(/^[a-f0-9]{64}$/);
const Size=z.int().min(0).max(10_000_000);
const Leaf=z.strictObject({key:z.string(),objectRequestId:Uuid,sha256:Hash,sizeBytes:Size,
  purpose:z.enum(['workspace_file','private_material','test','library'])});
const Ref={objectRequestId:Uuid,sha256:Hash,sizeBytes:Size};
const DraftSource=z.object({
  objects:z.array(Leaf).max(500),objectCount:z.int().min(0).max(500),totalBytes:z.int().min(0).max(50_000_000),
  draft:z.object({
    workspace:z.object({id:Uuid}).passthrough(),
    projectNodes:z.array(z.object({id:Uuid,nodeType:z.enum(['file','folder']),
      objectRequestId:Uuid.nullable(),sha256:Hash.nullable(),sizeBytes:Size.nullable()})).max(10000),
    tests:z.array(z.object({id:Uuid,...Ref})).max(10000),
    libraries:z.array(z.object({id:Uuid,...Ref})).max(10000),
    privateMaterials:z.array(z.object({problemId:Uuid,answerObjectRequestId:Uuid.nullable(),answerSha256:Hash.nullable()})).max(10000),
    problemLibraries:z.array(z.object({problemId:Uuid,libraryId:Uuid})).max(10000),
  }),
});
const digest=async(bytes:Uint8Array)=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new Uint8Array(bytes)))]
  .map(x=>x.toString(16).padStart(2,'0')).join('');
type Closure = ReturnType<typeof parseReviewBackupClosureSource>;
type ObjectRow=Closure['objects'][number];

export const REVIEW_BACKUP_BUNDLE_LIMITS = Object.freeze({
  objectCount: 10, objectBytes: 12_000_000, metadataBytes: 12_000_000,
});
export type ReviewBackupIntegrityBundle = Awaited<ReturnType<typeof prepareReviewBackupIntegrityBundle>>;

/** Bounded in-memory archive-input candidate; not a durable archive or an
 * authentication proof. Caller must supply the server-captured closure, never
 * client JSON. Preserve exact captured metadata bytes, not a canonical JSON
 * signature. No bucket writes, no HTTP response, no restoration authority. */
export async function prepareReviewBackupIntegrityBundle(bucket:Pick<R2Bucket,'get'>,workspaceId:string,raw:unknown) {
  const initial=parseReviewBackupClosureSource(workspaceId,raw);
  if(initial.objectCount>REVIEW_BACKUP_BUNDLE_LIMITS.objectCount||
    initial.totalBytes>REVIEW_BACKUP_BUNDLE_LIMITS.objectBytes)throw new ApiError('payload_too_large');
  const metadataBytes=new TextEncoder().encode(JSON.stringify(initial));
  if(metadataBytes.byteLength>REVIEW_BACKUP_BUNDLE_LIMITS.metadataBytes)throw new ApiError('payload_too_large');
  // Freeze the evidence by taking a private JSON snapshot before any await.
  const source=parseReviewBackupClosureSource(workspaceId,JSON.parse(new TextDecoder().decode(metadataBytes)));
  const verified = await verifyReviewBackupIntegritySource(bucket, source);
  return {format:'classtime.review.backup-integrity-bundle.v1' as const,
    workspaceId,draftRevision:source.draftRevision,metadataBytes,metadataSha256:await digest(metadataBytes),
    objects:verified.objects,
    summary:{...verified.summary,metadataSizeBytes:metadataBytes.byteLength},
    canRestore:false as const};
}

/** Verify relationships and bytes for a locally parsed closure snapshot. */
export async function verifyReviewBackupIntegritySource(bucket: Pick<R2Bucket, 'get'>, source: Closure) {
  const { workspaceId } = source;
  const relations=verifyReviewBackupLearningRelations(workspaceId,source.learningSource);
  const draft=DraftSource.safeParse(source.learningSource.draftSource);
  if(!draft.success)return invalidBackupSource();
  const d=draft.data;
  if(Object.hasOwn(d.draft.workspace,'permissions')||d.objectCount!==d.objects.length||
    d.totalBytes!==d.objects.reduce((n,o)=>n+o.sizeBytes,0))return invalidBackupSource();
  const all=new Map(source.objects.map(o=>[o.key,o]));
  const byId=new Map(d.objects.map(o=>[o.objectRequestId,o]));
  const roots=new Set<string>(),refs=new Set<string>();
  const parents=new Set(source.dependencies.map(e=>e.parent));
  if(byId.size!==d.objects.length||new Set(d.objects.map(o=>o.key)).size!==d.objects.length)return invalidBackupSource();
  for(const o of d.objects){
    const actual=all.get(o.key);
    if(!actual||actual.objectRequestId!==o.objectRequestId||actual.purpose!==o.purpose||
      actual.sha256!==o.sha256||actual.sizeBytes!==o.sizeBytes||parents.has(o.key))return invalidBackupSource();
    roots.add(o.key);
  }
  function ref(id:string,sha:string,size:number|undefined,purpose:ObjectRow['purpose']){
    const o=byId.get(id);
    if(!o||o.purpose!==purpose||o.sha256!==sha||(size!==undefined&&o.sizeBytes!==size))return invalidBackupSource();
    refs.add(id);
  }
  function unique(ids:string[]){if(new Set(ids).size!==ids.length)return invalidBackupSource();}
  unique(d.draft.projectNodes.map(x=>x.id));unique(d.draft.tests.map(x=>x.id));
  unique(d.draft.libraries.map(x=>x.id));unique(d.draft.privateMaterials.map(x=>x.problemId));
  unique(d.draft.problemLibraries.map(x=>x.problemId+'/'+x.libraryId));
  const libraryIds=new Set(d.draft.libraries.map(x=>x.id));
  for(const l of d.draft.problemLibraries)if(!libraryIds.has(l.libraryId))return invalidBackupSource();
  for(const n of d.draft.projectNodes){
    if(n.nodeType==='folder'){
      if(n.objectRequestId!==null||n.sha256!==null||n.sizeBytes!==null)return invalidBackupSource();
    }else{
      if(n.objectRequestId===null||n.sha256===null||n.sizeBytes===null)return invalidBackupSource();
      ref(n.objectRequestId,n.sha256,n.sizeBytes,'workspace_file');
    }
  }
  for(const t of d.draft.tests)ref(t.objectRequestId,t.sha256,t.sizeBytes,'test');
  for(const l of d.draft.libraries)ref(l.objectRequestId,l.sha256,l.sizeBytes,'library');
  for(const p of d.draft.privateMaterials){
    if(p.answerObjectRequestId===null){if(p.answerSha256!==null)return invalidBackupSource();}
    else {if(p.answerSha256===null)return invalidBackupSource();ref(p.answerObjectRequestId,p.answerSha256,undefined,'private_material');}
  }
  if(refs.size!==byId.size)return invalidBackupSource();

  // Only one physical read per registered object. Every subsequent verifier
  // receives an independent stream of the same already verified bytes.
  const captured=new Map<string,Uint8Array>();
  for(const o of source.objects)captured.set(o.key,await verifyR2ObjectBytes(bucket,o));
  const memoryBucket:Pick<R2Bucket,'get'>={async get(key:string){
    const bytes=captured.get(key);
    if(!bytes)return null;
    return {size:bytes.byteLength,body:new Response(new Uint8Array(bytes)).body} as unknown as R2ObjectBody;
  }} as Pick<R2Bucket,'get'>;
  await verifyReviewBackupDraftSource(memoryBucket,workspaceId,source.learningSource.draftSource);
  const addRoot=(key:string)=>{if(roots.has(key))return invalidBackupSource();roots.add(key);};
  const students=await verifyReviewBackupStudentManifests(memoryBucket,workspaceId,source,addRoot);
  const publications=await verifyReviewBackupPublicationManifests(memoryBucket,workspaceId,source,undefined,addRoot);
  const versions=await verifyReviewBackupWorkspaceVersions(memoryBucket,workspaceId,source,addRoot);
  const grading=await verifyReviewBackupGradingDetails(memoryBucket,workspaceId,source,addRoot);
  // Supported manifests have only raw leaf children. Reject unclaimed roots,
  // unclassified dependency parents, cycles and unrelated inventory objects.
  const covered=new Set(roots);
  for(const e of source.dependencies){
    if(!roots.has(e.parent)||parents.has(e.child)||
      (roots.has(e.child)&&!d.objects.some(o=>o.key===e.child)))return invalidBackupSource();
    covered.add(e.child);
  }
  if(covered.size!==all.size||[...all.keys()].some(key=>!covered.has(key)))return invalidBackupSource();
  return {objects:source.objects.map(o=>({...o,bytes:captured.get(o.key)!})),
    summary:{objectCount:source.objectCount,totalBytes:source.totalBytes,dependencyCount:source.dependencyCount,
      recordCount:relations.recordCount,studentManifestCount:students.studentManifestCount,
      publicationManifestCount:publications.publicationManifestCount,workspaceVersionCount:versions.workspaceVersionCount,
      gradingDetailCount:grading.gradingDetailCount,physicalReadCount:captured.size}};
}
