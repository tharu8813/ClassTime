// Shared geometry in CSS pixels: both the live editor and miniature preview
// use the same drawing path, connector endpoints and cursor tip.
export const NOTE_MOTION=Object.freeze({approach:400,outline:650,linkApproach:300,link:420,caret:300});
export const RELATION_MOTION=Object.freeze({approach:380,draw:650});
const clamp=(n,lo,hi)=>Math.max(lo,Math.min(hi,n));
export function rectanglePoint(rect,progress){
  const w=Math.max(0,rect.width),h=Math.max(0,rect.height),d=clamp(progress,0,1)*2*(w+h);
  if(d<=w)return {x:rect.x+d,y:rect.y};
  if(d<=w+h)return {x:rect.x+w,y:rect.y+d-w};
  if(d<=2*w+h)return {x:rect.x+2*w+h-d,y:rect.y+h};
  return {x:rect.x,y:rect.y+2*(w+h)-d};
}
export function rectanglePath(r){return 'M '+r.x+' '+r.y+' h '+r.width+' v '+r.height+' h '+(-r.width)+' Z';}
export function interpolatePoint(a,b,p){return {x:a.x+(b.x-a.x)*p,y:a.y+(b.y-a.y)*p};}
function axisPair(a,b,c,d){
  if(b<c)return [b,c];
  if(d<a)return [a,d];
  const middle=(Math.max(a,c)+Math.min(b,d))/2;return [middle,middle];
}
// Connect the closest facing edges, not arbitrary corners or text baselines.
// For overlapping rectangles (e.g. a manually dragged note), suppress a zero-length link.
export function noteConnector(rectangles,note){
  let best=null;
  for(const r of rectangles){
    const [ax,bx]=axisPair(r.x,r.x+r.width,note.x,note.x+note.width);
    const [ay,by]=axisPair(r.y,r.y+r.height,note.y,note.y+note.height);
    const length=Math.hypot(bx-ax,by-ay);
    if(!best||length<best.length)best={from:{x:ax,y:ay},to:{x:bx,y:by},length};
  }
  return best&&best.length>0?best:null;
}
export function paintNoteConnector(line,link,progress=1){
  line.hidden=!link||progress<=0;
  if(line.hidden)return;
  line.style.left=link.from.x+'px';line.style.top=link.from.y+'px';
  line.style.width=(link.length*clamp(progress,0,1))+'px';
  line.style.transform='rotate('+Math.atan2(link.to.y-link.from.y,link.to.x-link.from.x)+'rad)';
}
// Use the physical outside edge of each selection. Curve outward into the
// available gutter, not over the highlighted code. Use a common CSS-pixel space.
// Split the exact cubic at t with de Casteljau. The partial path and cursor
// share the same endpoint, avoiding any mismatch caused by dash lengths.
export function relationStroke(a,b,width,progress=1){
  const t=clamp(progress,0,1);
  const x=Math.max(a.x,b.x,Math.min(width-3,Math.max(a.x,b.x)+26));
  const c1={x,y:a.y},c2={x,y:b.y};
  const ab=interpolatePoint(a,c1,t),bc=interpolatePoint(c1,c2,t),cd=interpolatePoint(c2,b,t);
  const abc=interpolatePoint(ab,bc,t),bcd=interpolatePoint(bc,cd,t);
  const tip=interpolatePoint(abc,bcd,t);
  return {path:'M '+a.x+' '+a.y+' C '+ab.x+' '+ab.y+', '+abc.x+' '+abc.y+', '+tip.x+' '+tip.y,tip};
}
export function relationPath(a,b,width){return relationStroke(a,b,width).path;}
export function localRect(rect,root){
  const b=root.getBoundingClientRect();
  return {x:rect.left-b.left-(root.clientLeft||0),y:rect.top-b.top-(root.clientTop||0),width:rect.width,height:rect.height};
}
