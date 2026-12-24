// TikTok mode: one fast re-encode per video at a fixed bitrate, several files at once.
// Pure checks (settings, names, plan, frame size, API job) plus real FFmpeg encodes of small fixtures.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const P=require('../src/shared/creo-profiles.js');
const {Engine,config}=require('../src/server/creo-engine.cjs');
const {createCreoAPI}=require('../src/server/creo-api.cjs');
const root=path.resolve(__dirname,'..');

test('TikTok settings: bitrate in kbit/s, frame size choice, old settings stay valid',()=>{
 const s=config({mode:'tiktok'});
 assert.equal(s.mode,'tiktok');assert.equal(s.tiktokBitrate,2500,'the default is TikTok\'s minimum');assert.equal(s.tiktokSize,'source');
 assert.equal(config({mode:'tiktok',tiktokBitrate:9500.4,tiktokSize:'1080'}).tiktokBitrate,9500);
 for(const raw of [{tiktokBitrate:2000},{tiktokBitrate:31000},{tiktokBitrate:'fast'},{tiktokSize:'720'}])assert.throws(()=>config({mode:'tiktok',...raw}));
 assert.equal(config({mode:'clean'}).tiktokBitrate,2500,'saved settings without the new keys get the defaults');
 // A user preset may keep the TikTok mode and bitrate.
 const preset=P.createPreset([],{name:'TT 10',settings:{...s,tiktokBitrate:10000}});
 assert.equal(preset.settings.mode,'tiktok');assert.equal(preset.settings.tiktokBitrate,10000);assert.equal(preset.settings.tiktokSize,'source');
 assert.throws(()=>P.normalizePreset({...preset,settings:{...preset.settings,tiktokSize:'4k'}}));
});

test('TikTok bitrate: only TikTok presets and jobs bring one back, the panel starts at the default',async()=>{
 // Every workspace carries a TikTok bitrate, so a «Подготовка» preset from 1.3.0 also holds the old default of 12 Mbit/s.
 const old={id:'p1',name:'Старый',settings:{...config({mode:'clean'}),mode:'clean',tiktokBitrate:12000,tiktokSize:'source',metadataTags:undefined}};
 const {presets:[clean]}=P.normalizePresets([old]),now={...config({mode:'tiktok'}),tiktokBitrate:3000};
 assert.equal('tiktokBitrate' in clean.settings||'tiktokSize' in clean.settings,false);
 assert.deepEqual([P.applyPreset(now,clean).settings.mode,P.applyPreset(now,clean).settings.tiktokBitrate],['clean',3000]);
 assert.equal('tiktokBitrate' in P.createPreset([],{name:'Новый',settings:config({mode:'unique'})}).settings,false);
 const {presets:[tiktok]}=P.normalizePresets([{...old,settings:{...old.settings,mode:'tiktok'}}]);
 assert.equal(P.applyPreset(now,tiktok).settings.tiktokBitrate,12000,'a TikTok preset keeps its bitrate');
 assert.deepEqual(P.ownSettings({mode:'tiktok',tiktokBitrate:8000,crf:20}),{mode:'tiktok',tiktokBitrate:8000,crf:20});
 assert.deepEqual(P.ownSettings({mode:'clean',tiktokBitrate:8000,tiktokSize:'1080',crf:20}),{mode:'clean',crf:20});
 const page=await fs.readFile(path.join(root,'public','index.html'),'utf8'),field=/<input id="cm-tiktok-bitrate"[^>]*>/.exec(page)[0],at=k=>Number(new RegExp(' '+k+'="([^"]+)"').exec(field)[1])*1000;
 assert.deepEqual([...page.matchAll(/data-tiktok-bitrate="(\d+)"/g)].map(m=>Number(m[1])),P.tiktok.quickBitrates);
 assert.deepEqual([at('value'),at('min'),at('max')],[P.tiktok.bitrate,P.tiktok.minBitrate,P.tiktok.maxBitrate]);
});

