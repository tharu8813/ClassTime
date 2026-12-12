import { describe,expect,it } from 'vitest';
import type { WorkspaceDraft } from '../../../../packages/api-contract/src/index.ts';
import { buildSnapshotManifests } from '../../src/services/publications.ts';
import { verifyReviewBackupPublicationManifests } from '../../src/services/backup-publication-manifest.ts';
import { buildStorageObjectKey } from '../../src/storage/keys.ts';

const id=(n:number)=>'11111111-1111-4111-8111-'+String(n).padStart(12,'0');
const workspaceId=id(1),snapshotId=id(2),lessonId=id(3),problemId=id(4);
const options=[{id:'a',text:'A',correct:true},{id:'b',text:'B',correct:false}];
const choice={multiple:false,shuffle:false,options};
const short={caseSensitive:false,multiline:false,answers:['  HELLO   World  ']};
const blank={template:'{{}}',code:false,caseSensitive:false,blanks:[{answers:['hello world']}]};
const choiceHash='2b84a047b637189c54a7292913dafa00026719c3ff41366dec86e37aa0d5e3d3';
const shortHash='f8c63a69290d9bf20e87df9c8beccecb5e05e1be2a3efe8ed07efb1034f50616';
const decode=(bytes:Uint8Array)=>JSON.parse(new TextDecoder().decode(bytes));
function draft(type:string,prompt:unknown,mode='learning'){
  return {workspace:{id:workspaceId,title:'Synthetic',description:'',settings:{},sourceSchemaVersion:3,draftRevision:1},
    lessons:[{id:lessonId}],problems:[{id:problemId,lessonId,legacyId:'local-quiz',problemType:type,
      gradingVersion:1,assessmentMode:mode,quizPrompt:prompt,aiHelp:true,aiTutorGuidance:'Synthetic guidance'}],
    projectNodes:[],libraries:[],tests:[],privateMaterials:[],problemLibraries:[]} as unknown as WorkspaceDraft;
}
async function capture(built:Awaited<ReturnType<typeof buildSnapshotManifests>>,mutate?:(pub:Record<string,any>,priv:Record<string,any>)=>void){
  const pub=decode(built.studentBytes),priv=decode(built.privateBytes);
  mutate?.(pub,priv);
  const objects=[],contents=new Map<string,Uint8Array>();
  for(const [i,m] of [pub,priv].entries()){
    const purpose=i===0?'publication_student':'publication_private';
    const bytes=new TextEncoder().encode(JSON.stringify(m));
    const sha256=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(x=>x.toString(16).padStart(2,'0')).join('');
    const objectRequestId=id(10+i),key=buildStorageObjectKey({purpose,workspaceId,snapshotId,objectUuid:objectRequestId});
    objects.push({purpose,key,objectRequestId,sha256,sizeBytes:bytes.byteLength});contents.set(key,bytes);
  }
  const source={status:'ok',format:'classtime.review.backup-closure-source.v1',workspaceId,draftRevision:'1',
    learningSource:{status:'ok',format:'classtime.review.learning-source.v1',workspaceId,draftRevision:'1',records:{
      publication_snapshots:[{id:snapshotId,workspace_id:workspaceId,source_draft_revision:'1',
        sealed_at:'2026-12-01T00:00:00Z',student_manifest_key:objects[0]!.key,student_manifest_sha256:objects[0]!.sha256,
        private_manifest_key:objects[1]!.key,private_manifest_sha256:objects[1]!.sha256}],
      publication_snapshot_problems:[{workspace_id:workspaceId,snapshot_id:snapshotId,problem_id:problemId,grading_version:'1'}]}},
    objects,objectCount:objects.length,totalBytes:objects.reduce((n,o)=>n+o.sizeBytes,0),dependencies:[],dependencyCount:0};
  const bucket={async get(key:string){const bytes=contents.get(key);if(!bytes)return null;
    return {size:bytes.byteLength,body:new Response(new Uint8Array(bytes)).body} as unknown as R2ObjectBody;
  }} as Pick<R2Bucket,'get'>;
  return {source,bucket};
}
describe('server quiz publication security',()=>{
  it('seals learning answers with the existing desktop-compatible local ID digest and retains originals privately',async()=>{
    for(const [type,prompt,expected] of [
      ['choice',choice,{key:choiceHash,options:[{id:'a',text:'A'},{id:'b',text:'B'}]}],
      ['short',short,{keys:[shortHash]}],['blank',blank,{blanks:[{keys:[shortHash]}]}],
      ['theory',{},{}],
    ] as const){
      const input=draft(type,prompt),before=structuredClone(input);
      const built=await buildSnapshotManifests(input,snapshotId);
      expect(input).toEqual(before);
      const pub=decode(built.studentBytes),priv=decode(built.privateBytes);
      expect(pub.problems[0].quizPrompt).toMatchObject({sealed:true,...expected});
      expect(JSON.stringify(pub)).not.toMatch(/"correct":|"answers":|"quizMaterials":/);
      expect(priv.quizMaterials).toEqual([{problemId,problemType:type,localProblemId:'local-quiz',quizPrompt:prompt}]);
      const f=await capture(built);
      expect(await verifyReviewBackupPublicationManifests(f.bucket,workspaceId,f.source)).toMatchObject({publicationManifestCount:2});
    }
  });
  it('withholds plaintext, hashes and AI guidance for assessment quizzes',async()=>{
    for(const [type,prompt] of [['choice',choice],['blank',blank],['short',short]] as const){
      const built=await buildSnapshotManifests(draft(type,prompt,'assessment'),snapshotId);
      const pub=decode(built.studentBytes),priv=decode(built.privateBytes);
      expect(pub.problems[0].quizPrompt).toMatchObject({sealed:true,withheld:true});
      expect(JSON.stringify(pub)).not.toMatch(/"correct":|"answers":|"key":|"keys":|"quizMaterials":|"aiHelp":|"aiTutorGuidance":/);
      expect(priv.quizMaterials[0].quizPrompt).toEqual(prompt);
      const f=await capture(built);
      expect(await verifyReviewBackupPublicationManifests(f.bucket,workspaceId,f.source)).toMatchObject({publicationManifestCount:2});
    }
  });
  it('rejects missing or invalid teacher answers before generating any snapshot',async()=>{
    for(const input of [
      draft('choice',{...choice,options:options.map(o=>({...o,correct:false}))}),
      draft('choice',{...choice,options:[options[0],options[0]]}),
      draft('choice',{sealed:true,key:choiceHash,options}),
      draft('blank',{...blank,template:'{{secret}}'}),
      draft('short',{...short,answers:[' ']}),
      draft('theory',{},'assessment'),draft('console',choice),
    ])await expect(buildSnapshotManifests(input,snapshotId)).rejects.toMatchObject({code:'invalid_request'});
  });
  it('rejects legacy plaintext and contradictory or missing private quiz rows',async()=>{
    const built=await buildSnapshotManifests(draft('choice',choice),snapshotId);
    for(const mutate of [
      (p:Record<string,any>)=>{p.problems[0].quizPrompt=choice;},
      (_p:Record<string,any>,v:Record<string,any>)=>{v.quizMaterials=[];},
      (_p:Record<string,any>,v:Record<string,any>)=>{v.quizMaterials[0].localProblemId='other';},
      (_p:Record<string,any>,v:Record<string,any>)=>{v.quizMaterials[0].quizPrompt={...choice,options:options.map(o=>({...o,correct:!o.correct}))};},
    ]){
      const f=await capture(built,mutate);
      await expect(verifyReviewBackupPublicationManifests(f.bucket,workspaceId,f.source)).rejects.toMatchObject({code:'state_conflict'});
    }
  });
});
