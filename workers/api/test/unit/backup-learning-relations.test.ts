import { describe,expect,it } from 'vitest';
import { verifyReviewBackupLearningRelations } from '../../src/services/backup-learning-relations.ts';
import { buildReviewRestoreIdPlan } from '../../src/services/backup-restore-id-plan.ts';

import { prepareReviewStudentManifestRewrites } from '../../src/services/backup-student-rewrite.ts';
import { prepareReviewPublicationManifestRewrites } from '../../src/services/backup-publication-rewrite.ts';
import { verifyReviewBackupPublicationManifests } from '../../src/services/backup-publication-manifest.ts';
import { prepareReviewWorkspaceVersionManifestRewrites } from '../../src/services/backup-workspace-version-rewrite.ts';
import { verifyReviewBackupWorkspaceVersions } from '../../src/services/workspace-version-source.ts';
import { prepareReviewGradingDetailManifestRewrites } from '../../src/services/backup-grading-detail-rewrite.ts';
import { verifyReviewBackupGradingDetails } from '../../src/services/backup-grading-details.ts';
import { prepareReviewArchiveRestorePreflight } from '../../src/services/backup-archive-restore-preflight.ts';
import { createReviewBackupArchive, verifyReviewBackupArchive } from '../../src/services/backup-archive.ts';
import { verifyR2ObjectBytes } from '../../src/services/backup-draft-source.ts';
import { prepareReviewBackupIntegrityBundle } from '../../src/services/backup-integrity-bundle.ts';
import { prepareReviewRestoreStoragePreflight } from '../../src/services/backup-restore-storage-preflight.ts';
import { prepareReviewRestoreTargetPreflight, type ReadReviewRestoreTargetEvidence } from '../../src/services/backup-restore-target-preflight.ts';
import { buildSnapshotManifests } from '../../src/services/publications.ts';
import { buildStorageObjectKey } from '../../src/storage/keys.ts';
import { uuidToOpaqueId } from '../../src/storage/opaque-id.ts';
import type { WorkspaceDraft } from '../../../../packages/api-contract/src/index.ts';

const id=(n:number)=>'11111111-1111-4111-8111-'+String(n).padStart(12,'0');
const ws=id(1),lesson=id(2),problem=id(3),oldSnap=id(4),newSnap=id(5),publication=id(6),
  enrollment=id(7),student=id(8),teacher=id(9),submission=id(10),run=id(11),later=id(12);
function fixture(){
  const scope={workspace_id:ws},cell={...scope,enrollment_id:enrollment,problem_id:problem};
  const old={...cell,snapshot_id:oldSnap},current={...cell,snapshot_id:newSnap};
  const records={
    draft_lessons:[{id:lesson,...scope,deleted_at:null}],
    draft_problems:[{id:problem,...scope,lesson_id:lesson,deleted_at:null,grading_version:'2'}],
    publications:[{id:publication,...scope,snapshot_id:newSnap,status:'published',enrollment_revision:'1'}],
    publication_snapshots:[{id:oldSnap,...scope,version_number:'1',source_draft_revision:'1',created_by:teacher},
      {id:newSnap,...scope,version_number:'2',source_draft_revision:'2',created_by:teacher}],
    publication_snapshot_problems:[{...scope,problem_id:problem,snapshot_id:oldSnap,max_points:10},
      {...scope,problem_id:problem,snapshot_id:newSnap,max_points:20}],
    enrollments:[{id:enrollment,...scope,publication_id:publication,student_id:student}],
    student_progress:[{...current,draft_revision:'9007199254740994'}],
    student_code_versions:[{id:id(13),...old,draft_revision:'9007199254740993'}],
    problem_attempts:[{id:id(14),...old,reported_score:9}],
    submissions:[{id:submission,...old,submission_order:'9007199254740993'},{id:later,...current,submission_order:'9007199254740994'}],
    grading_runs:[{id:run,submission_id:submission,source:'teacher_local',grader_user_id:teacher,outcome:'completed',score:9,passed:true}],
    grading_test_results:[{grading_run_id:run,test_ref:'synthetic',earned_points:9,max_points:10}],
    grades:[{id:'9007199254740993',submission_id:submission,grading_run_id:run as string|null,source:'verified_run',recorded_by:teacher,score:9,passed:true}],
    student_feedback:[{id:id(15),submission_id:submission,author_id:teacher}],
    resubmission_requests:[{id:id(16),submission_id:submission,requested_by:teacher,fulfilled_by:later,closed_at:'2026-12-01T00:00:00Z'}],
    problem_deadlines:[{...scope,publication_id:publication,problem_id:problem,updated_by:teacher}],
    enrollment_problem_visibility:[{...cell,changed_by:teacher}],
    classroom_announcements:[{id:id(17),publication_id:publication,author_id:teacher}],
    workspace_versions:[{id:id(18),...scope,draft_revision:'1',created_by:teacher}],
  };
  return {status:'ok',format:'classtime.review.learning-source.v1',workspaceId:ws,draftRevision:'2',
    draftSource:{status:'ok',format:'classtime.review.draft-source.v1',workspaceId:ws,draftRevision:'2',
      draft:{workspace:{id:ws},lessons:[{id:lesson}],problems:[{id:problem,lessonId:lesson}],
        projectNodes:[],tests:[],privateMaterials:[],problemLibraries:[]}},
    records,recordCount:Object.values(records).reduce((n,rows)=>n+rows.length,0)};
}
describe('review learning relation preflight',()=>{
  it('retains historical snapshots and bigint order without creating account authority',()=>{
    const f=fixture();
    expect(verifyReviewBackupLearningRelations(ws,f)).toMatchObject({
      draftRevision:'2',publicationCount:1,enrollmentCount:1,progressCount:1,submissionCount:2,
      gradingRunCount:1,gradeCount:1,externalAccountReferenceCount:2,recordCount:f.recordCount,
    });
  });
  it('rejects inconsistent foreign keys, history order and grading relationships',()=>{
    for(const mutate of [
      (f:ReturnType<typeof fixture>)=>{f.records.publications[0]!.snapshot_id=id(99);},
      (f:ReturnType<typeof fixture>)=>{f.records.enrollments[0]!.publication_id=id(99);},
      (f:ReturnType<typeof fixture>)=>{f.records.student_progress[0]!.enrollment_id=id(99);},
      (f:ReturnType<typeof fixture>)=>{f.records.student_code_versions[0]!.draft_revision='9007199254740995';},
      (f:ReturnType<typeof fixture>)=>{f.records.problem_attempts[0]!.reported_score=11;},
      (f:ReturnType<typeof fixture>)=>{f.records.submissions[0]!.submission_order=f.records.submissions[1]!.submission_order;},
      (f:ReturnType<typeof fixture>)=>{f.records.grading_runs[0]!.score=11;},
      (f:ReturnType<typeof fixture>)=>{f.records.grading_test_results[0]!.grading_run_id=id(99);},
      (f:ReturnType<typeof fixture>)=>{f.records.grades[0]!.submission_id=later;},
      (f:ReturnType<typeof fixture>)=>{f.records.grades[0]!.score=8;},
      (f:ReturnType<typeof fixture>)=>{f.records.grades[0]!.source='manual';},
      (f:ReturnType<typeof fixture>)=>{f.records.student_feedback[0]!.submission_id=id(99);},
      (f:ReturnType<typeof fixture>)=>{f.records.resubmission_requests[0]!.fulfilled_by=submission;},
      (f:ReturnType<typeof fixture>)=>{f.records.problem_deadlines[0]!.publication_id=id(99);},
      (f:ReturnType<typeof fixture>)=>{f.records.enrollment_problem_visibility[0]!.enrollment_id=id(99);},
      (f:ReturnType<typeof fixture>)=>{f.records.classroom_announcements[0]!.publication_id=id(99);},
      (f:ReturnType<typeof fixture>)=>{f.records.workspace_versions[0]!.draft_revision='3';},
      (f:ReturnType<typeof fixture>)=>{f.records.grades.push(f.records.grades[0]!);},
    ]){
      const f=fixture();mutate(f);
      f.recordCount=Object.values(f.records).reduce((n,rows)=>n+rows.length,0);
      expect(()=>verifyReviewBackupLearningRelations(ws,f)).toThrow();
    }
  });
  it('rejects a wrong record count and unexpected authority relation',()=>{
    const f=fixture();f.recordCount++;
    expect(()=>verifyReviewBackupLearningRelations(ws,f)).toThrow();
    const g=fixture();
    const invalid={...g,records:{...g.records,user_roles:[]}};
    expect(()=>verifyReviewBackupLearningRelations(ws,invalid)).toThrow();
  });
});


describe('review restore identity allocation plan',()=>{
  const closure=()=>{
    const learning=fixture();
    const draft=learning.draftSource.draft;
    const learningSource={...learning,draftSource:{...learning.draftSource,draft:{
      ...draft,projectNodes:[{id:id(20),problemId:problem}],tests:[{id:id(21),problemId:problem}],
      libraries:[{id:id(22)}],
    }}};
    const objects=[
      {key:'workspaces/'+ws+'/student/files/'+id(30),objectRequestId:id(30),purpose:'workspace_file'},
      {key:'published/'+ws+'/'+oldSnap+'/student/'+id(31),objectRequestId:id(31),purpose:'publication_student'},
      {key:'student-progress/'+ws+'/'+enrollment+'/'+problem+'/'+id(32),objectRequestId:id(32),purpose:'student_draft'},
      {key:'submissions/'+ws+'/'+enrollment+'/'+problem+'/'+submission+'/'+id(33),objectRequestId:id(33),purpose:'submission'},
      {key:'grading/'+submission+'/'+run+'/private/'+id(34),objectRequestId:id(34),purpose:'grading'},
      {key:'workspaces/'+ws+'/versions/'+id(35),objectRequestId:id(35),purpose:'workspace_version'},
    ].map(o=>({...o,sha256:'a'.repeat(64),sizeBytes:1}));
    return {status:'ok',format:'classtime.review.backup-closure-source.v1',workspaceId:ws,draftRevision:'2',
      learningSource,objects,objectCount:objects.length,totalBytes:objects.length,dependencyCount:1,
      dependencies:[{parent:objects[1]!.key,child:objects[0]!.key}]};
  };
  const allocator=()=>{let n=1000;return ()=>id(++n);};
  it('allocates typed identities and canonical new keys without changing source or resolving accounts',()=>{
    const source=closure(),before=structuredClone(source);
    const plan=buildReviewRestoreIdPlan(ws,source,allocator());
    expect(source).toEqual(before);
    expect(plan).toMatchObject({sourceWorkspaceId:ws,targetWorkspaceId:id(1001),canRestore:false,unresolvedAccountReferenceCount:2});
    const get=(kind:string,sourceId:string)=>plan.ids.find(x=>x.kind===kind&&x.sourceId===sourceId)!.targetId;
    expect(new Set(plan.ids.map(x=>x.targetId)).size).toBe(plan.ids.length);
    expect(plan.ids.some(x=>x.sourceId===student||x.sourceId===teacher)).toBe(false);
    expect(plan.objects[3]!.targetKey).toBe('submissions/'+plan.targetWorkspaceId+'/'+get('enrollment',enrollment)+'/'+get('problem',problem)+'/'+get('submission',submission)+'/'+get('storageObject',id(33)));
    expect(plan.objects[4]!.targetKey).toBe('grading/'+get('submission',submission)+'/'+get('gradingRun',run)+'/private/'+get('storageObject',id(34)));
    expect(plan.objects[0]!.requiresManifestRewrite).toBe(false);
    expect(plan.objects.slice(1).every(x=>x.requiresManifestRewrite)).toBe(true);
    expect(plan.objects.every(x=>x.sourceOpaqueId!==x.targetOpaqueId)).toBe(true);
    expect(plan.dependencies).toEqual([{parent:plan.objects[1]!.targetKey,child:plan.objects[0]!.targetKey}]);
    expect(plan.submissionInsertOrder.map(x=>x.sourceOrder)).toEqual(['9007199254740993','9007199254740994']);
    expect(plan.gradeInsertOrder).toEqual(['9007199254740993']);
    expect(buildReviewRestoreIdPlan(ws,source,allocator())).toEqual(plan);
  });
  it('rejects source, account and target collisions and unmapped key scopes',()=>{
    for(const allocate of [()=>ws,()=>teacher,()=>id(1000),()=> 'invalid']) {
      expect(()=>buildReviewRestoreIdPlan(ws,closure(),allocate)).toThrow();
    }
    const bad=closure();bad.objects[3]!.key='submissions/'+ws+'/'+enrollment+'/'+problem+'/'+id(99)+'/'+id(33);
    expect(()=>buildReviewRestoreIdPlan(ws,bad,allocator())).toThrow();
    const duplicate=closure();
    duplicate.learningSource.draftSource.draft.projectNodes.push(duplicate.learningSource.draftSource.draft.projectNodes[0]!);
    expect(()=>buildReviewRestoreIdPlan(ws,duplicate,allocator())).toThrow();
  });
});