test('TikTok frame keeps the aspect ratio: shrinks above 1080p, 1080p option scales the short side to 1080',()=>{
 assert.deepEqual(P.tiktokFrame(1080,1920),[1080,1920]);
 assert.deepEqual(P.tiktokFrame(720,1280),[720,1280],'smaller frames are not enlarged by default');
 assert.deepEqual(P.tiktokFrame(2160,3840),[1080,1920]);
 assert.deepEqual(P.tiktokFrame(3840,2160),[1920,1080]);
 assert.deepEqual(P.tiktokFrame(1080,2400),[1080,2400],'tall phone video keeps its 1080 px width');
 assert.deepEqual(P.tiktokFrame(721,1281),[720,1280],'odd sizes become even for H.264');
 assert.deepEqual(P.tiktokFrame(720,1280,'1080'),[1080,1920]);
 assert.deepEqual(P.tiktokFrame(720,900,'1080'),[1080,1350]);
 assert.deepEqual(P.tiktokFrame(0,0),[0,0]);
});

test('TikTok plan: one file per video, photos skipped, size estimate and blocking bitrate',()=>{
 const inputs=[{id:'v1',name:'Clip 01.MOV',duration:20},{id:'p',name:'cover.png',image:true},{id:'v2',name:'clip.mp4',duration:10}];
 const plan=P.planBatch({settings:{mode:'tiktok',tiktokBitrate:12000,nameTag:'TT'},inputs,edits:{v1:{start:5,end:6}},tails:[],music:[]});
 assert.equal(plan.mode,'tiktok');assert.equal(plan.total,2);assert.deepEqual(plan.included,['v1','v2']);assert.deepEqual(plan.skipped,['p']);
 assert.deepEqual(plan.items.map(i=>i.outputs),[['001_Clip_01_TT_tiktok.mp4'],[],['002_clip_TT_tiktok.mp4']]);
 assert.equal(plan.seconds,30,'trims from «Подготовка» do not apply');
 assert.equal(plan.bytes,Math.round(30*(12000+192)*1000/8));
 assert.equal(plan.blocking,false);
 assert.ok(!plan.warnings.some(w=>/аудио/i.test(w.text)),'no music warning in TikTok mode');
 assert.equal(P.planBatch({settings:{mode:'tiktok',tiktokBitrate:50000},inputs}).blocking,true);
 assert.match(P.planBatch({settings:{mode:'tiktok'},inputs:[inputs[1]]}).warnings.find(w=>w.level==='error').text,/TikTok/);
 assert.equal(P.outputName({index:0,name:'a.mp4',target:'tiktok',mode:'tiktok'}),'001_a_tiktok.mp4');
});

test('TikTok parallel files and x264 threads per file follow the CPU, at most 6 x264 threads',()=>{
 const {tiktokWorkers}=require('../src/server/creo-engine.cjs');
 assert.deepEqual(tiktokWorkers({cores:2}),{parallel:1,x264Threads:3,threads:0});
 assert.deepEqual(tiktokWorkers({cores:4}),{parallel:2,x264Threads:3,threads:0});
 assert.deepEqual(tiktokWorkers({cores:12}),{parallel:3,x264Threads:6,threads:0});
 assert.deepEqual(tiktokWorkers({cores:32}),{parallel:4,x264Threads:6,threads:0});
 assert.deepEqual(tiktokWorkers({cores:12,gpu:true}),{parallel:2,x264Threads:6,threads:0});
 assert.deepEqual(tiktokWorkers({cores:12,limit:4}),{parallel:3,x264Threads:1,threads:1},'a user thread limit is shared');
 assert.equal(tiktokWorkers({cores:12,files:1}).parallel,1);
});

