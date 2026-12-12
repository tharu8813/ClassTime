import { ApiError } from '../errors.ts';
import { invalidBackupSource } from './backup-draft-source.ts';
import { parseReviewBackupClosureSource } from './backup-closure-source.ts';
import { prepareReviewPublicationManifestRewrites } from './backup-publication-rewrite.ts';
import { parseReviewWorkspaceVersionManifest, verifyReviewBackupWorkspaceVersions } from './workspace-version-source.ts';

type Plan=Awaited<ReturnType<typeof prepareReviewPublicationManifestRewrites>>['plan'];
type Kind=Plan['ids'][number]['kind'];
type Source=ReturnType<typeof parseReviewWorkspaceVersionManifest>;
type Row=Record<string,unknown>;
type Rewrite={sourceKey:string;targetKey:string;versionId:string;draftRevision:string;bytes:Uint8Array;sha256:string;sizeBytes:number};
const uuid=/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const forbidden=(s:string)=>['__proto__','constructor','prototype'].includes(s.toLowerCase());
function row(v:unknown):Row {
  if(v===null||typeof v!=='object'||Array.isArray(v))return invalidBackupSource();
  return v as Row;
}
function str(v:unknown):string {
  if(typeof v!=='string')return invalidBackupSource();
  return v;
}
function local(v:unknown):string {
  const s=str(v);
  if(!/^[A-Za-z0-9_-]{1,100}$/.test(s)||forbidden(s))return invalidBackupSource();
  return s;
}

/** Bounded private version candidate. Reuse the exact publication/student plan.
 * Never resolve institutional/account authority or rewrite unknown nested IDs.
 * No HTTP registration, archive creation or object writes. */
