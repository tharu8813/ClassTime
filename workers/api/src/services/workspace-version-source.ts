import { z } from 'zod';
import { Uuid } from '../../../../packages/api-contract/src/index.ts';
import type { DbContext } from '../db/context.ts';
import { captureReviewWorkspaceVersionSource, sealReviewWorkspaceVersion } from '../db/workspaces.ts';
import { reserveStorageObject, completeStorageObject } from '../db/storage.ts';
import { ApiError } from '../errors.ts';
import { buildStorageObjectKey } from '../storage/keys.ts';
import { createReservedObject } from '../storage/create-reserved.ts';
import { invalidBackupSource, verifyR2ObjectBytes } from './backup-draft-source.ts';
import { parseReviewBackupClosureSource } from './backup-closure-source.ts';

const Revision=z.string().regex(/^[1-9][0-9]{0,18}$/).refine(s=>s.length<19||(s.length===19&&s<='9223372036854775807'));
const Hash=z.string().regex(/^[0-9a-f]{64}$/);
const Size=z.int().min(0).max(10_000_000);
const Leaf=z.strictObject({key:z.string().max(1024),objectRequestId:Uuid,sha256:Hash,sizeBytes:Size,
  purpose:z.enum(['workspace_file','private_material','test','library'])});
const FileRef={objectRequestId:Uuid,sha256:Hash,sizeBytes:Size};
const Draft=z.strictObject({
  workspace:z.object({id:Uuid,draftRevision:Revision,title:z.string()}).passthrough(),
  lessons:z.array(z.object({id:Uuid}).passthrough()),
  problems:z.array(z.object({id:Uuid,lessonId:Uuid,gradingVersion:Revision}).passthrough()),
  projectNodes:z.array(z.object({id:Uuid,problemId:Uuid,nodeType:z.enum(['file','folder']),
    objectRequestId:Uuid.nullable(),sha256:Hash.nullable(),sizeBytes:Size.nullable()}).passthrough()),
  tests:z.array(z.object({id:Uuid,problemId:Uuid,...FileRef}).passthrough()),
  libraries:z.array(z.object({id:Uuid,...FileRef}).passthrough()),
  problemLibraries:z.array(z.strictObject({problemId:Uuid,libraryId:Uuid})),
  privateMaterials:z.array(z.object({problemId:Uuid,answerObjectRequestId:Uuid.nullable(),answerSha256:Hash.nullable()}).passthrough()),
});
const Manifest=z.strictObject({
  format:z.literal('classtime.review.workspace-version.v1'),workspaceId:Uuid,draftRevision:Revision,
  source:z.strictObject({
    status:z.literal('ok'),format:z.literal('classtime.review.draft-source.v1'),
    workspaceId:Uuid,draftRevision:Revision,draft:Draft,
    objects:z.array(Leaf).max(500),objectCount:z.int().min(0).max(500),totalBytes:z.int().min(0).max(50_000_000),
  }),
});
const Captured=z.object({status:z.literal('ok'),draftRevision:Revision,manifestText:z.string().max(10_000_000),
  sha256:Hash,sizeBytes:Size});
