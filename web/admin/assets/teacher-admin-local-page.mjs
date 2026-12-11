import {createAdminLocalAuth} from './teacher-admin-local-auth.mjs';
import {createAdminTeacherReviewApi,createAdminTeacherReviewSession} from './teacher-admin-review-api.mjs';

const $=id=>document.getElementById(id);
const config=globalThis.CLASSTIME_ADMIN_CONFIG;
const auth=createAdminLocalAuth({config,documentOrigin:globalThis.location?.origin});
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
  const api=createAdminTeacherReviewApi({auth,base:config.apiBaseUrl,review:true});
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

  function render(state){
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
