import { z } from 'zod';
import { Uuid } from '../../../../packages/api-contract/src/index.ts';
import { uuidToOpaqueId } from '../storage/opaque-id.ts';
import { buildStorageObjectKey } from '../storage/keys.ts';
import { invalidBackupSource, verifyR2ObjectBytes } from './backup-draft-source.ts';
import { parseReviewBackupClosureSource } from './backup-closure-source.ts';
import { isPublicationQuiz, projectPublicationQuiz } from './publication-quiz.ts';
import { verifyReviewQuizIdentity } from './backup-quiz-rewrite.ts';

const Hash=z.string().regex(/^[0-9a-f]{64}$/);
const Revision=z.string().regex(/^[1-9][0-9]{0,18}$/);
const Opaque=z.string().regex(/^[A-Za-z0-9_-]{22}$/);
const Size=z.int().min(0).max(10_000_000);
const Records=z.object({
  publication_snapshots:z.array(z.object({
    id:Uuid,workspace_id:Uuid,source_draft_revision:Revision,
    student_manifest_key:z.string(),student_manifest_sha256:Hash,
    private_manifest_key:z.string(),private_manifest_sha256:Hash,
    sealed_at:z.string(),
  })).max(5_000),
  publication_snapshot_problems:z.array(z.object({
    workspace_id:Uuid,snapshot_id:Uuid,problem_id:Uuid,grading_version:Revision,
  })).max(5_000),
});
const Meta=z.object({workspaceId:Uuid,snapshotId:Uuid,sourceDraftRevision:z.int().positive().max(Number.MAX_SAFE_INTEGER),createdAt:z.string()});
const Header={format:z.literal('classtime.manifest'),version:z.literal(1),meta:Meta};
const PublicRef={objectId:Opaque.nullable(),sha256:Hash.nullable(),sizeBytes:Size.nullable()};
const Student=z.strictObject({
  ...Header,kind:z.literal('publication_student'),
  workspace:z.object({id:Uuid}).passthrough(),
  lessons:z.array(z.object({id:Uuid}).passthrough()).min(1).max(5_000),
  problems:z.array(z.object({id:Uuid,lessonId:Uuid,gradingVersion:z.int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
    assessmentMode:z.enum(['learning','assessment']).optional()}).passthrough()).min(1).max(5_000),
  projectNodes:z.array(z.object({id:Uuid,problemId:Uuid,nodeType:z.enum(['file','folder']),...PublicRef}).passthrough()).max(5_000),
  libraries:z.array(z.object({id:Uuid,...PublicRef}).passthrough()).max(5_000),
  tests:z.array(z.object({id:Uuid,problemId:Uuid,visibility:z.literal('public')}).passthrough()).max(5_000),
  problemLibraries:z.array(z.object({problemId:Uuid,libraryId:Uuid})).max(5_000),
});
const Private=z.strictObject({
  ...Header,kind:z.literal('publication_private'),
  privateMaterials:z.array(z.object({problemId:Uuid,answerObjectRequestId:Uuid.nullable(),answerSha256:Hash.nullable()}).passthrough()).max(5_000),
  quizMaterials:z.array(z.strictObject({problemId:Uuid,problemType:z.enum(['choice','blank','short','theory']),localProblemId:z.string().min(1).max(100),quizPrompt:z.record(z.string(),z.unknown())})).max(5000).optional(),
  hiddenTests:z.array(z.object({id:Uuid,problemId:Uuid,objectRequestId:Uuid,sha256:Hash,sizeBytes:Size,
    visibility:z.enum(['public','hidden']),officialOnly:z.boolean()}).passthrough()).max(5_000),
});
type Snapshot=z.infer<typeof Records>['publication_snapshots'][number];
type CapturedObject=ReturnType<typeof parseReviewBackupClosureSource>['objects'][number];

// Match the producer's private-key guard, without exposing private paths in errors.
// Iterative and bounded; arbitrary nested config must not exhaust the stack.
const forbidden=new Set(['quizMaterials','privateMaterials','privateMaterial','teacherNotes','referenceCode',
  'answerObjectRequestId','answerSha256','gradingSettings','officialOnly']);
function assertPublic(node:unknown) {
  const pending=[node];let count=0;
  while(pending.length) {
    if(++count>200_000) return invalidBackupSource();
    const value=pending.pop();
    if(value && typeof value==='object') {
      for(const [key,child] of Object.entries(value)) {
        if(forbidden.has(key)) return invalidBackupSource();
        pending.push(child);
      }
    }
  }
}
function unique(ids:string[]) {
  const set=new Set(ids);
  if(set.size!==ids.length) return invalidBackupSource();
  return set;
}

/** Review only: validate the current flat publication v1 format, not legacy
 * nested publications or restore semantics. Missing historical private pins
 * must fail, even when the referenced file exists elsewhere in the inventory. */
