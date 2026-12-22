// Ways to feed a GPU encoder: frames stay on the GPU when nothing touches them; frames changed by CPU filters are
// uploaded to a Radeon card explicitly, because AMF is twice as slow when it fetches them from memory itself.
// Pure checks of the FFmpeg arguments plus the fallback order with a stubbed FFmpeg run.
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {Engine,decodeAttempts,withDecode}=require('../src/server/creo-engine.cjs');
const root=path.resolve(__dirname,'..');
const gpuFrames=['-hwaccel','d3d11va','-hwaccel_output_format','d3d11'],toCard=['-init_hw_device','d3d11va=card','-filter_hw_device','card'];

test('decode paths: Windows keeps AMF/NVENC frames on the GPU only without filters',()=>{
 assert.deepEqual(decodeAttempts({platform:'win32',encoder:'h264_amf',filtered:false}),[gpuFrames,[]]);
 assert.deepEqual(decodeAttempts({platform:'win32',encoder:'h264_nvenc',filtered:false}),[gpuFrames,[]]);
 // Filters run on the CPU: the CPU decodes, the finished frames are uploaded; without that as the last resort.
 assert.deepEqual(decodeAttempts({platform:'win32',encoder:'h264_amf',filtered:true}),[toCard,[]]);
 assert.deepEqual(decodeAttempts({platform:'win32',encoder:'h264_amf'}),[toCard,[]],'filtered is the safe default');
 assert.deepEqual(decodeAttempts({platform:'win32',encoder:'h264_nvenc'}),[[]],'NVENC was not measured and stays as it was');
 assert.deepEqual(decodeAttempts({platform:'win32',encoder:'h264_qsv',filtered:false}),[[]]);
 assert.deepEqual(decodeAttempts({platform:'win32',encoder:'libx264',filtered:false}),[[]]);
 assert.deepEqual(decodeAttempts({platform:'darwin',encoder:'h264_videotoolbox'}),[['-hwaccel','videotoolbox'],[]],'macOS unchanged');
 assert.deepEqual(decodeAttempts({platform:'linux',encoder:'h264_nvenc',filtered:false}),[[]]);
 assert.deepEqual(decodeAttempts({platform:'win32',encoder:null}),[[]]);
});

test('decode flags go before the first input; GPU frames skip the CPU pixel-format conversion',()=>{
 const args=['-y','-ss','1','-i','in.mp4','-i','music.mp3','-c:v','h264_amf','-pix_fmt','yuv420p','-c:a','aac','out.mp4'];
 assert.deepEqual(withDecode(args,[]),args);
 assert.deepEqual(withDecode(args,['-hwaccel','videotoolbox']),['-y','-ss','1','-hwaccel','videotoolbox','-i','in.mp4','-i','music.mp3','-c:v','h264_amf','-pix_fmt','yuv420p','-c:a','aac','out.mp4']);
 assert.deepEqual(withDecode(args,gpuFrames),['-y','-ss','1',...gpuFrames,'-i','in.mp4','-i','music.mp3','-c:v','h264_amf','-c:a','aac','out.mp4']);
 assert.deepEqual(args.length,14,'the original arguments are not changed');
});

test('explicit upload: added at the end of every video output, whatever the graph looks like',()=>{
 const tail=['-c:v','h264_amf','-pix_fmt','yuv420p','out.mp4'],encoded=['-c:v','h264_amf','out.mp4'];
 assert.deepEqual(withDecode(['-y','-i','in.mp4',...tail],toCard),['-y',...toCard,'-i','in.mp4','-vf','format=nv12,hwupload',...encoded]);
 assert.deepEqual(withDecode(['-y','-i','in.mp4','-vf','scale=1080:1920',...tail],toCard),['-y',...toCard,'-i','in.mp4','-vf','scale=1080:1920,format=nv12,hwupload',...encoded]);
 // Two formats from one decode; sound outputs are left alone.
 assert.deepEqual(withDecode(['-y','-i','in.mp4','-filter_complex','[0:0]split[v0][v1]','-map','[v0]',...tail.slice(0,-1),'a.mp4','-map','[v1]',...tail],toCard),
  ['-y',...toCard,'-i','in.mp4','-filter_complex','[0:0]split[v0][v1];[v0]format=nv12,hwupload[v0card];[v1]format=nv12,hwupload[v1card]','-map','[v0card]',...encoded.slice(0,-1),'a.mp4','-map','[v1card]',...encoded]);
 assert.deepEqual(withDecode(['-y','-i','in.mp4','-filter_complex','[0:0]null[outv];[0:1]anull[outa]','-map','[outv]','-map','[outa]',...tail],toCard),
  ['-y',...toCard,'-i','in.mp4','-filter_complex','[0:0]null[outv];[0:1]anull[outa];[outv]format=nv12,hwupload[outvcard]','-map','[outvcard]','-map','[outa]',...encoded]);
});

