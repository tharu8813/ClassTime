import type { DbContext } from './context.ts';
import { privilegedDb } from './privileged.ts';
import { ApiError } from '../errors.ts';

type Operation =
  | { action: 'request'|'my_status'|'applications'|'inbox'|'admin_proof' }
  | { action: 'admin_roster'; entityId: string | null; value: string }
  | { action: 'admin_detail'; targetId: string }
  | { action: 'decide'; entityId: string; value: 'approved'|'rejected' }
  | { action: 'teacher_status'; targetId: string; value: 'active'|'suspended'|'revoked' }
  | { action: 'course_roster'; entityId: string; value: string | null }
  | { action: 'search_teachers'; entityId: string; value: string }
  | { action: 'invite'; entityId: string; targetId: string }
  | { action: 'respond'; entityId: string; value: 'accepted'|'declined' }
  | { action: 'end'; entityId: string };
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const isId=(v:unknown):v is string=>typeof v==='string'&&UUID.test(v)&&v!=='00000000-0000-0000-0000-000000000000';
const isRow=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const invalid=()=>new ApiError('upstream_unavailable',{status:502});
const directoryStatuses=new Set(['pending','active','rejected','suspended','revoked','awaiting_review','withdrawn']);
const directoryActions=new Set(['approved','rejected','active','suspended','revoked']);
const auditActions=new Set(['teacher.application.approved','teacher.application.rejected',
  'teacher.status.active.suspended','teacher.status.active.revoked',
  'teacher.status.suspended.active','teacher.status.suspended.revoked']);
const isDate=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v));

function directorySummary(value:unknown) {
  if(!isRow(value)||!isId(value.id)||typeof value.displayName!=='string'||[...value.displayName].length>100||
    /[\u0000-\u001f\u007f@]/.test(value.displayName)||typeof value.status!=='string'||!directoryStatuses.has(value.status)) throw invalid();
  return {id:value.id,displayName:value.displayName,status:value.status};
}

function parseAdminTeacherDirectory(row:Record<string,unknown>,op:Extract<Operation,{action:'admin_roster'|'admin_detail'}>) {
  if(row.status!=='ok') throw invalid();
  if(op.action==='admin_roster'){
    if(!Array.isArray(row.items)||row.items.length>20) throw invalid();
    let last=op.entityId;
    const items=row.items.map(value=>{
      const item=directorySummary(value);
      if(last!==null&&item.id<=last) throw invalid();
      last=item.id;
      return item;
    });
    if(row.nextCursor!==null&&(items.length!==20||!isId(row.nextCursor)||row.nextCursor!==last)) throw invalid();
    return {status:'ok',items,nextCursor:row.nextCursor};
  }
  const teacher=directorySummary(row.teacher);
  if(!isRow(row.teacher)||teacher.id!==op.targetId||!Array.isArray(row.audit)||row.audit.length>50) throw invalid();
  const {applicationId,requestedAt,decidedAt,statusChangedAt,actions}=row.teacher;
  if(applicationId!==null&&!isId(applicationId)||![requestedAt,decidedAt,statusChangedAt].every(v=>v===null||isDate(v))||
    !Array.isArray(actions)||actions.length>2||!actions.every(v=>directoryActions.has(v))) throw invalid();
  const audit=row.audit.map(value=>{
    if(!isRow(value)||typeof value.action!=='string'||!auditActions.has(value.action)||!isDate(value.at)) throw invalid();
    return {action:value.action,at:value.at};
  });
  return {status:'ok',teacher:{...teacher,applicationId,requestedAt,decidedAt,statusChangedAt,actions},audit};
}
/** Unmounted candidate repository. A route must first verify JWT/live session,
 * enforce enable/rate limits, and never expose server RPC credentials. */
