// Synthetic-only administrator workflow. No credentials, network, mail or
// real account IDs. This is a visual review, NOT a security boundary.
const MINUTE = 60000;
export const PREVIEW_CODE = '123456';
const seed = () => [
  {id:'application-1',name:'가상 교사 A',status:'pending'},
  {id:'application-2',name:'가상 교사 B',status:'pending'},
  {id:'teacher-3',name:'가상 교사 C',status:'active'},
  {id:'teacher-4',name:'가상 교사 D',status:'suspended'},
  {id:'teacher-5',name:'가상 교사 E',status:'revoked'},
];
export function createTeacherAdminPreview({now = Date.now} = {}) {
  let loginAt = null, proofUntil = null, challenge = null, lastIssue = null, rows = seed(), audit = [];
  const fresh = () => loginAt !== null && now() >= loginAt && now()-loginAt < 15*MINUTE;
  const verified = () => loginAt !== null && proofUntil !== null && now() < proofUntil;
  const denied = code => ({ok:false,code});
  const ok = () => ({ok:true});
  function snapshot() {
    const isVerified = verified();
    return { signedIn:loginAt!==null, fresh:fresh(), verified:isVerified,
      proofUntil:isVerified?proofUntil:null,
      challenge: challenge && fresh() && challenge.expiresAt>now() && challenge.attempts<5 ? {expiresAt:challenge.expiresAt,remaining:5-challenge.attempts}:null,
      rows:isVerified?rows.map(x=>({...x})):[], audit:isVerified?audit.map(x=>({...x})):[] };
  }
  function record(action,row) {
    audit.unshift({action,name:row.name,at:now()});
  }
  return Object.freeze({
    snapshot,
    signIn() { loginAt=now(); proofUntil=null; challenge=null; lastIssue=null; rows=seed(); audit=[]; return ok(); },
    signOut() { loginAt=null; proofUntil=null; challenge=null; lastIssue=null; rows=seed(); audit=[]; return ok(); },
    issue() {
      if(!fresh()) return denied('reauthenticate');
      if(lastIssue!==null && now()-lastIssue<MINUTE) return denied('cooldown');
      lastIssue=now(); proofUntil=null; challenge={expiresAt:now()+5*MINUTE,attempts:0};
      return ok();
    },
    verify(code) {
      if(!fresh()) return denied('reauthenticate');
      if(!challenge || now()>=challenge.expiresAt || challenge.attempts>=5) return denied('expired');
      challenge.attempts++;
      if(code!==PREVIEW_CODE) return denied(challenge.attempts>=5?'locked':'incorrect');
      challenge=null; proofUntil=now()+30*MINUTE; return ok();
    },
    decide(id,decision) {
      if(!verified()) return denied('proof_required');
      const row=rows.find(x=>x.id===id);
      if(!row || row.status!=='pending' || !['approved','rejected'].includes(decision)) return denied('conflict');
      row.status=decision==='approved'?'active':'rejected';record(decision,row);return ok();
    },
    changeStatus(id,status) {
      if(!verified()) return denied('proof_required');
      const row=rows.find(x=>x.id===id);
      if(!row || !['active','suspended'].includes(row.status) || !['active','suspended','revoked'].includes(status) || row.status===status) return denied('conflict');
      row.status=status;record(status,row);return ok();
    },
  });
}