test('TikTok encoder arguments: fastest preset and a one-second VBV buffer, VideoToolbox gets a higher limit',()=>{
 const engine=new Engine(root);
 for(const encoder of ['libx264','h264_nvenc','h264_amf','h264_qsv','h264_videotoolbox']){
  const args=engine.tiktokCodec(encoder,12000),at=k=>args[args.indexOf(k)+1],limit=encoder==='h264_videotoolbox'?'18000k':'12000k';
  assert.equal(at('-c:v'),encoder);assert.equal(at('-b:v'),'12000k');assert.equal(at('-maxrate'),limit);assert.equal(at('-bufsize'),limit);
  assert.equal(at('-c:a'),'aac');assert.equal(at('-b:a'),'192k');assert.equal(at('-pix_fmt'),'yuv420p');
 }
 assert.equal(engine.tiktokCodec('libx264',8000)[engine.tiktokCodec('libx264',8000).indexOf('-preset')+1],'ultrafast');
 const x264=(threads)=>{const a=engine.tiktokCodec('libx264',8000,threads);return a[a.indexOf('-x264-params')+1];};
 assert.equal(x264(6),'vbv-init=0.5:threads=6');assert.equal(x264(0),'vbv-init=0.5');
 assert.ok(engine.tiktokCodec('h264_nvenc',8000).join(' ').includes('-preset p1 -rc cbr'));
 assert.ok(engine.tiktokCodec('h264_amf',8000).join(' ').includes('-quality speed -rc cbr'));
 // At TikTok's minimum x264 pads up to the bitrate, graphics cards aim a little higher.
 const low=encoder=>engine.tiktokCodec(encoder,2500,6).join(' ');
 assert.ok(low('libx264').includes('-b:v 2500k -maxrate 2500k -bufsize 2500k -x264-params vbv-init=1:filler=1:threads=6'),low('libx264'));
 for(const encoder of ['h264_nvenc','h264_amf','h264_qsv'])assert.ok(low(encoder).includes('-b:v 2650k -maxrate 2650k -bufsize 2650k'),low(encoder));
 assert.ok(low('h264_videotoolbox').includes('-b:v 2650k -maxrate 3975k -bufsize 3975k'),low('h264_videotoolbox'));
});

async function fixtures(dir,engine){
 const make=(name,args)=>engine.run('ffmpeg',['-y',...args,'-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p',path.join(dir,name)]);
 await make('vertical.mp4',['-f','lavfi','-i','testsrc2=size=1080x1920:rate=30:duration=3','-f','lavfi','-i','sine=frequency=330:duration=3','-c:a','aac','-shortest']);
 await make('big.mp4',['-f','lavfi','-i','testsrc2=size=1440x2560:rate=120:duration=1']);
 await make('small.mov',['-f','lavfi','-i','testsrc2=size=360x640:rate=25:duration=1','-f','lavfi','-i','sine=frequency=500:duration=1','-c:a','aac','-shortest']);
 await fs.writeFile(path.join(dir,'broken.mp4'),'not a video');
 const media=['vertical.mp4','big.mp4','small.mov','broken.mp4'].map(name=>({id:name.replace('.','_'),name,path:path.join(dir,name)}));
 return {media,resolve:id=>media.find(m=>m.id===id)};
}
const streams=async(engine,file)=>JSON.parse(await engine.run('ffprobe',['-v','error','-show_streams','-show_format','-of','json',file]));

