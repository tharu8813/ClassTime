import { z } from 'zod';
import { ApiError } from '../errors.ts';

const LocalId=z.string().regex(/^[A-Za-z0-9_-]{1,100}$/).refine(id=>!['__proto__','constructor','prototype'].includes(id.toLowerCase()));
const Answers=z.array(z.string().max(500)).min(1).max(20).refine(a=>a.every(v=>v.trim().length>0));
const Choice=z.strictObject({multiple:z.boolean(),shuffle:z.boolean(),options:z.array(z.strictObject({
  id:z.string().regex(/^[A-Za-z0-9_-]{1,40}$/),text:z.string().max(2000),correct:z.boolean(),
})).min(2).max(20)});
const Blank=z.strictObject({template:z.string().max(20000),code:z.boolean(),caseSensitive:z.boolean(),
  blanks:z.array(z.strictObject({answers:Answers})).min(1).max(50)});
const Short=z.strictObject({caseSensitive:z.boolean(),multiline:z.boolean(),answers:Answers});
const Theory=z.strictObject({});
const fail=():never=>{throw new ApiError('invalid_request',{details:[{field:'quizPrompt',issue:'invalid_teacher_quiz'}]});};
const normalized=(v:string,caseSensitive:boolean)=>{
  const plain=v.normalize('NFC').replace(/\s+/g,' ').trim();
  return caseSensitive?plain:plain.toLowerCase();
};
async function digest(id:string,slot:string|number,value:string){
  const data=new TextEncoder().encode('classtime.quiz/1\0'+id+'\0'+slot+'\0'+value);
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256',data))].map(b=>b.toString(16).padStart(2,'0')).join('');
}
async function keys(id:string,slot:number,answers:string[],caseSensitive:boolean){
  return [...new Set(await Promise.all(answers.map(a=>digest(id,slot,normalized(a,caseSensitive)))))];
}

export const isPublicationQuiz=(type:unknown):type is 'choice'|'blank'|'short'|'theory'=>
  typeof type==='string'&&['choice','blank','short','theory'].includes(type);

/** Server-side counterpart of core/quiz.cjs sealQuiz. Accept only complete,
 * normalized teacher prompts; rebuild public fields explicitly. Assessment
 * prompts contain no verification hashes. Private originals are immutable
 * snapshot evidence, not an authorization or a new grading consumer. */
export async function projectPublicationQuiz(problem:Record<string,unknown>){
  const type=problem.problemType,mode=problem.assessmentMode??'learning';
  if(!isPublicationQuiz(type)||!['learning','assessment'].includes(String(mode)))return fail();
  const local=LocalId.safeParse(problem.legacyId??problem.id);
  if(!local.success)return fail();
  const id=local.data,q=problem.quizPrompt,withheld=mode==='assessment';
  let publicPrompt:Record<string,unknown>,privatePrompt:Record<string,unknown>;
  if(type==='choice'){
    const parsed=Choice.safeParse(q);
    if(!parsed.success)return fail();
    const p=parsed.data,correct=p.options.filter(o=>o.correct).map(o=>o.id);
    if(new Set(p.options.map(o=>o.id)).size!==p.options.length||p.options.some(o=>!o.text.trim())||
       !correct.length||(!p.multiple&&correct.length!==1))return fail();
    privatePrompt=p;
    publicPrompt={sealed:true,multiple:p.multiple,shuffle:p.shuffle,options:p.options.map(({id,text})=>({id,text})),
      ...(withheld?{withheld:true}:{key:await digest(id,'choice',[...correct].sort().join('\n'))})};
  }else if(type==='blank'){
    const parsed=Blank.safeParse(q);
    if(!parsed.success)return fail();
    const p=parsed.data,tokens=p.template.match(/\{\{([^{}]*)\}\}/g)??[];
    if(tokens.length!==p.blanks.length||tokens.some(t=>t!=='{{}}'))return fail();
    privatePrompt=p;
    publicPrompt={sealed:true,template:p.template,code:p.code,caseSensitive:p.caseSensitive,
      blanks:withheld?p.blanks.map(()=>({})):await Promise.all(p.blanks.map(async(b,i)=>({keys:await keys(id,i,b.answers,p.caseSensitive)}))),
      ...(withheld?{withheld:true}:{})};
  }else if(type==='short'){
    const parsed=Short.safeParse(q);
    if(!parsed.success)return fail();
    const p=parsed.data;privatePrompt=p;
    publicPrompt={sealed:true,caseSensitive:p.caseSensitive,multiline:p.multiline,
      ...(withheld?{withheld:true}:{keys:await keys(id,0,p.answers,p.caseSensitive)})};
  }else{
    // Current desktop assessment theory seal/assert rules conflict.
    if(withheld||!Theory.safeParse(q??{}).success)return fail();
    privatePrompt={};publicPrompt={sealed:true};
  }
  return {publicPrompt,privatePrompt,localProblemId:id,problemType:type,assessmentMode:mode};
}