export async function teacherBridge(ctx: DbContext, op: Operation): Promise<Record<string,unknown>> {
  const admin=['applications','decide','teacher_status','admin_proof','admin_roster','admin_detail'].includes(op.action);
  if (admin && (!isId(ctx.actorId)||ctx.env.PRIVATE_CLASSROOM_OWNER_ID?.toLowerCase()!==ctx.actorId)) throw new ApiError('forbidden');
  const entity='entityId' in op?op.entityId:null;
  const target='targetId' in op?op.targetId:null;
  if (entity!==null&&!isId(entity)||target!==null&&!isId(target)) throw new ApiError('invalid_request');
  const row=await privilegedDb(ctx).rpc<unknown>('review_teacher_bridge',{
    p_actor_id:ctx.actorId,p_session_id:ctx.sessionId,p_action:op.action,p_entity_id:entity,p_target_id:target,
    p_value:'value' in op?op.value:null,
  },{schema:'api',readOnly:['my_status','inbox','search_teachers','course_roster','admin_proof','admin_roster','admin_detail'].includes(op.action)});
  if (!isRow(row)||typeof row.status!=='string') throw invalid();
  if (row.status==='denied') throw new ApiError('forbidden');
  if (row.status==='unavailable') throw new ApiError('not_found');
  if (row.status==='invalid') throw new ApiError('invalid_request');
  if (row.status==='conflict') throw new ApiError('state_conflict');
  if(op.action==='admin_proof'){
    if(row.status!=='ok'||typeof row.expiresAtMs!=='number'||!Number.isSafeInteger(row.expiresAtMs)) throw invalid();
    return {status:'ok',expiresAtMs:row.expiresAtMs};
  }
  if(op.action==='admin_roster'||op.action==='admin_detail'){
    return parseAdminTeacherDirectory(row,op);
  }
  if(op.action==='course_roster'){
    if(row.status!=='ok'||!Array.isArray(row.items)||row.items.length>50) throw invalid();
    let last=op.value; const seen=new Set<string>();
    const items=row.items.map((r:unknown)=>{
      if(!isRow(r)||!isId(r.id)||!isId(r.invitee_id)||r.invitee_id===ctx.actorId||seen.has(r.invitee_id)||
        (last!==null&&r.id<=last)||typeof r.display_name!=='string'||[...r.display_name].length<1||
        [...r.display_name].length>100||/[\u0000-\u001f\u007f@]/.test(r.display_name)||
        (r.status!=='pending'&&r.status!=='accepted')||typeof r.eligible!=='boolean'||
        typeof r.created_at!=='string'||typeof r.expires_at!=='string'||
        !Number.isFinite(Date.parse(r.created_at))||!(Date.parse(r.expires_at)>Date.parse(r.created_at))||
        (r.status==='pending'?r.responded_at!==null:typeof r.responded_at!=='string'||!(Date.parse(r.responded_at)>=Date.parse(r.created_at)&&Date.parse(r.responded_at)<Date.parse(r.expires_at)))) throw invalid();
      last=r.id;seen.add(r.invitee_id);
      return {id:r.id,teacherId:r.invitee_id,displayName:r.display_name,status:r.status,eligible:r.eligible,createdAt:r.created_at,expiresAt:r.expires_at,respondedAt:r.responded_at};
    });
    if(row.nextCursor!==null&&(!isId(row.nextCursor)||items.length!==50||row.nextCursor!==last)) throw invalid();
    return {status:'ok',items,nextCursor:row.nextCursor};
  }
  if(op.action==='search_teachers'){
    if(row.status!=='ok'||!Array.isArray(row.items)||row.items.length>20) throw invalid();
    const seen=new Set<string>();
    const items=row.items.map((r:unknown)=>{
      if(!isRow(r)||!isId(r.id)||r.id===ctx.actorId||seen.has(r.id)||typeof r.display_name!=='string'||
        [...r.display_name].length<1||[...r.display_name].length>100||r.display_name.includes('@')) throw invalid();
      seen.add(r.id);
      return {id:r.id,displayName:r.display_name};
    });
    return {status:'ok',items};
  }
  if (op.action==='applications'||op.action==='inbox') {
    if(row.status!=='ok'||!Array.isArray(row.items)||row.items.length>100) throw invalid();
    const items=row.items.map((r:unknown)=>{
      if(!isRow(r)||!isId(r.id)) throw invalid();
      if(op.action==='applications'){
        if(!isId(r.applicant_id)||typeof r.display_name!=='string'||typeof r.requested_at!=='string') throw invalid();
        return {id:r.id,applicantId:r.applicant_id,displayName:r.display_name,requestedAt:r.requested_at};
      }
      if(!isId(r.workspace_id)||!isId(r.inviter_id)||typeof r.title!=='string'||typeof r.created_at!=='string'||typeof r.expires_at!=='string') throw invalid();
      return {id:r.id,workspaceId:r.workspace_id,inviterId:r.inviter_id,title:r.title,createdAt:r.created_at,expiresAt:r.expires_at};
    });
    return {status:'ok',items};
  }
  if(op.action==='my_status'){
    if(row.status==='none') return {status:'none'};
    if(row.status==='legacy_owner'){
      if(row.id!==undefined||typeof row.teacherStatus!=='string'||!['active','awaiting_review','revoked'].includes(row.teacherStatus)) throw invalid();
      return {status:'legacy_owner',teacherStatus:row.teacherStatus};
    }
    if(!['pending','approved','rejected','withdrawn'].includes(row.status)||!isId(row.id)
      ||(row.teacherStatus!==null&&!['active','suspended','revoked'].includes(String(row.teacherStatus)))) throw invalid();
    return {status:row.status,id:row.id,teacherStatus:row.teacherStatus};
  }
  if(op.action==='request'||op.action==='invite'){
    if(row.status!==(op.action==='request'?'pending':'ok')||!isId(row.id)) throw invalid();
    return {status:row.status,id:row.id};
  }
  const allowed=op.action==='decide'?['approved','rejected']:op.action==='teacher_status'?['active','suspended','revoked']:
    op.action==='respond'?['accepted','declined','expired']:['canceled','revoked'];
  if(!allowed.includes(row.status)) throw invalid();
  return {status:row.status};
}
