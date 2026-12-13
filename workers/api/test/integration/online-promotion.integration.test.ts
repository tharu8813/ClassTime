import { expect,it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createOnlineEntry } from '../../src/online-entry.ts';

// This test runs only after the disposable CLI ledger rehearsal, BEFORE reset.
// The deployment entry still enforces its real fixed project identity; the
// injected transport translates only one exact approval RPC to loopback.
// Neither the real development endpoint nor Resend can receive a request.
const enabled=process.env.CLASSTIME_ONLINE_PROMOTION_INTEGRATION==='1';
const base=process.env.SUPABASE_URL??'';
const secret=process.env.SUPABASE_SECRET_KEY??'';
const project='https://ubwtikzzocuusknonxwp.supabase.co';
const endpoint='/rest/v1/rpc/multi_teacher_promotion_allowed';
const commit='a'.repeat(40);
const approval='d1000000-0000-4000-8000-000000000001';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
type Incoming=Request<unknown,IncomingRequestCfProperties>;

it.skipIf(!enabled)('actual promotion RPC controls the online entry and revocation, no provider IO',async()=>{
  expect(process.env.GITHUB_ACTIONS).toBe('true');
  expect(base).toMatch(/^http:\/\/(127\.0\.0\.1|localhost):\d+$/);
  expect(Boolean(secret)).toBe(true);
  const containers=execFileSync('docker',['ps','--filter','name=supabase_db_','--format','{{.Names}}'],{encoding:'utf8'}).trim().split('\n').filter(Boolean);
  expect(containers).toHaveLength(1);
  const sql=(input:string)=>execFileSync('docker',['exec','-i',containers[0]!,'psql','-X','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1','-At'],{input,encoding:'utf8'}).trim();
  expect(sql("select not exists(select 1 from private.multi_teacher_promotion) and not exists(select 1 from private.review_email_usage_source) and not exists(select 1 from auth.users where email is null or email not like '%@example.test');")).toBe('t');
  // Singleton policy requires both the configured owner and admin role.
  // The earlier account fixture's operator is NOT the singleton owner.
  const otherAdmin=sql("select u.id from auth.users u join public.user_roles r on r.user_id=u.id and r.role='admin' where u.email like 'ct-it-operator-%@example.test';");
  const operator=sql("select o.owner_id from private.classroom_owner o join auth.users u on u.id=o.owner_id where u.email like 'ct-ws-it-teacher-a-%@example.test';");
  expect(otherAdmin).toMatch(uuid);
  expect(operator).toMatch(uuid);
  expect(otherAdmin).not.toBe(operator);
  expect(sql("select not private.is_service_admin('"+otherAdmin+"') and not private.is_service_admin('"+operator+"');")).toBe('t');
  // Wait for the committed schema to become visible in PostgREST.
  sql("notify pgrst, 'reload schema';");
  const headers:Record<string,string>={apikey:secret,'Content-Type':'application/json','Content-Profile':'api','Accept-Profile':'api',...(secret.startsWith('eyJ')?{Authorization:'Bearer '+secret}:{})};
  let ready=false;
  for(let i=0;i<30;i++){
    try{
      const res=await fetch(base+endpoint,{method:'POST',headers,redirect:'error',signal:AbortSignal.timeout(2000),
        body:JSON.stringify({p_deployment_commit:commit,p_approval_id:approval})});
      if(res.ok&&await res.json()===false){ready=true;break;}
    }catch{/* local schema reload */}
    await new Promise(resolve=>setTimeout(resolve,500));
  }
  expect(ready).toBe(true);
  let probes=0;
  const localTransport:typeof fetch=async(input,init)=>{
    const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
    if(url.href!==project+endpoint||init?.method!=='POST'||init.redirect!=='manual')throw Error('Unexpected outbound request');
    probes++;
    return fetch(base+endpoint,{...init,redirect:'error'});
  };
  const env={
    SUPABASE_URL:project,SUPABASE_SECRET_KEY:secret,BUILD_COMMIT:commit,ONLINE_PROMOTION_APPROVAL_ID:approval,
    REVIEW_ADMIN_CHALLENGE_SECRET:'01'.repeat(32),MIN_CLIENT_VERSION:'2.0.0',RECOMMENDED_CLIENT_VERSION:'2.0.1',
    RATE_LIMIT_PROMOTION:{limit:async()=>({success:true})},
  } as unknown as Env;
  const ctx={waitUntil(){},passThroughOnException(){}} as unknown as ExecutionContext;
  const handler=createOnlineEntry({fetch:localTransport},commit);
  const request=(path='/v1/health',method='GET',bindings=env)=>handler.fetch(
    new Request('https://api.example.invalid'+path,{method}) as unknown as Incoming,bindings,ctx);
  const blocked=async(r:Response)=>{
    expect(r.status).toBe(503);
    expect(r.headers.has('X-ClassTime-Classroom')).toBe(false);
  };
  try{
    await blocked(await createOnlineEntry({fetch:localTransport}).fetch(new Request('https://api.example.invalid/v1/health') as unknown as Incoming,env,ctx));
    await blocked(await request());
    await blocked(await request('/v1/multi-teacher/application','POST'));
    // A non-owner administrator's synthetic row must not activate anything.
    sql("insert into private.multi_teacher_promotion(deployment_commit,approval_id,approved_by,approved_at) values('"+commit+"','"+approval+"','"+otherAdmin+"',now());");
    await blocked(await request());
    sql("delete from private.multi_teacher_promotion where approval_id='"+approval+"';");
    // Temporarily give the existing synthetic singleton owner the admin role.
    // This fixture has explicitly proven the role was absent before the test.
    sql("insert into public.user_roles(user_id,role) values('"+operator+"','admin');");
    expect(sql("select private.is_service_admin('"+operator+"');")).toBe('t');
    sql("insert into private.multi_teacher_promotion(deployment_commit,approval_id,approved_by,approved_at) values('"+commit+"','"+approval+"','"+operator+"',now());");
    const health=await request();
    expect(health.status).toBe(200);
    expect(health.headers.get('X-ClassTime-Classroom')).toBe('private-multi-teacher-v1');
    expect(health.headers.get('X-ClassTime-Admin-Auth')).toBe('disabled');
    // Keep the approved row and bundle fixed while introducing only a
    // disposable catalog/ACL fault. Each fault must close the next request.
    const faults=[
      ['revoke execute on function api.review_worker_staff_access(uuid,uuid,uuid,text) from service_role;',
       'grant execute on function api.review_worker_staff_access(uuid,uuid,uuid,text) to service_role;'],
      ['grant execute on function api.review_teacher_bridge(uuid,uuid,text,uuid,uuid,text) to authenticated;',
       'revoke execute on function api.review_teacher_bridge(uuid,uuid,text,uuid,uuid,text) from authenticated;'],
      ['grant execute on function private.review_begin_email_usage(text,text,text) to service_role;',
       'revoke execute on function private.review_begin_email_usage(text,text,text) from service_role;'],
      ['grant select on private.review_legacy_owner_approval to service_role;',
       'revoke select on private.review_legacy_owner_approval from service_role;'],
      ['alter table private.review_email_account_usage disable row level security;',
       'alter table private.review_email_account_usage enable row level security;'],
    ] as const;
    for(const [breakAcl,repairAcl] of faults){
      sql(breakAcl);
      try{await blocked(await request());}
      finally{sql(repairAcl);}
      expect((await request()).status).toBe(200);
    }
    const beforeMismatch=probes;
    await blocked(await request('/v1/health','GET',{...env,BUILD_COMMIT:'b'.repeat(40)}));
    expect(probes).toBe(beforeMismatch);
    // A different internally consistent bundle must still be rejected by
    // the actual DB approval, not just the compiled identity check.
    const otherCommit='b'.repeat(40);
    await blocked(await createOnlineEntry({fetch:localTransport},otherCommit).fetch(
      new Request('https://api.example.invalid/v1/health') as unknown as Incoming,{...env,BUILD_COMMIT:otherCommit},ctx));
    expect(probes).toBe(beforeMismatch+1);
    await blocked(await request('/v1/health','GET',{...env,ONLINE_PROMOTION_APPROVAL_ID:crypto.randomUUID()}));
    expect((await request('/v1/multi-teacher/application')).status).toBe(401);
    sql("update private.multi_teacher_promotion set revoked_at=clock_timestamp() where approval_id='"+approval+"';");
    await blocked(await request());
    await blocked(await request('/v1/multi-teacher/application','POST'));
    expect(probes).toBe(19);
    expect(sql("select private.review_email_account_budget(clock_timestamp())='disabled' and not exists(select 1 from public.service_feature_flags where code in ('email_dispatch','automatic_storage_cleanup') and enabled);")).toBe('t');
  }finally{
    sql("delete from private.multi_teacher_promotion where approval_id='"+approval+"'; delete from public.user_roles where user_id='"+operator+"' and role='admin';");
  }
  expect(sql("select not exists(select 1 from private.multi_teacher_promotion) and not private.is_service_admin('"+operator+"');")).toBe('t');
},60000);
