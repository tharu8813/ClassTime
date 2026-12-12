import { z } from 'zod';
import { ApiError } from '../errors.ts';
import { invalidBackupSource } from './backup-draft-source.ts';
import type { buildReviewRestoreIdPlan } from './backup-restore-id-plan.ts';
import { prepareReviewStudentManifestRewrites } from './backup-student-rewrite.ts';
import { isReviewQuiz, verifyReviewQuizIdentity } from './backup-quiz-rewrite.ts';
import { auditReviewPublicPublication } from './publication-read-gate.ts';

type Plan=ReturnType<typeof buildReviewRestoreIdPlan>;
type Kind=Plan['ids'][number]['kind'];
type Row=Record<string,unknown>;
type Rewrite={sourceKey:string;targetKey:string;bytes:Uint8Array;sha256:string;sizeBytes:number;
  snapshotId:string;kind:'publication_student'|'publication_private'};
const RowSchema=z.record(z.string(),z.unknown());
const Local=z.string().regex(/^[A-Za-z0-9_-]{1,100}$/)
  .refine(s=>!['__proto__','constructor','prototype'].includes(s.toLowerCase()));
const uuidPattern=/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const row=(v:unknown)=>{const p=RowSchema.safeParse(v);if(!p.success)return invalidBackupSource();return p.data;};
const list=(v:unknown)=>{if(!Array.isArray(v)||v.length>5000)return invalidBackupSource();return v.map(row);};
const string=(v:unknown)=>{if(typeof v!=='string')return invalidBackupSource();return v;};
const local=(v:unknown)=>{const p=Local.safeParse(v);if(!p.success)return invalidBackupSource();return p.data;};

/**
 * Internal bounded candidate. Explicitly rewrite the known flat publication
 * references. Unknown embedded references/attachment maps need their own
 * format-specific rewrite; never perform global textual substitutions.
 * Run inside the verified publication visitor of the student rewrite so all
 * roots use exactly one allocation plan and the same historical evidence.
 */