test('explicit upload: a card that refuses it is asked only once',async()=>{
 const engine=new Engine(root);engine.platform='win32';
 const args=['-y','-i','in.mp4','-vf','scale=720:1280','-c:v','h264_amf','-pix_fmt','yuv420p','out.mp4'];
 let calls=[],refuse=a=>a.includes('-filter_hw_device');
 engine.run=async(tool,a)=>{calls.push(a);if(refuse(a))throw Error('FFmpeg: Device creation failed');return '';};
 await engine.runAccelerated(args,{});
 assert.equal(calls.length,2);assert.deepEqual(calls[1],args);
 calls=[];await engine.runAccelerated(args,{});
 assert.deepEqual(calls,[args],'later encodes go straight to the way that works');
 // A broken file fails both ways and says nothing about the card.
 const other=new Engine(root);other.platform='win32';other.run=async(tool,a)=>{calls.push(a);throw Error('FFmpeg: Invalid data');};
 await assert.rejects(other.runAccelerated(args,{}),/Invalid data/);
 assert.deepEqual(other.decodeWays('h264_amf'),[toCard,[]]);
});

test('runAccelerated: GPU frames first, then plain CPU decoding with the pixel format restored',async()=>{
 const engine=new Engine(root);engine.platform='win32';
 const args=['-y','-i','in.mp4','-c:v','h264_amf','-b:v','12000k','-pix_fmt','yuv420p','out.mp4'];
 let calls=[],fail=0;
 engine.run=async(tool,a)=>{calls.push(a);if(calls.length<=fail)throw Error('FFmpeg: Impossible to convert between the formats');return '';};
 await engine.runAccelerated(args,{},()=>{},{filtered:false});
 assert.deepEqual(calls,[['-y',...gpuFrames,'-i','in.mp4','-c:v','h264_amf','-b:v','12000k','out.mp4']]);
 calls=[];fail=1;const fallbacks=[];
 await engine.runAccelerated(args,{},encoder=>fallbacks.push(encoder),{filtered:false});
 assert.equal(calls.length,2);assert.deepEqual(calls[1],args);assert.deepEqual(fallbacks,['h264_amf']);
 calls=[];fail=0;
 await engine.runAccelerated(args,{});
 assert.equal(calls.length,1);assert.deepEqual(calls[0],withDecode(args,toCard),'with filters the CPU decodes, no GPU round trip');
 calls=[];fail=5;
 await assert.rejects(engine.runAccelerated(args,{},()=>{},{filtered:false}),/Impossible/);
 assert.equal(calls.length,2,'the error of the last path is reported');
 const ctrl=new AbortController();ctrl.abort();calls=[];fail=5;
 await assert.rejects(engine.runAccelerated(args,{signal:ctrl.signal},()=>{},{filtered:false}));
 assert.equal(calls.length,1,'a stopped job is not retried');
});

test('TikTok passes "filtered" only when it scales, limits fps or the source is rotated',async()=>{
 const engine=new Engine(root);
 engine.hardwarePromise=Promise.resolve({available:['h264_amf'],preferred:'h264_amf'});
 const probes={plain:{width:1080,height:1920,displayWidth:1080,displayHeight:1920,rotation:0,frameRate:30},
  big:{width:2160,height:3840,displayWidth:2160,displayHeight:3840,rotation:0,frameRate:30},
  fast:{width:1080,height:1920,displayWidth:1080,displayHeight:1920,rotation:0,frameRate:120},
  turned:{width:1920,height:1080,displayWidth:1080,displayHeight:1920,rotation:90,frameRate:30}};
 const fs=require('node:fs/promises'),os=require('node:os'),dir=await fs.mkdtemp(path.join(os.tmpdir(),'creo-gpu-decode-'));
 try{
  engine.probe=async file=>({audio:false,duration:2,image:false,videoIndex:0,...probes[path.basename(file,'.mp4')]});
  const seen={};
  engine.runAccelerated=async(args,options,onFallback,{filtered}={})=>{seen[path.basename(args[args.indexOf('-i')+1],'.mp4')]=filtered;await fs.writeFile(args.at(-1),'x');};
  const inputs=Object.keys(probes).map(id=>({id,name:id+'.mp4',path:path.join(dir,id+'.mp4')}));
  await engine.process({settings:{mode:'tiktok'},inputs:inputs.map(i=>i.id)},id=>inputs.find(i=>i.id===id),path.join(dir,'out'));
  assert.deepEqual(seen,{plain:false,big:true,fast:true,turned:true});
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});
