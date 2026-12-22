// The export pipeline of «Подготовка»: parallel chunks, montage pieces, cache, texts, colours. Real FFmpeg.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {spawn}=require('node:child_process');
const {Engine}=require('../src/server/creo-engine.cjs'),F=require('../src/server/creo-filters.cjs'),R=require('../src/server/creo-render.cjs'),T=require('../src/shared/creo-timeline.js'),P=require('../src/shared/creo-profiles.js');
const root=path.resolve(__dirname,'..');
const LEVELS=50,STEP=4; // every source frame has its own grey level, so a decoded frame tells its number (mod 50)

const pipe=(engine,args)=>new Promise((ok,fail)=>{const p=spawn(engine.ffmpeg,['-hide_banner','-nostdin','-loglevel','error',...args],{windowsHide:true});const b=[];let err='';p.stdout.on('data',x=>b.push(x));p.stderr.on('data',x=>err+=x);p.on('error',fail);p.on('close',c=>c?fail(Error(err)):ok(Buffer.concat(b)));});
const levels=async(engine,file)=>[...await pipe(engine,['-i',file,'-an','-vf','crop=iw/4:ih/4,scale=1:1:flags=area','-pix_fmt','gray','-f','rawvideo','pipe:1'])].map(v=>Math.max(0,Math.round((16+v*219/255-20)/STEP))); // grey 0…255 back to limited range
const packets=async(engine,file)=>JSON.parse(await engine.run('ffprobe',['-v','error','-select_streams','v:0','-show_entries','packet=pts_time','-of','json',file])).packets.map(p=>Number(p.pts_time)).sort((a,b)=>a-b);

async function setup(name){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'creomaker-render-'+name+'-')),engine=new Engine(root);
 engine.hardwarePromise=Promise.resolve({available:[],preferred:'libx264',order:['libx264']});engine.cores=12;engine.shortestChunk=1;
 const counter=(file,rate,seconds)=>engine.run('ffmpeg',['-y','-f','lavfi','-i',`color=black:s=320x240:r=${rate}:d=${seconds},format=yuv420p,geq=lum='20+${STEP}*mod(N,${LEVELS})':cb=128:cr=128`,'-f','lavfi','-i',`aevalsrc='0.5*sin(2*PI*1000*t)*lt(mod(t,1),0.1)':s=44100:d=${seconds}`,'-c:v','libx264','-preset','ultrafast','-crf','4','-g','40','-color_range','tv','-pix_fmt','yuv420p','-c:a','aac','-shortest',file]);
 const media=new Map(),add=(id,file)=>media.set(id,{id,name:path.basename(file),path:file});
 return {dir,engine,counter,add,resolve:id=>media.get(id),done:()=>fs.rm(dir,{recursive:true,force:true})};
}
const plain={formats:['4:3'],resolution:720,tailmix:false,musicMix:false,signalChange:false,verifyResults:false,crf:8,preset:'ultrafast'};

test('Actual FFmpeg: chunks, cuts and speed give exactly the frames of an uncut encode',{timeout:120000},async()=>{
 const x=await setup('frames');
 try{
  const source=path.join(x.dir,'counter.mp4');await x.counter(source,30,4);x.add('a',source);
  let encodes=0;const run=x.engine.run.bind(x.engine);x.engine.run=(tool,args,o)=>{if(args.includes('-c:v')&&tool==='ffmpeg')encodes++;return run(tool,args,o);};
  const render=async(name,settings,edit)=>{encodes=0;const out=await x.engine.process({settings:{...plain,...settings},inputs:['a'],edits:{a:edit}},x.resolve,path.join(x.dir,name));return path.join(x.dir,name,out[0].name);};
  const whole=await render('whole',{},{});assert.equal(encodes,4,'a 4 s clip is encoded in four chunks');
  assert.deepEqual(await levels(x.engine,whole),Array.from({length:120},(_,i)=>i%LEVELS));
  const times=await packets(x.engine,whole);assert.equal(times.length,120);
  times.forEach((t,i)=>assert.ok(Math.abs(t-i/30)<.002,'frame '+i+' at '+t));
  // Three pieces: out of order, one twice as fast, one half as fast.
  const edit={segments:[{start:2,end:3,speed:1},{start:0,end:1,speed:2},{start:3.5,end:4,speed:.5}]};
  const montage=await levels(x.engine,await render('montage',{},edit));
  const expected=[...Array.from({length:30},(_,i)=>60+i),...Array.from({length:15},(_,i)=>i*2),...Array.from({length:30},(_,i)=>105+Math.floor(i/2))].map(n=>n%LEVELS);
  assert.equal(montage.length,75);
  // Half-frame positions may round either way (±1 frame) in slow and fast pieces; the plain piece is exact.
  assert.deepEqual(montage.slice(0,30),expected.slice(0,30));
  montage.forEach((v,i)=>assert.ok([0,1,LEVELS-1].includes((v-expected[i]+LEVELS)%LEVELS),'frame '+i+': '+v+' instead of '+expected[i]));
 }finally{await x.done();}
});

