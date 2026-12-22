/* One montage model for the page and the engine: what plays when, and where the picture sits in the frame.
   The live preview and the export both read their numbers from here, so what you see is what gets encoded.
   Pure functions only: no DOM, no files, every operation returns new objects. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.CreoTimeline=api;})(typeof globalThis!=='undefined'?globalThis:this,()=>{
 'use strict';

 /* ---------- Output frame ---------- */
 const ratios={'9:16':[9,16],'16:9':[16,9],'1:1':[1,1],'4:5':[4,5],'4:3':[4,3]};
 const resolutions=[720,1080,2160];
 const even=n=>Math.max(2,Math.round(n/2)*2);
 /** Pixels of an output format; `short` is the short side: 720, 1080 or 2160. */
 function frameSize(format,short=1080){
  const [a,b]=ratios[format]||ratios['9:16'],k=short/Math.min(a,b);
  return [even(a*k),even(b*k)];
 }

 const clamp=(v,min,max)=>Math.min(Math.max(v,min),max);
 const finite=(v,fallback)=>v!=null&&v!==''&&Number.isFinite(Number(v))?Number(v):fallback;

 /* ---------- Pieces of the main clip ----------
    A piece is a range of the source with its own speed; the order of the list is the order of playback. */
 const limits={minPiece:.1,maxPieces:60,minSpeed:.25,maxSpeed:4,maxZoom:4,maxTexts:20};
 const lengthOf=p=>(p.end-p.start)/(p.speed||1);
 function pieces(edit,duration){
  const d=Math.max(0,Number(duration)||0);
  const raw=Array.isArray(edit?.segments)&&edit.segments.length?edit.segments:[{start:edit?.start,end:edit?.end}];
  const list=[];
  for(const s of raw.slice(0,limits.maxPieces)){
   const start=clamp(finite(s?.start,0),0,d),end=clamp(finite(s?.end,d),0,d);
   if(end-start<Math.min(d,.05)-1e-9||end<=start)continue;
   list.push({start,end,speed:clamp(finite(s?.speed,1),limits.minSpeed,limits.maxSpeed)});
  }
  return list.length?list:[{start:0,end:d,speed:1}];
 }
 const mainLength=list=>list.reduce((sum,p)=>sum+lengthOf(p),0);
 /** Start of every piece on the montage. */
 function offsets(list){let at=0;return list.map(p=>{const from=at;at+=lengthOf(p);return from;});}
 /** Piece and source time shown at montage time `t` (0 is the start of the main clip). */
 function locate(list,t){
  let at=0;
  for(const [index,p] of list.entries()){
   const length=lengthOf(p),last=index===list.length-1;
   if(t<at+length-1e-6||last){const local=clamp(t-at,0,length);return {index,local,at,source:Math.min(p.end,p.start+local*p.speed)};}
   at+=length;
  }
  return {index:0,local:0,at:0,source:0};
 }
 /** Montage time of a source moment inside piece `index`. */
 function toMontage(list,index,source){
  const p=list[index];if(!p)return 0;
  return offsets(list)[index]+clamp((source-p.start)/p.speed,0,lengthOf(p));
 }
 const round3=n=>Math.round(n*1000)/1000;
 /** Cuts the piece under `t` in two. Returns null where a cut would leave a sliver. */
 function split(list,t){
  if(list.length>=limits.maxPieces)return null;
  const {index,source}=locate(list,t),p=list[index],cut=round3(source);
  if((cut-p.start)/p.speed<limits.minPiece||(p.end-cut)/p.speed<limits.minPiece)return null;
  return {list:[...list.slice(0,index),{...p,end:cut},{...p,start:cut},...list.slice(index+1)],index:index+1};
 }
 const removeAt=(list,index)=>list.length>1&&list[index]?list.filter((_,i)=>i!==index):null;
 function move(list,from,to){
  if(from===to||!list[from]||to<0||to>=list.length)return list;
  const next=[...list],[item]=next.splice(from,1);next.splice(to,0,item);return next;
 }
 /** New borders of one piece, kept inside the source and at least `minPiece` long. */
 function trim(list,index,{start,end},duration){
  const p=list[index];if(!p)return list;
  const min=Math.min(limits.minPiece*p.speed,duration);let a=start===undefined?p.start:start,b=end===undefined?p.end:end;
  if(start!==undefined)a=clamp(a,0,Math.max(0,b-min));
  if(end!==undefined)b=clamp(b,Math.min(duration,a+min),duration);
  return list.map((x,i)=>i===index?{...x,start:a,end:b}:x);
 }
 const setSpeed=(list,index,speed)=>list.map((p,i)=>i===index?{...p,speed:clamp(Number(speed)||1,limits.minSpeed,limits.maxSpeed)}:p);
 /** Stores the pieces in an edit. One plain piece stays a simple start/end trim, so older saved work keeps its shape. */
 function setPieces(edit,list){
  const next={...edit,start:Math.min(...list.map(p=>p.start)),end:Math.max(...list.map(p=>p.end))};
  if(list.length===1&&list[0].speed===1)delete next.segments;
  else next.segments=list.map(p=>({start:p.start,end:p.end,speed:p.speed}));
  return next;
 }
 /** True when the montage differs from the untouched source. */
 function isEdited(edit,duration){
  if(!edit)return false;
  const list=pieces(edit,duration),f=framing(edit);
  return list.length>1||list[0].speed!==1||list[0].start>.01||list[0].end<duration-.01||Boolean(edit.zones?.length)||Boolean(edit.texts?.length)||f.x!==.5||f.y!==.5||f.zoom!==1;
 }

 /* ---------- Layers around the main clip ---------- */
 const inFrames=(seconds,fps)=>fps?Math.round(seconds*fps)/fps:seconds;
 /** Intro clips in playing order; `limit` > 0 cuts the whole chain to that many seconds. */
 function introClips(intros,limit=0,fps=0){
  const list=[];let total=0;const max=limit>0?limit:Infinity;
  for(const [index,clip] of (intros||[]).entries()){
   const full=Number(clip?.duration)||0,left=max-total;
   if(left<(fps?.5/fps:.02))break;
   const length=inFrames(Math.min(full,left),fps);if(!(length>0))continue;
   list.push({index,id:clip.id,length,cut:length<full-1e-3});total+=length;
  }
  return list;
 }
 /** Tails repeat in order until `seconds` are filled; the last one may be cut. */
 function tailClips(tails,seconds,fps=0){
  const lengths=(tails||[]).map(t=>inFrames(Number(t?.duration)||0,fps)),usable=lengths.some(n=>n>0),list=[];
  let left=inFrames(Number(seconds)||0,fps);if(!usable)return list;
  for(let i=0;left>(fps?.5/fps:.02)&&list.length<5000;i=(i+1)%lengths.length){
   if(!(lengths[i]>0))continue;
   const length=Math.min(lengths[i],left);list.push({index:i,id:tails[i].id,length,cut:length<lengths[i]-1e-6});left-=length;
  }
  return list;
 }
 /** The whole result: intro, pieces of the main clip, tails. Times are seconds from the start of the result. */
 function build({settings={},edit=null,duration=0,intros=[],tails=[]}={}){
  const mode=settings.mode||'clean',items=[];let at=0;
  const add=item=>{items.push({...item,at});at+=item.length;};
  if(mode==='clean'&&settings.intro)for(const c of introClips(intros,settings.introSeconds))add({kind:'intro',index:c.index,id:c.id,from:0,to:c.length,speed:1,length:c.length});
  const mainAt=at,list=mode==='tiktok'?[{start:0,end:duration,speed:1}]:pieces(edit,duration);
  for(const [index,p] of list.entries())add({kind:'main',index,from:p.start,to:p.end,speed:p.speed,length:lengthOf(p)});
  const mainEnd=at;
  if(mode==='clean'&&settings.tailmix)for(const c of tailClips(tails,settings.tailSeconds))add({kind:'tail',index:c.index,id:c.id,from:0,to:c.length,speed:1,length:c.length});
  const tailSeconds=at-mainEnd;
  return {items,total:at,mainAt,mainEnd,tailSeconds,fade:tailSeconds>0?fadeLength(settings.fade,mainEnd-mainAt):0,pieces:list};
 }
 /** The main clip fades to black before the tails; a very short clip keeps at least 0.1 s of clear picture. */
 const fadeLength=(fade,length)=>Math.min(Number(fade)||0,Math.max(0,length-.1));
 /** Item playing at montage time `t`, with its source time. */
 function itemAt(plan,t){
  const items=plan.items;if(!items.length)return null;
  let i=items.findIndex(item=>t<item.at+item.length-1e-6);if(i<0)i=items.length-1;
  const item=items[i],local=clamp(t-item.at,0,item.length);
  return {i,item,local,source:Math.min(item.to,item.from+local*item.speed)};
 }

 /* ---------- Picture in the frame ----------
    `frame.x/y` is the point of the source that should stay in the middle (0…1), so one choice suits every format:
    a tall 9:16 and a square both follow the same face. When the picture is smaller than the frame (fields, blurred
    background) the same numbers place it between the edges: 0 is top/left, 1 is bottom/right. */
 function framing(edit){
  const f=edit?.frame||{};
  return {x:clamp(finite(f.x,.5),0,1),y:clamp(finite(f.y,.5),0,1),zoom:clamp(finite(f.zoom,1),1,limits.maxZoom)};
 }
 const place=(size,out,focus)=>size<=out?(out-size)*focus:-clamp(focus*size-out/2,0,size-out);
 /** Rectangle of the whole source picture in output pixels; parts outside the frame are cut off.
     `crop` (percent per side) additionally zooms the finished frame around its centre. */
 function placement({scale='crop',source,out,frame,crop=0}){
  const [sw,sh]=source,[w,h]=out,f=framing({frame});
  let kx=w/sw,ky=h/sh;
  if(scale!=='stretch')kx=ky=scale==='crop'?Math.max(kx,ky):Math.min(kx,ky);
  const pw=sw*kx*f.zoom,ph=sh*ky*f.zoom;
  let rect={x:place(pw,w,f.x),y:place(ph,h,f.y),w:pw,h:ph};
  if(crop>0){const k=1/(1-crop*2/100);rect={x:w/2+(rect.x-w/2)*k,y:h/2+(rect.y-h/2)*k,w:pw*k,h:ph*k};}
  return rect;
 }
 /** Focus after dragging the picture by dx, dy output pixels. */
 function drag({scale,source,out,frame},dx,dy){
  const f=framing({frame}),rect=placement({scale,source,out,frame});
  const shift=(size,outSize,focus,delta)=>{
   if(Math.abs(size-outSize)<.5)return focus;
   if(size<outSize)return clamp(focus+delta/(outSize-size),0,1);
   const half=outSize/2/size;return clamp(clamp(focus,half,1-half)-delta/size,half,1-half);
  };
  return {...f,x:shift(rect.w,out[0],f.x,dx),y:shift(rect.h,out[1],f.y,dy)};
 }

 /* ---------- Blur zones ----------
    New zones are stored in fractions of the source picture (`zoneSpace: 'source'`) and follow it through every format
    and zoom. Zones of older projects are fractions of the output frame and stay readable. */
 function zoneRects(edit,rect,[w,h]){
  const list=[],source=edit?.zoneSpace==='source';
  for(const z of edit?.zones||[]){
   let x=source?rect.x+z.x*rect.w:z.x*w,y=source?rect.y+z.y*rect.h:z.y*h;
   const x2=Math.min(w,x+(source?z.w*rect.w:z.w*w)),y2=Math.min(h,y+(source?z.h*rect.h:z.h*h));x=Math.max(0,x);y=Math.max(0,y);
   if(x2-x>=2&&y2-y>=2)list.push({x,y,w:x2-x,h:y2-y});
  }
  return list;
 }
 /** Converts old output-space zones to source space for the frame they were drawn in. */
 function zonesToSource(edit,rect,[w,h]){
  if(!edit?.zones?.length||edit.zoneSpace==='source')return {...edit,zoneSpace:'source'};
  const zones=edit.zones.map(z=>{
   const x=clamp((z.x*w-rect.x)/rect.w,0,1),y=clamp((z.y*h-rect.y)/rect.h,0,1);
   return {x,y,w:clamp(z.w*w/rect.w,.002,1-x||.002),h:clamp(z.h*h/rect.h,.002,1-y||.002)};
  });
  return {...edit,zones,zoneSpace:'source'};
 }
 /** Blur strength is defined for a 720 px frame, so the same number looks the same at any resolution. */
 const blurSigma=(strength,[w,h])=>(Number(strength)||18)*Math.min(w,h)/720;

 return {ratios,resolutions,limits,frameSize,lengthOf,pieces,mainLength,offsets,locate,toMontage,split,removeAt,move,trim,setSpeed,setPieces,isEdited,introClips,tailClips,build,fadeLength,itemAt,framing,placement,drag,zoneRects,zonesToSource,blurSigma};
});