export async function prepareReviewWorkspaceVersionManifestRewrites(
  bucket:Pick<R2Bucket,'get'>,workspaceId:string,raw:unknown,allocate?:()=>string,
) {
  const closure=parseReviewBackupClosureSource(workspaceId,raw);
  // Three inventory passes and at most one additional quiz leaf read per
  // distinct root/leaf pair: stay below the existing 50-read review budget.
  if(closure.objectCount>12||closure.totalBytes>16_000_000)throw new ApiError('payload_too_large');
  const previous=await prepareReviewPublicationManifestRewrites(bucket,workspaceId,closure,allocate);
  const {plan}=previous;
  const ids=new Map(plan.ids.map(i=>[i.kind+'/'+i.sourceId,i.targetId]));
  const byKey=new Map(plan.objects.map(o=>[o.sourceKey,o]));
  const byUuid=new Map(plan.objects.map(o=>[o.sourceObjectId,o]));
  const opaque=new Set(plan.objects.map(o=>o.sourceOpaqueId));
  const workspaceVersionRewrites:Rewrite[]=[];
  let outputBytes=[...previous.rewritten,...previous.publicationRewrites].reduce((n,r)=>n+r.sizeBytes,0);
  function mapped(kind:Kind,v:unknown):string {
    const id=ids.get(kind+'/'+str(v));
    if(!id)return invalidBackupSource();
    return id;
  }
  function object(v:unknown,purpose:Plan['objects'][number]['purpose']):string|null {
    if(v===null)return null;
    const o=byUuid.get(str(v));
    if(!o||o.purpose!==purpose)return invalidBackupSource();
    return o.targetObjectId;
  }
  function safePayload(value:unknown) {
    const stack=[value];let count=0;
    while(stack.length) {
      if(++count>200_000)return invalidBackupSource();
      const v=stack.pop();
      if(typeof v==='string'){
        if(uuid.test(v)||opaque.has(v))return invalidBackupSource();
      }else if(v&&typeof v==='object'){
        if(Array.isArray(v)){for(const item of v)stack.push(item);continue;}
        for(const [k,child] of Object.entries(v)){
          if(forbidden(k)||uuid.test(k)||opaque.has(k)||/^(id|ids|ref|refs|key|keys)$/i.test(k)||
             /(?:Id|Ids|Ref|Refs|Key|Keys)$/.test(k))return invalidBackupSource();
          stack.push(child);
        }
      }
    }
  }
  function fields(r:Row,allowed:string,skip:string) {
    const keys=new Set(allowed.split(' ')),excluded=new Set(skip.split(' '));
    for(const [k,v] of Object.entries(r)){
      if(!keys.has(k))return invalidBackupSource();
      if(!excluded.has(k))safePayload(v);
    }
  }
  function rewriteSource(s:Source):Source {
    const d=s.draft;
    const sourceLocals=new Set<string>(),targetLocals=new Set<string>();
    const fileIds=new Map<string,Map<string,string>>();
    function identity(r:Row,kind:Kind,legacy:unknown,track=true) {
      const id=mapped(kind,r.id);
      if(legacy!=null)local(legacy);
      if(track){
        const a=local(legacy??r.id),b=local(legacy??id);
        if(sourceLocals.has(a.toLowerCase())||targetLocals.has(b.toLowerCase()))return invalidBackupSource();
        sourceLocals.add(a.toLowerCase());targetLocals.add(b.toLowerCase());
      }
      return id;
    }
    const w=d.workspace;
    fields(w,'id title description organizationId localWorkspaceId sourceSchemaVersion settings draftRevision createdAt updatedAt deletedAt',
      'id localWorkspaceId');
    // An organization is not part of the course ID plan.
    if(w.organizationId!=null||w.deletedAt!=null)return invalidBackupSource();
    const workspace={...w,id:identity(w,'workspace',w.localWorkspaceId)};
    const lessons=d.lessons.map(l=>{
      fields(l,'id legacyId title settings position createdAt updatedAt','id legacyId');
      return {...l,id:identity(l,'lesson',l.legacyId)};
    });
    const problems=d.problems.map(p=>{
      fields(p,'id lessonId legacyId title description problemType language points position difficulty learningObjectives hint examples settings quizPrompt projectSettings assessmentMode requireIdentityConfirmation aiHelp aiTutorGuidance deferredGrading gradingVersion allowStudentCreateFile allowStudentCreateFolder createdAt updatedAt',
        'id lessonId legacyId');
      fileIds.set(p.id,new Map());
      return {...p,id:identity(p,'problem',p.legacyId),lessonId:mapped('lesson',p.lessonId)};
    });
    const projectNodes=d.projectNodes.map(n=>{
      fields(n,'id problemId legacyId path nodeType objectRequestId sha256 sizeBytes readOnly allowStudentDelete allowStudentRename requiredGuiForm',
        'id problemId legacyId objectRequestId');
      const id=identity(n,'projectNode',n.legacyId,n.nodeType==='file');
      const files=fileIds.get(n.problemId);
      if(!files)return invalidBackupSource();
      if(n.nodeType==='file')files.set(local(n.legacyId??n.id),local(n.legacyId??id));
      return {...n,id,problemId:mapped('problem',n.problemId),objectRequestId:object(n.objectRequestId,'workspace_file')};
    });
    const tests=d.tests.map(t=>{
      fields(t,'id problemId legacyId testType visibility officialOnly weight required position objectRequestId sha256 sizeBytes',
        'id problemId legacyId objectRequestId');
      const objectRequestId=object(t.objectRequestId,'test');
      if(objectRequestId===null)return invalidBackupSource();
      return {...t,id:identity(t,'test',t.legacyId),problemId:mapped('problem',t.problemId),objectRequestId};
    });
    const libraries=d.libraries.map(l=>{
      fields(l,'id legacyId name purpose objectRequestId sha256 sizeBytes','id legacyId objectRequestId');
      const objectRequestId=object(l.objectRequestId,'library');
      if(objectRequestId===null)return invalidBackupSource();
      return {...l,id:identity(l,'library',l.legacyId),objectRequestId};
    });
    const privateMaterials=d.privateMaterials.map(p=>{
      fields(p,'problemId teacherNotes answerObjectRequestId answerSha256 gradingSettings','problemId answerObjectRequestId gradingSettings');
      const result={...p,problemId:mapped('problem',p.problemId),answerObjectRequestId:object(p.answerObjectRequestId,'private_material')};
      if(Object.hasOwn(p,'gradingSettings')){
        const settings=row(p.gradingSettings),rest={...settings};
        if(Object.hasOwn(settings,'referenceCode')){
          const files=fileIds.get(p.problemId);
          if(!files)return invalidBackupSource();
          const reference:Row={};
          for(const [key,code] of Object.entries(row(settings.referenceCode))){
            const target=files.get(key);
            if(!target||typeof code!=='string')return invalidBackupSource();
            safePayload(code);
            Object.defineProperty(reference,target,{value:code,enumerable:true});
          }
          delete rest.referenceCode;
          safePayload(rest);
          return {...result,gradingSettings:{...rest,referenceCode:reference}};
        }
        safePayload(settings);
      }
      return result;
    });
    const problemLibraries=d.problemLibraries.map(l=>({problemId:mapped('problem',l.problemId),libraryId:mapped('library',l.libraryId)}));
    const objects=s.objects.map(o=>{
      const target=byKey.get(o.key);
      if(!target||target.sourceObjectId!==o.objectRequestId||target.purpose!==o.purpose||
        target.sourceSha256!==o.sha256||target.sourceSizeBytes!==o.sizeBytes)return invalidBackupSource();
      return {...o,key:target.targetKey,objectRequestId:target.targetObjectId};
    });
    return {...s,workspaceId:plan.targetWorkspaceId,objects,draft:{workspace,lessons,problems,projectNodes,tests,libraries,privateMaterials,problemLibraries}};
  }
  await verifyReviewBackupWorkspaceVersions(bucket,workspaceId,closure,async(key,versionId,source)=>{
    const root=byKey.get(key);
    if(!root||root.purpose!=='workspace_version')return invalidBackupSource();
    const target=rewriteSource(source);
    const text=JSON.stringify({format:'classtime.review.workspace-version.v1',workspaceId:plan.targetWorkspaceId,
      draftRevision:source.draftRevision,source:target});
    parseReviewWorkspaceVersionManifest(plan.targetWorkspaceId,source.draftRevision,text);
    const bytes=new TextEncoder().encode(text);
    outputBytes+=bytes.byteLength;
    if(outputBytes>10_000_000)throw new ApiError('payload_too_large');
    const sha256=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(x=>x.toString(16).padStart(2,'0')).join('');
    workspaceVersionRewrites.push({sourceKey:key,targetKey:root.targetKey,versionId:mapped('workspaceVersion',versionId),
      draftRevision:source.draftRevision,bytes,sha256,sizeBytes:bytes.byteLength});
  });
  return {...previous,workspaceVersionRewrites,canRestore:false as const};
}