test('Actual FFmpeg: 24 fps stays 24, 60 becomes an even 30, chunk borders hide no frames',{timeout:120000},async()=>{
 const x=await setup('rates');
 try{
  const film=path.join(x.dir,'film.mp4'),fast=path.join(x.dir,'fast.mp4');await Promise.all([x.counter(film,24,3),x.counter(fast,60,3)]);x.add('film',film);x.add('fast',fast);
  const render=async(name,id,settings)=>{const out=await x.engine.process({settings:{...plain,...settings},inputs:[id]},x.resolve,path.join(x.dir,name));return path.join(x.dir,name,out[0].name);};
  const a=await render('film','film',{});assert.equal((await x.engine.probe(a)).frameRate,24);assert.deepEqual(await levels(x.engine,a),Array.from({length:72},(_,i)=>i%LEVELS));
  const b=await levels(x.engine,await render('fast','fast',{})),steps=b.slice(1).map((v,i)=>(v-b[i]+LEVELS)%LEVELS);
  assert.equal(b.length,90);assert.ok(steps.every(s=>s===2),'every second frame: '+steps);
  const c=await render('fast-quality','fast',{quality:true});assert.equal((await x.engine.probe(c)).frameRate,60);assert.equal((await levels(x.engine,c)).length,180);
  // 24 → 30 needs repeated frames; the pattern must be the same with one chunk and with several.
  const many=await levels(x.engine,await render('film30','film',{outputFps:30}));x.engine.shortestChunk=60;const one=await levels(x.engine,await render('film30-one','film',{outputFps:30}));
  assert.equal(many.length,90);assert.deepEqual(many,one);
 }finally{await x.done();}
});

test('Actual FFmpeg: picture and sound stay together through intro, pieces and tails',{timeout:120000},async()=>{
 const x=await setup('sync');
 try{
  const clip=path.join(x.dir,'clip.mp4'),intro=path.join(x.dir,'intro.mp4'),tail=path.join(x.dir,'tail.mp4');
  await Promise.all([x.counter(clip,30,5),x.counter(intro,30,2.013),x.counter(tail,30,2.75)]);for(const [id,file] of [['clip',clip],['intro',intro],['tail',tail]])x.add(id,file);
  const out=await x.engine.process({settings:{...plain,tailmix:true,tailSeconds:7,fade:0,intro:true},inputs:['clip'],intros:['intro'],tails:['tail'],edits:{clip:{segments:[{start:0,end:2.5},{start:1,end:4}]}}},x.resolve,path.join(x.dir,'out'));
  const file=path.join(x.dir,'out',out[0].name),video=await levels(x.engine,file),pcm=await pipe(x.engine,['-i',file,'-vn','-ac','1','-ar','8000','-f','f32le','pipe:1']);
  const tailFrames=Math.round((await x.engine.probe(tail)).videoDuration*30),loop=tailFrames/30;
  // Intro 60 frames, clip 165 frames, tails 210 frames in repeats of `tailFrames`.
  assert.equal(video.length,60+165+210);assert.ok(Math.abs(out[0].duration-14.5)<.05,'duration '+out[0].duration);
  const loud=t=>{const i=Math.round(t*8000);let e=0;for(let k=i;k<i+160;k++)e+=Math.abs(pcm.readFloatLE(k*4)||0);return e/160;};
  // A beep starts at every whole second of a source; look for it where the montage puts that second.
  for(const at of [0,1,2,3,4,2+2.5,2+2.5+1,2+2.5+2,7.5,8.5,9.5,7.5+loop+1,7.5+loop,7.5+2*loop]){assert.ok(loud(at+.03)>.1,'beep at '+at+': '+loud(at+.03));if(at>.1&&![7.5,4.5,7.5+loop,7.5+2*loop].includes(at))assert.ok(loud(at-.05)<.02,'silence before '+at);}
  assert.equal(video[60],0,'the clip starts on its first frame');assert.equal(video[60+75],30,'the second piece starts at 1 s');assert.equal(video[60+165],0);assert.equal(video[60+165+tailFrames],0,'the tail repeats from its start');
 }finally{await x.done();}
});

