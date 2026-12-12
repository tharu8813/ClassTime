import { describe,expect,it } from 'vitest';
import type { WorkspaceDraft } from '../../../../packages/api-contract/src/index.ts';
import { buildSnapshotManifests } from '../../src/services/publications.ts';
import { auditReviewPublicPublication,readReviewSafePublicPublication } from '../../src/services/publication-read-gate.ts';
import { buildStorageObjectKey } from '../../src/storage/keys.ts';

const id=(n:number)=>'11111111-1111-4111-8111-'+String(n).padStart(12,'0');
const workspaceId=id(1),snapshotId=id(2),lessonId=id(3),problemId=id(4),requestId=id(5);
const encoder=new TextEncoder();
const options=[{id:'a',text:'A',correct:true},{id:'b',text:'B',correct:false}];
const plain={multiple:false,shuffle:false,options};
async function fixture(mode='assessment',type='choice',prompt:unknown=plain){
  const draft={workspace:{id:workspaceId,title:'Synthetic',description:'',settings:{},sourceSchemaVersion:3,draftRevision:1},
    lessons:[{id:lessonId}],problems:[{id:problemId,lessonId,legacyId:null,problemType:type,
      gradingVersion:1,assessmentMode:mode,quizPrompt:prompt}],
    projectNodes:[],libraries:[],tests:[],privateMaterials:[],problemLibraries:[]} as unknown as WorkspaceDraft;
  const built=await buildSnapshotManifests(draft,snapshotId);
  return JSON.parse(new TextDecoder().decode(built.studentBytes)) as Record<string,any>;
}
async function storage(bytes:Uint8Array){
  const sha256=[...new Uint8Array(await crypto.subtle.digest('SHA-256',new Uint8Array(bytes)))].map(b=>b.toString(16).padStart(2,'0')).join('');
  const key=buildStorageObjectKey({purpose:'publication_student',workspaceId,snapshotId,objectUuid:requestId});
  const record={request_id:requestId,object_key:key,workspace_id:workspaceId,size_bytes:bytes.byteLength,sha256};
  const contents=new Map([[key,bytes]]),reads:string[]=[];
  const bucket={async get(k:string){reads.push(k);const value=contents.get(k);if(!value)return null;
    return {size:value.byteLength,body:new Response(new Uint8Array(value)).body} as unknown as R2ObjectBody;
  }} as Pick<R2Bucket,'get'>;
  return {record,bucket,contents,reads};
}
describe('review public publication read gate',()=>{
  it('allows verified safe code, assessment, and unchanged fallback-UUID learning roots',async()=>{
    for(const m of [await fixture(),await fixture('learning'),await fixture('learning','console',null),await fixture('learning','theory',{})]){
      const bytes=encoder.encode(JSON.stringify(m));
      expect(auditReviewPublicPublication(bytes,workspaceId,snapshotId)).toEqual({status:'safe',reason:'ok'});
      const f=await storage(bytes);
      expect(await readReviewSafePublicPublication(f.bucket,f.record)).toEqual(bytes);
      expect(f.reads).toEqual([f.record.object_key]);
    }
  });
  it('rejects intact plaintext or incompatible assessment quiz and nested private fields without returning data',async()=>{
    for(const mutate of [
      (m:Record<string,any>)=>{m.problems[0].quizPrompt=plain;},
      (m:Record<string,any>)=>{m.problems[0].quizPrompt.key='a'.repeat(64);},
      (m:Record<string,any>)=>{m.problems[0].aiTutorGuidance='synthetic secret';},
      (m:Record<string,any>)=>{m.problems[0].quiz=plain;},
      (m:Record<string,any>)=>{m.workspace.settings={quizMaterials:[plain]};},
    ]){
      const m=await fixture();mutate(m);
      const bytes=encoder.encode(JSON.stringify(m));
      expect(auditReviewPublicPublication(bytes,workspaceId,snapshotId)).toMatchObject({status:'unsafe'});
      const f=await storage(bytes);
      await expect(readReviewSafePublicPublication(f.bucket,f.record)).rejects.toMatchObject({code:'not_found'});
    }
  });
  it('fails closed for unsupported formats, scope, missing types or duplicate identities',async()=>{
    for(const mutate of [
      (m:Record<string,any>)=>{m.version=2;},
      (m:Record<string,any>)=>{m.meta.workspaceId=id(99);},
      (m:Record<string,any>)=>{m.meta.snapshotId=id(99);},
      (m:Record<string,any>)=>{delete m.problems[0].problemType;},
      (m:Record<string,any>)=>{m.problems.push(m.problems[0]);},
    ]){
      const m=await fixture();mutate(m);
      const bytes=encoder.encode(JSON.stringify(m));
      expect(auditReviewPublicPublication(bytes,workspaceId,snapshotId)).toMatchObject({status:'unverified'});
      const f=await storage(bytes);
      await expect(readReviewSafePublicPublication(f.bucket,f.record)).rejects.toMatchObject({code:'not_found'});
    }
  });
  it('rejects bad size, key, missing or same-size altered bytes',async()=>{
    const bytes=encoder.encode(JSON.stringify(await fixture())),f=await storage(bytes);
    for(const record of [{...f.record,size_bytes:10_000_001},{...f.record,request_id:id(99)},{...f.record,sha256:null}]){
      await expect(readReviewSafePublicPublication(f.bucket,record)).rejects.toMatchObject({code:'not_found'});
    }
    expect(f.reads).toEqual([]);
    f.contents.set(f.record.object_key,new Uint8Array(bytes.byteLength));
    await expect(readReviewSafePublicPublication(f.bucket,f.record)).rejects.toMatchObject({code:'not_found'});
    f.contents.delete(f.record.object_key);
    await expect(readReviewSafePublicPublication(f.bucket,f.record)).rejects.toMatchObject({code:'not_found'});
  });
});