test('Actual FFmpeg: TikTok batch hits the bitrate, caps size and frame rate, keeps going past a broken file',{timeout:180000},async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'creo-tiktok-'));
 try{
  // Run as on a 12-core PC: x264 would pick 18 threads there, and frame-threaded rate control then undershot
  // the bitrate (8000 kbit/s gave about 7100 on 3 s, 7300 on 30 s), independent of the FFmpeg version.
  const engine=new Engine(root);engine.cores=12;engine.hardwarePromise=Promise.resolve({available:[],preferred:'libx264'});
  const {media,resolve}=await fixtures(dir,engine),out=path.join(dir,'TikTok_batch'),updates=[];
  const request={settings:{mode:'tiktok',tiktokBitrate:8000,metadata:true},inputs:media.map(m=>m.id),tails:[],music:[],tailMusic:[]};
  await assert.rejects(engine.process(request,resolve,out,{onUpdate:u=>updates.push(u)}),/1 из 4.*broken\.mp4.*Остальные файлы сохранены/s);
  const last=updates.at(-1);
  assert.deepEqual(last.outputs.map(o=>o.name),['001_vertical_tiktok.mp4','002_big_tiktok.mp4','003_small_tiktok.mp4']);
  assert.deepEqual((await fs.readdir(out)).sort(),['001_vertical_tiktok.mp4','002_big_tiktok.mp4','003_small_tiktok.mp4'],'no partial file of the broken source');
  assert.ok(updates.some(u=>/одновременно файлов: 3/.test(u.label)),'three files at once on 12 cores');
  assert.ok(updates.every((u,i)=>i===0||u.progress>=0));
  const [vertical,big,small]=await Promise.all(last.outputs.map(o=>streams(engine,path.join(out,o.name))));
  const video=info=>info.streams.find(s=>s.codec_type==='video'),audio=info=>info.streams.find(s=>s.codec_type==='audio');
  assert.equal(video(vertical).codec_name,'h264');assert.equal(audio(vertical).codec_name,'aac');
  assert.deepEqual([video(vertical).width,video(vertical).height],[1080,1920]);
  const kbps=Number(video(vertical).bit_rate)/1000;
  assert.ok(Math.abs(kbps-8000)/8000<.04,'video bitrate '+kbps+' kbit/s is close to 8000');
  assert.equal(last.outputs[0].bitrate>7500&&last.outputs[0].bitrate<8800,true,'reported file bitrate '+last.outputs[0].bitrate);
  assert.deepEqual([video(big).width,video(big).height],[1080,1920],'1440×2560 is reduced to 1080×1920');
  assert.equal(video(big).avg_frame_rate,'60/1','120 fps is capped at 60');
  assert.equal(audio(big),undefined,'a silent source stays silent');
  assert.deepEqual([video(small).width,video(small).height],[360,640],'small frames are not enlarged by default');
  assert.equal(vertical.format.tags.creomaker_processing_id?.length,36,'fresh metadata like the other modes');
  // faststart: the index (moov) comes before the media data, so TikTok can read the file while it uploads.
  const head=(await fs.readFile(path.join(out,last.outputs[0].name))).subarray(0,4096).toString('latin1');
  assert.ok(head.indexOf('moov')>0&&(head.indexOf('mdat')<0||head.indexOf('moov')<head.indexOf('mdat')));
  // 1080p option enlarges the small clip, keeping its proportions.
  const big1080=path.join(dir,'TikTok_1080');
  const outputs=await engine.process({...request,settings:{...request.settings,tiktokSize:'1080'},inputs:['small_mov']},resolve,big1080);
  assert.deepEqual([outputs[0].width,outputs[0].height],[1080,1920]);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});

