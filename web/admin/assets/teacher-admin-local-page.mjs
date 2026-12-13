import {createAdminLocalAuth,createAdminOnlineAuth} from './teacher-admin-local-auth.mjs';
import {probeOnlineAdmin} from './teacher-admin-online-profile.mjs';
import {restorePhases,createAdminTeacherReviewApi,createAdminTeacherReviewSession} from './teacher-admin-review-api.mjs';

const $=id=>document.getElementById(id);
const config=globalThis.CLASSTIME_ADMIN_CONFIG;
const documentOrigin=globalThis.location?.origin;
const onlinePage=['/teacher-online/','/teacher-online/index.html'].includes(globalThis.location?.pathname);
const auth=onlinePage
  ? (await probeOnlineAdmin(config,documentOrigin)?createAdminOnlineAuth({config,documentOrigin}):null)
  : createAdminLocalAuth({config,documentOrigin});
const names={pending:'승인 대기',active:'승인 완료',rejected:'거절',suspended:'정지',revoked:'철회',
  awaiting_review:'검토 필요',withdrawn:'신청 취소'};
const labels={approved:'승인',rejected:'거절',active:'권한 복구',suspended:'권한 정지',revoked:'권한 철회'};
const auditLabels={
  'teacher.application.approved':'신청 승인','teacher.application.rejected':'신청 거절',
  'teacher.status.active.suspended':'권한 정지','teacher.status.active.revoked':'권한 철회',
  'teacher.status.suspended.active':'권한 복구','teacher.status.suspended.revoked':'권한 철회',
};
const messages={
  unauthorized:'로그인이 필요합니다.',forbidden:'관리 권한 또는 추가 인증을 확인하세요.',
  incorrect:'코드가 일치하지 않습니다.',rate_limited:'요청 제한에 도달했습니다.',
  conflict:'상태가 변경되었습니다. 명단을 새로 고치세요.',proof_required:'추가 인증이 필요합니다.',
};
const formatDate=value=>new Date(value).toLocaleString('ko-KR');

function button(label,action){
  const button=document.createElement('button');
  button.type='button';button.className='ops-btn';button.textContent=label;
  button.addEventListener('click',action);
  return button;
}
function line(parent,label,value){
  const item=document.createElement('p');
  item.textContent=label+' · '+value;
  parent.append(item);
}