type LeafObject=z.infer<typeof Leaf>;
function unique(ids:string[]) {
  const set=new Set(ids);
  if(set.size!==ids.length) return invalidBackupSource();
  return set;
}
export function parseReviewWorkspaceVersionManifest(workspaceId:string,revision:string,text:string) {
  let raw:unknown;
  try {raw=JSON.parse(text);}catch{return invalidBackupSource();}
  const parsed=Manifest.safeParse(raw);
  if(!parsed.success) return invalidBackupSource();
  const m=parsed.data,s=m.source,d=s.draft;
  if(m.workspaceId!==workspaceId||s.workspaceId!==workspaceId||d.workspace.id!==workspaceId||
    m.draftRevision!==revision||s.draftRevision!==revision||d.workspace.draftRevision!==revision||
    Object.hasOwn(d.workspace,'permissions')||s.objectCount!==s.objects.length||
    s.totalBytes!==s.objects.reduce((n,o)=>n+o.sizeBytes,0)) return invalidBackupSource();
  const inventory=new Map(s.objects.map(o=>[o.objectRequestId,o]));
  if(inventory.size!==s.objects.length||new Set(s.objects.map(o=>o.key)).size!==s.objects.length)
    return invalidBackupSource();
  for(const o of s.objects) if(o.key!==buildStorageObjectKey({workspaceId,purpose:o.purpose,objectUuid:o.objectRequestId}))
    return invalidBackupSource();
  const refs=new Set<string>();
  function ref(id:string,sha:string,size:number|undefined,purpose:LeafObject['purpose']) {
    const o=inventory.get(id);
    if(!o||o.purpose!==purpose||o.sha256!==sha||(size!==undefined&&o.sizeBytes!==size)) return invalidBackupSource();
    refs.add(id);
  }
  const lessons=unique(d.lessons.map(x=>x.id)),problems=unique(d.problems.map(x=>x.id)),libraries=unique(d.libraries.map(x=>x.id));
  for(const p of d.problems) if(!lessons.has(p.lessonId)) return invalidBackupSource();
  unique(d.projectNodes.map(n=>n.id));unique(d.tests.map(t=>t.id));unique(d.privateMaterials.map(p=>p.problemId));
  unique(d.problemLibraries.map(p=>p.problemId+'/'+p.libraryId));
  for(const n of d.projectNodes) {
    if(!problems.has(n.problemId)) return invalidBackupSource();
    if(n.nodeType==='folder') {
      if(n.objectRequestId!==null||n.sha256!==null||n.sizeBytes!==null) return invalidBackupSource();
    } else {
      if(n.objectRequestId===null||n.sha256===null||n.sizeBytes===null) return invalidBackupSource();
      ref(n.objectRequestId,n.sha256,n.sizeBytes,'workspace_file');
    }
  }
  for(const t of d.tests) {
    if(!problems.has(t.problemId)) return invalidBackupSource();
    ref(t.objectRequestId,t.sha256,t.sizeBytes,'test');
  }
  for(const l of d.libraries) ref(l.objectRequestId,l.sha256,l.sizeBytes,'library');
  for(const p of d.privateMaterials) {
    if(!problems.has(p.problemId)) return invalidBackupSource();
    if(p.answerObjectRequestId===null) {
      if(p.answerSha256!==null) return invalidBackupSource();
    } else {
      if(p.answerSha256===null) return invalidBackupSource();
      ref(p.answerObjectRequestId,p.answerSha256,undefined,'private_material');
    }
  }
  for(const p of d.problemLibraries) if(!problems.has(p.problemId)||!libraries.has(p.libraryId)) return invalidBackupSource();
  if(refs.size!==inventory.size) return invalidBackupSource();
  return s;
}

/** Review-only server producer. Keep the single-request R2 budget bounded;
 * a larger version needs a separate resumable protocol. Never upload local stubs. */