test('TikTok encoder fallback: a failing GPU moves the batch to the CPU, a failing file does not',{timeout:120000},async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'creo-tiktok-gpu-'));
 try{
  const engine=new Engine(root);
  const {media}=await fixtures(dir,engine);
  const good=media.find(m=>m.name==='vertical.mp4'),inputs=[0,1,2].map(i=>({...good,id:'v'+i,name:'clip'+i+'.mp4'}));
  const resolve=id=>inputs.find(m=>m.id===id),request={settings:{mode:'tiktok'},inputs:inputs.map(m=>m.id)};
  engine.hardwarePromise=Promise.resolve({available:['h264_nvenc'],preferred:'h264_nvenc'});
  // The encode itself is stubbed: the stub records the encoder and writes a real MP4 to the part file.
  let calls=[],parts=[],fails=()=>false;
  engine.runAccelerated=async args=>{const encoder=args[args.indexOf('-c:v')+1],part=args.at(-1);calls.push(encoder);parts.push(path.basename(part)+':'+encoder);
   if(fails(encoder,path.basename(part)))throw Error('FFmpeg: [h264 @ 0x55d0] broken frame\nbad input');
   await fs.copyFile(good.path,part);};
  fails=encoder=>encoder==='h264_nvenc';
  assert.equal((await engine.process(request,resolve,path.join(dir,'a'))).length,3);
  // Files that started before the first CPU retry finished tried the GPU; the last one went straight to the CPU.
  assert.ok([1,2].includes(calls.filter(c=>c==='h264_nvenc').length),calls.join());
  assert.equal(calls.filter(c=>c==='libx264').length,3);
  assert.deepEqual(parts.filter(p=>p.startsWith('tiktok-2.mp4')),['tiktok-2.mp4:libx264']);
  calls=[];fails=(encoder,part)=>part==='tiktok-1.mp4';
  await assert.rejects(engine.process(request,resolve,path.join(dir,'b')),/1 из 3: «clip1\.mp4» \(bad input\)/);
  assert.deepEqual(calls.sort(),['h264_nvenc','h264_nvenc','h264_nvenc','libx264'],'the broken file tried both encoders, the batch stayed on the GPU');
  assert.deepEqual((await fs.readdir(path.join(dir,'b'))).sort(),['001_clip0_tiktok.mp4','003_clip2_tiktok.mp4']);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});

test('Actual FFmpeg: a TikTok file never ends up below TikTok\'s minimum',{timeout:120000},async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'creo-tiktok-min-'));
 try{
  const engine=new Engine(root);engine.cores=12;engine.hardwarePromise=Promise.resolve({available:[],preferred:'libx264'});
  const make=(name,source)=>engine.run('ffmpeg',['-y','-f','lavfi','-i',source,'-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p',path.join(dir,name)]);
  await Promise.all([make('moving.mp4','testsrc2=size=1080x1920:rate=30:duration=3'),make('still.mp4','color=c=navy:s=720x1280:r=30:d=3')]);
  const inputs=['moving','still'].map(id=>({id,name:id+'.mp4',path:path.join(dir,id+'.mp4')})),resolve=id=>inputs.find(m=>m.id===id);
  const run=async(name,settings={})=>{const updates=[],out=path.join(dir,name),outputs=await engine.process({settings:{mode:'tiktok',...settings},inputs:['moving','still']},resolve,out,{onUpdate:u=>updates.push(u.label)});
   return {kbps:await Promise.all(outputs.map(async o=>Number((await streams(engine,path.join(out,o.name))).streams[0].bit_rate)/1000)),again:[...new Set(updates.filter(l=>/меньше минимума/.test(l)))]};};
  // The default. A second of extra bits at most, that is a third of a 3-second clip.
  const usual=await run('default');
  assert.ok(usual.kbps.every(k=>k>=2500&&k<2500*4/3),usual.kbps.join());assert.deepEqual(usual.again,[]);
  // At a higher bitrate a still picture has nothing to spend it on: it is made again and padded.
  const high=await run('high',{tiktokBitrate:8000});
  assert.ok(Math.abs(high.kbps[0]-8000)<8000*.04&&high.kbps[1]>=8000,high.kbps.join());
  assert.equal(high.again.length,1);assert.match(high.again[0],/^Повтор «still\.mp4» · вышло 0,0\d+ Мбит\/с, меньше минимума TikTok · CPU \(x264 ultrafast\)$/);
  // A graphics card that misses the minimum: that file is made again on the processor, the next one starts on the card.
  engine.hardwarePromise=Promise.resolve({available:['h264_nvenc'],preferred:'h264_nvenc'});
  const calls=[],real=engine.runAccelerated.bind(engine);
  engine.runAccelerated=(args,...rest)=>{const at=args.indexOf('-c:v')+1,part=path.basename(args.at(-1));calls.push(part+':'+args[at]);
   if(args[at]==='libx264')return real(args,...rest);
   const kbps=(part==='tiktok-0.mp4'?1500:4000)+'k';return real([...args.slice(0,at),'libx264','-preset','ultrafast','-b:v',kbps,'-maxrate',kbps,'-bufsize',kbps,...args.slice(args.indexOf('-pix_fmt'))],...rest);};
  const card=await engine.process({settings:{mode:'tiktok'},inputs:['moving','moving','moving']},resolve,path.join(dir,'card'));
  assert.deepEqual(calls.sort(),['tiktok-0.mp4:h264_nvenc','tiktok-0.mp4:libx264','tiktok-1.mp4:h264_nvenc','tiktok-2.mp4:h264_nvenc']);
  assert.equal(card.length,3);assert.ok(card.every(o=>o.bitrate>=2500),card.map(o=>o.bitrate).join());
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});

