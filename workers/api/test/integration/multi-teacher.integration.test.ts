import { expect,it } from 'vitest';
import { exerciseDesktopReview } from './desktop-editor-review.ts';
import { launchAdminBrowser, launchTeacherBrowser } from './teacher-browser-review.ts';
import { execFileSync,spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { getPlatformProxy,unstable_dev } from 'wrangler';
import { createLocalJWKSet,generateKeyPair,exportJWK,SignJWT } from 'jose';
import { verifyWithKeySet } from '../../src/auth/jwt.ts';
import { fileURLToPath } from 'node:url';
import { createOnlineCandidate } from '../../src/online-candidate.ts';
import { refreshReviewUsage } from '../../src/email/review-usage-collector.ts';
import { defaultDeps } from '../../src/deps.ts';
import { createReviewBackupArchive, verifyReviewBackupArchive } from '../../src/services/backup-archive.ts';
import { storeReviewBackupArchive } from '../../src/services/backup-archive-storage.ts';
import { compensateExpiredReviewBackups, compensateReviewBackupArchive } from '../../src/services/backup-archive-cleanup.ts';
import { decryptReviewBackupArchive, encryptReviewBackupArchive, importReviewBackupMasterKey } from '../../src/services/backup-archive-encryption.ts';
import { prepareReviewBackupIntegrityBundle } from '../../src/services/backup-integrity-bundle.ts';
import { buildReviewRestoreRelations } from '../../src/services/backup-restore-relations.ts';
import { executeReviewArchiveRestore, readReviewArchiveRestoreReceipt } from '../../src/db/backup-restore-transaction.ts';
import { restoreReviewEmptyArchive, restoreReviewHistoricalArchive, resumePreparedReviewHistoricalArchive } from '../../src/services/backup-restore-transaction.ts';
import { prepareHeldReviewRestoreObjects, prepareReviewRestoreWriteClaim, reserveReviewRestoreObjects } from '../../src/services/backup-restore-reservations.ts';
import { stageReviewRestoreObjects } from '../../src/services/backup-restore-object-staging.ts';
import { freezeReviewArchiveRestoreWrites } from '../../src/db/backup-restore-reservations.ts';
import { compensateReviewRestoreObjects } from '../../src/services/backup-restore-compensation.ts';
import { finalizePreparedReviewArchiveRestore, prepareReviewRestoreRegistryTransfer } from '../../src/services/backup-restore-registry-transfer.ts';
import { prepareCatalogReviewArchiveRestorePreflight } from '../../src/services/backup-catalog-restore-preflight.ts';
import { readReviewRestoreTargetEvidence } from '../../src/db/workspaces.ts';
import { ApiError } from '../../src/errors.ts';
import { verifyReviewBackupDraftSource } from '../../src/services/backup-draft-source.ts';
import { verifyReviewBackupClosureSource } from '../../src/services/backup-closure-source.ts';
import { verifyReviewBackupStudentManifests } from '../../src/services/backup-student-manifest.ts';
import { verifyReviewBackupPublicationManifests } from '../../src/services/backup-publication-manifest.ts';
import { verifyReviewBackupWorkspaceVersions } from '../../src/services/workspace-version-source.ts';
import { verifyReviewBackupGradingDetails } from '../../src/services/backup-grading-details.ts';
import { verifyReviewBackupDraftIdentities } from '../../src/services/backup-draft-identities.ts';
import { verifyReviewBackupLearningRelations } from '../../src/services/backup-learning-relations.ts';
import { buildReviewRestoreIdPlan } from '../../src/services/backup-restore-id-plan.ts';
import { prepareReviewStudentManifestRewrites } from '../../src/services/backup-student-rewrite.ts';
import { uuidToOpaqueId } from '../../src/storage/opaque-id.ts';

// The existing pinned CLI uses a disposable Auth stack that may issue HS256
// tokens. Verify via the actual Auth user endpoint, then read signed claims.
// Production asymmetric-only verification is NOT changed or bypassed in app.ts.
const enabled=process.env.CLASSTIME_MULTI_TEACHER_INTEGRATION==='1';
const base=process.env.SUPABASE_URL??'';
const publishable=process.env.SUPABASE_PUBLISHABLE_KEY??'';
const secret=process.env.SUPABASE_SECRET_KEY??'';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const prefix='/v1/multi-teacher';
type Row=Record<string,unknown>;
type User={id:string;token:string;sessionId:string;email:string;password:string};
const localFetch:typeof fetch=(input,init)=>{
 const u=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
 if(!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(base)||u.origin!==base||u.username||u.password)throw Error('Non-local endpoint denied');
 return fetch(input,{...init,redirect:'error'});
}
const serverHeaders=():Record<string,string>=>secret.startsWith('eyJ')?{apikey:secret,Authorization:'Bearer '+secret}:{apikey:secret};
function claims(token:string):Row{return JSON.parse(Buffer.from(token.split('.')[1]??'','base64url').toString('utf8')) as Row;}
async function createUser(label:string):Promise<User>{
 const email='ct-multi-'+label+'-'+crypto.randomUUID()+'@example.invalid';
 const password='It-'+crypto.randomUUID();
 const result=await localFetch(base+'/auth/v1/admin/users',{method:'POST',headers:{...serverHeaders(),'Content-Type':'application/json'},body:JSON.stringify({email,password,email_confirm:true})});
 expect(result.status).toBeLessThan(300);await result.body?.cancel();
 return signInFixture(email,password);
}
async function signInFixture(email:string,password:string):Promise<User>{
 const login=await localFetch(base+'/auth/v1/token?grant_type=password',{method:'POST',headers:{apikey:publishable,'Content-Type':'application/json'},body:JSON.stringify({email,password})});
 expect(login.status).toBe(200);
 const b=await login.json() as {access_token:string;user:{id:string}};
 const sessionId=claims(b.access_token).session_id;
 if(!uuid.test(b.user.id)||typeof sessionId!=='string'||!uuid.test(sessionId))throw Error('Invalid local identity');
 return {id:b.user.id,token:b.access_token,sessionId,email,password};
}
async function rpc(name:string,args:Row):Promise<unknown>{
 const r=await localFetch(base+'/rest/v1/rpc/'+name,{method:'POST',headers:{...serverHeaders(),'Content-Type':'application/json','Content-Profile':'api','Accept-Profile':'api'},body:JSON.stringify(args)});
 expect(r.status,name).toBe(200);return r.json();
}
it.skipIf(!enabled)('real disposable Auth/PostgREST multi-teacher lifecycle, no provider IO',async()=>{
 expect(process.env.GITHUB_ACTIONS).toBe('true');
 expect(base).toMatch(/^http:\/\/(127\.0\.0\.1|localhost):\d+$/);
 expect(Boolean(secret&&publishable)).toBe(true);
 const containers=execFileSync('docker',['ps','--filter','name=supabase_db_','--format','{{.Names}}'],{encoding:'utf8'}).trim().split('\n').filter(Boolean);
 expect(containers).toHaveLength(1);
 function sql(input:string){
  return execFileSync('docker',['exec','-i',containers[0]!,'psql','-X','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1','-At'],{input,encoding:'utf8'}).trim();
 }
 expect(sql("select not exists(select 1 from auth.users) and not exists(select 1 from public.workspaces) and to_regprocedure('api.review_teacher_bridge(uuid,uuid,text,uuid,uuid,text)') is not null;")).toBe('t');
 const admin=await createUser('admin'),owner=await createUser('owner'),teacher=await createUser('teacher'),student=await createUser('student');
 sql(`insert into public.user_roles(user_id,role) values('${admin.id}','admin') on conflict do nothing;
 insert into private.classroom_owner(owner_id) values('${admin.id}');
 update public.profiles set display_name='Synthetic collaborator' where id='${teacher.id}';
 update public.service_feature_flags set enabled=true,updated_by='${admin.id}' where code='email_dispatch';`);
 // Only the dedicated local test config, never the project's deploy config.
 const platform=await getPlatformProxy<{CLASSTIME_STORAGE:R2Bucket}>({
  configPath:fileURLToPath(new URL('./wrangler.r2-review.jsonc',import.meta.url).href),
  persist:false,remoteBindings:false
 });
 let browser:Awaited<ReturnType<typeof launchTeacherBrowser>>|undefined;
 let adminBrowser:Awaited<ReturnType<typeof launchAdminBrowser>>|undefined;
 try {
 const bucket=platform.env.CLASSTIME_STORAGE;
 let code='',mailCount=0,lastChallengeId='';
 // The full versioned candidate, not the historical 33-source baseline,
 // must back this lifecycle. Use synthetic provider aggregates only.
 expect(sql("select to_regclass('private.review_email_usage_source') is not null and to_regclass('private.multi_teacher_promotion') is not null and not exists(select 1 from private.multi_teacher_promotion) and private.review_email_account_budget(clock_timestamp())='disabled';")).toBe('t');
 const usageScope={account:'synthetic-lifecycle',environment:'review'};
 const usageCredential='re_'+'x'.repeat(32);
 const usageHash=createHash('sha256').update(usageCredential).digest('hex');
 sql("insert into private.review_email_usage_source(account_label,environment_label,credential_sha256) values('synthetic-lifecycle','review','"+usageHash+"');");
 const refreshUsage=()=>refreshReviewUsage({
  scope:usageScope,credential:usageCredential,credentialSha256:usageHash,
  writer:{
   async begin(scope,hash){
    expect(scope).toEqual(usageScope);expect(hash).toBe(usageHash);
    const generation=sql("select private.review_begin_email_usage('synthetic-lifecycle','review','"+usageHash+"');");
    expect(generation).toMatch(uuid);
    return generation;
   },
   async finish(generation,sample){
    expect(generation).toMatch(uuid);
    expect(sample.daily_used).toBe(mailCount);
    expect(sample.monthly_used).toBe(mailCount);
    for(const reset of [sample.daily_reset_at,sample.monthly_reset_at])expect(reset).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    return sql("select private.review_finish_email_usage('"+generation+"',"+sample.daily_used+",100,"+sample.monthly_used+",3000,'"+sample.daily_reset_at+"','"+sample.monthly_reset_at+"');")==='t';
   },
  },
  async fetchUsage(url,init){
   expect(url).toBe('https://api.resend.com/usage');
   expect(init.method).toBe('GET');
   expect(init.redirect).toBe('error');
   expect(sql("select private.review_email_account_budget(clock_timestamp());")).toBe('disabled');
   const now=Date.now();
   return Response.json({object:'usage',emails:{
    daily:{used:mailCount,limit:100,resets_at:new Date(now+12*3600000).toISOString()},
    monthly:{used:mailCount,limit:3000,resets_at:new Date(now+10*86400000).toISOString()},
   }});
  },
 });

 const app=createOnlineCandidate({
  rateLimit:async()=>true,fetch:localFetch,
  async verifyAccessToken(token){
   const r=await localFetch(base+'/auth/v1/user',{headers:{apikey:publishable,Authorization:'Bearer '+token}});
   if(!r.ok){await r.body?.cancel();throw new ApiError('unauthorized');}
   const identity=await r.json() as {id:string};
   const p=claims(token),sub=p.sub,sessionId=p.session_id,exp=p.exp;
   if(sub!==identity.id||typeof sub!=='string'||!uuid.test(sub)||typeof sessionId!=='string'||!uuid.test(sessionId)||typeof exp!=='number'||exp<=Date.now()/1000||p.role!=='authenticated')throw new ApiError('unauthorized');
   let passwordAuthenticatedAt:number|undefined;
   if(p.is_anonymous===false&&p.client_id===undefined&&typeof p.iat==='number'&&Array.isArray(p.amr)){
    for(const amr of p.amr){if(amr?.method==='password'&&Number.isSafeInteger(amr.timestamp)&&amr.timestamp>0&&amr.timestamp<=p.iat)passwordAuthenticatedAt=Math.max(passwordAuthenticatedAt??0,amr.timestamp);}
   }
   return {sub,sessionId,exp,...(passwordAuthenticatedAt===undefined?{}:{passwordAuthenticatedAt})};
  },
 },{secretHex:'01'.repeat(32),send:async input=>{
  if(input.recipient!==admin.email||!uuid.test(input.challengeId))throw Error('Unexpected local mail fixture');
  const sessionId=sql(`select session_id from private.review_admin_email_challenges where id='${input.challengeId}' and user_id='${admin.id}';`);
  if(!uuid.test(sessionId))throw Error('Missing local challenge session');
  const permit={p_kind:'admin',p_entity_id:input.challengeId,p_attempt:1,p_actor_id:admin.id,p_session_id:sessionId,p_recipient_hash:createHash('sha256').update(input.recipient).digest('hex'),p_cap:85};
  if(mailCount===0){
   expect(await rpc('review_email_send_permit',permit)).toBe('disabled');
   expect(sql("select count(*) from private.review_email_send_permits;")).toBe('0');
  }
  expect(await refreshUsage()).toBe(true);
  expect(await rpc('review_email_send_permit',permit)).toBe('allowed');
  expect(await rpc('review_email_send_permit',permit)).toBe('duplicate');
  expect(await rpc('review_bind_admin_provider',{p_actor_id:admin.id,p_session_id:sessionId,p_challenge_id:input.challengeId,p_provider_message_id:'fixture-'+crypto.randomUUID()})).toBe(true);
  code=input.code;lastChallengeId=input.challengeId;mailCount++;return true;
 }});
 const bindings={CLASSTIME_STORAGE:bucket,SUPABASE_URL:base,SUPABASE_PUBLISHABLE_KEY:publishable,SUPABASE_SECRET_KEY:secret,PRIVATE_CLASSROOM_OWNER_ID:admin.id,API_VERSION:'1.0',BUILD_COMMIT:'integration',MIN_CLIENT_VERSION:'2.0.0',RECOMMENDED_CLIENT_VERSION:'2.0.1',MAINTENANCE_MODE:'false'} as unknown as Env;
 async function request(user:User,path:string,status:number,method='GET',body?:unknown,extra:Record<string,string>={}){
  const json=body===undefined?undefined:JSON.stringify(body);
  const r=await app.request(path,{method,headers:{Authorization:'Bearer '+user.token,...extra,...(json===undefined?{}:{'Content-Type':'application/json','Content-Length':String(Buffer.byteLength(json))})},...(json===undefined?{}:{body:json})},bindings);
  expect(r.status,method+' '+path).toBe(status);
  return r;
 }
 const appId=async(user:User)=>((await (await request(user,prefix+'/application',200,'POST',{})).json()) as {data:{id:string}}).data.id;
 const a=await appId(owner),b=await appId(teacher);
 let browserApplicant:{user:User;applicationId:string}|undefined;
 if(process.env.CLASSTIME_BROWSER_REVIEW==='1'){
  const applicant=await createUser('browser');
  browser=await launchTeacherBrowser({base,publishable,email:applicant.email,password:applicant.password,
   dispatch:async(path,init)=>app.request(path,init,bindings)});
  const pending=await (await request(applicant,prefix+'/application',200)).json() as {data:{status:string;id:string}};
  expect(pending.data.status).toBe('pending');
  expect(uuid.test(pending.data.id)).toBe(true);
  browserApplicant={user:applicant,applicationId:pending.data.id};
 }
 await request(owner,'/v1/workspaces',403);
 await request(admin,prefix+'/admin/applications/'+a+'/decision',403,'POST',{decision:'approved'});
 const environmentId=crypto.randomUUID();
 const restorePath=prefix+'/admin/restores';
 await request(admin,restorePath+'/list',403,'POST',{});
 const issue=await request(admin,prefix+'/admin/email/issue',200,'POST',{});
 const challengeId=((await issue.json()) as {data:{challengeId:string}}).data.challengeId;
 expect(mailCount).toBe(1);
 const wrong=code==='000000'?'000001':'000000';
 expect(await (await request(admin,prefix+'/admin/email/verify',200,'POST',{challengeId,code:wrong})).json()).toEqual({data:{verified:false}});
 expect(await (await request(admin,prefix+'/admin/email/verify',200,'POST',{challengeId,code})).json()).toEqual({data:{verified:true}});
 await request(admin,restorePath+'/list',403,'POST',{});
 sql(`insert into private.review_restore_operator_scope values('${admin.id}','${environmentId}');`);
 for(const id of [a,b])await request(admin,prefix+'/admin/applications/'+id+'/decision',200,'POST',{decision:'approved'});
 if(browser&&browserApplicant){
  const {user:applicant,applicationId}=browserApplicant;
  const rejected=await createUser('browser-rejection');
  const rejectedId=await appId(rejected);
  sql(`update public.profiles set display_name='Synthetic browser approval' where id='${applicant.id}';
       update public.profiles set display_name='Synthetic browser rejection' where id='${rejected.id}';`);
  sql(`begin;
    create temporary table admin_page_fixture on commit drop as
    select gen_random_uuid() id from generate_series(1,21);
    insert into auth.users(id,email,email_confirmed_at)
    select id,id::text||'@example.invalid',now() from admin_page_fixture;
    update public.profiles set display_name='Synthetic browser page' where id in (select id from admin_page_fixture);
    insert into private.teacher_applications(applicant_id) select id from admin_page_fixture;
    commit;`);
  // Move only this disposable fixture's first challenge past the real cooldown.
  const ageChallenge=(id:string)=>{
   if(!uuid.test(id))throw Error('Invalid disposable challenge ID');
   expect(sql(`with aged as (update private.review_admin_email_challenges
    set issued_at_ms=issued_at_ms-360000,expires_at_ms=expires_at_ms-360000
    where id='${id}' and user_id='${admin.id}' returning id) select id from aged;`)).toBe(id);
  };
  ageChallenge(challengeId);

  let browserAdmin:User|undefined;
  let adminDenials=0;
  adminBrowser=await launchAdminBrowser({base,publishable,email:admin.email,password:admin.password,
   dispatch:async(path,init)=>{
    const response=await app.request(path,init,bindings);
    if(path===prefix+'/admin/email/issue'){
     if(response.status===403)adminDenials++;
     if(response.status===200){
      const token=new Headers(init.headers).get('Authorization')?.slice(7);
      if(!token)throw Error('Missing browser session');
      const {sub,session_id}=claims(token);
      if(sub!==admin.id||typeof session_id!=='string'||!uuid.test(session_id)||session_id===admin.sessionId)
       throw Error('Unexpected local browser session');
      browserAdmin={...admin,token,sessionId:session_id};
      if(mailCount===3)adminBrowser?.send(code);
     }
    }
    return response;
   }},[student,teacher]);
  await adminBrowser.wait('REVIEW_ADMIN_EXPIRE_CODE');
  expect(adminDenials).toBe(2);
  expect(mailCount).toBe(2);
  ageChallenge(lastChallengeId);
  adminBrowser.send(code);
  await adminBrowser.wait('REVIEW_ADMIN_CODE_REJECTED');
  await adminBrowser.wait('REVIEW_ADMIN_APPROVED');
  await browser.approveObserved();
  adminBrowser.send('approval-observed');
  await adminBrowser.wait('REVIEW_ADMIN_DECISIONS');
  if(!browserAdmin)throw Error('Missing verified browser identity');
  expect(mailCount).toBe(3);

  const replay=await request(browserAdmin,prefix+'/admin/email/verify',200,'POST',{challengeId:lastChallengeId,code});
  expect(await replay.json()).toEqual({data:{verified:false}});
  code='';
  expect(sql(`select count(*) from private.teacher_applications where decided_by='${admin.id}' and
    ((id='${applicationId}' and status='approved') or (id='${rejectedId}' and status='rejected'));`)).toBe('2');
  await browser.dispose();
  browser=undefined;

  const statusPath=prefix+'/admin/teachers/'+applicant.id+'/status';
  expect(sql(`select status from private.approved_teachers where user_id='${applicant.id}';`)).toBe('revoked');
  await request(applicant,'/v1/workspaces',403);
  await request(browserAdmin,statusPath,409,'PATCH',{status:'active'});
  expect(sql(`select action from public.audit_logs where actor_kind='admin' and actor_user_id='${admin.id}'
    and result='success' and target_id in ('${applicationId}','${rejectedId}','${applicant.id}') order by action;`)).toBe([
     'teacher.application.approved','teacher.application.rejected','teacher.status.active.revoked','teacher.status.active.suspended','teacher.status.suspended.active'
    ].join('\n'));
  const browserSession=browserAdmin.sessionId;
  expect(sql(`with aged as (update private.review_admin_email_proofs
    set verified_at=verified_at-interval '1 hour',expires_at=expires_at-interval '1 hour'
    where session_id='${browserSession}' and user_id='${admin.id}' returning session_id) select session_id from aged;`)).toBe(browserSession);
  await request(browserAdmin,statusPath,403,'PATCH',{status:'active'});
  await request(browserAdmin,restorePath+'/list',403,'POST',{});
  adminBrowser.send('expired-proof');
  await adminBrowser.complete();
  await request(browserAdmin,prefix+'/admin/applications',401);
  await adminBrowser.dispose();
  adminBrowser=undefined;
 }
 const created=await request(owner,'/v1/workspaces',201,'POST',{title:'Lifecycle integration'},{'Idempotency-Key':crypto.randomUUID()});
 const ws=((await created.json()) as {data:{id:string;draftRevision:number}}).data;
 expect(uuid.test(ws.id)).toBe(true);
 const root='/v1/workspaces/'+ws.id;
 await request(teacher,root,404);
 expect(await (await request(owner,prefix+'/courses/'+ws.id+'/teachers/search',200,'POST',{query:'Synthetic'})).json()).toEqual({data:{status:'ok',items:[{id:teacher.id,displayName:'Synthetic collaborator'}]}});
 const rosterPath=prefix+'/courses/'+ws.id+'/teachers/list';
 const invitePath=prefix+'/courses/'+ws.id+'/invitations';
 const invited=await request(owner,invitePath,200,'POST',{teacherId:teacher.id});
 const invitation=((await invited.json()) as {data:{id:string}}).data.id;
 await request(teacher,root,404);
 await request(student,prefix+'/invitations',403);
 // A repeated owner request must return the same invitation. Only its
 // intended recipient can accept and only the owner can inspect the roster.
 const respondPath=prefix+'/invitations/'+invitation+'/response';
 expect(await (await request(owner,invitePath,200,'POST',{teacherId:teacher.id})).json())
   .toMatchObject({data:{id:invitation}});
 for(const actor of [owner,student])await request(actor,respondPath,404,'POST',{decision:'accepted'});
 expect(await (await request(teacher,prefix+'/invitations',200)).json())
   .toMatchObject({data:{items:[{id:invitation,workspaceId:ws.id,inviterId:owner.id}]}});
 expect(await (await request(owner,rosterPath,200,'POST',{})).json())
   .toMatchObject({data:{items:[{id:invitation,teacherId:teacher.id,status:'pending'}]}});
 for(let attempt=0;attempt<2;attempt++){
   expect(await (await request(teacher,respondPath,200,'POST',{decision:'accepted'})).json())
     .toEqual({data:{status:'accepted'}});
 }
 expect(sql(`select count(*) from public.audit_logs where target_type='teacher_invitation'
   and target_id='${invitation}' and action='classroom.teacher.accepted';`)).toBe('1');
 expect(await (await request(teacher,prefix+'/invitations',200)).json()).toMatchObject({data:{items:[]}});
 for(const actor of [teacher,student])await request(actor,rosterPath,403,'POST',{});
 await request(teacher,invitePath,404,'POST',{teacherId:owner.id});
 await request(teacher,prefix+'/invitations/'+invitation,404,'DELETE');
 expect(await (await request(owner,rosterPath,200,'POST',{})).json())
   .toMatchObject({data:{items:[{id:invitation,teacherId:teacher.id,status:'accepted',eligible:true}]}});
 expect(await (await request(teacher,root,200)).json()).toMatchObject({data:{id:ws.id,permissions:['edit','grade']}});
 const headers={'If-Match':'"'+ws.draftRevision+'"','Idempotency-Key':crypto.randomUUID()};
 const draft={changes:[{op:'upsert',entity:'lesson',legacyId:'l1',fields:{title:'Lesson',position:0}}]};
 await request(teacher,root+'/draft',200,'PATCH',draft,headers);
 const revisionAfter=((await (await request(teacher,root,200)).json()) as {data:{draftRevision:number}}).data.draftRevision;
 expect(revisionAfter).toBeGreaterThan(ws.draftRevision);
 // Node has no Workers Cache API. A duplicate must fail on stale If-Match
 // without another mutation; the workerd unit suite tests cached 200 replay.
 const duplicate=await request(teacher,root+'/draft',409,'PATCH',draft,headers);
 expect(await duplicate.json()).toMatchObject({error:{code:'revision_conflict'}});
 expect(await (await request(teacher,root,200)).json()).toMatchObject({data:{draftRevision:revisionAfter}});
 await request(teacher,root+':clone',404,'POST',{}, {'Idempotency-Key':crypto.randomUUID()});
 await request(teacher,root,404,'DELETE');
 await request(teacher,root+'/gradebook',200);
 // A collaborator writes a private material object through real SQL and the
 // local workerd-backed R2 binding; student and revoked access must not leak.
 const payload=new TextEncoder().encode('Synthetic private material');
 const sha=createHash('sha256').update(payload).digest('hex');
 const reservedKey=crypto.randomUUID(),pendingKey=crypto.randomUUID();
 const uploadBody={purpose:'private_material',sizeBytes:payload.byteLength,sha256:sha,scope:{workspaceId:ws.id}};
 async function reserve(key:string){
  const r=await request(teacher,'/v1/storage/uploads',201,'POST',uploadBody,{'Idempotency-Key':key});
  return ((await r.json()) as {data:{uploadId:string}}).data.uploadId;
 }
 async function put(user:User,uploadId:string,expected:number,bytes:Uint8Array=payload){
  const r=await app.request('/v1/storage/uploads/'+uploadId,{method:'PUT',headers:{Authorization:'Bearer '+user.token,'Content-Type':'application/octet-stream','Content-Length':String(bytes.byteLength)},body:new Uint8Array(bytes).buffer},bindings);
  expect(r.status,'PUT storage reservation').toBe(expected);return r;
 }
 const uploadId=await reserve(reservedKey);
 const stored=((await (await put(teacher,uploadId,200)).json()) as {data:{objectId:string;status:string;sha256:string}}).data;
 expect(stored).toMatchObject({status:'ready',sha256:sha});
 const objectPath='/v1/storage/objects/'+stored.objectId;
 const objectKey='workspaces/'+ws.id+'/private/materials/'+reservedKey;
 expect(await (await bucket.get(objectKey))?.text()).toBe(new TextDecoder().decode(payload));
 const read=await request(teacher,objectPath,200);
 expect(read.headers.get('Cache-Control')).toBe('private, no-store');
 expect(new Uint8Array(await read.arrayBuffer())).toEqual(payload);
 const etag={'If-None-Match':'"'+sha+'"'};
 await request(teacher,objectPath,304,'GET',undefined,etag);
 await request(student,objectPath,404);
 await request(student,objectPath,404,'GET',undefined,etag);
 // Different content avoids deduplication. Leave a reserved object unfinished.
 const pendingBytes=new TextEncoder().encode('Synthetic pending material');
 const pendingBody={...uploadBody,sizeBytes:pendingBytes.byteLength,sha256:createHash('sha256').update(pendingBytes).digest('hex')};
 const pending=((await (await request(teacher,'/v1/storage/uploads',201,'POST',pendingBody,{'Idempotency-Key':pendingKey})).json()) as {data:{uploadId:string}}).data.uploadId;
 const pendingObjectKey='workspaces/'+ws.id+'/private/materials/'+pendingKey;
 expect(await bucket.head(pendingObjectKey)).toBeNull();
 const submissionId=crypto.randomUUID(),problemId=crypto.randomUUID();
 const closureParent=crypto.randomUUID();
 const closureChild=crypto.randomUUID();
 const closureParentKey='workspaces/'+ws.id+'/versions/'+closureParent;
 const closureChildKey='workspaces/'+ws.id+'/student/files/'+closureChild;
 const closureBytes=new TextEncoder().encode('closure-child');
 const closureSha=createHash('sha256').update(closureBytes).digest('hex');
 await bucket.put(closureParentKey,payload);
 await bucket.put(closureChildKey,closureBytes);
 const historicalBytes=new TextEncoder().encode('fixture-v1');
 const historicalSha=createHash('sha256').update(historicalBytes).digest('hex');
 sql(`do $fixture$
 declare w uuid:='${ws.id}'; teacher uuid:='${owner.id}'; student uuid:='${student.id}';
  l uuid:=gen_random_uuid(); p uuid:='${problemId}'; snap uuid:=gen_random_uuid(); rev bigint;
  e uuid;
  a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid();
  sha text:='${historicalSha}'; student_key text; private_key text; join_digest text:=repeat('b',64);
 begin
  insert into public.lessons(id,workspace_id,title,position) values(l,w,'Synthetic grading lesson',9);
  insert into public.problems(id,workspace_id,lesson_id,title,problem_type,language,points,position)
    values(p,w,l,'Synthetic grading problem','console','python',10,1);
  select draft_revision into strict rev from public.workspaces where id=w;
  student_key:='published/'||w||'/'||snap||'/student/'||a;
  private_key:='published/'||w||'/'||snap||'/private/'||b;
  perform api.reserve_storage_object(teacher,a,'publication_student',10,sha,w,null,student_key);
  perform api.complete_storage_object(teacher,a,10,sha);
  perform api.reserve_storage_object(teacher,b,'publication_private',10,sha,w,null,private_key);
  perform api.complete_storage_object(teacher,b,10,sha);
  -- Finalize dependencies before referencing any manifest. The real
  -- immutability triggers must stay enabled for normal fixture creation.
  perform api.reserve_storage_object(teacher,'${closureParent}','workspace_version',${payload.byteLength},'${sha}',w,null,'${closureParentKey}');
  perform api.complete_storage_object(teacher,'${closureParent}',${payload.byteLength},'${sha}');
  perform api.reserve_storage_object(teacher,'${closureChild}','workspace_file',${closureBytes.byteLength},'${closureSha}',w,null,'${closureChildKey}');
  perform api.complete_storage_object(teacher,'${closureChild}',${closureBytes.byteLength},'${closureSha}');
  insert into public.storage_object_dependencies(parent_key,child_key) values
    ('${closureParentKey}','${closureChildKey}');
  insert into public.storage_object_dependencies(parent_key,child_key) values
    (private_key,'${closureParentKey}'),(student_key,'${closureChildKey}');
  insert into public.workspace_versions(workspace_id,draft_revision,object_key,created_by,retain_until,label)
    values(w,rev,'${closureParentKey}',teacher,now()+interval '1 day','closure-test');
  perform * from api.create_publication_snapshot(teacher,w,rev,student_key,sha,private_key,sha,
    jsonb_build_array(jsonb_build_object('problemId',p,'gradingVersion',1)),array[]::text[]);
  perform * from api.set_publication_state(teacher,w,'publish',snap,false,true,null,null,null);
  perform * from api.issue_join_code(teacher,w,join_digest,null,true);
  e:=(api.join_publication(student,join_digest)->'enrollment'->>'id')::uuid;
  perform * from api.update_enrollment_status(teacher,w,e,'active');
  perform api.upsert_student_progress(student,e,p,snap,0,'in_progress',0,null,null,false);
 end $fixture$;`);
 const historicalKeys=sql(`select object_key from public.storage_objects where workspace_id='${ws.id}' and purpose in ('publication_student','publication_private') order by object_key;`).split('\n').filter(Boolean);
 expect(historicalKeys).toHaveLength(2);
 for(const key of historicalKeys) await bucket.put(key,historicalBytes);
 const enrollmentId=sql(`select id from public.enrollments where workspace_id='${ws.id}' and student_id='${student.id}';`);
 expect(uuid.test(enrollmentId)).toBe(true);
 const snapshotId=sql(`select id from public.publication_snapshots where workspace_id='${ws.id}';`);
 expect(uuid.test(snapshotId)).toBe(true);
 // Existing authorized enrollment with a non-JSON historical root fails
 // closed for metadata and direct download, including conditional requests.
 const oldPublicKey=historicalKeys.find(k=>k.includes('/student/'))!;
 const oldPublicPath='/v1/storage/objects/'+uuidToOpaqueId(oldPublicKey.split('/').at(-1)!);
 const oldLessonPath='/v1/enrollments/'+enrollmentId+'/lesson';
 for(const url of [oldPublicPath,oldLessonPath]){
   await request(student,url,404);
   await request(student,url,404,'GET',undefined,{'If-None-Match':'"'+historicalSha+'"'});
 }
 const studentFileId=crypto.randomUUID(),manifestId=crypto.randomUUID();
 const studentFileKey='student-progress/'+ws.id+'/'+enrollmentId+'/'+problemId+'/'+studentFileId;
 const studentFileBytes=new TextEncoder().encode('print(42)');
 const studentFileSha=createHash('sha256').update(studentFileBytes).digest('hex');
 const manifestKey='submissions/'+ws.id+'/'+enrollmentId+'/'+problemId+'/'+submissionId+'/'+manifestId;
 const manifestBytes=new TextEncoder().encode(JSON.stringify({
   format:'classtime.manifest',version:1,kind:'submission',workspaceId:ws.id,enrollmentId,problemId,snapshotId,
   gradingVersion:1,createdAt:new Date().toISOString(),
   files:[{fileId:'synthetic-code',path:'main.py',origin:'starter',objectId:uuidToOpaqueId(studentFileId),
     sha256:studentFileSha,sizeBytes:studentFileBytes.byteLength,encoding:'utf-8'}],
   sourceEdits:{},studentProject:{files:[],folders:[]},externalProject:null,quizAnswer:null,
 }));
 const manifestSha=createHash('sha256').update(manifestBytes).digest('hex');
 const draftManifestId=crypto.randomUUID();
 const draftManifestKey='student-progress/'+ws.id+'/'+enrollmentId+'/'+problemId+'/'+draftManifestId;
 const draftManifestBytes=new TextEncoder().encode(JSON.stringify({...JSON.parse(new TextDecoder().decode(manifestBytes)),kind:'student_draft'}));
 const draftManifestSha=createHash('sha256').update(draftManifestBytes).digest('hex');
 await bucket.put(draftManifestKey,draftManifestBytes);
 await bucket.put(studentFileKey,studentFileBytes);
 await bucket.put(manifestKey,manifestBytes);
 sql(`do $submission$
 begin
  perform api.reserve_storage_object('${student.id}','${studentFileId}','student_draft',${studentFileBytes.byteLength},'${studentFileSha}','${ws.id}',null,'${studentFileKey}');
  perform api.complete_storage_object('${student.id}','${studentFileId}',${studentFileBytes.byteLength},'${studentFileSha}');
  perform api.reserve_storage_object('${student.id}','${draftManifestId}','student_draft',${draftManifestBytes.byteLength},'${draftManifestSha}','${ws.id}',null,'${draftManifestKey}');
  perform api.complete_storage_object('${student.id}','${draftManifestId}',${draftManifestBytes.byteLength},'${draftManifestSha}');
  perform api.upsert_student_progress('${student.id}','${enrollmentId}','${problemId}','${snapshotId}',null,'in_progress',0,'${draftManifestId}',array['${studentFileId}'::uuid],true);
  perform api.upsert_student_progress('${student.id}','${enrollmentId}','${problemId}','${snapshotId}',null,'in_progress',1,null,null,true);
  perform api.reserve_storage_object('${student.id}','${manifestId}','submission',${manifestBytes.byteLength},'${manifestSha}','${ws.id}',null,'${manifestKey}');
  perform api.complete_storage_object('${student.id}','${manifestId}',${manifestBytes.byteLength},'${manifestSha}');
  perform api.submit('${student.id}','${enrollmentId}','${problemId}','${snapshotId}',gen_random_uuid(),'${manifestId}','${manifestSha}',${manifestBytes.byteLength},array['${studentFileId}'::uuid]);
 end $submission$;`);
 historicalKeys.push(studentFileKey,manifestKey,draftManifestKey);
 const submissionPath=root+'/submissions/'+submissionId;
 const runPath=submissionPath+'/grading-runs';
 const runBody={outcome:'completed',score:10,passed:true,engineVersion:'f3e-synthetic',
  tests:[{testRef:'hidden-fixture',visibility:'hidden',outcome:'passed',earnedPoints:10,maxPoints:10}],
  recordAsOfficialGrade:true,expectedRevision:'0'};
 const runKey={'Idempotency-Key':crypto.randomUUID()};
 const ungradedDetail=await (await request(teacher,submissionPath,200)).json();
 expect(ungradedDetail).toMatchObject({data:{gradeRevision:'0',gradeCellOfficial:null}});
 await request(student,submissionPath,404);
 const {expectedRevision:_missingRunRevision,...missingRunRevision}=runBody;
 const newKey=()=>({'Idempotency-Key':crypto.randomUUID()});
 await request(teacher,runPath,400,'POST',missingRunRevision,newKey());
 for(const expectedRevision of [0,'','-1','00','9223372036854775808']){
   await request(teacher,runPath,400,'POST',{...runBody,expectedRevision},newKey());
 }
 const runJson=JSON.stringify(runBody);
 const concurrentRuns=await Promise.all([0,1].map(()=>app.request(runPath,{
   method:'POST',headers:{Authorization:'Bearer '+teacher.token,...runKey,
     'Content-Type':'application/json','Content-Length':String(Buffer.byteLength(runJson))},
   body:runJson
 },bindings)));
 expect(concurrentRuns.map(r=>r.status).sort()).toEqual([200,201]);
 const initialRuns=await Promise.all(concurrentRuns.map(r=>r.json()));
 const runResult=initialRuns[0];
 expect(initialRuns[1]).toEqual(runResult);
 expect(runResult).toMatchObject({data:{graderUserId:teacher.id,submissionId,score:10,officialGrade:{submissionId,recordedBy:teacher.id,score:10}}});
 expect(await (await request(teacher,runPath,200,'POST',runBody,runKey)).json()).toEqual(runResult);
 const manualPath=submissionPath+'/grades';
 const detailAfterRun=await (await request(teacher,submissionPath,200)).json() as {data:{gradeRevision:string}};
 expect(detailAfterRun).toMatchObject({data:{gradeCellOfficial:{submissionId,score:10,maxPoints:10,passed:true}}});
 const manualBody={score:8,passed:true,reason:'Synthetic manual adjustment',expectedRevision:detailAfterRun.data.gradeRevision};
 const missingRevision={score:8,passed:true,reason:'Synthetic missing revision'};
 await request(teacher,manualPath,400,'POST',missingRevision,{'Idempotency-Key':crypto.randomUUID()});
 await request(teacher,manualPath,400,'POST',{...missingRevision,expectedRevision:'9223372036854775808'},{'Idempotency-Key':crypto.randomUUID()});
 await request(teacher,manualPath,400,'POST',{...missingRevision,expectedRevision:0},{'Idempotency-Key':crypto.randomUUID()});
 expect(await (await request(teacher,manualPath,409,'POST',{...missingRevision,expectedRevision:'0'},{'Idempotency-Key':crypto.randomUUID()})).json()).toMatchObject({error:{code:'revision_conflict'}});
 const manualKey={'Idempotency-Key':crypto.randomUUID()};
 // Two concurrent HTTP requests with the same key must create one grade and
 // one audit event even without a Workers Cache API.
 const manualJson=JSON.stringify(manualBody);
 const manualResponses=await Promise.all([0,1].map(()=>app.request(manualPath,{
   method:'POST',headers:{Authorization:'Bearer '+teacher.token,...manualKey,
     'Content-Type':'application/json','Content-Length':String(Buffer.byteLength(manualJson))},
   body:manualJson
 },bindings)));
 expect(manualResponses.map(r=>r.status).sort()).toEqual([200,201]);
 const manualResults=await Promise.all(manualResponses.map(r=>r.json()));
 expect(manualResults[0]).toMatchObject({data:{recordedBy:teacher.id,submissionId,score:8}});
 expect(manualResults[1]).toEqual(manualResults[0]);
 expect(await (await request(teacher,manualPath,200,'POST',manualBody,manualKey)).json()).toEqual(manualResults[0]);
 expect(await (await request(teacher,manualPath,409,'POST',{...manualBody,score:7},manualKey)).json())
   .toMatchObject({error:{code:'idempotency_conflict'}});
 expect(sql(`select count(*) from public.grades where submission_id='${submissionId}' and source='manual';`)).toBe('1');
 expect(sql(`select count(*) from private.review_manual_grade_receipts where submission_id='${submissionId}';`)).toBe('1');
 expect(sql("select not has_function_privilege('anon','api.review_record_manual_grade(uuid,uuid,uuid,uuid,uuid,numeric,boolean,text,bigint)','EXECUTE') and not has_function_privilege('authenticated','api.review_record_manual_grade(uuid,uuid,uuid,uuid,uuid,numeric,boolean,text,bigint)','EXECUTE') and has_function_privilege('service_role','api.review_record_manual_grade(uuid,uuid,uuid,uuid,uuid,numeric,boolean,text,bigint)','EXECUTE') and not has_table_privilege('service_role','private.review_manual_grade_receipts','INSERT') and not has_table_privilege('service_role','private.review_manual_grade_receipts','SELECT');")).toBe('t');
 expect(await (await request(owner,root+'/gradebook',200)).json())
  .toMatchObject({data:{students:[{officialScoreTotal:8}]}});
 // A second independent Auth session sees the same official grade and
 // progress without receiving teacher-only details or gaining staff access.
 const secondDevice=await signInFixture(student.email,student.password);
 expect(secondDevice.id).toBe(student.id);
 expect(secondDevice.sessionId).not.toBe(student.sessionId);
 const enrollmentRoot='/v1/enrollments/'+enrollmentId;
 const studentSubmission=enrollmentRoot+'/submissions/'+submissionId;
 const progressPath=enrollmentRoot+'/progress/'+problemId;
 const studentDetail=await request(student,studentSubmission,200);
 const studentText=await studentDetail.text();
 expect(studentText).not.toContain('hidden-fixture');
 expect(studentText).not.toContain('detailsObjectId');
 expect(studentText).not.toContain('gradingRuns');
 const studentResult=JSON.parse(studentText);
 expect(studentResult).toMatchObject({data:{id:submissionId,enrollmentId,officialGrade:{score:8,source:'manual'}}});
 expect(await (await request(secondDevice,studentSubmission,200)).json()).toEqual(studentResult);
 const progress=await (await request(student,progressPath,200)).json();
 expect(progress).toMatchObject({data:{enrollmentId,problemId,snapshotId,workspaceId:ws.id}});
 expect(await (await request(secondDevice,progressPath,200)).json()).toEqual(progress);
 await request(secondDevice,submissionPath,404);
 await request(secondDevice,root+'/gradebook',404);
 await request(teacher,studentSubmission,404);
 expect(sql(`select count(*) from public.audit_logs where actor_user_id='${teacher.id}'
  and target_id='${submissionId}' and action='grade.manual_override' and result='success';`)).toBe('1');
 // F3f-1b: the strict revision RPC is still a review-only DB contract.
 // Two distinct actors and request IDs race on the same logical grade cell.
 const gradeScope=(user:User)=>({p_actor_id:user.id,p_session_id:user.sessionId,
   p_workspace_id:ws.id,p_submission_id:submissionId});
 const readRevision=async(user:User)=>await rpc('review_read_grade_revision',gradeScope(user)) as {status:string;revision?:string};
 const priorRevision=await readRevision(owner);
 expect(priorRevision.status).toBe('ok');
 expect(priorRevision.revision).toMatch(/^[1-9][0-9]*$/);
 expect(await readRevision(teacher)).toEqual(priorRevision);
 const displayed=await (await request(owner,submissionPath,200)).json();
 expect(displayed).toMatchObject({data:{gradeRevision:priorRevision.revision,gradeCellOfficial:{submissionId,score:8}}});
 expect(await readRevision(student)).toEqual({status:'denied'});
 expect(await rpc('review_read_grade_revision',{...gradeScope(owner),p_session_id:teacher.sessionId})).toEqual({status:'denied'});
 const writes=[owner,teacher].map((user,i)=>({...gradeScope(user),p_request_id:crypto.randomUUID(),
   p_score:6+i,p_passed:true,p_reason:'Synthetic revision race',p_expected_revision:priorRevision.revision}));
 const raceBodies=writes.map(w=>({score:w.p_score,passed:w.p_passed,reason:w.p_reason,expectedRevision:w.p_expected_revision}));
 const raceResponses=await Promise.all([owner,teacher].map((user,i)=>{
   const body=JSON.stringify(raceBodies[i]);
   return app.request(manualPath,{method:'POST',headers:{Authorization:'Bearer '+user.token,
     'Idempotency-Key':writes[i]!.p_request_id,'Content-Type':'application/json','Content-Length':String(Buffer.byteLength(body))},body},bindings);
 }));
 expect(raceResponses.map(r=>r.status).sort()).toEqual([201,409]);
 const winner=raceResponses.findIndex(r=>r.status===201);
 const raceResults=await Promise.all(raceResponses.map(r=>r.json()));
 const loser=1-winner;
 const afterRevision=await readRevision(owner);
 expect(afterRevision.status).toBe('ok');
 expect(BigInt(afterRevision.revision!)).toBeGreaterThan(BigInt(priorRevision.revision!));
 expect(raceResults[loser]).toMatchObject({error:{code:'revision_conflict'}});
 expect(raceResults[winner]).toMatchObject({data:{score:6+winner}});
 const replay=await request([owner,teacher][winner]!,manualPath,200,'POST',raceBodies[winner],{'Idempotency-Key':writes[winner]!.p_request_id});
 expect(await replay.json()).toEqual(raceResults[winner]);
 expect(await rpc('review_record_manual_grade',{...writes[winner],p_expected_revision:afterRevision.revision})).toEqual({status:'conflict'});
 expect(await rpc('review_record_manual_grade',{...writes[loser],p_request_id:crypto.randomUUID()})).toEqual({status:'stale',revision:afterRevision.revision});
 expect(sql(`select count(*) from public.grades where submission_id='${submissionId}' and source='manual';`)).toBe('2');
 expect(sql(`select count(*) from public.audit_logs where target_id='${submissionId}' and action='grade.manual_override' and result='success';`)).toBe('2');
 expect(await (await request(owner,root+'/gradebook',200)).json()).toMatchObject({data:{students:[{officialScoreTotal:6+winner}]}});
 expect(sql("select not has_function_privilege('anon','api.review_read_grade_revision(uuid,uuid,uuid,uuid)','EXECUTE') and not has_function_privilege('authenticated','api.review_read_grade_revision(uuid,uuid,uuid,uuid)','EXECUTE') and has_function_privilege('service_role','api.review_read_grade_revision(uuid,uuid,uuid,uuid)','EXECUTE');")).toBe('t');
 // F3f-1b-3a: verify the shared DB lock across manual and verified writes.
 // Keep the direct RPC race as an independent DB contract test.
 const verifiedArgs={...gradeScope(teacher),p_request_id:crypto.randomUUID(),
   p_outcome:'completed',p_score:9,p_passed:true,p_engine_version:'f3f-verified-fixture',
   p_details_request_id:null,p_tests_json:[{testRef:'hidden-fixture',visibility:'hidden',
     outcome:'passed',earnedPoints:9,maxPoints:10}],p_record_official_grade:true,
   p_expected_revision:afterRevision.revision};
 const manualRace={...gradeScope(owner),p_request_id:crypto.randomUUID(),p_score:5,
   p_passed:true,p_reason:'Synthetic mixed grade race',p_expected_revision:afterRevision.revision};
 const mixed=await Promise.all([
   rpc('review_record_grading_run',verifiedArgs),
   rpc('review_record_manual_grade',manualRace)
 ]) as Row[];
 expect(mixed.map(r=>r.status).sort()).toEqual(['created','stale']);
 const mixedRevision=await readRevision(owner);
 expect(BigInt(mixedRevision.revision!)).toBeGreaterThan(BigInt(afterRevision.revision!));
 expect(mixed.find(r=>r.status==='stale')).toEqual({status:'stale',revision:mixedRevision.revision});
 const verifiedWon=mixed[0]!.status==='created';
 expect(await (await request(owner,root+'/gradebook',200)).json())
   .toMatchObject({data:{students:[{officialScoreTotal:verifiedWon?9:5}]}});
 expect(sql(`select count(*) from public.grades where submission_id='${submissionId}';`)).toBe('4');
 // A stale official write must not persist any run/test/receipt. A teacher can
 // deliberately run again against the newly displayed revision and a new key.
 const acceptedArgs=verifiedWon?verifiedArgs:{...verifiedArgs,p_request_id:crypto.randomUUID(),
   p_expected_revision:mixedRevision.revision};
 if(!verifiedWon){
   expect(sql(`select count(*) from public.grading_runs where request_id='${verifiedArgs.p_request_id}';`)).toBe('0');
   expect(await rpc('review_record_grading_run',acceptedArgs)).toMatchObject({status:'created',
     result:{replayed:false,gradingRun:{score:9},officialGrade:{score:9}}});
 }
 const replayedVerified=await rpc('review_record_grading_run',acceptedArgs);
 expect(replayedVerified).toMatchObject({status:'replayed',
   result:{replayed:true,gradingRun:{graderUserId:teacher.id,score:9},officialGrade:{score:9}}});
 for(const change of [{p_score:8},{p_record_official_grade:false},{p_tests_json:[]},
   {p_expected_revision:'0'},{...gradeScope(owner)}]){
   expect(await rpc('review_record_grading_run',{...acceptedArgs,...change})).toEqual({status:'conflict'});
 }
 expect(await rpc('review_record_grading_run',{...acceptedArgs,...gradeScope(student)})).toEqual({status:'denied'});
 const finalVerifiedRevision=await readRevision(owner);
 expect(await rpc('review_record_grading_run',{...acceptedArgs,p_request_id:crypto.randomUUID(),
   p_expected_revision:afterRevision.revision})).toEqual({status:'stale',revision:finalVerifiedRevision.revision});
 // Non-official runs retain evidence without changing the official score/revision.
 // Optional normalized private detail artifact, produced only by this fixture.
 const detailRunId=crypto.randomUUID(),detailObjectId=crypto.randomUUID();
 const detailKey='grading/'+submissionId+'/'+detailRunId+'/private/'+detailObjectId;
 const detailBytes=new TextEncoder().encode(JSON.stringify({
   format:'classtime.review.grading-detail.v1',workspaceId:ws.id,submissionId,gradingRunId:detailRunId,
   outcome:'completed',score:9,passed:true,engineVersion:'f3f-verified-fixture',
   tests:[{testRef:'hidden-fixture',visibility:'hidden',outcome:'passed',earnedPoints:9,maxPoints:10,durationMs:null}],
 }));
 const detailSha=createHash('sha256').update(detailBytes).digest('hex');
 await bucket.put(detailKey,detailBytes);
 sql(`do $detail$
 begin
   perform api.reserve_storage_object('${teacher.id}','${detailObjectId}','grading',${detailBytes.byteLength},'${detailSha}','${ws.id}',null,'${detailKey}');
   perform api.complete_storage_object('${teacher.id}','${detailObjectId}',${detailBytes.byteLength},'${detailSha}');
 end $detail$;`);
 historicalKeys.push(detailKey);
 const nonOfficial={...acceptedArgs,p_request_id:crypto.randomUUID(),p_record_official_grade:false,p_expected_revision:'0',p_details_request_id:detailObjectId};
 expect(await rpc('review_record_grading_run',nonOfficial)).toMatchObject({status:'created',result:{officialGrade:null,gradingRun:{id:detailRunId}}});
 const detailPath='/v1/storage/objects/'+uuidToOpaqueId(detailObjectId);
 await request(student,detailPath,404);
 expect(new Uint8Array(await (await request(teacher,detailPath,200)).arrayBuffer())).toEqual(detailBytes);
 expect(await readRevision(owner)).toEqual(finalVerifiedRevision);
 expect(await (await request(owner,root+'/gradebook',200)).json()).toMatchObject({data:{students:[{officialScoreTotal:9}]}});
 expect(sql(`select count(*) from public.grading_runs where submission_id='${submissionId}';`)).toBe('3');
 expect(sql(`select count(*) from private.review_verified_grade_receipts where submission_id='${submissionId}';`)).toBe('3');
 expect(sql("select not has_function_privilege('anon','api.review_record_grading_run(uuid,uuid,uuid,uuid,uuid,text,numeric,boolean,text,uuid,jsonb,boolean,bigint)','EXECUTE') and not has_function_privilege('authenticated','api.review_record_grading_run(uuid,uuid,uuid,uuid,uuid,text,numeric,boolean,text,uuid,jsonb,boolean,bigint)','EXECUTE') and has_function_privilege('service_role','api.review_record_grading_run(uuid,uuid,uuid,uuid,uuid,text,numeric,boolean,text,uuid,jsonb,boolean,bigint)','EXECUTE') and not has_table_privilege('service_role','private.review_verified_grade_receipts','SELECT') and not has_table_privilege('service_role','private.review_verified_grade_receipts','INSERT');")).toBe('t');
 // The reviewed single and batch routes must use the same revision/receipt
 // contract; never fall back to the legacy grading RPC or a cached response.
 expect(await (await request(teacher,runPath,200,'POST',runBody,runKey)).json()).toEqual(runResult);
 expect(await (await request(teacher,runPath,409,'POST',{...runBody,score:9},runKey)).json())
   .toMatchObject({error:{code:'idempotency_conflict'}});
 expect(await (await request(owner,runPath,409,'POST',runBody,runKey)).json())
   .toMatchObject({error:{code:'idempotency_conflict'}});
 expect(await (await request(teacher,runPath,409,'POST',runBody,newKey())).json())
   .toMatchObject({error:{code:'revision_conflict'}});
 const batchPath=root+'/grading-runs:batch';
 const staleItem={...runBody,submissionId,requestId:crypto.randomUUID()};
 const replayItem={...runBody,submissionId,requestId:runKey['Idempotency-Key']};
 const batchKey=newKey();
 const {expectedRevision:_missingBatchRevision,...missingBatchRevision}=staleItem;
 await request(teacher,batchPath,400,'POST',{items:[missingBatchRevision]},newKey());
 await request(teacher,batchPath,400,'POST',{items:[{...staleItem,expectedRevision:'abc'}]},newKey());
 const staleBatch={items:[staleItem]};
 expect(await (await request(teacher,batchPath,200,'POST',staleBatch,newKey())).json())
   .toMatchObject({data:{results:[{submissionId,ok:false,error:{code:'revision_conflict'}}]}});
 const missingSubmission=crypto.randomUUID();
 const mixedBatch={items:[replayItem,{...staleItem,submissionId:missingSubmission}]};
 const mixedBatchResult=await (await request(teacher,batchPath,200,'POST',mixedBatch,batchKey)).json();
 expect(mixedBatchResult).toMatchObject({data:{results:[
   {submissionId,ok:true,gradingRun:{score:10},officialGrade:{score:10}},
   {submissionId:missingSubmission,ok:false,error:{code:'not_found'}}
 ]}});
 expect(await (await request(teacher,batchPath,200,'POST',mixedBatch,batchKey)).json()).toEqual(mixedBatchResult);
 expect(await (await request(teacher,batchPath,200,'POST',{items:[{...replayItem,score:7}]},batchKey)).json())
   .toMatchObject({data:{results:[{submissionId,ok:false,error:{code:'idempotency_conflict'}}]}});
 const evidenceItem={...staleItem,requestId:crypto.randomUUID(),recordAsOfficialGrade:false};
 const evidenceBatch={items:[evidenceItem]};
 const evidenceResult=await (await request(teacher,batchPath,200,'POST',evidenceBatch,newKey())).json();
 expect(evidenceResult).toMatchObject({data:{results:[{submissionId,ok:true,officialGrade:null}]}});
 expect(await (await request(teacher,batchPath,200,'POST',evidenceBatch,newKey())).json()).toEqual(evidenceResult);
 expect(await readRevision(owner)).toEqual(finalVerifiedRevision);
 expect(await (await request(owner,root+'/gradebook',200)).json()).toMatchObject({data:{students:[{officialScoreTotal:9}]}});
 expect(sql(`select count(*) from public.grading_runs where submission_id='${submissionId}';`)).toBe('4');
 expect(sql(`select count(*) from private.review_verified_grade_receipts where submission_id='${submissionId}';`)).toBe('4');
 expect(sql(`select count(*) from public.grading_runs where request_id='${staleItem.requestId}';`)).toBe('0');
 // Capture the actual draft and one referenced, real disposable R2 blob.
 sql(`insert into public.problem_private_materials(problem_id,workspace_id,teacher_notes,answer_object_key,answer_sha256)
 values('${problemId}','${ws.id}','Synthetic answer note','${objectKey}','${sha}')
 on conflict(problem_id) do update set answer_object_key=excluded.answer_object_key,answer_sha256=excluded.answer_sha256;`);
 const captureArgs={p_actor_id:owner.id,p_session_id:owner.sessionId,p_workspace_id:ws.id};
 const source=await rpc('review_capture_backup_draft_source',captureArgs) as Row;
 expect(source).toMatchObject({status:'ok',format:'classtime.review.draft-source.v1',workspaceId:ws.id,
   objectCount:1,totalBytes:payload.byteLength,objects:[{key:objectKey,objectRequestId:reservedKey,sha256:sha,sizeBytes:payload.byteLength,purpose:'private_material'}],
   draft:{workspace:{id:ws.id},privateMaterials:[{problemId,answerObjectRequestId:reservedKey,answerSha256:sha}]}});
 expect((source.draft as {workspace:Row}).workspace).not.toHaveProperty('permissions');
 expect(await verifyReviewBackupDraftSource(bucket,ws.id,source)).toEqual({draftRevision:source.draftRevision,objectCount:1,totalBytes:payload.byteLength});
 expect(await rpc('review_capture_backup_draft_source',{...captureArgs,p_session_id:teacher.sessionId})).toEqual({status:'denied'});
 for(const u of [teacher,student]){
   expect(await rpc('review_capture_backup_draft_source',{...captureArgs,p_actor_id:u.id,p_session_id:u.sessionId})).toEqual({status:'denied'});
 }
 expect(sql("select not has_function_privilege('anon','api.review_capture_backup_draft_source(uuid,uuid,uuid)','EXECUTE') and not has_function_privilege('authenticated','api.review_capture_backup_draft_source(uuid,uuid,uuid)','EXECUTE') and has_function_privilege('service_role','api.review_capture_backup_draft_source(uuid,uuid,uuid)','EXECUTE');")).toBe('t');
 // One snapshot of the draft and selected learning-data relations.
 const learningSource=await rpc('review_capture_backup_learning_source',captureArgs) as Row;
 expect(learningSource).toMatchObject({status:'ok',format:'classtime.review.learning-source.v1',
   workspaceId:ws.id,draftRevision:source.draftRevision,draftSource:source});
 const records=learningSource.records as Record<string,Row[]>;
 expect(verifyReviewBackupDraftIdentities(ws.id,learningSource)).toMatchObject({deletedLessonCount:0,deletedProblemCount:0,deletedAncestorProblemCount:0});
 expect(verifyReviewBackupLearningRelations(ws.id,learningSource)).toMatchObject({publicationCount:1,enrollmentCount:1,submissionCount:1,gradingRunCount:4,gradeCount:records.grades?.length});
 // Change only the captured evidence, never DB rows, to test dangling relations.
 const badLearning=structuredClone(learningSource);
 const badRows=badLearning.records as Record<string,Row[]>;
 badRows.submissions![0]!.enrollment_id=crypto.randomUUID();
 expect(()=>verifyReviewBackupLearningRelations(ws.id,badLearning)).toThrow();
 expect(Object.keys(records).sort()).toEqual([
   'draft_lessons','draft_problems','publications','publication_snapshots','publication_snapshot_problems','enrollments','student_progress',
   'student_code_versions','problem_attempts','submissions','grading_runs','grading_test_results','grades',
   'student_feedback','resubmission_requests','problem_deadlines','enrollment_problem_visibility',
   'classroom_announcements','workspace_versions'
 ].sort());
 expect(records.draft_lessons?.some(l=>l.deleted_at===null)).toBe(true);
 expect(records.draft_problems).toEqual(expect.arrayContaining([expect.objectContaining({id:problemId,workspace_id:ws.id,deleted_at:null,grading_version:expect.any(String)})]));
 expect(records.publications).toHaveLength(1);
 expect(records.publication_snapshots).toHaveLength(1);
 expect(records.publication_snapshot_problems).toHaveLength(1);
 expect(records.enrollments).toMatchObject([{id:enrollmentId,workspace_id:ws.id,student_id:student.id}]);
 expect(records.student_progress).toMatchObject([{enrollment_id:enrollmentId,problem_id:problemId,draft_object_key:draftManifestKey}]);
 expect(records.student_code_versions).toHaveLength(2);
 expect(records.student_code_versions).toMatchObject([{object_key:draftManifestKey},{object_key:draftManifestKey}]);
 expect(records.submissions).toMatchObject([{id:submissionId,workspace_id:ws.id,enrollment_id:enrollmentId}]);
 expect(records.submissions?.[0]?.submission_order).toMatch(/^[1-9][0-9]*$/);
 expect(records.grading_runs).toHaveLength(4);
 expect(records.grades?.length).toBe(Number(sql(`select count(*) from public.grades where submission_id='${submissionId}';`)));
 expect(records.grades?.some(g=>g.score===9&&g.source==='verified_run')).toBe(true);
 expect(records.grading_test_results?.some(r=>r.test_ref==='hidden-fixture')).toBe(true);
 expect(records.grades?.every(g=>typeof g.id==='string')).toBe(true);
 expect(Object.values(records).flat().every(r=>!Object.hasOwn(r,'request_id'))).toBe(true);
 expect(learningSource.recordCount).toBe(Object.values(records).reduce((n,rows)=>n+rows.length,0));
 expect(await rpc('review_capture_backup_learning_source',{...captureArgs,p_session_id:teacher.sessionId})).toEqual({status:'denied'});
 for(const u of [teacher,student]){
   expect(await rpc('review_capture_backup_learning_source',{...captureArgs,p_actor_id:u.id,p_session_id:u.sessionId})).toEqual({status:'denied'});
 }
 expect(sql("select not has_function_privilege('anon','api.review_capture_backup_learning_source(uuid,uuid,uuid)','EXECUTE') and not has_function_privilege('authenticated','api.review_capture_backup_learning_source(uuid,uuid,uuid)','EXECUTE') and has_function_privilege('service_role','api.review_capture_backup_learning_source(uuid,uuid,uuid)','EXECUTE');")).toBe('t');
 // Transitive dependency-closure capture across learning records and storage_object_dependencies.
 const closureSource=await rpc('review_capture_backup_closure_source',captureArgs) as {objects:Array<{key:string}>;dependencyCount:number;objectCount:number;totalBytes:number;draftRevision:string};
 expect(closureSource).toMatchObject({status:'ok',format:'classtime.review.backup-closure-source.v1',workspaceId:ws.id,draftRevision:source.draftRevision});
 const closureKeys=closureSource.objects.map(o=>o.key);
 expect(closureKeys).toContain(objectKey);
 expect(closureKeys).toContain(closureParentKey);
 expect(closureKeys).toContain(closureChildKey);
 expect(closureKeys.sort()).toEqual([objectKey,...historicalKeys,closureParentKey,closureChildKey].sort());
 expect(closureSource.dependencyCount).toBe(5);
 // Read-only restore evidence from the actual disposable database.
 const targetBillingId=sql(`select billing_account_id from public.workspaces where id='${ws.id}';`);
 expect(targetBillingId).toMatch(uuid);
 const targetWorkspaceId=crypto.randomUUID(),targetObjectId=crypto.randomUUID(),missingAccountId=crypto.randomUUID();
 const targetKey='workspaces/'+targetWorkspaceId+'/student/files/'+targetObjectId;
 const targetArgs={p_actor_id:owner.id,p_session_id:owner.sessionId,p_source_workspace_id:ws.id,
   p_target_workspace_id:targetWorkspaceId,p_target_billing_account_id:targetBillingId,
   p_account_ids:[owner.id,teacher.id,student.id,missingAccountId],
   p_target_ids:[targetWorkspaceId,targetObjectId],p_target_keys:[targetKey]};
 const readTarget=async(args:Row=targetArgs)=>rpc('review_restore_target_evidence',args);
 const evidenceContext={
   isolatedDelete:(storage:Pick<R2Bucket,'delete'>,key:string)=>storage.delete(key),
   actorId:owner.id,sessionId:owner.sessionId,requestId:crypto.randomUUID(),
   accessToken:owner.token,env:bindings,deps:{...defaultDeps,fetch:localFetch}};
 const evidenceInput={actorId:owner.id,sessionId:owner.sessionId,sourceWorkspaceId:ws.id,targetWorkspaceId,
   targetBillingAccountId:targetBillingId,accountIds:targetArgs.p_account_ids,targetIds:targetArgs.p_target_ids,targetKeys:targetArgs.p_target_keys};
 expect(await readReviewRestoreTargetEvidence(evidenceContext,evidenceInput)).toEqual(await readTarget());
 const expectedUsage=sql(`select coalesce(sum(case when status='ready' then size_bytes when status='reserved' then reserved_bytes
  when status='delete_pending' then coalesce(size_bytes,reserved_bytes) else 0 end),0)::text
  from public.storage_objects where billing_account_id='${targetBillingId}' and status<>'deleted';`);
 expect(await readTarget()).toMatchObject({quota:{accountUsedBytes:expectedUsage,workspaceUsedBytes:'0',
  accountLimitBytes:expect.stringMatching(/^\d+$/)}});

 await expect(readReviewRestoreTargetEvidence(evidenceContext,{...evidenceInput,actorId:teacher.id})).rejects.toMatchObject({code:'state_conflict'});
 await expect(readReviewRestoreTargetEvidence(evidenceContext,{...evidenceInput,sessionId:teacher.sessionId})).rejects.toMatchObject({code:'state_conflict'});
 await expect(readReviewRestoreTargetEvidence(evidenceContext,{...evidenceInput,targetBillingAccountId:crypto.randomUUID()})).rejects.toMatchObject({code:'not_found'});
 expect(await readTarget()).toMatchObject({format:'classtime.review.restore-target-evidence.v1',actorId:owner.id,
   sessionId:owner.sessionId,sourceWorkspaceId:ws.id,targetWorkspaceId,targetBillingAccountId:targetBillingId,
   sessionLive:true,sourceOwner:true,sourceEdit:true,sourcePersonal:true,targetPersonal:true,
   targetBillingOwnerId:owner.id,targetBillingWritable:true,
   accounts:expect.arrayContaining([
     {id:owner.id,active:true,roles:expect.arrayContaining(['teacher']),teacherApproved:true},
     {id:teacher.id,active:true,roles:expect.arrayContaining(['teacher']),teacherApproved:true},
     {id:student.id,active:true,roles:expect.arrayContaining(['student']),teacherApproved:false},
     {id:missingAccountId,active:false,roles:[],teacherApproved:false}]),
   targetIds:expect.arrayContaining([{id:targetWorkspaceId,available:true},{id:targetObjectId,available:true}]),
   targetKeys:[{key:targetKey,registryAvailable:true}]});
 expect(await readTarget({...targetArgs,p_target_ids:[targetWorkspaceId,ws.id],p_target_keys:[objectKey]})).toMatchObject({
   targetIds:expect.arrayContaining([{id:ws.id,available:false}]),targetKeys:[{key:objectKey,registryAvailable:false}]});
 for(const args of [
   {...targetArgs,p_actor_id:teacher.id,p_session_id:teacher.sessionId},
   {...targetArgs,p_actor_id:student.id,p_session_id:student.sessionId},
   {...targetArgs,p_session_id:teacher.sessionId},
   {...targetArgs,p_session_id:crypto.randomUUID()},
   {...targetArgs,p_target_billing_account_id:crypto.randomUUID()},
 ])expect(await readTarget(args)).toEqual({status:'denied'});
 for(const args of [
   {...targetArgs,p_account_ids:[owner.id,owner.id]},
   {...targetArgs,p_target_ids:[targetWorkspaceId,owner.id]},
   {...targetArgs,p_target_ids:[targetObjectId]},
   {...targetArgs,p_target_keys:[targetKey,targetKey]},
 ])expect(await readTarget(args)).toEqual({status:'invalid'});
 // A session UUID is an occupied target even when it belongs to another
 // user and is not the session authorizing this request. Do not expose
 // session ownership or tokens through the evidence response.
 const sessionCollision=await readTarget({...targetArgs,p_target_ids:[targetWorkspaceId,student.sessionId]}) as Row;
 expect(sessionCollision.targetIds).toEqual(expect.arrayContaining([
   {id:targetWorkspaceId,available:true},{id:student.sessionId,available:false}]));
 expect(await readTarget({...targetArgs,p_target_ids:[targetWorkspaceId,owner.sessionId]})).toEqual({status:'invalid'});
 // A newly allocated provider session can become occupied after an earlier
 // evidence read. Use a synthetic rollback-only session insertion to model
 // that collision, not a claim that provider writes are serialized.
 const sessionCollisionId=crypto.randomUUID();
 const sessionCollisionArgs=[targetWorkspaceId,sessionCollisionId];
 expect(await readTarget({...targetArgs,p_target_ids:sessionCollisionArgs})).toMatchObject({
   targetIds:expect.arrayContaining([{id:sessionCollisionId,available:true}])});
 const sessionEvidenceCall=`api.review_restore_target_evidence('${owner.id}','${owner.sessionId}','${ws.id}','${targetWorkspaceId}','${targetBillingId}',ARRAY['${owner.id}','${teacher.id}','${student.id}']::uuid[],ARRAY['${targetWorkspaceId}','${sessionCollisionId}']::uuid[],ARRAY[]::text[])`;
 // Insert a standalone synthetic session for a real fixture user; unlike
 // changing an existing session ID, this does not break refresh-token FKs.
 const sessionCollisionResult=sql(`begin;
 insert into auth.sessions(id,user_id,created_at,updated_at)
   values('${sessionCollisionId}','${student.id}',now(),now());
 select r->>'available' from jsonb_array_elements(${sessionEvidenceCall}->'targetIds') r where r->>'id'='${sessionCollisionId}';
 rollback;`);
 expect(sessionCollisionResult.split(/\s+/).filter(x=>x==='false')).toEqual(['false']);
 expect(await readTarget({...targetArgs,p_target_ids:sessionCollisionArgs})).toMatchObject({
   targetIds:expect.arrayContaining([{id:sessionCollisionId,available:true}])});
 const targetSignature='api.review_restore_target_evidence(uuid,uuid,uuid,uuid,uuid,uuid[],uuid[],text[])';
 expect(sql(`select not has_function_privilege('anon','${targetSignature}','EXECUTE') and not has_function_privilege('authenticated','${targetSignature}','EXECUTE') and has_function_privilege('service_role','${targetSignature}','EXECUTE');`)).toBe('t');
 // Only synthetic accounts; mutate in one rollback transaction and evaluate
 // the same STABLE reader in the changed snapshot. No provider or hosted IO.
 const evidenceCall=`api.review_restore_target_evidence('${owner.id}','${owner.sessionId}','${ws.id}','${targetWorkspaceId}','${targetBillingId}',ARRAY['${owner.id}','${teacher.id}','${student.id}']::uuid[],ARRAY['${targetWorkspaceId}']::uuid[],ARRAY[]::text[])`;
 const rejectedStates=sql(`begin;
 update auth.users set banned_until=now()+interval '1 day' where id='${student.id}';
 select a->>'active' from jsonb_array_elements(${evidenceCall}->'accounts') a where a->>'id'='${student.id}';
 update private.approved_teachers set status='suspended' where user_id='${teacher.id}';
 select a->>'teacherApproved' from jsonb_array_elements(${evidenceCall}->'accounts') a where a->>'id'='${teacher.id}';
 rollback;`);
 expect(rejectedStates.split('\n').filter(x=>x==='false')).toHaveLength(2);
 expect(await readTarget()).toMatchObject({accounts:expect.arrayContaining([
   {id:teacher.id,active:true,roles:expect.arrayContaining(['teacher']),teacherApproved:true},
   {id:student.id,active:true,roles:expect.arrayContaining(['student']),teacherApproved:false}])});
 const restorePlan=buildReviewRestoreIdPlan(ws.id,closureSource);
 expect(restorePlan).toMatchObject({sourceWorkspaceId:ws.id,canRestore:false});
 expect(restorePlan.targetWorkspaceId).not.toBe(ws.id);
 expect(restorePlan.objects).toHaveLength(closureSource.objectCount);
 expect(restorePlan.dependencies).toHaveLength(closureSource.dependencyCount);
 expect(restorePlan.ids.filter(x=>x.kind==='submission')).toEqual([{kind:'submission',sourceId:submissionId,targetId:expect.any(String)}]);
 expect(restorePlan.ids.some(x=>x.sourceId===student.id||x.sourceId===teacher.id||x.sourceId===owner.id)).toBe(false);
 expect(restorePlan.objects.every(x=>x.sourceKey!==x.targetKey)).toBe(true);
 // The historical fixture has a non-JSON publication root: no starter
 // identity can be established, even though the student bytes are valid.
 await expect(prepareReviewStudentManifestRewrites(bucket,ws.id,closureSource)).rejects.toMatchObject({code:'state_conflict'});
 for(const object of restorePlan.objects)expect(await bucket.head(object.targetKey)).toBeNull();
 expect(await verifyReviewBackupGradingDetails(bucket,ws.id,closureSource)).toMatchObject({gradingRunCount:4,gradingDetailCount:1,detailTestCount:1});
 await bucket.put(detailKey,new Uint8Array(detailBytes.byteLength));
 try { await expect(verifyReviewBackupGradingDetails(bucket,ws.id,closureSource)).rejects.toMatchObject({code:'state_conflict'}); }
 finally { await bucket.put(detailKey,detailBytes); }
 expect(closureSource).toMatchObject({dependencies:expect.arrayContaining([{parent:manifestKey,child:studentFileKey}])});
 expect(await verifyReviewBackupStudentManifests(bucket,ws.id,closureSource)).toMatchObject({studentManifestCount:2,studentFileReferenceCount:2,studentHistoryRecordCount:2,objectCount:closureSource.objectCount});
 // Historical fixture publication bytes are deliberately not v1 JSON.
 // Valid registry hashes and edges alone must not authorize an archive.
 await expect(verifyReviewBackupPublicationManifests(bucket,ws.id,closureSource)).rejects.toMatchObject({code:'state_conflict'});
 await expect(verifyReviewBackupWorkspaceVersions(bucket,ws.id,closureSource)).rejects.toMatchObject({code:'state_conflict'});
 expect(await verifyReviewBackupClosureSource(bucket,ws.id,closureSource)).toMatchObject({draftRevision:source.draftRevision,objectCount:closureSource.objectCount,totalBytes:closureSource.totalBytes,dependencyCount:closureSource.dependencyCount});
 // Deliberately corrupt only the disposable registry inside a rolled-back
 // transaction to exercise capture's independent cycle protection.
 const cycleStatus=sql(`begin;
 alter table public.storage_object_dependencies disable trigger guard_storage_dependency;
 alter table public.storage_object_dependencies disable trigger z_guard_manifest_scope;
 insert into public.storage_object_dependencies(parent_key,child_key)
   select '${closureParentKey}',ps.private_manifest_key from public.publication_snapshots ps where ps.workspace_id='${ws.id}';
 select api.review_capture_backup_closure_source('${owner.id}','${owner.sessionId}','${ws.id}')->>'status';
 rollback;`);
 expect(cycleStatus.split('\n').filter(s=>s==='invalid_source')).toEqual(['invalid_source']);
 await bucket.delete(closureChildKey);
 try {
   await expect(verifyReviewBackupClosureSource(bucket,ws.id,closureSource)).rejects.toMatchObject({code:'state_conflict'});
   await bucket.put(closureChildKey,new Uint8Array(closureBytes.byteLength));
   await expect(verifyReviewBackupClosureSource(bucket,ws.id,closureSource)).rejects.toMatchObject({code:'state_conflict'});
 } finally { await bucket.put(closureChildKey,closureBytes); }
 for(const u of [teacher,student]){
   expect(await rpc('review_capture_backup_closure_source',{...captureArgs,p_actor_id:u.id,p_session_id:u.sessionId})).toEqual({status:'denied'});
 }
 expect(await rpc('review_capture_backup_closure_source',{...captureArgs,p_session_id:teacher.sessionId})).toEqual({status:'denied'});
 expect(sql("select not has_function_privilege('anon','api.review_capture_backup_closure_source(uuid,uuid,uuid)','EXECUTE') and not has_function_privilege('authenticated','api.review_capture_backup_closure_source(uuid,uuid,uuid)','EXECUTE') and has_function_privilege('service_role','api.review_capture_backup_closure_source(uuid,uuid,uuid)','EXECUTE');")).toBe('t');
 // Review catalog lists metadata only. Seed two existing legacy records at
 // the same transaction timestamp through the real retention guard.
 const backupPath=root+'/backups';
 const emptyCatalog=await (await request(owner,backupPath,200)).json();
 expect(emptyCatalog).toEqual({data:[],page:{nextCursor:null}});
 const backupObject=crypto.randomUUID();
 const backupObjectKey='workspaces/'+ws.id+'/versions/'+backupObject;
 const backupIds=[crypto.randomUUID(),crypto.randomUUID()].sort().reverse();
 sql(`do $fixture$
 declare w uuid:='${ws.id}'; a uuid:='${owner.id}'; rev bigint;
 begin
  select draft_revision into strict rev from public.workspaces where id=w;
  perform api.reserve_storage_object(a,'${backupObject}','workspace_version',10,repeat('c',64),w,null,'${backupObjectKey}');
  perform api.complete_storage_object(a,'${backupObject}',10,repeat('c',64));
  insert into public.workspace_backups(id,workspace_id,draft_revision,object_key,kind,retain_until)
  values('${backupIds[0]}',w,rev,'${backupObjectKey}','manual',now()),
        ('${backupIds[1]}',w,rev,'${backupObjectKey}','automatic',now());
 end $fixture$;`);
 const firstBackupPage=await (await request(owner,backupPath+'?limit=1',200)).json() as {data:Row[];page:{nextCursor:string}};
 expect(firstBackupPage.data).toHaveLength(1);
 expect(firstBackupPage.data[0]).toMatchObject({id:backupIds[0],workspaceId:ws.id,kind:'manual',canRestore:false,archiveStatus:'unverified'});
 expect(firstBackupPage.data[0]?.draftRevision).toMatch(/^[1-9][0-9]*$/);
 expect(firstBackupPage.page.nextCursor).toBeTruthy();
 expect(JSON.stringify(firstBackupPage)).not.toContain(backupObject);
 expect(JSON.stringify(firstBackupPage)).not.toContain(backupObjectKey);
 const nextBackupPage=await (await request(owner,backupPath+'?limit=1&cursor='+encodeURIComponent(firstBackupPage.page.nextCursor),200)).json();
 expect(nextBackupPage).toMatchObject({data:[{id:backupIds[1],kind:'automatic',canRestore:false}],page:{nextCursor:null}});
 await request(owner,backupPath+'?limit=201',400);
 await request(owner,backupPath+'?cursor=!',400);
 await request(teacher,backupPath,404);
 await request(student,backupPath,404);
 await request(teacher,backupPath,404,'POST',{},newKey());
 await request(owner,backupPath,409,'POST',{},newKey());
 expect(sql(`select count(*) from public.workspace_backups where workspace_id='${ws.id}';`)).toBe('2');
 const backupRpc={p_actor_id:owner.id,p_session_id:owner.sessionId,p_workspace_id:ws.id,p_limit:1,p_cursor_created_at:null,p_cursor_id:null};
 expect(await rpc('review_list_workspace_backups',{...backupRpc,p_session_id:teacher.sessionId})).toEqual({status:'denied'});
 expect(await rpc('review_list_workspace_backups',{...backupRpc,p_actor_id:teacher.id,p_session_id:teacher.sessionId})).toEqual({status:'denied'});
 expect(sql("select not has_function_privilege('anon','api.review_list_workspace_backups(uuid,uuid,uuid,integer,timestamptz,uuid)','EXECUTE') and not has_function_privilege('authenticated','api.review_list_workspace_backups(uuid,uuid,uuid,integer,timestamptz,uuid)','EXECUTE') and has_function_privilege('service_role','api.review_list_workspace_backups(uuid,uuid,uuid,integer,timestamptz,uuid)','EXECUTE');")).toBe('t');
 const unrelated=await request(owner,'/v1/workspaces',201,'POST',{title:'Unshared grading workspace'},{'Idempotency-Key':crypto.randomUUID()});
 const otherId=((await unrelated.json()) as {data:{id:string}}).data.id;
 const emptyLearning=await rpc('review_capture_backup_learning_source',{...captureArgs,p_workspace_id:otherId}) as Row;
 expect(emptyLearning).toMatchObject({status:'ok',workspaceId:otherId,recordCount:0});
 expect(Object.values(emptyLearning.records as Record<string,Row[]>).every(rows=>rows.length===0)).toBe(true);
 // Positive roundtrip: the actual review publication route seals both
 // manifests and pins private answer/test bytes before the snapshot exists.
 const pinLesson=crypto.randomUUID(),pinProblem=crypto.randomUUID(),pinAnswer=crypto.randomUUID(),pinTest=crypto.randomUUID();
 const deletedPinLesson=crypto.randomUUID(),deletedPinProblem=crypto.randomUUID();
 const pinAnswerKey='workspaces/'+otherId+'/private/materials/'+pinAnswer;
 const pinTestKey='workspaces/'+otherId+'/private/tests/'+pinTest;
 const pinAnswerBytes=new TextEncoder().encode('synthetic answer');
 const pinTestBytes=new TextEncoder().encode(JSON.stringify({input:'1',expected:'2'}));
 const pinAnswerSha=createHash('sha256').update(pinAnswerBytes).digest('hex');
 const pinTestSha=createHash('sha256').update(pinTestBytes).digest('hex');
 await bucket.put(pinAnswerKey,pinAnswerBytes);
 await bucket.put(pinTestKey,pinTestBytes);
 sql(`do $pins$
 begin
  insert into public.lessons(id,workspace_id,title,position) values('${pinLesson}','${otherId}','Synthetic pin lesson',0);
  insert into public.problems(id,workspace_id,lesson_id,title,problem_type,language,points,position,allow_student_create_file)
    values('${pinProblem}','${otherId}','${pinLesson}','Synthetic pin problem','console','python',10,0,true);
  insert into public.lessons(id,workspace_id,title,position,deleted_at)
    values('${deletedPinLesson}','${otherId}','Synthetic deleted lesson',4,now());
  insert into public.problems(id,workspace_id,lesson_id,title,problem_type,language,points,position,grading_version,deleted_at)
    values('${deletedPinProblem}','${otherId}','${deletedPinLesson}','Synthetic deleted problem','console','python',1,0,9007199254740993,now());
  perform api.reserve_storage_object('${owner.id}','${pinAnswer}','private_material',${pinAnswerBytes.byteLength},'${pinAnswerSha}','${otherId}',null,'${pinAnswerKey}');
  perform api.complete_storage_object('${owner.id}','${pinAnswer}',${pinAnswerBytes.byteLength},'${pinAnswerSha}');
  perform api.reserve_storage_object('${owner.id}','${pinTest}','test',${pinTestBytes.byteLength},'${pinTestSha}','${otherId}',null,'${pinTestKey}');
  perform api.complete_storage_object('${owner.id}','${pinTest}',${pinTestBytes.byteLength},'${pinTestSha}');
  insert into public.problem_private_materials(problem_id,workspace_id,answer_object_key,answer_sha256)
    values('${pinProblem}','${otherId}','${pinAnswerKey}','${pinAnswerSha}');
  insert into public.problem_tests(workspace_id,problem_id,test_type,visibility,official_only,weight,position,payload_object_key,sha256,size_bytes)
    values('${otherId}','${pinProblem}','console','hidden',true,1,0,'${pinTestKey}','${pinTestSha}',${pinTestBytes.byteLength});
 end $pins$;`);
 let pinRevision=sql(`select draft_revision from public.workspaces where id='${otherId}';`);
 const historicalPinRevision=pinRevision;
 const pinHeaders={'If-Match':'"'+pinRevision+'"','Idempotency-Key':crypto.randomUUID()};
 const pinRoute='/v1/workspaces/'+otherId+'/snapshots';
 await request(teacher,pinRoute,404,'POST',{lessonIds:[pinLesson]},pinHeaders);
 const pinPublished=await (await request(owner,pinRoute,201,'POST',{lessonIds:[pinLesson]},pinHeaders)).json() as {data:{id:string}};
 const pinSnapshot=pinPublished.data.id;
 expect(uuid.test(pinSnapshot)).toBe(true);
 sql(`do $pin_enrollment$
 declare workspace uuid:='${otherId}'; enrollment uuid; digest text:=repeat('a',64);
 begin
  perform api.set_publication_state('${owner.id}',workspace,'publish','${pinSnapshot}',false,true,null,null,null);
  perform api.issue_join_code('${owner.id}',workspace,digest,null,true);
  enrollment:=(api.join_publication('${student.id}',digest)->'enrollment'->>'id')::uuid;
  perform api.update_enrollment_status('${owner.id}',workspace,enrollment,'active');
 end $pin_enrollment$;`);
 const pinRoots=sql(`select student_manifest_key||chr(10)||private_manifest_key from public.publication_snapshots where id='${pinSnapshot}';`).split('\n');
 expect(pinRoots).toHaveLength(2);
 const [pinPublicKey,pinPrivateKey]=pinRoots;
 expect(sql(`select child_key from public.storage_object_dependencies where parent_key='${pinPrivateKey}' order by child_key;`).split('\n')).toEqual([pinAnswerKey,pinTestKey].sort());
 expect(sql(`select count(*) from public.storage_object_dependencies where parent_key='${pinPublicKey}';`)).toBe('0');
 // Use real learner APIs to capture code, two version records and an attempt.
 const pinEnrollment=sql(`select id from public.enrollments where workspace_id='${otherId}' and student_id='${student.id}';`);
 const pinStudentFile=crypto.randomUUID(),pinStudentManifest=crypto.randomUUID();
 const pinStudentLocalFile='student-'+crypto.randomUUID();
 const pinStudentFileKey='student-progress/'+otherId+'/'+pinEnrollment+'/'+pinProblem+'/'+pinStudentFile;
 const pinStudentManifestKey='student-progress/'+otherId+'/'+pinEnrollment+'/'+pinProblem+'/'+pinStudentManifest;
 const pinStudentFileBytes=new TextEncoder().encode('print(42)');
 const pinStudentFileSha=createHash('sha256').update(pinStudentFileBytes).digest('hex');
 const pinStudentManifestBytes=new TextEncoder().encode(JSON.stringify({
   format:'classtime.manifest',version:1,kind:'student_draft',workspaceId:otherId,enrollmentId:pinEnrollment,problemId:pinProblem,snapshotId:pinSnapshot,
   gradingVersion:1,createdAt:new Date().toISOString(),
   files:[{fileId:pinStudentLocalFile,path:'main.py',origin:'student',objectId:uuidToOpaqueId(pinStudentFile),
     sha256:pinStudentFileSha,sizeBytes:pinStudentFileBytes.byteLength,encoding:'utf-8'}],
   sourceEdits:{},studentProject:{files:[{id:pinStudentLocalFile,path:'main.py',content:'',readOnly:false,
     allowStudentRename:true,allowStudentDelete:true}],folders:[]},externalProject:null,quizAnswer:null,
 }));
 const pinStudentManifestSha=createHash('sha256').update(pinStudentManifestBytes).digest('hex');
 await bucket.put(pinStudentFileKey,pinStudentFileBytes);
 await bucket.put(pinStudentManifestKey,pinStudentManifestBytes);
 sql(`do $pin_learning$
 begin
   perform api.reserve_storage_object('${student.id}','${pinStudentFile}','student_draft',${pinStudentFileBytes.byteLength},'${pinStudentFileSha}','${otherId}',null,'${pinStudentFileKey}');
   perform api.complete_storage_object('${student.id}','${pinStudentFile}',${pinStudentFileBytes.byteLength},'${pinStudentFileSha}');
   perform api.reserve_storage_object('${student.id}','${pinStudentManifest}','student_draft',${pinStudentManifestBytes.byteLength},'${pinStudentManifestSha}','${otherId}',null,'${pinStudentManifestKey}');
   perform api.complete_storage_object('${student.id}','${pinStudentManifest}',${pinStudentManifestBytes.byteLength},'${pinStudentManifestSha}');
   perform api.upsert_student_progress('${student.id}','${pinEnrollment}','${pinProblem}','${pinSnapshot}',null,'in_progress',0,'${pinStudentManifest}',array['${pinStudentFile}'::uuid],true);
   perform api.upsert_student_progress('${student.id}','${pinEnrollment}','${pinProblem}','${pinSnapshot}',null,'in_progress',1,null,null,true);
   perform api.record_problem_attempt('${student.id}','${pinEnrollment}','${pinProblem}','${pinSnapshot}',gen_random_uuid(),'failed',false,2,500);
 end $pin_learning$;`);
 // Two submissions of the same student code exercise stable source order.
 const pinSubmissions=[0,1].map(()=>({id:crypto.randomUUID(),manifestId:crypto.randomUUID()}));
 const pinSubmitBytes=new TextEncoder().encode(JSON.stringify({
   ...JSON.parse(new TextDecoder().decode(pinStudentManifestBytes)),kind:'submission',
 }));
 const pinSubmitSha=createHash('sha256').update(pinSubmitBytes).digest('hex');
 const pinSubmissionKeys:string[]=[];
 const pinClosedRequest=crypto.randomUUID(),pinOpenRequest=crypto.randomUUID(),pinFeedback=crypto.randomUUID();
 for(const sub of pinSubmissions){
   const key='submissions/'+otherId+'/'+pinEnrollment+'/'+pinProblem+'/'+sub.id+'/'+sub.manifestId;
   pinSubmissionKeys.push(key);
   await bucket.put(key,pinSubmitBytes);
   sql(`do $pin_submit$
   begin
     perform api.reserve_storage_object('${student.id}','${sub.manifestId}','submission',${pinSubmitBytes.byteLength},'${pinSubmitSha}','${otherId}',null,'${key}');
     perform api.complete_storage_object('${student.id}','${sub.manifestId}',${pinSubmitBytes.byteLength},'${pinSubmitSha}');
     perform api.submit('${student.id}','${pinEnrollment}','${pinProblem}','${pinSnapshot}',gen_random_uuid(),
       '${sub.manifestId}','${pinSubmitSha}',${pinSubmitBytes.byteLength},array['${pinStudentFile}'::uuid]);
   end $pin_submit$;`);
   if(sub.id===pinSubmissions[0]!.id){
     sql(`insert into public.resubmission_requests(id,submission_id,requested_by,message)
       values('${pinClosedRequest}','${sub.id}','${owner.id}','Synthetic replacement request');`);
   }
 }
 expect(sql(`select fulfilled_by::text from public.resubmission_requests where id='${pinClosedRequest}';`)).toBe(pinSubmissions[1]!.id);
 const pinRun=crypto.randomUUID(),pinDetail=crypto.randomUUID(),pinGradedSubmission=pinSubmissions[1]!.id;
 const pinDetailKey='grading/'+pinGradedSubmission+'/'+pinRun+'/private/'+pinDetail;
 const pinDetailBytes=new TextEncoder().encode(JSON.stringify({
   format:'classtime.review.grading-detail.v1',workspaceId:otherId,submissionId:pinGradedSubmission,gradingRunId:pinRun,
   outcome:'completed',score:9,passed:true,engineVersion:'f3f-verified-fixture',
   tests:[{testRef:'hidden-fixture',visibility:'hidden',outcome:'passed',earnedPoints:9,maxPoints:10,durationMs:null}],
 }));
 const pinDetailSha=createHash('sha256').update(pinDetailBytes).digest('hex');
 await bucket.put(pinDetailKey,pinDetailBytes);
 sql(`do $pin_detail$
 begin
   perform api.reserve_storage_object('${owner.id}','${pinDetail}','grading',${pinDetailBytes.byteLength},'${pinDetailSha}','${otherId}',null,'${pinDetailKey}');
   perform api.complete_storage_object('${owner.id}','${pinDetail}',${pinDetailBytes.byteLength},'${pinDetailSha}');
 end $pin_detail$;`);
 expect(await rpc('review_record_grading_run',{
   p_actor_id:owner.id,p_session_id:owner.sessionId,p_workspace_id:otherId,p_submission_id:pinGradedSubmission,
   p_request_id:crypto.randomUUID(),p_outcome:'completed',p_score:9,p_passed:true,p_engine_version:'f3f-verified-fixture',
   p_details_request_id:pinDetail,p_tests_json:[{testRef:'hidden-fixture',visibility:'hidden',outcome:'passed',earnedPoints:9,maxPoints:10}],
   p_record_official_grade:true,p_expected_revision:'0',
 })).toMatchObject({status:'created',result:{officialGrade:{score:9},gradingRun:{id:pinRun}}});
 const pinGradeScope={p_actor_id:owner.id,p_session_id:owner.sessionId,p_workspace_id:otherId,p_submission_id:pinGradedSubmission};
 const pinGradeRevision=await rpc('review_read_grade_revision',pinGradeScope) as {status:string;revision:string};
 expect(pinGradeRevision.status).toBe('ok');
 expect(await rpc('review_record_manual_grade',{...pinGradeScope,p_request_id:crypto.randomUUID(),p_score:8,
   p_passed:true,p_reason:'Synthetic restored manual adjustment',p_expected_revision:pinGradeRevision.revision}))
   .toMatchObject({status:'created'});
 sql(`insert into public.student_feedback(id,submission_id,author_id,body,file_path,line_start,line_end)
   values('${pinFeedback}','${pinGradedSubmission}','${owner.id}','Synthetic line feedback','main.py',1,1);
   insert into public.resubmission_requests(id,submission_id,requested_by,message)
   values('${pinOpenRequest}','${pinGradedSubmission}','${owner.id}','Synthetic open request');`);
 // Capture real classroom management history after the submissions.
 const pinAnnouncement=crypto.randomUUID(),pinWithdrawnAnnouncement=crypto.randomUUID();
 const pinPublication=sql(`select id from public.publications where workspace_id='${otherId}';`);
 sql(`insert into public.problem_deadlines(workspace_id,publication_id,problem_id,due_at,updated_by)
   values('${otherId}','${pinPublication}','${pinProblem}',now()-interval '1 day','${owner.id}');
   insert into public.enrollment_problem_visibility(workspace_id,enrollment_id,problem_id,visible,changed_by)
   values('${otherId}','${pinEnrollment}','${pinProblem}',false,'${owner.id}');
   insert into public.classroom_announcements(id,publication_id,author_id,title,body,created_at,withdrawn_at)
   values('${pinAnnouncement}','${pinPublication}','${owner.id}','Synthetic active notice','Keep this notice',now()-interval '3 days',null),
   ('${pinWithdrawnAnnouncement}','${pinPublication}','${owner.id}','Synthetic withdrawn notice','Keep withdrawal history',now()-interval '2 days',now()-interval '1 day');`);
 // Server-generated version: no client manifest or arbitrary object ID.
 const versionRoute='/v1/workspaces/'+otherId+'/versions';
 const versionRevision=sql(`select draft_revision from public.workspaces where id='${otherId}';`);
 const versionHeaders=()=>({'If-Match':'"'+versionRevision+'"','Idempotency-Key':crypto.randomUUID()});
 await request(teacher,versionRoute,404,'POST',{label:'not owner'},versionHeaders());
 await request(student,versionRoute,404,'POST',{label:'not staff'},versionHeaders());
 await request(owner,versionRoute,400,'POST',{objectId:uuidToOpaqueId(pinAnswer),label:'untrusted'},versionHeaders());
 await request(owner,versionRoute,409,'POST',{label:'stale'},{...versionHeaders(),'If-Match':'"'+(Number(versionRevision)+1)+'"'});
 const version=await (await request(owner,versionRoute,201,'POST',{label:'server snapshot'},versionHeaders())).json() as {data:{id:string;canRestore:boolean;draftRevision:number}};
 expect(version.data).toMatchObject({canRestore:false,draftRevision:Number(versionRevision)});
 expect(uuid.test(version.data.id)).toBe(true);
 const versionKey=sql(`select object_key from public.workspace_versions where id='${version.data.id}';`);
 expect(versionKey).toMatch(/^workspaces\//);
 expect(sql(`select child_key from public.storage_object_dependencies where parent_key='${versionKey}' order by child_key;`).split('\n')).toEqual([pinAnswerKey,pinTestKey].sort());
 const versionSource=await rpc('review_capture_backup_closure_source',{...captureArgs,p_workspace_id:otherId});
 expect(await verifyReviewBackupWorkspaceVersions(bucket,otherId,versionSource)).toMatchObject({workspaceVersionCount:1,versionFileReferenceCount:2});
 const listed=await (await request(owner,versionRoute,200)).json();
 expect(listed).toMatchObject({data:[{id:version.data.id,canRestore:false}]});
 expect(await rpc('review_capture_workspace_version_source',{...captureArgs,p_workspace_id:otherId,p_session_id:teacher.sessionId})).toEqual({status:'denied'});
 expect(sql("select not has_function_privilege('anon','api.review_capture_workspace_version_source(uuid,uuid,uuid)','EXECUTE') and not has_function_privilege('authenticated','api.review_seal_workspace_version(uuid,uuid,uuid,bigint,uuid,text,text)','EXECUTE') and has_function_privilege('service_role','api.review_seal_workspace_version(uuid,uuid,uuid,bigint,uuid,text,text)','EXECUTE');")).toBe('t');
 // Change the current draft AFTER the snapshot has been sealed. Restoring
 // the older snapshot must not substitute the newer version/learning policy.
 sql(`update public.problems set grading_version=2,points=20,
   settings=settings||'{"attemptLimit":3,"exhaustionAction":"manual"}'::jsonb where id='${pinProblem}';`);
 pinRevision=sql(`select draft_revision from public.workspaces where id='${otherId}';`);
 expect(BigInt(pinRevision)>BigInt(historicalPinRevision)).toBe(true);
 const pinSource=await rpc('review_capture_backup_closure_source',{...captureArgs,p_workspace_id:otherId});
 expect(await verifyReviewBackupPublicationManifests(bucket,otherId,pinSource)).toMatchObject({publicationManifestCount:2,publicationFileReferenceCount:2,objectCount:10});
 const integrity=await prepareReviewBackupIntegrityBundle(bucket,otherId,pinSource);
 expect(integrity.canRestore).toBe(false);
 expect(integrity.summary).toMatchObject({objectCount:10,publicationManifestCount:2,physicalReadCount:10});
 expect(JSON.parse(new TextDecoder().decode(integrity.metadataBytes))).toEqual(pinSource);
 expect(integrity.metadataSha256).toBe(createHash('sha256').update(integrity.metadataBytes).digest('hex'));
 for(const object of integrity.objects)expect(createHash('sha256').update(object.bytes).digest('hex')).toBe(object.sha256);

 // Compose the actual review producer, ID rewrite, live DB evidence and R2
 // HEAD against the disposable bucket. Reuse the same allocation on retry.
 const restoreContext={actorId:owner.id,sessionId:owner.sessionId,targetBillingAccountId:targetBillingId};
 const restoreAllocated:string[]=[];let restoreCursor=0;
 const allocateRestore=()=>restoreAllocated[restoreCursor++]??(restoreAllocated.push(crypto.randomUUID()),restoreAllocated[restoreCursor-1]!);
 const archiveCreatedAt=new Date().toISOString();
 const archive=await createReviewBackupArchive(integrity,archiveCreatedAt);
 const archiveRequest={...restoreContext,backupId:crypto.randomUUID(),sourceWorkspaceId:otherId};
 const {backupId}=archiveRequest;
 const captureId=crypto.randomUUID(),storageRequestId=crypto.randomUUID();
 const storedKey=`workspaces/${otherId}/backups/${storageRequestId}`;
 const archiveKey=await importReviewBackupMasterKey(crypto.getRandomValues(new Uint8Array(32)));
 const keyring={environmentId,keys:new Map([[1,archiveKey]])};
 const encrypted=await encryptReviewBackupArchive(archive.bytes,{
   backupId,sourceWorkspaceId:otherId,ownerId:owner.id,billingAccountId:targetBillingId,
 },keyring,1);
 const storedSize=encrypted.bytes.byteLength,storedSha=encrypted.storedSha256;
 expect(storedSize).toBe(archive.bytes.byteLength+40);
 expect(storedSha).toBe(createHash('sha256').update(encrypted.bytes).digest('hex'));
 expect(storedSha).not.toBe(archive.archiveSha256);
 // The fixture seeds the registry and seal through the disposable DB owner.
 expect(await bucket.put(storedKey,encrypted.bytes,{onlyIf:new Headers({'If-None-Match':'*'})})).not.toBeNull();
 expect(await bucket.put(storedKey,new Uint8Array([1]),{onlyIf:new Headers({'If-None-Match':'*'})})).toBeNull();
 const sealArgs={p_actor_id:owner.id,p_session_id:owner.sessionId,p_workspace_id:otherId,
   p_backup_id:backupId,p_environment_id:environmentId};
 expect(await rpc('review_read_backup_archive_seal',sealArgs)).toEqual({status:'denied'});
 sql(`begin;
 insert into public.storage_objects(object_key,billing_account_id,workspace_id,request_id,purpose,reserved_bytes,reservation_expires_at)
 values('${storedKey}','${targetBillingId}','${otherId}','${storageRequestId}','backup',${storedSize},now()+interval '1 hour');
 update public.storage_objects set status='ready',size_bytes=${storedSize},sha256='${storedSha}' where object_key='${storedKey}';
 insert into public.workspace_backups(id,workspace_id,draft_revision,object_key,kind,retain_until)
 values('${backupId}','${otherId}','${integrity.draftRevision}','${storedKey}','manual',now());
 insert into private.review_backup_archive_seals(backup_id,capture_id,environment_id,creator_id,owner_id,billing_account_id,
   storage_request_id,archive_format,archive_created_at,archive_bytes,metadata_sha256,archive_internal_sha256,
   stored_bytes,stored_sha256,encryption_format,key_version)
 values('${backupId}','${captureId}','${environmentId}','${owner.id}','${owner.id}','${targetBillingId}','${storageRequestId}',
   'CTBK0001','${archiveCreatedAt}',${archive.bytes.byteLength},'${integrity.metadataSha256}','${archive.archiveSha256}',
   ${storedSize},'${storedSha}','CTBE0001',1);
 commit;`);
 for(const args of [
   {...sealArgs,p_actor_id:teacher.id,p_session_id:teacher.sessionId},
   {...sealArgs,p_actor_id:student.id,p_session_id:student.sessionId},
   {...sealArgs,p_session_id:teacher.sessionId},
   {...sealArgs,p_environment_id:crypto.randomUUID()},
   {...sealArgs,p_workspace_id:ws.id},
   {...sealArgs,p_backup_id:backupIds[0]},
 ])expect(await rpc('review_read_backup_archive_seal',args)).toEqual({status:'denied'});
 const sealSignature='api.review_read_backup_archive_seal(uuid,uuid,uuid,uuid,uuid)';
 expect(sql(`select not has_function_privilege('anon','${sealSignature}','EXECUTE')
   and not has_function_privilege('authenticated','${sealSignature}','EXECUTE')
   and has_function_privilege('service_role','${sealSignature}','EXECUTE')
   and not has_table_privilege('service_role','private.review_backup_archive_seals','INSERT,UPDATE,DELETE')
   and not has_table_privilege('authenticated','private.review_backup_archive_seals','SELECT');`)).toBe('t');
 const sealCall=`api.review_read_backup_archive_seal('${owner.id}','${owner.sessionId}','${otherId}','${backupId}','${environmentId}')->>'status'`;
 for(const mutation of [
   `update auth.sessions set not_after=now()-interval '1 day' where id='${owner.sessionId}'`,
   `update auth.users set banned_until=now()+interval '1 day' where id='${owner.id}'`,
   `update private.approved_teachers set status='suspended' where user_id='${owner.id}'`,
   `update private.review_backup_archive_seals set stored_sha256=repeat('0',64) where backup_id='${backupId}'`,
   `update private.review_backup_archive_seals set creator_id='${teacher.id}' where backup_id='${backupId}'`,
   `update public.workspace_backups set retain_until=now()-interval '1 second' where id='${backupId}'`,
 ])expect(sql(`begin; ${mutation}; select ${sealCall}; rollback;`).split('\n')).toContain('denied');
 let archiveReads=0;
 const restoreDependencies:Parameters<typeof prepareCatalogReviewArchiveRestorePreflight>[2]={
   keyring,
   bucket:{
     get:(async (key:string)=>{archiveReads++;return bucket.get(key);}) as R2Bucket['get'],
     head:bucket.head.bind(bucket),
   },
 };
 await expect(prepareCatalogReviewArchiveRestorePreflight(evidenceContext,archiveRequest,{
   ...restoreDependencies,keyring:{...keyring,environmentId:crypto.randomUUID()},
 })).rejects.toMatchObject({code:'state_conflict'});
 expect(archiveReads).toBe(0);
 const storageReview=await prepareCatalogReviewArchiveRestorePreflight(evidenceContext,archiveRequest,restoreDependencies,allocateRestore);
 expect(storageReview.provenance).toEqual({backupId,captureId,archiveSha256:archive.archiveSha256});
 expect(storageReview.canRestore).toBe(false);
 expect(archiveReads).toBe(1);
 const backupDownloadPath='/v1/storage/objects/'+uuidToOpaqueId(storageRequestId);
 for(const actor of [owner,teacher,student])await request(actor,backupDownloadPath,404);
 // Replace the isolated fixture with ciphertext of the same length.
 const replaced=encrypted.bytes.slice();
 replaced[replaced.length-1]=replaced[replaced.length-1]!^1;
 await bucket.put(storedKey,replaced);
 try {
   await expect(prepareCatalogReviewArchiveRestorePreflight(evidenceContext,archiveRequest,restoreDependencies))
     .rejects.toMatchObject({code:'state_conflict'});
 } finally { await bucket.put(storedKey,encrypted.bytes); }
 expect(storageReview.bucketPreflight.checkedTargetKeyCount).toBe(10);
 const relationPlan=storageReview.relations!;
 const rowPlan=relationPlan.rows;
 const targetCourse=storageReview.plan.targetWorkspaceId;
 expect(rowPlan.workspaces).toMatchObject([{id:targetCourse,created_by:owner.id,draft_revision:pinRevision}]);
 const liveLessonRow=rowPlan.lessons.find(r=>r.title==='Synthetic pin lesson')!;
 const liveProblemRow=rowPlan.problems.find(r=>r.title==='Synthetic pin problem')!;
 const deletedLessonRow=rowPlan.lessons.find(r=>r.title==='Synthetic deleted lesson')!;
 expect(liveLessonRow).toMatchObject({workspace_id:targetCourse,deleted_at:null});
 expect(liveProblemRow).toMatchObject({workspace_id:targetCourse,lesson_id:liveLessonRow.id,grading_version:'2',points:20});
 expect(deletedLessonRow).toMatchObject({workspace_id:targetCourse,deleted_at:expect.any(String)});
 expect(rowPlan.problems.find(r=>r.title==='Synthetic deleted problem')).toMatchObject({
   workspace_id:targetCourse,lesson_id:deletedLessonRow.id,grading_version:'9007199254740993',deleted_at:expect.any(String),
 });
 expect(rowPlan.publications).toMatchObject([{
   workspace_id:targetCourse,snapshot_id:rowPlan.publication_snapshots[0]?.id,join_enabled:false,
   approval_required:true,status:'offline',
 }]);
 expect(relationPlan.history.publications).toMatchObject([{status:'published'}]);
 expect(rowPlan.enrollments).toMatchObject([{workspace_id:targetCourse,student_id:student.id,
   publication_id:rowPlan.publications[0]?.id,status:'pending',approved_at:null}]);
 expect(relationPlan.history.enrollments).toMatchObject([{id:rowPlan.enrollments[0]?.id,status:'active',approvedAt:expect.any(String)}]);
 expect(rowPlan.publication_snapshot_problems).toMatchObject([{problem_id:liveProblemRow.id,grading_version:'1',max_points:10}]);
 expect(rowPlan.publication_snapshots).toMatchObject([{source_draft_revision:historicalPinRevision}]);
 expect(rowPlan.problem_private_materials).toMatchObject([{problem_id:liveProblemRow.id,
   answer_sha256:pinAnswerSha}]);
 expect(rowPlan.problem_tests).toMatchObject([{problem_id:liveProblemRow.id,visibility:'hidden',sha256:pinTestSha}]);
 expect(rowPlan.storage_objects).toHaveLength(10);
 expect(rowPlan.storage_object_dependencies).toHaveLength(7);
 expect(rowPlan.problem_deadlines).toHaveLength(1);
 expect(rowPlan.enrollment_problem_visibility).toMatchObject([{visible:false,changed_by:owner.id}]);
 expect(rowPlan.classroom_announcements).toHaveLength(2);
 expect(rowPlan.workspace_versions).toMatchObject([{draft_revision:versionRevision,label:'server snapshot',created_by:owner.id}]);
 expect(rowPlan.submissions).toHaveLength(2);
 expect(rowPlan.grading_runs).toMatchObject([{score:9,grader_user_id:owner.id,engine_version:'f3f-verified-fixture'}]);
 expect(rowPlan.grading_test_results).toMatchObject([{visibility:'hidden',test_ref:'hidden-fixture',earned_points:9}]);
 expect(rowPlan.grades).toMatchObject([{source:'verified_run',score:9},{source:'manual',score:8}]);
 expect(rowPlan.student_feedback).toMatchObject([{body:'Synthetic line feedback',file_path:'main.py',line_start:1,line_end:1}]);
 expect(rowPlan.resubmission_requests).toHaveLength(2);
 expect(rowPlan.student_progress).toHaveLength(1);
 expect(rowPlan.student_code_versions).toHaveLength(2);
 expect(rowPlan.problem_attempts).toMatchObject([{outcome:'failed',counted:true,reported_score:2}]);
 const extra=structuredClone(pinSource) as {learningSource:{records:{draft_lessons:Row[]}}};
 extra.learningSource.records.draft_lessons[0]!.unexpected_authority='synthetic';
 expect(()=>buildReviewRestoreRelations(otherId,extra,{
   plan:storageReview.plan,verifiedAccounts:storageReview.verifiedAccounts,
   rewrites:[...storageReview.rewritten,...storageReview.publicationRewrites,...storageReview.workspaceVersionRewrites,...storageReview.gradingDetailRewrites],
 },restoreContext)).toThrow();
 expect(storageReview.storageQuota.requiredBytes).toBe(String(pinAnswerBytes.byteLength+pinTestBytes.byteLength+pinStudentFileBytes.byteLength+
   [...storageReview.rewritten,...storageReview.publicationRewrites,...storageReview.workspaceVersionRewrites,...storageReview.gradingDetailRewrites].reduce((sum,x)=>sum+x.bytes.byteLength,0)));
 const orphanTarget=storageReview.plan.objects.find(x=>x.purpose==='private_material')!.targetKey;
 expect(await bucket.head(orphanTarget)).toBeNull();
 // An unregistered physical object must still block the exact same plan.
 await bucket.put(orphanTarget,new Uint8Array([42]));
 try {
   restoreCursor=0;
   await expect(prepareCatalogReviewArchiveRestorePreflight(evidenceContext,archiveRequest,restoreDependencies,allocateRestore))
     .rejects.toMatchObject({code:'state_conflict'});
   expect(await bucket.head(orphanTarget)).not.toBeNull();
 } finally { await bucket.delete(orphanTarget); }

 // Exercise actual capture, quota reservation, conditional write and DB
 // sealing. Fail after physical creation to exercise restart on the same ID.
 const backupJobId=crypto.randomUUID();
 const backupJobInput={workspaceId:otherId,jobId:backupJobId};
 const storageDeps={bucket,keyring,writeKeyVersion:1};
 let jobObjectKey='';
 await expect(storeReviewBackupArchive(evidenceContext,backupJobInput,{
   ...storageDeps,bucket:{
     get:bucket.get.bind(bucket),
     async put(key,value,options){
       jobObjectKey=key;
       expect(await bucket.put(key,value,options)).not.toBeNull();
       throw new Error('Synthetic interruption after conditional PUT');
     },
   },
 })).rejects.toThrow('Synthetic interruption after conditional PUT');
 expect(jobObjectKey).toMatch(/^workspaces\//);
 expect(sql(`select state from private.review_backup_archive_jobs where id='${backupJobId}';`)).toBe('reserved');
 expect(await rpc('review_read_backup_archive_seal',{...sealArgs,p_backup_id:backupJobId})).toEqual({status:'denied'});
 const sealedJob=await storeReviewBackupArchive(evidenceContext,backupJobInput,storageDeps);
 expect(sealedJob).toEqual({backupId:backupJobId,canRestore:false});
 expect(await storeReviewBackupArchive(evidenceContext,backupJobInput,storageDeps)).toEqual(sealedJob);
 expect(sql(`select count(*) from public.workspace_backups where id='${backupJobId}';`)).toBe('1');
 expect(sql(`select status from public.storage_objects where object_key='${jobObjectKey}';`)).toBe('ready');
 expect(await rpc('review_read_backup_archive_seal',{...sealArgs,p_backup_id:backupJobId})).toMatchObject({
   objectKey:jobObjectKey,evidence:{backupId:backupJobId,archiveFormat:'CTBK0001',sourceWorkspaceId:otherId},
 });
 await expect(storeReviewBackupArchive(evidenceContext,{...backupJobInput,workspaceId:ws.id},storageDeps))
   .rejects.toMatchObject({code:'not_found'});
 expect(sql("select not has_function_privilege('anon','api.review_backup_archive_job(uuid,uuid,uuid,uuid,uuid,text,jsonb)','EXECUTE') and not has_function_privilege('authenticated','api.review_backup_archive_job(uuid,uuid,uuid,uuid,uuid,text,jsonb)','EXECUTE');")).toBe('t');
 restoreCursor=0;
 expect(await prepareCatalogReviewArchiveRestorePreflight(evidenceContext,{...archiveRequest,backupId:backupJobId},
   restoreDependencies,allocateRestore)).toMatchObject({provenance:{backupId:backupJobId},canRestore:false});

 const holdJob={...archiveRequest,backupId:backupJobId,jobId:crypto.randomUUID()};
 restoreCursor=0;
 const held=await reserveReviewRestoreObjects(evidenceContext,holdJob,storageDeps,allocateRestore);
 expect(held).toEqual({targetWorkspaceId:storageReview.plan.targetWorkspaceId,
   reservedBytes:storageReview.storageQuota.requiredBytes,canRestore:false});
 expect(await reserveReviewRestoreObjects(evidenceContext,holdJob,storageDeps)).toEqual(held);
 // A new Worker invocation replays the durable allocation, without the
 // original allocator or a fresh target UUID. No R2 writes are permitted.
 const heldReplay=await prepareHeldReviewRestoreObjects(evidenceContext,holdJob,storageDeps);
 expect(heldReplay.plan.targetWorkspaceId).toBe(held.targetWorkspaceId);
 expect(heldReplay.plan.ids).toEqual(storageReview.plan.ids);
 expect(heldReplay.canRestore).toBe(false);
 expect(heldReplay.targetObjects).toHaveLength(storageReview.plan.objects.length);
 expect(heldReplay.targetObjects!.reduce((n,o)=>n+o.bytes.byteLength,0)).toBe(Number(held.reservedBytes));
 for(const object of heldReplay.targetObjects!){
   expect(createHash('sha256').update(object.bytes).digest('hex')).toBe(object.sha256);
   expect(String(object.bytes.byteLength)).toBe(object.size_bytes);
   expect(await bucket.head(object.object_key)).toBeNull();
 }
 const retryArgs={p_actor_id:owner.id,p_session_id:owner.sessionId,p_environment_id:environmentId,
   p_job_id:holdJob.jobId,p_backup_id:backupJobId,p_source_workspace_id:otherId,p_billing_account_id:targetBillingId};
 expect(await rpc('review_reserve_archive_restore',{...retryArgs,p_plan:{workspaceId:held.targetWorkspaceId}}))
   .toEqual({status:'conflict'});
 const originalRelationHash=sql(`select relation_sha256 from private.review_archive_restore_holds where id='${holdJob.jobId}';`);
 sql(`update private.review_archive_restore_holds set relation_sha256=repeat('0',64) where id='${holdJob.jobId}';`);
 try {
   await expect(prepareHeldReviewRestoreObjects(evidenceContext,holdJob,storageDeps)).rejects.toMatchObject({code:'state_conflict'});
 } finally {
   sql(`update private.review_archive_restore_holds set relation_sha256='${originalRelationHash}' where id='${holdJob.jobId}';`);
 }
 // Physical collision after the hold must still fail closed. The preflight
 // must never delete or replace the colliding object.
 const replayCollision=heldReplay.targetObjects![0]!.object_key;
 await bucket.put(replayCollision,new Uint8Array([99]));
 try {
   await expect(prepareHeldReviewRestoreObjects(evidenceContext,holdJob,storageDeps)).rejects.toMatchObject({code:'state_conflict'});
   expect(await bucket.head(replayCollision)).not.toBeNull();
 } finally { await bucket.delete(replayCollision); }

 expect(sql(`select not exists(select 1 from public.workspaces where id='${held.targetWorkspaceId}')
   and not exists(select 1 from public.storage_objects where workspace_id='${held.targetWorkspaceId}');`)).toBe('t');
 for(const planned of storageReview.plan.objects)expect(await bucket.head(planned.targetKey)).toBeNull();
 restoreCursor=0;
 await expect(reserveReviewRestoreObjects(evidenceContext,{...holdJob,jobId:crypto.randomUUID()},
   storageDeps,allocateRestore)).rejects.toMatchObject({code:'state_conflict'});
 // Ordinary authorized reservation must not consume a same-account held
 // request UUID, even under a different existing workspace's canonical key.
 const heldIdentityIds=heldReplay.targetObjects!.map(row=>row.request_id);
 const identityProbe=crypto.randomUUID();
 const identityInventory=(await bucket.list()).objects.map(o=>o.key).sort();
 const identityState=()=>sql(`select jsonb_build_object(
   'hold',(select to_jsonb(h) from private.review_archive_restore_holds h where id='${holdJob.jobId}'),
   'usage',(select to_jsonb(u) from public.storage_usage u where billing_account_id='${targetBillingId}'),
   'registry',(select count(*) from public.storage_objects));`);
 const identityBefore=identityState();
 // Whole-database aggregate remains DB-owner-only; no environment-scoped
 // API is allowed to read global registry data.
 const capacity=()=>JSON.parse(sql(`select jsonb_build_object(
   'ready',ready_bytes::text,'reserved',reserved_bytes::text,'pending',delete_pending_bytes::text,
   'held',restore_held_bytes::text,'expiredHeld',expired_restore_held_bytes::text,
   'backupPending',backup_cleanup_pending_bytes::text,'registry',registry_charged_bytes::text,
   'accounted',accounted_bytes::text) from private.review_storage_capacity_accounting;`)) as Record<string,string>;
 const capacityInitial=capacity();
 expect(BigInt(capacityInitial.held!)).toBeGreaterThanOrEqual(BigInt(held.reservedBytes));
 expect(BigInt(capacityInitial.accounted!)).toBe(BigInt(capacityInitial.registry!)+BigInt(capacityInitial.held!));
 expect(BigInt(capacityInitial.expiredHeld!)).toBeLessThanOrEqual(BigInt(capacityInitial.held!));
 expect(sql(`select bool_and(not has_table_privilege(rolname,'private.review_storage_capacity_accounting','SELECT')
   and not has_table_privilege(rolname,'private.review_storage_capacity_accounting','INSERT')
   and not has_table_privilege(rolname,'private.review_storage_capacity_accounting','UPDATE')
   and not has_table_privilege(rolname,'private.review_storage_capacity_accounting','DELETE'))
   from pg_roles where rolname in ('service_role','anon','authenticated');`)).toBe('t');

 // No browser-selected environment, actor or session. Even service_role cannot read the view.
 const restoreDetailPath=restorePath+'/'+holdJob.jobId;
 for(const user of [student,teacher,owner]){
   await request(user,restorePath+'/list',403,'POST',{});
   await request(user,restoreDetailPath,403);
 }
 await request(admin,restorePath+'/list',400,'POST',{environmentId});
 await request(admin,restorePath+'/'+crypto.randomUUID(),404);
 const restoreList=await request(admin,restorePath+'/list',200,'POST',{phase:'reserved'});
 expect(restoreList.headers.get('cache-control')).toContain('no-store');
 const directory=await restoreList.json() as {data:{items:Row[]}};
 const detail=(await (await request(admin,restoreDetailPath,200)).json() as {data:Row}).data;
 expect(directory.data.items).toContainEqual(detail);
 expect(detail).toMatchObject({jobId:holdJob.jobId,phase:'reserved',sourceId:otherId,
   targetId:heldReplay.plan.targetWorkspaceId,objectCount:heldIdentityIds.length,createdCount:0,pendingPuts:0,
   reservedBytes:String(held.reservedBytes),heldBytes:String(held.reservedBytes)});
 expect(JSON.stringify(detail)).not.toMatch(/token|object.key|session|actor|sha256|email/i);
 sql(`update private.review_restore_operator_scope set environment_id=gen_random_uuid();`);
 try{
   await request(admin,restoreDetailPath,404);
   expect(await (await request(admin,restorePath+'/list',200,'POST',{})).json()).toEqual({data:{items:[],nextCursor:null}});
 }finally{sql(`update private.review_restore_operator_scope set environment_id='${environmentId}';`);}
 // A completed authority read pins the environment until transaction end.
 const scopeReader=openPolicyFixtureSession();
 try{
   scopeReader.start(`do $scope_reader$
   begin
     if api.review_admin_restore_operations('${admin.id}','${admin.sessionId}','${holdJob.jobId}',null,null)->>'status' is distinct from 'ok'
       then raise exception 'Expected approved restore scope'; end if;
   end $scope_reader$;`);
   await observeSql(`select exists(select 1 from pg_stat_activity where application_name='${scopeReader.label}'
     and state='idle in transaction' and query like 'do $scope_reader$%');`,3000);
   sql(`do $scope_lock$
   begin
     begin
       perform 1 from private.review_restore_operator_scope where operator_id='${admin.id}' for update nowait;
       raise exception 'Restore scope not pinned by reader';
     exception when lock_not_available then null; end;
   end $scope_lock$;`);
 }finally{await scopeReader.finish();}
 // Reverse order: an uncommitted reassignment must not expose the old
 // environment, even though the old row is still visible in MVCC.
 const scopeWriter=openPolicyFixtureSession();
 try{
   scopeWriter.start(`update private.review_restore_operator_scope set environment_id=gen_random_uuid()
     where operator_id='${admin.id}';`);
   await observeSql(`select exists(select 1 from pg_stat_activity where application_name='${scopeWriter.label}'
     and state='idle in transaction' and query like 'update private.review_restore_operator_scope%');`,3000);
   await request(admin,restoreDetailPath,403);
   await request(admin,restorePath+'/list',403,'POST',{});
   sql(`begin;
   update private.review_archive_restore_holds set expires_at=now()-interval '1 second' where id='${holdJob.jobId}';
   do $scope_inspection$
   declare r uuid;
   begin
     insert into private.review_inspection_requests(job_id,requester,requester_session,reason)
       values('${holdJob.jobId}','${owner.id}','${owner.sessionId}','expired_hold') returning id into r;
     if private.review_acknowledge_inspection(r,'${admin.id}','${admin.sessionId}')
       or exists(select 1 from private.review_inspection_receipts where request_id=r)
       then raise exception 'Busy scope permitted inspection acknowledgement'; end if;
   end $scope_inspection$;
   rollback;`);
 }finally{await scopeWriter.finish();}
 expect(await (await request(admin,restoreDetailPath,200)).json()).toEqual({data:detail});
 expect(sql(`select not has_table_privilege('service_role','private.review_restore_operations','SELECT')
   and not has_table_privilege('service_role','private.review_restore_operator_scope','INSERT')
   and not has_function_privilege('authenticated','api.review_admin_restore_operations(uuid,uuid,uuid,uuid,text)','EXECUTE')
   and not has_function_privilege('anon','api.review_admin_restore_operations(uuid,uuid,uuid,uuid,text)','EXECUTE')
   and not has_function_privilege('service_role','private.review_acknowledge_inspection(uuid,uuid,uuid)','EXECUTE');`)).toBe('t');
 expect(identityState()).toBe(identityBefore);
 expect((await bucket.list()).objects.map(o=>o.key).sort()).toEqual(identityInventory);
 sql(`begin;
 update private.review_archive_restore_holds set expires_at=now()-interval '1 second' where id='${holdJob.jobId}';
 do $inspection$
 declare r uuid; stale uuid;
 begin
   insert into private.review_inspection_requests(job_id,requester,requester_session,reason)
     values('${holdJob.jobId}','${owner.id}','${owner.sessionId}','expired_hold') returning id into r;
   insert into private.review_inspection_requests(job_id,requester,requester_session,reason,requested_at,expires_at)
     values('${holdJob.jobId}','${owner.id}','${owner.sessionId}','expired_hold',now()-interval '6 minutes',now()-interval '1 minute') returning id into stale;
   if (api.review_admin_restore_operations('${admin.id}','${admin.sessionId}','${holdJob.jobId}',null,null)->'items'->0->>'heldBytes') is distinct from '${held.reservedBytes}'
     then raise exception 'Expired hold lost its reserved capacity'; end if;
   if private.review_acknowledge_inspection(stale,'${admin.id}','${admin.sessionId}') then raise exception 'Expired approval'; end if;
   if private.review_acknowledge_inspection(r,'${teacher.id}','${teacher.sessionId}') then raise exception 'Non-admin approval'; end if;
   begin
     update private.review_inspection_requests set reason='uncertain_cleanup' where id=r;
     raise exception 'Request changed';
   exception when check_violation then null; end;
   if not private.review_acknowledge_inspection(r,'${admin.id}','${admin.sessionId}') then raise exception 'Missing acknowledgement'; end if;
   if private.review_acknowledge_inspection(r,'${admin.id}','${admin.sessionId}') then raise exception 'Duplicate approval'; end if;
   begin
     delete from private.review_inspection_receipts where request_id=r;
     raise exception 'Receipt deleted';
   exception when check_violation then null; end;
   if not exists(select 1 from private.review_inspection_receipts where request_id=r and approver='${admin.id}')
     or not exists(select 1 from private.review_archive_restore_holds where id='${holdJob.jobId}' and released_at is null)
     then raise exception 'Invalid inspection result'; end if;
   -- Rehearse the real safe unclaimed-expiry release, then roll everything back.
   perform api.review_release_expired_archive_restore_holds('${environmentId}',25);
   if (api.review_admin_restore_operations('${admin.id}','${admin.sessionId}','${holdJob.jobId}',null,null)->'items'->0->>'heldBytes') is distinct from '0'
     or (api.review_admin_restore_operations('${admin.id}','${admin.sessionId}','${holdJob.jobId}',null,null)->'items'->0->>'reservedBytes') is distinct from '${held.reservedBytes}'
     then raise exception 'Released hold confused current and historical capacity'; end if;
 end $inspection$;
 rollback;`);
 sql(`begin;
 do $held_identity$
 declare candidate uuid;
 begin
   foreach candidate in array array[${heldIdentityIds.map(id=>"'"+id+"'::uuid").join(',')}] loop
     begin
       perform api.reserve_storage_object('${owner.id}',candidate,'workspace_file',1,repeat('b',64),
         '${otherId}',null,'workspaces/${otherId}/student/files/'||candidate::text);
       raise exception 'Held identity unexpectedly reserved';
     exception when raise_exception then
       if sqlerrm <> 'Idempotency parameter mismatch' then raise; end if;
     end;
   end loop;
   perform api.reserve_storage_object('${owner.id}','${identityProbe}','workspace_file',1,repeat('b',64),
     '${otherId}',null,'workspaces/${otherId}/student/files/${identityProbe}');
   if not exists(select 1 from public.storage_objects where request_id='${identityProbe}' and status='reserved')
   then raise exception 'Independent reservation did not create its row'; end if;
 end $held_identity$;
 rollback;`);
 expect(identityState()).toBe(identityBefore);
 expect((await bucket.list()).objects.map(o=>o.key).sort()).toEqual(identityInventory);
 // Transaction-wide snapshots are not a supported namespace fence.
 // Reject both stronger isolation levels even for an otherwise fresh UUID.
 for(const isolation of ['repeatable read','serializable']){
   sql(`begin isolation level ${isolation};
   do $isolation_fence$
   begin
     begin
       perform api.reserve_storage_object('${owner.id}','${identityProbe}','workspace_file',1,repeat('b',64),
         '${otherId}',null,'workspaces/${otherId}/student/files/${identityProbe}');
       raise exception 'Unsupported isolation allowed registry reservation';
     exception when raise_exception then
       if sqlerrm<>'Idempotency parameter mismatch' then raise; end if;
     end;
     begin
       insert into public.lessons(id,workspace_id,title,position)
         values('${identityProbe}','${otherId}','Synthetic isolation probe',100);
       raise exception 'Unsupported isolation allowed lesson creation';
     exception when raise_exception then
       if sqlerrm<>'Idempotency parameter mismatch' then raise; end if;
     end;
     begin
       perform api.create_workspace('${teacher.id}','Synthetic isolation probe');
       raise exception 'Unsupported isolation allowed workspace creation';
     exception when raise_exception then
       if sqlerrm<>'Idempotency parameter mismatch' then raise; end if;
     end;
     if api.review_reserve_archive_restore('${owner.id}','${owner.sessionId}','${environmentId}',
       '${holdJob.jobId}','${backupJobId}','${otherId}','${targetBillingId}','{}'::jsonb)->>'status' is distinct from 'conflict'
       then raise exception 'Unsupported isolation allowed restore reservation'; end if;
     if api.review_claim_archive_restore_write('${owner.id}','${owner.sessionId}','${environmentId}',
       '${holdJob.jobId}','${backupJobId}','${otherId}','${targetBillingId}',
       repeat('0',64),repeat('0',64))->>'status' is distinct from 'conflict'
       then raise exception 'Unsupported isolation allowed restore claim'; end if;
   end $isolation_fence$;
   rollback;`);
   expect(identityState()).toBe(identityBefore);
   expect((await bucket.list()).objects.map(o=>o.key).sort()).toEqual(identityInventory);
 }
 // Cross-account fixture is transaction-local: no persistent course or
 // account changes. Use the actual approved teacher and canonical upload RPC.
 sql(`begin;
 do $cross_account_identity$
 declare other_workspace uuid; other_billing uuid; candidate uuid;
 begin
   select id into strict other_workspace from api.create_workspace('${teacher.id}','Synthetic cross-account fence');
   select billing_account_id into strict other_billing from public.workspaces where id=other_workspace;
   if other_billing='${targetBillingId}' then raise exception 'Expected distinct billing accounts'; end if;
   foreach candidate in array array[${heldIdentityIds.map(id=>"'"+id+"'::uuid").join(',')}] loop
     begin
       perform api.reserve_storage_object('${teacher.id}',candidate,'workspace_file',1,repeat('b',64),
         other_workspace,null,'workspaces/'||other_workspace::text||'/student/files/'||candidate::text);
       raise exception 'Cross-account held identity unexpectedly reserved';
     exception when raise_exception then
       if sqlerrm <> 'Idempotency parameter mismatch' then raise; end if;
     end;
   end loop;
   perform api.reserve_storage_object('${teacher.id}','${identityProbe}','workspace_file',1,repeat('b',64),
     other_workspace,null,'workspaces/'||other_workspace::text||'/student/files/${identityProbe}');
   if not exists(select 1 from public.storage_objects where request_id='${identityProbe}'
     and billing_account_id=other_billing and status='reserved')
   then raise exception 'Independent cross-account reservation did not create its row'; end if;
 end $cross_account_identity$;
 rollback;`);
 expect(identityState()).toBe(identityBefore);
 expect((await bucket.list()).objects.map(o=>o.key).sort()).toEqual(identityInventory);
 // Concurrent ordinary reservations must not conflict with each other.
 // Hold a shared namespace lock in a separate session (no billing lock);
 // the existing reservation RPC must still insert, but an exclusive
 // restore namespace acquisition must fail while these readers exist.
 const sharedIdentityLocker=openPolicyFixtureSession();
 try{
   sharedIdentityLocker.start('select pg_advisory_xact_lock_shared(260601::bigint);');
   await observeSql(`select exists(select 1 from pg_stat_activity a join pg_locks l on l.pid=a.pid
     where a.application_name='${sharedIdentityLocker.label}' and l.locktype='advisory'
       and l.classid=0 and l.objid=260601 and l.objsubid=1 and l.mode='ShareLock' and l.granted);`,3000);
   sql(`begin; set local lock_timeout='500ms';
   do $shared_identity_lock$
   begin
     if pg_try_advisory_xact_lock(260601::bigint) then
       raise exception 'Shared registry namespace unexpectedly allowed exclusive restore';
     end if;
     perform api.reserve_storage_object('${owner.id}','${identityProbe}','workspace_file',1,repeat('b',64),
       '${otherId}',null,'workspaces/${otherId}/student/files/${identityProbe}');
     if not exists(select 1 from public.storage_objects where request_id='${identityProbe}' and status='reserved')
       then raise exception 'Shared namespace prevented ordinary reservation'; end if;
   end $shared_identity_lock$;
   rollback;`);
 }finally{await sharedIdentityLocker.finish();}
 expect(identityState()).toBe(identityBefore);
 // A competing namespace owner must cause ordinary registry insertion to
 // fail immediately, not wait while holding an existing billing row lock.
 const identityLocker=openPolicyFixtureSession();
 try{
   identityLocker.start('select pg_advisory_xact_lock(260601::bigint);');
   await observeSql(`select exists(select 1 from pg_stat_activity a join pg_locks l on l.pid=a.pid
     where a.application_name='${identityLocker.label}' and l.locktype='advisory'
       and l.classid=0 and l.objid=260601 and l.objsubid=1 and l.granted);`,3000);
   sql(`begin; set local lock_timeout='500ms';
   do $identity_lock_busy$
   begin
     perform 1 from public.billing_accounts where id='${targetBillingId}' for update;
     begin
       perform api.reserve_storage_object('${owner.id}','${identityProbe}','workspace_file',1,repeat('b',64),
         '${otherId}',null,'workspaces/${otherId}/student/files/${identityProbe}');
       raise exception 'Busy namespace unexpectedly allowed reservation';
     exception when raise_exception then
       if sqlerrm <> 'Idempotency parameter mismatch' then raise; end if;
     end;
   end $identity_lock_busy$;
   rollback;`);
 }finally{await identityLocker.finish();}
 expect(identityState()).toBe(identityBefore);
 // Auth is provider-managed: do not attach new triggers to auth.users or
 // auth.sessions in this candidate. Verify real Auth API behavior while a
 // competing restore owns the namespace, then verify recovery after release.
 const authFenceEmail='ct-restore-auth-'+crypto.randomUUID()+'@example.invalid';
 const authFencePassword='It-'+crypto.randomUUID();
 const authFenceCreate=()=>localFetch(base+'/auth/v1/admin/users',{method:'POST',
   headers:{...serverHeaders(),'Content-Type':'application/json'},
   body:JSON.stringify({email:authFenceEmail,password:authFencePassword,email_confirm:true})});
 const authFenceLock=openPolicyFixtureSession();
 try{
   authFenceLock.start('select pg_advisory_xact_lock(260601::bigint);');
   await observeSql(`select exists(select 1 from pg_stat_activity a join pg_locks l on l.pid=a.pid
     where a.application_name='${authFenceLock.label}' and l.locktype='advisory'
       and l.classid=0 and l.objid=260601 and l.objsubid=1 and l.granted);`,3000);
   const denied=await authFenceCreate();
   expect(denied.status).toBeGreaterThanOrEqual(400);
   await denied.body?.cancel();
   expect(sql(`select count(*) from auth.users where email='${authFenceEmail}';`)).toBe('0');
   // Existing user login does not create a profile. Sessions are not fenced
   // by this patch; record this boundary rather than claiming full coverage.
   const login=await localFetch(base+'/auth/v1/token?grant_type=password',{method:'POST',
     headers:{apikey:publishable,'Content-Type':'application/json'},
     body:JSON.stringify({email:student.email,password:student.password})});
   expect(login.status).toBe(200);
   const session=await login.json() as {access_token:string};
   const sessionId=claims(session.access_token).session_id;
   expect(typeof sessionId==='string'&&uuid.test(sessionId)).toBe(true);
 }finally{await authFenceLock.finish();}
 const recoveredAuth=await authFenceCreate();
 expect(recoveredAuth.status).toBeLessThan(300);
 const recoveredUser=await recoveredAuth.json() as {id:string};
 expect(uuid.test(recoveredUser.id)).toBe(true);
 expect(sql(`select exists(select 1 from public.profiles where id='${recoveredUser.id}') and exists(select 1 from public.user_roles where user_id='${recoveredUser.id}' and role='student');`)).toBe('t');
 const recoveredLogin=await localFetch(base+'/auth/v1/token?grant_type=password',{method:'POST',
   headers:{apikey:publishable,'Content-Type':'application/json'},
   body:JSON.stringify({email:authFenceEmail,password:authFencePassword})});
 expect(recoveredLogin.status).toBe(200);
 const recoveredTokens=await recoveredLogin.json() as {access_token:string;refresh_token:string};
 const refreshed=await localFetch(base+'/auth/v1/token?grant_type=refresh_token',{method:'POST',
   headers:{apikey:publishable,'Content-Type':'application/json'},body:JSON.stringify({refresh_token:recoveredTokens.refresh_token})});
 expect(refreshed.status).toBe(200);
 const refreshedTokens=await refreshed.json() as {access_token:string};
 const signedOut=await localFetch(base+'/auth/v1/logout?scope=local',{method:'POST',
   headers:{apikey:publishable,Authorization:'Bearer '+refreshedTokens.access_token}});
 expect(signedOut.status).toBeLessThan(300);
 await signedOut.body?.cancel();
 expect(identityState()).toBe(identityBefore);
 expect((await bucket.list()).objects.map(o=>o.key).sort()).toEqual(identityInventory);
 // Draft identity writers share the namespace with storage reservations.
 // Use a held storage UUID on both entity tables, not just same-type IDs.
 const draftFenceId=heldIdentityIds[0]!;
 const draftFenceLesson=crypto.randomUUID(),draftFenceProblem=crypto.randomUUID();
 const draftFenceRevision=sql(`select draft_revision from public.workspaces where id='${otherId}';`);
 sql(`begin;
 do $draft_identity$
 begin
   begin
     insert into public.lessons(id,workspace_id,title,position)
       values('${draftFenceId}','${otherId}','Synthetic denied lesson',100);
     raise exception 'Held lesson identity unexpectedly inserted';
   exception when raise_exception then
     if sqlerrm <> 'Idempotency parameter mismatch' then raise; end if;
   end;
   insert into public.lessons(id,workspace_id,title,position)
     values('${draftFenceLesson}','${otherId}','Synthetic independent lesson',100);
   begin
     insert into public.problems(id,workspace_id,lesson_id,title,problem_type,language,points,position)
       values('${draftFenceId}','${otherId}','${draftFenceLesson}','Synthetic denied problem','console','python',1,0);
     raise exception 'Held problem identity unexpectedly inserted';
   exception when raise_exception then
     if sqlerrm <> 'Idempotency parameter mismatch' then raise; end if;
   end;
   insert into public.problems(id,workspace_id,lesson_id,title,problem_type,language,points,position)
     values('${draftFenceProblem}','${otherId}','${draftFenceLesson}','Synthetic independent problem','console','python',1,0);
   begin
     update public.problems set id='${draftFenceId}' where id='${draftFenceProblem}';
     raise exception 'Held problem identity unexpectedly updated';
   exception when raise_exception then
     if sqlerrm <> 'Idempotency parameter mismatch' then raise; end if;
   end;
   update public.lessons set title='Synthetic normal edit' where id='${draftFenceLesson}';
   update public.problems set id=id,title='Synthetic normal edit' where id='${draftFenceProblem}';
   if not exists(select 1 from public.lessons where id='${draftFenceLesson}' and title='Synthetic normal edit')
      or not exists(select 1 from public.problems where id='${draftFenceProblem}' and title='Synthetic normal edit')
   then raise exception 'Independent draft edit was not preserved'; end if;
 end $draft_identity$;
 rollback;`);
 expect(sql(`select draft_revision from public.workspaces where id='${otherId}';`)).toBe(draftFenceRevision);
 expect(identityState()).toBe(identityBefore);
 expect((await bucket.list()).objects.map(o=>o.key).sort()).toEqual(identityInventory);
 // Use valid ready references and a fresh parent in a rollback fixture.
 // No R2 writes: this exercises SQL identity guards, not byte integrity.
 const childFenceNode=crypto.randomUUID(),childFenceTest=crypto.randomUUID(),childFenceLibrary=crypto.randomUUID();
 const childFenceBlob=crypto.randomUUID();
 const childFenceKey='workspaces/'+otherId+'/private/libraries/'+childFenceBlob;
 sql(`begin;
 do $draft_child_identity$
 declare candidate uuid; relation_name text; statement text;
 begin
   insert into public.lessons(id,workspace_id,title,position)
     values('${draftFenceLesson}','${otherId}','Synthetic child lesson',100);
   insert into public.problems(id,workspace_id,lesson_id,title,problem_type,language,points,position)
     values('${draftFenceProblem}','${otherId}','${draftFenceLesson}','Synthetic child problem','console','python',1,0);
   perform api.reserve_storage_object('${owner.id}','${childFenceBlob}','library',1,repeat('c',64),
     '${otherId}',null,'${childFenceKey}');
   perform api.complete_storage_object('${owner.id}','${childFenceBlob}',1,repeat('c',64));
   foreach candidate in array array['${draftFenceId}'::uuid,'${childFenceNode}'::uuid] loop
     begin
       insert into public.problem_project_nodes(id,workspace_id,problem_id,path,node_type)
         values(candidate,'${otherId}','${draftFenceProblem}','synthetic-folder','folder');
       if candidate='${draftFenceId}' then raise exception 'Held node identity unexpectedly inserted'; end if;
     exception when raise_exception then
       if candidate<>'${draftFenceId}' or sqlerrm<>'Idempotency parameter mismatch' then raise; end if;
     end;
   end loop;
   foreach candidate in array array['${draftFenceId}'::uuid,'${childFenceTest}'::uuid] loop
     begin
       insert into public.problem_tests(id,workspace_id,problem_id,test_type,visibility,weight,position,payload_object_key,sha256,size_bytes)
         values(candidate,'${otherId}','${draftFenceProblem}','console','public',1,0,'${pinTestKey}','${pinTestSha}',${pinTestBytes.byteLength});
       if candidate='${draftFenceId}' then raise exception 'Held test identity unexpectedly inserted'; end if;
     exception when raise_exception then
       if candidate<>'${draftFenceId}' or sqlerrm<>'Idempotency parameter mismatch' then raise; end if;
     end;
   end loop;
   foreach candidate in array array['${draftFenceId}'::uuid,'${childFenceLibrary}'::uuid] loop
     begin
       insert into public.workspace_libraries(id,workspace_id,name,purpose,object_key,sha256,size_bytes)
         values(candidate,'${otherId}','synthetic.jar','classpath','${childFenceKey}',repeat('c',64),1);
       if candidate='${draftFenceId}' then raise exception 'Held library identity unexpectedly inserted'; end if;
     exception when raise_exception then
       if candidate<>'${draftFenceId}' or sqlerrm<>'Idempotency parameter mismatch' then raise; end if;
     end;
   end loop;
   foreach statement in array array[
     'update public.problem_project_nodes set id=''${draftFenceId}'' where id=''${childFenceNode}''',
     'update public.problem_tests set id=''${draftFenceId}'' where id=''${childFenceTest}''',
     'update public.workspace_libraries set id=''${draftFenceId}'' where id=''${childFenceLibrary}'''
   ] loop
     begin
       execute statement;
       raise exception 'Held child identity unexpectedly updated';
     exception when raise_exception then
       if sqlerrm<>'Idempotency parameter mismatch' then raise; end if;
     end;
   end loop;
   update public.problem_project_nodes set path='synthetic-renamed' where id='${childFenceNode}';
   update public.problem_tests set id=id,weight=2 where id='${childFenceTest}';
   update public.workspace_libraries set name='synthetic-renamed.jar' where id='${childFenceLibrary}';
   if not exists(select 1 from public.problem_project_nodes where id='${childFenceNode}' and path='synthetic-renamed')
     or not exists(select 1 from public.problem_tests where id='${childFenceTest}' and weight=2)
     or not exists(select 1 from public.workspace_libraries where id='${childFenceLibrary}' and name='synthetic-renamed.jar')
   then raise exception 'Independent child edits missing'; end if;
 end $draft_child_identity$;
 rollback;`);
 expect(sql(`select draft_revision from public.workspaces where id='${otherId}';`)).toBe(draftFenceRevision);
 expect(identityState()).toBe(identityBefore);
 expect((await bucket.list()).objects.map(o=>o.key).sort()).toEqual(identityInventory);
 // Publication and enrollment identities are immutable under existing
 // guards; the new namespace guard must reject held IDs before those
 // guards, without changing normal publishing or enrollment behavior.
 const publicationFenceState=()=>sql(`select jsonb_build_object(
   'snapshot',(select to_jsonb(s) from public.publication_snapshots s where id='${pinSnapshot}'),
   'publication',(select to_jsonb(p) from public.publications p where workspace_id='${otherId}'),
   'enrollment',(select to_jsonb(e) from public.enrollments e where id='${pinEnrollment}'),
   'billing',(select to_jsonb(b) from public.billing_accounts b where id='${targetBillingId}'));`);
 const publicationFenceBefore=publicationFenceState();
 sql(`begin;
 do $publication_identity$
 declare statement text; publication_id_value uuid; fresh_workspace uuid; fresh_publication uuid:=gen_random_uuid();
 begin
   select id into strict publication_id_value from public.publications where workspace_id='${otherId}';
   -- Fresh workspace permits a valid independent offline publication.
   select id into strict fresh_workspace from api.create_workspace('${teacher.id}','Synthetic publication fence');
   foreach statement in array array[
     format('insert into public.publications(id,workspace_id) values(%L,%L)','${draftFenceId}',fresh_workspace),
     format('insert into public.publication_snapshots(id,workspace_id,version_number,source_draft_revision,created_by,student_manifest_key,student_manifest_sha256,private_manifest_key,private_manifest_sha256) select %L,workspace_id,version_number+100,source_draft_revision,created_by,student_manifest_key,student_manifest_sha256,private_manifest_key,private_manifest_sha256 from public.publication_snapshots where id=%L','${draftFenceId}','${pinSnapshot}'),
     format('insert into public.enrollments(id,publication_id,workspace_id,student_id,status) values(%L,%L,%L,%L,%L)','${draftFenceId}',publication_id_value,'${otherId}','${student.id}','blocked'),
     format('update public.publications set id=%L where id=%L','${draftFenceId}',publication_id_value),
     format('update public.publication_snapshots set id=%L where id=%L','${draftFenceId}','${pinSnapshot}'),
     format('update public.enrollments set id=%L where id=%L','${draftFenceId}','${pinEnrollment}')
   ] loop
     begin
       execute statement;
       raise exception 'Held publication or enrollment identity unexpectedly accepted';
     exception when raise_exception then
       if sqlerrm<>'Idempotency parameter mismatch' then raise; end if;
     end;
   end loop;
   insert into public.publications(id,workspace_id) values(fresh_publication,fresh_workspace);
   update public.publications set id=id,join_enabled=false where id=fresh_publication;
   if not exists(select 1 from public.publications where id=fresh_publication and not join_enabled)
   then raise exception 'Independent publication edit missing'; end if;
 end $publication_identity$;
 rollback;`);
 expect(publicationFenceState()).toBe(publicationFenceBefore);
 expect(identityState()).toBe(identityBefore);
 expect((await bucket.list()).objects.map(o=>o.key).sort()).toEqual(identityInventory);
 // Identity conflict must precede ordinary learning integrity checks.
 // Reuse real existing source rows in rollback; the existing lifecycle
 // exercises positive learner RPCs and the full historical restore.
 const learningFenceState=()=>sql(`select jsonb_build_object(
   'versions',(select jsonb_agg(to_jsonb(v) order by v.id) from public.student_code_versions v where workspace_id='${otherId}'),
   'attempts',(select jsonb_agg(to_jsonb(a) order by a.id) from public.problem_attempts a where workspace_id='${otherId}'),
   'submissions',(select jsonb_agg(to_jsonb(s) order by s.id) from public.submissions s where workspace_id='${otherId}'),
   'progress',(select jsonb_agg(to_jsonb(p) order by p.problem_id,p.enrollment_id) from public.student_progress p where workspace_id='${otherId}'));`);
 const learningFenceBefore=learningFenceState();
 sql(`begin;
 do $learning_identity$
 declare relation_name text; source_id uuid; candidate jsonb; statement text;
 begin
   foreach relation_name in array array['student_code_versions','problem_attempts','submissions'] loop
     execute format('select id,to_jsonb(t) from public.%I t where workspace_id=%L order by id limit 1',relation_name,'${otherId}')
       into source_id,candidate;
     if source_id is null or candidate is null then raise exception 'Missing learning fence fixture'; end if;
     if relation_name in ('problem_attempts','submissions') then
       begin
         execute format('update public.%I set request_id=%L where id=%L',relation_name,'${draftFenceId}',source_id);
         raise exception 'Held learning request unexpectedly accepted';
       exception when raise_exception then
         if sqlerrm<>'Idempotency parameter mismatch' then raise; end if;
       end;
     end if;
     candidate:=candidate||jsonb_build_object('id','${draftFenceId}');
     foreach statement in array array[
       case when relation_name='submissions' then
         format('insert into public.submissions(id,workspace_id,enrollment_id,problem_id,snapshot_id,request_id,manifest_object_key,manifest_sha256,size_bytes,submitted_at) select r.id,r.workspace_id,r.enrollment_id,r.problem_id,r.snapshot_id,r.request_id,r.manifest_object_key,r.manifest_sha256,r.size_bytes,r.submitted_at from jsonb_populate_record(null::public.submissions,%L::jsonb) r',candidate::text)
       else format('insert into public.%I select (jsonb_populate_record(null::public.%I,%L::jsonb)).*',relation_name,relation_name,candidate::text) end,
       format('update public.%I set id=%L where id=%L',relation_name,'${draftFenceId}',source_id)
     ] loop
       begin
         execute statement;
         raise exception 'Held learning identity unexpectedly accepted';
       exception when raise_exception then
         if sqlerrm<>'Idempotency parameter mismatch' then raise; end if;
       end;
     end loop;
   end loop;
 end $learning_identity$;
 rollback;`);
 expect(learningFenceState()).toBe(learningFenceBefore);
 expect(identityState()).toBe(identityBefore);
 expect((await bucket.list()).objects.map(o=>o.key).sort()).toEqual(identityInventory);
 // Grading and teacher feedback use the same held UUID namespace.
 // Explicit insert columns preserve generated-column policy and existing guards.
 const gradingFenceState=()=>sql(`select jsonb_build_object(
   'runs',(select jsonb_agg(to_jsonb(r) order by r.id) from public.grading_runs r where r.submission_id='${pinGradedSubmission}'),
   'feedback',(select jsonb_agg(to_jsonb(f) order by f.id) from public.student_feedback f where f.submission_id='${pinGradedSubmission}'),
   'requests',(select jsonb_agg(to_jsonb(r) order by r.id) from public.resubmission_requests r where r.submission_id='${pinGradedSubmission}'),
   'grades',(select jsonb_agg(to_jsonb(g) order by g.id) from public.grades g where g.submission_id='${pinGradedSubmission}'));`);
 const gradingFenceBefore=gradingFenceState();
 // Isolate request IDs from row IDs and storage keys in the preflight.
 for(const relation of ['problem_attempts','submissions','grading_runs']){
   const filter=relation==='grading_runs'?`id='${pinRun}'`:`workspace_id='${otherId}'`;
   const evidence=sql(`begin;
     update public.${relation} set request_id='${sessionCollisionId}'
       where id=(select id from public.${relation} where ${filter} order by id limit 1);
     select r->>'available' from jsonb_array_elements(${sessionEvidenceCall}->'targetIds') r where r->>'id'='${sessionCollisionId}';
     rollback;`);
   expect(evidence.split(/\s+/).filter(x=>x==='false'),relation).toEqual(['false']);
 }
 sql(`begin;
 do $grading_identity$
 declare statement text;
 begin
   foreach statement in array array[
     format('insert into public.grading_runs(id,submission_id,request_id,source,grader_user_id,outcome,score,passed,engine_version) values(%L,%L,gen_random_uuid(),%L,%L,%L,9,true,%L)','${draftFenceId}','${pinGradedSubmission}','teacher_local','${owner.id}','completed','synthetic-fence'),
     format('insert into public.student_feedback(id,submission_id,author_id,body) values(%L,%L,%L,%L)','${draftFenceId}','${pinGradedSubmission}','${owner.id}','Synthetic denied feedback'),
     format('insert into public.resubmission_requests(id,submission_id,requested_by,message) values(%L,%L,%L,%L)','${draftFenceId}','${pinGradedSubmission}','${owner.id}','Synthetic denied request'),
     format('insert into public.grading_runs(id,submission_id,request_id,source,grader_user_id,outcome,score,passed,engine_version) values(gen_random_uuid(),%L,%L,%L,%L,%L,9,true,%L)','${pinGradedSubmission}','${draftFenceId}','teacher_local','${owner.id}','completed','synthetic-fence'),
     format('insert into public.grading_runs(id,submission_id,request_id,source,grader_user_id,outcome,score,passed,engine_version) values(%L,%L,gen_random_uuid(),%L,%L,%L,9,true,%L) on conflict(id) do update set request_id=%L','${pinRun}','${pinGradedSubmission}','teacher_local','${owner.id}','completed','synthetic-fence','${draftFenceId}'),
     format('update public.grading_runs set request_id=%L where id=%L','${draftFenceId}','${pinRun}'),
     format('update public.grading_runs set id=%L where id=%L','${draftFenceId}','${pinRun}'),
     format('update public.student_feedback set id=%L where id=%L','${draftFenceId}','${pinFeedback}'),
     format('update public.resubmission_requests set id=%L where id=%L','${draftFenceId}','${pinOpenRequest}')
   ] loop
     begin
       execute statement;
       raise exception 'Held grading identity unexpectedly accepted';
     exception when raise_exception then
       if sqlerrm<>'Idempotency parameter mismatch' then raise; end if;
     end;
   end loop;
 end $grading_identity$;
 rollback;`);
 expect(gradingFenceState()).toBe(gradingFenceBefore);
 expect(identityState()).toBe(identityBefore);
 expect((await bucket.list()).objects.map(o=>o.key).sort()).toEqual(identityInventory);
 // Remaining classroom content IDs share the same namespace as storage.
 const classroomFenceState=()=>sql(`select jsonb_build_object(
   'announcements',(select jsonb_agg(to_jsonb(a) order by a.id) from public.classroom_announcements a where a.publication_id='${pinPublication}'),
   'versions',(select jsonb_agg(to_jsonb(v) order by v.id) from public.workspace_versions v where v.workspace_id='${otherId}'),
   'dependencies',(select jsonb_agg(to_jsonb(d) order by d.child_key) from public.storage_object_dependencies d where d.parent_key='${versionKey}'));`);
 const classroomFenceBefore=classroomFenceState();
 sql(`begin;
 do $classroom_identity$
 declare statement text; fresh_notice uuid:=gen_random_uuid();
 begin
   foreach statement in array array[
     format('insert into public.classroom_announcements(id,publication_id,author_id,title,body) values(%L,%L,%L,%L,%L)','${draftFenceId}','${pinPublication}','${owner.id}','Synthetic denied notice','Synthetic body'),
     format('insert into public.workspace_versions(id,workspace_id,draft_revision,object_key,created_by,retain_until,label) select %L,workspace_id,draft_revision,object_key,created_by,retain_until,label from public.workspace_versions where id=%L','${draftFenceId}','${version.data.id}'),
     format('update public.classroom_announcements set id=%L where id=%L','${draftFenceId}','${pinAnnouncement}'),
     format('update public.workspace_versions set id=%L where id=%L','${draftFenceId}','${version.data.id}')
   ] loop
     begin
       execute statement;
       raise exception 'Held classroom identity unexpectedly accepted';
     exception when raise_exception then
       if sqlerrm<>'Idempotency parameter mismatch' then raise; end if;
     end;
   end loop;
   insert into public.classroom_announcements(id,publication_id,author_id,title,body)
     values(fresh_notice,'${pinPublication}','${owner.id}','Synthetic independent notice','Synthetic body');
   if not exists(select 1 from public.classroom_announcements where id=fresh_notice)
     then raise exception 'Independent notice missing'; end if;
 end $classroom_identity$;
 rollback;`);
 expect(classroomFenceState()).toBe(classroomFenceBefore);
 expect(identityState()).toBe(identityBefore);
 expect((await bucket.list()).objects.map(o=>o.key).sort()).toEqual(identityInventory);
 // Application-owned identities must not consume any held restore UUID.
 const accountFenceState=()=>sql(`select jsonb_build_object(
   'profiles',(select jsonb_agg(to_jsonb(p) order by p.id) from public.profiles p),
   'billing',(select jsonb_agg(to_jsonb(b) order by b.id) from public.billing_accounts b),
   'organizations',(select jsonb_agg(to_jsonb(o) order by o.id) from public.organizations o));`);
 const accountFenceBefore=accountFenceState();
 sql(`begin;
 do $account_identity$
 declare statement text; fresh_billing uuid:=gen_random_uuid();
 begin
   foreach statement in array array[
     format('insert into public.profiles(id) values(%L)','${draftFenceId}'),
     format('insert into public.billing_accounts(id,scope) values(%L,%L)','${draftFenceId}','organization'),
     format('insert into public.organizations(id,billing_account_id,name,organization_type) values(%L,%L,%L,%L)','${draftFenceId}','${targetBillingId}','Synthetic denied organization','other'),
     format('update public.profiles set id=%L where id=%L','${draftFenceId}','${owner.id}'),
     format('update public.billing_accounts set id=%L where id=%L','${draftFenceId}','${targetBillingId}')
   ] loop
     begin
       execute statement;
       raise exception 'Held account identity unexpectedly accepted';
     exception when raise_exception then
       if sqlerrm<>'Idempotency parameter mismatch' then raise; end if;
     end;
   end loop;
   update public.profiles set id=id,display_name='Synthetic ordinary profile edit' where id='${owner.id}';
   if not exists(select 1 from public.profiles where id='${owner.id}' and display_name='Synthetic ordinary profile edit')
     then raise exception 'Independent profile edit missing'; end if;
 end $account_identity$;
 rollback;`);
 expect(accountFenceState()).toBe(accountFenceBefore);
 expect(identityState()).toBe(identityBefore);
 expect((await bucket.list()).objects.map(o=>o.key).sort()).toEqual(identityInventory);
 const overQuotaRequest=crypto.randomUUID();
 sql(`do $held_quota$
 declare charged bigint;
 begin
  select used_bytes+reserved_bytes+cleanup_pending_bytes into charged from public.storage_usage where billing_account_id='${targetBillingId}';
  begin
   update public.service_launch_policies set storage_bytes=charged+${held.reservedBytes},max_workspace_storage_bytes=null
     where code='free_open_launch';
   perform api.reserve_storage_object('${owner.id}','${overQuotaRequest}','workspace_file',1,repeat('a',64),
     '${otherId}',null,'workspaces/${otherId}/student/files/${overQuotaRequest}');
   raise exception 'Normal upload consumed held capacity';
  exception when raise_exception then
   if sqlerrm <> 'Storage quota exceeded' then raise; end if;
  end;
 end $held_quota$;`);
 expect(sql(`select not exists(select 1 from public.storage_objects where request_id='${overQuotaRequest}');`)).toBe('t');
 sql(`update private.review_archive_restore_holds set expires_at=now()-interval '1 second' where id='${holdJob.jobId}';`);
 expect(await rpc('review_release_expired_archive_restore_holds',{p_environment_id:crypto.randomUUID(),p_limit:25})).toBe(0);
 expect(await rpc('review_release_expired_archive_restore_holds',{p_environment_id:environmentId,p_limit:25})).toBe(1);
 expect(await rpc('review_release_expired_archive_restore_holds',{p_environment_id:environmentId,p_limit:25})).toBe(0);
 await expect(reserveReviewRestoreObjects(evidenceContext,holdJob,storageDeps)).rejects.toMatchObject({code:'state_conflict'});
 await expect(prepareHeldReviewRestoreObjects(evidenceContext,holdJob,storageDeps)).rejects.toMatchObject({code:'state_conflict'});
 expect(sql("select not has_function_privilege('authenticated','api.review_reserve_archive_restore(uuid,uuid,uuid,uuid,uuid,uuid,uuid,jsonb)','EXECUTE') and not has_function_privilege('anon','api.review_release_expired_archive_restore_holds(uuid,integer)','EXECUTE');")).toBe('t');

 // Reverse lock ordering: actual ordinary registry reservation first,
 // then a restore allocation with the same request UUID. Reuse only the
 // released fixture plan; no R2 write or real-user data.
 const registryRacePlan=JSON.parse(sql(`select jsonb_build_object(
   'workspaceId',target_workspace_id,'archiveSha256',archive_sha256,
   'relationSha256',relation_sha256,'targetIds',target_ids,
   'accountIds',account_ids,'objects',object_evidence)
   from private.review_archive_restore_holds where id='${holdJob.jobId}';`)) as Row;
 const registryRaceId=heldIdentityIds[0]!;
 const registryRaceKey='workspaces/'+otherId+'/student/files/'+registryRaceId;
 const registryRaceBefore=identityState();
 for(const commitOrdinary of [true,false]){
   const registryFirst=openPolicyFixtureSession();
   const raceJobId=crypto.randomUUID();
   let finished=false;
   let pending:Promise<unknown>|undefined;
   try{
     registryFirst.start(`select * from api.reserve_storage_object('${owner.id}','${registryRaceId}',
       'workspace_file',1,repeat('b',64),'${otherId}',null,'${registryRaceKey}');`);
     await observeSql(`select exists(select 1 from pg_stat_activity a join pg_locks l on l.pid=a.pid
       where a.application_name='${registryFirst.label}' and a.state='idle in transaction'
       and l.locktype='advisory' and l.classid=0 and l.objid=260601
       and l.objsubid=1 and l.mode='ShareLock' and l.granted);`,3000);
     expect(sql(`select count(*) from public.storage_objects where request_id='${registryRaceId}';`)).toBe('0');
     pending=rpc('review_reserve_archive_restore',{...retryArgs,p_job_id:raceJobId,p_plan:registryRacePlan});
     void pending.catch(()=>undefined);
     await observeSql(`select exists(select 1 from pg_locks l join pg_stat_activity a
       on a.pid=any(pg_blocking_pids(l.pid))
       where a.application_name='${registryFirst.label}' and l.locktype='advisory'
       and l.classid=0 and l.objid=260601 and l.objsubid=1
       and l.mode='ExclusiveLock' and not l.granted);`,2500);
     expect(sql(`select count(*) from private.review_archive_restore_holds where id='${raceJobId}';`)).toBe('0');
     finished=true;
     await registryFirst.finish(commitOrdinary);
     if(commitOrdinary){
       expect(await pending).toEqual({status:'conflict'});
       expect(sql(`select count(*) from public.storage_objects where request_id='${registryRaceId}'
         and object_key='${registryRaceKey}' and status='reserved';`)).toBe('1');
       expect(sql(`select count(*) from private.review_archive_restore_holds where id='${raceJobId}';`)).toBe('0');
     }else{
       expect(await pending).toMatchObject({status:'held',targetWorkspaceId:held.targetWorkspaceId,writeToken:null});
       expect(sql(`select count(*) from public.storage_objects where request_id='${registryRaceId}';`)).toBe('0');
       expect(sql(`select count(*) from private.review_archive_restore_holds where id='${raceJobId}'
         and released_at is null and write_token is null;`)).toBe('1');
     }
   }finally{
     if(!finished)await registryFirst.finish();
     if(pending)await pending.catch(()=>undefined);
     // Disposable fixture teardown only: no physical object was written.
     sql(`delete from public.storage_objects where request_id='${registryRaceId}' and object_key='${registryRaceKey}';
       delete from private.review_archive_restore_holds where id='${raceJobId}' and write_token is null;`);
   }
   expect(identityState()).toBe(registryRaceBefore);
   expect((await bucket.list()).objects.map(o=>o.key).sort()).toEqual(identityInventory);
 }
 // Establish the old snapshot BEFORE a separate PostgREST transaction
 // commits a real hold. The stale reader must see zero holds but cannot
 // allocate the held identity after the namespace lock becomes available.
 for(const isolation of ['repeatable read','serializable']){
   const staleJobId=crypto.randomUUID();
   const staleReader=openPolicyFixtureSession();
   let staleFinished=false;
   try{
     staleReader.start(`set transaction isolation level ${isolation};
       do $stale_snapshot_before$
       begin
         if exists(select 1 from private.review_archive_restore_holds where id='${staleJobId}')
           then raise exception 'Unexpected initial hold'; end if;
       end $stale_snapshot_before$;`);
     await observeSql(`select exists(select 1 from pg_stat_activity
       where application_name='${staleReader.label}' and state='idle in transaction'
         and backend_xmin is not null and query like 'do $stale_snapshot_before$%');`,3000);
     expect(await rpc('review_reserve_archive_restore',{...retryArgs,p_job_id:staleJobId,p_plan:registryRacePlan}))
       .toMatchObject({status:'held',targetWorkspaceId:held.targetWorkspaceId,writeToken:null});
     expect(sql(`select count(*) from private.review_archive_restore_holds where id='${staleJobId}' and released_at is null;`)).toBe('1');
     staleReader.write(`do $stale_snapshot_after$
     begin
       if exists(select 1 from private.review_archive_restore_holds where id='${staleJobId}')
         then raise exception 'Fixture did not retain old snapshot'; end if;
       -- Prove the lock itself is free; the isolation policy must reject.
       if not pg_try_advisory_xact_lock_shared(260601::bigint)
         then raise exception 'Fixture namespace unexpectedly busy'; end if;
       begin
         perform api.reserve_storage_object('${owner.id}','${registryRaceId}',
           'workspace_file',1,repeat('b',64),'${otherId}',null,'${registryRaceKey}');
         raise exception 'Stale snapshot allowed held registry UUID';
       exception when raise_exception then
         if sqlerrm<>'Idempotency parameter mismatch' then raise; end if;
       end;
       begin
         insert into public.lessons(id,workspace_id,title,position)
           values('${registryRaceId}','${otherId}','Synthetic stale identity',100);
         raise exception 'Stale snapshot allowed held lesson UUID';
       exception when raise_exception then
         if sqlerrm<>'Idempotency parameter mismatch' then raise; end if;
       end;
     end $stale_snapshot_after$;`);
     staleFinished=true;
     await staleReader.finish();
     expect(sql(`select not exists(select 1 from public.storage_objects where request_id='${registryRaceId}')
       and not exists(select 1 from public.lessons where id='${registryRaceId}')
       and exists(select 1 from private.review_archive_restore_holds where id='${staleJobId}' and released_at is null and write_token is null);`)).toBe('t');
   }finally{
     if(!staleFinished)await staleReader.finish();
     sql(`delete from private.review_archive_restore_holds where id='${staleJobId}' and write_token is null;`);
   }
   expect(identityState()).toBe(registryRaceBefore);
   expect((await bucket.list()).objects.map(o=>o.key).sort()).toEqual(identityInventory);
 }
 // A claimed restore retains the capacity and namespace even after expiry.
 // The dedicated compensator (a later gate) must settle any possible writes.
 const claimJob={...holdJob,jobId:crypto.randomUUID()};
 restoreCursor=0;
 await reserveReviewRestoreObjects(evidenceContext,claimJob,storageDeps,allocateRestore);
 const claimArgs={...retryArgs,p_job_id:claimJob.jobId,
   p_relation_sha256:originalRelationHash,p_archive_sha256:heldReplay.provenance.archiveSha256};
 expect(await rpc('review_claim_archive_restore_write',{...claimArgs,p_environment_id:crypto.randomUUID()}))
   .toEqual({status:'denied'});
 expect(await rpc('review_claim_archive_restore_write',{...claimArgs,p_relation_sha256:'0'.repeat(64)}))
   .toEqual({status:'conflict'});
 expect(await rpc('review_claim_archive_restore_write',{...claimArgs,p_actor_id:student.id,p_session_id:student.sessionId}))
   .toEqual({status:'denied'});
 expect(sql(`select write_token is null from private.review_archive_restore_holds where id='${claimJob.jobId}';`)).toBe('t');
 const claimReview=await prepareReviewRestoreWriteClaim(evidenceContext,claimJob,storageDeps);
 expect(claimReview.canRestore).toBe(false);
 expect(claimReview.writeClaim).toMatchObject({status:'claimed',jobId:claimJob.jobId,
   targetWorkspaceId:held.targetWorkspaceId,relationSha256:originalRelationHash,
   archiveSha256:heldReplay.provenance.archiveSha256});
 expect(await rpc('review_claim_archive_restore_write',claimArgs)).toEqual(claimReview.writeClaim);
 expect((await prepareReviewRestoreWriteClaim(evidenceContext,claimJob,storageDeps)).writeClaim)
   .toEqual(claimReview.writeClaim);
 expect(sql(`select write_token::text from private.review_archive_restore_holds where id='${claimJob.jobId}';`))
   .toBe(claimReview.writeClaim.writeToken);
 for(const object of claimReview.targetObjects!)expect(await bucket.head(object.object_key)).toBeNull();
 expect(sql(`select not exists(select 1 from public.workspaces where id='${held.targetWorkspaceId}')
   and not exists(select 1 from public.storage_objects where workspace_id='${held.targetWorkspaceId}');`)).toBe('t');
 // A foreign object at any planned key must stop staging before a PUT.
 const stagedRows=claimReview.targetObjects!;
 const foreignStage=stagedRows.at(-1)!;
 await bucket.put(foreignStage.object_key,new Uint8Array([99]));
 try {
   await expect(stageReviewRestoreObjects(evidenceContext,claimJob,storageDeps)).rejects.toMatchObject({code:'state_conflict'});
   expect(new Uint8Array(await (await bucket.get(foreignStage.object_key))!.arrayBuffer())).toEqual(new Uint8Array([99]));
   for(const row of stagedRows.slice(0,-1))expect(await bucket.head(row.object_key)).toBeNull();
 } finally { await bucket.delete(foreignStage.object_key); }
 // Lose the response after successful conditional PUT, then resume using
 // the original token and target plan, not another allocation.
 let interruptedStageKey='';
 await expect(stageReviewRestoreObjects(evidenceContext,claimJob,{
   ...storageDeps,bucket:{
     get:bucket.get.bind(bucket),head:bucket.head.bind(bucket),
     async put(key,value,options){
       interruptedStageKey=key;
       expect(await bucket.put(key,value,options)).not.toBeNull();
       throw new Error('Synthetic restore PUT interruption');
     },
   },
 })).rejects.toThrow('Synthetic restore PUT interruption');
 expect(interruptedStageKey).toBe(stagedRows[0]!.object_key);
 expect(sql(`select count(*) from private.review_archive_restore_put_attempts where job_id='${claimJob.jobId}' and settled_at is null;`)).toBe('1');
 const firstStage=await bucket.head(interruptedStageKey);
 expect(firstStage?.customMetadata).toMatchObject({
   restoreJobId:claimJob.jobId,restoreWriteToken:claimReview.writeClaim.writeToken,
 });
 await expect(prepareHeldReviewRestoreObjects(evidenceContext,claimJob,storageDeps)).rejects.toMatchObject({code:'state_conflict'});
 // Even correct ownership metadata cannot substitute for byte verification.
 const corruptStage=stagedRows[1]!;
 await bucket.put(corruptStage.object_key,new Uint8Array([77]),{
   customMetadata:{restoreJobId:claimJob.jobId,restoreWriteToken:claimReview.writeClaim.writeToken},
 });
 try {
   await expect(stageReviewRestoreObjects(evidenceContext,claimJob,storageDeps)).rejects.toMatchObject({code:'state_conflict'});
   expect(new Uint8Array(await (await bucket.get(corruptStage.object_key))!.arrayBuffer())).toEqual(new Uint8Array([77]));
 } finally { await bucket.delete(corruptStage.object_key); }
 const staged=await stageReviewRestoreObjects(evidenceContext,claimJob,storageDeps);
 expect(staged).toEqual({targetWorkspaceId:held.targetWorkspaceId,stagedObjectCount:stagedRows.length,
   createdObjectCount:stagedRows.length-1,reusedObjectCount:1,canRestore:false});
 expect(await stageReviewRestoreObjects(evidenceContext,claimJob,storageDeps)).toEqual({
   ...staged,createdObjectCount:0,reusedObjectCount:stagedRows.length,
 });
 expect((await bucket.head(interruptedStageKey))?.version).toBe(firstStage?.version);
 expect(sql(`select count(*) from private.review_archive_restore_put_attempts where job_id='${claimJob.jobId}' and settled_at is null;`)).toBe('1');
 expect(sql(`select count(*) from private.review_archive_restore_put_attempts where job_id='${claimJob.jobId}' and outcome='created';`)).toBe(String(stagedRows.length-1));
 await expect(prepareReviewRestoreRegistryTransfer(evidenceContext,claimJob,storageDeps)).rejects.toMatchObject({code:'state_conflict'});
 expect(sql(`select commit_prepared_at is null from private.review_archive_restore_holds where id='${claimJob.jobId}';`)).toBe('t');
 // Promotion boundary: a physically staged object is not a registered
 // upload or downloadable object. Exercise actual public review routes with
 // the known synthetic IDs, including the owner, before any registry transfer.
 const stagedBoundaryInventory=(await bucket.list()).objects.map(o=>o.key).sort();
 const stagedBoundaryHold=sql(`select to_jsonb(h)::text from private.review_archive_restore_holds h where id='${claimJob.jobId}';`);
 const stagedBoundaryUsed=sql(`select used_bytes::text from public.storage_usage where billing_account_id='${targetBillingId}';`);
 for(const row of stagedRows){
   const opaque=uuidToOpaqueId(row.request_id);
   const physical=await bucket.head(row.object_key);
   expect(physical).not.toBeNull();
   for(const user of [owner,teacher,student]){
     await request(user,'/v1/storage/objects/'+opaque,404);
     await request(user,'/v1/storage/objects/'+opaque,404,'GET',undefined,{'If-None-Match':'"'+row.sha256+'"'});
     const response=await app.request('/v1/storage/uploads/'+opaque,{
       method:'PUT',headers:{Authorization:'Bearer '+user.token,'Content-Type':'application/octet-stream',
         'Content-Length':'1'},body:new Uint8Array([81]),
     },bindings);
     expect(response.status).toBe(404);
     await response.body?.cancel();
   }
   expect((await bucket.head(row.object_key))?.version).toBe(physical?.version);
   const actual=await bucket.get(row.object_key);
   expect(actual?.customMetadata).toMatchObject({restoreJobId:claimJob.jobId,restoreWriteToken:claimReview.writeClaim.writeToken});
   expect(new Uint8Array(await actual!.arrayBuffer())).toEqual(row.bytes);
 }
 expect(sql(`select to_jsonb(h)::text from private.review_archive_restore_holds h where id='${claimJob.jobId}';`)).toBe(stagedBoundaryHold);
 expect(sql(`select used_bytes::text from public.storage_usage where billing_account_id='${targetBillingId}';`)).toBe(stagedBoundaryUsed);
 expect((await bucket.list()).objects.map(o=>o.key).sort()).toEqual(stagedBoundaryInventory);
 const freezeClaim={environmentId,jobId:claimJob.jobId};
 expect(await freezeReviewArchiveRestoreWrites(evidenceContext,freezeClaim)).toEqual({status:'ineligible'});
 for(const row of stagedRows){
   const stored=await bucket.get(row.object_key);
   expect(stored?.customMetadata).toMatchObject({restoreJobId:claimJob.jobId,
     restoreWriteToken:claimReview.writeClaim.writeToken});
   expect(createHash('sha256').update(new Uint8Array(await stored!.arrayBuffer())).digest('hex')).toBe(row.sha256);
 }
 expect(sql(`select not exists(select 1 from public.workspaces where id='${held.targetWorkspaceId}')
   and not exists(select 1 from public.storage_objects where workspace_id='${held.targetWorkspaceId}');`)).toBe('t');
 sql(`update private.review_archive_restore_holds set expires_at=now()-interval '1 second' where id='${claimJob.jobId}';`);
 expect(await rpc('review_release_expired_archive_restore_holds',{p_environment_id:environmentId,p_limit:25})).toBe(0);
 // Claimed expired holds still protect the same-account request IDs.
 sql(`do $expired_identity$
 begin
   begin
     perform api.reserve_storage_object('${owner.id}','${stagedRows[0]!.request_id}','workspace_file',1,repeat('b',64),
       '${otherId}',null,'workspaces/${otherId}/student/files/${stagedRows[0]!.request_id}');
     raise exception 'Expired claimed identity unexpectedly reserved';
   exception when raise_exception then
     if sqlerrm <> 'Idempotency parameter mismatch' then raise; end if;
   end;
 end $expired_identity$;`);
 expect(sql(`select count(*) from public.storage_objects where request_id='${stagedRows[0]!.request_id}';`)).toBe('0');
 expect(await rpc('review_claim_archive_restore_write',claimArgs)).toEqual({status:'conflict'});
 expect(sql(`select released_at is null from private.review_archive_restore_holds where id='${claimJob.jobId}';`)).toBe('t');
 expect(sql("select not has_function_privilege('anon','api.review_claim_archive_restore_write(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,text)','EXECUTE') and not has_function_privilege('authenticated','api.review_claim_archive_restore_write(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,text)','EXECUTE');")).toBe('t');
 await expect(stageReviewRestoreObjects(evidenceContext,claimJob,storageDeps)).rejects.toMatchObject({code:'state_conflict'});
 expect(await freezeReviewArchiveRestoreWrites(evidenceContext,{...freezeClaim,environmentId:crypto.randomUUID()}))
   .toEqual({status:'ineligible'});
 expect(await freezeReviewArchiveRestoreWrites(evidenceContext,freezeClaim)).toEqual({status:'blocked',pendingAttemptCount:1});
 expect(await freezeReviewArchiveRestoreWrites(evidenceContext,freezeClaim)).toEqual({status:'blocked',pendingAttemptCount:1});
 expect(sql(`select writes_frozen_at is not null and released_at is null from private.review_archive_restore_holds where id='${claimJob.jobId}';`)).toBe('t');
 expect(await compensateReviewRestoreObjects(evidenceContext,freezeClaim,bucket)).toEqual({status:'blocked_writes'});
 expect(sql(`select cleanup_token is null and released_at is null from private.review_archive_restore_holds where id='${claimJob.jobId}';`)).toBe('t');
 // Explicit fixture teardown only: the test owns these isolated keys.
 // No production cleanup/release function is provided by this stage.
 for(const row of stagedRows){
   expect(await bucket.head(row.object_key)).not.toBeNull();
   await bucket.delete(row.object_key);
 }
 sql(`delete from private.review_archive_restore_put_attempts where job_id='${claimJob.jobId}';
   delete from private.review_archive_restore_holds where id='${claimJob.jobId}';`);

 // Simulate expiry and freeze after a PUT permit is issued but BEFORE its
 // physical write. The reservation must remain charged while it is in flight.
 const delayedJob={...holdJob,jobId:crypto.randomUUID()};
 restoreCursor=0;
 await reserveReviewRestoreObjects(evidenceContext,delayedJob,storageDeps,allocateRestore);
 const delayedClaim=await prepareReviewRestoreWriteClaim(evidenceContext,delayedJob,storageDeps);
 const delayedScope={environmentId,jobId:delayedJob.jobId};
 let delayedKey='';
 await expect(stageReviewRestoreObjects(evidenceContext,delayedJob,{
   ...storageDeps,bucket:{
     get:bucket.get.bind(bucket),head:bucket.head.bind(bucket),
     async put(key,value,options){
       expect(delayedKey).toBe('');
       delayedKey=key;
       const attemptId=sql(`select id::text from private.review_archive_restore_put_attempts where job_id='${delayedJob.jobId}' and settled_at is null;`);
       expect(attemptId).toMatch(/^[0-9a-f-]{36}$/);
       const beginArgs={...claimArgs,p_job_id:delayedJob.jobId,
         p_write_token:delayedClaim.writeClaim.writeToken,p_attempt_id:attemptId,p_object_key:key};
       expect(await rpc('review_begin_archive_restore_put',beginArgs)).toEqual({status:'conflict'});
       expect(await rpc('review_begin_archive_restore_put',{...beginArgs,p_attempt_id:crypto.randomUUID(),p_object_key:'foreign'}))
         .toEqual({status:'conflict'});
       sql(`update private.review_archive_restore_holds set expires_at=now()-interval '1 second' where id='${delayedJob.jobId}';`);
       expect(await freezeReviewArchiveRestoreWrites(evidenceContext,delayedScope)).toEqual({status:'blocked',pendingAttemptCount:1});
       expect(await rpc('review_begin_archive_restore_put',{...beginArgs,p_attempt_id:crypto.randomUUID()}))
         .toEqual({status:'conflict'});
       expect(await rpc('review_settle_archive_restore_put',{
         p_actor_id:owner.id,p_session_id:crypto.randomUUID(),p_environment_id:environmentId,
         p_job_id:delayedJob.jobId,p_write_token:delayedClaim.writeClaim.writeToken,p_attempt_id:attemptId,p_outcome:'created',
       })).toEqual({status:'denied'});
       expect(await bucket.head(key)).toBeNull();
       return bucket.put(key,value,options);
     },
   },
 })).rejects.toMatchObject({code:'state_conflict'});
 expect(delayedKey).toBe(delayedClaim.targetObjects![0]!.object_key);
 expect(await bucket.head(delayedKey)).not.toBeNull();
 expect(await freezeReviewArchiveRestoreWrites(evidenceContext,delayedScope)).toEqual({status:'drained',pendingAttemptCount:0});
 expect(await freezeReviewArchiveRestoreWrites(evidenceContext,delayedScope)).toEqual({status:'drained',pendingAttemptCount:0});
 expect(sql(`select writes_frozen_at is not null and released_at is null from private.review_archive_restore_holds where id='${delayedJob.jobId}';`)).toBe('t');
 expect(await rpc('review_release_expired_archive_restore_holds',{p_environment_id:environmentId,p_limit:25})).toBe(0);
 for(const row of delayedClaim.targetObjects!.slice(1))expect(await bucket.head(row.object_key)).toBeNull();
 expect(sql("select not has_function_privilege('anon','api.review_begin_archive_restore_put(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,text,uuid,uuid,text)','EXECUTE') and not has_function_privilege('authenticated','api.review_settle_archive_restore_put(uuid,uuid,uuid,uuid,uuid,uuid,text)','EXECUTE') and not has_function_privilege('anon','api.review_freeze_archive_restore_writes(uuid,uuid)','EXECUTE');")).toBe('t');
 // A second cleanup invocation must not acquire a delete permit while the
 // first one is executing. No reservation release before definitive DELETE.
 expect(await compensateReviewRestoreObjects(evidenceContext,{...delayedScope,environmentId:crypto.randomUUID()},bucket))
   .toEqual({status:'ineligible'});
 let cleanupDeletes=0;
 expect(await compensateReviewRestoreObjects(evidenceContext,delayedScope,{
   get:bucket.get.bind(bucket),head:bucket.head.bind(bucket),
   async delete(key){
     expect(key).toBe(delayedKey);
     cleanupDeletes++;
     expect(await compensateReviewRestoreObjects(evidenceContext,delayedScope,bucket)).toEqual({status:'blocked_cleanup'});
     expect(sql(`select released_at is null from private.review_archive_restore_holds where id='${delayedJob.jobId}';`)).toBe('t');
     const cleanupToken=sql(`select cleanup_token::text from private.review_archive_restore_holds where id='${delayedJob.jobId}';`);
     expect(await rpc('review_finish_archive_restore_cleanup',{p_environment_id:environmentId,p_job_id:delayedJob.jobId,
       p_cleanup_token:cleanupToken,p_absent_keys:[]})).toEqual({status:'conflict'});
     return bucket.delete(key);
   },
 })).toEqual({status:'complete'});
 expect(cleanupDeletes).toBe(1);
 expect(await compensateReviewRestoreObjects(evidenceContext,delayedScope,bucket)).toEqual({status:'complete'});
 expect(sql(`select released_at is not null and cleanup_completed_at is not null from private.review_archive_restore_holds where id='${delayedJob.jobId}';`)).toBe('t');
 for(const row of delayedClaim.targetObjects!)expect(await bucket.head(row.object_key)).toBeNull();

 // The released allocation can now be reserved by another job. The old
 // completed receipt cannot remove that job's objects.
 const foreignJob={...holdJob,jobId:crypto.randomUUID()};
 restoreCursor=0;
 await reserveReviewRestoreObjects(evidenceContext,foreignJob,storageDeps,allocateRestore);
 const foreignClaim=await prepareReviewRestoreWriteClaim(evidenceContext,foreignJob,storageDeps);
 const foreignScope={environmentId,jobId:foreignJob.jobId};
 const foreignRow=foreignClaim.targetObjects![0]!;
 await bucket.put(foreignRow.object_key,new Uint8Array([42]));
 sql(`update private.review_archive_restore_holds set expires_at=now()-interval '1 second' where id='${foreignJob.jobId}';`);
 expect(await compensateReviewRestoreObjects(evidenceContext,delayedScope,bucket)).toEqual({status:'complete'});
 expect(await compensateReviewRestoreObjects(evidenceContext,foreignScope,bucket)).toEqual({status:'blocked_collision'});
 expect(await compensateReviewRestoreObjects(evidenceContext,foreignScope,bucket)).toEqual({status:'blocked_cleanup'});
 expect(new Uint8Array(await (await bucket.get(foreignRow.object_key))!.arrayBuffer())).toEqual(new Uint8Array([42]));
 expect(sql(`select released_at is null from private.review_archive_restore_holds where id='${foreignJob.jobId}';`)).toBe('t');
 // Disposable fixture teardown only.
 await bucket.delete(foreignRow.object_key);
 sql(`delete from private.review_archive_restore_holds where id='${foreignJob.jobId}';`);

 // An uncertain DELETE may have succeeded physically; do not issue another
 // delete permit or release capacity based on HEAD alone.
 const lostDeleteJob={...holdJob,jobId:crypto.randomUUID()};
 restoreCursor=0;
 await reserveReviewRestoreObjects(evidenceContext,lostDeleteJob,storageDeps,allocateRestore);
 const lostDeleteClaim=await prepareReviewRestoreWriteClaim(evidenceContext,lostDeleteJob,storageDeps);
 await stageReviewRestoreObjects(evidenceContext,lostDeleteJob,storageDeps);
 sql(`update private.review_archive_restore_holds set expires_at=now()-interval '1 second' where id='${lostDeleteJob.jobId}';`);
 const lostDeleteScope={environmentId,jobId:lostDeleteJob.jobId};
 await expect(compensateReviewRestoreObjects(evidenceContext,lostDeleteScope,{
   get:bucket.get.bind(bucket),head:bucket.head.bind(bucket),
   async delete(key){await bucket.delete(key);throw new Error('Synthetic lost DELETE response');},
 })).rejects.toThrow('Synthetic lost DELETE response');
 expect(await compensateReviewRestoreObjects(evidenceContext,lostDeleteScope,bucket)).toEqual({status:'blocked_cleanup'});
 expect(sql(`select cleanup_token is not null and released_at is null from private.review_archive_restore_holds where id='${lostDeleteJob.jobId}';`)).toBe('t');
 expect(await rpc('review_release_expired_archive_restore_holds',{p_environment_id:environmentId,p_limit:25})).toBe(0);
 for(const row of lostDeleteClaim.targetObjects!)await bucket.delete(row.object_key);
 sql(`delete from private.review_archive_restore_put_attempts where job_id='${lostDeleteJob.jobId}';
   delete from private.review_archive_restore_holds where id='${lostDeleteJob.jobId}';`);
 expect(sql("select not has_function_privilege('anon','api.review_claim_archive_restore_cleanup(uuid,uuid)','EXECUTE') and not has_function_privilege('authenticated','api.review_finish_archive_restore_cleanup(uuid,uuid,uuid,text[])','EXECUTE');")).toBe('t');

 // Registry transfer is a transaction building block, never a standalone
 // service operation. Exercise the real guard triggers and roll back the
 // whole workspace/registry insert before making any partial course visible.
 const transferJob={...holdJob,jobId:crypto.randomUUID()};
 restoreCursor=0;
 const transferHold=await reserveReviewRestoreObjects(evidenceContext,transferJob,storageDeps,allocateRestore);
 await expect(prepareReviewRestoreRegistryTransfer(evidenceContext,transferJob,storageDeps))
   .rejects.toMatchObject({code:'state_conflict'});
 await stageReviewRestoreObjects(evidenceContext,transferJob,storageDeps);
 const transferClaim=await prepareReviewRestoreWriteClaim(evidenceContext,transferJob,{...storageDeps,allowOwnedTargets:true});
 const transferArgs={...claimArgs,p_job_id:transferJob.jobId,p_write_token:transferClaim.writeClaim.writeToken,
   p_verified_objects:[]};
 expect(await rpc('review_prepare_archive_restore_commit',transferArgs)).toEqual({status:'conflict'});
 const transfer=await prepareReviewRestoreRegistryTransfer(evidenceContext,transferJob,storageDeps);
 expect(transfer.receipt).toEqual({status:'prepared',jobId:transferJob.jobId,targetWorkspaceId:transferHold.targetWorkspaceId});
 expect(transfer.canRestore).toBe(false);
 expect(sql(`select writes_frozen_at is not null and commit_prepared_at is not null and released_at is null
   from private.review_archive_restore_holds where id='${transferJob.jobId}';`)).toBe('t');
 await expect(stageReviewRestoreObjects(evidenceContext,transferJob,storageDeps)).rejects.toMatchObject({code:'state_conflict'});
 expect(await compensateReviewRestoreObjects(evidenceContext,{environmentId,jobId:transferJob.jobId},bucket))
   .toEqual({status:'ineligible'});
 const transferWs=transfer.relations.rows.workspaces[0]!;
 const transferCount=transfer.relations.rows.storage_objects.length;
 sql(`begin;
 do $transfer_test$
 declare w public.workspaces%rowtype; used_before bigint; held_before bigint; n integer;
 begin
   select used_bytes into used_before from public.storage_usage where billing_account_id='${targetBillingId}';
   select coalesce(sum(reserved_bytes),0) into held_before from private.review_archive_restore_holds
     where billing_account_id='${targetBillingId}' and released_at is null;
   w:=jsonb_populate_record(null::public.workspaces,$workspace_json$${JSON.stringify(transferWs)}$workspace_json$::jsonb);
   -- A matching workspace row alone does not confer restore authority.
   begin
     insert into public.workspaces select w.*;
     raise exception 'Unpermitted held workspace unexpectedly inserted';
   exception when raise_exception then
     if sqlerrm<>'Idempotency parameter mismatch' then raise; end if;
   end;
   -- Privileged, rollback-only fixture for the isolated registry transfer
   -- helper. Production permit issuance is inside review_insert_restore_draft.
   insert into private.review_restore_workspace_insert_permits(transaction_id,job_id,expected_row)
     values(pg_current_xact_id(),'${transferJob.jobId}',to_jsonb(w));
   begin
     insert into public.workspaces select (jsonb_populate_record(null::public.workspaces,to_jsonb(w)||jsonb_build_object('title','Wrong permit row'))).*;
     raise exception 'Mismatched permit unexpectedly accepted';
   exception when raise_exception then
     if sqlerrm<>'Idempotency parameter mismatch' then raise; end if;
   end;
   insert into public.workspaces(id,billing_account_id,organization_id,created_by,title,description,settings,
     source_schema_version,legacy_id,draft_revision,created_at,updated_at,deleted_at)
     values(w.id,w.billing_account_id,w.organization_id,w.created_by,w.title,w.description,w.settings,
       w.source_schema_version,w.legacy_id,w.draft_revision,w.created_at,w.updated_at,w.deleted_at);
   if exists(select 1 from private.review_restore_workspace_insert_permits
     where transaction_id=pg_current_xact_id() and job_id='${transferJob.jobId}')
     then raise exception 'Workspace insert permit not consumed'; end if;
   begin
     perform private.review_transfer_restore_registry('${transferJob.jobId}',gen_random_uuid());
     raise exception 'Wrong token unexpectedly accepted';
   exception when raise_exception then
     if sqlerrm<>'Restore registry transfer conflict' then raise; end if;
   end;
   n:=private.review_transfer_restore_registry('${transferJob.jobId}','${transfer.writeClaim.writeToken}');
   if n<>${transferCount} or (select count(*) from public.storage_objects where workspace_id=w.id and status='ready')<>n
     then raise exception 'Transfer count mismatch'; end if;
   if (select used_bytes from public.storage_usage where billing_account_id='${targetBillingId}')<>used_before+${transferHold.reservedBytes}
     or (select coalesce(sum(reserved_bytes),0) from private.review_archive_restore_holds where billing_account_id='${targetBillingId}' and released_at is null)
       <>held_before-${transferHold.reservedBytes}
     then raise exception 'Transfer capacity mismatch'; end if;
   if exists(select 1 from private.review_archive_restore_holds h
     cross join lateral jsonb_to_recordset(h.object_evidence) e(object_key text,sha256 text,size_bytes bigint,request_id uuid,purpose text)
     left join public.storage_objects o on o.object_key=e.object_key
     where h.id='${transferJob.jobId}' and
       (o.request_id,o.sha256,o.size_bytes,o.purpose,o.status) is distinct from (e.request_id,e.sha256,e.size_bytes,e.purpose,'ready'::text))
     then raise exception 'Transfer metadata mismatch'; end if;
 end $transfer_test$;
 rollback;`);
 expect(sql(`select not exists(select 1 from public.workspaces where id='${transferHold.targetWorkspaceId}')
   and not exists(select 1 from public.storage_objects where workspace_id='${transferHold.targetWorkspaceId}')
   and exists(select 1 from private.review_archive_restore_holds where id='${transferJob.jobId}' and released_at is null);`)).toBe('t');
 expect(sql("select not has_function_privilege('service_role','private.review_transfer_restore_registry(uuid,uuid)','EXECUTE') and not has_function_privilege('authenticated','api.review_prepare_archive_restore_commit(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,text,uuid,jsonb)','EXECUTE');")).toBe('t');
 expect(sql("select not has_table_privilege('service_role','private.review_restore_workspace_insert_permits','INSERT') and not has_table_privilege('authenticated','private.review_restore_workspace_insert_permits','INSERT') and not has_table_privilege('anon','private.review_restore_workspace_insert_permits','INSERT') and not has_table_privilege('service_role','private.review_restore_workspace_insert_permits','SELECT') and not has_function_privilege('service_role','private.review_guard_restore_workspace_identity()','EXECUTE');")).toBe('t');
 expect(sql("select count(*) from private.review_restore_workspace_insert_permits;")).toBe('0');
 // The draft insertion helper consumes the original exact UTF-8 plan.
 // Every test transaction is rolled back; historical rows are not yet wired.
 const exactDraftPlan=JSON.stringify(transfer.relations);
 const planLiteral="'"+exactDraftPlan.replaceAll("'","''")+"'";
 const draftCall=`private.review_insert_restore_draft('${transferJob.jobId}','${transfer.writeClaim.writeToken}',${planLiteral})`;
 const draftRows=transfer.relations.rows;
 sql(`begin;
 do $draft_restore_test$
 declare counts jsonb; w uuid:='${transferHold.targetWorkspaceId}';
 begin
   begin
     perform private.review_insert_restore_draft('${transferJob.jobId}','${transfer.writeClaim.writeToken}',${planLiteral}||' ');
     raise exception 'Changed plan unexpectedly accepted';
   exception when raise_exception then
     if sqlerrm<>'Restore draft insert conflict' then raise; end if;
   end;
   if exists(select 1 from public.workspaces where id=w) then raise exception 'Rejected plan inserted workspace'; end if;
   begin
     counts:=${draftCall};
     if counts->>'workspaces'<>'1' or (counts->>'storage_objects')::integer<>${transferCount}
       or (counts->>'lessons')::integer<>${draftRows.lessons.length}
       or (counts->>'problems')::integer<>${draftRows.problems.length}
       or (counts->>'problem_tests')::integer<>${draftRows.problem_tests.length}
       or (counts->>'problem_private_materials')::integer<>${draftRows.problem_private_materials.length}
       then raise exception 'Draft restore count mismatch'; end if;
     if (select count(*) from public.lessons where workspace_id=w)<>${draftRows.lessons.length}
       or (select count(*) from public.problems where workspace_id=w)<>${draftRows.problems.length}
       or (select count(*) from public.storage_objects where workspace_id=w and status='ready')<>${transferCount}
       then raise exception 'Draft restore persisted count mismatch'; end if;
     if not exists(select 1 from public.problems where workspace_id=w and deleted_at is not null
          and grading_version=9007199254740993)
       or not exists(select 1 from public.problem_tests where workspace_id=w and visibility='hidden' and sha256='${pinTestSha}')
       or not exists(select 1 from public.problem_private_materials where workspace_id=w and answer_sha256='${pinAnswerSha}')
       then raise exception 'Draft restore historical or private data mismatch'; end if;
     if exists(select 1 from public.workspace_shares where workspace_id=w)
       or exists(select 1 from public.publications where workspace_id=w)
       then raise exception 'Draft helper activated sharing or publication'; end if;
     -- Force failure after all inserts, as a later relation guard could do.
     raise exception 'Synthetic later relation failure';
   exception when raise_exception then
     if sqlerrm<>'Synthetic later relation failure' then raise; end if;
   end;
   if exists(select 1 from public.workspaces where id=w)
     or exists(select 1 from public.storage_objects where workspace_id=w)
     or not exists(select 1 from private.review_archive_restore_holds where id='${transferJob.jobId}' and released_at is null)
     then raise exception 'Draft rollback did not restore hold'; end if;
 end $draft_restore_test$;
 rollback;`);
 expect(sql("select not has_function_privilege('service_role','private.review_insert_restore_draft(uuid,uuid,text)','EXECUTE') and not has_function_privilege('authenticated','private.review_insert_restore_draft(uuid,uuid,text)','EXECUTE');")).toBe('t');
 // Restore immutable manifest edges before inserting/sealing snapshots.
 // Exact historical permits allow the old sealed snapshot and pending
 // enrollment to be restored without changing normal live guards.
 expect(draftRows.enrollments).toMatchObject([{status:'pending',approved_at:null}]);
 const publicationCall=`private.review_insert_restore_publications('${transferJob.jobId}','${transfer.writeClaim.writeToken}',${planLiteral})`;
 sql(`begin;
 do $publication_restore_test$
 declare counts jsonb; w uuid:='${transferHold.targetWorkspaceId}';
 begin
   counts:=${publicationCall};
   if (counts->>'storage_object_dependencies')::integer<>${draftRows.storage_object_dependencies.length}
     or (counts->>'publication_snapshots')::integer<>${draftRows.publication_snapshots.length}
     or (counts->>'publication_snapshot_problems')::integer<>${draftRows.publication_snapshot_problems.length}
     or (counts->>'publications')::integer<>${draftRows.publications.length}
     or (counts->>'enrollments')::integer<>${draftRows.enrollments.length}
     then raise exception 'Restore publication count mismatch'; end if;
   if (select draft_revision::text from public.workspaces where id=w)<>'${pinRevision}'
     then raise exception 'Restore final draft revision mismatch'; end if;
   if (select count(*) from public.publication_snapshots where workspace_id=w and sealed_at is not null)
       <>${draftRows.publication_snapshots.length}
     or not exists(select 1 from public.publications where workspace_id=w and status='offline'
       and not join_enabled and approval_required)
     or exists(select 1 from public.publication_status where workspace_id=w and (is_live or can_join))
     or (select count(*) from public.enrollments where workspace_id=w and status='pending' and approved_at is null)<> ${draftRows.enrollments.length}
     or exists(select 1 from public.enrollments where workspace_id=w and (status='active' or approved_at is not null))
     or exists(select 1 from public.join_codes c join public.publications p on p.id=c.publication_id where p.workspace_id=w)
     then raise exception 'Restore publication policy mismatch'; end if;
   if exists(select 1 from jsonb_populate_recordset(null::public.storage_object_dependencies,
     (${planLiteral}::jsonb->'rows'->'storage_object_dependencies')) e
     where not exists(select 1 from public.storage_object_dependencies d where d.parent_key=e.parent_key and d.child_key=e.child_key))
     then raise exception 'Restore manifest dependencies missing'; end if;
   if exists(select 1 from jsonb_populate_recordset(null::public.publication_snapshots,
     (${planLiteral}::jsonb->'rows'->'publication_snapshots')) e
     left join public.publication_snapshots p on p.id=e.id
     where (p.workspace_id,p.version_number,p.source_draft_revision,p.created_by,p.student_manifest_key,p.student_manifest_sha256,
       p.private_manifest_key,p.private_manifest_sha256,p.created_at,p.sealed_at)
     is distinct from (e.workspace_id,e.version_number,e.source_draft_revision,e.created_by,e.student_manifest_key,e.student_manifest_sha256,
       e.private_manifest_key,e.private_manifest_sha256,e.created_at,e.sealed_at))
     then raise exception 'Restore snapshot metadata mismatch'; end if;
   if not exists(select 1 from public.publication_snapshot_problems sp join public.problems p on p.id=sp.problem_id
     join public.publication_snapshots s on s.id=sp.snapshot_id
     where sp.workspace_id=w and sp.grading_version=1 and p.grading_version=2 and sp.max_points=10 and p.points=20
       and sp.attempt_limit<>3 and s.source_draft_revision='${historicalPinRevision}'::bigint)
     then raise exception 'Historical settings not preserved'; end if;
   if exists(select 1 from private.review_restore_historical_rows where job_id='${transferJob.jobId}')
     then raise exception 'Historical evidence leaked after insertion'; end if;
   -- A client-controlled GUC cannot make the normal guard permit stale
   -- snapshots or offline enrollment inserts after the exact permits vanish.
   perform set_config('classtime.restore_job','${transferJob.jobId}',true);
   begin
     insert into public.publication_snapshots(id,workspace_id,version_number,source_draft_revision,created_by,
       student_manifest_key,student_manifest_sha256,private_manifest_key,private_manifest_sha256,created_at)
       select id,workspace_id,version_number,source_draft_revision,created_by,
         student_manifest_key,student_manifest_sha256,private_manifest_key,private_manifest_sha256,created_at
         from public.publication_snapshots where workspace_id=w;
     raise exception 'Ordinary stale snapshot unexpectedly accepted';
   exception when raise_exception then
     if sqlerrm<>'Stale or missing draft revision' then raise; end if;
   end;
   begin
     insert into public.enrollments(id,publication_id,workspace_id,student_id,status,requested_at,approved_at,status_changed_at)
       select id,publication_id,workspace_id,student_id,status,requested_at,approved_at,status_changed_at
       from public.enrollments where workspace_id=w;
     raise exception 'Ordinary offline enrollment unexpectedly accepted';
   exception when raise_exception then
     if sqlerrm<>'Publication not live' then raise; end if;
   end;
 end $publication_restore_test$;
 rollback;`);
 expect(sql(`select not exists(select 1 from public.workspaces where id='${transferHold.targetWorkspaceId}')
   and not exists(select 1 from public.storage_objects where workspace_id='${transferHold.targetWorkspaceId}')
   and exists(select 1 from private.review_archive_restore_holds where id='${transferJob.jobId}' and released_at is null);`)).toBe('t');
 expect(sql("select not has_function_privilege('service_role','private.review_insert_restore_publications(uuid,uuid,text)','EXECUTE') and not has_function_privilege('authenticated','private.review_insert_restore_publications(uuid,uuid,text)','EXECUTE') and not has_table_privilege('service_role','private.review_restore_historical_rows','INSERT') and not has_table_privilege('service_role','private.review_restore_historical_rows','UPDATE') and not has_table_privilege('authenticated','private.review_restore_historical_rows','SELECT');")).toBe('t');
 // The learning composition preserves actual stored student code versions,
 // original attempt time/score and progress, without authorizing new writes.
 const learningCall=`private.review_insert_restore_learning('${transferJob.jobId}','${transfer.writeClaim.writeToken}',${planLiteral})`;
 sql(`begin;
 do $learning_restore_test$
 declare counts jsonb; w uuid:='${transferHold.targetWorkspaceId}';
 begin
   counts:=${learningCall};
   if (counts->>'student_progress')::integer<>1 or (counts->>'student_code_versions')::integer<>2
      or (counts->>'problem_attempts')::integer<>1 then raise exception 'Restore learning count mismatch'; end if;
   if exists(select 1 from jsonb_populate_recordset(null::public.student_progress,(${planLiteral}::jsonb->'rows'->'student_progress')) e
     left join public.student_progress r on r.enrollment_id=e.enrollment_id and r.problem_id=e.problem_id
     where to_jsonb(r) is distinct from to_jsonb(e))
     or exists(select 1 from jsonb_populate_recordset(null::public.student_code_versions,(${planLiteral}::jsonb->'rows'->'student_code_versions')) e
     left join public.student_code_versions r on r.id=e.id where to_jsonb(r) is distinct from to_jsonb(e))
     or exists(select 1 from jsonb_populate_recordset(null::public.problem_attempts,(${planLiteral}::jsonb->'rows'->'problem_attempts')) e
     left join public.problem_attempts r on r.id=e.id where to_jsonb(r) is distinct from (to_jsonb(e)||jsonb_build_object('request_id',e.id)))
     then raise exception 'Restore learning metadata mismatch'; end if;
   if exists(select 1 from private.review_restore_historical_rows where job_id='${transferJob.jobId}')
     or exists(select 1 from public.enrollments where workspace_id=w and status='active')
     then raise exception 'Restore learning authority leak'; end if;
   begin
     insert into public.problem_attempts(id,workspace_id,enrollment_id,problem_id,snapshot_id,request_id,outcome,counted,reported_score,duration_ms,recorded_at,practice)
       select gen_random_uuid(),workspace_id,enrollment_id,problem_id,snapshot_id,gen_random_uuid(),outcome,counted,reported_score,duration_ms,recorded_at,practice
       from public.problem_attempts where workspace_id=w;
     raise exception 'New offline attempt unexpectedly accepted';
   exception when raise_exception then
     if sqlerrm<>'Current visible live problem required' then raise; end if;
   end;
 end $learning_restore_test$;
 rollback;`);
 expect(sql(`select not exists(select 1 from public.student_progress where workspace_id='${transferHold.targetWorkspaceId}')
   and not exists(select 1 from public.student_code_versions where workspace_id='${transferHold.targetWorkspaceId}')
   and not exists(select 1 from public.problem_attempts where workspace_id='${transferHold.targetWorkspaceId}')
   and exists(select 1 from private.review_archive_restore_holds where id='${transferJob.jobId}' and released_at is null);`)).toBe('t');
 expect(sql("select not has_function_privilege('service_role','private.review_insert_restore_learning(uuid,uuid,text)','EXECUTE') and not has_function_privilege('authenticated','private.review_insert_restore_learning(uuid,uuid,text)','EXECUTE');")).toBe('t');
 // Real source submissions, grading details and hidden test rows are
 // restored in a single disposable transaction, without publishing grades.
 const assessmentCall=`private.review_insert_restore_assessment('${transferJob.jobId}','${transfer.writeClaim.writeToken}',${planLiteral})`;
 sql(`begin;
 do $assessment_restore_test$
 declare counts jsonb; w uuid:='${transferHold.targetWorkspaceId}';
 begin
   counts:=${assessmentCall};
   if (counts->>'submissions')::integer<>2 or (counts->>'grading_runs')::integer<>1
      or (counts->>'grading_test_results')::integer<>1 then raise exception 'Restore assessment count mismatch'; end if;
   if (select array_agg(id order by submission_order) from public.submissions where workspace_id=w)
     is distinct from array[${draftRows.submissions.map(r=>"'"+r.id+"'::uuid").join(',')}]
     then raise exception 'Restore submission order mismatch'; end if;
   if exists(select 1 from jsonb_populate_recordset(null::public.submissions,(${planLiteral}::jsonb->'rows'->'submissions')) e
     left join public.submissions r on r.id=e.id where (to_jsonb(r)-'submission_order')
       is distinct from ((to_jsonb(e)-'submission_order')||jsonb_build_object('request_id',e.id)))
     or exists(select 1 from jsonb_populate_recordset(null::public.grading_runs,(${planLiteral}::jsonb->'rows'->'grading_runs')) e
       left join public.grading_runs r on r.id=e.id where to_jsonb(r) is distinct from (to_jsonb(e)||jsonb_build_object('request_id',e.id)))
     or not exists(select 1 from public.grading_runs g join public.submissions x on x.id=g.submission_id
       join public.grading_test_results t on t.grading_run_id=g.id
       join public.storage_objects o on o.object_key=g.details_object_key
       where x.workspace_id=w and g.score=9 and t.visibility='hidden' and o.sha256=g.details_sha256 and o.status='ready')
     then raise exception 'Restore assessment metadata mismatch'; end if;
   if exists(select 1 from private.review_restore_historical_rows where job_id='${transferJob.jobId}')
     or exists(select 1 from public.grades g join public.submissions x on x.id=g.submission_id where x.workspace_id=w)
     then raise exception 'Restore assessment authority leak'; end if;
   begin
     insert into public.submissions(id,workspace_id,enrollment_id,problem_id,snapshot_id,request_id,manifest_object_key,manifest_sha256,size_bytes,submitted_at)
       select id,workspace_id,enrollment_id,problem_id,snapshot_id,gen_random_uuid(),manifest_object_key,manifest_sha256,size_bytes,submitted_at
       from public.submissions where workspace_id=w limit 1;
     raise exception 'Ordinary offline submission unexpectedly accepted';
   exception when raise_exception then
     if sqlerrm<>'Current visible live problem required' then raise; end if;
   end;
 end $assessment_restore_test$;
 rollback;`);
 expect(sql(`select not exists(select 1 from public.submissions where workspace_id='${transferHold.targetWorkspaceId}')
   and exists(select 1 from private.review_archive_restore_holds where id='${transferJob.jobId}' and released_at is null);`)).toBe('t');
 expect(sql("select not has_function_privilege('service_role','private.review_insert_restore_assessment(uuid,uuid,text)','EXECUTE') and not has_function_privilege('authenticated','private.review_insert_restore_assessment(uuid,uuid,text)','EXECUTE');")).toBe('t');
 // Verify the complete ordered grade history and fulfilled/open requests.
 const gradeHistoryCall=`private.review_insert_restore_grade_history('${transferJob.jobId}','${transfer.writeClaim.writeToken}',${planLiteral})`;
 sql(`begin;
 do $grade_history_restore_test$
 declare counts jsonb; w uuid:='${transferHold.targetWorkspaceId}';
 begin
   counts:=${gradeHistoryCall};
   if (counts->>'grades')::integer<>2 or (counts->>'student_feedback')::integer<>1
      or (counts->>'resubmission_requests')::integer<>2 then raise exception 'Restore grade history count mismatch'; end if;
   if (select jsonb_agg(to_jsonb(g)-'id' order by g.id) from public.grades g
      join public.submissions x on x.id=g.submission_id where x.workspace_id=w)
     is distinct from (select jsonb_agg(to_jsonb(e)-'id' order by a.ord)
       from jsonb_array_elements(${planLiteral}::jsonb->'rows'->'grades') with ordinality a(value,ord)
       cross join lateral jsonb_populate_record(null::public.grades,a.value) e)
     then raise exception 'Restore grade order or metadata mismatch'; end if;
   if not exists(select 1 from public.current_official_grades where workspace_id=w and score=8 and source='manual')
     or not exists(select 1 from public.grades g join public.grading_runs r on r.id=g.grading_run_id
       join public.submissions x on x.id=g.submission_id
       where x.workspace_id=w and g.source='verified_run' and g.score=r.score and g.passed=r.passed)
     then raise exception 'Restore official grade mismatch'; end if;
   if exists(select 1 from jsonb_populate_recordset(null::public.student_feedback,${planLiteral}::jsonb->'rows'->'student_feedback') e
     left join public.student_feedback r on r.id=e.id where to_jsonb(r) is distinct from to_jsonb(e))
     or exists(select 1 from jsonb_populate_recordset(null::public.resubmission_requests,${planLiteral}::jsonb->'rows'->'resubmission_requests') e
       left join public.resubmission_requests r on r.id=e.id where to_jsonb(r) is distinct from to_jsonb(e))
     then raise exception 'Restore feedback or request metadata mismatch'; end if;
   if (select count(*) from public.resubmission_requests r join public.submissions x on x.id=r.submission_id
       where x.workspace_id=w and r.fulfilled_by is not null and r.closed_at is not null)<>1
     or (select count(*) from public.resubmission_requests r join public.submissions x on x.id=r.submission_id
       where x.workspace_id=w and r.closed_at is null and r.fulfilled_by is null)<>1
     then raise exception 'Restore resubmission state mismatch'; end if;
   if exists(select 1 from private.review_restore_historical_rows where job_id='${transferJob.jobId}')
     or exists(select 1 from private.review_verified_grade_receipts r join public.submissions x on x.id=r.submission_id where x.workspace_id=w)
     or exists(select 1 from public.enrollments where workspace_id=w and status='active')
     then raise exception 'Restore grade history authority leak'; end if;
   -- The ordinary verified grade guard still rejects a mismatched score.
   begin
     insert into public.grades(submission_id,grading_run_id,source,recorded_by,score,passed,reason)
       select g.submission_id,g.grading_run_id,g.source,g.recorded_by,7,g.passed,'invalid'
       from public.grades g join public.submissions x on x.id=g.submission_id
       where x.workspace_id=w and g.source='verified_run';
     raise exception 'Mismatched verified grade unexpectedly accepted';
   exception when raise_exception then
     if sqlerrm<>'Grade must match completed grading run' then raise; end if;
   end;
 end $grade_history_restore_test$;
 rollback;`);
 expect(sql(`select not exists(select 1 from public.submissions where workspace_id='${transferHold.targetWorkspaceId}')
   and exists(select 1 from private.review_archive_restore_holds where id='${transferJob.jobId}' and released_at is null);`)).toBe('t');
 expect(sql("select not has_function_privilege('service_role','private.review_insert_restore_grade_history(uuid,uuid,text)','EXECUTE') and not has_function_privilege('authenticated','private.review_insert_restore_grade_history(uuid,uuid,text)','EXECUTE');")).toBe('t');
 // Every planned relation is now inserted, but still only in an isolated
 // rollback transaction. No final authorization/receipt has been issued.
 const classroomHistoryCall=`private.review_insert_restore_classroom_history('${transferJob.jobId}','${transfer.writeClaim.writeToken}',${planLiteral})`;
 sql(`begin;
 do $classroom_history_restore_test$
 declare counts jsonb; w uuid:='${transferHold.targetWorkspaceId}';
 begin
   counts:=${classroomHistoryCall};
   if (counts->>'problem_deadlines')::integer<>1 or (counts->>'enrollment_problem_visibility')::integer<>1
     or (counts->>'classroom_announcements')::integer<>2 or (counts->>'workspace_versions')::integer<>1
     or exists(select 1 from jsonb_each(${planLiteral}::jsonb->'rows') r
       where (counts->>r.key)::integer is distinct from jsonb_array_length(r.value))
     then raise exception 'Restore complete relation count mismatch'; end if;
   if exists(select 1 from jsonb_populate_recordset(null::public.problem_deadlines,${planLiteral}::jsonb->'rows'->'problem_deadlines') e
     left join public.problem_deadlines r on r.publication_id=e.publication_id and r.problem_id=e.problem_id
     where to_jsonb(r) is distinct from to_jsonb(e))
     or exists(select 1 from jsonb_populate_recordset(null::public.enrollment_problem_visibility,${planLiteral}::jsonb->'rows'->'enrollment_problem_visibility') e
       left join public.enrollment_problem_visibility r on r.enrollment_id=e.enrollment_id and r.problem_id=e.problem_id
       where to_jsonb(r) is distinct from to_jsonb(e))
     or exists(select 1 from jsonb_populate_recordset(null::public.classroom_announcements,${planLiteral}::jsonb->'rows'->'classroom_announcements') e
       left join public.classroom_announcements r on r.id=e.id where to_jsonb(r) is distinct from to_jsonb(e))
     or exists(select 1 from jsonb_populate_recordset(null::public.workspace_versions,${planLiteral}::jsonb->'rows'->'workspace_versions') e
       left join public.workspace_versions r on r.id=e.id where to_jsonb(r) is distinct from to_jsonb(e))
     then raise exception 'Restore classroom history metadata mismatch'; end if;
   if not exists(select 1 from public.workspace_versions v join public.workspaces x on x.id=v.workspace_id
       join public.storage_objects o on o.object_key=v.object_key
       where x.id=w and v.draft_revision<x.draft_revision and o.purpose='workspace_version' and o.status='ready')
     or not exists(select 1 from public.enrollment_problem_visibility where workspace_id=w and not visible)
     or exists(select 1 from public.publication_status where workspace_id=w and (is_live or can_join))
     or exists(select 1 from public.enrollments where workspace_id=w and status='active')
     or exists(select 1 from private.review_restore_historical_rows where job_id='${transferJob.jobId}')
     then raise exception 'Restore classroom history policy mismatch'; end if;
   begin
     insert into public.workspace_versions(id,workspace_id,draft_revision,object_key,created_by,created_at,retain_until,label)
       select gen_random_uuid(),workspace_id,draft_revision,object_key,created_by,created_at,retain_until,label
       from public.workspace_versions where workspace_id=w;
     raise exception 'Ordinary stale workspace version unexpectedly accepted';
   exception when raise_exception then
     if sqlerrm<>'Current workspace revision required' then raise; end if;
   end;
 end $classroom_history_restore_test$;
 rollback;`);
 expect(sql(`select not exists(select 1 from public.workspaces where id='${transferHold.targetWorkspaceId}')
   and not exists(select 1 from public.workspace_versions where workspace_id='${transferHold.targetWorkspaceId}')
   and exists(select 1 from private.review_archive_restore_holds where id='${transferJob.jobId}' and released_at is null);`)).toBe('t');
 expect(sql("select not has_function_privilege('service_role','private.review_insert_restore_classroom_history(uuid,uuid,text)','EXECUTE') and not has_function_privilege('authenticated','private.review_insert_restore_classroom_history(uuid,uuid,text)','EXECUTE');")).toBe('t');
 // The final-authority helper is private and must share the future insert
 // transaction. It must not release capacity or grant a reusable permit.
 const finalAuthorityArgs=`'${owner.id}','${owner.sessionId}','${environmentId}','${transferJob.jobId}','${transfer.writeClaim.writeToken}',`;
 const verifiedObjectsLiteral="'"+JSON.stringify(transfer.relations.rows.storage_objects).replaceAll("'","''")+"'::jsonb";
 const finalAuthorityCall=`private.review_validate_restore_final_authority(${finalAuthorityArgs}${planLiteral},${verifiedObjectsLiteral})`;
 sql(`begin;
 do $final_authority_test$
 begin
   perform ${finalAuthorityCall};
   begin
     perform private.review_validate_restore_final_authority(${finalAuthorityArgs}${planLiteral}||' ',${verifiedObjectsLiteral});
     raise exception 'Changed final plan unexpectedly accepted';
   exception when raise_exception then
     if sqlerrm<>'Restore final authority conflict' then raise; end if;
   end;
   begin
     perform private.review_validate_restore_final_authority(${finalAuthorityArgs}${planLiteral},'[]'::jsonb);
     raise exception 'Missing object evidence unexpectedly accepted';
   exception when raise_exception then
     if sqlerrm<>'Restore final authority conflict' then raise; end if;
   end;
   begin
     perform private.review_validate_restore_final_authority('${owner.id}',gen_random_uuid(),'${environmentId}','${transferJob.jobId}','${transfer.writeClaim.writeToken}',${planLiteral},${verifiedObjectsLiteral});
     raise exception 'Invalid session unexpectedly accepted';
   exception when raise_exception then
     if sqlerrm<>'Restore final authority denied' then raise; end if;
   end;
   begin
     update private.review_archive_restore_holds set expires_at=clock_timestamp()-interval '1 second'
       where id='${transferJob.jobId}';
     perform ${finalAuthorityCall};
     raise exception 'Expired final hold unexpectedly accepted';
   exception when raise_exception then
     if sqlerrm<>'Restore final authority conflict' then raise; end if;
   end;
   begin
     update private.review_archive_restore_holds set archive_sha256=repeat('0',64)
       where id='${transferJob.jobId}';
     perform ${finalAuthorityCall};
     raise exception 'Changed archive binding unexpectedly accepted';
   exception when raise_exception then
     if sqlerrm<>'Restore final authority denied' then raise; end if;
   end;
   begin
     update private.review_archive_restore_holds set account_evidence='[]'::jsonb
       where id='${transferJob.jobId}';
     perform ${finalAuthorityCall};
     raise exception 'Changed account evidence unexpectedly accepted';
   exception when raise_exception then
     if sqlerrm<>'Restore final authority conflict' then raise; end if;
   end;
   begin
     update private.review_archive_restore_holds set reserved_bytes=reserved_bytes+1
       where id='${transferJob.jobId}';
     perform ${finalAuthorityCall};
     raise exception 'Changed reservation size unexpectedly accepted';
   exception when raise_exception then
     if sqlerrm<>'Restore final authority quota' then raise; end if;
   end;
   perform ${finalAuthorityCall};
   if not exists(select 1 from private.review_archive_restore_holds where id='${transferJob.jobId}' and released_at is null)
     or exists(select 1 from public.workspaces where id='${transferHold.targetWorkspaceId}')
     then raise exception 'Final authority unexpectedly mutated restore state'; end if;
 end $final_authority_test$;
 rollback;`);
 expect(sql("select not has_function_privilege('service_role','private.review_validate_restore_final_authority(uuid,uuid,uuid,uuid,uuid,text,jsonb)','EXECUTE') and not has_function_privilege('authenticated','private.review_validate_restore_final_authority(uuid,uuid,uuid,uuid,uuid,text,jsonb)','EXECUTE') and not has_function_privilege('anon','private.review_validate_restore_final_authority(uuid,uuid,uuid,uuid,uuid,text,jsonb)','EXECUTE');")).toBe('t');
 // A failure after the receipt is produced must roll back the entire
 // transaction, not merely delete the receipt or the workspace.
 const finalizeCall=`private.review_finalize_archive_restore(${finalAuthorityArgs}${planLiteral},${verifiedObjectsLiteral})`;
 sql(`begin;
 do $final_restore_rollback$
 declare result jsonb;
 begin
   begin
     result:=${finalizeCall};
     if result->>'status' is distinct from 'complete'
       or result->'canRestore' is distinct from 'false'::jsonb
       or not exists(select 1 from private.review_archive_restore_receipts where job_id='${transferJob.jobId}')
       then raise exception 'Final receipt mismatch'; end if;
     raise exception 'Synthetic failure after receipt';
   exception when raise_exception then
     if sqlerrm<>'Synthetic failure after receipt' then raise; end if;
   end;
   if exists(select 1 from private.review_archive_restore_receipts where job_id='${transferJob.jobId}')
     or exists(select 1 from public.workspaces where id='${transferHold.targetWorkspaceId}')
     or exists(select 1 from public.storage_objects where workspace_id='${transferHold.targetWorkspaceId}')
     or not exists(select 1 from private.review_archive_restore_holds where id='${transferJob.jobId}' and released_at is null)
     then raise exception 'Partial restore survived rollback'; end if;
 end $final_restore_rollback$;
 commit;`);
 expect(sql("select bool_and(not has_table_privilege(rolname,'private.review_restore_operations','SELECT')) from pg_roles where rolname in ('service_role','anon','authenticated');")).toBe('t');
 expect(sql("select not has_table_privilege('service_role','private.review_archive_restore_receipts','SELECT') and not has_table_privilege('authenticated','private.review_archive_restore_receipts','INSERT') and not has_table_privilege('anon','private.review_archive_restore_receipts','SELECT') and not has_function_privilege('service_role','private.review_finalize_archive_restore(uuid,uuid,uuid,uuid,uuid,text,jsonb)','EXECUTE') and not has_function_privilege('authenticated','private.review_finalize_archive_restore(uuid,uuid,uuid,uuid,uuid,text,jsonb)','EXECUTE') and not has_function_privilege('anon','private.review_finalize_archive_restore(uuid,uuid,uuid,uuid,uuid,text,jsonb)','EXECUTE');")).toBe('t');
 // A prepared job that never commits is still eligible for expired cleanup.
 // Race a stale but otherwise exact execution payload against the actual
 // cleanup claim RPC. No mock SQL outcome and no new object creation.
 const expiredTransferJob={...transferJob,environmentId};
 const expiredTransferEvidence={...transfer.writeClaim,planText:JSON.stringify(transfer.relations),
   verifiedObjects:transfer.relations.rows.storage_objects};
 const expiredScope={environmentId,jobId:transferJob.jobId};
 const expiredGate=twoRequestGate();
 const expiredRpcCalls:string[]=[];
 const expiredRaceCtx={...evidenceContext,deps:{...evidenceContext.deps,fetch:(async(input,init)=>{
   const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
   if(/\/rpc\/review_(execute_archive_restore|claim_archive_restore_cleanup)$/.test(url.pathname)){
     expiredRpcCalls.push(url.pathname);await expiredGate.arrive();
   }
   return evidenceContext.deps.fetch(input,init);
 }) as typeof fetch}};
 const expiredUsedBefore=sql(`select used_bytes::text from public.storage_usage where billing_account_id='${targetBillingId}';`);
 sql(`update private.review_archive_restore_holds set expires_at=now()-interval '1 second' where id='${transferJob.jobId}';`);
 const expiredDeleted:string[]=[];
 const [expiredCommit,expiredCleanup]=await Promise.allSettled([
   executeReviewArchiveRestore(expiredRaceCtx,expiredTransferJob,expiredTransferEvidence),
   compensateReviewRestoreObjects(expiredRaceCtx,expiredScope,{
     get:bucket.get.bind(bucket),head:bucket.head.bind(bucket),
     async delete(key){
       if(typeof key!=='string')throw Error('Expected single-key cleanup');
       if(expiredDeleted.length===0){
         // Actual cleanup ownership is durable before the first DELETE.
         // Independently re-enter the finalizer while deletion is pending.
         expect(sql(`select cleanup_token is not null and released_at is null and cleanup_completed_at is null
           from private.review_archive_restore_holds where id='${transferJob.jobId}';`)).toBe('t');
         await expect(executeReviewArchiveRestore(evidenceContext,expiredTransferJob,expiredTransferEvidence))
           .rejects.toMatchObject({code:'state_conflict'});
         expect(await readReviewArchiveRestoreReceipt(evidenceContext,expiredTransferJob)).toBeNull();
         expect(sql(`select not exists(select 1 from public.workspaces where id='${transferHold.targetWorkspaceId}')
           and not exists(select 1 from public.storage_objects where workspace_id='${transferHold.targetWorkspaceId}');`)).toBe('t');
       }
       expiredDeleted.push(key);
       return bucket.delete(key);
     },
   }),
 ]);
 expect(expiredGate.arrivals).toBe(2);
 expect(expiredRpcCalls.sort()).toEqual(['/rest/v1/rpc/review_claim_archive_restore_cleanup','/rest/v1/rpc/review_execute_archive_restore'].sort());
 expect(expiredCommit).toMatchObject({status:'rejected',reason:{code:'state_conflict'}});
 expect(expiredCleanup).toEqual({status:'fulfilled',value:{status:'complete'}});
 expect(expiredDeleted.sort()).toEqual(transfer.relations.rows.storage_objects.map(row=>row.object_key).sort());
 expect(sql(`select released_at is not null and cleanup_completed_at is not null and cleanup_token is not null
   from private.review_archive_restore_holds where id='${transferJob.jobId}';`)).toBe('t');
 expect(sql(`select used_bytes::text from public.storage_usage where billing_account_id='${targetBillingId}';`)).toBe(expiredUsedBefore);
 expect(await readReviewArchiveRestoreReceipt(evidenceContext,expiredTransferJob)).toBeNull();
 await expect(executeReviewArchiveRestore(evidenceContext,expiredTransferJob,expiredTransferEvidence))
   .rejects.toMatchObject({code:'state_conflict'});
 expect(await compensateReviewRestoreObjects(evidenceContext,expiredScope,{
   get:async()=>{throw Error('Completed cleanup must not read');},
   head:async()=>{throw Error('Completed cleanup must not inspect');},
   delete:async()=>{throw Error('Completed cleanup must not delete');},
 })).toEqual({status:'complete'});
 for(const row of transfer.relations.rows.storage_objects)expect(await bucket.head(row.object_key)).toBeNull();

 // A fresh job uses distinct target IDs. Commit in the disposable DB, then
 // simulate lost response by calling the same private function again.
 const committedJob={...holdJob,jobId:crypto.randomUUID()};
 const committedHold=await reserveReviewRestoreObjects(evidenceContext,committedJob,storageDeps,()=>crypto.randomUUID());
 // Keep the exact verified byte/ID plan before any target objects exist.
 const roundTripPlan=await prepareHeldReviewRestoreObjects(evidenceContext,committedJob,storageDeps);
 const roundTripSourceArgs={...captureArgs,p_workspace_id:committedJob.sourceWorkspaceId};
 const roundTripSourceBefore=await rpc('review_capture_backup_closure_source',roundTripSourceArgs);
 const roundTripSourceBundle=await prepareReviewBackupIntegrityBundle(bucket,committedJob.sourceWorkspaceId,roundTripSourceBefore);
 expect(roundTripSourceBundle.summary.objectCount).toBe(10);
 await stageReviewRestoreObjects(evidenceContext,committedJob,storageDeps);
 const committedTransfer=await prepareReviewRestoreRegistryTransfer(evidenceContext,committedJob,storageDeps);
 const committedPlan="'"+JSON.stringify(committedTransfer.relations).replaceAll("'","''")+"'";
 const committedObjects="'"+JSON.stringify(committedTransfer.relations.rows.storage_objects).replaceAll("'","''")+"'::jsonb";
 const committedArgs=`'${owner.id}','${owner.sessionId}','${environmentId}','${committedJob.jobId}','${committedTransfer.writeClaim.writeToken}',`;
 const committedCall=`private.review_finalize_archive_restore(${committedArgs}${committedPlan},${committedObjects})`;
 const receiptJob={environmentId,jobId:committedJob.jobId,backupId:committedJob.backupId,
   sourceWorkspaceId:committedJob.sourceWorkspaceId,targetBillingAccountId:targetBillingId};
 const receiptArgs={p_actor_id:owner.id,p_session_id:owner.sessionId,p_environment_id:environmentId,
   p_job_id:receiptJob.jobId,p_backup_id:receiptJob.backupId,p_source_workspace_id:receiptJob.sourceWorkspaceId,
   p_billing_account_id:targetBillingId};
 expect(await readReviewArchiveRestoreReceipt(evidenceContext,receiptJob)).toBeNull();
 expect(await rpc('review_read_archive_restore_receipt',receiptArgs)).toEqual({status:'missing'});
 const executionEvidence={...committedTransfer.writeClaim,planText:JSON.stringify(committedTransfer.relations),
   verifiedObjects:committedTransfer.relations.rows.storage_objects};
 const executionArgs={...receiptArgs,p_target_workspace_id:executionEvidence.targetWorkspaceId,
   p_archive_sha256:executionEvidence.archiveSha256,p_relation_sha256:executionEvidence.relationSha256,
   p_write_token:executionEvidence.writeToken,p_plan_text:executionEvidence.planText,p_verified_objects:executionEvidence.verifiedObjects};
 for(const changed of [
   {p_environment_id:crypto.randomUUID()},{p_backup_id:crypto.randomUUID()},
   {p_source_workspace_id:ws.id},{p_billing_account_id:crypto.randomUUID()},
   {p_session_id:crypto.randomUUID()},{p_actor_id:teacher.id,p_session_id:teacher.sessionId},
   {p_actor_id:student.id,p_session_id:student.sessionId},
 ])expect(await rpc('review_execute_archive_restore',{...executionArgs,...changed})).toEqual({status:'denied'});
 for(const changed of [
   {p_target_workspace_id:crypto.randomUUID()},{p_write_token:crypto.randomUUID()},
   {p_archive_sha256:'0'.repeat(64)},{p_relation_sha256:'0'.repeat(64)},
   {p_plan_text:executionEvidence.planText+' '},{p_verified_objects:[]},
 ])expect(await rpc('review_execute_archive_restore',{...executionArgs,...changed})).toEqual({status:'conflict'});
 expect(await rpc('review_execute_archive_restore',{...executionArgs,p_plan_text:null})).toEqual({status:'invalid'});
 expect(sql(`select not exists(select 1 from public.workspaces where id='${committedHold.targetWorkspaceId}')
   and exists(select 1 from private.review_archive_restore_holds where id='${committedJob.jobId}' and released_at is null);`)).toBe('t');
 expect(await readReviewArchiveRestoreReceipt(evidenceContext,receiptJob)).toBeNull();
 expect(sql("select has_function_privilege('service_role','api.review_execute_archive_restore(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,text,uuid,text,jsonb)','EXECUTE') and not has_function_privilege('anon','api.review_execute_archive_restore(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,text,uuid,text,jsonb)','EXECUTE') and not has_function_privilege('authenticated','api.review_execute_archive_restore(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,text,uuid,text,jsonb)','EXECUTE');")).toBe('t');
 // Exercise the actual asymmetric JWT verifier with disposable keys and
 // real session liveness, plus actual R2 reads after the hold was frozen.
 const finalKeys=await generateKeyPair('ES256');
 const finalJwk={...await exportJWK(finalKeys.publicKey),kid:'restore-final-fixture',alg:'ES256'};
 const finalKeySet=createLocalJWKSet({keys:[finalJwk]});
 const signFinal=async(subject:string,session:string,expiry:number)=>new SignJWT({role:'authenticated',session_id:session})
   .setProtectedHeader({alg:'ES256',kid:finalJwk.kid}).setSubject(subject)
   .setIssuer(base+'/auth/v1').setAudience('authenticated').setIssuedAt().setExpirationTime(expiry).sign(finalKeys.privateKey);
 const finalNow=Math.floor(Date.now()/1000);
 const finalToken=await signFinal(owner.id,owner.sessionId,finalNow+300);
 let finalVerifications=0,finalExecutions=0,finalReads=0;
 const finalCtx={...evidenceContext,accessToken:finalToken,deps:{...evidenceContext.deps,
   async verifyAccessToken(token:string){finalVerifications++;return verifyWithKeySet(token,finalKeySet,base+'/auth/v1');},
   fetch:(async(input,init)=>{
     const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
     if(url.pathname.endsWith('/rpc/review_execute_archive_restore'))finalExecutions++;
     return localFetch(input,init);
   }) as typeof fetch,
 }};
 const finalDeps={bucket:{get:(async(key:string)=>{finalReads++;return bucket.get(key);}) as R2Bucket['get']},
   waitUntil:(p:Promise<unknown>)=>{void p.catch(()=>undefined);}};
 const finalize=(ctx=finalCtx,deps=finalDeps)=>finalizePreparedReviewArchiveRestore(ctx,receiptJob,committedTransfer,deps);
 const wrongActorToken=await signFinal(teacher.id,teacher.sessionId,finalNow+300);
 const wrongSessionToken=await signFinal(owner.id,crypto.randomUUID(),finalNow+300);
 const expiredToken=await signFinal(owner.id,owner.sessionId,finalNow-1);
 const tokenParts=finalToken.split('.');
 const invalidSignature=tokenParts[0]+'.'+tokenParts[1]+'.'+(tokenParts[2]!.startsWith('A')?'B':'A')+tokenParts[2]!.slice(1);
 for(const token of [wrongActorToken,wrongSessionToken,invalidSignature])
   await expect(finalize({...finalCtx,accessToken:token})).rejects.toMatchObject({code:'unauthorized'});
 await expect(finalize({...finalCtx,accessToken:expiredToken})).rejects.toMatchObject({code:'token_expired'});
 expect(finalReads).toBe(0);expect(finalExecutions).toBe(0);
 // Return same-size corrupt bytes with unchanged metadata from a local GET.
 const corruptBucket={get:(async(key:string)=>{
   const object=await bucket.get(key);if(!object)return null;
   const bytes=new Uint8Array(await object.arrayBuffer());
   if(bytes.length)bytes[0]=bytes[0]!^1;
   return {size:object.size,customMetadata:object.customMetadata,body:new Response(bytes).body} as R2ObjectBody;
 }) as R2Bucket['get']};
 await expect(finalize(finalCtx,{...finalDeps,bucket:corruptBucket})).rejects.toMatchObject({code:'state_conflict'});
 await expect(finalize(finalCtx,{...finalDeps,bucket:{get:(async()=>null) as R2Bucket['get']}})).rejects.toMatchObject({code:'state_conflict'});
 const wrongMetadataBucket={get:(async(key:string)=>{
   const object=await bucket.get(key);if(!object)return null;
   // Preserve the actual R2ObjectBody interface; override only ownership metadata.
   const customMetadata={...object.customMetadata,restoreWriteToken:crypto.randomUUID()};
   return new Proxy(object,{get(target,property){
     if(property==='customMetadata')return customMetadata;
     return Reflect.get(target,property,target);
   }});
 }) as R2Bucket['get']};
 await expect(finalize(finalCtx,{...finalDeps,bucket:wrongMetadataBucket})).rejects.toMatchObject({code:'state_conflict'});
 // Revoke the real disposable session during physical verification.
 let revokedDuringRead=false;
 const revokeBucket={get:(async(key:string)=>{
   if(!revokedDuringRead){revokedDuringRead=true;sql(`update auth.sessions set not_after=now()-interval '1 second' where id='${owner.sessionId}';`);}
   return bucket.get(key);
 }) as R2Bucket['get']};
 try{
   await expect(finalize(finalCtx,{...finalDeps,bucket:revokeBucket})).rejects.toMatchObject({code:'session_revoked'});
 }finally{sql(`update auth.sessions set not_after=null where id='${owner.sessionId}';`);}
 expect(finalExecutions).toBe(0);
 expect(await readReviewArchiveRestoreReceipt(evidenceContext,receiptJob)).toBeNull();
 expect(sql(`select not exists(select 1 from public.workspaces where id='${committedHold.targetWorkspaceId}') and exists(select 1 from private.review_archive_restore_holds where id='${committedJob.jobId}' and released_at is null);`)).toBe('t');
 // Mutate current authority/policy only AFTER the Worker's final signed
 // identity and complete physical verification. Forward the real execution
 // RPC; each denial must be decided by the database, not a mocked response.
 const policySnapshot=JSON.parse(sql("select json_build_object('storageBytes',storage_bytes::text) from public.service_launch_policies where code='free_open_launch';")) as {storageBytes:string};
 expect(policySnapshot.storageBytes).toMatch(/^\d+$/);
 const chargedAtBoundary=sql(`select (used_bytes+reserved_bytes+cleanup_pending_bytes)::text from public.storage_usage where billing_account_id='${targetBillingId}';`);
 expect(chargedAtBoundary).toMatch(/^\d+$/);
 expect(BigInt(chargedAtBoundary)+BigInt(committedHold.reservedBytes)).toBeLessThanOrEqual(BigInt(policySnapshot.storageBytes));
 const approvalBefore=sql(`select status from private.approved_teachers where user_id='${owner.id}';`);
 expect(approvalBefore).toBe('active');
 const sessionBefore=sql(`select coalesce(quote_literal(not_after::text)||'::timestamptz','null') from auth.sessions where id='${owner.sessionId}';`);
 const retentionBefore=sql(`select quote_literal(retain_until::text)||'::timestamptz' from public.workspace_backups where id='${committedJob.backupId}';`);
 const expectedFinalKeys=executionEvidence.verifiedObjects.map(row=>row.object_key).sort();
 const authorityUsedBefore=sql(`select used_bytes::text from public.storage_usage where billing_account_id='${targetBillingId}';`);
 const finalAuthorityCases=[
   {name:'session revoked after Worker verification',code:'not_found',
     change:`update auth.sessions set not_after=clock_timestamp()-interval '1 second' where id='${owner.sessionId}';`,
     revert:`update auth.sessions set not_after=${sessionBefore} where id='${owner.sessionId}';`},
   {name:'teacher suspended after Worker verification',code:'not_found',
     change:`update private.approved_teachers set status='suspended' where user_id='${owner.id}';`,
     revert:`update private.approved_teachers set status='${approvalBefore}' where user_id='${owner.id}';`},
   {name:'storage policy reduced below reserved restore',code:'quota_exceeded',
     change:`update public.service_launch_policies set storage_bytes=${chargedAtBoundary} where code='free_open_launch';`,
     revert:`update public.service_launch_policies set storage_bytes=${policySnapshot.storageBytes} where code='free_open_launch';`},
   {name:'source backup retention expired',code:'not_found',
     change:`update public.workspace_backups set retain_until=clock_timestamp()-interval '1 second' where id='${committedJob.backupId}';`,
     revert:`update public.workspace_backups set retain_until=${retentionBefore} where id='${committedJob.backupId}';`},
 ] as const;
 for(const scenario of finalAuthorityCases){
   let calls=0;
   const reads:string[]=[];
   const beforeVerification=finalVerifications;
   const policyCtx={...finalCtx,deps:{...finalCtx.deps,fetch:(async(input,init)=>{
     const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
     if(url.pathname.endsWith('/rpc/review_execute_archive_restore')){
       calls++;
       expect(reads.slice().sort(),scenario.name).toEqual(expectedFinalKeys);
       expect(finalVerifications-beforeVerification,scenario.name).toBe(2);
       // Isolated fixture only. No change is visible before this boundary.
       sql(scenario.change);
     }
     return localFetch(input,init);
   }) as typeof fetch}};
   try{
     await expect(finalizePreparedReviewArchiveRestore(policyCtx,receiptJob,committedTransfer,{
       waitUntil:finalDeps.waitUntil,
       bucket:{get:(async(key:string)=>{reads.push(key);return bucket.get(key);}) as R2Bucket['get']},
     }),scenario.name).rejects.toMatchObject({code:scenario.code});
     expect(calls,scenario.name).toBe(1);
     expect(sql(`select not exists(select 1 from public.workspaces where id='${committedHold.targetWorkspaceId}')
       and not exists(select 1 from public.storage_objects where workspace_id='${committedHold.targetWorkspaceId}')
       and not exists(select 1 from private.review_archive_restore_receipts where job_id='${committedJob.jobId}')
       and exists(select 1 from private.review_archive_restore_holds where id='${committedJob.jobId}'
         and released_at is null and cleanup_token is null and commit_prepared_at is not null
         and writes_frozen_at is not null);`),scenario.name).toBe('t');
     expect(sql(`select used_bytes::text from public.storage_usage where billing_account_id='${targetBillingId}';`),scenario.name).toBe(authorityUsedBefore);
     for(const key of expectedFinalKeys)expect(await bucket.head(key),scenario.name).not.toBeNull();
   }finally{sql(scenario.revert);}
   expect(await readReviewArchiveRestoreReceipt(evidenceContext,receiptJob),scenario.name).toBeNull();
 }
 // Observe the real row-lock fence in two independent PostgreSQL
 // sessions. No mocked lock outcomes or changes to hosted policies.
 function openPolicyFixtureSession(){
   const label='restore-policy-'+crypto.randomUUID();
   const child=spawn('docker',['exec','-i',containers[0]!,'psql','-X','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1','-At'],{
     stdio:['pipe','ignore','pipe'],
   });
   child.stderr.resume();
   child.stdin.on('error',()=>undefined);
   const closed=new Promise<number|null>((resolve,reject)=>{
     child.once('error',reject);child.once('close',resolve);
   });
   void closed.catch(()=>undefined);
   return {
     label,
     start(statement:string){
       child.stdin.write(`set application_name='${label}'; set idle_in_transaction_session_timeout='12s'; begin;\n${statement}\n`);
     },
     write(statement:string){child.stdin.write(statement+'\n');},
     async finish(commit=false){
       child.stdin.end(commit?'commit;\n':'rollback;\n');
       expect(await closed).toBe(0);
     },
   };
 }
 const policyReader=openPolicyFixtureSession();
 try{
   policyReader.start(`select private.review_validate_restore_final_authority(${committedArgs}${committedPlan},${committedObjects});`);
   await observeSql(`select exists(select 1 from pg_stat_activity where application_name='${policyReader.label}'
     and state='idle in transaction' and query like 'select private.review_validate_restore_final_authority(%');`,3000);
   // NOWAIT on the competing UPDATE-strength lock must fail on BOTH rows.
   // Each nested exception releases only the contender's attempted lock.
   sql(`do $policy_fence$
   begin
     begin
       perform 1 from public.service_feature_flags where code='free_launch_mode' for update nowait;
       raise exception 'Free launch flag not fenced';
     exception when lock_not_available then null;
     end;
     begin
       perform 1 from public.service_launch_policies where code='free_open_launch' for update nowait;
       raise exception 'Free launch quota policy not fenced';
     exception when lock_not_available then null;
     end;
   end $policy_fence$;`);
 }finally{await policyReader.finish();}
 // Opposite ordering: a real policy writer has the quota row locked
 // first. The actual execution RPC must wait for that writer, then
 // reject using the newly committed limit rather than its old snapshot.
 const policyWriter=openPolicyFixtureSession();
 let writerFinished=false;
 let policyWaitExecution:Promise<unknown>|undefined;
 let policyWaitCalls=0;
 try{
   policyWriter.start(`update public.service_launch_policies set storage_bytes=${chargedAtBoundary} where code='free_open_launch';`);
   await observeSql(`select exists(select 1 from pg_stat_activity where application_name='${policyWriter.label}'
     and state='idle in transaction' and query like 'update public.service_launch_policies set storage_bytes=%');`,3000);
   expect(sql("select storage_bytes::text from public.service_launch_policies where code='free_open_launch';")).toBe(policySnapshot.storageBytes);
   const waitingPolicyCtx={...finalCtx,deps:{...finalCtx.deps,fetch:(async(input,init)=>{
     const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
     if(url.pathname.endsWith('/rpc/review_execute_archive_restore'))policyWaitCalls++;
     return localFetch(input,init);
   }) as typeof fetch}};
   policyWaitExecution=executeReviewArchiveRestore(waitingPolicyCtx,receiptJob,executionEvidence);
   void policyWaitExecution.catch(()=>undefined);
   await observeSql(`select exists(select 1 from pg_stat_activity waiting join pg_stat_activity holder
     on holder.pid=any(pg_blocking_pids(waiting.pid))
     where holder.application_name='${policyWriter.label}' and waiting.wait_event_type='Lock');`,2500);
   writerFinished=true;
   await policyWriter.finish(true);
   await expect(policyWaitExecution).rejects.toMatchObject({code:'quota_exceeded'});
   expect(policyWaitCalls).toBe(1);
   expect(sql(`select not exists(select 1 from public.workspaces where id='${committedHold.targetWorkspaceId}')
     and not exists(select 1 from public.storage_objects where workspace_id='${committedHold.targetWorkspaceId}')
     and not exists(select 1 from private.review_archive_restore_receipts where job_id='${committedJob.jobId}')
     and exists(select 1 from private.review_archive_restore_holds where id='${committedJob.jobId}' and released_at is null and cleanup_token is null);`)).toBe('t');
   expect(sql(`select used_bytes::text from public.storage_usage where billing_account_id='${targetBillingId}';`)).toBe(authorityUsedBefore);
   for(const key of expectedFinalKeys)expect(await bucket.head(key)).not.toBeNull();
 }finally{
   if(!writerFinished)await policyWriter.finish();
   // Drain the real RPC before restoring test policy even on assertion failure.
   if(policyWaitExecution)await policyWaitExecution.catch(()=>undefined);
   sql(`update public.service_launch_policies set storage_bytes=${policySnapshot.storageBytes} where code='free_open_launch';`);
 }
 expect(await readReviewArchiveRestoreReceipt(evidenceContext,receiptJob)).toBeNull();
 // The original prepared allocation remains unchanged. The existing
 // successful finalization below proves the test-only policies were restored.
 expect(finalExecutions).toBe(0);
 // Lose the response AFTER a real successful commit. No automatic write
 // retry. The next explicit invocation returns the existing receipt.
 const lostCtx={...finalCtx,deps:{...finalCtx.deps,fetch:(async(input,init)=>{
   const response=await finalCtx.deps.fetch(input,init);
   const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
   if(url.pathname.endsWith('/rpc/review_execute_archive_restore')){
     expect(response.status).toBe(200);await response.body?.cancel();throw new Error('Synthetic lost commit response');
   }
   return response;
 }) as typeof fetch}};
 const verificationBefore=finalVerifications,readsBefore=finalReads;
 await expect(finalize(lostCtx)).rejects.toMatchObject({code:'upstream_unavailable'});
 expect(finalVerifications-verificationBefore).toBe(2);
 expect(finalReads-readsBefore).toBe(executionEvidence.verifiedObjects.length);
 expect(finalExecutions).toBe(1);
 // Prove that the lost response above followed a real committed
 // transaction, independently of the next Worker receipt read.
 expect(sql(`select exists(select 1 from private.review_archive_restore_receipts where job_id='${committedJob.jobId}')
   and exists(select 1 from public.workspaces where id='${committedHold.targetWorkspaceId}')
   and (select count(*) from public.storage_objects where workspace_id='${committedHold.targetWorkspaceId}' and status='ready')=10;`)).toBe('t');
 const committedReceipt=await finalize(finalCtx,{...finalDeps,bucket:{get:(async()=>{throw new Error('Completed receipt must not read R2');}) as R2Bucket['get']}});
 expect(finalExecutions).toBe(1);
 expect(await executeReviewArchiveRestore(evidenceContext,receiptJob,executionEvidence)).toEqual(committedReceipt);

 expect(committedReceipt).toMatchObject({status:'complete',jobId:committedJob.jobId,
   workspaceId:committedHold.targetWorkspaceId,canRestore:false,relationCounts:{storage_objects:10,grades:2,submissions:2}});
 expect(JSON.parse(sql(`select ${committedCall};`))).toEqual(committedReceipt);
 expect(sql(`select count(*) from private.review_archive_restore_receipts where job_id='${committedJob.jobId}';`)).toBe('1');
 expect(sql(`select exists(select 1 from public.workspaces where id='${committedHold.targetWorkspaceId}')
   and (select count(*) from public.storage_objects where workspace_id='${committedHold.targetWorkspaceId}' and status='ready')=10
   and exists(select 1 from private.review_archive_restore_holds where id='${committedJob.jobId}' and released_at is not null and cleanup_token is null)
   and not exists(select 1 from public.enrollments where workspace_id='${committedHold.targetWorkspaceId}' and status='active')
   and not exists(select 1 from public.publication_status where workspace_id='${committedHold.targetWorkspaceId}' and (is_live or can_join));`)).toBe('t');
 const persistedHistory=JSON.parse(sql(`select history from private.review_archive_restore_receipts where job_id='${committedJob.jobId}';`)) as Row;
 expect(persistedHistory).toMatchObject({
   publications:committedTransfer.relations.history.publications,enrollments:committedTransfer.relations.history.enrollments,
   submissionOrderMap:committedTransfer.relations.history.submissionSourceOrder.map(sourceOrder=>({sourceOrder,restoredOrder:expect.any(String)})),
   gradeIdMap:committedTransfer.relations.history.gradeSourceId.map(sourceId=>({sourceId,restoredId:expect.any(String)})),
   publicationTimes:expect.arrayContaining([expect.objectContaining({sourceUpdatedAt:expect.any(String),restoredUpdatedAt:expect.any(String)})]),
 });
 // STEP 16-7: recapture persisted restored data through the real
 // server-side closure and integrity validators, not the original plan.
 const roundTripTarget=committedReceipt.workspaceId;
 const targetCapture=await rpc('review_capture_backup_closure_source',{...captureArgs,p_workspace_id:roundTripTarget});
 const targetBundle=await prepareReviewBackupIntegrityBundle(bucket,roundTripTarget,targetCapture);
 expect(targetBundle).toMatchObject({workspaceId:roundTripTarget,draftRevision:roundTripSourceBundle.draftRevision,canRestore:false});
 expect(targetBundle.summary).toMatchObject({
   objectCount:roundTripSourceBundle.summary.objectCount,
   dependencyCount:roundTripSourceBundle.summary.dependencyCount,
   recordCount:roundTripSourceBundle.summary.recordCount,
   studentManifestCount:roundTripSourceBundle.summary.studentManifestCount,
   publicationManifestCount:roundTripSourceBundle.summary.publicationManifestCount,
   workspaceVersionCount:roundTripSourceBundle.summary.workspaceVersionCount,
   gradingDetailCount:roundTripSourceBundle.summary.gradingDetailCount,
   physicalReadCount:10,
 });
 const roundTripTargetObjects=roundTripPlan.targetObjects!;
 expect(roundTripTargetObjects).toHaveLength(10);
 expect(targetBundle.objects.map(o=>o.key).sort()).toEqual(roundTripTargetObjects.map(o=>o.object_key).sort());
 for(const expected of roundTripTargetObjects){
   const actual=targetBundle.objects.find(o=>o.key===expected.object_key)!;
   expect(actual).toMatchObject({sha256:expected.sha256,sizeBytes:Number(expected.size_bytes)});
   expect(actual.bytes).toEqual(expected.bytes);
 }
 for(const mapping of roundTripPlan.plan.objects){
   const sourceObject=roundTripSourceBundle.objects.find(o=>o.key===mapping.sourceKey)!;
   const targetObject=targetBundle.objects.find(o=>o.key===mapping.targetKey)!;
   expect(targetObject.objectRequestId).toBe(mapping.targetObjectId);
   expect(targetObject.objectRequestId).not.toBe(sourceObject.objectRequestId);
   expect(targetObject.key).not.toBe(sourceObject.key);
   expect(sourceObject.sha256).toBe(mapping.sourceSha256);
   if(!mapping.requiresManifestRewrite)expect(targetObject.bytes).toEqual(sourceObject.bytes);
 }
 // Independently compare persisted typed rows against the transformed
 // archive plan. Scope every table to the restored workspace, including
 // tables without a workspace_id, and compare multisets, not only counts.
 const scopedRoundTripTables={
   workspaces:"id",lessons:"workspace_id",problems:"workspace_id",
   storage_objects:"workspace_id",storage_object_dependencies:"dependency",
   problem_project_nodes:"workspace_id",problem_tests:"workspace_id",
   workspace_libraries:"workspace_id",problem_libraries:"workspace_id",problem_private_materials:"workspace_id",
   publication_snapshots:"workspace_id",publication_snapshot_problems:"workspace_id",
   publications:"workspace_id",enrollments:"workspace_id",student_progress:"workspace_id",
   student_code_versions:"workspace_id",problem_attempts:"workspace_id",submissions:"workspace_id",
   grading_runs:"submission",grading_test_results:"grading_run",grades:"submission",
   student_feedback:"submission",resubmission_requests:"submission",problem_deadlines:"workspace_id",
   enrollment_problem_visibility:"workspace_id",classroom_announcements:"publication",workspace_versions:"workspace_id",
 } as const;
 function assertRoundTripRows(targetId:string,rows:typeof committedTransfer.relations.rows){
  expect(Object.keys(rows).sort()).toEqual(Object.keys(scopedRoundTripTables).sort());
  for(const [table,scope] of Object.entries(scopedRoundTripTables)){
    const planned=rows[table as keyof typeof scopedRoundTripTables];
    const predicate=scope==='dependency'
      ?`exists(select 1 from public.storage_objects o where o.object_key=t.parent_key and o.workspace_id='${targetId}')`
      :scope==='submission'
      ?`exists(select 1 from public.submissions s where s.id=t.submission_id and s.workspace_id='${targetId}')`
      :scope==='grading_run'
      ?`exists(select 1 from public.grading_runs g join public.submissions s on s.id=g.submission_id where g.id=t.grading_run_id and s.workspace_id='${targetId}')`
      :scope==='publication'
      ?`exists(select 1 from public.publications p where p.id=t.publication_id and p.workspace_id='${targetId}')`
      :`t.${scope}='${targetId}'`;
    expect(sql(`select count(*) from public.${table} t where ${predicate};`),table).toBe(String(planned.length));
    if(!planned.length)continue;
    // Publication updated_at is intentionally regenerated by its normal
    // guard; the original and actual timestamps are linked in the receipt.
    const fields=Object.keys(planned[0]!).filter(k=>!(table==='publications'&&k==='updated_at'));
    // PostgreSQL identifiers such as sha256 contain digits after the
    // first character. Retain the strict safe-identifier check.
    expect(fields.every(k=>/^[a-z_][a-z0-9_]*$/.test(k)),table+' projected column names').toBe(true);
    expect(sql(`select count(*) from information_schema.columns where table_schema='public'
      and table_name='${table}' and column_name in (${fields.map(k=>"'"+k+"'").join(',')});`),table+' projected columns exist').toBe(String(fields.length));
    const projection=`array[${fields.map(k=>"'"+k+"'").join(',')}]::text[]`;
    const expectedJson="'"+JSON.stringify(planned).replaceAll("'","''")+"'::jsonb";
    const selectProjection=(alias:string)=>`(select jsonb_object_agg(k,v) from jsonb_each(to_jsonb(${alias})) e(k,v) where k=any(${projection}))`;
    const result=sql(`with expected as (
        select ${selectProjection('r')} as row from jsonb_populate_recordset(null::public.${table},${expectedJson}) r
      ), actual as (
        select ${selectProjection('t')} as row from public.${table} t where ${predicate}
      )
      select not exists((select row from expected except all select row from actual)
        union all (select row from actual except all select row from expected));`);
    expect(result,table+' exact persisted fields').toBe('t');
  }
 }
 assertRoundTripRows(roundTripTarget,committedTransfer.relations.rows);
 expect(await rpc('review_capture_backup_closure_source',roundTripSourceArgs)).toEqual(roundTripSourceBefore);
 const sourceAfterBundle=await prepareReviewBackupIntegrityBundle(bucket,committedJob.sourceWorkspaceId,roundTripSourceBefore);
 expect(sourceAfterBundle.metadataSha256).toBe(roundTripSourceBundle.metadataSha256);
 for(const before of roundTripSourceBundle.objects){
   expect(sourceAfterBundle.objects.find(o=>o.key===before.key)?.bytes).toEqual(before.bytes);
 }

 sql(`begin;
 do $final_restore_replay$
 begin
   begin
     perform private.review_finalize_archive_restore(${committedArgs}${committedPlan}||' ',${committedObjects});
     raise exception 'Changed replay unexpectedly accepted';
   exception when raise_exception then
     if sqlerrm<>'Restore final authority conflict' then raise; end if;
   end;
   begin
     perform private.review_finalize_archive_restore('${owner.id}',gen_random_uuid(),'${environmentId}','${committedJob.jobId}','${committedTransfer.writeClaim.writeToken}',${committedPlan},${committedObjects});
     raise exception 'Revoked replay unexpectedly accepted';
   exception when raise_exception then
     if sqlerrm<>'Restore final authority denied' then raise; end if;
   end;
 end $final_restore_replay$;
 rollback;`);
 sql(`update private.review_archive_restore_holds set expires_at=clock_timestamp()-interval '1 second' where id='${committedJob.jobId}';`);
 expect(await compensateReviewRestoreObjects(evidenceContext,{environmentId,jobId:committedJob.jobId},bucket))
   .toEqual({status:'ineligible'});
 for(const row of committedTransfer.relations.rows.storage_objects)expect(await bucket.head(row.object_key)).not.toBeNull();
 expect(JSON.parse(sql(`select ${committedCall};`))).toEqual(committedReceipt);
 // Receipt lookup alone has no storage or keyring dependencies, and works
 // even when the prepared hold is expired. Do not return historical data.
 expect(await readReviewArchiveRestoreReceipt(evidenceContext,receiptJob)).toEqual(committedReceipt);
 expect(await rpc('review_read_archive_restore_receipt',receiptArgs)).toEqual(committedReceipt);
 for(const changed of [
   {p_environment_id:crypto.randomUUID()},{p_backup_id:crypto.randomUUID()},
   {p_source_workspace_id:ws.id},{p_billing_account_id:crypto.randomUUID()},
   {p_session_id:crypto.randomUUID()},{p_actor_id:teacher.id,p_session_id:teacher.sessionId},
   {p_actor_id:student.id,p_session_id:student.sessionId},
 ])expect(await rpc('review_read_archive_restore_receipt',{...receiptArgs,...changed})).toEqual({status:'denied'});
 expect(await readReviewArchiveRestoreReceipt(evidenceContext,{...receiptJob,jobId:crypto.randomUUID()})).toBeNull();
 await expect(readReviewArchiveRestoreReceipt(evidenceContext,{...receiptJob,backupId:crypto.randomUUID()}))
   .rejects.toMatchObject({code:'not_found'});
 // Observe missing/denied in disposable transactions without mutating the
 // persisted fixture for subsequent tests. The source archive is not read.
 const receiptCall=`api.review_read_archive_restore_receipt('${owner.id}','${owner.sessionId}','${environmentId}','${receiptJob.jobId}','${receiptJob.backupId}','${receiptJob.sourceWorkspaceId}','${targetBillingId}')`;
 sql(`begin;
 do $receipt_read_scope$
 begin
   update auth.sessions set not_after=now()-interval '1 second' where id='${owner.sessionId}';
   if (${receiptCall})->>'status' is distinct from 'denied' then raise exception 'Expired session receipt leak'; end if;
   update auth.sessions set not_after=null where id='${owner.sessionId}';
   update public.workspaces set deleted_at=now() where id='${committedHold.targetWorkspaceId}';
   if (${receiptCall})->>'status' is distinct from 'denied' then raise exception 'Deleted target receipt leak'; end if;
 end $receipt_read_scope$;
 rollback;`);
 expect(sql("select has_function_privilege('service_role','api.review_read_archive_restore_receipt(uuid,uuid,uuid,uuid,uuid,uuid,uuid)','EXECUTE') and not has_function_privilege('anon','api.review_read_archive_restore_receipt(uuid,uuid,uuid,uuid,uuid,uuid,uuid)','EXECUTE') and not has_function_privilege('authenticated','api.review_read_archive_restore_receipt(uuid,uuid,uuid,uuid,uuid,uuid,uuid)','EXECUTE');")).toBe('t');
 expect(sql(`select count(*) from private.review_archive_restore_receipts where job_id='${committedJob.jobId}';`)).toBe('1');

 // Full Worker orchestration, starting from a new job with no prepared
 // payload. The second invocation has no access to archive or target bytes.
 const orchestratedJob={...holdJob,jobId:crypto.randomUUID()};
 const orchestrationDeps={...storageDeps,waitUntil:finalDeps.waitUntil};
 const beforeOrchestration=finalExecutions;
 const freshStartGate=twoRequestGate();
 const freshTargets:string[]=[];
 const freshStartCtx={...finalCtx,deps:{...finalCtx.deps,fetch:(async(input,init)=>{
   const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
   if(url.pathname.endsWith('/rpc/review_reserve_archive_restore')&&typeof init?.body==='string'){
     const body=JSON.parse(init.body) as {p_plan:{workspaceId:string}|null};
     if(body.p_plan){freshTargets.push(body.p_plan.workspaceId);await freshStartGate.arrive();}
   }
   return finalCtx.deps.fetch(input,init);
 }) as typeof fetch}};
 const freshUsedBefore=BigInt(sql(`select used_bytes from public.storage_usage where billing_account_id='${targetBillingId}';`));
 const freshStarts=await Promise.allSettled([
   restoreReviewHistoricalArchive({...freshStartCtx,requestId:crypto.randomUUID()},orchestratedJob,orchestrationDeps),
   restoreReviewHistoricalArchive({...freshStartCtx,requestId:crypto.randomUUID()},orchestratedJob,orchestrationDeps),
 ]);
 expect(freshStartGate.arrivals).toBe(2);
 expect(new Set(freshTargets).size).toBe(2);
 const freshWinners=freshStarts.filter(result=>result.status==='fulfilled');
 const freshLosers=freshStarts.filter(result=>result.status==='rejected');
 expect(freshWinners).toHaveLength(1);
 expect(freshLosers).toHaveLength(1);
 expect(freshLosers[0]!.reason).toMatchObject({code:'state_conflict'});
 const orchestratedReceipt=freshWinners[0]!.value;
 expect(freshTargets).toContain(orchestratedReceipt.workspaceId);
 const rejectedFreshTarget=freshTargets.find(id=>id!==orchestratedReceipt.workspaceId)!;
 expect(sql(`select not exists(select 1 from public.workspaces where id='${rejectedFreshTarget}')
   and not exists(select 1 from public.storage_objects where workspace_id='${rejectedFreshTarget}')
   and (select count(*) from private.review_archive_restore_holds where id='${orchestratedJob.jobId}' and released_at is not null and cleanup_token is null)=1;`)).toBe('t');
 expect(BigInt(sql(`select used_bytes from public.storage_usage where billing_account_id='${targetBillingId}';`))-freshUsedBefore)
   .toBe(BigInt(sql(`select reserved_bytes from private.review_archive_restore_holds where id='${orchestratedJob.jobId}';`)));
 expect(orchestratedReceipt).toMatchObject({status:'complete',jobId:orchestratedJob.jobId,
   canRestore:false,relationCounts:{storage_objects:10,submissions:2,grades:2}});
 expect(finalExecutions-beforeOrchestration).toBe(1);
 const orchestratedKeys=JSON.parse(sql(`select to_json(object_keys) from private.review_archive_restore_holds where id='${orchestratedJob.jobId}';`)) as string[];
 expect(orchestratedKeys).toHaveLength(10);
 expect(new Set(orchestratedKeys).size).toBe(10);
 expect(sql(`select count(*) from public.storage_objects where workspace_id='${orchestratedReceipt.workspaceId}' and status='ready';`)).toBe('10');
 expect(sql(`select count(*) from private.review_archive_restore_receipts where job_id='${orchestratedJob.jobId}';`)).toBe('1');
 for(const key of orchestratedKeys)expect(await bucket.head(key)).not.toBeNull();
 const forbiddenStorage=async()=>{throw new Error('Receipt replay or denied request must not touch R2');};
 const noStorage={...orchestrationDeps,bucket:{get:forbiddenStorage,head:forbiddenStorage,put:forbiddenStorage}};
 expect(await restoreReviewHistoricalArchive(finalCtx,orchestratedJob,noStorage)).toEqual(orchestratedReceipt);
 expect(finalExecutions-beforeOrchestration).toBe(1);
 await expect(restoreReviewHistoricalArchive({...finalCtx,accessToken:wrongActorToken},orchestratedJob,noStorage))
   .rejects.toMatchObject({code:'unauthorized'});

 // Expiration AFTER final physical verification but BEFORE the real
 // execution RPC reaches the database. The Worker must not rely on its
 // earlier live reservation snapshot. No synthetic response or auto retry.
 const boundaryJob={...holdJob,jobId:crypto.randomUUID()};
 const boundaryHold=await reserveReviewRestoreObjects(evidenceContext,boundaryJob,storageDeps);
 await stageReviewRestoreObjects(evidenceContext,boundaryJob,storageDeps);
 const boundaryPrepared=await prepareReviewRestoreRegistryTransfer(evidenceContext,boundaryJob,storageDeps);
 const boundaryKeys=boundaryPrepared.relations.rows.storage_objects.map(row=>row.object_key);
 const boundaryScope={...boundaryJob,environmentId};
 const boundaryReadKeys:string[]=[];
 let boundaryCalls=0;
 const boundaryUsedBefore=sql(`select used_bytes::text from public.storage_usage where billing_account_id='${targetBillingId}';`);
 const boundaryCtx={...finalCtx,deps:{...finalCtx.deps,fetch:(async(input,init)=>{
   const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
   if(url.pathname.endsWith('/rpc/review_execute_archive_restore')){
     boundaryCalls++;
     expect(boundaryReadKeys.slice().sort()).toEqual(boundaryKeys.slice().sort());
     expect(sql(`select expires_at>clock_timestamp() and commit_prepared_at is not null and released_at is null
       from private.review_archive_restore_holds where id='${boundaryJob.jobId}';`)).toBe('t');
     sql(`update private.review_archive_restore_holds set expires_at=clock_timestamp()-interval '1 second' where id='${boundaryJob.jobId}';`);
   }
   return finalCtx.deps.fetch(input,init);
 }) as typeof fetch}};
 await expect(finalizePreparedReviewArchiveRestore(boundaryCtx,boundaryScope,boundaryPrepared,{
   waitUntil:finalDeps.waitUntil,bucket:{get:(async(key:string)=>{
     boundaryReadKeys.push(key);return bucket.get(key);
   }) as R2Bucket['get']},
 })).rejects.toMatchObject({code:'state_conflict'});
 expect(boundaryCalls).toBe(1);
 expect(await readReviewArchiveRestoreReceipt(finalCtx,boundaryScope)).toBeNull();
 expect(sql(`select not exists(select 1 from public.workspaces where id='${boundaryHold.targetWorkspaceId}')
   and not exists(select 1 from public.storage_objects where workspace_id='${boundaryHold.targetWorkspaceId}')
   and exists(select 1 from private.review_archive_restore_holds where id='${boundaryJob.jobId}'
     and released_at is null and cleanup_token is null and expires_at<=clock_timestamp());`)).toBe('t');
 for(const key of boundaryKeys)expect(await bucket.head(key)).not.toBeNull();
 await expect(resumePreparedReviewHistoricalArchive(finalCtx,boundaryJob,noStorage)).rejects.toMatchObject({code:'state_conflict'});
 // Repeat on the same untouched disposable fixture with a fresh test
 // deadline. No production expiry extension or restart of an expired hold.
 // Hold the real namespace advisory lock in an independent psql session.
 // Observe the actual PostgREST backend blocked on that lock while the
 // reservation is live, then let the database clock cross the deadline.
 const lockLabel='classtime-review-'+crypto.randomUUID();
 const locker=spawn('docker',['exec','-i',containers[0]!,'psql','-X','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1','-At'],{
   stdio:['pipe','ignore','pipe'],
 });
 locker.stderr.resume();
 locker.stdin.on('error',()=>undefined);
 const lockerClosed=new Promise<number|null>((resolve,reject)=>{
   locker.once('error',reject);locker.once('close',resolve);
 });
 void lockerClosed.catch(()=>undefined);
 async function observeSql(query:string,timeoutMs:number){
   const deadline=Date.now()+timeoutMs;
   do{
     const result=sql(query);
     if(result==='t')return;
     await new Promise(resolve=>setTimeout(resolve,40));
   }while(Date.now()<deadline);
   throw Error('Expected disposable PostgreSQL lock observation not reached');
 }
 const blockerQuery=`select exists(select 1 from pg_stat_activity a join pg_locks l on l.pid=a.pid
   where a.application_name='${lockLabel}' and l.locktype='advisory' and l.classid=0 and l.objid=260601 and l.objsubid=1 and l.granted);`;
 const waitingQuery=`select exists(select 1 from pg_locks waiting join pg_stat_activity holder
   on holder.pid=any(pg_blocking_pids(waiting.pid))
   where holder.application_name='${lockLabel}' and waiting.locktype='advisory'
     and waiting.classid=0 and waiting.objid=260601 and waiting.objsubid=1 and not waiting.granted);`;
 let observedLiveWait=false,observedExpiredWait=false,lockExecutionCalls=0;
 let lockExecution:Promise<unknown>|undefined;
 try{
   locker.stdin.write(`set application_name='${lockLabel}'; set idle_in_transaction_session_timeout='12s'; begin; select pg_advisory_xact_lock(260601::bigint);\n`);
   await observeSql(blockerQuery,3000);
   // Reset only this disposable fixture after the previous injected-expiry
   // assertion; the independent session does not hold any row lock.
   sql(`update private.review_archive_restore_holds set expires_at=clock_timestamp()+interval '3 seconds' where id='${boundaryJob.jobId}';`);
   const lockCtx={...finalCtx,deps:{...finalCtx.deps,fetch:(async(input,init)=>{
     const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
     if(url.pathname.endsWith('/rpc/review_execute_archive_restore'))lockExecutionCalls++;
     return finalCtx.deps.fetch(input,init);
   }) as typeof fetch}};
   lockExecution=executeReviewArchiveRestore(lockCtx,boundaryScope,{
     ...boundaryPrepared.writeClaim,planText:JSON.stringify(boundaryPrepared.relations),
     verifiedObjects:boundaryPrepared.relations.rows.storage_objects,
   });
   void lockExecution.catch(()=>undefined);
   await observeSql(waitingQuery,2000);
   expect(sql(`select expires_at>clock_timestamp() from private.review_archive_restore_holds where id='${boundaryJob.jobId}';`)).toBe('t');
   observedLiveWait=true;
   await observeSql(`select expires_at<=clock_timestamp() from private.review_archive_restore_holds where id='${boundaryJob.jobId}';`,4000);
   expect(sql(waitingQuery)).toBe('t');
   observedExpiredWait=true;
 }finally{
   locker.stdin.end('rollback;\n');
   // EOF/rollback releases the lock; the server-side idle timeout is a
   // second bound if the local child is interrupted.
   expect(await lockerClosed).toBe(0);
 }
 expect(observedLiveWait&&observedExpiredWait).toBe(true);
 expect(lockExecutionCalls).toBe(1);
 expect(lockExecution).toBeDefined();
 await expect(lockExecution!).rejects.toMatchObject({code:'state_conflict'});
 expect(await readReviewArchiveRestoreReceipt(finalCtx,boundaryScope)).toBeNull();
 expect(sql(`select not exists(select 1 from public.workspaces where id='${boundaryHold.targetWorkspaceId}')
   and not exists(select 1 from public.storage_objects where workspace_id='${boundaryHold.targetWorkspaceId}')
   and exists(select 1 from private.review_archive_restore_holds where id='${boundaryJob.jobId}' and released_at is null and cleanup_token is null);`)).toBe('t');
 for(const key of boundaryKeys)expect(await bucket.head(key)).not.toBeNull();
 expect(await compensateReviewRestoreObjects(evidenceContext,{environmentId,jobId:boundaryJob.jobId},bucket)).toEqual({status:'complete'});
 for(const key of boundaryKeys)expect(await bucket.head(key)).toBeNull();
 expect(sql(`select used_bytes::text from public.storage_usage where billing_account_id='${targetBillingId}';`)).toBe(boundaryUsedBefore);
 expect(sql(`select released_at is not null and cleanup_completed_at is not null
   from private.review_archive_restore_holds where id='${boundaryJob.jobId}';`)).toBe('t');

 // Two ordinary starts share a pre-existing, unclaimed allocation.
 // Both reach their first physical conditional PUT before either writes.
 // The SQL write permit is durable, and conditional create prevents overwrite.
 const sharedJob={...holdJob,jobId:crypto.randomUUID()};
 const sharedHold=await reserveReviewRestoreObjects(evidenceContext,sharedJob,storageDeps);
 const sharedUsedBefore=BigInt(sql(`select used_bytes from public.storage_usage where billing_account_id='${targetBillingId}';`));
 const sharedPutGate=twoRequestGate();
 const firstPutKeys:string[]=[];
 const sharedWrites:string[]=[];
 function sharedDeps(){
   let first=true;
   const wrappedPut=(async(key:string,value:Parameters<R2Bucket['put']>[1],options?:R2PutOptions)=>{
     if(first){
       first=false;firstPutKeys.push(key);await sharedPutGate.arrive();
     }
     const result=await bucket.put(key,value,options);
     if(result!==null)sharedWrites.push(key);
     return result;
   }) as R2Bucket['put'];
   return {...orchestrationDeps,bucket:{get:bucket.get.bind(bucket),head:bucket.head.bind(bucket),put:wrappedPut}};
 }
 const sharedResults=await Promise.allSettled([
   restoreReviewHistoricalArchive({...finalCtx,requestId:crypto.randomUUID()},sharedJob,sharedDeps()),
   restoreReviewHistoricalArchive({...finalCtx,requestId:crypto.randomUUID()},sharedJob,sharedDeps()),
 ]);
 expect(sharedPutGate.arrivals).toBe(2);
 expect(firstPutKeys).toHaveLength(2);
 expect(firstPutKeys[0]).toBe(firstPutKeys[1]);
 const sharedSuccess=sharedResults.filter(result=>result.status==='fulfilled');
 const sharedFailure=sharedResults.filter(result=>result.status==='rejected');
 expect(sharedSuccess.length).toBeGreaterThanOrEqual(1);
 for(const result of sharedFailure)expect(result.reason).toMatchObject({code:'state_conflict'});
 const sharedReceipt=sharedSuccess[0]!.value;
 for(const result of sharedSuccess)expect(result.value).toEqual(sharedReceipt);
 expect(sharedReceipt).toMatchObject({status:'complete',jobId:sharedJob.jobId,
   workspaceId:sharedHold.targetWorkspaceId,canRestore:false,relationCounts:{storage_objects:10,submissions:2,grades:2}});
 const sharedKeys=JSON.parse(sql(`select to_json(object_keys) from private.review_archive_restore_holds where id='${sharedJob.jobId}';`)) as string[];
 expect(sharedKeys).toHaveLength(10);
 expect(sharedWrites.slice().sort()).toEqual(sharedKeys.slice().sort());
 expect(sql(`select (select count(*) from private.review_archive_restore_receipts where job_id='${sharedJob.jobId}')=1
   and (select count(*) from private.review_archive_restore_put_attempts where job_id='${sharedJob.jobId}' and outcome='created')=10
   and exists(select 1 from private.review_archive_restore_put_attempts where job_id='${sharedJob.jobId}' and outcome='condition_failed')
   and not exists(select 1 from private.review_archive_restore_put_attempts where job_id='${sharedJob.jobId}' and settled_at is null)
   and (select count(*) from public.storage_objects where workspace_id='${sharedHold.targetWorkspaceId}' and status='ready')=10
   and exists(select 1 from private.review_archive_restore_holds where id='${sharedJob.jobId}' and released_at is not null and cleanup_token is null);`)).toBe('t');
 expect(BigInt(sql(`select used_bytes from public.storage_usage where billing_account_id='${targetBillingId}';`))-sharedUsedBefore)
   .toBe(BigInt(sharedHold.reservedBytes));
 expect(await restoreReviewHistoricalArchive(finalCtx,sharedJob,noStorage)).toEqual(sharedReceipt);
 for(const key of sharedKeys)expect(await bucket.head(key)).not.toBeNull();

 // An unclaimed hold can be resumed after a lost reservation response,
 // but a lost preparation response leaves a frozen hold, never an excuse
 // to stage again, replace the job or release capacity automatically.
 const interruptedJob={...holdJob,jobId:crypto.randomUUID()};
 // Force two independent candidate allocations to reach the actual write
 // RPC before either can reserve. No fake DB or sequential replay.
 function twoRequestGate(expected=2){
   let arrivals=0;
   let open!:()=>void,fail!:(error:Error)=>void;
   const ready=new Promise<void>((resolve,reject)=>{open=resolve;fail=reject;});
   let timeout:ReturnType<typeof setTimeout>|undefined;
   return {get arrivals(){return arrivals;},async arrive(){
     arrivals++;
     if(arrivals===1)timeout=setTimeout(()=>fail(new Error('Concurrent requests did not all reach RPC')),4000);
     if(arrivals===expected){clearTimeout(timeout);open();}
     else if(arrivals>expected)throw new Error('Unexpected extra concurrent write');
     // Intermediate arrivals must wait too (e.g. participant 2 of 3).
     await ready;
   }};
 }
 const reservationGate=twoRequestGate();
 const candidateTargets:string[]=[];
 const reservationRaceCtx={...finalCtx,deps:{...finalCtx.deps,fetch:(async(input,init)=>{
   const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
   if(url.pathname.endsWith('/rpc/review_reserve_archive_restore')&&typeof init?.body==='string'){
     const body=JSON.parse(init.body) as {p_plan:{workspaceId:string}|null};
     if(body.p_plan){candidateTargets.push(body.p_plan.workspaceId);await reservationGate.arrive();}
   }
   return finalCtx.deps.fetch(input,init);
 }) as typeof fetch}};
 const reservationRace=await Promise.allSettled([
   reserveReviewRestoreObjects(reservationRaceCtx,interruptedJob,storageDeps,()=>crypto.randomUUID()),
   reserveReviewRestoreObjects(reservationRaceCtx,interruptedJob,storageDeps,()=>crypto.randomUUID()),
 ]);
 expect(reservationGate.arrivals).toBe(2);
 expect(candidateTargets).toHaveLength(2);
 expect(new Set(candidateTargets).size).toBe(2);
 const winningReservations=reservationRace.filter(result=>result.status==='fulfilled');
 const losingReservations=reservationRace.filter(result=>result.status==='rejected');
 expect(winningReservations).toHaveLength(1);
 expect(losingReservations).toHaveLength(1);
 expect(losingReservations[0]!.reason).toMatchObject({code:'state_conflict'});
 const interruptedHold=winningReservations[0]!.value;
 expect(candidateTargets).toContain(interruptedHold.targetWorkspaceId);
 expect(sql(`select count(*) from private.review_archive_restore_holds where id='${interruptedJob.jobId}' and target_workspace_id='${interruptedHold.targetWorkspaceId}' and write_token is null and released_at is null;`)).toBe('1');
 const losingTarget=candidateTargets.find(id=>id!==interruptedHold.targetWorkspaceId)!;
 expect(sql(`select not exists(select 1 from public.workspaces where id in ('${losingTarget}','${interruptedHold.targetWorkspaceId}')) and not exists(select 1 from public.storage_objects where workspace_id in ('${losingTarget}','${interruptedHold.targetWorkspaceId}'));`)).toBe('t');
 const beforeInterrupted=finalExecutions;
 let preparationCalls=0;
 const lostPreparationCtx={...finalCtx,deps:{...finalCtx.deps,fetch:(async(input,init)=>{
   const response=await finalCtx.deps.fetch(input,init);
   const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
   if(url.pathname.endsWith('/rpc/review_prepare_archive_restore_commit')){
     preparationCalls++;expect(response.status).toBe(200);
     await response.body?.cancel();throw new Error('Synthetic lost preparation reply');
   }
   return response;
 }) as typeof fetch}};
 await expect(restoreReviewHistoricalArchive(lostPreparationCtx,interruptedJob,orchestrationDeps))
   .rejects.toMatchObject({code:'upstream_unavailable'});
 expect(preparationCalls).toBe(1);
 expect(finalExecutions).toBe(beforeInterrupted);
 expect(sql(`select exists(select 1 from private.review_archive_restore_holds where id='${interruptedJob.jobId}'
   and target_workspace_id='${interruptedHold.targetWorkspaceId}' and commit_prepared_at is not null
   and writes_frozen_at is not null and released_at is null and cleanup_token is null)
   and not exists(select 1 from public.workspaces where id='${interruptedHold.targetWorkspaceId}');`)).toBe('t');
 await expect(restoreReviewHistoricalArchive(finalCtx,interruptedJob,noStorage)).rejects.toMatchObject({code:'state_conflict'});
 expect(finalExecutions).toBe(beforeInterrupted);
 expect(await readReviewArchiveRestoreReceipt(finalCtx,{...interruptedJob,environmentId})).toBeNull();
 const interruptedKeys=JSON.parse(sql(`select to_json(object_keys) from private.review_archive_restore_holds where id='${interruptedJob.jobId}';`)) as string[];
 for(const key of interruptedKeys)expect(await bucket.head(key)).not.toBeNull();
 // Explicit restart can rebuild the prepared state without the previous
 // process's plan/claim response. The ordinary entry remains fail closed.
 const resumeArgs={p_actor_id:owner.id,p_session_id:owner.sessionId,p_environment_id:environmentId,
   p_job_id:interruptedJob.jobId,p_backup_id:interruptedJob.backupId,p_source_workspace_id:interruptedJob.sourceWorkspaceId,
   p_billing_account_id:targetBillingId};
 const frozenEvidence=await rpc('review_read_prepared_archive_restore',resumeArgs) as Row;
 expect(frozenEvidence).toMatchObject({status:'held',targetWorkspaceId:interruptedHold.targetWorkspaceId,
   writeToken:expect.stringMatching(uuid),objects:expect.any(Array)});
 for(const changed of [
   {p_environment_id:crypto.randomUUID()},{p_backup_id:crypto.randomUUID()},
   {p_source_workspace_id:ws.id},{p_billing_account_id:crypto.randomUUID()},
   {p_session_id:crypto.randomUUID()},{p_actor_id:teacher.id,p_session_id:teacher.sessionId},
   {p_job_id:crypto.randomUUID()},
 ])expect(await rpc('review_read_prepared_archive_restore',{...resumeArgs,...changed})).toEqual({status:'denied'});
 expect(await rpc('review_read_prepared_archive_restore',{...resumeArgs,p_job_id:committedJob.jobId})).toEqual({status:'conflict'});
 expect(sql("select has_function_privilege('service_role','api.review_read_prepared_archive_restore(uuid,uuid,uuid,uuid,uuid,uuid,uuid)','EXECUTE') and not has_function_privilege('anon','api.review_read_prepared_archive_restore(uuid,uuid,uuid,uuid,uuid,uuid,uuid)','EXECUTE') and not has_function_privilege('authenticated','api.review_read_prepared_archive_restore(uuid,uuid,uuid,uuid,uuid,uuid,uuid)','EXECUTE');")).toBe('t');
 const resumeCall=`api.review_read_prepared_archive_restore('${owner.id}','${owner.sessionId}','${environmentId}','${interruptedJob.jobId}','${interruptedJob.backupId}','${interruptedJob.sourceWorkspaceId}','${targetBillingId}')`;
 // Corrupt only the isolated SQL fixture temporarily; a pending attempt,
 // absent prepared transition, expiry or cleanup claim must fail closed.
 sql(`begin;
 do $prepared_recovery$
 declare old_expiry timestamptz; old_prepared timestamptz;
 begin
   select expires_at,commit_prepared_at into old_expiry,old_prepared from private.review_archive_restore_holds where id='${interruptedJob.jobId}';
   update private.review_archive_restore_holds set expires_at=now()-interval '1 second' where id='${interruptedJob.jobId}';
   if (${resumeCall})->>'status' is distinct from 'conflict' then raise exception 'Expired prepared recovery accepted'; end if;
   update private.review_archive_restore_holds set expires_at=old_expiry,commit_prepared_at=null where id='${interruptedJob.jobId}';
   if (${resumeCall})->>'status' is distinct from 'conflict' then raise exception 'Unprepared recovery accepted'; end if;
   update private.review_archive_restore_holds set commit_prepared_at=old_prepared,cleanup_token=gen_random_uuid(),cleanup_claimed_at=clock_timestamp() where id='${interruptedJob.jobId}';
   if (${resumeCall})->>'status' is distinct from 'conflict' then raise exception 'Cleanup claimed recovery accepted'; end if;
   update private.review_archive_restore_holds set cleanup_token=null,cleanup_claimed_at=null where id='${interruptedJob.jobId}';
   insert into private.review_archive_restore_put_attempts(id,job_id,session_id,object_key)
     select gen_random_uuid(),id,'${owner.sessionId}',object_keys[1] from private.review_archive_restore_holds where id='${interruptedJob.jobId}';
   if (${resumeCall})->>'status' is distinct from 'conflict' then raise exception 'Unsettled write recovery accepted'; end if;
 end $prepared_recovery$;
 rollback;`);
 let recoveryExecutions=0;
 const resumeCtx={...finalCtx,deps:{...finalCtx.deps,fetch:(async(input,init)=>{
   const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
   if(url.pathname.endsWith('/rpc/review_execute_archive_restore'))recoveryExecutions++;
   if(/\/rpc\/review_(reserve_archive_restore|claim_archive_restore_write|begin_archive_restore_put|settle_archive_restore_put|prepare_archive_restore_commit|claim_archive_restore_cleanup|finish_archive_restore_cleanup)$/.test(url.pathname))
     throw new Error('Prepared restart must not issue a new write permit, preparation or cleanup');
   return finalCtx.deps.fetch(input,init);
 }) as typeof fetch}};
 await expect(resumePreparedReviewHistoricalArchive({...resumeCtx,accessToken:wrongActorToken},interruptedJob,noStorage))
   .rejects.toMatchObject({code:'unauthorized'});
 const previousExpiry=sql(`select expires_at::text from private.review_archive_restore_holds where id='${interruptedJob.jobId}';`);
 sql(`update private.review_archive_restore_holds set expires_at=clock_timestamp()-interval '1 second' where id='${interruptedJob.jobId}';`);
 try{
   await expect(resumePreparedReviewHistoricalArchive(resumeCtx,interruptedJob,noStorage)).rejects.toMatchObject({code:'state_conflict'});
 }finally{sql(`update private.review_archive_restore_holds set expires_at='${previousExpiry}'::timestamptz where id='${interruptedJob.jobId}';`);}
 expect(recoveryExecutions).toBe(0);
 // STEP 16-8: inject tampering into the already frozen real job before
 // the existing successful explicit restart race. Never rewrite its hold
 // or physical objects to manufacture a passing test.
 const tamperScope={...interruptedJob,environmentId};
 const tamperState=()=>sql(`select jsonb_build_object(
   'hold',(select to_jsonb(h) from private.review_archive_restore_holds h where id='${interruptedJob.jobId}'),
   'attempts',(select jsonb_agg(to_jsonb(a) order by a.id) from private.review_archive_restore_put_attempts a where job_id='${interruptedJob.jobId}'),
   'receipts',(select count(*) from private.review_archive_restore_receipts where job_id='${interruptedJob.jobId}'),
   'workspaces',(select count(*) from public.workspaces),
   'registry',(select count(*) from public.storage_objects),
   'usage',(select to_jsonb(u) from public.storage_usage u where billing_account_id='${targetBillingId}'));`);
 const tamperBefore=tamperState();
 const tamperInventory=(await bucket.list()).objects.map(o=>o.key).sort();
 const tamperPhysical=new Map<string,{bytes:Uint8Array;metadata:unknown}>();
 for(const key of interruptedKeys){
   const object=await bucket.get(key);
   expect(object).not.toBeNull();
   tamperPhysical.set(key,{bytes:new Uint8Array(await object!.arrayBuffer()),metadata:object!.customMetadata});
 }
 const tamperKey=interruptedKeys[0]!;
 const tamperSourceObject=await bucket.get(tamperKey);
 expect(tamperSourceObject).not.toBeNull();
 const tamperBytes=tamperPhysical.get(tamperKey)!.bytes;
 const tamperCorrupt=tamperBytes.slice();
 expect(tamperCorrupt.byteLength).toBeGreaterThan(0);
 tamperCorrupt[0]=tamperCorrupt[0]!^1;
 const tamperLong=new Uint8Array(tamperBytes.byteLength+1);
 tamperLong.set(tamperBytes);
 const tamperMetadata=tamperSourceObject!.customMetadata;
 function tamperObject(bytes:Uint8Array,metadata=tamperMetadata,size=tamperBytes.byteLength){
   return {size,customMetadata:metadata,body:new Response(new Uint8Array(bytes)).body} as R2ObjectBody;
 }
 const physicalTampering=[
   {name:'missing target',get:()=>null},
   {name:'same-size target byte corruption',get:()=>tamperObject(tamperCorrupt)},
   {name:'wrong target declared size',get:()=>tamperObject(tamperBytes,tamperMetadata,tamperBytes.byteLength+1)},
   {name:'short target stream',get:()=>tamperObject(tamperBytes.slice(0,-1))},
   {name:'overlong target stream',get:()=>tamperObject(tamperLong)},
   {name:'foreign job ownership',get:()=>tamperObject(tamperBytes,{...tamperMetadata,restoreJobId:crypto.randomUUID()})},
   {name:'foreign write token',get:()=>tamperObject(tamperBytes,{...tamperMetadata,restoreWriteToken:crypto.randomUUID()})},
   {name:'missing ownership metadata',get:()=>tamperObject(tamperBytes,{})},
 ];
 async function assertTamperUnchanged(name:string){
   expect(tamperState(),name).toBe(tamperBefore);
   expect((await bucket.list()).objects.map(o=>o.key).sort(),name).toEqual(tamperInventory);
   expect(await readReviewArchiveRestoreReceipt(finalCtx,tamperScope),name).toBeNull();
   expect(sql(`select not exists(select 1 from public.workspaces where id='${interruptedHold.targetWorkspaceId}')
     and not exists(select 1 from public.storage_objects where workspace_id='${interruptedHold.targetWorkspaceId}');`),name).toBe('t');
 }
 // Exercise prepared restart, including its real held-plan reconstruction
 // and HEAD evidence. A matching HEAD must not substitute for GET bytes.
 for(const fault of physicalTampering){
   let damagedReads=0,executeCalls=0;
   const tamperCtx={...finalCtx,requestId:crypto.randomUUID(),deps:{...finalCtx.deps,
     fetch:(async(input,init)=>{
       const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
       if(url.pathname.endsWith('/rpc/review_execute_archive_restore'))executeCalls++;
       if(/\/rpc\/review_(reserve_archive_restore|claim_archive_restore_write|begin_archive_restore_put|settle_archive_restore_put|prepare_archive_restore_commit|claim_archive_restore_cleanup|finish_archive_restore_cleanup)$/.test(url.pathname))
         throw Error('Tampered restart must not acquire write or cleanup authority');
       return localFetch(input,init);
     }) as typeof fetch}};
   await expect(resumePreparedReviewHistoricalArchive(tamperCtx,interruptedJob,{
     keyring,waitUntil:finalDeps.waitUntil,bucket:{
       head:bucket.head.bind(bucket),
       get:(async(key:string)=>{
         if(key!==tamperKey)return bucket.get(key);
         damagedReads++;return fault.get();
       }) as R2Bucket['get'],
     },
   }),fault.name).rejects.toMatchObject({code:'state_conflict'});
   expect(damagedReads,fault.name).toBe(1);
   expect(executeCalls,fault.name).toBe(0);
   await assertTamperUnchanged(fault.name);
 }
 // All physical reads and identity checks are real here. Alter the
 // final execution body only, then send it to the real database RPC.
 // Even a mutually consistent forged plan/digest cannot change the hold.
 type TamperExecutionBody={p_plan_text:string;p_relation_sha256:string;p_verified_objects:Row[];
   p_write_token:string;p_archive_sha256:string;p_target_workspace_id:string};
 const changePlan=(body:TamperExecutionBody,recompute:boolean)=>{
   const plan=JSON.parse(body.p_plan_text) as {rows:{workspaces:Row[]}};
   plan.rows.workspaces[0]!.title='Synthetic tampered restore title';
   body.p_plan_text=JSON.stringify(plan);
   if(recompute)body.p_relation_sha256=createHash('sha256').update(body.p_plan_text).digest('hex');
 };
 const payloadTampering:{name:string;mutate:(body:TamperExecutionBody)=>void}[]=[
   {name:'changed relation plan',mutate:body=>changePlan(body,false)},
   {name:'changed relation plan and matching digest',mutate:body=>changePlan(body,true)},
   {name:'foreign target workspace',mutate:body=>{body.p_target_workspace_id=crypto.randomUUID();}},
   {name:'foreign write token',mutate:body=>{body.p_write_token=crypto.randomUUID();}},
   {name:'wrong archive digest',mutate:body=>{body.p_archive_sha256='0'.repeat(64);}},
   {name:'changed verified object digest',mutate:body=>{body.p_verified_objects[0]!.sha256='0'.repeat(64);}},
   {name:'changed verified object size',mutate:body=>{body.p_verified_objects[0]!.size_bytes=String(BigInt(String(body.p_verified_objects[0]!.size_bytes))+1n);}},
   {name:'changed verified object key',mutate:body=>{body.p_verified_objects[0]!.object_key=tamperKey+'/foreign';}},
   {name:'changed verified object billing',mutate:body=>{body.p_verified_objects[0]!.billing_account_id=crypto.randomUUID();}},
   {name:'omitted verified object',mutate:body=>{body.p_verified_objects.pop();}},
   {name:'duplicated verified object',mutate:body=>{body.p_verified_objects[1]=body.p_verified_objects[0]!;}},
   {name:'reordered verified objects',mutate:body=>{body.p_verified_objects.reverse();}},
 ];
 for(const fault of payloadTampering){
   let executeCalls=0;
   const targetReads=new Set<string>();
   const tamperCtx={...finalCtx,requestId:crypto.randomUUID(),deps:{...finalCtx.deps,
     fetch:(async(input,init)=>{
       const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
       if(!url.pathname.endsWith('/rpc/review_execute_archive_restore'))return localFetch(input,init);
       executeCalls++;
       expect([...targetReads].sort(),fault.name).toEqual(interruptedKeys.slice().sort());
       expect(typeof init?.body,fault.name).toBe('string');
       const body=JSON.parse(init!.body as string) as TamperExecutionBody;
       expect(body.p_verified_objects).toHaveLength(10);
       const original=JSON.stringify(body);
       fault.mutate(body);
       expect(JSON.stringify(body),fault.name).not.toBe(original);
       const response=await localFetch(input,{...init,body:JSON.stringify(body)});
       expect(response.ok,fault.name).toBe(true);
       expect(await response.clone().json(),fault.name).toEqual({status:'conflict'});
       return response;
     }) as typeof fetch}};
   await expect(resumePreparedReviewHistoricalArchive(tamperCtx,interruptedJob,{
     keyring,waitUntil:finalDeps.waitUntil,bucket:{
       head:bucket.head.bind(bucket),
       get:(async(key:string)=>{
         if(interruptedKeys.includes(key))targetReads.add(key);
         return bucket.get(key);
       }) as R2Bucket['get'],
     },
   }),fault.name).rejects.toMatchObject({code:'state_conflict'});
   expect(executeCalls,fault.name).toBe(1);
   await assertTamperUnchanged(fault.name);
 }
 for(const [key,expected] of tamperPhysical){
   const object=await bucket.get(key);
   expect(object).not.toBeNull();
   expect(object!.customMetadata).toEqual(expected.metadata);
   expect(new Uint8Array(await object!.arrayBuffer())).toEqual(expected.bytes);
 }
 // The unchanged fixture is used by the genuine concurrent restart below:
 // one receipt/charge proves the rejected mutations did not poison recovery.
 expect(await rpc('review_read_prepared_archive_restore',resumeArgs)).toEqual(frozenEvidence);
 expect(recoveryExecutions).toBe(0);

 // STEP 16-8: distinguish transport failure before a write from a
 // committed write whose response was lost. The existing genuine lost
 // commit case above covers the latter; this frozen job covers the former.
 // Read-only RPCs retry network/5xx once; an execution write never retries.
 type DbTransportFault={name:string;rpcName:string;mode:'network'|'timeout'|'503'|'invalid-json'|'statement-timeout';attempts:number;code:string};
 const dbTransportFaults:DbTransportFault[]=[
   {name:'receipt network unavailable',rpcName:'review_read_archive_restore_receipt',mode:'network',attempts:2,code:'upstream_unavailable'},
   {name:'receipt connection timeout',rpcName:'review_read_archive_restore_receipt',mode:'timeout',attempts:2,code:'upstream_timeout'},
   {name:'prepared evidence service unavailable',rpcName:'review_read_prepared_archive_restore',mode:'503',attempts:2,code:'upstream_unavailable'},
   {name:'catalog network unavailable',rpcName:'review_read_backup_archive_seal',mode:'network',attempts:2,code:'upstream_unavailable'},
   {name:'target evidence invalid JSON',rpcName:'review_restore_target_evidence',mode:'invalid-json',attempts:1,code:'upstream_unavailable'},
   {name:'execution connection unavailable',rpcName:'review_execute_archive_restore',mode:'network',attempts:1,code:'upstream_unavailable'},
   {name:'execution connection timeout',rpcName:'review_execute_archive_restore',mode:'timeout',attempts:1,code:'upstream_timeout'},
   {name:'execution service unavailable',rpcName:'review_execute_archive_restore',mode:'503',attempts:1,code:'upstream_unavailable'},
   {name:'execution statement-timeout response',rpcName:'review_execute_archive_restore',mode:'statement-timeout',attempts:1,code:'upstream_timeout'},
 ];
 function injectedDbFailure(mode:DbTransportFault['mode']):Response{
   if(mode==='network')throw new Error('Synthetic database connection failure');
   if(mode==='timeout'){const error=new Error('Synthetic database timeout');error.name='TimeoutError';throw error;}
   if(mode==='invalid-json')return new Response('{',{status:200,headers:{'Content-Type':'application/json'}});
   if(mode==='statement-timeout')return new Response(JSON.stringify({code:'57014',message:'Synthetic statement timeout'}),{status:500,headers:{'Content-Type':'application/json'}});
   return new Response('{}',{status:503,headers:{'Content-Type':'application/json'}});
 }
 for(const fault of dbTransportFaults){
   let attempts=0,executionAttempts=0,forwardedExecutions=0;
   const dbFaultCtx={...finalCtx,requestId:crypto.randomUUID(),deps:{...finalCtx.deps,
     fetch:(async(input,init)=>{
       const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
       const isExecute=url.pathname.endsWith('/rpc/review_execute_archive_restore');
       if(isExecute)executionAttempts++;
       if(url.pathname.endsWith('/rpc/'+fault.rpcName)){
         attempts++;
         return injectedDbFailure(fault.mode);
       }
       if(isExecute){forwardedExecutions++;throw Error('Unexpected execution after database fault');}
       if(/\/rpc\/review_(reserve_archive_restore|claim_archive_restore_write|begin_archive_restore_put|settle_archive_restore_put|prepare_archive_restore_commit|claim_archive_restore_cleanup|finish_archive_restore_cleanup)$/.test(url.pathname))
         throw Error('Database outage must not trigger a new write or cleanup');
       return localFetch(input,init);
     }) as typeof fetch}};
   await expect(resumePreparedReviewHistoricalArchive(dbFaultCtx,interruptedJob,{
     keyring,waitUntil:finalDeps.waitUntil,bucket:{get:bucket.get.bind(bucket),head:bucket.head.bind(bucket)},
   }),fault.name).rejects.toMatchObject({code:fault.code});
   expect(attempts,fault.name).toBe(fault.attempts);
   expect(executionAttempts,fault.name).toBe(fault.rpcName==='review_execute_archive_restore'?1:0);
   expect(forwardedExecutions,fault.name).toBe(0);
   await assertTamperUnchanged(fault.name);
 }
 expect(await rpc('review_read_prepared_archive_restore',resumeArgs)).toEqual(frozenEvidence);
 expect(recoveryExecutions).toBe(0);

 // Two independent restarts must both pass the prepared/receipt and
 // physical verification gates before either sends its real commit RPC.
 // The DB serializes the finalizers; the second gets the same receipt.
 // A third concurrent request tries cleanup on the same still-live hold.
 const commitGate=twoRequestGate(3);
 const commitBodies:string[]=[];
 const raceCtx={...resumeCtx,deps:{...resumeCtx.deps,fetch:(async(input,init)=>{
   const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
   if(url.pathname.endsWith('/rpc/review_execute_archive_restore')){
     if(typeof init?.body!=='string')throw Error('Expected exact restore payload');
     commitBodies.push(init.body);await commitGate.arrive();
   }
   return resumeCtx.deps.fetch(input,init);
 }) as typeof fetch}};
 // Deliberately provide no R2 put binding at all.
 const restartDeps={keyring:storageDeps.keyring,bucket:{get:bucket.get.bind(bucket),head:bucket.head.bind(bucket)},waitUntil:finalDeps.waitUntil};
 const usedBeforeRace=BigInt(sql(`select used_bytes from public.storage_usage where billing_account_id='${targetBillingId}';`));
 const liveCleanupScope={environmentId,jobId:interruptedJob.jobId};
 let liveCleanupClaims=0;
 const liveCleanupCtx={...finalCtx,deps:{...finalCtx.deps,fetch:(async(input,init)=>{
   const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
   if(url.pathname.endsWith('/rpc/review_claim_archive_restore_cleanup')){
     liveCleanupClaims++;await commitGate.arrive();
   }
   return finalCtx.deps.fetch(input,init);
 }) as typeof fetch}};
 const forbiddenCleanupStorage={
   get:async()=>{throw Error('Live cleanup must not read');},
   head:async()=>{throw Error('Live cleanup must not inspect');},
   delete:async()=>{throw Error('Live cleanup must not delete');},
 };
 const [resumed,racedReceipt,liveCleanup]=await Promise.all([
   resumePreparedReviewHistoricalArchive({...raceCtx,requestId:crypto.randomUUID()},interruptedJob,restartDeps),
   resumePreparedReviewHistoricalArchive({...raceCtx,requestId:crypto.randomUUID()},interruptedJob,restartDeps),
   compensateReviewRestoreObjects(liveCleanupCtx,liveCleanupScope,forbiddenCleanupStorage),
 ]);
 expect(commitGate.arrivals).toBe(3);
 expect(liveCleanupClaims).toBe(1);
 expect(liveCleanup).toEqual({status:'ineligible'});
 expect(commitBodies).toHaveLength(2);
 expect(commitBodies[0]).toBe(commitBodies[1]);
 expect(resumed).toEqual(racedReceipt);
 expect(resumed).toMatchObject({status:'complete',jobId:interruptedJob.jobId,
   workspaceId:interruptedHold.targetWorkspaceId,canRestore:false,relationCounts:{storage_objects:10,submissions:2,grades:2}});
 expect(recoveryExecutions).toBe(2);
 expect(await resumePreparedReviewHistoricalArchive(resumeCtx,interruptedJob,noStorage)).toEqual(resumed);
 expect(recoveryExecutions).toBe(2);
 expect(BigInt(sql(`select used_bytes from public.storage_usage where billing_account_id='${targetBillingId}';`))-usedBeforeRace)
   .toBe(BigInt(interruptedHold.reservedBytes));
 expect(sql(`select (select count(*) from public.workspaces where id='${resumed.workspaceId}')=1
   and (select count(*) from public.submissions where workspace_id='${resumed.workspaceId}')=2
   and (select count(*) from public.grades g join public.submissions s on s.id=g.submission_id where s.workspace_id='${resumed.workspaceId}')=2
   and exists(select 1 from private.review_archive_restore_holds where id='${interruptedJob.jobId}' and released_at is not null and cleanup_token is null)
   and not exists(select 1 from public.workspaces where id='${losingTarget}');`)).toBe('t');
 expect(sql(`select count(*) from private.review_archive_restore_receipts where job_id='${interruptedJob.jobId}';`)).toBe('1');
 expect(sql(`select count(*) from public.storage_objects where workspace_id='${resumed.workspaceId}' and status='ready';`)).toBe('10');
 for(const key of interruptedKeys)expect(await bucket.head(key)).not.toBeNull();
 // A transient receipt read failure can be retried, but the completed
 // result must never fall back to staging or executing a second write.
 const afterTransportCommit=tamperState();
 for(const mode of ['network','503'] as const){
   let readAttempts=0,otherRestoreCalls=0;
   const receiptRetryCtx={...finalCtx,requestId:crypto.randomUUID(),deps:{...finalCtx.deps,
     fetch:(async(input,init)=>{
       const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
       if(url.pathname.endsWith('/rpc/review_read_archive_restore_receipt')){
         if(++readAttempts===1)return injectedDbFailure(mode);
       }else if(url.pathname.includes('/rpc/review_')){
         otherRestoreCalls++;
         throw Error('Completed receipt retry must not execute another restore RPC');
       }
       return localFetch(input,init);
     }) as typeof fetch}};
   expect(await restoreReviewHistoricalArchive(receiptRetryCtx,interruptedJob,noStorage)).toEqual(resumed);
   expect(readAttempts).toBe(2);
   expect(otherRestoreCalls).toBe(0);
   expect(tamperState()).toBe(afterTransportCommit);
 }
 expect((await bucket.list()).objects.map(o=>o.key).sort()).toEqual(tamperInventory);
 for(const [key,expected] of tamperPhysical){
   const object=await bucket.get(key);
   expect(object).not.toBeNull();
   expect(object!.customMetadata).toEqual(expected.metadata);
   expect(new Uint8Array(await object!.arrayBuffer())).toEqual(expected.bytes);
 }
 // Even after the committed reservation's old deadline passes, cleanup
 // cannot touch the now-registered objects or alter the receipt.
 sql(`update private.review_archive_restore_holds set expires_at=clock_timestamp()-interval '1 second' where id='${interruptedJob.jobId}';`);
 expect(await compensateReviewRestoreObjects(finalCtx,liveCleanupScope,forbiddenCleanupStorage)).toEqual({status:'ineligible'});
 expect(await resumePreparedReviewHistoricalArchive(resumeCtx,interruptedJob,noStorage)).toEqual(resumed);
 for(const key of interruptedKeys)expect(await bucket.head(key)).not.toBeNull();

 // STEP 16-7: use the actual backup writer on the committed first
 // generation. Then restore solely from that new sealed archive, never
 // from the initial archive or in-memory original source fixture.
 const generationTwoBackup={workspaceId:roundTripTarget,jobId:crypto.randomUUID()};
 const generationTwoUsedBefore=BigInt(sql(`select used_bytes from public.storage_usage where billing_account_id='${targetBillingId}';`));
 const firstGenerationBefore=await rpc('review_capture_backup_closure_source',{...captureArgs,p_workspace_id:roundTripTarget});
 expect(firstGenerationBefore).toEqual(targetCapture);
 expect(await storeReviewBackupArchive(evidenceContext,generationTwoBackup,storageDeps))
   .toEqual({backupId:generationTwoBackup.jobId,canRestore:false});
 expect(await storeReviewBackupArchive(evidenceContext,generationTwoBackup,storageDeps))
   .toEqual({backupId:generationTwoBackup.jobId,canRestore:false});
 const secondSeal=JSON.parse(sql(`select json_build_object('key',b.object_key,'storedBytes',s.stored_bytes::text,
   'storedSha256',s.stored_sha256,'archiveSha256',s.archive_internal_sha256,'metadataSha256',s.metadata_sha256,
   'keyVersion',s.key_version)
   from public.workspace_backups b join private.review_backup_archive_seals s on s.backup_id=b.id
   where b.id='${generationTwoBackup.jobId}' and b.workspace_id='${roundTripTarget}' and s.environment_id='${environmentId}';`)) as {
     key:string;storedBytes:string;storedSha256:string;archiveSha256:string;metadataSha256:string;keyVersion:number
   };
 const secondBackupKey=secondSeal.key;
 const secondCipher=await bucket.get(secondBackupKey);
 expect(secondCipher).not.toBeNull();
 const secondCipherBytes=new Uint8Array(await secondCipher!.arrayBuffer());
 expect(String(secondCipherBytes.byteLength)).toBe(secondSeal.storedBytes);
 expect(createHash('sha256').update(secondCipherBytes).digest('hex')).toBe(secondSeal.storedSha256);
 const secondPlain=await decryptReviewBackupArchive(secondCipherBytes,{
   backupId:generationTwoBackup.jobId,sourceWorkspaceId:roundTripTarget,ownerId:owner.id,billingAccountId:targetBillingId,
 },keyring,secondSeal.keyVersion);
 const secondArchive=await verifyReviewBackupArchive(secondPlain,roundTripTarget,secondSeal.archiveSha256);
 expect(secondArchive.metadataSha256).toBe(secondSeal.metadataSha256);
 expect(secondArchive.source).toEqual(firstGenerationBefore);
 for(const object of targetBundle.objects){
   const archived=await secondArchive.bucket.get(object.key);
   expect(archived).not.toBeNull();
   // Archive-backed R2 interface exposes a body stream, not an actual R2
   // arrayBuffer method. Read and compare the bytes independently.
   expect(new Uint8Array(await new Response(archived!.body).arrayBuffer())).toEqual(object.bytes);
 }
 const generationTwoJob={jobId:crypto.randomUUID(),backupId:generationTwoBackup.jobId,
   sourceWorkspaceId:roundTripTarget,targetBillingAccountId:targetBillingId};
 const generationTwoHold=await reserveReviewRestoreObjects(evidenceContext,generationTwoJob,storageDeps);
 const generationTwoPlan=await prepareHeldReviewRestoreObjects(evidenceContext,generationTwoJob,storageDeps);
 expect(generationTwoPlan.plan.sourceWorkspaceId).toBe(roundTripTarget);
 expect(generationTwoPlan.plan.targetWorkspaceId).toBe(generationTwoHold.targetWorkspaceId);
 expect(generationTwoPlan.plan.ids).toHaveLength(roundTripPlan.plan.ids.length);
 const firstGenerationIds=new Set(roundTripPlan.plan.ids.map(row=>row.targetId));
 const originalIds=new Set(roundTripPlan.plan.ids.map(row=>row.sourceId));
 for(const mapping of generationTwoPlan.plan.ids){
   expect(firstGenerationIds.has(mapping.sourceId)).toBe(true);
   expect(firstGenerationIds.has(mapping.targetId)).toBe(false);
   expect(originalIds.has(mapping.targetId)).toBe(false);
 }
 expect(new Set(generationTwoPlan.plan.ids.map(row=>row.targetId)).size).toBe(generationTwoPlan.plan.ids.length);
 const generationTwoReceipt=await restoreReviewHistoricalArchive(finalCtx,generationTwoJob,orchestrationDeps);
 expect(generationTwoReceipt).toMatchObject({status:'complete',jobId:generationTwoJob.jobId,
   workspaceId:generationTwoHold.targetWorkspaceId,canRestore:false,relationCounts:committedReceipt.relationCounts});
 expect(await restoreReviewHistoricalArchive(finalCtx,generationTwoJob,noStorage)).toEqual(generationTwoReceipt);
 const secondGenerationCapture=await rpc('review_capture_backup_closure_source',{...captureArgs,p_workspace_id:generationTwoReceipt.workspaceId});
 const secondGenerationBundle=await prepareReviewBackupIntegrityBundle(bucket,generationTwoReceipt.workspaceId,secondGenerationCapture);
 expect(secondGenerationBundle.draftRevision).toBe(targetBundle.draftRevision);
 const {metadataSizeBytes:ignoredFirstMetadata,...firstSummary}=targetBundle.summary;
 const {metadataSizeBytes:ignoredSecondMetadata,...secondSummary}=secondGenerationBundle.summary;
 // All count fields must match. The actual size of rewritten manifests
 // may differ as regenerated numeric identities gain digits.
 const {totalBytes:ignoredFirstBytes,...firstCounts}=firstSummary;
 const {totalBytes:ignoredSecondBytes,...secondCounts}=secondSummary;
 expect(secondCounts).toEqual(firstCounts);
 const secondGenerationKeys=secondGenerationBundle.objects.map(o=>o.key);
 expect(secondGenerationKeys).toHaveLength(10);
 expect(secondGenerationKeys.slice().sort()).toEqual(generationTwoPlan.targetObjects!.map(o=>o.object_key).sort());
 for(const expected of generationTwoPlan.targetObjects!){
   const actual=secondGenerationBundle.objects.find(o=>o.key===expected.object_key)!;
   expect(actual).toMatchObject({objectRequestId:expected.request_id,sha256:expected.sha256,sizeBytes:Number(expected.size_bytes)});
   expect(actual.bytes).toEqual(expected.bytes);
 }
 for(const mapping of generationTwoPlan.plan.objects){
   const prior=targetBundle.objects.find(o=>o.key===mapping.sourceKey)!;
   const actual=secondGenerationBundle.objects.find(o=>o.key===mapping.targetKey)!;
   expect(actual.key).not.toBe(prior.key);
   expect(actual.objectRequestId).not.toBe(prior.objectRequestId);
   if(!mapping.requiresManifestRewrite)expect(actual.bytes).toEqual(prior.bytes);
 }
 assertRoundTripRows(generationTwoReceipt.workspaceId,generationTwoPlan.relations!.rows);
 expect(sql(`select not exists(select 1 from public.enrollments where workspace_id='${generationTwoReceipt.workspaceId}' and (status='active' or approved_at is not null))
   and not exists(select 1 from public.publications where workspace_id='${generationTwoReceipt.workspaceId}' and (status<>'offline' or join_enabled or not approval_required))
   and not exists(select 1 from public.join_codes j join public.publications p on p.id=j.publication_id where p.workspace_id='${generationTwoReceipt.workspaceId}')
   and (select count(*) from private.review_archive_restore_receipts where job_id='${generationTwoJob.jobId}')=1;`)).toBe('t');
 expect(BigInt(sql(`select used_bytes from public.storage_usage where billing_account_id='${targetBillingId}';`))-generationTwoUsedBefore)
   .toBe(BigInt(secondSeal.storedBytes)+BigInt(generationTwoHold.reservedBytes));
 expect(await rpc('review_capture_backup_closure_source',{...captureArgs,p_workspace_id:roundTripTarget})).toEqual(firstGenerationBefore);
 expect(await rpc('review_capture_backup_closure_source',roundTripSourceArgs)).toEqual(roundTripSourceBefore);
 for(const prior of [...roundTripSourceBundle.objects,...targetBundle.objects]){
   const object=await bucket.get(prior.key);
   expect(object).not.toBeNull();
   expect(new Uint8Array(await object!.arrayBuffer())).toEqual(prior.bytes);
 }

 // STEP 16-7: exercise the existing HTTP read paths in the isolated
 // review app using real Auth accounts. Pending historical enrollment
 // preserves the student's own submission history, not live lesson access.
 const sourceGradebook=await (await request(owner,'/v1/workspaces/'+otherId+'/gradebook',200)).json() as {data:{students:Row[];problemStats:Row[]}};
 const accessUsedBefore=sql(`select used_bytes::text from public.storage_usage where billing_account_id='${targetBillingId}';`);
 const accessInventoryBefore=(await bucket.list()).objects.map(o=>o.key).sort();
 function mappedRoundTripId(plan:typeof roundTripPlan.plan,kind:typeof roundTripPlan.plan.ids[number]['kind'],sourceId:string){
   const found=plan.ids.find(row=>row.kind===kind&&row.sourceId===sourceId);
   expect(found,kind+' '+sourceId).toBeDefined();
   return found!.targetId;
 }
 for(const generation of [
   {workspaceId:roundTripTarget,bundle:targetBundle,plans:[roundTripPlan.plan],capture:targetCapture},
   {workspaceId:generationTwoReceipt.workspaceId,bundle:secondGenerationBundle,plans:[roundTripPlan.plan,generationTwoPlan.plan],capture:secondGenerationCapture},
 ]){
   const mapped=(kind:typeof roundTripPlan.plan.ids[number]['kind'],sourceId:string)=>
     generation.plans.reduce((id,plan)=>mappedRoundTripId(plan,kind,id),sourceId);
   const restoredProblem=mapped('problem',pinProblem),restoredSnapshot=mapped('snapshot',pinSnapshot);
   const restoredEnrollment=mapped('enrollment',pinEnrollment);
   const restoredSubmissions=pinSubmissions.map(s=>mapped('submission',s.id));
   const restoredGraded=restoredSubmissions[1]!;
   const restoredRun=mapped('gradingRun',pinRun);
   const course='/v1/workspaces/'+generation.workspaceId;
   const studentCourse='/v1/enrollments/'+restoredEnrollment;
   const detailPath=course+'/submissions/'+restoredGraded;
   const studentDetailPath=studentCourse+'/submissions/'+restoredGraded;
   const ownerCourse=await (await request(owner,course,200)).json();
   expect(ownerCourse).toMatchObject({data:{id:generation.workspaceId,draftRevision:Number(generation.bundle.draftRevision)}});
   const ownerDraft=await (await request(owner,course+'/draft',200)).json();
   expect(ownerDraft).toMatchObject({data:{workspace:{id:generation.workspaceId},problems:expect.arrayContaining([
     expect.objectContaining({id:restoredProblem,points:20})
   ])}});
   const gradebook=await (await request(owner,course+'/gradebook',200)).json() as {data:{workspaceId:string;students:Row[];problemStats:Row[]}};
   expect(gradebook.data.workspaceId).toBe(generation.workspaceId);
   // Compare the visible gradebook summaries against the actual source API,
   // with only course-local IDs changed. No assumptions about hidden cells.
   const mapGradebook=(value:unknown):unknown=>{
     if(Array.isArray(value))return value.map(mapGradebook);
     if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([key,v])=>{
       const kinds={enrollmentId:'enrollment',problemId:'problem',snapshotId:'snapshot',latestSubmissionId:'submission'} as const;
       const kind=kinds[key as keyof typeof kinds];
       return [key,kind&&typeof v==='string'?mapped(kind,v):mapGradebook(v)];
     }));
     return value;
   };
   expect(gradebook.data.students).toEqual(expect.arrayContaining(mapGradebook(sourceGradebook.data.students) as Row[]));
   expect(gradebook.data.students).toHaveLength(sourceGradebook.data.students.length);
   expect(gradebook.data.problemStats).toEqual(expect.arrayContaining(mapGradebook(sourceGradebook.data.problemStats) as Row[]));
   expect(gradebook.data.problemStats).toHaveLength(sourceGradebook.data.problemStats.length);
   const ownerDetail=await (await request(owner,detailPath,200)).json();
   expect(ownerDetail).toMatchObject({data:{
     id:restoredGraded,workspaceId:generation.workspaceId,enrollmentId:restoredEnrollment,studentId:student.id,
     problemId:restoredProblem,snapshotId:restoredSnapshot,gradingVersion:1,maxPoints:10,
     gradeRevision:expect.stringMatching(/^[1-9][0-9]*$/),
     gradeCellOfficial:{submissionId:restoredGraded,score:8,maxPoints:10,passed:true},
     officialGrade:{score:8,maxPoints:10,source:'manual'},
     gradingRuns:[{id:restoredRun,submissionId:restoredGraded,score:9,tests:[{testRef:'hidden-fixture',visibility:'hidden'}]}],
     grades:expect.arrayContaining([expect.objectContaining({score:9}),expect.objectContaining({score:8})]),
     feedback:[{id:mapped('feedback',pinFeedback),submissionId:restoredGraded,body:'Synthetic line feedback'}],
     resubmissionRequests:expect.arrayContaining([expect.objectContaining({id:mapped('resubmission',pinOpenRequest),message:'Synthetic open request'})]),
   }});
   const history=await (await request(student,studentCourse+'/submissions',200)).json() as {data:{id:string}[]};
   expect(history.data.map(row=>row.id).sort()).toEqual(restoredSubmissions.slice().sort());
   const studentDetail=await (await request(student,studentDetailPath,200)).json();
   expect(studentDetail).toMatchObject({data:{id:restoredGraded,workspaceId:generation.workspaceId,
     enrollmentId:restoredEnrollment,problemId:restoredProblem,snapshotId:restoredSnapshot,
     officialGrade:{score:8,maxPoints:10,source:'manual'},publicTests:[],
     feedback:[{id:mapped('feedback',pinFeedback),body:'Synthetic line feedback'}]}});
   expect(JSON.stringify(studentDetail)).not.toContain('hidden-fixture');
   expect(JSON.stringify(studentDetail)).not.toContain('detailsObjectId');
   expect(JSON.stringify(studentDetail)).not.toContain('gradingRuns');
   await request(student,studentCourse+'/lesson',403);
   await request(student,studentCourse+'/lesson',403,'GET',undefined,{'If-None-Match':'*'});
   // Staff without an invitation cannot access either restored generation;
   // the student's own history is not authority to use staff endpoints.
   for(const actor of [teacher,student]){
     for(const url of [course,course+'/draft',course+'/gradebook',course+'/submissions',detailPath,detailPath+'/manifest',course+'/backups'])
       await request(actor,url,404);
   }
   await request(teacher,studentDetailPath,404);
   await request(student,studentCourse+'/submissions/'+pinGradedSubmission,404);
   await request(owner,course+'/submissions/'+pinGradedSubmission,404);
   await request(owner,'/v1/workspaces/'+otherId+'/submissions/'+restoredGraded,404);
   const privateObjects=generation.bundle.objects.filter(o=>['private_material','test','grading','publication_private'].includes(o.purpose));
   expect(privateObjects.map(o=>o.purpose).sort()).toEqual(['grading','private_material','publication_private','test']);
   for(const object of privateObjects){
     const url='/v1/storage/objects/'+uuidToOpaqueId(object.objectRequestId);
     const download=await request(owner,url,200);
     expect(download.headers.get('Cache-Control')).toBe('private, no-store');
     expect(new Uint8Array(await download.arrayBuffer())).toEqual(object.bytes);
     const conditional={'If-None-Match':'"'+object.sha256+'"'};
     await request(owner,url,304,'GET',undefined,conditional);
     for(const actor of [teacher,student]){
       await request(actor,url,404);
       await request(actor,url,404,'GET',undefined,conditional);
     }
   }
   expect(await rpc('review_capture_backup_closure_source',{...captureArgs,p_workspace_id:generation.workspaceId})).toEqual(generation.capture);
 }
 expect(sql(`select used_bytes::text from public.storage_usage where billing_account_id='${targetBillingId}';`)).toBe(accessUsedBefore);
 expect((await bucket.list()).objects.map(o=>o.key).sort()).toEqual(accessInventoryBefore);
 expect(await rpc('review_capture_backup_closure_source',roundTripSourceArgs)).toEqual(roundTripSourceBefore);

 // STEP 16-7: mutate only the second-generation workspace through the
 // existing reviewed HTTP routes, using its actual current revisions.
 const writeTarget=generationTwoReceipt.workspaceId;
 const writeCourse='/v1/workspaces/'+writeTarget;
 const writeMapped=(kind:typeof roundTripPlan.plan.ids[number]['kind'],id:string)=>
   mappedRoundTripId(generationTwoPlan.plan,kind,mappedRoundTripId(roundTripPlan.plan,kind,id));
 const writeLesson=writeMapped('lesson',pinLesson);
 const writeProblem=writeMapped('problem',pinProblem);
 const writeSnapshot=writeMapped('snapshot',pinSnapshot);
 const writeSubmission=writeMapped('submission',pinGradedSubmission);
 const writeEnrollment=writeMapped('enrollment',pinEnrollment);
 const writeDetail=writeCourse+'/submissions/'+writeSubmission;
 const writeStudentDetail='/v1/enrollments/'+writeEnrollment+'/submissions/'+writeSubmission;
 const writeDraftBefore=await (await request(owner,writeCourse+'/draft',200)).json() as {data:{workspace:{draftRevision:number};lessons:Row[];problems:Row[]}};
 const writeRevision=writeDraftBefore.data.workspace.draftRevision;
 const editTitle='Synthetic second generation edited lesson';
 const restoredEdit={changes:[{op:'upsert',entity:'lesson',id:writeLesson,fields:{title:editTitle}}]};
 const editHeaders={'If-Match':'"'+writeRevision+'"','Idempotency-Key':crypto.randomUUID()};
 const gradeBefore=await (await request(owner,writeDetail,200)).json() as {data:{gradeRevision:string}};
 const gradeRowsBefore=JSON.parse(sql(`select coalesce(jsonb_agg(to_jsonb(g) order by id),'[]'::jsonb) from public.grades g where submission_id='${writeSubmission}';`)) as Row[];
 expect(gradeRowsBefore).toHaveLength(2);
 const newGradeBody={score:7,passed:true,reason:'Synthetic second generation grade adjustment',expectedRevision:gradeBefore.data.gradeRevision};
 const newGradeKey={'Idempotency-Key':crypto.randomUUID()};
 const historyBefore=sql(`select coalesce(jsonb_agg(to_jsonb(t) order by t.problem_id),'[]'::jsonb)
   from public.publication_snapshot_problems t where snapshot_id='${writeSnapshot}';`);
 const receiptBefore=sql(`select to_jsonb(r) from private.review_archive_restore_receipts r where job_id='${generationTwoJob.jobId}';`);
 for(const actor of [teacher,student]){
   await request(actor,writeCourse+'/draft',404,'PATCH',restoredEdit,editHeaders);
   await request(actor,writeDetail+'/grades',404,'POST',newGradeBody,newGradeKey);
 }
 await request(owner,writeCourse+'/submissions/'+pinGradedSubmission+'/grades',404,'POST',newGradeBody,newKey());
 expect(await rpc('review_capture_backup_closure_source',{...captureArgs,p_workspace_id:writeTarget})).toEqual(secondGenerationCapture);
 const editResult=await (await request(owner,writeCourse+'/draft',200,'PATCH',restoredEdit,editHeaders)).json() as {data:{draftRevision:number}};
 expect(editResult.data.draftRevision).toBeGreaterThan(writeRevision);
 const staleEdit=await request(owner,writeCourse+'/draft',409,'PATCH',restoredEdit,newKeyWithRevision(writeRevision));
 expect(await staleEdit.json()).toMatchObject({error:{code:'revision_conflict'}});
 function newKeyWithRevision(revision:number){
   return {...newKey(),'If-Match':'"'+revision+'"'};
 }
 const writeDraftAfter=await (await request(owner,writeCourse+'/draft',200)).json();
 expect(writeDraftAfter).toMatchObject({data:{workspace:{draftRevision:editResult.data.draftRevision},
   lessons:expect.arrayContaining([expect.objectContaining({id:writeLesson,title:editTitle})]),
   problems:writeDraftBefore.data.problems}});
 expect(sql(`select draft_revision::text from public.workspaces where id='${writeTarget}';`)).toBe(String(editResult.data.draftRevision));
 // Grade bounds and current revision belong to the historical submission
 // cell, not the edited draft's 20-point problem.
 const newGrade=await (await request(owner,writeDetail+'/grades',201,'POST',newGradeBody,newGradeKey)).json();
 expect(newGrade).toMatchObject({data:{submissionId:writeSubmission,score:7,recordedBy:owner.id}});
 expect(await (await request(owner,writeDetail+'/grades',200,'POST',newGradeBody,newGradeKey)).json()).toEqual(newGrade);
 expect(await (await request(owner,writeDetail+'/grades',409,'POST',{...newGradeBody,score:6},newGradeKey)).json())
   .toMatchObject({error:{code:'idempotency_conflict'}});
 expect(await (await request(owner,writeDetail+'/grades',409,'POST',newGradeBody,newKey())).json())
   .toMatchObject({error:{code:'revision_conflict'}});
 const gradeAfter=await (await request(owner,writeDetail,200)).json() as {data:{gradeRevision:string}};
 expect(BigInt(gradeAfter.data.gradeRevision)).toBeGreaterThan(BigInt(gradeBefore.data.gradeRevision));
 expect(gradeAfter).toMatchObject({data:{id:writeSubmission,problemId:writeProblem,snapshotId:writeSnapshot,
   gradingVersion:1,maxPoints:10,gradeCellOfficial:{submissionId:writeSubmission,score:7,maxPoints:10},
   officialGrade:{score:7,maxPoints:10,source:'manual'},grades:expect.arrayContaining([
     expect.objectContaining({score:8}),expect.objectContaining({score:9}),expect.objectContaining({score:7})
   ])}});
 const gradeRowsAfter=JSON.parse(sql(`select coalesce(jsonb_agg(to_jsonb(g) order by id),'[]'::jsonb) from public.grades g where submission_id='${writeSubmission}';`)) as Row[];
 expect(gradeRowsAfter).toHaveLength(gradeRowsBefore.length+1);
 expect(gradeRowsAfter.slice(0,gradeRowsBefore.length)).toEqual(gradeRowsBefore);
 expect(sql(`select count(*) from private.review_manual_grade_receipts where submission_id='${writeSubmission}';`)).toBe('1');
 expect(sql(`select count(*) from public.audit_logs where target_id='${writeSubmission}' and actor_user_id='${owner.id}' and action='grade.manual_override' and result='success';`)).toBe('1');
 const updatedStudent=await (await request(student,writeStudentDetail,200)).json();
 expect(updatedStudent).toMatchObject({data:{officialGrade:{score:7,maxPoints:10},publicTests:[]}});
 expect(JSON.stringify(updatedStudent)).not.toContain('hidden-fixture');
 await request(student,'/v1/enrollments/'+writeEnrollment+'/lesson',403);
 expect(sql(`select coalesce(jsonb_agg(to_jsonb(t) order by t.problem_id),'[]'::jsonb)
   from public.publication_snapshot_problems t where snapshot_id='${writeSnapshot}';`)).toBe(historyBefore);
 expect(sql(`select to_jsonb(r) from private.review_archive_restore_receipts r where job_id='${generationTwoJob.jobId}';`)).toBe(receiptBefore);
 expect(await restoreReviewHistoricalArchive(finalCtx,generationTwoJob,noStorage)).toEqual(generationTwoReceipt);
 const editedCapture=await rpc('review_capture_backup_closure_source',{...captureArgs,p_workspace_id:writeTarget});
 const editedBundle=await prepareReviewBackupIntegrityBundle(bucket,writeTarget,editedCapture);
 expect(editedBundle.draftRevision).toBe(String(editResult.data.draftRevision));
 expect(editedBundle.summary.recordCount).toBe(secondGenerationBundle.summary.recordCount+1);
 expect(editedBundle.objects).toEqual(secondGenerationBundle.objects);
 expect(await rpc('review_capture_backup_closure_source',{...captureArgs,p_workspace_id:roundTripTarget})).toEqual(firstGenerationBefore);
 expect(await rpc('review_capture_backup_closure_source',roundTripSourceArgs)).toEqual(roundTripSourceBefore);
 expect(sql(`select used_bytes::text from public.storage_usage where billing_account_id='${targetBillingId}';`)).toBe(accessUsedBefore);
 expect((await bucket.list()).objects.map(o=>o.key).sort()).toEqual(accessInventoryBefore);
 for(const object of [...roundTripSourceBundle.objects,...targetBundle.objects,...secondGenerationBundle.objects]){
   const stored=await bucket.get(object.key);
   expect(stored).not.toBeNull();
   expect(new Uint8Array(await stored!.arrayBuffer())).toEqual(object.bytes);
 }

 // STEP 16-7: resume learning only after explicit teacher actions.
 // Select the restored historical snapshot, not the changed live draft.
 const resumeLessonPath='/v1/enrollments/'+writeEnrollment+'/lesson';
 const resumeProgressPath='/v1/enrollments/'+writeEnrollment+'/progress/'+writeProblem;
 const resumeSubmissionPath='/v1/enrollments/'+writeEnrollment+'/submissions';
 const resumeEnrollmentPath=writeCourse+'/enrollments/'+writeEnrollment;
 const resumePublicationPath=writeCourse+'/publication';
 const beforeResumePublication=await (await request(owner,resumePublicationPath,200)).json() as {data:{settingsRevision:number}};
 const restoredDraftManifest=writeMapped('storageObject',pinStudentManifest);
 const restoredStudentFile=writeMapped('storageObject',pinStudentFile);
 const resumeProgressBefore=JSON.parse(sql(`select json_build_object('revision',draft_revision,'seconds',active_seconds,'key',draft_object_key)
   from public.student_progress where enrollment_id='${writeEnrollment}' and problem_id='${writeProblem}';`)) as {revision:number;seconds:number;key:string};
 const resumeBody={snapshotId:writeSnapshot,state:'in_progress',activeSeconds:resumeProgressBefore.seconds+5,
   draftObjectId:uuidToOpaqueId(restoredDraftManifest),childObjectIds:[uuidToOpaqueId(restoredStudentFile)],recordVersion:false};
 const progressHeader={'If-Match':'"'+resumeProgressBefore.revision+'"'};
 const resumePublish={snapshotId:writeSnapshot,expectedSettingsRevision:beforeResumePublication.data.settingsRevision,approvalRequired:true,joinEnabled:false};
 expect(beforeResumePublication).toMatchObject({data:{status:'offline',isLive:false,joinEnabled:false,approvalRequired:true}});
 for(const actor of [teacher,student]){
   await request(actor,resumePublicationPath+':publish',404,'POST',resumePublish,newKey());
   await request(actor,resumeEnrollmentPath,404,'PATCH',{status:'active'});
 }
 await request(student,resumeLessonPath,403);
 await request(student,resumeProgressPath,403,'PUT',resumeBody,progressHeader);
 // Publishing alone must not grant a pending student live access.
 const publicationResult=await (await request(owner,resumePublicationPath+':publish',200,'POST',resumePublish,newKey())).json();
 expect(publicationResult).toMatchObject({data:{snapshotId:writeSnapshot,status:'published',isLive:true,approvalRequired:true,joinEnabled:false}});
 await request(student,resumeLessonPath,403);
 await request(student,resumeProgressPath,403,'PUT',resumeBody,progressHeader);
 const approved=await (await request(owner,resumeEnrollmentPath,200,'PATCH',{status:'active'})).json();
 expect(approved).toMatchObject({data:{id:writeEnrollment,status:'active'}});
 expect(sql(`select approved_at is not null from public.enrollments where id='${writeEnrollment}';`)).toBe('t');
 const resumedLesson=await (await request(student,resumeLessonPath,200)).json();
 expect(resumedLesson).toMatchObject({data:{workspaceId:writeTarget,enrollmentId:writeEnrollment,snapshotId:writeSnapshot,
   problems:expect.arrayContaining([expect.objectContaining({problemId:writeProblem,visible:false})])}});
 await request(student,resumeProgressPath,403,'PUT',resumeBody,progressHeader);
 await request(owner,resumeEnrollmentPath+'/visibility/'+writeProblem,200,'PUT',{visible:true});
 await request(owner,resumePublicationPath+'/deadlines/'+writeProblem,200,'PUT',{dueAt:null});
 const visibleLesson=await (await request(student,resumeLessonPath,200)).json();
 expect(visibleLesson).toMatchObject({data:{snapshotId:writeSnapshot,
   problems:expect.arrayContaining([expect.objectContaining({problemId:writeProblem,visible:true,dueAt:null})])}});
 const visibleProgress=await (await request(student,resumeProgressPath,200)).json();
 expect(visibleProgress).toMatchObject({data:{workspaceId:writeTarget,enrollmentId:writeEnrollment,problemId:writeProblem,
   snapshotId:writeSnapshot,draftRevision:resumeProgressBefore.revision,activeSeconds:resumeProgressBefore.seconds}});
 const continued=await (await request(student,resumeProgressPath,200,'PUT',resumeBody,progressHeader)).json();
 expect(continued).toMatchObject({data:{snapshotId:writeSnapshot,draftRevision:resumeProgressBefore.revision+1,
   activeSeconds:resumeProgressBefore.seconds+5,draftObjectId:uuidToOpaqueId(restoredDraftManifest)}});
 expect(await (await request(student,resumeProgressPath,409,'PUT',resumeBody,progressHeader)).json())
   .toMatchObject({error:{code:'revision_conflict'}});
 // Upload a new submission manifest through real student storage routes,
 // reusing the correctly scoped restored raw source file.
 const resumeOldSubManifest=secondGenerationBundle.objects.find(o=>o.objectRequestId===writeMapped('storageObject',pinSubmissions[1]!.manifestId))!;
 const resumedSubmissionId=crypto.randomUUID(),resumedUploadId=crypto.randomUUID();
 const resumedManifestBytes=new TextEncoder().encode(JSON.stringify({
   ...JSON.parse(new TextDecoder().decode(resumeOldSubManifest.bytes)),createdAt:new Date().toISOString(),
 }));
 const resumedManifestSha=createHash('sha256').update(resumedManifestBytes).digest('hex');
 const resumedSubmissionKey='submissions/'+writeTarget+'/'+writeEnrollment+'/'+writeProblem+'/'+resumedSubmissionId+'/'+resumedUploadId;
 const resumedUploadBody={purpose:'submission',sizeBytes:resumedManifestBytes.byteLength,sha256:resumedManifestSha,
   scope:{workspaceId:writeTarget,enrollmentId:writeEnrollment,problemId:writeProblem,submissionId:resumedSubmissionId}};
 const resumedReservation=await (await request(student,'/v1/storage/uploads',201,'POST',resumedUploadBody,
   {'Idempotency-Key':resumedUploadId})).json() as {data:{uploadId:string}};
 expect(resumedReservation.data.uploadId).toBe(uuidToOpaqueId(resumedUploadId));
 const resumedStored=await (await put(student,resumedReservation.data.uploadId,200,resumedManifestBytes)).json();
 expect(resumedStored).toMatchObject({data:{objectId:uuidToOpaqueId(resumedUploadId),status:'ready',sha256:resumedManifestSha}});
 const resumedSubmitBody={problemId:writeProblem,snapshotId:writeSnapshot,manifestObjectId:uuidToOpaqueId(resumedUploadId),
   sha256:resumedManifestSha,sizeBytes:resumedManifestBytes.byteLength,childObjectIds:[uuidToOpaqueId(restoredStudentFile)]};
 const resumedSubmitKey=newKey();
 const continuedSubmission=await (await request(student,resumeSubmissionPath,201,'POST',resumedSubmitBody,resumedSubmitKey)).json();
 expect(continuedSubmission).toMatchObject({data:{id:resumedSubmissionId,problemId:writeProblem,snapshotId:writeSnapshot}});
 expect(await (await request(student,resumeSubmissionPath,200,'POST',resumedSubmitBody,resumedSubmitKey)).json()).toEqual(continuedSubmission);
 expect(sql(`select (select count(*) from public.submissions where workspace_id='${writeTarget}')=3
   and exists(select 1 from public.submissions s where s.id='${resumedSubmissionId}' and s.manifest_object_key='${resumedSubmissionKey}'
     and s.submission_order>(select max(submission_order) from public.submissions where workspace_id='${writeTarget}' and id<>'${resumedSubmissionId}'))
   and exists(select 1 from public.resubmission_requests where id='${writeMapped('resubmission',pinOpenRequest)}' and fulfilled_by='${resumedSubmissionId}' and closed_at is not null)
   and exists(select 1 from public.student_progress where enrollment_id='${writeEnrollment}' and problem_id='${writeProblem}'
     and state='completed' and draft_revision>${resumeProgressBefore.revision});`)).toBe('t');
 expect(await (await request(student,resumeSubmissionPath+'/'+resumedSubmissionId,200)).json())
   .toMatchObject({data:{id:resumedSubmissionId,workspaceId:writeTarget,snapshotId:writeSnapshot,publicTests:[]}});
 expect(await (await request(owner,writeCourse+'/submissions/'+resumedSubmissionId,200)).json())
   .toMatchObject({data:{id:resumedSubmissionId,workspaceId:writeTarget,snapshotId:writeSnapshot,gradingVersion:1,maxPoints:10}});
 expect(JSON.parse(sql(`select coalesce(jsonb_agg(to_jsonb(g) order by id),'[]'::jsonb) from public.grades g where submission_id='${writeSubmission}';`))).toEqual(gradeRowsAfter);
 const resumedCapture=await rpc('review_capture_backup_closure_source',{...captureArgs,p_workspace_id:writeTarget});
 // The current ten-object archive cap is intentionally not widened:
 // validate the real closure and all bytes, rather than pretending an
 // eleven-object workspace can already be re-archived.
 expect(await verifyReviewBackupClosureSource(bucket,writeTarget,resumedCapture)).toMatchObject({objectCount:11});
 expect(await rpc('review_capture_backup_closure_source',{...captureArgs,p_workspace_id:roundTripTarget})).toEqual(firstGenerationBefore);
 expect(await rpc('review_capture_backup_closure_source',roundTripSourceArgs)).toEqual(roundTripSourceBefore);
 expect(BigInt(sql(`select used_bytes::text from public.storage_usage where billing_account_id='${targetBillingId}';`))-BigInt(accessUsedBefore)).toBe(BigInt(resumedManifestBytes.byteLength));
 expect((await bucket.list()).objects.map(o=>o.key).sort()).toEqual([...accessInventoryBefore,resumedSubmissionKey].sort());
 expect(await restoreReviewHistoricalArchive(finalCtx,generationTwoJob,noStorage)).toEqual(generationTwoReceipt);

 // STEP 16-8: inject source archive faults at the full orchestration
 // boundary, not just the standalone archive parser. Use the actual
 // writer-sealed source and keep its physical bytes untouched.
 const faultArchive=await bucket.get(jobObjectKey);
 expect(faultArchive).not.toBeNull();
 const faultCiphertext=new Uint8Array(await faultArchive!.arrayBuffer());
 const faultOtherKey=await importReviewBackupMasterKey(crypto.getRandomValues(new Uint8Array(32)));
 const faultForeignCiphertext=encrypted.bytes;
 const faultBaseline=()=>sql(`select jsonb_build_object(
   'workspaces',(select count(*) from public.workspaces),
   'registry',(select count(*) from public.storage_objects),
   'holds',(select count(*) from private.review_archive_restore_holds),
   'attempts',(select count(*) from private.review_archive_restore_put_attempts),
   'receipts',(select count(*) from private.review_archive_restore_receipts),
   'usage',(select to_jsonb(u) from public.storage_usage u where billing_account_id='${targetBillingId}')); `);
 const faultStateBefore=faultBaseline();
 const faultInventoryBefore=(await bucket.list()).objects.map(o=>o.key).sort();
 const faultSourceBefore=await rpc('review_capture_backup_closure_source',roundTripSourceArgs);
 const faultCipherHash=createHash('sha256').update(faultCiphertext).digest('hex');
 function faultResponse(bytes:Uint8Array,size=faultCiphertext.byteLength){
   return {size,body:new Response(new Uint8Array(bytes)).body} as R2ObjectBody;
 }
 const flipped=faultCiphertext.slice();
 flipped[flipped.length-1]=flipped[flipped.length-1]!^1;
 const oversized=new Uint8Array(faultCiphertext.byteLength+1);
 oversized.set(faultCiphertext);
 const archiveFaults=[
   {name:'missing object',get:async()=>null,code:'state_conflict'},
   {name:'same-size corrupted ciphertext',get:async()=>faultResponse(flipped),code:'state_conflict'},
   {name:'foreign sealed ciphertext',get:async()=>faultResponse(faultForeignCiphertext,faultForeignCiphertext.byteLength),code:'state_conflict'},
   {name:'incorrect declared object size',get:async()=>faultResponse(faultCiphertext,faultCiphertext.byteLength+1),code:'state_conflict'},
   {name:'truncated stream with original declared size',get:async()=>faultResponse(faultCiphertext.slice(0,-1)),code:'state_conflict'},
   {name:'overlong stream with original declared size',get:async()=>faultResponse(oversized),code:'state_conflict'},
   {name:'GET outage',get:async()=>{throw new Error('Synthetic source archive GET outage');},message:'Synthetic source archive GET outage'},
   {name:'interrupted body stream',get:async()=>({
     size:faultCiphertext.byteLength,
     body:new ReadableStream<Uint8Array>({
       start(controller){controller.enqueue(faultCiphertext.slice(0,24));},
       pull(controller){controller.error(new Error('Synthetic source archive body outage'));},
     }),
   } as R2ObjectBody),message:'Synthetic source archive body outage'},
   {name:'missing historical key version',get:async()=>bucket.get(jobObjectKey),
     keys:new Map([[2,faultOtherKey]]),code:'state_conflict'},
   {name:'incorrect master key at historical version',get:async()=>bucket.get(jobObjectKey),
     keys:new Map([[1,faultOtherKey]]),code:'state_conflict'},
 ];
 for(const fault of archiveFaults){
   const faultJob={...holdJob,jobId:crypto.randomUUID()};
   const faultScope={...faultJob,environmentId};
   const faultReads:string[]=[];
   let targetHeads=0,puts=0,writeReservations=0,executions=0;
   const faultCtx={...finalCtx,requestId:crypto.randomUUID(),deps:{...finalCtx.deps,
     fetch:(async(input,init)=>{
       const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
       if(url.pathname.endsWith('/rpc/review_reserve_archive_restore')&&typeof init?.body==='string'){
         if((JSON.parse(init.body) as {p_plan:unknown}).p_plan!=null)writeReservations++;
       }
       if(url.pathname.endsWith('/rpc/review_execute_archive_restore'))executions++;
       return localFetch(input,init);
     }) as typeof fetch}};
   const faultDeps={...orchestrationDeps,keyring:{...keyring,keys:fault.keys??keyring.keys},
     bucket:{
       get:(async(key:string)=>{
         faultReads.push(key);expect(key,fault.name).toBe(jobObjectKey);
         return fault.get();
       }) as R2Bucket['get'],
       head:(async()=>{targetHeads++;throw new Error('Unexpected target HEAD before source verification');}) as R2Bucket['head'],
       put:(async()=>{puts++;throw new Error('Unexpected restore PUT before source verification');}) as R2Bucket['put'],
     }};
   const result=restoreReviewHistoricalArchive(faultCtx,faultJob,faultDeps);
   if(fault.message)await expect(result,fault.name).rejects.toThrow(fault.message);
   else await expect(result,fault.name).rejects.toMatchObject({code:fault.code});
   expect(faultReads,fault.name).toEqual([jobObjectKey]);
   expect({targetHeads,puts,writeReservations,executions},fault.name).toEqual({targetHeads:0,puts:0,writeReservations:0,executions:0});
   expect(await readReviewArchiveRestoreReceipt(finalCtx,faultScope),fault.name).toBeNull();
   expect(faultBaseline(),fault.name).toBe(faultStateBefore);
   expect((await bucket.list()).objects.map(o=>o.key).sort(),fault.name).toEqual(faultInventoryBefore);
 }
 // Key rotation retains old-key readability when the historical version
 // remains present. A completed receipt needs no archive/key at all.
 const rotatedKeyring={...keyring,keys:new Map([[1,archiveKey],[2,faultOtherKey]])};
 const rotatedReview=await prepareCatalogReviewArchiveRestorePreflight(evidenceContext,{...archiveRequest,backupId:backupJobId},
   {...storageDeps,keyring:rotatedKeyring});
 expect(rotatedReview.provenance.backupId).toBe(backupJobId);
 expect(rotatedReview.canRestore).toBe(false);
 expect(await restoreReviewHistoricalArchive(finalCtx,generationTwoJob,{...noStorage,keyring:{...keyring,keys:new Map()}})).toEqual(generationTwoReceipt);
 expect(faultBaseline()).toBe(faultStateBefore);
 expect((await bucket.list()).objects.map(o=>o.key).sort()).toEqual(faultInventoryBefore);
 expect(await rpc('review_capture_backup_closure_source',roundTripSourceArgs)).toEqual(faultSourceBefore);
 const unchangedFaultArchive=await bucket.get(jobObjectKey);
 expect(unchangedFaultArchive).not.toBeNull();
 expect(createHash('sha256').update(new Uint8Array(await unchangedFaultArchive!.arrayBuffer())).digest('hex')).toBe(faultCipherHash);

 // STEP 16-8: exercise real scoped authorization for both fresh jobs
 // and existing receipts. Valid signed identities are distinct from a
 // mismatched JWT/actor pair. No storage calls are allowed on denial.
 const scopeStudentToken=await signFinal(student.id,student.sessionId,Math.floor(Date.now()/1000)+300);
 const scopeTeacherCtx={...finalCtx,actorId:teacher.id,sessionId:teacher.sessionId,accessToken:wrongActorToken};
 const scopeStudentCtx={...finalCtx,actorId:student.id,sessionId:student.sessionId,accessToken:scopeStudentToken};
 const scopeCases=[
   {name:'uninvited approved teacher',ctx:scopeTeacherCtx,job:{...holdJob,jobId:crypto.randomUUID()},deps:noStorage},
   {name:'student identity',ctx:scopeStudentCtx,job:{...holdJob,jobId:crypto.randomUUID()},deps:noStorage},
   {name:'fresh wrong environment',ctx:finalCtx,job:{...holdJob,jobId:crypto.randomUUID()},deps:{...noStorage,keyring:{...keyring,environmentId:crypto.randomUUID()}}},
   {name:'fresh unknown backup',ctx:finalCtx,job:{...holdJob,jobId:crypto.randomUUID(),backupId:crypto.randomUUID()},deps:noStorage},
   {name:'fresh wrong source course',ctx:finalCtx,job:{...holdJob,jobId:crypto.randomUUID(),sourceWorkspaceId:ws.id},deps:noStorage},
   {name:'fresh wrong billing account',ctx:finalCtx,job:{...holdJob,jobId:crypto.randomUUID(),targetBillingAccountId:crypto.randomUUID()},deps:noStorage},
   {name:'receipt foreign teacher',ctx:scopeTeacherCtx,job:generationTwoJob,deps:noStorage},
   {name:'receipt student',ctx:scopeStudentCtx,job:generationTwoJob,deps:noStorage},
   {name:'receipt wrong environment',ctx:finalCtx,job:generationTwoJob,deps:{...noStorage,keyring:{...keyring,environmentId:crypto.randomUUID()}}},
   {name:'receipt different existing backup',ctx:finalCtx,job:{...generationTwoJob,backupId:backupJobId},deps:noStorage},
   {name:'receipt wrong source course',ctx:finalCtx,job:{...generationTwoJob,sourceWorkspaceId:otherId},deps:noStorage},
   {name:'receipt wrong billing account',ctx:finalCtx,job:{...generationTwoJob,targetBillingAccountId:crypto.randomUUID()},deps:noStorage},
 ];
 for(const scenario of scopeCases){
   for(const invoke of [restoreReviewHistoricalArchive,resumePreparedReviewHistoricalArchive]){
     await expect(invoke({...scenario.ctx,requestId:crypto.randomUUID()},scenario.job,scenario.deps),scenario.name)
       .rejects.toMatchObject({code:'not_found'});
   }
   expect(faultBaseline(),scenario.name).toBe(faultStateBefore);
 }
 expect((await bucket.list()).objects.map(o=>o.key).sort()).toEqual(faultInventoryBefore);

 // Mutate only the response of the real catalog RPC at the Worker
 // boundary. All receipt/reservation authorization reads still reach
 // disposable PostgreSQL; no forged metadata is written into the DB.
 type CatalogFault={name:string;outer?:Record<string,unknown>;evidence?:Record<string,unknown>;code:string;reads:number};
 const differentHash='0'.repeat(64);
 const catalogFaults:CatalogFault[]=[
   {name:'unexpected outer field',outer:{extra:true},code:'upstream_unavailable',reads:0},
   {name:'wrong creator',outer:{creatorId:teacher.id},code:'upstream_unavailable',reads:0},
   {name:'wrong storage path',outer:{objectKey:storedKey},code:'upstream_unavailable',reads:0},
   {name:'wrong storage request id',outer:{storageRequestId:crypto.randomUUID()},code:'upstream_unavailable',reads:0},
   {name:'unknown encryption format',outer:{encryptionFormat:'CTBE9999'},code:'upstream_unavailable',reads:0},
   {name:'invalid key version',outer:{keyVersion:0},code:'upstream_unavailable',reads:0},
   {name:'unexpected provenance field',evidence:{extra:true},code:'state_conflict',reads:0},
   {name:'wrong provenance format',evidence:{format:'invalid'},code:'state_conflict',reads:0},
   {name:'wrong provenance environment',evidence:{environmentId:crypto.randomUUID()},code:'state_conflict',reads:0},
   {name:'wrong provenance backup',evidence:{backupId},code:'state_conflict',reads:0},
   {name:'wrong provenance source',evidence:{sourceWorkspaceId:ws.id},code:'state_conflict',reads:0},
   {name:'wrong provenance owner',evidence:{ownerId:teacher.id},code:'state_conflict',reads:0},
   {name:'wrong provenance session',evidence:{sessionId:teacher.sessionId},code:'state_conflict',reads:0},
   {name:'wrong archive length',evidence:{byteLength:faultCiphertext.byteLength},code:'state_conflict',reads:0},
   {name:'wrong ciphertext hash',outer:{storedSha256:differentHash},code:'state_conflict',reads:1},
   {name:'wrong sealed billing identity',outer:{billingAccountId:crypto.randomUUID()},code:'state_conflict',reads:1},
   {name:'wrong archive digest',evidence:{archiveSha256:differentHash},code:'state_conflict',reads:1},
   {name:'wrong metadata digest',evidence:{metadataSha256:differentHash},code:'state_conflict',reads:1},
   {name:'wrong captured draft revision',evidence:{draftRevision:'999999999'},code:'state_conflict',reads:1},
   {name:'wrong captured timestamp',evidence:{createdAt:'2000-01-01T00:00:00.000Z'},code:'state_conflict',reads:1},
 ];
 for(const fault of catalogFaults){
   const job={...holdJob,jobId:crypto.randomUUID()};
   let catalogReads=0,planWrites=0,executionWrites=0;
   const sourceReads:string[]=[];
   const ctx={...finalCtx,requestId:crypto.randomUUID(),deps:{...finalCtx.deps,
     fetch:(async(input,init)=>{
       const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
       if(url.pathname.endsWith('/rpc/review_reserve_archive_restore')&&typeof init?.body==='string'&&
         (JSON.parse(init.body) as {p_plan:unknown}).p_plan!=null)planWrites++;
       if(url.pathname.endsWith('/rpc/review_execute_archive_restore'))executionWrites++;
       const response=await localFetch(input,init);
       if(!url.pathname.endsWith('/rpc/review_read_backup_archive_seal'))return response;
       expect(response.ok,fault.name).toBe(true);
       catalogReads++;
       const raw=await response.json() as {evidence:Record<string,unknown>};
       expect(raw).toMatchObject({evidence:{backupId:backupJobId,sourceWorkspaceId:otherId}});
       return new Response(JSON.stringify({...raw,...fault.outer,evidence:{...raw.evidence,...fault.evidence}}),
         {status:response.status,headers:{'Content-Type':'application/json'}});
     }) as typeof fetch}};
   await expect(restoreReviewHistoricalArchive(ctx,job,{
     ...noStorage,bucket:{...noStorage.bucket,get:(async(key:string)=>{
       sourceReads.push(key);expect(key,fault.name).toBe(jobObjectKey);
       return bucket.get(key);
     }) as R2Bucket['get']},
   }),fault.name).rejects.toMatchObject({code:fault.code});
   expect(catalogReads,fault.name).toBe(1);
   expect(sourceReads,fault.name).toEqual(fault.reads?[jobObjectKey]:[]);
   expect({planWrites,executionWrites},fault.name).toEqual({planWrites:0,executionWrites:0});
   expect(await readReviewArchiveRestoreReceipt(finalCtx,{...job,environmentId}),fault.name).toBeNull();
   expect(faultBaseline(),fault.name).toBe(faultStateBefore);
 }
 expect(await restoreReviewHistoricalArchive(finalCtx,generationTwoJob,noStorage)).toEqual(generationTwoReceipt);
 expect(await resumePreparedReviewHistoricalArchive(finalCtx,generationTwoJob,noStorage)).toEqual(generationTwoReceipt);
 expect((await bucket.list()).objects.map(o=>o.key).sort()).toEqual(faultInventoryBefore);
 expect(await rpc('review_capture_backup_closure_source',roundTripSourceArgs)).toEqual(faultSourceBefore);
 expect(faultBaseline()).toBe(faultStateBefore);

 // STEP 16-8: full ordinary restore at distinct physical PUT boundaries.
 // A missing response is uncertain even when this fixture knows whether
 // the local bucket actually stored the bytes. Never infer settlement.
 const putFaults=[
   {name:'first PUT fails before creation',at:1,mode:'before',present:0,created:0,pending:1,conditional:0},
   {name:'middle PUT fails before creation',at:5,mode:'before',present:4,created:4,pending:1,conditional:0},
   {name:'middle PUT succeeds but reply is lost',at:5,mode:'lost',present:5,created:4,pending:1,conditional:0},
   {name:'last PUT succeeds but reply is lost',at:10,mode:'lost',present:10,created:9,pending:1,conditional:0},
   {name:'conditional failure without target object',at:5,mode:'conditional',present:4,created:4,pending:0,conditional:1},
   {name:'verification GET fails after definitive PUT',at:5,mode:'get',present:5,created:5,pending:0,conditional:0},
 ] as const;
 for(const fault of putFaults){
   const job={...holdJob,jobId:crypto.randomUUID()};
   const scope={environmentId,jobId:job.jobId};
   const held=await reserveReviewRestoreObjects(evidenceContext,job,storageDeps);
   const planned=await prepareHeldReviewRestoreObjects(evidenceContext,job,storageDeps);
   const rows=planned.targetObjects!;
   expect(rows).toHaveLength(10);
   const beforeUsed=sql(`select used_bytes::text from public.storage_usage where billing_account_id='${targetBillingId}';`);
   let executions=0,preparations=0,failedReads=0;
   const putKeys:string[]=[];
   const faultCtx={...finalCtx,requestId:crypto.randomUUID(),deps:{...finalCtx.deps,
     fetch:(async(input,init)=>{
       const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
       if(url.pathname.endsWith('/rpc/review_execute_archive_restore'))executions++;
       if(url.pathname.endsWith('/rpc/review_prepare_archive_restore_commit'))preparations++;
       return localFetch(input,init);
     }) as typeof fetch}};
   const faultStorage={
     ...orchestrationDeps,bucket:{
       head:bucket.head.bind(bucket),
       get:(async(key:string)=>{
         if(fault.mode==='get'&&putKeys.length===fault.at&&key===putKeys.at(-1)){
           failedReads++;throw Error('Synthetic verification GET outage');
         }
         return bucket.get(key);
       }) as R2Bucket['get'],
       put:(async(key:Parameters<R2Bucket['put']>[0],value:Parameters<R2Bucket['put']>[1],options?:Parameters<R2Bucket['put']>[2])=>{
         putKeys.push(key);
         expect(key,fault.name).toBe(rows[putKeys.length-1]!.object_key);
         expect((options?.onlyIf as Headers).get('If-None-Match')).toBe('*');
         if(putKeys.length===fault.at){
           if(fault.mode==='before')throw Error('Synthetic PUT outage before creation');
           if(fault.mode==='conditional')return null;
           if(fault.mode==='lost'){
             expect(await bucket.put(key,value,options)).not.toBeNull();
             throw Error('Synthetic lost PUT response');
           }
         }
         return bucket.put(key,value,options);
       }) as R2Bucket['put'],
     },
   } satisfies Parameters<typeof restoreReviewHistoricalArchive>[2];
   const failure=restoreReviewHistoricalArchive(faultCtx,job,faultStorage);
   if(fault.mode==='conditional')await expect(failure,fault.name).rejects.toMatchObject({code:'state_conflict'});
   else await expect(failure,fault.name).rejects.toThrow(
     fault.mode==='before'?'Synthetic PUT outage before creation':fault.mode==='lost'?'Synthetic lost PUT response':'Synthetic verification GET outage');
   expect(putKeys,fault.name).toEqual(rows.slice(0,fault.at).map(row=>row.object_key));
   expect(failedReads,fault.name).toBe(fault.mode==='get'?1:0);
   expect({executions,preparations},fault.name).toEqual({executions:0,preparations:0});
   const token=sql(`select write_token::text from private.review_archive_restore_holds where id='${job.jobId}';`);
   expect(token).toMatch(uuid);
   expect(sql(`select (select count(*) from private.review_archive_restore_put_attempts where job_id='${job.jobId}' and outcome='created')=${fault.created}
     and (select count(*) from private.review_archive_restore_put_attempts where job_id='${job.jobId}' and outcome='condition_failed')=${fault.conditional}
     and (select count(*) from private.review_archive_restore_put_attempts where job_id='${job.jobId}' and settled_at is null)=${fault.pending}
     and (select count(*) from private.review_archive_restore_put_attempts where job_id='${job.jobId}')=${fault.at}
     and exists(select 1 from private.review_archive_restore_holds where id='${job.jobId}' and reserved_bytes=${held.reservedBytes}
       and write_token is not null and released_at is null and commit_prepared_at is null and cleanup_token is null)
     and not exists(select 1 from public.workspaces where id='${held.targetWorkspaceId}')
     and not exists(select 1 from public.storage_objects where workspace_id='${held.targetWorkspaceId}');`),fault.name).toBe('t');
   expect(await readReviewArchiveRestoreReceipt(finalCtx,{...job,environmentId})).toBeNull();
   const presentKeys=rows.slice(0,fault.present).map(row=>row.object_key);
   for(const [index,row] of rows.entries()){
     const object=await bucket.get(row.object_key);
     if(index>=fault.present){expect(object,fault.name).toBeNull();continue;}
     expect(object,fault.name).not.toBeNull();
     expect(object!.customMetadata).toMatchObject({restoreJobId:job.jobId,restoreWriteToken:token});
     expect(new Uint8Array(await object!.arrayBuffer())).toEqual(row.bytes);
   }
   expect((await bucket.list()).objects.map(o=>o.key).sort()).toEqual([...faultInventoryBefore,...presentKeys].sort());
   expect(sql(`select used_bytes::text from public.storage_usage where billing_account_id='${targetBillingId}';`)).toBe(beforeUsed);
   // A new ordinary invocation must not re-stage claimed jobs. Prepared
   // restart requires a frozen, complete and settled staging operation.
   await expect(restoreReviewHistoricalArchive(finalCtx,job,noStorage)).rejects.toMatchObject({code:'state_conflict'});
   await expect(resumePreparedReviewHistoricalArchive(finalCtx,job,noStorage)).rejects.toMatchObject({code:'state_conflict'});
   expect(await compensateReviewRestoreObjects(evidenceContext,scope,forbiddenCleanupStorage)).toEqual({status:'ineligible'});
   sql(`update private.review_archive_restore_holds set expires_at=clock_timestamp()-interval '1 second' where id='${job.jobId}';`);
   const drain=await freezeReviewArchiveRestoreWrites(evidenceContext,scope);
   expect(drain).toEqual({status:fault.pending?'blocked':'drained',pendingAttemptCount:fault.pending});
   if(fault.pending){
     expect(sql(`select phase from private.review_restore_operations where job_id='${scope.jobId}' and pending_puts>0;`)).toBe('inspect_put');
     expect(await compensateReviewRestoreObjects(evidenceContext,scope,forbiddenCleanupStorage)).toEqual({status:'blocked_writes'});
     expect(sql(`select released_at is null and cleanup_token is null from private.review_archive_restore_holds where id='${job.jobId}';`)).toBe('t');
     expect((await bucket.list()).objects.map(o=>o.key).sort()).toEqual([...faultInventoryBefore,...presentKeys].sort());
     // Test fixture disposal only: the injected PUT promise has finished
     // and no external writer exists in this in-memory bucket. This is
     // NOT a supported recovery/settlement or production deletion path.
     for(const key of presentKeys)await bucket.delete(key);
   }else{
     const deleted:string[]=[];
     expect(await compensateReviewRestoreObjects(evidenceContext,scope,{
       head:bucket.head.bind(bucket),get:bucket.get.bind(bucket),
       async delete(key){
         if(typeof key!=='string')throw Error('Restore compensation must delete one verified key at a time');
         deleted.push(key);return bucket.delete(key);
       },
     })).toEqual({status:'complete'});
     expect(deleted.sort()).toEqual(presentKeys.slice().sort());
     expect(await compensateReviewRestoreObjects(evidenceContext,scope,forbiddenCleanupStorage)).toEqual({status:'complete'});
     expect(sql(`select released_at is not null and cleanup_completed_at is not null from private.review_archive_restore_holds where id='${job.jobId}';`)).toBe('t');
   }
   // Isolated test-only teardown, not application cleanup. Keep the
   // pre-existing whole-fixture inventory/count assertions meaningful.
   sql(`delete from private.review_archive_restore_put_attempts where job_id='${job.jobId}';
     delete from private.review_archive_restore_holds where id='${job.jobId}';`);
   expect(faultBaseline(),fault.name).toBe(faultStateBefore);
   expect((await bucket.list()).objects.map(o=>o.key).sort()).toEqual(faultInventoryBefore);
 }
 expect(await rpc('review_capture_backup_closure_source',roundTripSourceArgs)).toEqual(faultSourceBefore);

 // STEP 16-8: cleanup authorization and completion have separate
 // durable boundaries. Losing either reply must never issue another
 // delete permit or release an uncertain namespace.
 const cleanupTransportModes=['lost-claim','finish-not-sent','lost-finish'] as const;
 for(const mode of cleanupTransportModes){
   const job={...holdJob,jobId:crypto.randomUUID()};
   const scope={environmentId,jobId:job.jobId};
   // Lose a real reservation write response, then recover exactly the
   // same unclaimed allocation without invoking another allocator.
   let reservationWrites=0;
   const lostReserveCtx={...evidenceContext,requestId:crypto.randomUUID(),deps:{...evidenceContext.deps,
     fetch:(async(input,init)=>{
       const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
       const response=await localFetch(input,init);
       if(url.pathname.endsWith('/rpc/review_reserve_archive_restore')&&typeof init?.body==='string'&&
         (JSON.parse(init.body) as {p_plan:unknown}).p_plan!=null){
         reservationWrites++;
         expect(response.ok).toBe(true);
         expect(await response.clone().json()).toMatchObject({status:'held'});
         await response.body?.cancel();
         throw Error('Synthetic lost reservation response');
       }
       return response;
     }) as typeof fetch}};
   await expect(reserveReviewRestoreObjects(lostReserveCtx,job,storageDeps)).rejects.toMatchObject({code:'upstream_unavailable'});
   expect(reservationWrites).toBe(1);
   const originalTarget=sql(`select target_workspace_id::text from private.review_archive_restore_holds where id='${job.jobId}' and write_token is null and released_at is null;`);
   expect(originalTarget).toMatch(uuid);
   const held=await reserveReviewRestoreObjects(evidenceContext,job,storageDeps,()=>{throw Error('Lost reservation must reuse existing allocation');});
   expect(held.targetWorkspaceId).toBe(originalTarget);
   const plan=await prepareHeldReviewRestoreObjects(evidenceContext,job,storageDeps);
   const rows=plan.targetObjects!;
   const allKeys=rows.map(row=>row.object_key).sort();
   // Two real, definitively settled PUTs, then a read failure. A partial
   // but drained job can be cleaned after expiry; it cannot be committed.
   const written:string[]=[];
   await expect(stageReviewRestoreObjects(evidenceContext,job,{
     ...storageDeps,bucket:{
       head:bucket.head.bind(bucket),
       get:(async(key:string)=>{
         if(written.length===2&&key===written[1])throw Error('Synthetic cleanup fixture verification outage');
         return bucket.get(key);
       }) as R2Bucket['get'],
       put:(async(key:string,value:Parameters<R2Bucket['put']>[1],options?:R2PutOptions)=>{
         const result=await bucket.put(key,value,options);
         expect(result).not.toBeNull();
         written.push(key);return result;
       }) as R2Bucket['put'],
     },
   })).rejects.toThrow('Synthetic cleanup fixture verification outage');
   expect(written).toEqual(rows.slice(0,2).map(row=>row.object_key));
   expect(sql(`select count(*) from private.review_archive_restore_put_attempts where job_id='${job.jobId}' and outcome='created' and settled_at is not null;`)).toBe('2');
   const beforeCleanupUsed=sql(`select used_bytes::text from public.storage_usage where billing_account_id='${targetBillingId}';`);
   sql(`update private.review_archive_restore_holds set expires_at=clock_timestamp()-interval '1 second' where id='${job.jobId}';`);
   expect(await freezeReviewArchiveRestoreWrites(evidenceContext,scope)).toEqual({status:'drained',pendingAttemptCount:0});
   let claimCalls=0,finishCalls=0,forwardedFinishes=0,inspectionCalls=0;
   const deleted:string[]=[];
   const cleanupCtx={...evidenceContext,requestId:crypto.randomUUID(),deps:{...evidenceContext.deps,
     fetch:(async(input,init)=>{
       const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
       if(url.pathname.endsWith('/rpc/review_claim_archive_restore_cleanup')){
         claimCalls++;
         const response=await localFetch(input,init);
         expect(await response.clone().json()).toMatchObject({status:'claimed',jobId:job.jobId});
         if(mode==='lost-claim'){await response.body?.cancel();throw Error('Synthetic lost cleanup claim response');}
         return response;
       }
       if(url.pathname.endsWith('/rpc/review_finish_archive_restore_cleanup')){
         finishCalls++;
         expect(deleted.slice().sort()).toEqual(written.slice().sort());
         const body=JSON.parse(init!.body as string) as Row;
         expect(body).toMatchObject({p_job_id:job.jobId,p_environment_id:environmentId,p_cleanup_token:expect.stringMatching(uuid)});
         expect((body.p_absent_keys as string[]).slice().sort()).toEqual(allKeys);
         for(const key of allKeys)expect(await bucket.head(key)).toBeNull();
         // Actual DB rejects incomplete, duplicate, foreign absence
         // evidence and wrong tokens; never release based on a subset.
         for(const mutation of [
           {p_absent_keys:allKeys.slice(1)},
           {p_absent_keys:[...allKeys.slice(1),allKeys[1]]},
           {p_absent_keys:[...allKeys.slice(1),'foreign-key']},
           {p_cleanup_token:crypto.randomUUID()},
           {p_environment_id:crypto.randomUUID()},
         ])expect(await rpc('review_finish_archive_restore_cleanup',{...body,...mutation})).toEqual({status:'conflict'});
         expect(sql(`select released_at is null and cleanup_completed_at is null from private.review_archive_restore_holds where id='${job.jobId}';`)).toBe('t');
         if(mode==='finish-not-sent')throw Error('Synthetic cleanup finish connection failure');
         forwardedFinishes++;
         const response=await localFetch(input,init);
         expect(await response.clone().json()).toEqual({status:'complete'});
         await response.body?.cancel();
         throw Error('Synthetic lost cleanup finish response');
       }
       return localFetch(input,init);
     }) as typeof fetch}};
   await expect(compensateReviewRestoreObjects(cleanupCtx,scope,{
     head:async(key:string)=>{inspectionCalls++;return bucket.head(key);},
     get:(async(key:string)=>{inspectionCalls++;return bucket.get(key);}) as R2Bucket['get'],
     async delete(key){
       if(typeof key!=='string')throw Error('Cleanup must delete one verified key');
       expect(written).toContain(key);
       expect(deleted).not.toContain(key);
       deleted.push(key);return bucket.delete(key);
     },
   }),mode).rejects.toMatchObject({code:'upstream_unavailable'});
   expect(claimCalls,mode).toBe(1);
   expect(finishCalls,mode).toBe(mode==='lost-claim'?0:1);
   expect(forwardedFinishes,mode).toBe(mode==='lost-finish'?1:0);
   if(mode==='lost-claim'){
     expect(inspectionCalls).toBe(0);
     expect(deleted).toEqual([]);
     for(const row of rows.slice(0,2)){
       const object=await bucket.get(row.object_key);
       expect(object).not.toBeNull();
       expect(new Uint8Array(await object!.arrayBuffer())).toEqual(row.bytes);
     }
   }else{
     expect(deleted.slice().sort()).toEqual(written.slice().sort());
     for(const key of allKeys)expect(await bucket.head(key)).toBeNull();
   }
   const completed=mode==='lost-finish';
   expect(sql(`select phase from private.review_restore_operations where job_id='${job.jobId}';`))
     .toBe(completed?'cleaned':'inspect_cleanup');
   expect(sql(`select cleanup_token is not null and (released_at is not null)=${completed}
     and (cleanup_completed_at is not null)=${completed}
     and not exists(select 1 from public.workspaces where id='${held.targetWorkspaceId}')
     and not exists(select 1 from public.storage_objects where workspace_id='${held.targetWorkspaceId}')
     from private.review_archive_restore_holds where id='${job.jobId}';`)).toBe('t');
   expect(await compensateReviewRestoreObjects(evidenceContext,scope,forbiddenCleanupStorage))
     .toEqual({status:completed?'complete':'blocked_cleanup'});
   expect(await readReviewArchiveRestoreReceipt(finalCtx,{...job,environmentId})).toBeNull();
   await expect(restoreReviewHistoricalArchive(finalCtx,job,noStorage)).rejects.toMatchObject({code:'state_conflict'});
   await expect(resumePreparedReviewHistoricalArchive(finalCtx,job,noStorage)).rejects.toMatchObject({code:'state_conflict'});
   expect(sql(`select used_bytes::text from public.storage_usage where billing_account_id='${targetBillingId}';`)).toBe(beforeCleanupUsed);
   // Only disposable fixture teardown, not a retry or product recovery.
   // All injected requests have terminated; no external writer exists.
   if(mode==='lost-claim')for(const key of written)await bucket.delete(key);
   sql(`delete from private.review_archive_restore_put_attempts where job_id='${job.jobId}';
     delete from private.review_archive_restore_holds where id='${job.jobId}';`);
   expect(faultBaseline(),mode).toBe(faultStateBefore);
   expect((await bucket.list()).objects.map(o=>o.key).sort(),mode).toEqual(faultInventoryBefore);
 }
 expect(await rpc('review_capture_backup_closure_source',roundTripSourceArgs)).toEqual(faultSourceBefore);

 // STEP 16-8 final cross-layer security regression after all fault scenarios.
 // Check actual effective privileges (including inherited grants) for every
 // overload of the explicitly tracked internal archive RPCs.
 const archiveRpcNames=[
   'review_backup_archive_job','review_read_backup_archive_seal','review_backup_archive_cleanup',
   'review_reserve_archive_restore','review_read_prepared_archive_restore',
   'review_claim_archive_restore_write','review_begin_archive_restore_put',
   'review_settle_archive_restore_put','review_freeze_archive_restore_writes',
   'review_claim_archive_restore_cleanup','review_finish_archive_restore_cleanup',
   'review_prepare_archive_restore_commit','review_execute_archive_restore',
   'review_read_archive_restore_receipt','review_restore_empty_archive',
   'review_release_expired_archive_restore_holds',
 ];
 const archiveRpcFilter=archiveRpcNames.map(name=>"'"+name+"'").join(',');
 expect(JSON.parse(sql(`select json_agg(distinct p.proname order by p.proname)
   from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='api' and p.proname in (${archiveRpcFilter});`))).toEqual(archiveRpcNames.slice().sort());
 expect(sql(`select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='api' and p.proname in (${archiveRpcFilter})
   and (has_function_privilege('anon',p.oid,'EXECUTE')
     or has_function_privilege('authenticated',p.oid,'EXECUTE')
     or not has_function_privilege('service_role',p.oid,'EXECUTE'));`)).toBe('0');
 const archivePrivateTables=['review_archive_restore_holds','review_archive_restore_put_attempts',
   'review_archive_restore_receipts','review_backup_archive_jobs'];
 for(const table of archivePrivateTables){
   expect(sql(`select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
     where n.nspname='private' and c.relname='${table}';`)).toBe('1');
   for(const role of ['anon','authenticated']){
     for(const privilege of ['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']){
       expect(sql(`select has_table_privilege('${role}','private.${table}','${privilege}');`),
         role+' '+table+' '+privilege).toBe('f');
     }
   }
 }
 // Even the owner cannot invoke a public archive restore or create an
 // archive through the review HTTP catalog. Keep trash restore distinct.
 const finalCatalogPath='/v1/workspaces/'+otherId+'/backups';
 const finalCatalog=await (await request(owner,finalCatalogPath,200)).json() as {data:Row[]};
 expect(finalCatalog.data.some(row=>row.id===backupJobId)).toBe(true);
 for(const row of finalCatalog.data){
   expect(row).toMatchObject({canRestore:false,archiveStatus:'unverified'});
   expect(Object.keys(row).sort()).toEqual(['id','workspaceId','draftRevision','kind','createdAt','retainUntil','canRestore','archiveStatus'].sort());
 }
 expect(JSON.stringify(finalCatalog)).not.toContain(jobObjectKey);
 await request(owner,finalCatalogPath,409,'POST',{},newKey());
 for(const user of [owner,teacher,student]){
   for(const suffix of ['/restore',':restore']){
     await request(user,finalCatalogPath+'/'+backupJobId+suffix,404,'POST',{},newKey());
   }
 }
 expect(await restoreReviewHistoricalArchive(finalCtx,generationTwoJob,noStorage)).toEqual(generationTwoReceipt);
 expect(await resumePreparedReviewHistoricalArchive(finalCtx,generationTwoJob,noStorage)).toEqual(generationTwoReceipt);
 expect(generationTwoReceipt.canRestore).toBe(false);
 expect(faultBaseline()).toBe(faultStateBefore);
 expect((await bucket.list()).objects.map(o=>o.key).sort()).toEqual(faultInventoryBefore);
 expect(await rpc('review_capture_backup_closure_source',roundTripSourceArgs)).toEqual(faultSourceBefore);
 const finalSourceArchive=await bucket.get(jobObjectKey);
 expect(finalSourceArchive).not.toBeNull();
 expect(createHash('sha256').update(new Uint8Array(await finalSourceArchive!.arrayBuffer())).digest('hex')).toBe(faultCipherHash);

 const capacityBeforeCleanupFixtures=capacity();
 // Seed only synthetic expired reservations. The existing registry guards
 // also run in this fixture, including expiry before delete_pending.
 const cleanupFixtures=['owned','foreign','absent','outage','lost-delete'].map(kind=>({
   kind,jobId:crypto.randomUUID(),requestId:crypto.randomUUID(),writeToken:crypto.randomUUID(),
 })).map(f=>({...f,key:`workspaces/${otherId}/backups/${f.requestId}`}));
 const [ownedCleanup,foreignCleanup,absentCleanup]=cleanupFixtures as
   [typeof cleanupFixtures[number],typeof cleanupFixtures[number],typeof cleanupFixtures[number]];
 sql(`begin;
 ${cleanupFixtures.map(f=>`
 insert into public.storage_objects(object_key,billing_account_id,workspace_id,request_id,purpose,reserved_bytes,reservation_expires_at)
 values('${f.key}','${targetBillingId}','${otherId}','${f.requestId}','backup',100,now()+interval '1 second');
 insert into private.review_backup_archive_jobs(id,environment_id,workspace_id,actor_id,billing_account_id,
   request_id,object_key,write_token,evidence)
 values('${f.jobId}','${environmentId}','${otherId}','${owner.id}','${targetBillingId}','${f.requestId}','${f.key}','${f.writeToken}','{}');`
 ).join('\n')}
 commit; select pg_sleep(1.1);`);
 const capacitySeeded=capacity();
 expect(BigInt(capacitySeeded.reserved!)-BigInt(capacityBeforeCleanupFixtures.reserved!)).toBe(500n);
 expect(BigInt(capacitySeeded.accounted!)-BigInt(capacityBeforeCleanupFixtures.accounted!)).toBe(500n);

 expect(await bucket.put(ownedCleanup.key,new Uint8Array([4]),{
   onlyIf:new Headers({'If-None-Match':'*'}),customMetadata:{backupWriteToken:ownedCleanup.writeToken},
 })).not.toBeNull();
 expect(await bucket.put(foreignCleanup.key,new Uint8Array([5]),{
   onlyIf:new Headers({'If-None-Match':'*'}),customMetadata:{backupWriteToken:crypto.randomUUID()},
 })).not.toBeNull();
 expect(sql(`update public.storage_objects set status='delete_pending' where object_key='${ownedCleanup.key}';
   select status from public.storage_objects where object_key='${ownedCleanup.key}';`).split('\n').at(-1)).toBe('reserved');
 const compensate=(jobId:string)=>compensateReviewBackupArchive(evidenceContext,{environmentId,jobId},bucket);
 expect(await compensate(backupJobId)).toEqual({status:'ineligible'});
 for(const fault of cleanupFixtures.slice(3)){
   expect(await bucket.put(fault.key,new Uint8Array([4]),{
     onlyIf:new Headers({'If-None-Match':'*'}),customMetadata:{backupWriteToken:fault.writeToken},
   })).not.toBeNull();
   const scope={environmentId,jobId:fault.jobId};
   const blocked=()=>expect(compensateReviewBackupArchive(evidenceContext,scope,{
     async head(){throw new Error('Repeated cleanup accessed R2');},
     async delete(){throw new Error('Repeated cleanup deleted twice');},
   })).rejects.toMatchObject({code:'state_conflict'});
   await expect(compensateReviewBackupArchive(evidenceContext,scope,{
     head:bucket.head.bind(bucket),
     async delete(key){
       await blocked();
       if(fault.kind==='lost-delete')await bucket.delete(key);
       throw new Error('Synthetic cleanup outage');
     },
   })).rejects.toThrow('Synthetic cleanup outage');
   await blocked();
   expect(sql(`select j.state||':'||o.status from private.review_backup_archive_jobs j
     join public.storage_objects o on o.object_key=j.object_key where j.id='${fault.jobId}';`)).toBe('cleanup_pending:delete_pending');
   expect(await bucket.head(fault.key)!==null).toBe(fault.kind==='outage');
 }
 // Two uncertain deletes remain charged once, not once for each diagnostic.
 const capacityUncertain=capacity();
 expect(BigInt(capacityUncertain.reserved!)).toBe(BigInt(capacitySeeded.reserved!)-200n);
 expect(BigInt(capacityUncertain.pending!)).toBe(BigInt(capacitySeeded.pending!)+200n);
 expect(BigInt(capacityUncertain.backupPending!)).toBe(BigInt(capacitySeeded.backupPending!)+200n);
 expect(capacityUncertain.accounted).toBe(capacitySeeded.accounted);
 expect(await bucket.head(ownedCleanup.key)).not.toBeNull();
 expect(await compensate(ownedCleanup.jobId)).toEqual({status:'removed'});
 expect(await compensate(ownedCleanup.jobId)).toEqual({status:'removed'});
 expect(await compensate(foreignCleanup.jobId)).toEqual({status:'foreign'});
 expect(await compensateExpiredReviewBackups(evidenceContext,environmentId,bucket))
   .toEqual({attempted:1,completed:1,failed:0});
 expect(await compensate(absentCleanup.jobId)).toEqual({status:'absent'});
 expect(await bucket.head(ownedCleanup.key)).toBeNull();
 expect(await bucket.head(foreignCleanup.key)).not.toBeNull();
 expect(sql(`select count(*) from public.storage_objects
   where object_key in (${cleanupFixtures.map(f=>`'${f.key}'`).join(',')}) and status='deleted';`)).toBe('3');
 const capacityAfterCleanupFixtures=capacity();
 expect(capacityAfterCleanupFixtures.reserved).toBe(capacityBeforeCleanupFixtures.reserved);
 expect(BigInt(capacityAfterCleanupFixtures.accounted!)).toBe(BigInt(capacityBeforeCleanupFixtures.accounted!)+200n);
 expect(capacityAfterCleanupFixtures.backupPending).toBe(capacityUncertain.backupPending);
 await expect(storeReviewBackupArchive(evidenceContext,{workspaceId:otherId,jobId:ownedCleanup.jobId},storageDeps))
   .rejects.toMatchObject({code:'state_conflict'});
 expect(sql("select not has_function_privilege('anon','api.review_backup_archive_cleanup(uuid,uuid,text)','EXECUTE') and not has_function_privilege('authenticated','api.review_backup_archive_cleanup(uuid,uuid,text)','EXECUTE');")).toBe('t');

 expect(sql("select not has_function_privilege('anon','api.review_create_publication_snapshot(uuid,uuid,uuid,bigint,text,text,text,text,jsonb,uuid[],uuid[])','EXECUTE') and not has_function_privilege('authenticated','api.review_create_publication_snapshot(uuid,uuid,uuid,bigint,text,text,text,text,jsonb,uuid[],uuid[])','EXECUTE') and has_function_privilege('service_role','api.review_create_publication_snapshot(uuid,uuid,uuid,bigint,text,text,text,text,jsonb,uuid[],uuid[])','EXECUTE');")).toBe('t');
 // A failed seal after registering private pins must roll them back.
 const rejectSnap=crypto.randomUUID(),rejectStudent=crypto.randomUUID(),rejectPrivate=crypto.randomUUID();
 const rejectStudentKey='published/'+otherId+'/'+rejectSnap+'/student/'+rejectStudent;
 const rejectPrivateKey='published/'+otherId+'/'+rejectSnap+'/private/'+rejectPrivate;
 sql(`do $reject$
 declare
  problem_refs jsonb;
  v_revision bigint;
 begin
  select draft_revision into v_revision from public.workspaces where id='${otherId}';
  select jsonb_build_array(jsonb_build_object('problemId',id,'gradingVersion',grading_version)) into problem_refs
    from public.problems where id='${pinProblem}';
  perform api.reserve_storage_object('${owner.id}','${rejectStudent}','publication_student',1,repeat('d',64),'${otherId}',null,'${rejectStudentKey}');
  perform api.complete_storage_object('${owner.id}','${rejectStudent}',1,repeat('d',64));
  perform api.reserve_storage_object('${owner.id}','${rejectPrivate}','publication_private',1,repeat('e',64),'${otherId}',null,'${rejectPrivateKey}');
  perform api.complete_storage_object('${owner.id}','${rejectPrivate}',1,repeat('e',64));
  begin
   perform api.review_create_publication_snapshot('${owner.id}','${owner.sessionId}','${otherId}',v_revision,
    '${rejectStudentKey}',repeat('d',64),'${rejectPrivateKey}',repeat('e',64),problem_refs,'{}'::uuid[],'{}'::uuid[]);
   raise exception 'Expected missing private dependency failure';
  exception when others then
   if sqlerrm<>'Snapshot private dependencies mismatch' then raise; end if;
  end;
  begin
   perform api.review_create_publication_snapshot('${owner.id}','${owner.sessionId}','${otherId}',v_revision,
    '${rejectStudentKey}',repeat('d',64),'${rejectPrivateKey}',repeat('e',64),problem_refs,
    array['${pinAnswer}'::uuid],array['${pinAnswer}'::uuid,'${pinTest}'::uuid]);
   raise exception 'Expected public dependency failure';
  exception when others then
   if sqlerrm<>'Private object in student publication' then raise; end if;
  end;
  if exists(select 1 from public.storage_object_dependencies where parent_key in ('${rejectStudentKey}','${rejectPrivateKey}'))
    or exists(select 1 from public.publication_snapshots where id='${rejectSnap}') then
   raise exception 'Failed seal left partial dependencies or snapshot';
  end if;
 end $reject$;`);
 // A published problem may outlive its draft lesson or be soft-deleted itself.
 // Preserve explicit deletion markers without modifying the ordinary draft DTO.
 const deletedAt='2026-12-01T00:00:00+00:00';
 sql(`update public.lessons set deleted_at='${deletedAt}' where id='${pinLesson}';`);
 const ancestorDeleted=await rpc('review_capture_backup_learning_source',{...captureArgs,p_workspace_id:otherId}) as Row;
 const ancestorRecords=ancestorDeleted.records as Record<string,Row[]>;
 expect(verifyReviewBackupDraftIdentities(otherId,ancestorDeleted)).toMatchObject({lessonCount:2,problemCount:2,deletedLessonCount:2,deletedProblemCount:1,deletedAncestorProblemCount:1});
 expect(ancestorRecords.draft_lessons).toEqual(expect.arrayContaining([
   expect.objectContaining({id:pinLesson,workspace_id:otherId,deleted_at:expect.any(String)}),
   expect.objectContaining({id:deletedPinLesson,workspace_id:otherId,deleted_at:expect.any(String)}),
 ]));
 expect(ancestorRecords.draft_problems).toEqual(expect.arrayContaining([
   expect.objectContaining({id:pinProblem,lesson_id:pinLesson,deleted_at:null}),
   expect.objectContaining({id:deletedPinProblem,lesson_id:deletedPinLesson,deleted_at:expect.any(String)}),
 ]));
 sql(`update public.problems set deleted_at='${deletedAt}' where id='${pinProblem}';`);
 const deletedSource=await rpc('review_capture_backup_closure_source',{...captureArgs,p_workspace_id:otherId}) as Row;
 expect(deletedSource).toMatchObject({status:'ok',learningSource:{
   draftSource:{draft:{lessons:[],problems:[]}},
   records:{
     draft_lessons:expect.arrayContaining([expect.objectContaining({id:pinLesson,workspace_id:otherId,deleted_at:expect.any(String)})]),
     draft_problems:expect.arrayContaining([expect.objectContaining({
       id:pinProblem,workspace_id:otherId,lesson_id:pinLesson,deleted_at:expect.any(String),grading_version:expect.any(String),
     })]),
     publication_snapshot_problems:[{problem_id:pinProblem,snapshot_id:pinSnapshot}],
   }
 }});
 expect((deletedSource.objects as Row[]).map(o=>o.key)).toEqual(expect.arrayContaining([pinAnswerKey,pinTestKey,versionKey]));
 expect(verifyReviewBackupDraftIdentities(otherId,deletedSource.learningSource)).toMatchObject({lessonCount:2,problemCount:2,deletedLessonCount:2,deletedProblemCount:2,deletedAncestorProblemCount:0});
 expect(verifyReviewBackupLearningRelations(otherId,deletedSource.learningSource)).toMatchObject({deletedLessonCount:2,deletedProblemCount:2,submissionCount:2,gradingRunCount:1});
 const deletedPlan=buildReviewRestoreIdPlan(otherId,deletedSource);
 expect(deletedPlan.ids).toEqual(expect.arrayContaining([
   {kind:'lesson',sourceId:pinLesson,targetId:expect.any(String)},
   {kind:'problem',sourceId:pinProblem,targetId:expect.any(String)},
 ]));
 expect(deletedPlan.canRestore).toBe(false);
 expect(await verifyReviewBackupWorkspaceVersions(bucket,otherId,deletedSource)).toMatchObject({workspaceVersionCount:1,versionFileReferenceCount:2});
 historicalKeys.push(pinAnswerKey,pinTestKey,pinStudentFileKey,pinStudentManifestKey,...pinSubmissionKeys,pinDetailKey,...pinRoots,versionKey);
 // Real review publication route: assessment quiz plaintext must never enter
 // public R2 bytes; the immutable teacher copy remains separately protected.
 const quizLesson=crypto.randomUUID(),quizProblem=crypto.randomUUID();
 sql(`insert into public.lessons(id,workspace_id,title,position) values('${quizLesson}','${otherId}','Synthetic quiz',1);
 insert into public.problems(id,workspace_id,lesson_id,legacy_id,title,problem_type,language,points,position,assessment_mode,quiz_prompt)
 values('${quizProblem}','${otherId}','${quizLesson}','local-quiz','Synthetic choice','choice','python',10,0,'assessment',
 '{"multiple":false,"shuffle":false,"options":[{"id":"a","text":"A","correct":true},{"id":"b","text":"B","correct":false}]}'::jsonb);`);
 const quizRevision=sql(`select draft_revision from public.workspaces where id='${otherId}';`);
 const quizPublished=await (await request(owner,pinRoute,201,'POST',{lessonIds:[quizLesson]},
   {'If-Match':'"'+quizRevision+'"','Idempotency-Key':crypto.randomUUID()})).json() as {data:{id:string}};
 const quizRoots=sql(`select student_manifest_key||chr(10)||private_manifest_key from public.publication_snapshots where id='${quizPublished.data.id}';`).split('\n');
 expect(quizRoots).toHaveLength(2);
 const publicQuiz=JSON.parse(await (await bucket.get(quizRoots[0]!))!.text());
 const privateQuiz=JSON.parse(await (await bucket.get(quizRoots[1]!))!.text());
 expect(publicQuiz.problems[0].quizPrompt).toEqual({sealed:true,withheld:true,multiple:false,shuffle:false,options:[{id:'a',text:'A'},{id:'b',text:'B'}]});
 expect(JSON.stringify(publicQuiz)).not.toMatch(/"correct":|"answers":|"keys":|"key":|"quizMaterials":/);
 expect(privateQuiz.quizMaterials).toEqual([{problemId:quizProblem,problemType:'choice',localProblemId:'local-quiz',
   quizPrompt:{multiple:false,shuffle:false,options:[{id:'a',text:'A',correct:true},{id:'b',text:'B',correct:false}]}}]);
 const quizPrivateId=quizRoots[1]!.split('/').at(-1)!;
 await request(student,'/v1/storage/objects/'+uuidToOpaqueId(quizPrivateId),404);
 await request(owner,'/v1/storage/objects/'+uuidToOpaqueId(quizPrivateId),200);
 const quizSource=await rpc('review_capture_backup_closure_source',{...captureArgs,p_workspace_id:otherId});
 expect(await verifyReviewBackupPublicationManifests(bucket,otherId,quizSource)).toMatchObject({publicationManifestCount:4,publicationFileReferenceCount:2});
 historicalKeys.push(...quizRoots);
 // Enroll the real synthetic student in the new safe publication.
 const quizEnrollment=sql(`do $quiz$
 declare e uuid;
 begin
  perform * from api.set_publication_state('${owner.id}','${otherId}','publish','${quizPublished.data.id}',true,true,null,null,null);
  perform * from api.issue_join_code('${owner.id}','${otherId}',repeat('c',64),null,true);
  e:=(api.join_publication('${student.id}',repeat('c',64))->'enrollment'->>'id')::uuid;
  perform * from api.update_enrollment_status('${owner.id}','${otherId}',e,'active');
 end $quiz$;
 select id from public.enrollments where workspace_id='${otherId}' and student_id='${student.id}';`).split('\n').at(-1)!;
 expect(uuid.test(quizEnrollment)).toBe(true);
 const quizLessonPath='/v1/enrollments/'+quizEnrollment+'/lesson';
 const quizPublicPath='/v1/storage/objects/'+uuidToOpaqueId(quizRoots[0]!.split('/').at(-1)!);
 const quizPublicBytes=new Uint8Array(await (await bucket.get(quizRoots[0]!))!.arrayBuffer());
 const quizPublicSha=createHash('sha256').update(quizPublicBytes).digest('hex');
 const conditional={'If-None-Match':'"'+quizPublicSha+'"'};
 const lessonResponse=await request(student,quizLessonPath,200);
 expect(lessonResponse.headers.get('Cache-Control')).toBe('private, no-store');
 expect(await lessonResponse.json()).toMatchObject({data:{snapshotId:quizPublished.data.id,manifestSha256:quizPublicSha}});
 expect(new Uint8Array(await (await request(student,quizPublicPath,200)).arrayBuffer())).toEqual(quizPublicBytes);
 await request(student,quizLessonPath,304,'GET',undefined,conditional);
 await request(student,quizPublicPath,304,'GET',undefined,conditional);
 await request(student,'/v1/storage/objects/'+uuidToOpaqueId(quizPrivateId),404);
 // Same-size corruption must not be returned or acknowledged with a 304.
 await bucket.put(quizRoots[0]!,new Uint8Array(quizPublicBytes.byteLength));
 try {
  for(const url of [quizLessonPath,quizPublicPath]){
    await request(student,url,404);
    await request(student,url,404,'GET',undefined,conditional);
  }
 } finally { await bucket.put(quizRoots[0]!,quizPublicBytes); }
 await request(student,quizLessonPath,200);
 await request(student,quizPublicPath,200);
 // Simulate an old, correctly hashed plaintext publication without
 // changing the immutable safe snapshot or using the new producer.
 const unsafeSnap=crypto.randomUUID(),unsafePublicId=crypto.randomUUID(),unsafePrivateId=crypto.randomUUID();
 const unsafePublicKey='published/'+otherId+'/'+unsafeSnap+'/student/'+unsafePublicId;
 const unsafePrivateKey='published/'+otherId+'/'+unsafeSnap+'/private/'+unsafePrivateId;
 const unsafe=structuredClone(publicQuiz);
 unsafe.meta.snapshotId=unsafeSnap;
 unsafe.problems[0].quizPrompt=privateQuiz.quizMaterials[0].quizPrompt;
 const unsafePrivate=structuredClone(privateQuiz);unsafePrivate.meta.snapshotId=unsafeSnap;
 const unsafePublicBytes=new TextEncoder().encode(JSON.stringify(unsafe));
 const unsafePrivateBytes=new TextEncoder().encode(JSON.stringify(unsafePrivate));
 const unsafePublicSha=createHash('sha256').update(unsafePublicBytes).digest('hex');
 const unsafePrivateSha=createHash('sha256').update(unsafePrivateBytes).digest('hex');
 await bucket.put(unsafePublicKey,unsafePublicBytes);
 await bucket.put(unsafePrivateKey,unsafePrivateBytes);
 sql(`do $unsafe$
 declare refs jsonb;
 begin
  select jsonb_build_array(jsonb_build_object('problemId',id,'gradingVersion',grading_version))
   into refs from public.problems where id='${quizProblem}';
  perform api.reserve_storage_object('${owner.id}','${unsafePublicId}','publication_student',${unsafePublicBytes.byteLength},'${unsafePublicSha}','${otherId}',null,'${unsafePublicKey}');
  perform api.complete_storage_object('${owner.id}','${unsafePublicId}',${unsafePublicBytes.byteLength},'${unsafePublicSha}');
  perform api.reserve_storage_object('${owner.id}','${unsafePrivateId}','publication_private',${unsafePrivateBytes.byteLength},'${unsafePrivateSha}','${otherId}',null,'${unsafePrivateKey}');
  perform api.complete_storage_object('${owner.id}','${unsafePrivateId}',${unsafePrivateBytes.byteLength},'${unsafePrivateSha}');
  perform * from api.create_publication_snapshot('${owner.id}','${otherId}',${quizRevision},'${unsafePublicKey}','${unsafePublicSha}','${unsafePrivateKey}','${unsafePrivateSha}',refs,array[]::text[]);
  perform * from api.set_publication_state('${owner.id}','${otherId}','publish','${unsafeSnap}',true,true,null,null,null);
 end $unsafe$;`);
 const unsafePath='/v1/storage/objects/'+uuidToOpaqueId(unsafePublicId);
 // Confirm DB authorizes the student independently of the content gate.
 expect(sql(`select count(*) from api.get_storage_object_for_actor('${student.id}','${unsafePublicId}',false);`)).toBe('1');
 for(const url of [quizLessonPath,unsafePath]){
   await request(student,url,404);
   await request(student,url,404,'GET',undefined,{'If-None-Match':'"'+unsafePublicSha+'"'});
 }
 historicalKeys.push(unsafePublicKey,unsafePrivateKey);
 sql(`select * from api.set_publication_state('${owner.id}','${otherId}','publish','${quizPublished.data.id}',true,true,null,null,null);`);
 await request(student,quizLessonPath,200);
 // Revocation must precede content verification and conditional response.
 // get_student_lesson already maps inactive enrollment to 403; storage
 // intentionally hides the object behind 404. Neither may return 200/304.
 sql(`select * from api.update_enrollment_status('${owner.id}','${otherId}','${quizEnrollment}','blocked');`);
 await request(student,quizLessonPath,403);
 await request(student,quizLessonPath,403,'GET',undefined,conditional);
 await request(student,quizPublicPath,404);
 await request(student,quizPublicPath,404,'GET',undefined,conditional);
 await request(owner,'/v1/workspaces/'+otherId+'/backups?cursor='+encodeURIComponent(firstBackupPage.page.nextCursor),400);
 await request(teacher,'/v1/workspaces/'+otherId+'/submissions/'+submissionId+'/grades',404,'POST',manualBody,manualKey);
 await request(owner,prefix+'/invitations/'+invitation,200,'DELETE');
 await request(teacher,respondPath,404,'POST',{decision:'accepted'});
 expect(await (await request(owner,rosterPath,200,'POST',{})).json()).toMatchObject({data:{items:[]}});
 expect(await (await request(teacher,prefix+'/invitations',200)).json()).toMatchObject({data:{items:[]}});
 expect(await readRevision(teacher)).toEqual({status:'denied'});
 expect(await rpc('review_record_manual_grade',writes[1]!)).toEqual({status:'denied'});
 expect(await rpc('review_record_grading_run',acceptedArgs)).toEqual({status:'denied'});
 await request(teacher,submissionPath,404);
 await request(teacher,runPath,404,'POST',runBody,runKey);
 await request(teacher,batchPath,404,'POST',mixedBatch,batchKey);
 await request(teacher,manualPath,404,'POST',manualBody,manualKey);
 expect(sql(`select count(*) from public.grading_runs where submission_id='${submissionId}';`)).toBe('4');
 await request(teacher,objectPath,404);
 await request(teacher,objectPath,404,'GET',undefined,etag);
 await request(teacher,'/v1/storage/uploads',404,'POST',uploadBody,{'Idempotency-Key':reservedKey});
 await put(teacher,uploadId,404);
 await put(teacher,pending,404,pendingBytes);
 expect(await bucket.head(pendingObjectKey)).toBeNull();
 // The committed restore deliberately retains its ten registered objects.
 // Keep an exact whole-bucket assertion: unknown extra writes still fail.
 const quarantined=cleanupFixtures.find(f=>f.kind==='outage')!;
 const retained=await bucket.get(quarantined.key);
 expect(retained?.customMetadata?.backupWriteToken).toBe(quarantined.writeToken);
 expect(new Uint8Array(await retained!.arrayBuffer())).toEqual(new Uint8Array([4]));
 const committedRestoreKeys=committedTransfer.relations.rows.storage_objects.map(row=>row.object_key);
 expect((await bucket.list()).objects.map(o=>o.key).sort()).toEqual([
   objectKey,...historicalKeys,closureParentKey,closureChildKey,storedKey,jobObjectKey,foreignCleanup.key,quarantined.key,
   ...committedRestoreKeys,...orchestratedKeys,...interruptedKeys,...sharedKeys,
   secondBackupKey,...secondGenerationKeys,
   resumedSubmissionKey,
 ].sort());
 expect(new Uint8Array(await (await request(owner,objectPath,200)).arrayBuffer())).toEqual(payload);
 expect(await (await request(teacher,'/v1/workspaces',200)).json()).toMatchObject({data:[]});
 await request(teacher,root,404);
 await request(teacher,root+'/gradebook',404);
 await request(teacher,root+'/draft',404,'PATCH',draft,headers);
 const beforeTrash=await (await request(owner,root+'/gradebook',200)).json();
 const restoreKey={'Idempotency-Key':crypto.randomUUID()};
 await request(owner,root,200,'DELETE');
 await request(owner,backupPath,404);
 expect(await rpc('review_capture_backup_draft_source',captureArgs)).toEqual({status:'denied'});
 expect(await rpc('review_capture_backup_learning_source',captureArgs)).toEqual({status:'denied'});
 expect(await rpc('review_capture_backup_closure_source',captureArgs)).toEqual({status:'denied'});
 await request(teacher,root+':restore',404,'POST',undefined,restoreKey);
 await request(owner,root+':restore',200,'POST',undefined,restoreKey);
 expect(await (await request(owner,root+'/gradebook',200)).json()).toEqual(beforeTrash);
 const restoredBytes=Buffer.from(await (await request(owner,objectPath,200)).arrayBuffer());
 expect(createHash('sha256').update(restoredBytes).digest('hex')).toBe(sha);
 expect(sql(`select status from private.classroom_teacher_invitations where id='${invitation}';`)).toBe('revoked');
 await request(teacher,root+'/gradebook',404);
 await request(owner,root,200);
 if(process.env.CLASSTIME_EDITOR_REVIEW==='1'){
  expect(await (await request(student,'/v1/me',200)).json()).toMatchObject({data:{roles:['student']}});
  await exerciseDesktopReview({base,publishable,owner,teacher,unapproved:student,
   dispatch:async(path,init)=>app.request(path,init,bindings)});
 }
 // Use a separate course and runtime bucket; preserve the preceding
 // real-Auth/Node + R2 test exactly as a complementary boundary.
 const runtimeIssuer=base;
 const keys=await generateKeyPair('ES256');
 const publicJwk={...await exportJWK(keys.publicKey),kid:'review-fixture-key',alg:'ES256',use:'sig'};
 const sign=async(user:User)=>new SignJWT({role:'authenticated',session_id:user.sessionId,is_anonymous:false})
  .setProtectedHeader({alg:'ES256',kid:publicJwk.kid}).setSubject(user.id)
  .setIssuer(runtimeIssuer+'/auth/v1').setAudience('authenticated').setIssuedAt().setExpirationTime('5m').sign(keys.privateKey);
 const [ownerToken,teacherToken,studentToken]=await Promise.all([sign(owner),sign(teacher),sign(student)]);
 // The harness's intercepted fetch failed three times; exercise the
 // independent local HTTP development server instead. All keys are
 // generated by the disposable CI stack, not provider credentials.
 const worker=await unstable_dev(fileURLToPath(new URL('./runtime-review-worker.ts',import.meta.url).href),{
  config:fileURLToPath(new URL('../../wrangler.runtime-review.jsonc',import.meta.url).href),
  local:true,ip:'127.0.0.1',port:0,persist:false,inspect:false,logLevel:'error',
  vars:{REVIEW_FIXTURE:'disposable-ci-only',REVIEW_PUBLIC_JWK:JSON.stringify(publicJwk),SUPABASE_URL:base,
   PRIVATE_CLASSROOM_OWNER_ID:admin.id,API_VERSION:'1.0',BUILD_COMMIT:'runtime-integration',MIN_CLIENT_VERSION:'2.0.0',RECOMMENDED_CLIENT_VERSION:'2.0.1',MAINTENANCE_MODE:'false',
   SUPABASE_SECRET_KEY:secret,SUPABASE_PUBLISHABLE_KEY:publishable},
  experimental:{disableExperimentalWarning:true,forceLocal:true,disableDevRegistry:true}
 });
 try{
  expect(['127.0.0.1','localhost']).toContain(worker.address);
  expect(worker.port).toBeGreaterThan(0);
  const workerOrigin='http://127.0.0.1:'+worker.port;
  // A listener can exist before the initial Worker bundle is ready.
  // Confirm the actual test entrypoint, not just the TCP listener.
  let ready=false;
  for(let attempt=0;attempt<10;attempt++){
   try{
    const probe=await fetch(workerOrigin+'/__review/ready',{redirect:'error',signal:AbortSignal.timeout(1000)});
    const marker=await probe.text();
    if(probe.status===200&&marker==='classtime-workerd-review-ready'){ready=true;break;}
   }catch{/* Local server not ready. No mutation is retried. */}
   await new Promise(resolve=>setTimeout(resolve,500));
  }
  expect(ready,'Local Worker bundle and fixture bindings must be ready before authenticated requests').toBe(true);
  const workerRequest=(path:string,init:RequestInit)=> {
   const u=new URL(path,workerOrigin);
   if(u.origin!==workerOrigin)throw Error('Non-local Worker request denied');
   return fetch(u.href,{...init,redirect:'error',signal:AbortSignal.timeout(15000)});
  };
  async function runtime(token:string,path:string,status:number,method='GET',body?:unknown,extra:Record<string,string>={}){
   const json=body===undefined?undefined:JSON.stringify(body);
   const response=await workerRequest(path,{method,headers:{Authorization:'Bearer '+token,...extra,...(json===undefined?{}:{'Content-Type':'application/json','Content-Length':String(Buffer.byteLength(json))})},...(json===undefined?{}:{body:json})});
   const diagnostics=['X-Review-JWT','X-Review-Session','X-Review-Upstream'].map(name=>name+'='+String(response.headers.get(name))).join(' ');
   expect(response.status,'workerd '+method+' '+path+' ['+diagnostics+']').toBe(status);
   return response;
  }
  // Real Worker verifies the signature and the real DB session separately.
  await runtime(owner.token,'/v1/workspaces',401);
  const studentDenied=await runtime(studentToken,'/v1/workspaces',403);
  expect(studentDenied.headers.get('X-Review-JWT')).toBe('verified');
  expect(studentDenied.headers.get('X-Review-Session')).toBe('live');
  expect(studentDenied.headers.get('X-Review-Upstream')).toBe('http-200');
  const other=((await (await runtime(ownerToken,'/v1/workspaces',201,'POST',{title:'Runtime integration'},{'Idempotency-Key':crypto.randomUUID()})).json()) as {data:{id:string;draftRevision:number}}).data;
  const coursePath='/v1/workspaces/'+other.id;
  await runtime(teacherToken,coursePath,404);
  const invitedAgain=((await (await runtime(ownerToken,prefix+'/courses/'+other.id+'/invitations',200,'POST',{teacherId:teacher.id})).json()) as {data:{id:string}}).data.id;
  await runtime(teacherToken,prefix+'/invitations/'+invitedAgain+'/response',200,'POST',{decision:'accepted'});
  const runtimeHeaders={'If-Match':'"'+other.draftRevision+'"','Idempotency-Key':crypto.randomUUID()};
  await runtime(teacherToken,coursePath+'/draft',200,'PATCH',draft,runtimeHeaders);
  const replay=await runtime(teacherToken,coursePath+'/draft',200,'PATCH',draft,runtimeHeaders);
  expect(replay.headers.get('Idempotent-Replayed')).toBe('true');
  const runtimeKey=crypto.randomUUID();
  const reservation=((await (await runtime(teacherToken,'/v1/storage/uploads',201,'POST',{...uploadBody,scope:{workspaceId:other.id}},{'Idempotency-Key':runtimeKey})).json()) as {data:{uploadId:string}}).data.uploadId;
  const upload=async(status:number)=>{
   const r=await workerRequest('/v1/storage/uploads/'+reservation,{method:'PUT',headers:{Authorization:'Bearer '+teacherToken,'Content-Type':'application/octet-stream','Content-Length':String(payload.byteLength)},body:new Uint8Array(payload).buffer});
   expect(r.status,'workerd binary PUT').toBe(status);return r;
  };
  const object=((await (await upload(200)).json()) as {data:{objectId:string;sha256:string}}).data;
  expect(object.sha256).toBe(sha);
  const runtimeObject='/v1/storage/objects/'+object.objectId;
  const bytes=await runtime(teacherToken,runtimeObject,200);
  expect(new Uint8Array(await bytes.arrayBuffer())).toEqual(payload);
  await runtime(teacherToken,runtimeObject,304,'GET',undefined,etag);
  await runtime(studentToken,runtimeObject,404);
  await runtime(ownerToken,prefix+'/invitations/'+invitedAgain,200,'DELETE');
  await runtime(teacherToken,coursePath+'/draft',404,'PATCH',draft,runtimeHeaders);
  await runtime(teacherToken,runtimeObject,404,'GET',undefined,etag);
  await upload(404);
  expect(new Uint8Array(await (await runtime(ownerToken,runtimeObject,200)).arrayBuffer())).toEqual(payload);
  sql(`delete from auth.sessions where id='${teacher.sessionId}' and user_id='${teacher.id}';`);
  const revoked=await runtime(teacherToken,'/v1/workspaces',401);
  expect(revoked.headers.get('X-Review-JWT')).toBe('verified');
  expect(revoked.headers.get('X-Review-Session')).toBe('revoked');
  expect(revoked.headers.get('X-Review-Upstream')).toBe('http-200');
  await request(teacher,'/v1/workspaces',401);
 }finally{await worker.stop();}

 // End-to-end execution for an empty archive. Two simultaneous calls share
 // a receipt and the ordinary permission paths still see no student course.
 const emptySource=((await (await request(owner,'/v1/workspaces',201,'POST',{
   title:'Synthetic empty backup',description:'Synthetic transaction fixture',
 },{'Idempotency-Key':crypto.randomUUID()})).json()) as {data:{id:string}}).data.id;
 const blankBackup=await storeReviewBackupArchive(evidenceContext,{workspaceId:emptySource,jobId:crypto.randomUUID()},storageDeps);
 const emptyJob={sourceWorkspaceId:emptySource,backupId:blankBackup.backupId,targetBillingAccountId:targetBillingId,
   jobId:crypto.randomUUID()};
 const sourceBefore=sql(`select row_to_json(w)::text from public.workspaces w where id='${emptySource}';`);
 const [restoredEmpty,replayedEmpty]=await Promise.all([
   restoreReviewEmptyArchive(evidenceContext,emptyJob,storageDeps),
   restoreReviewEmptyArchive(evidenceContext,emptyJob,storageDeps),
 ]);
 expect(restoredEmpty).toEqual(replayedEmpty);
 expect(restoredEmpty.canRestore).toBe(false);
 expect(restoredEmpty.workspaceId).not.toBe(emptySource);
 expect(await restoreReviewEmptyArchive(evidenceContext,emptyJob,storageDeps)).toEqual(restoredEmpty);
 expect(sql(`select count(*) from private.review_empty_archive_restores where id='${emptyJob.jobId}';`)).toBe('1');
 expect(sql(`select row_to_json(w)::text from public.workspaces w where id='${emptySource}';`)).toBe(sourceBefore);
 expect(sql(`select exists(select 1 from public.workspaces where id='${restoredEmpty.workspaceId}'
   and created_by='${owner.id}' and title='Synthetic empty backup')
   and not exists(select 1 from public.publications where workspace_id='${restoredEmpty.workspaceId}')
   and not exists(select 1 from public.enrollments where workspace_id='${restoredEmpty.workspaceId}')
   and not exists(select 1 from public.storage_objects where workspace_id='${restoredEmpty.workspaceId}');`)).toBe('t');
 // Revoke the synthetic session after preflight at the actual final RPC.
 const revokedRestoreJob={...emptyJob,jobId:crypto.randomUUID()};
 let candidateTarget='';
 const revokeBeforeCommit:typeof fetch=(url,init)=>{
   const endpoint=new URL(typeof url==='string'?url:url instanceof URL?url.href:url.url);
   if(endpoint.pathname==='/rest/v1/rpc/review_restore_empty_archive'&&typeof init?.body==='string'){
     const body=JSON.parse(init.body) as {p_workspace:{id:string}|null};
     if(body.p_workspace){
       candidateTarget=body.p_workspace.id;
       expect(candidateTarget).toMatch(uuid);
       sql(`update auth.sessions set not_after=now()-interval '1 day' where id='${owner.sessionId}';`);
     }
   }
   return localFetch(url,init);
 };
 try {
   await expect(restoreReviewEmptyArchive({ ...evidenceContext,deps:{...defaultDeps,fetch:revokeBeforeCommit} },
     revokedRestoreJob,storageDeps)).rejects.toMatchObject({code:'not_found'});
 } finally {
   sql(`update auth.sessions set not_after=null where id='${owner.sessionId}';`);
 }
 expect(candidateTarget).toMatch(uuid);
 expect(sql(`select not exists(select 1 from public.workspaces where id='${candidateTarget}')
   and not exists(select 1 from private.review_empty_archive_restores where id='${revokedRestoreJob.jobId}');`)).toBe('t');
 const studentContext={...evidenceContext,actorId:student.id,sessionId:student.sessionId,accessToken:student.token};
 await expect(restoreReviewEmptyArchive(studentContext,emptyJob,storageDeps)).rejects.toMatchObject({code:'not_found'});
 const rejectedJob={...emptyJob,jobId:crypto.randomUUID(),sourceWorkspaceId:otherId,backupId:backupJobId};
 await expect(restoreReviewEmptyArchive(evidenceContext,rejectedJob,storageDeps)).rejects.toMatchObject({code:'state_conflict'});
 expect(sql(`select count(*) from private.review_empty_archive_restores where id='${rejectedJob.jobId}';`)).toBe('0');
 expect(sql("select not has_function_privilege('anon','api.review_restore_empty_archive(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,jsonb)','EXECUTE') and not has_function_privilege('authenticated','api.review_restore_empty_archive(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,jsonb)','EXECUTE');")).toBe('t');

 expect(mailCount).toBe(browserApplicant?3:1);
 expect(sql("select count(*) from private.review_email_send_permits where kind='admin';")).toBe(String(mailCount));
 sql("delete from private.review_email_usage_source; update public.service_feature_flags set enabled=false where code='email_dispatch';");
 expect(sql("select private.review_email_account_budget(clock_timestamp())='disabled' and not exists(select 1 from private.review_email_usage_refresh) and not exists(select 1 from private.multi_teacher_promotion);")).toBe('t');
 console.log('PASS: complete 36-source lifecycle with synthetic usage collector, shared permit and disabled promotion');

 } finally {
  try{await adminBrowser?.dispose();}finally{
   try{await browser?.dispose();}finally{await platform.dispose();}
  }
 }
},180000);
