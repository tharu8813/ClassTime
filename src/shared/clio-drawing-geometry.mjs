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
// Pointer body language shared by the live cursor and the miniature preview:
// lean into horizontal travel and stretch a short trail behind the tip.
// Speed is normalised to 0..1 (about 1.6 px/ms is a fast flight).
export function cursorMotion(previous,next,dt=16.67){
  if(!previous||!next)return {tilt:0,heading:0,speed:0};
  const step=Math.max(1,dt),dx=next.x-previous.x,dy=next.y-previous.y;
  const speed=clamp(Math.hypot(dx,dy)/step/1.6,0,1);
  return {tilt:clamp(dx/step*9,-14,14),heading:Math.atan2(dy,dx)*180/Math.PI,speed};
}
// Writes --clio-tilt, --clio-speed and --clio-heading on the cursor element.
// Values ease toward the measured motion so a dropped frame does not jerk the
// pointer. A long gap (a new flight) restarts from rest instead of a jump.
export function createCursorBodyLanguage(element){
  let last=null,lastTime=null,tilt=0,speed=0,heading=0;
  const write=()=>{
    const style=element?.style;
    style?.setProperty?.('--clio-tilt',tilt.toFixed(2)+'deg');
    style?.setProperty?.('--clio-speed',speed.toFixed(3));
    style?.setProperty?.('--clio-heading',heading.toFixed(1)+'deg');
  };
  return {
    update(point,now=globalThis.performance?.now?.()??Date.now()){
      if(!point)return;
      if(last&&lastTime!==null&&now-lastTime<=120){
        const dt=clamp(now-lastTime,1,64),motion=cursorMotion(last,point,dt),k=1-Math.exp(-dt/70);
        tilt+=(motion.tilt-tilt)*k;speed+=(motion.speed-speed)*k;
        if(motion.speed>.04)heading=motion.heading;
      }
      last={x:point.x,y:point.y};lastTime=now;write();
    },
    settle(){last=null;lastTime=null;tilt=0;speed=0;write();},
    get state(){return {tilt,speed,heading};}
  };
}
export function localRect(rect,root){
  const b=root.getBoundingClientRect();
  return {x:rect.left-b.left-(root.clientLeft||0),y:rect.top-b.top-(root.clientTop||0),width:rect.width,height:rect.height};
}