test('API: TikTok job folder, video-only check and no layers in the saved request',async()=>{
 const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'creo-tiktok-api-')),dataDir=path.join(tmp,'data');
 try{
  await fs.mkdir(path.join(dataDir,'uploads'),{recursive:true});
  for(const name of ['clip.mp4','photo.png','track.mp3'])await fs.writeFile(path.join(dataDir,'uploads',name),'fixture');
  await fs.writeFile(path.join(dataDir,'library.json'),JSON.stringify([
   {id:'v',name:'clip.mp4',kind:'inputs',path:'clip.mp4',size:7},{id:'p',name:'photo.png',kind:'inputs',path:'photo.png',size:7},{id:'m',name:'track.mp3',kind:'music',path:'track.mp3',size:7}]));
  let seen;
  const engine={async process(request,resolve,folder){seen=request;await fs.writeFile(path.join(folder,'001_clip_tiktok.mp4'),'x');return [{name:'001_clip_tiktok.mp4',input:'v',bitrate:12000}];}};
  const api=createCreoAPI(tmp,{dataDir,engine});await api.ready;
  let token='';await api.handle({method:'GET',headers:{host:'127.0.0.1',origin:'http://127.0.0.1'}},{writeHead(){},end(d){token=JSON.parse(d).token;}},new URL('http://127.0.0.1/api/creo/session'));
  const call=async(pathname,data)=>{let status=200,body='';await api.handle({method:data?'POST':'GET',headers:{host:'127.0.0.1',origin:'http://127.0.0.1','x-creo-token':token},[Symbol.asyncIterator]:async function*(){if(data)yield Buffer.from(JSON.stringify(data));}},{writeHead(c){status=c;},end(d){if(d)body+=d;},write(d){if(d)body+=d;}},new URL('http://127.0.0.1'+pathname));return {status,json:body?JSON.parse(body):null};};
  const photo=await call('/api/creo/jobs',{inputs:['v','p'],settings:{mode:'tiktok'},tails:[],music:[],tailMusic:[]});
  assert.equal(photo.status,400);assert.match(photo.json.error,/TikTok принимает только видео/);
  const job=await call('/api/creo/jobs',{inputs:['v'],settings:{mode:'tiktok',tiktokBitrate:10000},tails:[],music:[{id:'m',volume:8}],tailMusic:[],edits:{v:{start:1,end:2}}});
  assert.equal(job.status,202);
  assert.match(job.json.id,/^TikTok_clip_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}$/u);
  assert.equal(job.json.total,1);assert.deepEqual(job.json.summary.bitrate,10000);assert.equal(job.json.summary.music,false);
  for(let i=0;i<50&&!seen;i++)await new Promise(r=>setTimeout(r,10));
  assert.deepEqual([seen.music,seen.tails,seen.edits],[[],[],{}],'TikTok jobs read no layers and no edits');
  const saved=await call('/api/creo/job-request?id='+encodeURIComponent(job.json.id));
  assert.deepEqual(saved.json.music,[]);assert.equal(saved.json.settings.tiktokBitrate,10000);
  api.close();
 }finally{await fs.rm(tmp,{recursive:true,force:true});}
});
