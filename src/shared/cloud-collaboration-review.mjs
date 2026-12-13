// Server permission DTO only. No role inference from local account or files.
export function collaborationCapabilities(item) {
  const raw=item?.permissions;
  const valid=Array.isArray(raw)&&raw.every(x=>['owner','edit','grade','clone'].includes(x))&&new Set(raw).size===raw.length;
  const p=new Set(valid?raw:[]);
  const owner=p.has('owner');
  const known=valid&&(owner||p.has('edit')||p.has('grade'))&&(!p.has('clone')||owner);
  return Object.freeze({
    scope:!known?'unknown':owner?'owned':'shared',
    label:!known?'권한 확인 필요':owner?'내 강의':'공동 관리 강의',
    open:known, edit:known&&p.has('edit'), grade:known&&p.has('grade'),
    invite:known&&owner&&p.has('edit'), remove:known&&owner&&p.has('edit'),
    clone:known&&owner&&p.has('clone'), export:known&&owner,
  });
}
export function filterCollaborationScope(items,scope) {
  return scope==='all'?items:items.filter(x=>collaborationCapabilities(x).scope===scope);
}