test('Actual FFmpeg: sound stays under the picture when speed and pitch change',{timeout:120000},async()=>{
 const x=await setup('lips');
 // Start of every beep in ms, compared with the moment where the montage puts that second of the source.
 const offsets=async(file,speed)=>{const pcm=await pipe(x.engine,['-i',file,'-vn','-ac','1','-ar','8000','-f','f32le','pipe:1']),starts=[];let last=-1e9;
  for(let i=0;i<pcm.length/4;i++)if(Math.abs(pcm.readFloatLE(i*4))>.12){if(i-last>1600)starts.push(i/8000);last=i;}
  return starts.map((t,i)=>Math.round((t-i/speed)*1000));};
 try{
  const clip=path.join(x.dir,'clip.mp4');await x.counter(clip,30,5);x.add('clip',clip);
  const render=async(name,settings,edit={})=>{const out=await x.engine.process({settings:{...plain,...settings},inputs:['clip'],tails:['clip'],edits:{clip:edit}},x.resolve,path.join(x.dir,name));return path.join(x.dir,name,out[0].name);};
  const late=async(name,file,speed,count)=>{const list=(await offsets(file,speed)).slice(0,count);assert.equal(list.length,count,name+': '+list);assert.ok(list.every(ms=>Math.abs(ms)<=16),name+' · ms: '+list);};
  await late('pitch',await render('pitch',{signalChange:true,signalPitch:5,tailmix:true,tailSeconds:5,fade:0}),1,10);
  await late('fast piece',await render('fast',{signalChange:true,signalPitch:2,tailmix:true,tailSeconds:2,fade:0},{segments:[{start:0,end:5,speed:1.25}]}),1.25,5);
  await late('variant',await render('variant',{mode:'unique',copies:1,speed:0,pitch:10,signalChange:true,signalPitch:3}),1,5);
 }finally{await x.done();}
});

test('Actual FFmpeg: stretched pixels come out in the right shape, camera files are accepted',{timeout:120000},async()=>{
 const x=await setup('pixels');
 try{
  // 160 × 240 stored pixels shown as 320 × 240, with a box that is square on the screen.
  const clip=path.join(x.dir,'CAMERA.MTS');await x.engine.run('ffmpeg',['-y','-f','lavfi','-i','color=black:s=160x240:r=30:d=1,drawbox=x=60:y=80:w=40:h=80:color=white:t=fill,setsar=2','-c:v','libx264','-preset','ultrafast','-crf','4','-pix_fmt','yuv420p',clip]);x.add('a',clip);
  const probe=await x.engine.probe(clip);assert.deepEqual([probe.displayWidth,probe.displayHeight,probe.frameWidth,probe.frameHeight],[320,240,160,240]);
  const box=async(name,settings)=>{const [out]=await x.engine.process({settings:{...plain,...settings},inputs:['a']},x.resolve,path.join(x.dir,name)),file=path.join(x.dir,name,out.name);
   const {width,height}=await x.engine.probe(file),frame=await pipe(x.engine,['-i',file,'-frames:v','1','-pix_fmt','gray','-f','rawvideo','pipe:1']);
   const row=frame.subarray(width*(height>>1),width*((height>>1)+1)),bright=[...row].filter(v=>v>128).length,tall=Array.from({length:height},(_,y)=>frame[y*width+(width>>1)]).filter(v=>v>128).length;return {size:width+'x'+height,bright,tall};};
  for(const [name,settings,size,side] of [['crop',{},'960x720',240],['blur',{formats:['1:1'],scale:'blur'},'720x720',180],['variant',{mode:'unique',copies:1,uniqueNoise:0,rotate:0,zoom:0,blur:0,flip:false},'320x240',80],['tiktok',{mode:'tiktok',tiktokBitrate:4000},'320x240',80]]){
   const got=await box(name,settings);assert.equal(got.size,size,name);assert.ok(Math.abs(got.bright-side)<=4&&Math.abs(got.tall-side)<=4,name+': '+JSON.stringify(got));}
  assert.ok(P.accepts('inputs','A.MTS')&&P.accepts('music','a.OPUS')&&!P.accepts('tails','a.jpg')&&!P.accepts('inputs','notes.txt')&&!P.accepts('inputs','._clip.mp4'));
 }finally{await x.done();}
});

