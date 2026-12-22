// The montage model shared by the live preview and the export.
const test=require('node:test'),assert=require('node:assert/strict');
const T=require('../src/shared/creo-timeline.js');
const near=(a,b,e=1e-6)=>assert.ok(Math.abs(a-b)<=e,a+' ≈ '+b);

test('output frames follow the format and the chosen short side',()=>{
 assert.deepEqual(T.frameSize('9:16'),[1080,1920]);assert.deepEqual(T.frameSize('16:9'),[1920,1080]);assert.deepEqual(T.frameSize('1:1'),[1080,1080]);
 assert.deepEqual(T.frameSize('4:5'),[1080,1350]);assert.deepEqual(T.frameSize('4:3'),[1440,1080]);
 assert.deepEqual(T.frameSize('4:5',720),[720,900]);assert.deepEqual(T.frameSize('9:16',2160),[2160,3840]);
});

test('an old start/end trim and a list of pieces are read the same way',()=>{
 assert.deepEqual(T.pieces(null,10),[{start:0,end:10,speed:1}]);
 assert.deepEqual(T.pieces({start:2,end:5},10),[{start:2,end:5,speed:1}]);
 assert.deepEqual(T.pieces({start:0,end:9,segments:[{start:4,end:6,speed:2},{start:0,end:1}]},10),[{start:4,end:6,speed:2},{start:0,end:1,speed:1}]);
 assert.deepEqual(T.pieces({segments:[{start:4,end:4}]},10),[{start:0,end:10,speed:1}],'an empty list falls back to the whole clip');
 assert.equal(T.pieces({segments:[{start:0,end:20,speed:99}]},10)[0].speed,4);
});

test('cutting, moving, trimming and speeding up pieces',()=>{
 const whole=T.pieces(null,10),cut=T.split(whole,4);
 assert.deepEqual(cut,{list:[{start:0,end:4,speed:1},{start:4,end:10,speed:1}],index:1});
 assert.equal(T.split(whole,.02),null,'no slivers');assert.equal(T.split(cut.list,4),null,'no cut on an existing border');
 const fast=T.setSpeed(cut.list,1,2);near(T.mainLength(fast),7);
 const at=T.locate(fast,5);assert.equal(at.index,1);near(at.source,6);near(T.toMontage(fast,1,6),5);
 const again=T.split(fast,5);assert.deepEqual(again.list.map(p=>[p.start,p.end]),[[0,4],[4,6],[6,10]]);
 assert.deepEqual(T.move(again.list,2,0).map(p=>p.start),[6,0,4]);assert.equal(T.removeAt([whole[0]],0),null,'the last piece stays');
 assert.deepEqual(T.trim(cut.list,1,{end:50},10)[1],{start:4,end:10,speed:1});near(T.trim(cut.list,1,{start:9.99},10)[1].start,9.9);
 near(T.trim(cut.list,1,{start:1},10)[1].start,1,0,'a piece can grow back over its neighbour\'s source range');
 const edit=T.setPieces({zones:[]},cut.list);assert.equal(edit.segments.length,2);assert.equal(edit.start,0);assert.equal(edit.end,10);
 assert.equal('segments' in T.setPieces(edit,[{start:1,end:3,speed:1}]),false,'one plain piece is an ordinary trim');
 assert.equal(T.isEdited({start:0,end:10,zones:[]},10),false);assert.equal(T.isEdited(edit,10),true);assert.equal(T.isEdited({start:0,end:10,frame:{x:.3}},10),true);
});