if(auth){
  const api=createAdminTeacherReviewApi({auth,base:config.apiBaseUrl,review:!onlinePage,
    ...(onlinePage?{onlineConfig:config,documentOrigin}:{})});
  const session=createAdminTeacherReviewSession({auth,api,onChange:render});
  const dialog=$('confirm-action');
  let shownItems,shownDetail,confirmedAction;

  function confirm(teacher,action){
    if(session.snapshot().busy||dialog.open)return;
    confirmedAction=action;
    dialog.returnValue='cancel';
    $('confirm-message').textContent=teacher.displayName+' 계정의 '+labels[action]+' 작업을 진행할까요?';
    dialog.showModal();
  }
  dialog.addEventListener('close',()=>{
    const action=confirmedAction;
    confirmedAction=null;
    if(dialog.returnValue==='apply'&&action)void session.apply(action).then(()=>{
      if(!session.snapshot().detail&&session.snapshot().verified)$('refresh-button').focus();
    });
  });

  const phase=$('restore-phase');
  for(const [key,label] of Object.entries(restorePhases))phase.add(new Option(label,key));
  const reload=()=>void session.loadRestores(phase.value);
  phase.addEventListener('change',reload);
  $('restore-refresh').addEventListener('click',reload);
  $('restore-next').addEventListener('click',()=>void session.loadRestores(phase.value,true));
  let lastPage,lastSelected;
  function renderRestores({verified,busy,recovery,selected}){
    $('restore-panel').hidden=!verified;
    if(!verified)phase.value='';
    phase.disabled=$('restore-refresh').disabled=busy||!verified;
    $('restore-next').disabled=busy||!recovery?.nextCursor;
    const rows=$('restore-rows'),detail=$('restore-detail');
    if(lastPage!==recovery){
      lastPage=recovery;rows.replaceChildren();
      if(recovery&&!recovery.items.length)rows.textContent='조건에 맞는 복구 작업이 없습니다.';
      if(recovery?.items.length){
        const total=recovery.items.reduce((sum,row)=>sum+BigInt(row.heldBytes),0n);
        line(rows,'현재 페이지의 복구 보류 용량',total.toLocaleString('ko-KR')+' 바이트 (전체 저장소 사용량 아님)');
      }
      for(const row of recovery?.items??[]){
        const review=row.phase.startsWith('inspect_')||row.phase==='expired_held';
        const label=[restorePhases[row.phase],row.jobId,'생성 '+row.createdCount+'/'+row.objectCount,
          '미확정 PUT '+row.pendingPuts,review?'관리자 확인 필요':''].filter(Boolean).join(' · ');
        rows.append(button(label,()=>void session.inspectRestore(row.jobId)));
      }
    }
    for(const control of rows.querySelectorAll('button'))control.disabled=busy;
    if(lastSelected===selected)return;
    lastSelected=selected;detail.replaceChildren();
    if(!selected)return;
    const r=selected;
    line(detail,'작업',r.jobId);line(detail,'현재 상태',restorePhases[r.phase]);
    line(detail,'원본 강의',r.sourceId);line(detail,'대상 강의',r.targetId);
    line(detail,'생성',r.createdAt?formatDate(r.createdAt):'기록 없음');
    line(detail,'최근 기록',r.lastEventAt?formatDate(r.lastEventAt):'기록 없음');
    line(detail,'예약 만료',formatDate(r.expiresAt)+(r.expired?' (만료됨)':''));
    line(detail,'최초 예약 용량',BigInt(r.reservedBytes).toLocaleString('ko-KR')+' 바이트');
    line(detail,'현재 복구 보류 용량',BigInt(r.heldBytes).toLocaleString('ko-KR')+' 바이트');
    line(detail,'용량 안내','DB 복구 예약 기준입니다. 실제 R2 사용량 또는 물리 삭제 여부를 나타내지 않습니다.');
    line(detail,'생성된 객체',r.createdCount+' / '+r.objectCount);
    line(detail,'미확정 PUT',r.pendingPuts);
    line(detail,'조건부 생성 실패',r.conditionFailures);
    if(r.phase.startsWith('inspect_')||r.phase==='expired_held')
      line(detail,'격리 검토','작업 결과를 확인하기 전까지 객체와 예약을 보존하세요.');
  }

  function render(state){
    renderRestores(state);
    $('disabled-status').hidden=true;
    $('login-form').hidden=state.signedIn;
    for(const id of ['login-email','login-password','login-button'])$(id).disabled=state.signedIn||state.busy;
    $('logout-button').hidden=!state.signedIn;
    $('logout-button').disabled=!state.signedIn;
    $('auth-status').textContent=state.signedIn?(state.verified?'추가 인증 완료':'추가 인증 필요'):'로그인 필요';
    $('proof-panel').hidden=!state.signedIn;
    $('issue-code').disabled=state.busy;
    $('verify-form').hidden=!state.challenge;
    for(const id of ['verify-code','verify-button'])$(id).disabled=!state.challenge||state.busy;
    $('challenge-info').textContent=state.challenge?'만료 · '+formatDate(state.challenge.expiresAtMs):'';
    $('applications-panel').hidden=!state.verified;
    $('applications-panel').setAttribute('aria-busy',String(state.busy));
    for(const id of ['teacher-query','teacher-status','search-button','refresh-button'])$(id).disabled=!state.verified||state.busy;
    $('previous-page').disabled=state.busy||!state.previous;
    $('next-page').disabled=state.busy||!state.next;
    if(!state.verified){
      $('directory-search').reset();
      if(dialog.open)dialog.close('cancel');
    }
    const message=state.busy?'처리 중…':[
      state.notice&&labels[state.notice]+' 작업을 완료했습니다.',
      state.error&&(messages[state.error]||'요청을 처리하지 못했습니다.'),
    ].filter(Boolean).join(' ');
    $('action-status').textContent=message;

    if(shownItems!==state.items){
      shownItems=state.items;
      const list=$('applications-list');
      list.replaceChildren();
      for(const row of state.items){
        const item=document.createElement('div');
        item.className='ops-card-sub';
        const name=document.createElement('strong');
        name.textContent=row.displayName;
        item.append(name);
        line(item,'상태',names[row.status]);
        const open=button('상세 보기',async()=>{
          if(await session.open(row.id))$('teacher-detail-title').focus();
        });
        open.setAttribute('aria-label',row.displayName+' 상세 보기');
        item.append(open);
        list.append(item);
      }
      if(state.verified&&!state.items.length)list.textContent='표시할 교사 계정이 없습니다.';
    }
    if(shownDetail!==state.detail){
      shownDetail=state.detail;
      $('teacher-detail').hidden=!state.detail;
      for(const id of ['teacher-details','teacher-actions','teacher-audit'])$(id).replaceChildren();
      if(state.detail){
        const {teacher,audit}=state.detail;
        const details=$('teacher-details');
        line(details,'이름',teacher.displayName);
        line(details,'상태',names[teacher.status]);
        for(const [key,label] of [['requestedAt','신청 일시'],['decidedAt','결정 일시'],['statusChangedAt','권한 변경 일시']]){
          if(teacher[key])line(details,label,formatDate(teacher[key]));
        }
        for(const action of teacher.actions){
          $('teacher-actions').append(button(labels[action],()=>confirm(teacher,action)));
        }
        if(!teacher.actions.length)line(details,'계정 변경','현재 상태에서 사용할 수 있는 작업이 없습니다.');
        for(const record of audit){
          const item=document.createElement('li');
          item.textContent=auditLabels[record.action]+' · '+formatDate(record.at);
          $('teacher-audit').append(item);
        }
        if(!audit.length){
          const item=document.createElement('li');
          item.textContent='감사 기록이 없습니다.';
          $('teacher-audit').append(item);
        }
      }
    }
    for(const button of $('applications-list').querySelectorAll('button'))button.disabled=state.busy;
    for(const button of $('teacher-actions').querySelectorAll('button'))button.disabled=state.busy;
  }

  $('login-form').addEventListener('submit',e=>{
    e.preventDefault();
    const email=$('login-email').value,password=$('login-password').value;
    $('login-password').value='';
    void session.signIn(email,password);
  });
  $('logout-button').addEventListener('click',()=>{$('verify-code').value='';$('login-password').value='';void session.signOut();});
  $('issue-code').addEventListener('click',()=>{$('verify-code').value='';void session.issue();});
  $('verify-form').addEventListener('submit',e=>{
    e.preventDefault();const code=$('verify-code').value;$('verify-code').value='';void session.verify(code);
  });
  $('directory-search').addEventListener('submit',e=>{
    e.preventDefault();void session.search($('teacher-query').value.trim(),$('teacher-status').value);
  });
  $('refresh-button').addEventListener('click',()=>void session.refresh());
  $('previous-page').addEventListener('click',()=>void session.page('previous'));
  $('next-page').addEventListener('click',()=>void session.page('next'));
  setInterval(()=>session.tick(),1000);
  setInterval(()=>{if(!dialog.open)void session.checkProof();},30000);
  render(session.snapshot());
}
