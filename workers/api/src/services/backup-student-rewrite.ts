import { z } from 'zod';
import { Uuid } from '../../../../packages/api-contract/src/index.ts';
import { ApiError } from '../errors.ts';
import { invalidBackupSource, verifyR2ObjectBytes } from './backup-draft-source.ts';
import { isReviewQuiz, QuizAnswer, QuizFileId, verifyReviewQuizIdentity, verifyReviewQuizAnswer } from './backup-quiz-rewrite.ts';
import { parseReviewBackupClosureSource } from './backup-closure-source.ts';
import { verifyReviewBackupPublicationManifests } from './backup-publication-manifest.ts';
import { verifyReviewBackupStudentManifests } from './backup-student-manifest.ts';
import { buildReviewRestoreIdPlan } from './backup-restore-id-plan.ts';
import { ExternalProject, ExternalFileId, reconcileReviewExternalProject, type ExternalPolicy } from './backup-external-project.ts';

const LocalId=z.string().regex(/^[A-Za-z0-9_-]{1,100}$/).refine(id=>!['__proto__','constructor','prototype'].includes(id.toLowerCase()));
const StudentId=z.string().regex(/^student-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
const Hash=z.string().regex(/^[a-f0-9]{64}$/);
const Path=z.string().min(1).max(240).refine(path=>
  !/[\\:\x00-\x1f\x7f<>"|?*]/.test(path) &&
  path.split('/').every(part=>part!==''&&part!=='.'&&part!=='..'&&
    !/[. ]$/.test(part)&&!/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part)));
const AddedFile=z.strictObject({id:StudentId,path:Path,content:z.literal(''),readOnly:z.literal(false),
  allowStudentRename:z.literal(true),allowStudentDelete:z.literal(true)});
const Edits=z.record(LocalId,Path.nullable());
const Student=z.strictObject({
  format:z.literal('classtime.manifest'),version:z.literal(1),kind:z.enum(['student_draft','submission']),
  workspaceId:Uuid,enrollmentId:Uuid,problemId:Uuid,snapshotId:Uuid,
  gradingVersion:z.int().positive().max(Number.MAX_SAFE_INTEGER),
  createdAt:z.string().datetime({offset:true}),
  files:z.array(z.strictObject({fileId:z.union([LocalId,QuizFileId,ExternalFileId]),path:Path,origin:z.enum(['starter','student','external']),
    objectId:z.string().regex(/^[A-Za-z0-9_-]{22}$/),sha256:Hash,sizeBytes:z.int().min(0).max(10_000_000),
    encoding:z.literal('utf-8')})).max(5000),
  sourceEdits:Edits,studentProject:z.strictObject({files:z.array(AddedFile).max(100),folders:z.array(Path).max(100)}),
  externalProject:ExternalProject.nullable(),quizAnswer:QuizAnswer.nullable(),
});
const LanguageSettings=z.object({language:z.string().nullish()}).nullish();
const Ide=z.object({enabled:z.boolean(),projectName:z.string().optional()});
const Public=z.object({
  workspace:z.object({settings:LanguageSettings}),
  lessons:z.array(z.object({id:Uuid,settings:LanguageSettings})).max(5000),
  problems:z.array(z.object({id:Uuid,lessonId:Uuid,title:z.string().optional(),settings:LanguageSettings,problemType:z.string().optional(),legacyId:LocalId.nullish(),
    assessmentMode:z.string().optional(),quizPrompt:z.unknown().optional(),
    allowStudentCreateFile:z.boolean().optional(),allowStudentCreateFolder:z.boolean().optional(),
    projectSettings:z.object({projectFolders:z.array(Path).max(100).optional(),
      externalIde:Ide.optional()}).nullish(),
    projectFolders:z.array(Path).max(100).optional(),externalIde:Ide.optional(),
  })).max(5000),
  projectNodes:z.array(z.object({id:Uuid,problemId:Uuid,legacyId:LocalId.nullable(),
    nodeType:z.enum(['file','folder']),path:Path,allowStudentDelete:z.boolean().optional(),
    allowStudentRename:z.boolean().optional(),readOnly:z.boolean().optional()})).max(5000),
});
type Plan=ReturnType<typeof buildReviewRestoreIdPlan>;
type Rewritten={sourceKey:string;targetKey:string;bytes:Uint8Array;sha256:string;sizeBytes:number};
const cell=(snapshotId:string,problemId:string)=>snapshotId+'/'+problemId;
type StarterNode={targetFileId:string;path:string;allowDelete:boolean;allowRename:boolean;readOnly:boolean};
type Group={nodes:Map<string,StarterNode>;policy:z.infer<typeof Public>['problems'][number];quiz?:ReturnType<typeof verifyReviewQuizIdentity>;external?:ExternalPolicy};
type Structure={expected:Map<string,{targetFileId:string;path:string;origin:'starter'|'student'|'external'}>;targetEdits:Record<string,string|null>};
const parent=(path:string)=>path.split('/').slice(0,-1).join('/');
const conflicts=(a:string,b:string)=>a===b||a.startsWith(b+'/')||b.startsWith(a+'/');

/** Match the structural rules of core/learning.cjs, using the historical
 * publication's policies rather than the current draft or the student's claims.
 * Student-created local IDs stay local to their enrollment/problem. */
function rewriteStructure(m:z.infer<typeof Student>,group:Group):Structure {
  const edits=Object.entries(m.sourceEdits),additions=m.studentProject;
  const policy=group.policy,originals=group.nodes;
  const complex=edits.length>0||additions.files.length>0||additions.folders.length>0;
  if(complex&&(!['console','method','class'].includes(policy.problemType??'')||
    (policy.projectSettings?.externalIde??policy.externalIde)?.enabled===true))return invalidBackupSource();
  if((additions.files.length>0&&policy.allowStudentCreateFile!==true)||
    (additions.folders.length>0&&policy.allowStudentCreateFolder!==true))return invalidBackupSource();
  const originalFolders=policy.projectSettings?.projectFolders??policy.projectFolders??[];
  if(originals.size+additions.files.length>100||originalFolders.length+additions.folders.length>100||
    edits.length>originals.size)return invalidBackupSource();
  // Deleted starters still have a local ID in sourceEdits. Check their
  // mapped identities too, before constructing any target edit dictionary.
  const allTargetIds=new Set([...originals.values()].map(n=>n.targetFileId.toLowerCase()));
  if(allTargetIds.size!==originals.size)return invalidBackupSource();
  const targetEdits:Record<string,string|null>={};
  for(const [id,value] of edits) {
    const node=originals.get(id);
    if(!node||(value===null?!node.allowDelete:!node.allowRename||parent(value)!==parent(node.path)))
      return invalidBackupSource();
    Object.defineProperty(targetEdits,node.targetFileId,{value,enumerable:true,configurable:true,writable:true});
  }
  const known=new Set(['',...originalFolders.map(p=>p.toLowerCase())]);
  const includeParents=(path:string)=>{let p=parent(path);while(p){known.add(p.toLowerCase());p=parent(p);}};
  const expected=new Map<string,{targetFileId:string;path:string;origin:'starter'|'student'}>();
  const paths:string[]=[];
  const targetIds=new Set<string>();
  const localIds=new Set([...originals.keys()].map(x=>x.toLowerCase()));
  for(const [id,node] of originals) {
    includeParents(node.path);
    const path=Object.hasOwn(m.sourceEdits,id)?m.sourceEdits[id]:node.path;
    if(path===null)continue;
    if(path===undefined)return invalidBackupSource();
    const key=path.toLowerCase(),target=node.targetFileId.toLowerCase();
    if(paths.some(p=>conflicts(p,key))||originalFolders.some(p=>p.toLowerCase()===key||p.toLowerCase().startsWith(key+'/'))||
       targetIds.has(target))return invalidBackupSource();
    paths.push(key);targetIds.add(target);includeParents(path);
    expected.set(id,{targetFileId:node.targetFileId,path,origin:'starter'});
  }
  for(const folder of originalFolders)includeParents(folder+'/_');
  const folderKeys=new Set<string>();
  for(const folder of additions.folders) {
    const key=folder.toLowerCase();
    if(known.has(key)||folderKeys.has(key)||paths.some(p=>key===p||key.startsWith(p+'/')))return invalidBackupSource();
    folderKeys.add(key);
  }
  for(const folder of folderKeys)if(!known.has(parent(folder))&&!folderKeys.has(parent(folder)))return invalidBackupSource();
  for(const file of additions.files) {
    const key=file.path.toLowerCase(),id=file.id.toLowerCase();
    if(localIds.has(id)||allTargetIds.has(id)||targetIds.has(id)||(!known.has(parent(key))&&!folderKeys.has(parent(key)))||
      paths.some(p=>conflicts(p,key))||[...known,...folderKeys].some(p=>p===key||p.startsWith(key+'/')))return invalidBackupSource();
    localIds.add(id);targetIds.add(id);paths.push(key);
    expected.set(file.id,{targetFileId:file.id,path:file.path,origin:'student'});
  }
  if(expected.size!==m.files.length)return invalidBackupSource();
  return {expected,targetEdits};
}

/**
 * Review-only bounded student manifest rewrite candidate for code projects.
 * The immutable publication supplies historical file IDs and permissions.
 * Sealed quiz identity and bounded text-only external IDE snapshots are
 * supported within the explicit review contract.
 * No R2/DB write, no account mapping, no publication rewrite or restore claim.
 */
export async function prepareReviewStudentManifestRewrites(
  bucket:Pick<R2Bucket,'get'>,workspaceId:string,raw:unknown,allocate?:()=>string,
  visitPublication?: (plan:Plan,key:string,snapshotId:string,manifest:unknown)=>void|Promise<void>,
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
  const starter=new Map<string,Group>();
  await verifyReviewBackupPublicationManifests(bucket,workspaceId,closure,(snapshotId,rawPublic)=>{
    const parsed=Public.safeParse(rawPublic);
    if(!parsed.success)return invalidBackupSource();
    const localProblems=new Set<string>(),targetProblems=new Set<string>();
    const lessons=new Map(parsed.data.lessons.map(l=>[l.id,l]));
    for(const p of parsed.data.problems) {
      const sourceLocal=p.legacyId??p.id,targetId=get('problem',p.id),targetLocal=p.legacyId??targetId;
      if(localProblems.has(sourceLocal.toLowerCase())||targetProblems.has(targetLocal.toLowerCase()))return invalidBackupSource();
      localProblems.add(sourceLocal.toLowerCase());targetProblems.add(targetLocal.toLowerCase());
      const group:Group={nodes:new Map(),policy:p};
      if(isReviewQuiz(p.problemType))group.quiz=verifyReviewQuizIdentity({...p,targetProblemId:targetId});
      const ide=p.projectSettings?.externalIde??p.externalIde;
      if(ide?.enabled){
        const lesson=lessons.get(p.lessonId);
        if(!lesson||group.quiz||!['console','method','class'].includes(p.problemType??''))return invalidBackupSource();
        const language=p.settings?.language??lesson.settings?.language??parsed.data.workspace.settings?.language??'java';
        if(!['java','csharp'].includes(language))return invalidBackupSource();
        group.external={language,title:p.title,projectName:ide.projectName};
      }
      starter.set(cell(snapshotId,p.id),group);
    }
    for(const n of parsed.data.projectNodes) {
      if(n.nodeType!=='file')continue;
      const group=starter.get(cell(snapshotId,n.problemId));
      const localId=n.legacyId??n.id;
      // Even with a legacy ID, require a mapped historical node. The
      // publication rewrite must later preserve the same local identity.
      const mapped=get('projectNode',n.id);
      if(!group||group.quiz||[...group.nodes.keys()].some(id=>id.toLowerCase()===localId.toLowerCase()))return invalidBackupSource();
      group.nodes.set(localId,{targetFileId:n.legacyId??mapped,path:n.path,
        allowDelete:n.allowStudentDelete===true,allowRename:n.allowStudentRename===true,readOnly:n.readOnly===true});
    }
  },async(key,snapshotId,manifest)=>{await visitPublication?.(plan,key,snapshotId,manifest);});
  const rewritten:Rewritten[]=[];
  const leaves=new Set<string>();
  const roots=new Set<string>();
  let outputBytes=0;
  const quizBytes=new Map<string,Uint8Array>();
  await verifyReviewBackupStudentManifests(bucket,workspaceId,closure,async(key,rawStudent)=>{
    const parsed=Student.safeParse(rawStudent);
    if(!parsed.success)return invalidBackupSource();
    const m=parsed.data,root=byKey.get(key),group=starter.get(cell(m.snapshotId,m.problemId));
    if(!root||!group)return invalidBackupSource();
    let structure:Structure;
    if(group.quiz) {
      if(m.externalProject!==null||m.quizAnswer===null||m.files.length!==1||Object.keys(m.sourceEdits).length||
        m.studentProject.files.length||m.studentProject.folders.length||group.nodes.size)return invalidBackupSource();
      const file=m.files[0]!,child=byOpaque.get(file.objectId);
      if(file.fileId!==group.quiz.sourceFileId||file.path!=='answer.json'||file.origin!=='starter'||
        !child||child.purpose!=='student_draft'||child.sourceSizeBytes>1_000_000)return invalidBackupSource();
      let bytes=quizBytes.get(child.sourceKey);
      if(!bytes) {
        // At most one distinct answer leaf per root in the existing 20-object
        // inventory; the additional verified reads are bounded by ten.
        bytes=await verifyR2ObjectBytes(bucket,{key:child.sourceKey,sha256:child.sourceSha256,sizeBytes:child.sourceSizeBytes});
        quizBytes.set(child.sourceKey,bytes);
      }
      verifyReviewQuizAnswer(bytes,m.quizAnswer);
      structure={expected:new Map([[file.fileId,{targetFileId:group.quiz.targetFileId,path:'answer.json',origin:'starter'}]]),targetEdits:{}};
    } else {
      if(m.quizAnswer!==null)return invalidBackupSource();
      if(m.externalProject!==null){
        if(!group.external||Object.keys(m.sourceEdits).length||m.studentProject.files.length||m.studentProject.folders.length)
          return invalidBackupSource();
        structure=await reconcileReviewExternalProject(m.externalProject,group.external,group.nodes,m.files);
      }else structure=rewriteStructure(m,group);
    }
    const {expected,targetEdits}=structure;
    const paths=new Set<string>(),targetFileIds=new Set<string>();
    const files=m.files.map(file=>{
      const node=expected.get(file.fileId),child=byOpaque.get(file.objectId);
      if(!node||node.path!==file.path||node.origin!==file.origin||!child||child.purpose!=='student_draft'||
        paths.has(file.path.toLowerCase())||targetFileIds.has(node.targetFileId))return invalidBackupSource();
      paths.add(file.path.toLowerCase());targetFileIds.add(node.targetFileId);leaves.add(child.sourceKey);
      return {...file,fileId:node.targetFileId,objectId:child.targetOpaqueId};
    });
    const target={...m,workspaceId:plan.targetWorkspaceId,enrollmentId:get('enrollment',m.enrollmentId),
      problemId:get('problem',m.problemId),snapshotId:get('snapshot',m.snapshotId),files,sourceEdits:targetEdits};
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