export async function prepareReviewPublicationManifestRewrites(
  bucket:Pick<R2Bucket,'get'>,workspaceId:string,raw:unknown,allocate?:()=>string,
){
  const publicationRewrites:Rewrite[]=[];
  const snapshots=new Map<string,{quizzes:Map<string,{sourceLocal:string;targetLocal:string}>;files:Map<string,Map<string,string>>}>();
  let outputBytes=0;
  let boundPlan:Plan|undefined;
  let ids=new Map<string,string>();
  let objectsByKey=new Map<string,Plan['objects'][number]>();
  let objectsByUuid=new Map<string,Plan['objects'][number]>();
  let objectsByOpaque=new Map<string,Plan['objects'][number]>();
  const get=(kind:Kind,value:unknown)=>{
    const target=ids.get(kind+'/'+string(value));
    if(!target)return invalidBackupSource();
    return target;
  };
  const object=(value:unknown,purpose:Plan['objects'][number]['purpose'],opaque=false)=>{
    if(value===null)return null;
    const entry=(opaque?objectsByOpaque:objectsByUuid).get(string(value));
    if(!entry||entry.purpose!==purpose)return invalidBackupSource();
    return opaque?entry.targetOpaqueId:entry.targetObjectId;
  };
  // Opaque configuration is preserved only when it has no evident embedded
  // identity references. This is intentionally narrower than all valid v1
  // drafts; it cannot establish the semantics of arbitrary config or code.
  function safePayload(value:unknown){
    const stack=[value];let count=0;
    while(stack.length){
      if(++count>200_000)return invalidBackupSource();
      const v=stack.pop();
      if(typeof v==='string'){
        if(uuidPattern.test(v)||objectsByOpaque.has(v))return invalidBackupSource();
      }else if(v&&typeof v==='object'){
        if(Array.isArray(v)){for(const item of v)stack.push(item);continue;}
        for(const [k,child] of Object.entries(v)){
          if(['__proto__','constructor','prototype'].includes(k)||uuidPattern.test(k)||objectsByOpaque.has(k)||
             /(?:id|ids|ref|refs|key|keys)$/i.test(k)&&(/^(?:id|ids|ref|refs|key|keys)$/i.test(k)||/(?:Id|Ids|Ref|Refs|Key|Keys)$/.test(k)))
            return invalidBackupSource();
          stack.push(child);
        }
      }
    }
  }
  function fields(r:Row,allowed:string,skip:string){
    const keys=new Set(allowed.split(' ')),excluded=new Set(skip.split(' '));
    for(const [k,v] of Object.entries(r)){
      if(!keys.has(k))return invalidBackupSource();
      if(!excluded.has(k))safePayload(v);
    }
  }
  function mappedRow(r:Row,kind:Kind,allowed:string,extra:string,overrides:Row={}){
    fields(r,'id legacyId '+allowed,'id legacyId '+extra);
    if(r.legacyId!=null)local(r.legacyId);
    return {...r,...overrides,id:get(kind,r.id)};
  }
  const students=await prepareReviewStudentManifestRewrites(bucket,workspaceId,raw,allocate,async(plan,key,snapshotId,manifest)=>{
    if(boundPlan===undefined){
      boundPlan=plan;
      ids=new Map(plan.ids.map(x=>[x.kind+'/'+x.sourceId,x.targetId]));
      objectsByKey=new Map(plan.objects.map(x=>[x.sourceKey,x]));
      objectsByUuid=new Map(plan.objects.map(x=>[x.sourceObjectId,x]));
      objectsByOpaque=new Map(plan.objects.map(x=>[x.sourceOpaqueId,x]));
    }else if(boundPlan!==plan)return invalidBackupSource();
    const m=row(manifest),meta=row(m.meta),root=objectsByKey.get(key);
    if(!root||!(root.purpose==='publication_student'||root.purpose==='publication_private')||m.kind!==root.purpose)
      return invalidBackupSource();
    const targetSnapshot=get('snapshot',snapshotId);
    fields(meta,'workspaceId snapshotId sourceDraftRevision createdAt','workspaceId snapshotId');
    const target:Row={...m,meta:{...meta,workspaceId:plan.targetWorkspaceId,snapshotId:targetSnapshot}};
    if(root.purpose==='publication_student'){
      if(snapshots.has(snapshotId))return invalidBackupSource();
      const quizzes=new Map<string,{sourceLocal:string;targetLocal:string}>();
      const files=new Map<string,Map<string,string>>();
      // The desktop workspace normalizer uses one case-insensitive ID set
      // across lessons, problems, starter files, tests and libraries.
      const sourceLocals=new Set<string>(),targetLocals=new Set<string>();
      function addLocal(r:Row,kind:Kind){
        const source=local(r.legacyId??r.id),dest=local(r.legacyId??get(kind,r.id));
        if(sourceLocals.has(source.toLowerCase())||targetLocals.has(dest.toLowerCase()))return invalidBackupSource();
        sourceLocals.add(source.toLowerCase());targetLocals.add(dest.toLowerCase());
        return {source,dest};
      }
      const ws=row(m.workspace);
      fields(ws,'id title description settings sourceSchemaVersion','id');
      if(ws.id!==workspaceId)return invalidBackupSource();
      addLocal(ws,'workspace');
      target.workspace={...ws,id:plan.targetWorkspaceId};
      target.lessons=list(m.lessons).map(l=>{
        addLocal(l,'lesson');
        return mappedRow(l,'lesson','title settings position createdAt updatedAt','');
      });
      target.problems=list(m.problems).map(p=>{
        const l=addLocal(p,'problem'),type=typeof p.problemType==='string'?p.problemType:undefined;
        if(isReviewQuiz(type)){
          verifyReviewQuizIdentity({id:string(p.id),problemType:type,
            legacyId:p.legacyId==null?null:local(p.legacyId),
            assessmentMode:typeof p.assessmentMode==='string'?p.assessmentMode:undefined,
            quizPrompt:p.quizPrompt,targetProblemId:get('problem',p.id)});
          quizzes.set(string(p.id),{sourceLocal:l.source,targetLocal:l.dest});
        }else if(p.quizPrompt!=null)return invalidBackupSource();
        files.set(string(p.id),new Map());
        return mappedRow(p,'problem','lessonId title description problemType language points position difficulty learningObjectives hint examples settings quizPrompt projectSettings assessmentMode requireIdentityConfirmation aiHelp aiTutorGuidance deferredGrading gradingVersion allowStudentCreateFile allowStudentCreateFolder createdAt updatedAt',
          'lessonId quizPrompt',{lessonId:get('lesson',p.lessonId)});
      });
      target.projectNodes=list(m.projectNodes).map(n=>{
        // Folder IDs are server-only, but still require a typed mapping.
        if(n.nodeType==='file'){
          const l=addLocal(n,'projectNode'),group=files.get(string(n.problemId));
          if(!group)return invalidBackupSource();
          group.set(l.source,l.dest);
        }
        return mappedRow(n,'projectNode','problemId path nodeType objectId sha256 sizeBytes readOnly allowStudentDelete allowStudentRename requiredGuiForm',
          'problemId objectId',{problemId:get('problem',n.problemId),objectId:object(n.objectId,'workspace_file',true)});
      });
      target.libraries=list(m.libraries).map(l=>{
        addLocal(l,'library');
        return mappedRow(l,'library','name purpose objectId sha256 sizeBytes','objectId',{objectId:object(l.objectId,'library',true)});
      });
      target.tests=list(m.tests).map(t=>{
        const l=addLocal(t,'test'),config=row(t.config);
        // Hydrated test payloads have a local test ID. Keep legacy IDs,
        // remap only the exact documented fallback; never alter test text.
        const rest={...config};
        if(Object.hasOwn(config,'id')){
          if(config.id!==l.source)return invalidBackupSource();
          delete rest.id;
        }
        safePayload(rest);
        return mappedRow(t,'test','problemId testType visibility required weight position config','problemId config',
          {problemId:get('problem',t.problemId),config:Object.hasOwn(config,'id')?{...rest,id:l.dest}:rest});
      });
      target.problemLibraries=list(m.problemLibraries).map(l=>{
        fields(l,'problemId libraryId','problemId libraryId');
        return {problemId:get('problem',l.problemId),libraryId:get('library',l.libraryId)};
      });
      snapshots.set(snapshotId,{quizzes,files});
    }else{
      const historical=snapshots.get(snapshotId);
      if(!historical)return invalidBackupSource();
      target.privateMaterials=list(m.privateMaterials).map(p=>{
        fields(p,'problemId teacherNotes answerObjectRequestId answerSha256 gradingSettings','problemId answerObjectRequestId gradingSettings');
        const result:Row={...p,problemId:get('problem',p.problemId),answerObjectRequestId:object(p.answerObjectRequestId,'private_material')};
        if(Object.hasOwn(p,'gradingSettings')){
          const settings=row(p.gradingSettings),rest={...settings};
          if(Object.hasOwn(settings,'referenceCode')){
            const files=historical.files.get(string(p.problemId));
            if(!files)return invalidBackupSource();
            const reference:Row={};
            for(const [id,code] of Object.entries(row(settings.referenceCode))){
              const dest=files.get(id);
              if(!dest||typeof code!=='string')return invalidBackupSource();
              safePayload(code);
              Object.defineProperty(reference,dest,{value:code,enumerable:true});
            }
            delete rest.referenceCode;
            safePayload(rest);
            result.gradingSettings={...rest,referenceCode:reference};
          }else safePayload(settings);
        }
        return result;
      });
      target.hiddenTests=list(m.hiddenTests).map(t=>mappedRow(t,'test',
        'problemId testType visibility officialOnly weight required position objectRequestId sha256 sizeBytes',
        'problemId objectRequestId',{problemId:get('problem',t.problemId),objectRequestId:object(t.objectRequestId,'test')}));
      if(historical.quizzes.size>0&&!Array.isArray(m.quizMaterials))return invalidBackupSource();
      if(m.quizMaterials!==undefined){
        target.quizMaterials=list(m.quizMaterials).map(q=>{
          fields(q,'problemId problemType localProblemId quizPrompt','problemId localProblemId quizPrompt');
          const quiz=historical.quizzes.get(string(q.problemId));
          if(!quiz||q.localProblemId!==quiz.sourceLocal)return invalidBackupSource();
          return {...q,problemId:get('problem',q.problemId),localProblemId:quiz.targetLocal};
        });
      }
    }
    const bytes=new TextEncoder().encode(JSON.stringify(target));
    outputBytes+=bytes.byteLength;
    if(outputBytes>10_000_000||bytes.byteLength>10_000_000)throw new ApiError('payload_too_large');
    if(root.purpose==='publication_student'&&auditReviewPublicPublication(bytes,plan.targetWorkspaceId,targetSnapshot).status!=='safe')
      return invalidBackupSource();
    const sha256=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(x=>x.toString(16).padStart(2,'0')).join('');
    publicationRewrites.push({sourceKey:key,targetKey:root.targetKey,bytes,sha256,sizeBytes:bytes.byteLength,snapshotId:targetSnapshot,kind:root.purpose});
  });
  if(outputBytes+students.rewritten.reduce((n,r)=>n+r.sizeBytes,0)>10_000_000)throw new ApiError('payload_too_large');
  return {...students,publicationRewrites,canRestore:false as const};
}