test('the result is intro, pieces, then tails in a loop up to the chosen length',()=>{
 const plan=T.build({settings:{mode:'clean',intro:true,introSeconds:3,tailmix:true,tailSeconds:12,fade:1.5},edit:{segments:[{start:0,end:4,speed:2},{start:6,end:9}]},duration:10,intros:[{id:'i1',duration:2},{id:'i2',duration:8}],tails:[{id:'t1',duration:5},{id:'t2',duration:4}]});
 assert.deepEqual(plan.items.map(i=>[i.kind,i.id||i.index,i.length]),[['intro','i1',2],['intro','i2',1],['main',0,2],['main',1,3],['tail','t1',5],['tail','t2',4],['tail','t1',3]]);
 assert.equal(plan.mainAt,3);assert.equal(plan.mainEnd,8);assert.equal(plan.total,20);assert.equal(plan.fade,1.5);
 const hit=T.itemAt(plan,3.5);assert.equal(hit.item.kind,'main');near(hit.source,1);
 assert.equal(T.itemAt(plan,99).item.id,'t1');
 assert.equal(T.build({settings:{mode:'unique',tailmix:true,intro:true},duration:10,tails:[{id:'t',duration:5}]}).total,10,'variants have no layers');
 assert.equal(T.build({settings:{mode:'tiktok'},edit:{start:2,end:3},duration:10}).total,10,'TikTok re-encodes the whole file');
 const frames=T.tailClips([{id:'a',duration:1.01}],3,30);near(frames.reduce((n,c)=>n+c.length,0),3);assert.ok(frames.every(c=>Math.abs(c.length*30-Math.round(c.length*30))<1e-6));
 assert.deepEqual(T.tailClips([],60),[]);assert.deepEqual(T.tailClips([{id:'a',duration:0}],60),[]);
});

test('the picture is placed by its focus point and stays over the frame',()=>{
 const wide=[1920,1080],tall=[1080,1920],square=[1080,1080];
 const centre=T.placement({scale:'crop',source:wide,out:tall});near(centre.h,1920);near(centre.w,3413.333,.01);near(centre.x,-(3413.333-1080)/2,.01);
 for(const out of [tall,square]){const r=T.placement({scale:'crop',source:wide,out,frame:{x:.3,y:.5}});near((out[0]/2-r.x)/r.w,.3,1e-6);}
 const edge=T.placement({scale:'crop',source:wide,out:tall,frame:{x:0,y:.5}});near(edge.x,0);
 const fields=T.placement({scale:'letterbox',source:wide,out:tall});near(fields.w,1080);near(fields.y,(1920-607.5)/2);
 near(T.placement({scale:'letterbox',source:wide,out:tall,frame:{x:.5,y:0}}).y,0);
 const stretched=T.placement({scale:'stretch',source:wide,out:tall});assert.deepEqual([stretched.x,stretched.y,stretched.w,stretched.h],[0,0,1080,1920]);
 const cropped=T.placement({scale:'stretch',source:wide,out:tall,crop:1});near(cropped.w,1080/.98,.001);near(cropped.x,-(1080/.98-1080)/2,.001);
 const dragged=T.drag({scale:'crop',source:wide,out:tall,frame:{x:.5,y:.5,zoom:1}},341.3333,50);near(dragged.x,.4,1e-4);near(dragged.y,.5,1e-6,'no free room vertically');
 assert.ok(T.drag({scale:'crop',source:wide,out:tall,frame:{x:.5,y:.5}},1e6,0).x>=1080/2/3413.34-1e-6);
 near(T.drag({scale:'letterbox',source:wide,out:tall,frame:{x:.5,y:.5}},0,-1e4).y,0);
});

test('blur zones stick to the source picture, old zones keep their place in the frame',()=>{
 const out=[1080,1920],rect=T.placement({scale:'crop',source:[1920,1080],out});
 const zone=T.zoneRects({zoneSpace:'source',zones:[{x:.45,y:.4,w:.1,h:.1}]},rect,out)[0];
 near(zone.x,rect.x+.45*rect.w);near(zone.h,192);
 assert.deepEqual(T.zoneRects({zones:[{x:.1,y:.1,w:.2,h:.2}]},rect,out),[{x:108,y:192,w:216,h:384}]);
 assert.deepEqual(T.zoneRects({zoneSpace:'source',zones:[{x:0,y:0,w:.05,h:.1}]},rect,out),[],'a zone outside the crop disappears');
 const moved=T.zonesToSource({zones:[{x:.1,y:.1,w:.2,h:.2}]},rect,out),back=T.zoneRects(moved,rect,out)[0];
 near(back.x,108,.01);near(back.y,192,.01);near(back.w,216,.01);near(back.h,384,.01);
 near(T.blurSigma(18,[1080,1920]),27);
});