export async function createReviewWorkspaceVersion(ctx:DbContext,bucket:R2Bucket,workspaceId:string,revision:number,label:string) {
  const raw=await captureReviewWorkspaceVersionSource(ctx,workspaceId);
  const status=(raw as {status?:string}|null)?.status;
  if(status==='denied') throw new ApiError('not_found');
  if(status==='too_large') throw new ApiError('payload_too_large');
  if(status==='invalid_source') return invalidBackupSource();
  const parsed=Captured.safeParse(raw);
  if(!parsed.success) throw new ApiError('upstream_unavailable');
  const c=parsed.data;
  if(c.draftRevision!==String(revision)) throw new ApiError('revision_conflict');
  const s=parseReviewWorkspaceVersionManifest(workspaceId,c.draftRevision,c.manifestText);
  if(s.objectCount>30) throw new ApiError('payload_too_large');
  const bytes=new TextEncoder().encode(c.manifestText);
  const sha=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(b=>b.toString(16).padStart(2,'0')).join('');
  if(bytes.byteLength!==c.sizeBytes||sha!==c.sha256) return invalidBackupSource();
  for(const o of s.objects) await verifyR2ObjectBytes(bucket,o);
  const requestId=crypto.randomUUID();
  const key=buildStorageObjectKey({workspaceId,purpose:'workspace_version',objectUuid:requestId});
  const reserved=await reserveStorageObject(ctx,{requestId,purpose:'workspace_version',workspaceId,
    objectKey:key,sizeBytes:c.sizeBytes,sha256:c.sha256});
  if(reserved.object_key!==buildStorageObjectKey({workspaceId,purpose:'workspace_version',objectUuid:reserved.request_id}))
    return invalidBackupSource();
  if(!reserved.already_stored) {
    if(reserved.request_id!==requestId||reserved.status!=='reserved') return invalidBackupSource();
    await createReservedObject(bucket, reserved, bytes, c.sha256, 'application/json');
    await completeStorageObject(ctx,{requestId,sizeBytes:c.sizeBytes,sha256:c.sha256});
  } else if(reserved.status!=='ready'||reserved.sha256!==c.sha256||Number(reserved.size_bytes)!==c.sizeBytes) {
    return invalidBackupSource();
  }
  // Also verify deduplicated bytes; a registry row alone is insufficient.
  await verifyR2ObjectBytes(bucket,{key:reserved.object_key,sizeBytes:c.sizeBytes,sha256:c.sha256});
  return sealReviewWorkspaceVersion(ctx,workspaceId,revision,{objectRequestId:reserved.request_id,sha256:c.sha256,label});
}

const Records=z.object({workspace_versions:z.array(z.object({id:Uuid,workspace_id:Uuid,
  draft_revision:Revision,object_key:z.string()})).max(5000)});

/** Historical verification is read-only. Old metadata stubs fail closed. */
export async function verifyReviewBackupWorkspaceVersions(bucket:Pick<R2Bucket,'get'>,workspaceId:string,raw:unknown,
  visitVerified?:(key:string,versionId:string,source:ReturnType<typeof parseReviewWorkspaceVersionManifest>)=>void|Promise<void>) {
  const s=parseReviewBackupClosureSource(workspaceId,raw);
  const records=Records.safeParse(s.learningSource.records);
  if(!records.success) return invalidBackupSource();
  const objects=new Map(s.objects.map(o=>[o.key,o]));
  const roots=new Map<string,{revision:string;versionId:string}>();
  const children=new Map<string,Set<string>>();
  for(const e of s.dependencies) {
    const set=children.get(e.parent)??new Set<string>();
    set.add(e.child);children.set(e.parent,set);
  }
  unique(records.data.workspace_versions.map(v=>v.id));
  unique(records.data.workspace_versions.map(v=>v.draft_revision));
  for(const v of records.data.workspace_versions) {
    if(v.workspace_id!==workspaceId||objects.get(v.object_key)?.purpose!=='workspace_version'||roots.has(v.object_key)||
      BigInt(v.draft_revision)>BigInt(s.draftRevision)) return invalidBackupSource();
    roots.set(v.object_key,{revision:v.draft_revision,versionId:v.id});
  }
  let versionFileReferenceCount=0;
  for(const o of s.objects) {
    if(o.purpose==='workspace_version'&&!roots.has(o.key)) return invalidBackupSource();
    const bytes=await verifyR2ObjectBytes(bucket,o);
    const claim=roots.get(o.key);
    if(claim===undefined) continue;
    let text:string;
    try {text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}catch{return invalidBackupSource();}
    const source=parseReviewWorkspaceVersionManifest(workspaceId,claim.revision,text);
    const edges=children.get(o.key)??new Set<string>();
    if(edges.size!==source.objects.length) return invalidBackupSource();
    for(const leaf of source.objects) {
      const actual=objects.get(leaf.key);
      if(!actual||!edges.has(leaf.key)||actual.objectRequestId!==leaf.objectRequestId||actual.purpose!==leaf.purpose||
        actual.sha256!==leaf.sha256||actual.sizeBytes!==leaf.sizeBytes||(children.get(leaf.key)?.size??0)!==0)
        return invalidBackupSource();
      versionFileReferenceCount++;
    }
    await visitVerified?.(o.key,claim.versionId,source);
  }
  return {draftRevision:s.draftRevision,workspaceVersionCount:roots.size,versionFileReferenceCount};
}