test('Actual FFmpeg: a second export reuses parts, one broken file does not stop the others',{timeout:120000},async()=>{
 const x=await setup('cache');
 try{
  x.engine.cacheDir=path.join(x.dir,'cache');
  const clip=path.join(x.dir,'clip.mp4'),tail=path.join(x.dir,'tail.mp4'),broken=path.join(x.dir,'broken.mp4');await Promise.all([x.counter(clip,30,2),x.counter(tail,30,1)]);await fs.writeFile(broken,'not a video');
  for(const [id,file] of [['clip',clip],['tail',tail],['broken',broken]])x.add(id,file);
  let encodes=0;const run=x.engine.run.bind(x.engine);x.engine.run=(tool,args,o)=>{if(args.includes('-c:v')&&tool==='ffmpeg')encodes++;return run(tool,args,o);};
  const request={settings:{...plain,formats:['4:3','1:1'],tailmix:true,tailSeconds:2.5,fade:.2},inputs:['clip'],tails:['tail']};
  const first=await x.engine.process(request,x.resolve,path.join(x.dir,'one'));assert.equal(first.length,2);assert.equal(encodes,2+2,'two chunks for both formats together, one tail per format');
  encodes=0;const second=await x.engine.process({...request,settings:{...request.settings,videoVolume:50}},x.resolve,path.join(x.dir,'two'));
  assert.equal(encodes,0,'only the sound changed');assert.ok(Math.abs(second[0].duration-4.5)<.05);
  encodes=0;await x.engine.process({...request,settings:{...request.settings,formats:['1:1'],scale:'letterbox'}},x.resolve,path.join(x.dir,'three'));assert.equal(encodes,2,'new framing encodes the clip again, the tail is still there');
  assert.ok((await fs.readdir(x.engine.cacheDir)).every(name=>/^[a-f0-9]{40}\.mp4$/.test(name)),'no half-written parts stay');
  let last;await assert.rejects(x.engine.process({...request,inputs:['clip','broken'],settings:{...request.settings,formats:['1:1']}},x.resolve,path.join(x.dir,'four'),{onUpdate:u=>{last=u;}}),/1 из 2.*broken\.mp4.*Остальные файлы сохранены/s);
  assert.equal(last.outputs.length,1);assert.equal((await fs.readdir(path.join(x.dir,'four'))).length,1);assert.deepEqual((await fs.readdir(x.dir)).filter(n=>n.startsWith('.creomaker-work')),[]);
  const cache=new R.PartCache(x.engine.cacheDir,1);await cache.prune();assert.equal((await fs.readdir(x.engine.cacheDir)).length,0,'the size limit is kept');
 }finally{await x.done();}
});

