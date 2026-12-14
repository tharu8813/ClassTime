import { z } from 'zod';
import { invalidBackupSource } from './backup-draft-source.ts';

const Hash=z.string().regex(/^[a-f0-9]{64}$/);
const Option=z.strictObject({id:z.string().regex(/^[A-Za-z0-9_-]{1,40}$/),text:z.string().max(2000)});
const Choice=z.strictObject({sealed:z.literal(true),multiple:z.boolean(),shuffle:z.boolean(),
  options:z.array(Option).min(2).max(20),key:Hash});
const Blank=z.strictObject({sealed:z.literal(true),template:z.string().max(20000),code:z.boolean(),
  caseSensitive:z.boolean(),blanks:z.array(z.strictObject({keys:z.array(Hash).min(1).max(20)})).min(1).max(50)});
const Short=z.strictObject({sealed:z.literal(true),caseSensitive:z.boolean(),multiline:z.boolean(),keys:z.array(Hash).min(1).max(20)});
const Withheld={sealed:z.literal(true),withheld:z.literal(true)};
const WithheldChoice=z.strictObject({...Withheld,multiple:z.boolean(),shuffle:z.boolean(),options:z.array(Option).min(2).max(20)});
const WithheldBlank=z.strictObject({...Withheld,template:z.string().max(20000),code:z.boolean(),
  caseSensitive:z.boolean(),blanks:z.array(z.strictObject({})).min(1).max(50)});
const WithheldShort=z.strictObject({...Withheld,caseSensitive:z.boolean(),multiline:z.boolean()});
const Theory=z.strictObject({sealed:z.literal(true)});
export const QuizAnswer=z.strictObject({values:z.array(z.string().max(2000)).max(50)});
export const QuizFileId=z.string().regex(/^answer\.[A-Za-z0-9_-]{1,100}$/);
export const isReviewQuiz=(type:string|undefined)=>type!==undefined&&['choice','blank','short','theory'].includes(type);

/** Accept only public, sealed quiz shapes. Never reconstruct answer hashes
 * from a student's submitted answer. Learning hashes are salted with the
 * local problem ID; absent legacy IDs cannot be remapped without rekeying.
 * Assessment manifests must contain neither plaintext nor verification keys.
 * This is a preflight for existing bytes, not a new publication producer. */
export function verifyReviewQuizIdentity(input:{
  problemType?:string|undefined;assessmentMode?:string|undefined;legacyId?:string|null|undefined;
  id:string;quizPrompt?:unknown;targetProblemId:string;
}) {
  const type=input.problemType,mode=input.assessmentMode??'learning';
  if(!isReviewQuiz(type)||!['learning','assessment'].includes(mode))return invalidBackupSource();
  if(input.legacyId===null||input.legacyId===undefined) {
    if(mode==='learning'&&type!=='theory')return invalidBackupSource();
  }
  const q=input.quizPrompt;
  if(type==='theory') {
    // core/quiz sealQuiz(theory) lacks withheld, while the assessment public
    // assertion requires it. Do not claim support for that conflicting mode.
    if(mode!=='learning'||!Theory.safeParse(q).success)return invalidBackupSource();
  } else if(type==='choice') {
    const parsed=(mode==='assessment'?WithheldChoice:Choice).safeParse(q);
    if(!parsed.success||new Set(parsed.data.options.map(o=>o.id)).size!==parsed.data.options.length)return invalidBackupSource();
  } else if(type==='blank') {
    const parsed=(mode==='assessment'?WithheldBlank:Blank).safeParse(q);
    if(!parsed.success)return invalidBackupSource();
    const tokens=parsed.data.template.match(/\{\{([^{}]*)\}\}/g)??[];
    if(tokens.length!==parsed.data.blanks.length||tokens.some(t=>t!=='{{}}'))return invalidBackupSource();
  } else if(!(mode==='assessment'?WithheldShort:Short).safeParse(q).success)return invalidBackupSource();
  const sourceLocalId=input.legacyId??input.id;
  const targetLocalId=input.legacyId??input.targetProblemId;
  return {sourceFileId:'answer.'+sourceLocalId,targetFileId:'answer.'+targetLocalId,
    requiresPreservedLegacyId:mode==='learning'&&type!=='theory'};
}

/** Verify the optional duplicated quiz values against the actual pinned
 * answer.json bytes. Reject malformed legacy answer files, never grade. */
export function verifyReviewQuizAnswer(bytes:Uint8Array,answer:z.infer<typeof QuizAnswer>) {
  let raw:unknown;
  try {raw=JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes));}
  catch{return invalidBackupSource();}
  const parsed=QuizAnswer.safeParse(raw);
  if(!parsed.success||parsed.data.values.length!==answer.values.length||
    parsed.data.values.some((v,i)=>v!==answer.values[i]))return invalidBackupSource();
}