export async function verifyReviewBackupPublicationManifests(
  bucket:Pick<R2Bucket,'get'>,workspaceId:string,raw:unknown,
  visitPublic?: (snapshotId:string,manifest:unknown)=>void,
  visitVerified?: (key:string,snapshotId:string,manifest:unknown)=>void|Promise<void>,
) {
  const source=parseReviewBackupClosureSource(workspaceId,raw);
  const parsed=Records.safeParse(source.learningSource.records);
  if(!parsed.success) return invalidBackupSource();
  const objects=new Map(source.objects.map(o=>[o.key,o]));
  const byOpaque=new Map(source.objects.map(o=>[uuidToOpaqueId(o.objectRequestId),o]));
  const byUuid=new Map(source.objects.map(o=>[o.objectRequestId.toLowerCase(),o]));
  const children=new Map<string,Set<string>>();
  for(const edge of source.dependencies) {
    const set=children.get(edge.parent)??new Set<string>();
    set.add(edge.child);children.set(edge.parent,set);
  }
  const roots=new Map<string,{snapshot:Snapshot;kind:'publication_student'|'publication_private'}>();
  const expectedProblems=new Map<string,Map<string,string>>();
  const snapshots=unique(parsed.data.publication_snapshots.map(s=>s.id));
  for(const row of parsed.data.publication_snapshot_problems) {
    if(row.workspace_id!==workspaceId||!snapshots.has(row.snapshot_id)) return invalidBackupSource();
    const map=expectedProblems.get(row.snapshot_id)??new Map<string,string>();
    if(map.has(row.problem_id)) return invalidBackupSource();
    map.set(row.problem_id,row.grading_version);expectedProblems.set(row.snapshot_id,map);
  }
  function root(snapshot:Snapshot,key:string,sha:string,kind:'publication_student'|'publication_private') {
    const object=objects.get(key);
    if(!object||object.purpose!==kind||object.sha256!==sha||roots.has(key)||
       key!==buildStorageObjectKey({purpose:kind,workspaceId,snapshotId:snapshot.id,objectUuid:object.objectRequestId}))
      return invalidBackupSource();
    roots.set(key,{snapshot,kind});
  }
  for(const s of parsed.data.publication_snapshots) {
    if(s.workspace_id!==workspaceId||!expectedProblems.get(s.id)?.size) return invalidBackupSource();
    root(s,s.student_manifest_key,s.student_manifest_sha256,'publication_student');
    root(s,s.private_manifest_key,s.private_manifest_sha256,'publication_private');
  }
  for(const o of source.objects) {
    if((o.purpose==='publication_student'||o.purpose==='publication_private')&&!roots.has(o.key)) return invalidBackupSource();
  }
  const publicProblems=new Map<string,Map<string,string>>();
  const publicQuizzes=new Map<string,Map<string,{id:string;legacyId:string;problemType:string;assessmentMode:string;quizPrompt:unknown}>>();
  const canonical=(value:unknown):string=>JSON.stringify(value,(_key,v:unknown)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0)):v);
  let publicationFileReferenceCount=0;
  function compareRef(actual:Set<string>,object:CapturedObject|undefined,purpose:CapturedObject['purpose'],sha:string,size?:number) {
    if(!object||object.purpose!==purpose||object.sha256!==sha||
      (size!==undefined&&object.sizeBytes!==size)||(children.get(object.key)?.size??0)!==0)
      return invalidBackupSource();
    actual.add(object.key);publicationFileReferenceCount++;
  }
  function publicRef(actual:Set<string>,row:z.infer<z.ZodObject<typeof PublicRef>>,purpose:'workspace_file'|'library',required:boolean) {
    if(row.objectId===null) {
      if(required||row.sha256!==null||row.sizeBytes!==null) return invalidBackupSource();
      return;
    }
    if(!required||row.sha256===null||row.sizeBytes===null) return invalidBackupSource();
    compareRef(actual,byOpaque.get(row.objectId),purpose,row.sha256,row.sizeBytes);
  }
  // Verify public manifests first, regardless of inventory ordering. This
  // supplies immutable assessment modes for private test classification.
  const order=[...source.objects].sort((a,b)=>Number(b.purpose==='publication_student')-Number(a.purpose==='publication_student'));
  for(const object of order) {
    const bytes=await verifyR2ObjectBytes(bucket,object);
    const claim=roots.get(object.key);
    if(!claim) continue;
    let json:unknown;
    try {json=JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes));}
    catch {return invalidBackupSource();}
    const actual=new Set<string>();
    const expected=expectedProblems.get(claim.snapshot.id)!;
    const matchesMeta=(meta:z.infer<typeof Meta>)=>meta.workspaceId===workspaceId&&meta.snapshotId===claim.snapshot.id&&
      String(meta.sourceDraftRevision)===claim.snapshot.source_draft_revision;
    if(claim.kind==='publication_student') {
      assertPublic(json);
      const r=Student.safeParse(json);
      if(!r.success) return invalidBackupSource();
      const m=r.data;
      if(!matchesMeta(m.meta)||m.workspace.id!==workspaceId||m.problems.length!==expected.size) return invalidBackupSource();
      const lessons=unique(m.lessons.map(l=>l.id)),problems=unique(m.problems.map(p=>p.id));
      const modes=new Map<string,string>();
      const quizzes=new Map<string,{id:string;legacyId:string;problemType:string;assessmentMode:string;quizPrompt:unknown}>();
      for(const p of m.problems) {
        if(!lessons.has(p.lessonId)||expected.get(p.id)!==String(p.gradingVersion??1)) return invalidBackupSource();
        modes.set(p.id,p.assessmentMode??'learning');
        if(isPublicationQuiz(p.problemType)) {
          const legacy=p.legacyId??p.id;
          if(typeof legacy!=='string'||! /^[A-Za-z0-9_-]{1,100}$/.test(legacy)||p.quiz!=null)return invalidBackupSource();
          const quiz={id:p.id,legacyId:legacy,problemType:p.problemType,assessmentMode:p.assessmentMode??'learning',quizPrompt:p.quizPrompt};
          verifyReviewQuizIdentity({...quiz,targetProblemId:p.id});
          quizzes.set(p.id,quiz);
        } else if(p.quizPrompt!=null||p.quiz!=null)return invalidBackupSource();
      }
      publicProblems.set(claim.snapshot.id,modes);
      publicQuizzes.set(claim.snapshot.id,quizzes);
      unique(m.projectNodes.map(n=>n.id));unique(m.tests.map(t=>t.id));
      const libraries=unique(m.libraries.map(l=>l.id));
      for(const n of m.projectNodes) {
        if(!problems.has(n.problemId)) return invalidBackupSource();
        publicRef(actual,n,'workspace_file',n.nodeType==='file');
      }
      for(const l of m.libraries) publicRef(actual,l,'library',true);
      for(const t of m.tests) {
        if(!problems.has(t.problemId)||modes.get(t.problemId)==='assessment'||
           Object.hasOwn(t,'objectId')||Object.hasOwn(t,'objectRequestId')) return invalidBackupSource();
      }
      unique(m.problemLibraries.map(l=>l.problemId+'/'+l.libraryId));
      for(const l of m.problemLibraries) if(!problems.has(l.problemId)||!libraries.has(l.libraryId)) return invalidBackupSource();
    } else {
      const r=Private.safeParse(json);
      if(!r.success) return invalidBackupSource();
      const m=r.data,modes=publicProblems.get(claim.snapshot.id);
      if(!matchesMeta(m.meta)||!modes) return invalidBackupSource();
      const quizzes=publicQuizzes.get(claim.snapshot.id)!;
      // Historical sealed roots may lack the new private quiz originals.
      // Such evidence does not establish historical regrading readiness.
      if(m.quizMaterials!==undefined) {
        if(m.quizMaterials.length!==quizzes.size)return invalidBackupSource();
        unique(m.quizMaterials.map(q=>q.problemId));
        for(const q of m.quizMaterials){
          const pub=quizzes.get(q.problemId);
          if(!pub||q.problemType!==pub.problemType||q.localProblemId!==pub.legacyId)return invalidBackupSource();
          try {
            const rebuilt=await projectPublicationQuiz({...pub,quizPrompt:q.quizPrompt});
            if(canonical(rebuilt.publicPrompt)!==canonical(pub.quizPrompt))return invalidBackupSource();
          } catch {return invalidBackupSource();}
        }
      }
      unique(m.privateMaterials.map(p=>p.problemId));unique(m.hiddenTests.map(t=>t.id));
      for(const p of m.privateMaterials) {
        if(!expected.has(p.problemId)) return invalidBackupSource();
        if(p.answerObjectRequestId===null) {
          if(p.answerSha256!==null) return invalidBackupSource();
        } else {
          if(p.answerSha256===null) return invalidBackupSource();
          compareRef(actual,byUuid.get(p.answerObjectRequestId.toLowerCase()),'private_material',p.answerSha256);
        }
      }
      for(const t of m.hiddenTests) {
        if(!expected.has(t.problemId)||(modes.get(t.problemId)!=='assessment'&&t.visibility!=='hidden'&&!t.officialOnly)) return invalidBackupSource();
        compareRef(actual,byUuid.get(t.objectRequestId.toLowerCase()),'test',t.sha256,t.sizeBytes);
      }
    }
    const registered=children.get(object.key)??new Set<string>();
    if(actual.size!==registered.size||[...actual].some(key=>!registered.has(key))) return invalidBackupSource();
    if(claim.kind==='publication_student') visitPublic?.(claim.snapshot.id,json);
    await visitVerified?.(object.key,claim.snapshot.id,json);
  }
  return {draftRevision:source.draftRevision,objectCount:source.objectCount,
    publicationManifestCount:roots.size,publicationFileReferenceCount};
}