describe('bounded student manifest rewrite',()=>{
  const hash='ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  const nodeId=id(40),legacyNode=id(41),starterBlob=id(42),studentBlob=id(43);
  type QuizFixture={type:string;prompt:unknown;legacyId:string|null;mode:'learning'|'assessment';values:string[];rawAnswer?:string;teacherPrompt?:unknown};
  type IdeFixture={language:'java'|'csharp';projectName?:string;enabled?:boolean;readOnly?:boolean};
  async function rewriteFixture(mutate:(m:Record<string,unknown>)=>void=()=>{}, allowStructure=false,quiz?:QuizFixture,ide?:IdeFixture,extras=false,mutatePublication?:(pub:Record<string,any>,priv:Record<string,any>)=>void) {
    const f=fixture(),scope={workspaceId:ws,enrollmentId:enrollment,problemId:problem};
    const contents=new Map<string,Uint8Array>();
    const objects:Array<{key:string;objectRequestId:string;purpose:Parameters<typeof buildStorageObjectKey>[0]['purpose'];sha256:string;sizeBytes:number}>=[];
    const dependencies:Array<{parent:string;child:string}>=[];
    async function add(purpose:Parameters<typeof buildStorageObjectKey>[0]['purpose'],n:number,bytes:Uint8Array,extra:Record<string,string>={}) {
      const objectRequestId=id(n),key=buildStorageObjectKey({...scope,...extra,purpose,objectUuid:objectRequestId});
      const sha256=[...new Uint8Array(await crypto.subtle.digest('SHA-256',new Uint8Array(bytes)))].map(x=>x.toString(16).padStart(2,'0')).join('');
      const o={key,objectRequestId,purpose,sha256,sizeBytes:bytes.byteLength};
      objects.push(o);contents.set(key,bytes);return o;
    }
    const starter=quiz?null:await add('workspace_file',42,new TextEncoder().encode('abc'));
    const leaf=await add('student_draft',43,new TextEncoder().encode(quiz?(quiz.rawAnswer??JSON.stringify({values:quiz.values})):'abc'));
    const nodes=quiz?[]:[
      {id:nodeId,problemId:problem,nodeType:'file',path:ide?.language==='csharp'?'Main.cs':'Main.java',legacyId:null,objectRequestId:starterBlob,sha256:hash,sizeBytes:3,allowStudentRename:allowStructure},
      {id:legacyNode,problemId:problem,nodeType:'file',path:ide?.language==='csharp'?'Helper.cs':'Helper.java',legacyId:'local-helper',objectRequestId:starterBlob,sha256:hash,sizeBytes:3,allowStudentDelete:allowStructure,readOnly:ide?.readOnly===true},
    ];
    const lib=extras?await add('library',44,new TextEncoder().encode('abc')):null;
    const answer=extras?await add('private_material',45,new TextEncoder().encode('abc')):null;
    const hidden=extras?await add('test',46,new TextEncoder().encode('abc')):null;
    const libraries=lib?[{id:id(47),legacyId:'local-library',name:'helper.jar',purpose:'classpath',
      objectRequestId:lib.objectRequestId,sha256:hash,sizeBytes:3}]:[];
    const tests=hidden?[{id:id(48),legacyId:'local-hidden',problemId:problem,visibility:'hidden',officialOnly:true,
      objectRequestId:hidden.objectRequestId,sha256:hash,sizeBytes:3},
      {id:id(49),legacyId:'local-public',problemId:problem,visibility:'public',officialOnly:false,
        config:{id:'local-public',expected:'abc'}}]:[];
    const privateMaterials=answer?[{problemId:problem,teacherNotes:'synthetic private',answerObjectRequestId:answer.objectRequestId,
      answerSha256:hash,gradingSettings:{referenceCode:{[nodeId]:'abc','local-helper':'def'}}}]:[];
    const problemLibraries=lib?[{problemId:problem,libraryId:id(47)}]:[];
    const snapshots=[];
    for(const [i,s] of f.records.publication_snapshots.entries()) {
      const draft={workspace:{id:ws,title:'Synthetic',description:'',settings:{},sourceSchemaVersion:3,draftRevision:i+1},
        lessons:[{id:lesson}],problems:[{id:problem,lessonId:lesson,gradingVersion:2,assessmentMode:'learning',problemType:'console',allowStudentCreateFile:allowStructure,allowStudentCreateFolder:allowStructure,projectSettings:{projectFolders:[]}}],
        projectNodes:nodes,libraries,tests,privateMaterials,problemLibraries} as unknown as WorkspaceDraft;
      if(ide){
        Object.assign(draft.lessons[0]!,{settings:{language:ide.language}});
        Object.assign(draft.problems[0]!,{title:'Synthetic Project',projectSettings:{projectFolders:[],
          externalIde:{enabled:ide.enabled!==false,projectName:ide.projectName??''}}});
      }
      if(quiz?.teacherPrompt!==undefined)Object.assign(draft.problems[0]!,{problemType:quiz.type,
        legacyId:quiz.legacyId,assessmentMode:quiz.mode,quizPrompt:quiz.teacherPrompt});
      const built=await buildSnapshotManifests(draft,s.id);
      // Historical fixtures deliberately model pre-security public bytes.
      // Never bypass the new producer to create real unsafe publications.
      let studentBytes=built.studentBytes,privateBytes=built.privateBytes;
      if(quiz&&quiz.teacherPrompt===undefined){
        const historical=JSON.parse(new TextDecoder().decode(studentBytes));
        Object.assign(historical.problems[0],{problemType:quiz.type,legacyId:quiz.legacyId,
          assessmentMode:quiz.mode,quizPrompt:quiz.prompt});
        studentBytes=new TextEncoder().encode(JSON.stringify(historical));
      }
      if(mutatePublication){
        const pub=JSON.parse(new TextDecoder().decode(studentBytes)),priv=JSON.parse(new TextDecoder().decode(privateBytes));
        mutatePublication(pub,priv);
        studentBytes=new TextEncoder().encode(JSON.stringify(pub));privateBytes=new TextEncoder().encode(JSON.stringify(priv));
      }
      const a=await add('publication_student',50+i*2,studentBytes,{snapshotId:s.id});
      const b=await add('publication_private',51+i*2,privateBytes,{snapshotId:s.id});
      if(starter)dependencies.push({parent:a.key,child:starter.key});
      if(lib)dependencies.push({parent:a.key,child:lib.key});
      if(answer)dependencies.push({parent:b.key,child:answer.key});
      if(hidden)dependencies.push({parent:b.key,child:hidden.key});
      snapshots.push({...s,student_manifest_key:a.key,student_manifest_sha256:a.sha256,
        private_manifest_key:b.key,private_manifest_sha256:b.sha256,sealed_at:'2026-12-01T00:00:00Z'});
    }
    const m={format:'classtime.manifest',version:1,kind:'submission',...scope,snapshotId:oldSnap,
      gradingVersion:1,createdAt:'2026-12-01T00:00:00Z',
      files:nodes.map(n=>({fileId:n.legacyId??n.id,path:n.path,origin:'starter',objectId:uuidToOpaqueId(studentBlob),
        sha256:hash,sizeBytes:3,encoding:'utf-8'})),
      sourceEdits:{},studentProject:{files:[],folders:[]},externalProject:null,quizAnswer:null};
    if(quiz)Object.assign(m,{files:[{fileId:'answer.'+(quiz.legacyId??problem),path:'answer.json',origin:'starter',
      objectId:uuidToOpaqueId(studentBlob),sha256:leaf.sha256,sizeBytes:leaf.sizeBytes,encoding:'utf-8'}],quizAnswer:{values:quiz.values}});
    if(ide){
      const prefix=ide.language==='java'?'src':ide.projectName||'Synthetic_Project';
      const extras=ide.language==='java'?['.project','.classpath','src/Extra.java']:
        [prefix+'.sln',prefix+'/'+prefix+'.csproj',prefix+'/Form1.Designer.cs',prefix+'/Form1.resx'];
      Object.assign(m,{externalProject:{files:extras.map(path=>({path,content:'abc'})),
        missing:[prefix+(ide.language==='csharp'?'/Helper.cs':'/Helper.java')],skipped:[{path:'image.png',reason:'제출 대상이 아닌 파일 형식'}],
        syncedAt:'2026-12-01T00:00:00Z'},
        files:[...m.files,...extras.map(path=>({fileId:'project:'+path,path,origin:'external',
          objectId:uuidToOpaqueId(studentBlob),sha256:hash,sizeBytes:3,encoding:'utf-8'}))]});
    }
    mutate(m);
    const root=await add('submission',60,new TextEncoder().encode(JSON.stringify(m)),{submissionId:submission});
    const draftRoot=await add('student_draft',61,new TextEncoder().encode(JSON.stringify({...m,kind:'student_draft'})));
    dependencies.push({parent:root.key,child:leaf.key},{parent:draftRoot.key,child:leaf.key});
    const records={...f.records,publication_snapshots:snapshots,
      publication_snapshot_problems:f.records.publication_snapshot_problems.map(x=>({...x,grading_version:'2'})),
      student_progress:[{...f.records.student_progress[0]!,snapshot_id:oldSnap,draft_object_key:draftRoot.key,
        draft_sha256:draftRoot.sha256,draft_size_bytes:String(draftRoot.sizeBytes)}],
      student_code_versions:[{...f.records.student_code_versions[0]!,object_key:draftRoot.key}],
      submissions:[{...f.records.submissions[0]!,manifest_object_key:root.key,manifest_sha256:root.sha256,size_bytes:String(root.sizeBytes)}],
      resubmission_requests:[],workspace_versions:[]};
    const learningSource={...f,records,recordCount:Object.values(records).reduce((n,rows)=>n+rows.length,0),
      draftSource:{...f.draftSource,draft:{...f.draftSource.draft,projectNodes:nodes,libraries,tests,privateMaterials,problemLibraries}}};
    const raw={status:'ok',format:'classtime.review.backup-closure-source.v1',workspaceId:ws,draftRevision:'2',
      learningSource,objects,objectCount:objects.length,totalBytes:objects.reduce((n,o)=>n+o.sizeBytes,0),
      dependencies,dependencyCount:dependencies.length};
    const reads:string[]=[];
    const bucket={async get(key:string){reads.push(key);const bytes=contents.get(key);if(!bytes)return null;
      return {size:bytes.byteLength,body:new Response(new Uint8Array(bytes)).body} as unknown as R2ObjectBody;
    }} as Pick<R2Bucket,'get'>;
    return {raw,bucket,contents,reads,root,draftRoot,leaf};
  }
  it('rewrites both roots, preserves legacy file IDs and shared raw file hash, rehashes new bytes',async()=>{
    const f=await rewriteFixture(),before=structuredClone(f.raw);
    let next=1000;
    const out=await prepareReviewStudentManifestRewrites(f.bucket,ws,f.raw,()=>id(++next));
    expect(f.raw).toEqual(before);
    expect(out.canRestore).toBe(false);
    expect(out.rewritten).toHaveLength(2);
    const mapped=(kind:string,sourceId:string)=>out.plan.ids.find(x=>x.kind===kind&&x.sourceId===sourceId)!.targetId;
    const child=out.plan.objects.find(x=>x.sourceKey===f.leaf.key)!;
    for(const rewrite of out.rewritten) {
      const parsed=JSON.parse(new TextDecoder().decode(rewrite.bytes));
      expect(parsed).toMatchObject({workspaceId:out.plan.targetWorkspaceId,enrollmentId:mapped('enrollment',enrollment),
        problemId:mapped('problem',problem),snapshotId:mapped('snapshot',oldSnap),
        files:[{fileId:mapped('projectNode',nodeId),objectId:child.targetOpaqueId,sha256:hash},
          {fileId:'local-helper',objectId:child.targetOpaqueId,sha256:hash}]});
      expect(rewrite.sizeBytes).toBe(rewrite.bytes.byteLength);
      expect(rewrite.sha256).toBe([...new Uint8Array(await crypto.subtle.digest('SHA-256',new Uint8Array(rewrite.bytes)))].map(x=>x.toString(16).padStart(2,'0')).join(''));
      expect(rewrite.sha256).not.toBe(out.plan.objects.find(x=>x.sourceKey===rewrite.sourceKey)!.sourceSha256);
    }
    expect(out.unchangedStudentFiles).toEqual([{sourceKey:f.leaf.key,targetKey:child.targetKey,sha256:hash,sizeBytes:3}]);
    expect(f.reads).toHaveLength(f.raw.objectCount*2);
  });
  it('fails closed for unverified local IDs, edits, unsafe paths and unsupported nested state',async()=>{
    for(const mutate of [
      (m:Record<string,unknown>)=>{(m.files as Array<Record<string,unknown>>)[0]!.fileId='unknown';},
      (m:Record<string,unknown>)=>{(m.files as Array<Record<string,unknown>>)[0]!.path='../Main.java';},
      (m:Record<string,unknown>)=>{m.sourceEdits={x:{deleted:true}};},
      (m:Record<string,unknown>)=>{m.quizAnswer={values:['x']};},
      (m:Record<string,unknown>)=>{m.externalProject={path:'local'};},
      (m:Record<string,unknown>)=>{m.unrecognized={objectId:'x'};},
    ]){
      const f=await rewriteFixture(mutate);
      await expect(prepareReviewStudentManifestRewrites(f.bucket,ws,f.raw)).rejects.toMatchObject({code:'state_conflict'});
    }
    const corrupt=await rewriteFixture();corrupt.contents.set(corrupt.leaf.key,new TextEncoder().encode('abd'));
    await expect(prepareReviewStudentManifestRewrites(corrupt.bucket,ws,corrupt.raw)).rejects.toMatchObject({code:'state_conflict'});
  });
  const addedId='student-'+id(70);
  const structural=(m:Record<string,unknown>)=>{
    const files=m.files as Array<Record<string,unknown>>;
    m.sourceEdits={[nodeId]:'Renamed.java','local-helper':null};
    m.studentProject={folders:['src','src/pkg'],files:[{id:addedId,path:'src/pkg/New.java',content:'',readOnly:false,allowStudentRename:true,allowStudentDelete:true}]};
    m.files=[{...files[0],path:'Renamed.java'},{...files[1],fileId:addedId,path:'src/pkg/New.java',origin:'student'}];
  };
  it('rewrites permitted rename/delete/add operations and preserves local student IDs',async()=>{
    const f=await rewriteFixture(structural,true);
    const out=await prepareReviewStudentManifestRewrites(f.bucket,ws,f.raw);
    const target=out.plan.ids.find(x=>x.kind==='projectNode'&&x.sourceId===nodeId)!.targetId;
    for(const rewrite of out.rewritten){
      const m=JSON.parse(new TextDecoder().decode(rewrite.bytes));
      expect(m.sourceEdits).toEqual({[target]:'Renamed.java','local-helper':null});
      expect(m.studentProject).toEqual({folders:['src','src/pkg'],files:[{id:addedId,path:'src/pkg/New.java',content:'',readOnly:false,allowStudentRename:true,allowStudentDelete:true}]});
      expect(m.files).toMatchObject([{fileId:target,path:'Renamed.java',origin:'starter'},{fileId:addedId,path:'src/pkg/New.java',origin:'student'}]);
    }
  });
  it('rejects unauthorized edits, missing folders, path collisions and inconsistent metadata',async()=>{
    const denied=await rewriteFixture(structural,false);
    await expect(prepareReviewStudentManifestRewrites(denied.bucket,ws,denied.raw)).rejects.toMatchObject({code:'state_conflict'});
    for(const mutate of [
      (m:Record<string,unknown>)=>{m.sourceEdits={[nodeId]:'src/Renamed.java','local-helper':null};},
      (m:Record<string,unknown>)=>{(m.studentProject as {folders:string[]}).folders=['src/pkg'];},
      (m:Record<string,unknown>)=>{(m.studentProject as {folders:string[]}).folders=['src','SRC'];},
      (m:Record<string,unknown>)=>{(m.studentProject as {folders:string[]}).folders=['Renamed.java'];},
      (m:Record<string,unknown>)=>{(m.files as Array<Record<string,unknown>>)[1]!.origin='starter';},
      (m:Record<string,unknown>)=>{(m.files as Array<Record<string,unknown>>)[1]!.path='src/pkg/Other.java';},
      (m:Record<string,unknown>)=>{(m.studentProject as {files:Array<Record<string,unknown>>}).files[0]!.content='unexpected inline content';},
    ]){
      const f=await rewriteFixture(m=>{structural(m);mutate(m);},true);
      await expect(prepareReviewStudentManifestRewrites(f.bucket,ws,f.raw)).rejects.toMatchObject({code:'state_conflict'});
    }
  });
  const quizOptions=[{id:'a',text:'A'},{id:'b',text:'B'}];
  const learningQuiz:QuizFixture={type:'choice',legacyId:'local-quiz',mode:'learning',values:['b'],
    prompt:{sealed:true,multiple:false,shuffle:false,options:quizOptions,key:hash}};
  it('preserves sealed learning quiz local identity and wrong or incomplete answer values without grading',async()=>{
    for(const q of [learningQuiz,{...learningQuiz,type:'blank',values:['','other'],prompt:{sealed:true,template:'{{}} / {{}}',code:false,caseSensitive:false,blanks:[{keys:[hash]},{keys:[hash]}]}},
      {...learningQuiz,type:'short',values:[],prompt:{sealed:true,caseSensitive:false,multiline:false,keys:[hash]}}]){
      const f=await rewriteFixture(()=>{},false,q);
      const out=await prepareReviewStudentManifestRewrites(f.bucket,ws,f.raw);
      expect(out.rewritten).toHaveLength(2);
      const child=out.plan.objects.find(x=>x.sourceKey===f.leaf.key)!;
      for(const rewrite of out.rewritten){
        const m=JSON.parse(new TextDecoder().decode(rewrite.bytes));
        expect(m).toMatchObject({quizAnswer:{values:q.values},files:[{fileId:'answer.local-quiz',path:'answer.json',objectId:child.targetOpaqueId,sha256:f.leaf.sha256}]});
      }
      expect(out.unchangedStudentFiles).toEqual([{sourceKey:f.leaf.key,targetKey:child.targetKey,sha256:f.leaf.sha256,sizeBytes:f.leaf.sizeBytes}]);
      expect(f.reads).toHaveLength(f.raw.objectCount*2+1);
    }
  });
  it('remaps fallback problem identity only for theory and withheld assessment quiz',async()=>{
    for(const q of [{...learningQuiz,legacyId:null,type:'theory',values:['read'],prompt:{sealed:true}},
      {...learningQuiz,legacyId:null,mode:'assessment' as const,prompt:{sealed:true,withheld:true,multiple:false,shuffle:false,options:quizOptions}}]){
      const f=await rewriteFixture(()=>{},false,q);
      const out=await prepareReviewStudentManifestRewrites(f.bucket,ws,f.raw);
      const target=out.plan.ids.find(x=>x.kind==='problem'&&x.sourceId===problem)!.targetId;
      for(const rewrite of out.rewritten){
        const m=JSON.parse(new TextDecoder().decode(rewrite.bytes));
        expect(m.files[0].fileId).toBe('answer.'+target);
        expect(m.quizAnswer.values).toEqual(q.values);
      }
    }
  });
  it('blocks plaintext answers, incompatible seals, missing local salt and contradictory answer bytes',async()=>{
    for(const q of [
      {...learningQuiz,legacyId:null},
      {...learningQuiz,prompt:{multiple:false,shuffle:false,options:[{id:'a',text:'A',correct:true},{id:'b',text:'B',correct:false}]}},
      {...learningQuiz,mode:'assessment' as const},
      {...learningQuiz,prompt:{sealed:true,withheld:true,multiple:false,shuffle:false,options:quizOptions}},
      {...learningQuiz,rawAnswer:'{"values":["a"]}'},
      {...learningQuiz,rawAnswer:'not-json'},
      {...learningQuiz,rawAnswer:'{"values":["b"],"unknown":true}'},
      {...learningQuiz,prompt:{...learningQuiz.prompt as object,options:[quizOptions[0],quizOptions[0]]}},
    ]){
      const f=await rewriteFixture(()=>{},false,q);
      await expect(prepareReviewStudentManifestRewrites(f.bucket,ws,f.raw)).rejects.toMatchObject({code:'state_conflict'});
    }
    for(const mutate of [
      (m:Record<string,unknown>)=>{(m.files as Array<Record<string,unknown>>)[0]!.fileId='answer.other';},
      (m:Record<string,unknown>)=>{(m.files as Array<Record<string,unknown>>)[0]!.path='other.json';},
      (m:Record<string,unknown>)=>{m.quizAnswer=null;},
      (m:Record<string,unknown>)=>{m.sourceEdits={x:null};},
    ]){
      const f=await rewriteFixture(mutate,false,learningQuiz);
      await expect(prepareReviewStudentManifestRewrites(f.bucket,ws,f.raw)).rejects.toMatchObject({code:'state_conflict'});
    }
  });
  it('rewrites Eclipse and Visual Studio projects with exact inline content and path-derived IDs',async()=>{
    for(const ide of [{language:'java'},{language:'csharp',projectName:'FormsApp'},{language:'csharp'}] as IdeFixture[]){
      const f=await rewriteFixture(()=>{},false,undefined,ide),before=structuredClone(f.raw);
      const out=await prepareReviewStudentManifestRewrites(f.bucket,ws,f.raw);
      expect(f.raw).toEqual(before);
      expect(out.rewritten).toHaveLength(2);
      const target=out.plan.ids.find(x=>x.kind==='projectNode'&&x.sourceId===nodeId)!.targetId;
      const child=out.plan.objects.find(x=>x.sourceKey===f.leaf.key)!;
      for(const rewrite of out.rewritten){
        const m=JSON.parse(new TextDecoder().decode(rewrite.bytes));
        expect(m.files[0].fileId).toBe(target);
        expect(m.files[1].fileId).toBe('local-helper');
        expect(m.externalProject.missing).toEqual([(ide.language==='java'?'src':ide.projectName||'Synthetic_Project')+(ide.language==='csharp'?'/Helper.cs':'/Helper.java')]);
        expect(m.externalProject.skipped).toEqual([{path:'image.png',reason:'제출 대상이 아닌 파일 형식'}]);
        expect(m.files.slice(2)).toEqual(m.externalProject.files.map((x:{path:string})=>({
          fileId:'project:'+x.path,path:x.path,origin:'external',objectId:child.targetOpaqueId,
          sha256:hash,sizeBytes:3,encoding:'utf-8'})));
        expect(m.externalProject.files.every((x:{content:string})=>x.content==='abc')).toBe(true);
        expect(rewrite.sha256).not.toBe(out.plan.objects.find(o=>o.sourceKey===rewrite.sourceKey)!.sourceSha256);
      }
      expect(out.unchangedStudentFiles).toEqual([{sourceKey:f.leaf.key,targetKey:child.targetKey,sha256:hash,sizeBytes:3}]);
    }
  });
  it('rejects external project on disabled policy, conflicting paths, inconsistent inline bytes and mixed edits',async()=>{
    const disabled=await rewriteFixture(()=>{},false,undefined,{language:'java',enabled:false});
    await expect(prepareReviewStudentManifestRewrites(disabled.bucket,ws,disabled.raw)).rejects.toMatchObject({code:'state_conflict'});
    const protectedFile=await rewriteFixture(()=>{},false,undefined,{language:'java',readOnly:true});
    await expect(prepareReviewStudentManifestRewrites(protectedFile.bucket,ws,protectedFile.raw)).rejects.toMatchObject({code:'state_conflict'});
    const ext=(m:Record<string,unknown>)=>m.externalProject as {files:{path:string;content:string}[];missing:string[];skipped:unknown[]};
    const rename=(m:Record<string,unknown>,path:string)=>{
      ext(m).files[0]!.path=path;
      Object.assign((m.files as Record<string,unknown>[])[2]!,{fileId:'project:'+path,path});
    };
    for(const mutate of [
      (m:Record<string,unknown>)=>{ext(m).files[0]!.content='abd';},
      (m:Record<string,unknown>)=>{rename(m,'../Main.java');},
      (m:Record<string,unknown>)=>{rename(m,'src/Main.java');},
      (m:Record<string,unknown>)=>{rename(m,'src/helper.java');},
      (m:Record<string,unknown>)=>{rename(m,'bin/Extra.java');},
      (m:Record<string,unknown>)=>{rename(m,'src/CON.java');},
      (m:Record<string,unknown>)=>{rename(m,'src/Extra.exe');},
      (m:Record<string,unknown>)=>{ext(m).missing=['src/Unknown.java'];},
      (m:Record<string,unknown>)=>{ext(m).missing=['src/Helper.java','src/Helper.java'];},
      (m:Record<string,unknown>)=>{ext(m).skipped=[{path:'C:/private.txt',reason:'링크'}];},
      (m:Record<string,unknown>)=>{m.sourceEdits={[nodeId]:null};},
      (m:Record<string,unknown>)=>{(m.files as Record<string,unknown>[])[2]!.fileId='project:other.java';},
      (m:Record<string,unknown>)=>{(m.files as Record<string,unknown>[])[2]!.origin='student';},
      (m:Record<string,unknown>)=>{(m.files as Record<string,unknown>[]).pop();},
    ]){
      const f=await rewriteFixture(mutate,false,undefined,{language:'java'});
      await expect(prepareReviewStudentManifestRewrites(f.bucket,ws,f.raw)).rejects.toMatchObject({code:'state_conflict'});
    }
  });
  it('rewrites paired public/private publications and student roots using one plan, and validates the new publication closure',async()=>{
    const f=await rewriteFixture(()=>{},false,undefined,undefined,true),before=structuredClone(f.raw);
    let next=1000;
    const out=await prepareReviewPublicationManifestRewrites(f.bucket,ws,f.raw,()=>id(++next));
    expect(f.raw).toEqual(before);
    expect(out.publicationRewrites).toHaveLength(4);
    expect(out.rewritten).toHaveLength(2);
    expect(out.canRestore).toBe(false);
    const mapped=(kind:string,sourceId:string)=>out.plan.ids.find(x=>x.kind===kind&&x.sourceId===sourceId)!.targetId;
    const mappedObject=(sourceId:string)=>out.plan.objects.find(x=>x.sourceObjectId===sourceId)!;
    const pub=out.publicationRewrites.find(x=>x.kind==='publication_student'&&x.snapshotId===mapped('snapshot',oldSnap))!;
    const priv=out.publicationRewrites.find(x=>x.kind==='publication_private'&&x.snapshotId===pub.snapshotId)!;
    const p=JSON.parse(new TextDecoder().decode(pub.bytes)),v=JSON.parse(new TextDecoder().decode(priv.bytes));
    expect(p).toMatchObject({meta:{workspaceId:out.plan.targetWorkspaceId,snapshotId:pub.snapshotId},
      workspace:{id:out.plan.targetWorkspaceId},lessons:[{id:mapped('lesson',lesson)}],
      problems:[{id:mapped('problem',problem),lessonId:mapped('lesson',lesson)}],
      projectNodes:[{id:mapped('projectNode',nodeId),objectId:mappedObject(starterBlob).targetOpaqueId},
        {id:mapped('projectNode',legacyNode),legacyId:'local-helper'}],
      libraries:[{id:mapped('library',id(47)),objectId:mappedObject(id(44)).targetOpaqueId}],
      tests:[{id:mapped('test',id(49)),config:{id:'local-public',expected:'abc'}}],
      problemLibraries:[{problemId:mapped('problem',problem),libraryId:mapped('library',id(47))}]});
    expect(v).toMatchObject({privateMaterials:[{problemId:mapped('problem',problem),
      answerObjectRequestId:mappedObject(id(45)).targetObjectId,answerSha256:hash,
      gradingSettings:{referenceCode:{[mapped('projectNode',nodeId)]:'abc','local-helper':'def'}}}],
      hiddenTests:[{id:mapped('test',id(48)),objectRequestId:mappedObject(id(46)).targetObjectId}]});
    expect(p).not.toHaveProperty('privateMaterials');expect(p).not.toHaveProperty('hiddenTests');
    for(const rewrite of out.rewritten){
      const m=JSON.parse(new TextDecoder().decode(rewrite.bytes));
      expect(m).toMatchObject({workspaceId:p.workspace.id,snapshotId:p.meta.snapshotId,problemId:p.problems[0].id,
        files:[{fileId:p.projectNodes[0].id},{fileId:'local-helper'}]});
    }
    // Verify only the rewritten publication closure in memory, not a live
    // restore or the unimplemented full relational target.
    const rewritten=new Map(out.publicationRewrites.map(x=>[x.sourceKey,x]));
    const contents=new Map<string,Uint8Array>();
    const objects=out.plan.objects.filter(o=>['publication_student','publication_private','workspace_file','library','private_material','test'].includes(o.purpose)).map(o=>{
      const x=rewritten.get(o.sourceKey);
      contents.set(o.targetKey,x?.bytes??f.contents.get(o.sourceKey)!);
      return {key:o.targetKey,objectRequestId:o.targetObjectId,purpose:o.purpose,sha256:x?.sha256??o.sourceSha256,sizeBytes:x?.sizeBytes??o.sourceSizeBytes};
    });
    const keys=new Set(objects.map(o=>o.key));
    const dependencies=out.plan.dependencies.filter(e=>keys.has(e.parent)&&keys.has(e.child));
    const records={
      publication_snapshots:f.raw.learningSource.records.publication_snapshots.map(s=>{
        const a=rewritten.get(s.student_manifest_key)!,b=rewritten.get(s.private_manifest_key)!;
        return {...s,id:a.snapshotId,workspace_id:out.plan.targetWorkspaceId,
          student_manifest_key:a.targetKey,student_manifest_sha256:a.sha256,private_manifest_key:b.targetKey,private_manifest_sha256:b.sha256};
      }),
      publication_snapshot_problems:f.raw.learningSource.records.publication_snapshot_problems.map(r=>({...r,
        workspace_id:out.plan.targetWorkspaceId,snapshot_id:mapped('snapshot',r.snapshot_id),problem_id:mapped('problem',r.problem_id)})),
    };
    const target={...f.raw,workspaceId:out.plan.targetWorkspaceId,learningSource:{
      status:'ok',format:'classtime.review.learning-source.v1',workspaceId:out.plan.targetWorkspaceId,draftRevision:'2',records},
      objects,objectCount:objects.length,totalBytes:objects.reduce((n,o)=>n+o.sizeBytes,0),
      dependencies,dependencyCount:dependencies.length};
    const bucket={async get(k:string){const bytes=contents.get(k);return bytes?
      {size:bytes.byteLength,body:new Response(new Uint8Array(bytes)).body} as unknown as R2ObjectBody:null;}} as Pick<R2Bucket,'get'>;
    // Each snapshot has two starter-file references (one shared blob), one library,
    // one private answer and one hidden test: five references, four unique edges.
    expect(dependencies).toHaveLength(8);
    expect(await verifyReviewBackupPublicationManifests(bucket,out.plan.targetWorkspaceId,target)).toMatchObject({publicationManifestCount:4,publicationFileReferenceCount:10});
    expect(f.reads).toHaveLength(f.raw.objectCount*2);
  });
  async function versionFixture(mutate:(m:Record<string,any>)=>void=()=>{}) {
    const f=await rewriteFixture(()=>{},false,undefined,undefined,true);
    const original=f.raw.learningSource.draftSource.draft;
    const objects=f.raw.objects.filter(o=>['workspace_file','library','private_material','test'].includes(o.purpose));
    const m={format:'classtime.review.workspace-version.v1',workspaceId:ws,draftRevision:'1',
      source:{status:'ok',format:'classtime.review.draft-source.v1',workspaceId:ws,draftRevision:'1',
        draft:{...original,workspace:{id:ws,title:'Historical',draftRevision:'1',organizationId:null,localWorkspaceId:'local-workspace'},
          problems:[{id:problem,lessonId:lesson,gradingVersion:'9007199254740993'}],
          tests:original.tests.filter(t=>t.visibility==='hidden')},
        objects,objectCount:objects.length,totalBytes:objects.reduce((n,o)=>n+o.sizeBytes,0)}};
    mutate(m);
    const bytes=new TextEncoder().encode(JSON.stringify(m)),objectRequestId=id(62);
    const sha256=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(x=>x.toString(16).padStart(2,'0')).join('');
    const root={key:buildStorageObjectKey({purpose:'workspace_version',workspaceId:ws,objectUuid:objectRequestId}),
      objectRequestId,purpose:'workspace_version' as const,sha256,sizeBytes:bytes.byteLength};
    f.contents.set(root.key,bytes);
    const dependencies=[...f.raw.dependencies,...objects.map(o=>({parent:root.key,child:o.key}))];
    const records={...f.raw.learningSource.records,workspace_versions:[{id:id(18),workspace_id:ws,draft_revision:'1',created_by:teacher,object_key:root.key}]};
    const raw={...f.raw,objects:[...f.raw.objects,root],objectCount:f.raw.objectCount+1,totalBytes:f.raw.totalBytes+root.sizeBytes,
      dependencies,dependencyCount:dependencies.length,learningSource:{...f.raw.learningSource,records,recordCount:f.raw.learningSource.recordCount+1}};
    return {...f,raw,versionRoot:root};
  }
  it('rewrites private historical versions with the same plan and verifies target leaf closure',async()=>{
    const f=await versionFixture(),before=structuredClone(f.raw);
    let next=1000;
    const out=await prepareReviewWorkspaceVersionManifestRewrites(f.bucket,ws,f.raw,()=>id(++next));
    expect(f.raw).toEqual(before);
    expect(out.canRestore).toBe(false);
    expect(out.publicationRewrites).toHaveLength(4);
    expect(out.rewritten).toHaveLength(2);
    expect(out.workspaceVersionRewrites).toHaveLength(1);
    const v=out.workspaceVersionRewrites[0]!,mapped=(kind:string,sourceId:string)=>out.plan.ids.find(x=>x.kind===kind&&x.sourceId===sourceId)!.targetId;
    const root=out.plan.objects.find(o=>o.sourceKey===f.versionRoot.key)!;
    expect(v).toMatchObject({versionId:mapped('workspaceVersion',id(18)),targetKey:root.targetKey,draftRevision:'1'});
    const m=JSON.parse(new TextDecoder().decode(v.bytes));
    expect(m).toMatchObject({workspaceId:out.plan.targetWorkspaceId,source:{workspaceId:out.plan.targetWorkspaceId,
      draft:{workspace:{id:out.plan.targetWorkspaceId,localWorkspaceId:'local-workspace'},
        problems:[{id:mapped('problem',problem),lessonId:mapped('lesson',lesson),gradingVersion:'9007199254740993'}],
        projectNodes:[{id:mapped('projectNode',nodeId),objectRequestId:mapped('storageObject',starterBlob)},
          {id:mapped('projectNode',legacyNode),legacyId:'local-helper'}],
        tests:[{id:mapped('test',id(48)),objectRequestId:mapped('storageObject',id(46))}],
        libraries:[{id:mapped('library',id(47)),objectRequestId:mapped('storageObject',id(44))}],
        problemLibraries:[{problemId:mapped('problem',problem),libraryId:mapped('library',id(47))}],
        privateMaterials:[{problemId:mapped('problem',problem),answerObjectRequestId:mapped('storageObject',id(45)),
          gradingSettings:{referenceCode:{[mapped('projectNode',nodeId)]:'abc','local-helper':'def'}}}]}}});
    const contents=new Map<string,Uint8Array>([[v.targetKey,v.bytes]]);
    const objects=out.plan.objects.filter(o=>['workspace_version','workspace_file','library','private_material','test'].includes(o.purpose)).map(o=>{
      if(o.targetKey!==v.targetKey)contents.set(o.targetKey,f.contents.get(o.sourceKey)!);
      return {key:o.targetKey,objectRequestId:o.targetObjectId,purpose:o.purpose,sha256:o.targetKey===v.targetKey?v.sha256:o.sourceSha256,
        sizeBytes:o.targetKey===v.targetKey?v.sizeBytes:o.sourceSizeBytes};
    });
    const dependencies=out.plan.dependencies.filter(e=>e.parent===v.targetKey);
    const target={...f.raw,workspaceId:out.plan.targetWorkspaceId,learningSource:{
      status:'ok',format:'classtime.review.learning-source.v1',workspaceId:out.plan.targetWorkspaceId,draftRevision:'2',
      records:{workspace_versions:[{id:v.versionId,workspace_id:out.plan.targetWorkspaceId,draft_revision:'1',object_key:v.targetKey}]}},
      objects,objectCount:objects.length,totalBytes:objects.reduce((n,o)=>n+o.sizeBytes,0),dependencies,dependencyCount:dependencies.length};
    const bucket={async get(k:string){const bytes=contents.get(k);return bytes?
      {size:bytes.byteLength,body:new Response(new Uint8Array(bytes)).body} as unknown as R2ObjectBody:null;}} as Pick<R2Bucket,'get'>;
    expect(await verifyReviewBackupWorkspaceVersions(bucket,out.plan.targetWorkspaceId,target)).toMatchObject({workspaceVersionCount:1,versionFileReferenceCount:4});
    expect(f.reads).toHaveLength(f.raw.objectCount*3);
  });
  it('fails closed for version-only missing mappings, organization authority, and unknown nested references',async()=>{
    for(const mutate of [
      (m:Record<string,any>)=>{m.source.draft.projectNodes[0].id=id(99);},
      (m:Record<string,any>)=>{m.source.draft.workspace.organizationId=id(99);},
      (m:Record<string,any>)=>{m.source.draft.problems[0].settings={attachmentRefs:[{sha256:hash}]};},
      (m:Record<string,any>)=>{m.source.draft.privateMaterials[0].gradingSettings.referenceCode.unknown='abc';},
      (m:Record<string,any>)=>{m.source.draft.unrecognized=[];},
    ]){
      const f=await versionFixture(mutate);
      await expect(prepareReviewWorkspaceVersionManifestRewrites(f.bucket,ws,f.raw)).rejects.toMatchObject({code:'state_conflict'});
    }
    const f=await versionFixture();
    const extra={...f.raw.objects[0]!,objectRequestId:id(99),key:buildStorageObjectKey({purpose:'workspace_file',workspaceId:ws,objectUuid:id(99)})};
    f.raw.objects.push(extra);f.raw.objectCount++;f.raw.totalBytes+=extra.sizeBytes;
    await expect(prepareReviewWorkspaceVersionManifestRewrites(f.bucket,ws,f.raw)).rejects.toMatchObject({code:'payload_too_large'});
    expect(f.reads).toEqual([]);
  });
  async function gradingFixture(withDetail=true,mutate:(m:Record<string,any>)=>void=()=>{}) {
    const f=await rewriteFixture();
    const test={testRef:'local-test',visibility:'hidden',outcome:'passed',earnedPoints:9,maxPoints:10,durationMs:'9007199254740993'};
    // UUID-shaped test labels are not typed foreign keys; preserve them too.
    const second={testRef:id(99),visibility:'public',outcome:'failed',earnedPoints:0,maxPoints:0,durationMs:null};
    const detail={format:'classtime.review.grading-detail.v1',workspaceId:ws,submissionId:submission,gradingRunId:run,
      outcome:'completed',score:9,passed:true,engineVersion:'synthetic-v1',tests:structuredClone([test,second])};
    // The captured DB rows are independent evidence, not mutable manifest aliases.
    mutate(detail);
    async function add(purpose:'workspace_version'|'grading',objectRequestId:string,value:unknown) {
      const bytes=new TextEncoder().encode(JSON.stringify(value));
      const key=buildStorageObjectKey({purpose,workspaceId:ws,submissionId:submission,gradingRunId:run,objectUuid:objectRequestId});
      const sha256=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(x=>x.toString(16).padStart(2,'0')).join('');
      f.contents.set(key,bytes);
      return {key,objectRequestId,purpose,sha256,sizeBytes:bytes.byteLength};
    }
    const original=f.raw.learningSource.draftSource.draft;
    const leaves=f.raw.objects.filter(o=>o.purpose==='workspace_file');
    const version=await add('workspace_version',id(62),{format:'classtime.review.workspace-version.v1',workspaceId:ws,draftRevision:'1',
      source:{status:'ok',format:'classtime.review.draft-source.v1',workspaceId:ws,draftRevision:'1',
        draft:{...original,workspace:{id:ws,title:'Historical',draftRevision:'1'},
          problems:[{id:problem,lessonId:lesson,gradingVersion:'2'}]},
        objects:leaves,objectCount:leaves.length,totalBytes:leaves.reduce((n,o)=>n+o.sizeBytes,0)}});
    const grading=withDetail?await add('grading',id(63),detail):null;
    const objects=[...f.raw.objects,version,...(grading?[grading]:[])];
    const dependencies=[...f.raw.dependencies,...leaves.map(o=>({parent:version.key,child:o.key}))];
    const records={...f.raw.learningSource.records,
      workspace_versions:[{id:id(18),workspace_id:ws,draft_revision:'1',created_by:teacher,object_key:version.key}],
      grading_runs:f.raw.learningSource.records.grading_runs.map(r=>({...r,engine_version:'synthetic-v1',
        details_object_key:grading?.key??null,details_sha256:grading?.sha256??null})),
      grading_test_results:[test,second].map(t=>({grading_run_id:run,test_ref:t.testRef,visibility:t.visibility,outcome:t.outcome,
        earned_points:t.earnedPoints,max_points:t.maxPoints,duration_ms:t.durationMs}))};
    const raw={...f.raw,objects,objectCount:objects.length,totalBytes:objects.reduce((n,o)=>n+o.sizeBytes,0),
      dependencies,dependencyCount:dependencies.length,learningSource:{...f.raw.learningSource,records,
        recordCount:Object.values(records).reduce((n,rows)=>n+rows.length,0)}};
    return {...f,raw,grading,detail};
  }
  it('rewrites grading details with shared IDs, preserves historical test labels and verifies target rows',async()=>{
    const f=await gradingFixture(),before=structuredClone(f.raw);
    let next=1000;
    const out=await prepareReviewGradingDetailManifestRewrites(f.bucket,ws,f.raw,()=>id(++next));
    expect(f.raw).toEqual(before);
    expect(out.canRestore).toBe(false);
    expect(out.rewritten).toHaveLength(2);
    expect(out.publicationRewrites).toHaveLength(4);
    expect(out.workspaceVersionRewrites).toHaveLength(1);
    expect(out.gradingDetailRewrites).toHaveLength(1);
    const g=out.gradingDetailRewrites[0]!,mapped=(kind:string,sourceId:string)=>out.plan.ids.find(x=>x.kind===kind&&x.sourceId===sourceId)!.targetId;
    const object=out.plan.objects.find(o=>o.sourceKey===f.grading!.key)!;
    expect(g).toMatchObject({submissionId:mapped('submission',submission),gradingRunId:mapped('gradingRun',run),targetKey:object.targetKey});
    expect(JSON.parse(new TextDecoder().decode(g.bytes))).toEqual({...f.detail,workspaceId:out.plan.targetWorkspaceId,
      submissionId:g.submissionId,gradingRunId:g.gradingRunId});
    expect(g.sizeBytes).toBe(g.bytes.byteLength);
    expect(g.sha256).not.toBe(f.grading!.sha256);
    const objects=[{key:g.targetKey,objectRequestId:object.targetObjectId,purpose:'grading',sha256:g.sha256,sizeBytes:g.sizeBytes}];
    const sourceRecords=f.raw.learningSource.records;
    const target={...f.raw,workspaceId:out.plan.targetWorkspaceId,objects,objectCount:1,totalBytes:g.sizeBytes,dependencies:[],dependencyCount:0,
      learningSource:{status:'ok',format:'classtime.review.learning-source.v1',workspaceId:out.plan.targetWorkspaceId,draftRevision:'2',
        records:{submissions:[{id:g.submissionId,workspace_id:out.plan.targetWorkspaceId}],
          grading_runs:sourceRecords.grading_runs.map(r=>({...r,id:g.gradingRunId,submission_id:g.submissionId,
            details_object_key:g.targetKey,details_sha256:g.sha256})),
          grading_test_results:sourceRecords.grading_test_results.map(t=>({...t,grading_run_id:g.gradingRunId}))}}};
    const bucket={async get(k:string){return k===g.targetKey?
      {size:g.sizeBytes,body:new Response(new Uint8Array(g.bytes)).body} as unknown as R2ObjectBody:null;}} as Pick<R2Bucket,'get'>;
    expect(await verifyReviewBackupGradingDetails(bucket,out.plan.targetWorkspaceId,target)).toMatchObject({gradingDetailCount:1,detailTestCount:2});
    expect(f.reads).toHaveLength(f.raw.objectCount*3+1);
  });
  it('does not invent grading files for DB-only results',async()=>{
    const f=await gradingFixture(false);
    const out=await prepareReviewGradingDetailManifestRewrites(f.bucket,ws,f.raw);
    expect(out.gradingDetailRewrites).toEqual([]);
    expect(out.gradingSummary).toMatchObject({gradingRunCount:1,gradingTestCount:2,gradingDetailCount:0,detailTestCount:0});
    expect(out.canRestore).toBe(false);
  });
  it('rejects mismatched detail scores, identities, test results, raw logs and oversized inventory',async()=>{
    for(const mutate of [
      (m:Record<string,any>)=>{m.score=8;},
      (m:Record<string,any>)=>{m.gradingRunId=id(99);},
      (m:Record<string,any>)=>{m.tests[0].visibility='public';},
      (m:Record<string,any>)=>{m.tests[0].durationMs='9007199254740992';},
      (m:Record<string,any>)=>{m.stdout='private raw log';},
    ]){
      const f=await gradingFixture(true,mutate);
      expect(f.raw.learningSource.records.grading_test_results[0]).toMatchObject({visibility:'hidden',duration_ms:'9007199254740993'});
      await expect(prepareReviewGradingDetailManifestRewrites(f.bucket,ws,f.raw)).rejects.toMatchObject({code:'state_conflict'});
    }
    const f=await gradingFixture();
    const extra={...f.raw.objects[0]!,objectRequestId:id(98),key:buildStorageObjectKey({purpose:'workspace_file',workspaceId:ws,objectUuid:id(98)})};
    f.raw.objects.push(extra);f.raw.objectCount++;f.raw.totalBytes+=extra.sizeBytes;
    await expect(prepareReviewGradingDetailManifestRewrites(f.bucket,ws,f.raw)).rejects.toMatchObject({code:'payload_too_large'});
    expect(f.reads).toEqual([]);
  });
  async function integrityFixture(withDetail=true){
    const f=await gradingFixture(withDetail);
    const objects=f.raw.objects.filter(o=>o.purpose==='workspace_file');
    Object.assign(f.raw.learningSource.draftSource,{objects:structuredClone(objects),objectCount:objects.length,
      totalBytes:objects.reduce((n,o)=>n+o.sizeBytes,0)});
    return f;
  }
  it('binds all supported roots and reads each physical source exactly once',async()=>{
    const f=await integrityFixture(),before=structuredClone(f.raw);
    const result=await prepareReviewBackupIntegrityBundle(f.bucket,ws,f.raw);
    expect(result.canRestore).toBe(false);
    expect(f.raw).toEqual(before);
    expect(result.summary).toMatchObject({objectCount:f.raw.objectCount,totalBytes:f.raw.totalBytes,
      dependencyCount:f.raw.dependencyCount,recordCount:f.raw.learningSource.recordCount,
      studentManifestCount:2,publicationManifestCount:4,workspaceVersionCount:1,gradingDetailCount:1,
      physicalReadCount:f.raw.objectCount});
    expect(f.reads).toEqual(f.raw.objects.map(o=>o.key));
    expect(JSON.parse(new TextDecoder().decode(result.metadataBytes))).toEqual(before);
    const sha=async(bytes:Uint8Array)=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new Uint8Array(bytes)))]
      .map(x=>x.toString(16).padStart(2,'0')).join('');
    expect(result.metadataSha256).toBe(await sha(result.metadataBytes));
    for(const o of result.objects){
      expect(o.bytes).toEqual(f.contents.get(o.key));
      expect(await sha(o.bytes)).toBe(o.sha256);
    }
  });
  it('rejects draft inventory mismatches and non-leaf draft references before R2 reads',async()=>{
    for(const mutate of [
      (f:Awaited<ReturnType<typeof integrityFixture>>)=>{f.raw.learningSource.draftSource.draft.projectNodes[0]!.sha256='0'.repeat(64);},
      (f:Awaited<ReturnType<typeof integrityFixture>>)=>{Object.assign(f.raw.learningSource.draftSource,{objects:[],objectCount:0,totalBytes:0});},
      (f:Awaited<ReturnType<typeof integrityFixture>>)=>{f.raw.dependencies.push({parent:f.raw.objects.find(o=>o.purpose==='workspace_file')!.key,child:f.leaf.key});f.raw.dependencyCount++;},
    ]){
      const f=await integrityFixture();mutate(f);
      await expect(prepareReviewBackupIntegrityBundle(f.bucket,ws,f.raw)).rejects.toMatchObject({code:'state_conflict'});
      expect(f.reads).toEqual([]);
    }
  });
  it('rejects unclaimed objects and corrupt bytes even when other root checks pass',async()=>{
    const f=await integrityFixture(false);
    const orphan={key:buildStorageObjectKey({purpose:'workspace_file',workspaceId:ws,objectUuid:id(80)}),
      objectRequestId:id(80),purpose:'workspace_file' as const,sha256:hash,sizeBytes:3};
    f.raw.objects.push(orphan);f.raw.objectCount++;f.raw.totalBytes+=3;
    f.contents.set(orphan.key,new TextEncoder().encode('abc'));
    await expect(prepareReviewBackupIntegrityBundle(f.bucket,ws,f.raw)).rejects.toMatchObject({code:'state_conflict'});
    const g=await integrityFixture();g.contents.set(g.leaf.key,new TextEncoder().encode('bad'));
    await expect(prepareReviewBackupIntegrityBundle(g.bucket,ws,g.raw)).rejects.toMatchObject({code:'state_conflict'});
  });
  it('uses the captured metadata and immutable verified streams for all later validators',async()=>{
    const f=await integrityFixture(),original=structuredClone(f.raw);
    const bucket={async get(key:string){
      const result=await f.bucket.get(key);
      // Change caller-owned metadata and the physical backing map after read.
      f.raw.learningSource.records.grading_runs[0]!.score=0;
      f.contents.delete(key);
      return result;
    }} as Pick<R2Bucket,'get'>;
    const result=await prepareReviewBackupIntegrityBundle(bucket,ws,f.raw);
    expect(JSON.parse(new TextDecoder().decode(result.metadataBytes))).toEqual(original);
    expect(f.reads).toHaveLength(original.objectCount);
    expect(result.objects).toHaveLength(original.objectCount);
  });
  const archiveTime = '2026-12-12T04:00:00.000Z';
  const encode = new TextEncoder();
  const decode = new TextDecoder();
  const archiveDigest = async (bytes: Uint8Array) =>
    new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes)));

  // Recompute the envelope digests so malformed metadata must be rejected by
  // the structure or semantic checks instead of the outer checksum.
  async function replaceArchiveMetadata(archive: Uint8Array, text: string) {
    const metadata = encode.encode(text);
    const headerSize = 68, hashSize = 32;
    const oldLength = new DataView(archive.buffer, archive.byteOffset).getUint32(8);
    const payload = archive.subarray(headerSize + oldLength, -hashSize);
    const bytes = new Uint8Array(headerSize + metadata.length + payload.length + hashSize);
    bytes.set(archive.subarray(0, headerSize));
    new DataView(bytes.buffer).setUint32(8, metadata.length);
    bytes.set(await archiveDigest(metadata), 36);
    bytes.set(metadata, headerSize);
    bytes.set(payload, headerSize + metadata.length);
    bytes.set(await archiveDigest(bytes.subarray(0, -hashSize)), bytes.length - hashSize);
    return bytes;
  }

  it('round trips multiple lessons, deleted draft identities, submissions, grades and history deterministically', async () => {
    const f = await integrityFixture();
    const source = f.raw.learningSource;
    Object.assign(source.draftSource.draft.workspace, { title: '한글 수업' });
    // The published and historical manifests still reference the deleted
    // lesson and problem, including a file shared with the captured draft.
    Object.assign(source.records.draft_lessons[0]!, { deleted_at: archiveTime });
    Object.assign(source.records.draft_problems[0]!, { deleted_at: archiveTime });
    source.draftSource.draft.lessons.length = 0;
    source.draftSource.draft.problems.length = 0;
    for (const n of [70, 72]) {
      source.records.draft_lessons.push({ id: id(n), workspace_id: ws, deleted_at: null });
      source.records.draft_problems.push({ id: id(n + 1), workspace_id: ws,
        lesson_id: id(n), deleted_at: null, grading_version: '1' });
      source.draftSource.draft.lessons.push({ id: id(n) });
      source.draftSource.draft.problems.push({ id: id(n + 1), lessonId: id(n) });
      source.recordCount += 2;
    }
    const bundle = await prepareReviewBackupIntegrityBundle(f.bucket, ws, f.raw);
    const archive = await createReviewBackupArchive(bundle, archiveTime);
    expect(await createReviewBackupArchive({ ...bundle, objects: bundle.objects.slice().reverse() }, archiveTime))
      .toEqual(archive);
    // The verifier and restore plan have no live source R2 access.
    f.contents.clear();
    const inspected = await verifyReviewBackupArchive(archive.bytes, ws);
    expect(inspected).toMatchObject({ createdAt: archiveTime, metadataSha256: bundle.metadataSha256,
      archiveSha256: archive.archiveSha256, canRestore: false });
    expect(inspected.source).toEqual(f.raw);
    expect(inspected.source.learningSource.records).toMatchObject({
      submissions: [{ submission_order: '9007199254740993' }],
      grades: [{ id: '9007199254740993' }],
      grading_test_results: [{ duration_ms: '9007199254740993' }, { duration_ms: null }],
    });
    const plan = buildReviewRestoreIdPlan(ws, inspected.source);
    expect(plan.targetWorkspaceId).not.toBe(ws);
    expect(plan.objects).toHaveLength(bundle.objects.length);
    for (const object of bundle.objects) {
      const restored = await verifyR2ObjectBytes(inspected.bucket, object);
      expect(restored).toEqual(object.bytes);
    }
    expect(f.reads).toHaveLength(bundle.objects.length);
  });

  it('round trips an empty workspace and a binary library without path extraction', async () => {
    const source = fixture();
    for (const rows of Object.values(source.records)) rows.length = 0;
    source.recordCount = 0;
    source.draftSource.draft.lessons.length = 0;
    source.draftSource.draft.problems.length = 0;
    Object.assign(source.draftSource.draft, { libraries: [] });
    const bucket = { async get() { return null; } } as Pick<R2Bucket, 'get'>;
    const raw = {
      status: 'ok', format: 'classtime.review.backup-closure-source.v1', workspaceId: ws, draftRevision: '2',
      learningSource: source, objects: [], objectCount: 0, totalBytes: 0, dependencies: [], dependencyCount: 0,
    };
    Object.assign(source.draftSource, { objects: [], objectCount: 0, totalBytes: 0 });
    const empty = await createReviewBackupArchive(await prepareReviewBackupIntegrityBundle(bucket, ws, raw), archiveTime);
    expect((await verifyReviewBackupArchive(empty.bytes, ws)).source.objects).toEqual([]);

    const bytes = new Uint8Array([0, 255, 195, 0, 128]);
    const sha256 = Array.from(await archiveDigest(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
    const objectRequestId = id(105);
    const row = { purpose: 'library' as const, objectRequestId, sha256, sizeBytes: bytes.length,
      key: buildStorageObjectKey({ purpose: 'library', workspaceId: ws, objectUuid: objectRequestId }) };
    Object.assign(source.draftSource.draft, { libraries: [{ id: id(106), ...row }] });
    Object.assign(source.draftSource, { objects: [row], objectCount: 1, totalBytes: bytes.length });
    const libraryBucket = { async get() {
      return { size: bytes.length, body: new Response(bytes).body } as unknown as R2ObjectBody;
    } } as Pick<R2Bucket, 'get'>;
    const bundle = await prepareReviewBackupIntegrityBundle(libraryBucket, ws,
      { ...raw, objects: [row], objectCount: 1, totalBytes: bytes.length });
    const archive = await createReviewBackupArchive(bundle, archiveTime);
    const inspected = await verifyReviewBackupArchive(archive.bytes, ws);
    archive.bytes.fill(0);
    expect(await verifyR2ObjectBytes(inspected.bucket, row)).toEqual(bytes);
  });

  // Synthetic leaf-only source for exact resource boundaries. The small
  // real-history fixture above continues to cover manifests and remapping.
  async function resourceFixture(sizes: number[]) {
    const source = fixture();
    for (const rows of Object.values(source.records)) rows.length = 0;
    source.recordCount = 0;
    source.draftSource.draft.lessons.length = 0;
    source.draftSource.draft.problems.length = 0;
    const contents = new Map<string, Uint8Array<ArrayBuffer>>();
    const objects = [];
    for (const [index, sizeBytes] of sizes.entries()) {
      const bytes = new Uint8Array(sizeBytes);
      if (bytes.length) bytes[bytes.length - 1] = index + 1;
      const objectRequestId = id(200 + index);
      const key = buildStorageObjectKey({ purpose: 'library', workspaceId: ws, objectUuid: objectRequestId });
      const sha256 = Array.from(await archiveDigest(bytes), b => b.toString(16).padStart(2, '0')).join('');
      objects.push({ key, objectRequestId, sha256, sizeBytes, purpose: 'library' as const });
      contents.set(key, bytes);
    }
    const totalBytes = sizes.reduce((sum, size) => sum + size, 0);
    Object.assign(source.draftSource.draft, { libraries: objects.map((row, i) => ({ id: id(400 + i), ...row })) });
    Object.assign(source.draftSource, { objects, objectCount: objects.length, totalBytes });
    const raw = {
      status: 'ok', format: 'classtime.review.backup-closure-source.v1', workspaceId: ws, draftRevision: '2',
      learningSource: source, objects, objectCount: objects.length, totalBytes, dependencies: [], dependencyCount: 0,
    };
    const reads: string[] = [];
    const bucket = { async get(key: string) {
      reads.push(key);
      const bytes = contents.get(key);
      return bytes ? { size: bytes.length, body: new Response(bytes).body } as unknown as R2ObjectBody : null;
    } } as Pick<R2Bucket, 'get'>;
    return { raw, bucket, contents, reads };
  }

  it('accepts exactly ten objects, twelve million payload bytes and a ten million byte leaf', async () => {
    const f = await resourceFixture([10_000_000, 1_999_992, ...Array<number>(8).fill(1)]);
    const bundle = await prepareReviewBackupIntegrityBundle(f.bucket, ws, f.raw);
    expect(bundle.summary).toMatchObject({ objectCount: 10, totalBytes: 12_000_000, physicalReadCount: 10 });
    expect(f.reads).toEqual(f.raw.objects.map(row => row.key));
    const archive = await createReviewBackupArchive(bundle, archiveTime);
    const inspected = await verifyReviewBackupArchive(archive.bytes, ws);
    expect(inspected.source).toMatchObject({ objectCount: 10, totalBytes: 12_000_000 });
    for (const row of f.raw.objects) {
      const restored = await verifyR2ObjectBytes(inspected.bucket, row);
      expect(restored.byteLength).toBe(row.sizeBytes);
      expect(restored[restored.length - 1]).toBe(f.contents.get(row.key)!.at(-1));
    }
    expect(f.reads).toHaveLength(10);
  }, 30_000);

  it('rejects one excess object, aggregate byte or per-object byte before reading storage', async () => {
    for (const [sizes, code] of [
      [Array<number>(11).fill(1), 'payload_too_large'],
      [[10_000_000, 2_000_001], 'payload_too_large'],
      [[10_000_001], 'state_conflict'],
    ] as const) {
      const f = await resourceFixture([...sizes]);
      await expect(prepareReviewBackupIntegrityBundle(f.bucket, ws, f.raw)).rejects.toMatchObject({ code });
      expect(f.reads).toEqual([]);
    }
  }, 30_000);

  it('uses UTF-8 metadata bytes, accepts the exact limit and rejects one excess byte before R2', async () => {
    const f = await resourceFixture([1]);
    // The closure parser intentionally retains captured learning-source
    // metadata. Padding is synthetic, not a supported public DB field.
    Object.assign(f.raw.learningSource, { reviewFixturePadding: '' });
    const overhead = encode.encode(JSON.stringify(f.raw)).byteLength;
    const remaining = 12_000_000 - overhead;
    const padding = '한'.repeat(Math.floor(remaining / 3)) + 'x'.repeat(remaining % 3);
    Object.assign(f.raw.learningSource, { reviewFixturePadding: padding });
    expect(encode.encode(JSON.stringify(f.raw)).byteLength).toBe(12_000_000);
    const bundle = await prepareReviewBackupIntegrityBundle(f.bucket, ws, f.raw);
    expect(bundle.summary.metadataSizeBytes).toBe(12_000_000);
    expect(f.reads).toHaveLength(1);
    const archive = await createReviewBackupArchive(bundle, archiveTime);
    expect((await verifyReviewBackupArchive(archive.bytes, ws)).metadataSha256).toBe(bundle.metadataSha256);
    Object.assign(f.raw.learningSource, { reviewFixturePadding: padding + 'x' });
    f.reads.length = 0;
    await expect(prepareReviewBackupIntegrityBundle(f.bucket, ws, f.raw)).rejects.toMatchObject({ code: 'payload_too_large' });
    expect(f.reads).toEqual([]);
    await expect(createReviewBackupArchive({ ...bundle, metadataBytes: new Uint8Array(12_000_001) }, archiveTime))
      .rejects.toMatchObject({ code: 'payload_too_large' });
    await expect(verifyReviewBackupArchive(new Uint8Array(24_000_101), ws))
      .rejects.toMatchObject({ code: 'payload_too_large' });
  }, 30_000);

  it('rejects changed or missing bundle bytes before producing an archive', async () => {
    const f = await integrityFixture();
    const bundle = await prepareReviewBackupIntegrityBundle(f.bucket, ws, f.raw);
    const [first, ...rest] = bundle.objects;
    for (const candidate of [
      { ...bundle, objects: rest },
      { ...bundle, objects: [first!, first!, ...rest.slice(1)] },
      { ...bundle, metadataSha256: '0'.repeat(64) },
      { ...bundle, objects: [{ ...first!, bytes: new Uint8Array(first!.sizeBytes) }, ...rest] },
    ]) {
      await expect(createReviewBackupArchive(candidate, archiveTime)).rejects.toMatchObject({ code: 'state_conflict' });
    }
  });

  it('rejects truncation, corrupt metadata, corrupt blobs, unknown versions and compressed input', async () => {
    const f = await integrityFixture();
    const bundle = await prepareReviewBackupIntegrityBundle(f.bucket, ws, f.raw);
    const { bytes } = await createReviewBackupArchive(bundle, archiveTime);
    const changed = (offset: number) => {
      const copy = bytes.slice();
      copy[offset] = copy[offset]! ^ 1;
      return copy;
    };
    const tamperedPayload = changed(bytes.length - 33);
    tamperedPayload.set(await archiveDigest(tamperedPayload.subarray(0, -32)), tamperedPayload.length - 32);
    const tamperedMetadata = changed(68);
    tamperedMetadata.set(await archiveDigest(tamperedMetadata.subarray(0, -32)), tamperedMetadata.length - 32);
    const compressed = new Response(new Uint8Array(24_000_101)).body!.pipeThrough(new CompressionStream('gzip'));
    const gzip = new Uint8Array(await new Response(compressed).arrayBuffer());
    for (const invalid of [
      bytes.subarray(0, -1), bytes.subarray(0, 68), changed(7), changed(68), tamperedMetadata, tamperedPayload, gzip,
    ]) {
      await expect(verifyReviewBackupArchive(invalid, ws)).rejects.toMatchObject({ code: 'state_conflict' });
    }
    const oversizedLength = bytes.slice();
    new DataView(oversizedLength.buffer).setUint32(8, 12_000_001);
    await expect(verifyReviewBackupArchive(oversizedLength, ws)).rejects.toMatchObject({ code: 'payload_too_large' });
    await expect(verifyReviewBackupArchive(bytes, id(99))).rejects.toMatchObject({ code: 'state_conflict' });
  });

  it('rejects invalid paths, unknown purposes, duplicate objects and ambiguous metadata even with matching envelope hashes', async () => {
    const f = await integrityFixture();
    const bundle = await prepareReviewBackupIntegrityBundle(f.bucket, ws, f.raw);
    const archive = await createReviewBackupArchive(bundle, archiveTime);
    const text = decode.decode(bundle.metadataBytes);
    const key = bundle.objects[0]!.key;
    for (const invalid of [
      text.replace(JSON.stringify(key), JSON.stringify('../escape')),
      text.replace(JSON.stringify(key), JSON.stringify('wrong/workspace/object')),
      text.replace('"purpose":"workspace_file"', '"purpose":"unknown"'),
      text.replace('"sha256":', '"sha256":"bad","sha256":'),
      text.replace('"draftRevision":"2",', ''),
      text.replace('"submission_order":"9007199254740993"', '"submission_order":9007199254740993'),
      JSON.stringify({ ...f.raw, objects: [f.raw.objects[0], f.raw.objects[0], ...f.raw.objects.slice(2)] }),
    ]) {
      expect(invalid).not.toBe(text);
      const bytes = await replaceArchiveMetadata(archive.bytes, invalid);
      await expect(verifyReviewBackupArchive(bytes, ws)).rejects.toMatchObject({ code: 'state_conflict' });
    }
  });

  it('rejects unsupported historical manifest bytes with consistent inventory and digests', async () => {
    const f = await integrityFixture();
    const bundle = await prepareReviewBackupIntegrityBundle(f.bucket, ws, f.raw);
    const root = bundle.objects.find(object => object.key === f.root.key)!;
    const bytes = encode.encode(decode.decode(root.bytes).replace('"version":1', '"version":2'));
    expect(bytes).not.toEqual(root.bytes);
    const sha256 = Array.from(await archiveDigest(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
    const metadataBytes = encode.encode(decode.decode(bundle.metadataBytes).replaceAll(root.sha256, sha256));
    const metadataSha256 = Array.from(await archiveDigest(metadataBytes), byte => byte.toString(16).padStart(2, '0')).join('');
    await expect(createReviewBackupArchive({
      ...bundle, metadataBytes, metadataSha256,
      objects: bundle.objects.map(object => object.key === root.key ? { ...object, bytes, sha256 } : object),
    }, archiveTime)).rejects.toMatchObject({ code: 'state_conflict' });
    const archive = await createReviewBackupArchive(bundle, archiveTime);
    const offset = bundle.objects.filter(object => object.key < root.key).reduce((total, object) => total + object.sizeBytes, 0);
    archive.bytes.set(bytes, 68 + bundle.metadataBytes.length + offset);
    const invalid = await replaceArchiveMetadata(archive.bytes, decode.decode(metadataBytes));
    await expect(verifyReviewBackupArchive(invalid, ws)).rejects.toMatchObject({ code: 'state_conflict' });
  });
  const targetContext={actorId:teacher,sessionId:id(90),targetBillingAccountId:id(91)};
  function targetEvidence(q:Parameters<ReadReviewRestoreTargetEvidence>[0]) {
    return {format:'classtime.review.restore-target-evidence.v1',actorId:q.actorId,sessionId:q.sessionId,
      sourceWorkspaceId:q.sourceWorkspaceId,targetWorkspaceId:q.targetWorkspaceId,targetBillingAccountId:q.targetBillingAccountId,
      sessionLive:true,sourceOwner:true,sourceEdit:true,sourcePersonal:true,targetPersonal:true,targetBillingOwnerId:q.actorId,
      targetBillingWritable:true,quota:{accountLimitBytes:'100000000',accountUsedBytes:'10',workspaceUsedBytes:'0',
        workspaceLimitBytes:null as string|null,fileLimitBytes:null as string|null},accounts:q.accountIds.map(account=>({id:account,active:true,
        roles:account===student?['student']:['teacher'],teacherApproved:account!==student})),
      targetIds:q.targetIds.map(id=>({id,available:true})),targetKeys:q.targetKeys.map(key=>({key,registryAvailable:true}))};
  }
  async function targetFixture(){
    const f=await gradingFixture();
    Object.assign(f.raw.learningSource.draftSource.draft.workspace,{organizationId:null});
    return f;
  }
  async function provenanceFixture() {
    const f = await integrityFixture();
    Object.assign(f.raw.learningSource.draftSource.draft.workspace, { organizationId: null });
    const bundle = await prepareReviewBackupIntegrityBundle(f.bucket, ws, f.raw);
    const archive = await createReviewBackupArchive(bundle, archiveTime);
    const request = { ...targetContext, backupId: id(120), sourceWorkspaceId: ws };
    const evidence = {
      format: 'classtime.review.archive-provenance.v1', archiveFormat: 'CTBK0001', state: 'sealed',
      environmentId: id(121), captureId: id(122), backupId: request.backupId,
      sourceWorkspaceId: ws, ownerId: teacher, sessionId: request.sessionId,
      draftRevision: bundle.draftRevision, createdAt: archiveTime,
      byteLength: archive.bytes.byteLength,
      metadataSha256: bundle.metadataSha256, archiveSha256: archive.archiveSha256,
    };
    const calls: string[] = [];
    const deps: Parameters<typeof prepareReviewArchiveRestorePreflight>[1] = {
      environmentId: evidence.environmentId,
      async readSealedArchive(q) {
        calls.push('catalog');
        expect(q).toEqual({ backupId: request.backupId, sourceWorkspaceId: ws,
          environmentId: evidence.environmentId, actorId: teacher, sessionId: request.sessionId });
        return evidence;
      },
      async readArchiveBytes(q) {
        calls.push('bytes');
        expect(q).toEqual({ backupId: request.backupId, sourceWorkspaceId: ws,
          environmentId: evidence.environmentId, byteLength: expect.any(Number) });
        if (archive.bytes.byteLength > q.byteLength) return null;
        return archive.bytes;
      },
      async readCurrentTarget(q) { calls.push('target'); return targetEvidence(q); },
      targetBucket: { async head() { calls.push('head'); return null; } },
    };
    return { archive, bundle, calls, deps, evidence, request };
  }

  it('checks a server-sealed archive before reading bytes and rechecks target authority', async () => {
    const f = await provenanceFixture();
    const out = await prepareReviewArchiveRestorePreflight(f.request, f.deps);
    expect(f.calls).toEqual(['catalog', 'bytes', 'target', ...out.plan.objects.map(() => 'head')]);
    expect(out.provenance).toEqual({
      backupId: f.request.backupId, captureId: f.evidence.captureId, archiveSha256: f.archive.archiveSha256,
    });
    expect(out.canRestore).toBe(false);
    expect(out.targetPreflight.requiresTransactionalRecheck).toBe(true);
    expect(out.bucketPreflight.requiresConditionalCreate).toBe(true);
  });

  it('denies legacy, revoked, foreign, unowned and stale-session catalog entries before reading bytes', async () => {
    const f = await provenanceFixture();
    for (const result of [
      null, { id: f.request.backupId }, { ...f.evidence, state: 'revoked' },
      { ...f.evidence, environmentId: id(123) }, { ...f.evidence, ownerId: student },
      { ...f.evidence, backupId: id(124) }, { ...f.evidence, sourceWorkspaceId: id(125) },
      { ...f.evidence, sessionId: id(126) },
    ]) {
      const deps = { ...f.deps, async readSealedArchive() { return result; } };
      await expect(prepareReviewArchiveRestorePreflight(f.request, deps)).rejects.toMatchObject({ code: 'state_conflict' });
    }
    expect(f.calls).toEqual([]);
  });

  it('denies a valid substitute archive and altered provenance before any target lookup', async () => {
    const f = await provenanceFixture();
    const alternate = await createReviewBackupArchive(f.bundle, '2026-12-12T04:01:00.000Z');
    expect((await verifyReviewBackupArchive(alternate.bytes, ws)).canRestore).toBe(false);
    await expect(prepareReviewArchiveRestorePreflight(f.request, {
      ...f.deps, async readArchiveBytes() { return alternate.bytes; },
    })).rejects.toMatchObject({ code: 'state_conflict' });
    for (const change of [
      { draftRevision: '1' }, { createdAt: '2026-12-12T04:02:00.000Z' },
      { metadataSha256: '0'.repeat(64) }, { byteLength: 1 },
    ]) {
      await expect(prepareReviewArchiveRestorePreflight(f.request, {
        ...f.deps, async readSealedArchive() { return { ...f.evidence, ...change }; },
      })).rejects.toMatchObject({ code: 'state_conflict' });
    }
    expect(f.calls).not.toContain('target');
    expect(f.calls).not.toContain('head');
  });

  it('stops before R2 target checks if the actor loses permission during inspection', async () => {
    const f = await provenanceFixture();
    await expect(prepareReviewArchiveRestorePreflight(f.request, {
      ...f.deps, async readCurrentTarget(q) { return { ...targetEvidence(q), sessionLive: false }; },
    })).rejects.toMatchObject({ code: 'state_conflict' });
    expect(f.calls).toEqual(['catalog', 'bytes']);
  });

  it('binds current account and collision evidence to the single rewrite plan without granting access',async()=>{
    const f=await targetFixture(),before=structuredClone(f.raw);
    let n=1000,calls=0;
    const out=await prepareReviewRestoreTargetPreflight(f.bucket,ws,f.raw,targetContext,async q=>{
      calls++;
      expect(q.accountIds).toEqual([student,teacher].sort());
      expect(q.targetIds).toContain(q.targetWorkspaceId);
      expect(q.targetKeys).toHaveLength(f.raw.objectCount);
      return targetEvidence(q);
    },()=>id(++n));
    expect(calls).toBe(1);
    expect(n-1000).toBe(out.plan.ids.length);
    expect(f.raw).toEqual(before);
    expect(out.gradingDetailRewrites).toHaveLength(1);
    expect(out.targetPreflight).toEqual({historicalAccountCount:2,checkedAccountCount:2,checkedTargetIdCount:out.plan.ids.length,
      checkedRegistryKeyCount:out.plan.objects.length,accountPolicy:'same_account_only',publicationPolicy:'offline_join_disabled',
      enrollmentPolicy:'fresh_review_required',requiresTransactionalRecheck:true,requiresBucketCollisionCheck:true});
    expect(out.canRestore).toBe(false);
  });
  it('blocks stale or incomplete target evidence, suspended accounts and target collisions',async()=>{
    for(const mutate of [
      (e:ReturnType<typeof targetEvidence>)=>{e.sessionLive=false;},
      (e:ReturnType<typeof targetEvidence>)=>{e.sourceOwner=false;},
      (e:ReturnType<typeof targetEvidence>)=>{e.sourceEdit=false;},
      (e:ReturnType<typeof targetEvidence>)=>{e.sourcePersonal=false;},
      (e:ReturnType<typeof targetEvidence>)=>{e.targetPersonal=false;},
      (e:ReturnType<typeof targetEvidence>)=>{e.targetBillingWritable=false;},
      (e:ReturnType<typeof targetEvidence>)=>{e.targetBillingOwnerId=student;},
      (e:ReturnType<typeof targetEvidence>)=>{e.sessionId=id(99);},
      (e:ReturnType<typeof targetEvidence>)=>{e.targetWorkspaceId=id(99);},
      (e:ReturnType<typeof targetEvidence>)=>{e.accounts.find(a=>a.id===teacher)!.teacherApproved=false;},
      (e:ReturnType<typeof targetEvidence>)=>{e.accounts.find(a=>a.id===student)!.active=false;},
      (e:ReturnType<typeof targetEvidence>)=>{e.accounts.find(a=>a.id===student)!.roles=['teacher'];},
      (e:ReturnType<typeof targetEvidence>)=>{e.accounts.pop();},
      (e:ReturnType<typeof targetEvidence>)=>{e.accounts.push(e.accounts[0]!);},
      (e:ReturnType<typeof targetEvidence>)=>{e.targetIds[0]!.available=false;},
      (e:ReturnType<typeof targetEvidence>)=>{e.targetIds.pop();},
      (e:ReturnType<typeof targetEvidence>)=>{e.targetKeys[0]!.registryAvailable=false;},
      (e:ReturnType<typeof targetEvidence>)=>{e.targetKeys[0]!.key='wrong-key';},
    ]){
      const f=await targetFixture();
      await expect(prepareReviewRestoreTargetPreflight(f.bucket,ws,f.raw,targetContext,async q=>{
        const e=targetEvidence(q);mutate(e);return e;
      })).rejects.toMatchObject({code:'state_conflict'});
    }
  });
  it('counts rewritten roots and unique verified leaves, and checks every physical target key',async()=>{
    const f=await targetFixture(),heads:string[]=[];
    const bucket={...f.bucket,async head(key:string){heads.push(key);return null;}};
    const out=await prepareReviewRestoreStoragePreflight(bucket,ws,f.raw,targetContext,async q=>targetEvidence(q));
    const roots=[...out.rewritten,...out.publicationRewrites,...out.workspaceVersionRewrites,...out.gradingDetailRewrites];
    const sizes=new Map(roots.map(x=>[x.sourceKey,x.bytes.byteLength]));
    const expected=out.plan.objects.map(o=>sizes.get(o.sourceKey)??o.sourceSizeBytes);
    expect(out.storageQuota).toMatchObject({requiredBytes:String(expected.reduce((a,b)=>a+b,0)),
      largestObjectBytes:String(Math.max(...expected)),accountUsedBytes:'10'});
    expect(heads.sort()).toEqual(out.plan.objects.map(o=>o.targetKey).sort());
    expect(out.bucketPreflight).toEqual({checkedTargetKeyCount:out.plan.objects.length,
      requiresConditionalCreate:true,requiresTransactionalRecheck:true});
    expect(out.canRestore).toBe(false);
  });
  it('fails closed on physical-only collisions and storage lookup errors',async()=>{
    for(const failure of ['collision','unavailable']){
      const f=await targetFixture();
      const bucket={...f.bucket,async head(){if(failure==='unavailable')throw Error('private upstream error');
        return {} as R2Object;}};
      await expect(prepareReviewRestoreStoragePreflight(bucket,ws,f.raw,targetContext,async q=>targetEvidence(q)))
        .rejects.toMatchObject({code:failure==='collision'?'state_conflict':'upstream_unavailable'});
    }
  });
  it('enforces exact account, workspace and file quotas before checking target bucket',async()=>{
    const f=await targetFixture();
    const out=await prepareReviewRestoreTargetPreflight(f.bucket,ws,f.raw,targetContext,async q=>targetEvidence(q));
    const required=BigInt(out.storageQuota.requiredBytes),largest=BigInt(out.storageQuota.largestObjectBytes);
    for(const [field,value,code] of [
      ['accountLimitBytes',(required+9n).toString(),'quota_exceeded'],
      ['workspaceLimitBytes',(required-1n).toString(),'quota_exceeded'],
      ['fileLimitBytes',(largest-1n).toString(),'payload_too_large'],
      ['accountUsedBytes','1.5','state_conflict'],
      ['workspaceUsedBytes','11','state_conflict'],
    ] as const){
      const g=await targetFixture(),bucket={...g.bucket,async head(){throw Error('unexpected target read');}};
      await expect(prepareReviewRestoreStoragePreflight(bucket,ws,g.raw,targetContext,async q=>{
        const e=targetEvidence(q);e.quota[field]=value;return e;
      })).rejects.toMatchObject({code});
    }
    const g=await targetFixture();
    const big=9007199254740993n;
    const exact=await prepareReviewRestoreTargetPreflight(g.bucket,ws,g.raw,targetContext,async q=>{
      const e=targetEvidence(q);e.quota={accountLimitBytes:(big+required).toString(),accountUsedBytes:big.toString(),
        workspaceUsedBytes:'0',workspaceLimitBytes:required.toString(),fileLimitBytes:largest.toString()};return e;
    });
    expect(exact.storageQuota.requiredBytes).toBe(required.toString());
    expect(exact.storageQuota.accountUsedBytes).toBe(big.toString());
  });
  it('rejects unsupported organizations and allocation collisions with session or billing IDs',async()=>{
    const f=await targetFixture();
    Object.assign(f.raw.learningSource.draftSource.draft.workspace,{organizationId:id(99)});
    const reader:ReadReviewRestoreTargetEvidence=async()=>{throw new Error('unexpected reader');};
    await expect(prepareReviewRestoreTargetPreflight(f.bucket,ws,f.raw,targetContext,reader)).rejects.toMatchObject({code:'state_conflict'});
    expect(f.reads).toEqual([]);
    for(const collision of [targetContext.sessionId,targetContext.targetBillingAccountId]){
      const g=await targetFixture();let n=0;
      await expect(prepareReviewRestoreTargetPreflight(g.bucket,ws,g.raw,targetContext,reader,
        ()=>n++===0?collision:id(1000+n))).rejects.toMatchObject({code:'state_conflict'});
    }
  });
  it('preserves private quiz originals and sealed local salt from the corrected producer',async()=>{
    const teacherPrompt={multiple:false,shuffle:false,options:[{id:'a',text:'A',correct:true},{id:'b',text:'B',correct:false}]};
    for(const q of [{...learningQuiz,teacherPrompt},{...learningQuiz,legacyId:null,mode:'assessment' as const,teacherPrompt}]){
      const f=await rewriteFixture(()=>{},false,q);
      const out=await prepareReviewPublicationManifestRewrites(f.bucket,ws,f.raw);
      const target=out.plan.ids.find(x=>x.kind==='problem'&&x.sourceId===problem)!.targetId;
      for(const rewrite of out.publicationRewrites){
        const m=JSON.parse(new TextDecoder().decode(rewrite.bytes));
        if(rewrite.kind==='publication_student'){
          expect(m.problems[0].id).toBe(target);
          expect(m.problems[0].quizPrompt.sealed).toBe(true);
          expect(m).not.toHaveProperty('quizMaterials');
        }else expect(m.quizMaterials).toEqual([{problemId:target,problemType:'choice',localProblemId:q.legacyId??target,quizPrompt:teacherPrompt}]);
      }
    }
  });
  it('blocks missing private quiz originals, unhandled nested references and unmapped historical identities',async()=>{
    const old=await rewriteFixture(()=>{},false,learningQuiz);
    await expect(prepareReviewPublicationManifestRewrites(old.bucket,ws,old.raw)).rejects.toMatchObject({code:'state_conflict'});
    for(const mutate of [
      (p:Record<string,any>)=>{p.problems[0].projectSettings.attachmentRefs=[{sha256:hash}];},
      (p:Record<string,any>)=>{p.problems[0].settings={unknownId:id(99)};},
      (p:Record<string,any>)=>{p.projectNodes[0].id=id(99);},
      (p:Record<string,any>)=>{p.projectNodes[1].legacyId='LOCAL-PUBLIC';},
      (_p:Record<string,any>,v:Record<string,any>)=>{v.privateMaterials[0].gradingSettings.referenceCode.unknown='abc';},
      (p:Record<string,any>)=>{p.tests[0].config.id='different-test';},
    ]){
      const f=await rewriteFixture(()=>{},false,undefined,undefined,true,mutate);
      await expect(prepareReviewPublicationManifestRewrites(f.bucket,ws,f.raw)).rejects.toMatchObject({code:'state_conflict'});
    }
  });
  it('rejects oversized inventory before bucket reads',async()=>{
    const f=await rewriteFixture();
    for(let n=100;n<122;n++){
      f.raw.objects.push({purpose:'workspace_file',objectRequestId:id(n),key:buildStorageObjectKey({purpose:'workspace_file',workspaceId:ws,objectUuid:id(n)}),sha256:hash,sizeBytes:3});
    }
    f.raw.objectCount=f.raw.objects.length;f.raw.totalBytes=f.raw.objects.reduce((n,o)=>n+o.sizeBytes,0);
    await expect(prepareReviewStudentManifestRewrites(f.bucket,ws,f.raw)).rejects.toMatchObject({code:'payload_too_large'});
    expect(f.reads).toEqual([]);
  });
});
