import { z } from 'zod';
import { Uuid } from '../../../../packages/api-contract/src/index.ts';
import { ApiError } from '../errors.ts';
import { buildStorageObjectKey } from '../storage/keys.ts';
import { verifyR2ObjectBytes } from './backup-draft-source.ts';
import { isReviewQuiz, verifyReviewQuizIdentity } from './backup-quiz-rewrite.ts';

const Problem=z.object({
  id:Uuid,lessonId:Uuid,problemType:z.enum(['choice','blank','short','theory','console','method','class']),
  legacyId:z.string().regex(/^[A-Za-z0-9_-]{1,100}$/).nullish(),
  assessmentMode:z.enum(['learning','assignment','assessment']).optional(),
  quizPrompt:z.unknown().optional(),
}).passthrough();
const Manifest=z.strictObject({
  format:z.literal('classtime.manifest'),version:z.literal(1),kind:z.literal('publication_student'),
  meta:z.object({workspaceId:Uuid,snapshotId:Uuid,sourceDraftRevision:z.int().positive().max(Number.MAX_SAFE_INTEGER),createdAt:z.string()}).strict(),
  workspace:z.object({id:Uuid}).passthrough(),
  lessons:z.array(z.object({id:Uuid}).passthrough()).min(1).max(5000),
  problems:z.array(Problem).min(1).max(5000),
  projectNodes:z.array(z.unknown()).max(5000),libraries:z.array(z.unknown()).max(5000),
  tests:z.array(z.unknown()).max(5000),problemLibraries:z.array(z.unknown()).max(5000),
});
const forbidden=new Set(['privateMaterials','privateMaterial','quizMaterials','teacherNotes',
  'referenceCode','answerObjectRequestId','answerSha256','gradingSettings','officialOnly']);
type Audit={status:'safe'|'unsafe'|'unverified';reason:'ok'|'format'|'scope'|'private_fields'|'quiz'|'integrity'};

/** Bounded inspection of one already-authorized public root. No raw prompt,
 * answer, object key, or problem ID is returned by the classifier. "safe"
 * only means this specific structural quiz/private-field gate passed; not a
 * comprehensive content-security audit or evidence of historical gradeability. */
export function auditReviewPublicPublication(bytes:Uint8Array,workspaceId:string,snapshotId:string):Audit{
  let raw:unknown;
  try{raw=JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes));}
  catch{return {status:'unverified',reason:'format'};}
  const stack=[raw];let count=0;
  while(stack.length){
    if(++count>200_000)return {status:'unverified',reason:'format'};
    const value=stack.pop();
    if(value&&typeof value==='object'){
      for(const [key,child] of Object.entries(value)){
        if(forbidden.has(key))return {status:'unsafe',reason:'private_fields'};
        stack.push(child);
      }
    }
  }
  const parsed=Manifest.safeParse(raw);
  if(!parsed.success)return {status:'unverified',reason:'format'};
  const m=parsed.data;
  if(m.meta.workspaceId!==workspaceId||m.meta.snapshotId!==snapshotId||m.workspace.id!==workspaceId)
    return {status:'unverified',reason:'scope'};
  const lessons=new Set(m.lessons.map(l=>l.id)),ids=new Set<string>(),localIds=new Set<string>();
  if(lessons.size!==m.lessons.length)return {status:'unverified',reason:'format'};
  for(const p of m.problems){
    const local=p.legacyId??p.id;
    if(ids.has(p.id)||localIds.has(local.toLowerCase())||!lessons.has(p.lessonId))
      return {status:'unverified',reason:'format'};
    ids.add(p.id);localIds.add(local.toLowerCase());
    if(p.quiz!=null)return {status:'unsafe',reason:'quiz'};
    if(isReviewQuiz(p.problemType)){
      if(p.assessmentMode==='assessment'&&(p.aiHelp!=null||p.aiTutorGuidance!=null))
        return {status:'unsafe',reason:'quiz'};
      try{
        // Serving unchanged bytes does not alter the salt identity. A
        // fallback UUID is valid here even if restore rekeying is blocked.
        verifyReviewQuizIdentity({...p,legacyId:local,targetProblemId:p.id});
      }catch{return {status:'unsafe',reason:'quiz'};}
    }else if(p.quizPrompt!=null)return {status:'unsafe',reason:'quiz'};
  }
  return {status:'safe',reason:'ok'};
}

export async function readReviewSafePublicPublication(bucket:Pick<R2Bucket,'get'>,record:{
  request_id:string;object_key:string;workspace_id:string|null;size_bytes:number|null;sha256:string|null;
}){
  const snapshotId=record.object_key.split('/')[2];
  if(!record.workspace_id||!Uuid.safeParse(record.workspace_id).success||!Uuid.safeParse(snapshotId).success||
    !Uuid.safeParse(record.request_id).success||record.size_bytes===null||
    !Number.isSafeInteger(Number(record.size_bytes))||Number(record.size_bytes)<=0||Number(record.size_bytes)>10_000_000||
    !record.sha256||!/^[a-f0-9]{64}$/.test(record.sha256))throw new ApiError('not_found');
  const expected=buildStorageObjectKey({purpose:'publication_student',workspaceId:record.workspace_id,
    snapshotId,objectUuid:record.request_id});
  if(record.object_key!==expected)throw new ApiError('not_found');
  let bytes:Uint8Array;
  try{bytes=await verifyR2ObjectBytes(bucket,{key:expected,sizeBytes:Number(record.size_bytes),sha256:record.sha256});}
  catch{throw new ApiError('not_found');}
  if(auditReviewPublicPublication(bytes,record.workspace_id,snapshotId!).status!=='safe')throw new ApiError('not_found');
  return bytes;
}