test('Actual FFmpeg: temporary files that Windows does not give back do not spoil a finished export',{timeout:120000},async()=>{
 const x=await setup('busy'),rm=fs.rm;
 try{
  const clip=path.join(x.dir,'clip.mp4');await x.counter(clip,30,1);x.add('clip',clip);
  const working=file=>path.basename(String(file)).startsWith('.creomaker-work-');
  for(const [name,answer] of [['locked',()=>Promise.reject(Object.assign(Error('EBUSY'),{code:'EBUSY'}))],['slow',()=>new Promise(()=>{})]])for(const mode of ['clean','tiktok']){
   fs.rm=(file,options)=>working(file)?answer():rm(file,options);
   const out=path.join(x.dir,name+'-'+mode),done=await x.engine.process({settings:{...plain,mode},inputs:['clip']},x.resolve,out);
   assert.equal(done.length,1,name+' '+mode);assert.deepEqual(await fs.readdir(out),[done[0].name]);
  }
 }finally{fs.rm=rm;await x.done();}
});

test('Actual FFmpeg: framing, blurred background, zones and texts land where the preview shows them',{timeout:120000},async()=>{
 const x=await setup('frame');
 try{
  // Left third red, middle green, right third blue; a wide picture for a tall frame.
  const clip=path.join(x.dir,'bars.mp4'),text=path.join(x.dir,'text.png');
  await x.engine.run('ffmpeg',['-y','-f','lavfi','-i','color=red:s=640x360:r=30:d=1','-f','lavfi','-i','color=lime:s=640x360:r=30:d=1','-f','lavfi','-i','color=blue:s=640x360:r=30:d=1','-filter_complex','[0][1][2]hstack=inputs=3','-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p',clip]);
  await x.engine.run('ffmpeg',['-y','-f','lavfi','-i','color=white:s=100x60,format=rgba','-frames:v','1',text]);x.add('a',clip);
  const pixel=async(file,px,py,t=.1)=>[...await pipe(x.engine,['-ss',String(t),'-i',file,'-an','-frames:v','1','-vf',`crop=4:4:${px}:${py},scale=1:1:flags=area`,'-pix_fmt','rgb24','-f','rawvideo','pipe:1'])];
  const render=async(name,settings,edit)=>{const out=await x.engine.process({settings:{...plain,formats:['9:16'],...settings},inputs:['a'],edits:{a:edit}},x.resolve,path.join(x.dir,name),{resolveOverlay:()=>text});return path.join(x.dir,name,out[0].name);};
  const main=([r,g,b])=>r>150&&g<110&&b<110?'red':g>150&&r<110&&b<110?'green':b>150&&r<110&&g<110?'blue':r>200&&g>200&&b>200?'white':[r,g,b].join();
  assert.equal(main(await pixel(await render('centre',{},{}),360,640)),'green');
  assert.equal(main(await pixel(await render('left',{},{frame:{x:.15,y:.5,zoom:1}}),360,640)),'red');
  assert.equal(main(await pixel(await render('zoom',{scale:'letterbox'},{frame:{x:.9,y:.5,zoom:4}}),360,640)),'blue');
  const blur=await render('blur',{scale:'blur'},{});assert.equal(main(await pixel(blur,60,640)),'red','the whole picture is in the middle');
  const [r,g,b]=await pixel(blur,360,60);assert.ok(g>90&&r<90&&b<90,'the background repeats the picture: '+[r,g,b]);
  assert.equal((await pixel(await render('fields',{scale:'letterbox'},{}),360,60)).every(v=>v<12),true);
  const texts={overlays:{'9:16':[{image:'0'.repeat(40),x:310,y:900,start:.4,end:.8}]}},titled=await render('text',{},texts);
  assert.deepEqual([main(await pixel(titled,358,928,.1)),main(await pixel(titled,358,928,.6)),main(await pixel(titled,358,928,.9))],['green','white','green'],'the text appears only in its time');
  // A blur zone on the border between red and green mixes the colours there.
  const zoned=await render('zone',{scale:'stretch'},{zoneSpace:'source',strength:40,zones:[{x:.2833,y:.4,w:.1,h:.2}]}),[zr,zg]=await pixel(zoned,238,640),[ur,ug]=await pixel(zoned,228,200);
  assert.ok(zr>60&&zg>60,'blurred border: '+[zr,zg]);assert.ok(ur>200&&ug<40,'untouched above the zone: '+[ur,ug]);
 }finally{await x.done();}
});

test('phone HDR becomes ordinary video with the same brightness',{timeout:60000},async()=>{
 const x=await setup('hdr');
 try{
  if(!await x.engine.supports('zscale'))return;
  const sdr=path.join(x.dir,'sdr.mp4'),hlg=path.join(x.dir,'hlg.mp4');
  await x.engine.run('ffmpeg',['-y','-f','lavfi','-i','color=0x808080:s=320x240:r=30:d=0.5','-vf','format=yuv420p,setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709','-c:v','libx264','-preset','ultrafast',sdr]);
  await x.engine.run('ffmpeg',['-y','-i',sdr,'-vf','zscale=t=linear:npl=203,format=gbrpf32le,zscale=p=2020:t=arib-std-b67:m=2020_ncl:r=limited:npl=203,format=yuv420p10le','-c:v','libx265','-x265-params','log-level=error:colorprim=bt2020:transfer=arib-std-b67:colormatrix=bt2020nc','-preset','ultrafast',hlg]);
  const probe=await x.engine.probe(hlg);assert.equal(F.colourPlan(probe).hdr,'hlg');x.add('a',hlg);
  const out=await x.engine.process({settings:{...plain,formats:['4:3']},inputs:['a']},x.resolve,path.join(x.dir,'out')),file=path.join(x.dir,'out',out[0].name);
  const [grey]=await pipe(x.engine,['-i',file,'-an','-frames:v','1','-vf','crop=8:8,scale=1:1','-pix_fmt','gray','-f','rawvideo','pipe:1']);
  assert.ok(Math.abs(grey-126)<14,'middle grey stays middle grey: '+grey);assert.equal((await x.engine.probe(file)).colorTransfer,'bt709');
 }finally{await x.done();}
});

test('slots, chunks and rates are chosen from the computer and the clip',()=>{
 assert.deepEqual(R.encodeSlots({cores:4}),{parallel:2,threads:3});assert.deepEqual(R.encodeSlots({cores:12}),{parallel:3,threads:6});assert.deepEqual(R.encodeSlots({cores:1}),{parallel:1,threads:2});
 assert.deepEqual(R.encodeSlots({cores:12,limit:4}),{parallel:3,threads:1});assert.equal(R.encodeSlots({cores:12,limit:1}).parallel,1);
 assert.equal(R.encodeSlots({cores:12,gpu:true,formats:2}).parallel,2);assert.equal(R.encodeSlots({cores:12,gpu:true,formats:4}).parallel,1);
 assert.equal(R.chunkCount(126,126,3),6);assert.equal(R.chunkCount(20,600,3),1);assert.equal(R.chunkCount(8,8,3),2);assert.equal(R.chunkCount(60,60,1),1);
 const runs=F.frameRuns(T.pieces({segments:[{start:0,end:3},{start:5,end:9,speed:2}]},10),30),chunks=F.chunkRuns(runs,3,60);
 assert.equal(chunks.reduce((n,c)=>n+c.frames,0),150);assert.ok(chunks.at(-1).frames>=60,'the fade fits into the last chunk');assert.equal(chunks.flatMap(c=>c.parts).filter(p=>p.index===1).reduce((n,p)=>n+p.frames,0),60);
 assert.deepEqual([59.94,50,23.976,29.97,28.4,15,119.9,48].map(frameRate=>F.outputRate({},{frameRate})),[30,25,24,30,30,30,30,24]);
 assert.deepEqual([59.94,240,30].map(frameRate=>F.outputRate({quality:true},{frameRate})),[60,60,30]);assert.equal(F.outputRate({outputFps:25},{frameRate:30}),25);
 const tempos=speed=>F.tempo(speed).map(step=>/atempo=([\d.]+)/.exec(step)[1]);assert.deepEqual(tempos(4),['2','2']);assert.deepEqual(tempos(.25),['0.5','0.5']);assert.deepEqual(tempos(1),[]);
 assert.throws(()=>F.editConfig({segments:[{start:2,end:2}]},5));assert.throws(()=>F.editConfig({segments:Array(61).fill({start:0,end:1})},5));assert.throws(()=>F.editConfig({frame:{zoom:9}},5));assert.throws(()=>F.editConfig({overlays:{'9:16':[{image:'../x'}]}},5));
});
