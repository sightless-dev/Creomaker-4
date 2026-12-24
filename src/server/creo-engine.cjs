// FFmpeg tools of CreoMaker: running, probing, encoder settings, still previews and the TikTok batch.
// The export of «Подготовка» and «Варианты» lives in creo-render.cjs, the filter strings in creo-filters.cjs.
const { spawn, execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const {accessSync,constants,statSync}=require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const presets = ['ultrafast','superfast','veryfast','faster','fast','medium','slow'];
const M=require('../shared/media-metadata.js');
const P=require('../shared/creo-profiles.js');
const [videoExts,imageExts,audioExts]=['video','image','audio'].map(type=>P.fileTypes[type].map(ext=>'.'+ext));
const T=require('../shared/creo-timeline.js');
const Filters=require('./creo-filters.cjs');
const Encoders=require('./creo-encoders.cjs');
const Render=require('./creo-render.cjs');
const {num,f,editConfig,processingSettings,variantFilter,uniqueFilter,videoGain,musicFilter,musicSpan}=Filters,{decodeAttempts,withDecode,isUpload}=Encoders;
const {move}=require('./creo-files.cjs'),{batchError}=require('./creo-errors.cjs');
const formats=P.formats;
const defaults = { ...P.defaults, mode:'clean', tiktokBitrate:P.tiktok.bitrate, tiktokSize:'source', compression:'custom', acceleration:'auto', country:'', metadataTitle:'', metadataTopic:'', metadataLanguage:'', metadataTags:{}, nameTag:'', formats:['9:16','1:1'], scale:'crop', resolution:1080, quality:false, previewFormat:'', crf:23, preset:'superfast', threads:0, noise:false, bitrateEnabled:false, bitrate:12000, tailmix:true, intro:false, introSeconds:0, musicMix:true, musicNormalize:false, tailNoMusic:false, videoVolume:100, tailSeconds:60, fade:1.5, copies:1, uniqueNoise:5, hue:2, saturation:1.02, contrast:1.03, brightness:0, speed:2, flip:true, metadata:true, jpeg:95, zoom:2, rotate:1.5, blur:1, pitch:15 };
function config(raw={}) {
  const s={...defaults,...raw}; delete s.encoder;s.metadataTags=M.normalize(s.metadataTags);for(const [k,max]of [['metadataTopic',1000],['metadataLanguage',80]])if(typeof s[k]!=='string'||s[k].length>max)throw Error('Некорректный бриф метаданных.');
  if(!['auto','cpu','amd','nvidia','intel','apple'].includes(s.acceleration))throw Error('Неверный режим ускорения.');
  if(!Object.hasOwn(P.compression,s.compression))throw Error('Неверный профиль сжатия.');
  if(s.country!==''&&!require('../shared/countries.js').codes.includes(s.country))throw Error('Неверная страна метаданных.');
  if(typeof s.nameTag!=='string'||s.nameTag.length>64)throw Error('Метка имени — до 32 символов.');s.nameTag=P.safeTag(s.nameTag);
  if(typeof s.metadataTitle!=='string'||s.metadataTitle.length>150||/[\x00-\x1f]/.test(s.metadataTitle))throw Error('Название метаданных — до 150 символов.'); if(!['clean','unique','tiktok'].includes(s.mode))throw Error('Неизвестный режим.');
  if(!Object.hasOwn(P.tiktok.sizes,s.tiktokSize))throw Error('Неверный размер кадра для TikTok.');
  s.tiktokBitrate=Math.round(num(s.tiktokBitrate,P.tiktok.minBitrate,P.tiktok.maxBitrate,P.tiktok.bitrate));
  if(!Array.isArray(s.formats)||!s.formats.length||s.formats.some(f=>!formats[f]))throw Error('Выберите форматы кадра.'); s.formats=[...new Set(s.formats)];
  if(s.previewFormat&&!formats[s.previewFormat])throw Error('Неверный формат предпросмотра.');
  if(!['crop','letterbox','blur','stretch'].includes(s.scale)||!presets.includes(s.preset))throw Error('Неверный режим масштабирования или кодирования.');
  s.resolution=Number(s.resolution);if(!T.resolutions.includes(s.resolution))throw Error('Неверное разрешение результата.');
  for(const [key,min,max] of [['crf',0,51],['threads',0,32],['bitrate',10000,15000],['tailSeconds',1,1800],['introSeconds',0,600],['videoVolume',0,200],['fade',0,8],['copies',1,50],['uniqueNoise',0,15],['hue',0,10],['saturation',.95,1.1],['contrast',.95,1.1],['brightness',-.1,.1],['speed',0,5],['jpeg',80,100],['zoom',0,5],['rotate',0,5],['blur',0,5],['pitch',0,30]])s[key]=num(s[key],min,max,defaults[key]);
  for(const [key,,min,max] of P.fields)s[key]=num(s[key],min,max,P.defaults[key]);
  for(const key of ['colorShift','pixelation','outputFps'])s[key]=Math.round(s[key]);
  if(s.outputFps&&s.outputFps<12)throw Error('Частота кадров: 0 или от 12 до 60.');
  s.introSeconds=Math.round(s.introSeconds*10)/10;
  if(s.introSeconds&&s.introSeconds<1)throw Error('Длина начальной вставки: 0 (целиком) или от 1 до 600 с.');
  if(!Object.hasOwn(P.tones,s.tone))throw Error('Неверное тонирование.');
  for(const key of ['threads','copies','jpeg','uniqueNoise','crf'])s[key]=Math.round(s[key]);
  for(const key of ['noise','quality','bitrateEnabled','tailmix','intro','musicMix','musicNormalize','tailNoMusic','flip','metadata','verifyResults','signalChange'])s[key]=Boolean(s[key]);
  s.videoVolume=Math.round(s.videoVolume);
  // The web integration intentionally has no random/single media-selection modes.
  s.tailMode='all';s.musicMode='all';return s;
}
function toolPath(root,name){
  const override=process.env['CREO_'+name.toUpperCase()+'_PATH'];
  if(override)return path.resolve(override);
  const binary=name+(process.platform==='win32'?'.exe':'');
  const local=path.join(root,'tools',binary);
  const candidates=[local,...(process.env.PATH||'').split(path.delimiter).filter(path.isAbsolute).map(dir=>path.join(dir,binary))];
  return candidates.find(file=>{
    try{accessSync(file,constants.X_OK);return statSync(file).isFile();}catch{return false;}
  })||local;
}

/** How many TikTok files run at once and how many threads each x264 encode gets.
    Two GPU sessions stay within every consumer NVENC limit (a third could fail on older drivers and push the batch
    to the CPU). One x264 ultrafast process keeps only 2–3 cores busy, so the CPU runs 2 files from 4 cores, 3 from 8
    and 4 from 16. x264 threads are capped at 6: with its default of 1.5 × cores (18 on 12 cores) frame-threaded rate
    control undershoots the bitrate, 8 Mbit/s came out as 7,1 on a 3 s clip and 7,3 on a 30 s clip; up to 6 threads
    it stays within 1 %. A thread limit set by the user is shared between the files. */
function tiktokWorkers({cores=1,gpu=false,files=Infinity,limit=0}={}){
  const parallel=Math.max(1,Math.min(files,gpu?2:cores>=16?4:cores>=8?3:cores>=4?2:1));
  const threads=limit?Math.max(1,Math.floor(limit/parallel)):0;
  return {parallel,x264Threads:Math.min(6,threads||Math.ceil(cores*1.5/parallel)),threads};
}
/** Unfinished parts live next to the results, on the same disk: a finished file only changes its name. */
const workPrefix='.creomaker-work-';
const workFolder=async outDir=>{await fs.mkdir(outDir,{recursive:true});return fs.mkdtemp(path.join(path.dirname(outDir),workPrefix));};
/** Windows may hold or scan files for many seconds. A finished export waits for that one second at most, and a part
    that cannot be removed is no reason to call the export failed: creo-api.cjs removes leftovers at a later start. */
const discard=folder=>new Promise(done=>{
  const timer=setTimeout(done,1000);
  fs.rm(folder,{recursive:true,force:true,maxRetries:8,retryDelay:250}).catch(()=>{}).then(()=>{clearTimeout(timer);done();});
});
function preferredStream(streams,type,score){
  return streams.filter(stream=>stream.codec_type===type).sort((a,b)=>
    Number(a.disposition?.attached_pic||0)-Number(b.disposition?.attached_pic||0)||
    Number(b.disposition?.default||0)-Number(a.disposition?.default||0)||
    score(b)-score(a)
  )[0];
}
class Engine {
  constructor(root){this.texture=path.join(root,'src','server','assets','paper-texture.png');this.ffmpeg=toolPath(root,'ffmpeg');this.ffprobe=toolPath(root,'ffprobe');this.cache=new Map();
    this.cores=Math.max(1,os.availableParallelism?.()||os.cpus().length||1);this.dataDir='';this.cacheDir='';this.children=new Set();}
  /** Every process started here is known, so closing the app leaves no FFmpeg behind. */
  own(child){this.children.add(child);const gone=()=>this.children.delete(child);child.once('close',gone);child.once('error',gone);return child;}
  stop(){for(const child of this.children)child.kill();}
  /** Ends everything that reads this file: Windows does not delete a file that FFmpeg has open. */
  async release(file){
    await Promise.all([...this.children].filter(child=>child.spawnargs.includes(file)).map(child=>new Promise(done=>{child.once('close',done);child.kill();})));
  }
  run(tool,args,{signal,progress,duration=1,threads=0,background=false}={}) {return new Promise((resolve,reject)=>{
    if(signal?.aborted)return reject(Error('Обработка остановлена.'));
    const ff=tool==='ffmpeg';if(ff){args=args.flatMap((v,i)=>v==='-i'&&args[i-1]!=='lavfi'?['-protocol_whitelist','file,pipe','-i']:[v]);}else args=['-protocol_whitelist','file,pipe',...args];
    const th=Number(threads)||0;
    const threadFlags=th>0?['-threads',String(th),'-filter_threads',String(th),'-filter_complex_threads',String(th)]:['-threads','0'];
    const all=ff?['-hide_banner','-nostdin','-loglevel','error',...threadFlags,...args.slice(0,-1),'-threads',String(th),'-progress','pipe:1','-nostats',args.at(-1)]:args;
    const child=this.own(spawn(ff?this.ffmpeg:this.ffprobe,all,{windowsHide:true,shell:false,stdio:['ignore','pipe','pipe']}));let output='',error='',line='';
    if(background)try{os.setPriority(child.pid,os.constants.priority.PRIORITY_BELOW_NORMAL);}catch{}
    const abort=()=>child.kill();signal?.addEventListener('abort',abort,{once:true});
    child.stdout.on('data',b=>{if(!ff){output+=b;if(output.length>1000000)child.kill();return;}line+=b;const lines=line.split('\n');line=lines.pop();for(const l of lines){const m=/^out_time_us=(\d+)/.exec(l);if(m)progress?.(Math.min(.995,Number(m[1])/1000000/duration));}});
    child.stderr.on('data',b=>{error=(error+b).slice(-5000)});
    child.on('error',e=>{signal?.removeEventListener('abort',abort);reject(e)});
    child.on('close',code=>{signal?.removeEventListener('abort',abort);if(signal?.aborted)return reject(Error('Обработка остановлена.'));if(code!==0)return reject(Error('FFmpeg: '+(error.trim()||'ошибка '+code)));progress?.(1);resolve(output);});
  });}
  async probe(file, signal) {
    const stat = await fs.stat(file);
    const key = file + ':' + stat.size + ':' + stat.mtimeMs;
    if (this.cache.has(key)) return this.cache.get(key);
    const raw = JSON.parse(await this.run('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], { signal }));
    const streams=raw.streams||[];
    const video=preferredStream(streams,'video',stream=>(stream.width||0)*(stream.height||0));
    const audio=preferredStream(streams,'audio',stream=>stream.channels||0);
    const image = imageExts.includes(path.extname(file).toLowerCase());
    const duration = image ? 1 : Number(raw.format?.duration || video?.duration);
    if (!image && (!duration || !Number.isFinite(duration))) throw Error('Не удалось определить длительность медиа.');
    const rate = String(video?.avg_frame_rate || video?.r_frame_rate || '0/1').split('/').map(Number);
    const rotation = Number(video?.side_data_list?.find(item => item.rotation != null)?.rotation || 0);
    const sideways = Math.abs(rotation % 180) === 90, turn = (w, h) => sideways ? [h, w] : [w, h];
    // Non-square pixels (HDV, DVD, some screen recorders) are widened, as players do; under 1 % is only rounding.
    const [pw, ph] = String(video?.sample_aspect_ratio || '').split(':').map(Number), aspect = !image && pw > 0 && ph > 0 && Math.abs(pw / ph - 1) > .01 ? pw / ph : 1;
    const width = video?.width || 0, height = video?.height || 0;
    const [frameWidth, frameHeight] = turn(width, height), [displayWidth, displayHeight] = turn(Math.round(width * Math.max(1, aspect)), Math.round(height * Math.max(1, 1 / aspect)));
    const result = {
      width, height, rotation: ((rotation % 360) + 360) % 360,
      frameWidth, frameHeight,     // decoded pixels, upright
      displayWidth, displayHeight, // what a player shows
      audio: Boolean(audio), duration, image, videoIndex:video?.index, audioIndex:audio?.index,
      videoDuration: Number(video?.duration) || duration,
      frameRate: rate[1] && rate[0] ? rate[0] / rate[1] : null,
      videoBitrate: Number(video?.bit_rate) || null, // bit/s
      colorSpace: video?.color_space, colorTransfer: video?.color_transfer, colorRange: video?.color_range, pixelFormat: video?.pix_fmt,
      tags: raw.format?.tags || {}
    };
    this.cache.set(key, result);
    return result;
  }
  quality(s){return s.bitrateEnabled?['-b:v',s.bitrate+'k','-maxrate',s.bitrate+'k','-bufsize',s.bitrate*2+'k']:['-crf',String(s.crf)];}
  /** Encoders that work here and the order in which «Авто» tries them, fastest first (see creo-encoders.cjs). */
  hardware({refresh=false}={}){
    if(!this.hardwarePromise||refresh)this.hardwarePromise=Encoders.detect(this,{refresh,settings:{...defaults}});
    return this.hardwarePromise;
  }
  /** Finds out that order by a real measurement, if that is still to be done. For a moment without exports. */
  async compareEncoders(signal){
    const hardware=await this.hardware();if(hardware.measured!==false)return hardware;
    const measured=await Encoders.compare(this,hardware,{signal,settings:{...defaults},slots:encoder=>Render.encodeSlots({cores:this.cores,gpu:Render.isGpu(encoder)})})
      .catch(error=>{if(signal?.aborted)throw error;return {...hardware,measured:true};});
    this.hardwarePromise=Promise.resolve(measured);return measured;
  }
  /** True when this FFmpeg build has the filter. */
  async supports(filter){
    if(!this.filtersPromise)this.filtersPromise=new Promise(resolve=>execFile(this.ffmpeg,['-hide_banner','-filters'],{windowsHide:true,maxBuffer:4e6},(error,out)=>resolve(new Set(String(out||'').split('\n').map(line=>line.trim().split(/\s+/)[1]).filter(Boolean)))));
    return (await this.filtersPromise).has(filter);
  }
  /** Ways to feed this encoder here. When the card refuses explicit uploads (an old driver), they are not tried again. */
  decodeWays(encoder,filtered=true){return decodeAttempts({platform:this.platform||process.platform,encoder,filtered}).filter(flags=>!isUpload(flags)||!this.uploadRefused);}
  codec(s){
    const profile=P.compression[s.compression];
    if(profile?.args)return [...profile.args,'-pix_fmt','yuv420p','-c:a','aac','-b:a','192k'];
    if(s.encoder&&s.encoder!=='libx264'){
      let q;
      if(s.bitrateEnabled){
        q=['-b:v',s.bitrate+'k','-maxrate',s.bitrate+'k','-bufsize',s.bitrate*2+'k'];
      }else if(s.encoder==='h264_amf'){
        q=['-rc','cqp','-qp_i',String(s.crf),'-qp_p',String(s.crf)];
      }else if(s.encoder==='h264_nvenc'){
        q=['-rc','vbr','-cq',String(s.crf),'-b:v','0'];
      }else if(s.encoder==='h264_videotoolbox'){
        const vtQuality=Math.max(30,Math.min(95,Math.round(100-s.crf*1.5)));
        q=['-q:v',String(vtQuality)];
      }else{
        q=['-global_quality',String(s.crf)];
      }
      const encoderPreset=s.encoder==='h264_amf'?['-quality','speed']:s.encoder==='h264_nvenc'?['-preset','p1']:s.encoder==='h264_qsv'?['-preset','veryfast']:[];
      return ['-c:v',s.encoder,...q,...encoderPreset,'-pix_fmt','yuv420p','-c:a','aac','-b:a','192k'];
    }
    return ['-c:v','libx264',...this.quality(s),'-preset',s.preset,'-pix_fmt','yuv420p','-c:a','aac','-b:a','192k'];
  }
  metadata(s={metadata:true}){if(!s.metadata)return ['-map_metadata','0'];const tags={...M.normalize(s.metadataTags||{}),title:s.metadataTitle||'',country:s.country||'',country_name:require('../shared/countries.js').list.find(c=>c.code===s.country)?.name||'',creation_time:new Date().toISOString(),date:new Date().toISOString().slice(0,10),creomaker_processing_id:crypto.randomUUID()};if(!tags.comment)tags.comment='Prepared with CreoMaker'+(s.country?' | Region: '+s.country:'');return ['-map_metadata','-1','-map_metadata:s','-1',...Object.entries(tags).flatMap(([key,value])=>['-metadata',key+'='+value])];}
  uniqueArgs(s,p,filter,preview=false){
    const resize=preview?',scale=640:640:force_original_aspect_ratio=decrease':'';
    if(!s.textureOpacity)return ['-vf',filter.video+resize];
    const w=Math.max(2,Math.floor((p.displayWidth||p.width)/2)*2),h=Math.max(2,Math.floor((p.displayHeight||p.height)/2)*2);
    const graph='[0:'+p.videoIndex+']'+filter.video+',scale='+w+':'+h+',format=yuv420p,setsar=1[base];[1:v]scale='+w+':'+h+',format=yuv420p,setsar=1[paper];[base][paper]blend=all_mode=softlight:all_opacity='+f(s.textureOpacity/100)+':shortest=1'+resize+'[styled]';
    return ['-loop','1','-i',this.texture,'-filter_complex',graph,'-map','[styled]',...(!preview&&!p.image&&p.audio?['-map','0:'+p.audioIndex]:[])];
  }
  async preview(file,s,rawEdit,output,time=0,signal,seed){
    const p=await this.probe(file,signal);if(!p.width)throw Error('Файл не содержит изображения.');
    const end=Math.max(0,(p.videoDuration||p.duration)-Math.max(.08,2/(p.frameRate||30)));
    const target=p.image?0:Math.min(Math.max(0,time),end);
    let filters;if(s.mode==='tiktok')filters=['-vf','scale=960:960:force_original_aspect_ratio=decrease'];
    else if(s.mode==='unique'){const rendered=processingSettings(s,p);filters=this.uniqueArgs(rendered,p,variantFilter(rendered,p,seed),true);}
    else{
      const settings={...s,signalChange:false,toneMap:await this.supports('zscale')&&await this.supports('tonemap')},hdr=Filters.colourPlan(p).hdr,edit=editConfig(rawEdit,p.duration),size=T.frameSize(s.previewFormat||s.formats[0],720);
      const graph=Filters.formatGraph({from:'src',to:'v',id:'a',settings,probe:p,edit,size,preview:(hdr&&settings.toneMap?Filters.toneMap(hdr)+',':'')+'scale=960:960:force_original_aspect_ratio=decrease'});
      filters=['-filter_complex',`[0:${p.videoIndex}]null[src];`+graph.join(';'),'-map','[v]'];
    }
    return this.grab(file,p,target,filters,output,signal);
  }
  /** Unprocessed source frame at the same time for before/after comparison. Pixels only scaled down for display. */
  async sourceFrame(file,output,time=0,signal){
    const p=await this.probe(file,signal);if(!p.width)throw Error('Файл не содержит изображения.');
    const end=Math.max(0,(p.videoDuration||p.duration)-Math.max(.08,2/(p.frameRate||30)));
    return this.grab(file,p,p.image?0:Math.min(Math.max(0,time),end),['-vf','scale=960:960:force_original_aspect_ratio=decrease'],output,signal);
  }
  async grab(file,p,target,filters,output,signal){
    for(const seek of [...new Set([target,Math.max(0,target-.75),0])]){
      await fs.rm(output,{force:true});
      await this.run('ffmpeg',['-y',...(!p.image?['-ss',f(seek)]:[]),'-i',file,...filters,'-an','-frames:v','1','-q:v','3',output],{signal});
      const bytes=await fs.readFile(output).catch(()=>null);
      if(bytes?.length>4&&bytes[0]===255&&bytes[1]===216)return p;
      if(signal?.aborted)throw Error('Предпросмотр отменён.');
    }
    throw Error('Не удалось декодировать кадр. Выберите другое время или проверьте исходное видео.');
  }
  /** Scrub strip: 12 frame-accurate thumbnails in ONE ffmpeg process (12 seeking inputs → hstack) instead of
      12 separate grabs plus a tiling pass. Process start-up alone costs ~0.5 s each on Windows, so this is ~5x
      faster (≈1.6 s vs ≈8 s) and no longer blocks the interactive preview queue for seconds.
      Four decoder threads per input keep memory bounded even for 4K sources. */
  async timeline(file,s,output,signal){
    const p=await this.probe(file,signal),count=12,ratio=(p.displayWidth||p.width)/(p.displayHeight||p.height),tile=Math.max(24,Math.min(160,Math.round(60*ratio/2)*2));
    const vf=`scale=${tile}:60,setsar=1`;
    const stream=Number.isInteger(p.videoIndex)?String(p.videoIndex):'v:0',args=['-y'];
    for(let i=0;i<count;i++)args.push('-threads','4','-ss',f(Math.min(Math.max(0,p.duration-.05),i*p.duration/count)),'-i',file);
    const graph=Array.from({length:count},(_,i)=>`[${i}:${stream}]trim=end_frame=1,${vf}[t${i}]`).join(';')+';'+Array.from({length:count},(_,i)=>`[t${i}]`).join('')+`hstack=inputs=${count}[strip]`;
    await this.run('ffmpeg',[...args,'-filter_complex',graph,'-map','[strip]','-an','-frames:v','1','-q:v','5',output],{signal});
  }
  /** Runs an FFmpeg encode, trying decodeWays() in order. `filtered: false` tells it that no CPU filter touches the
      frames, so a GPU encoder may take them straight from the GPU decoder. */
  async runAccelerated(args,options,onFallback=()=>{},{filtered=true}={}){
    const codecIndex=args.indexOf('-c:v'),encoder=codecIndex<0?null:args[codecIndex+1];
    const ways=args.includes('lavfi')||args.includes('concat')?[[]]:this.decodeWays(encoder,filtered);
    return this.tryWays(ways,flags=>withDecode(args,flags),options,()=>onFallback(encoder));
  }
  async tryWays(ways,build,options,onFallback=()=>{}){
    for(const [index,flags] of ways.entries()){
      try{
        const result=await this.run('ffmpeg',build(flags),options);
        if(index&&isUpload(ways[index-1]))this.uploadRefused=true;
        return result;
      }catch(e){if(options.signal?.aborted||index===ways.length-1)throw e;onFallback();}
    }
  }
  async process(request,resolveMedia,outDir,{signal,reportDir,resolveOverlay=()=>{throw Error('Картинка надписи не найдена.');},onUpdate=()=>{}}={}) {
    const s=config(request.settings),inputs=request.inputs.map(resolveMedia);if(!inputs.length||inputs.length>200)throw Error('Добавьте от 1 до 200 файлов.');
    if(s.mode==='tiktok')return this.processTikTok(s,inputs,outDir,{signal,onUpdate});
    if(s.mode==='clean'&&inputs.some(i=>!videoExts.includes(path.extname(i.path).toLowerCase())))throw Error('«Подготовка» принимает только видео. Фото обрабатываются в «Вариантах».');
    const tails=(request.tails||[]).map(resolveMedia),music=s.musicMix?(request.music||[]).map(t=>({...resolveMedia(t.id),volume:num(t.volume,0,200,8)/100})):[],tailMusic=s.tailmix&&s.musicMix&&!s.tailNoMusic?(request.tailMusic||[]).map(t=>({...resolveMedia(t.id),volume:num(t.volume,0,200,8)/100})):[];
    if(s.mode==='clean'&&s.tailmix&&!tails.length)throw Error('Добавьте хвосты или отключите Tailmix.');
    const intros=s.mode==='clean'&&s.intro?(request.intros||[]).map(resolveMedia):[];
    if(s.mode==='clean'&&s.intro&&!intros.length)throw Error('Начальная вставка включена, но не выбрана. Выберите вставку или выключите её.');
    const profileEncoder=P.compression[s.compression].encoder,cpuOnly=s.acceleration==='cpu'||Boolean(profileEncoder);
    const hardware=cpuOnly?{available:[],preferred:'libx264'}:await this.hardware();s.encoder=profileEncoder||(s.acceleration==='cpu'?'libx264':s.acceleration==='auto'?hardware.preferred:({amd:'h264_amf',nvidia:'h264_nvenc',intel:'h264_qsv',apple:'h264_videotoolbox'})[s.acceleration]||'libx264');
    if(!s.encoder.startsWith('lib')&&!hardware.available.includes(s.encoder))throw Error('Выбранный GPU-кодировщик недоступен. Выберите «Авто» или CPU.');
    const encoders=s.acceleration==='auto'&&!profileEncoder?(hardware.order||[...hardware.available,'libx264']):[s.encoder];
    const work=await workFolder(outDir);
    const job={settings:s,inputs,tails,intros,music,tailMusic,edits:request.edits,outDir,work,encoders,signal,reportDir,onUpdate,resolveOverlay};
    try{return await (s.mode==='clean'?Render.renderClean:Render.renderVariants)(this,job);}
    finally{await discard(work);}
  }
  /** TikTok: fixed bitrate at the encoder's fastest setting. The VBV buffer is one second long and x264 starts it
      half full, so the average lands within about 1 % of the chosen bitrate even for 3-second clips (with FFmpeg's
      defaults a 3 s clip came out 12 % over the target, a 30 s clip 0,5 %).
      That is too loose at TikTok's minimum: 2500 came out as 2280–2490 with x264 and as 2420–2530 on a Radeon. There
      x264 is `filled`: it starts with a full buffer and pads what it does not need, so the file never ends up below
      the bitrate (2500–2580). Graphics cards aim 6 % higher instead, the filler option of AMF alone changed nothing.
      VideoToolbox stays 20–30 % below a limit that equals the bitrate (8400 instead of 12000). With a limit half as
      high again it lands within 2 % of any bitrate the picture needs, and at the minimum even a still picture does. */
  tiktokCodec(encoder,kbps,x264Threads=0,filled=kbps<P.tiktok.minBitrate*1.2){
    const goal=Math.round(filled&&encoder!=='libx264'?kbps*1.06:kbps),rate=(limit=goal)=>['-b:v',goal+'k','-maxrate',limit+'k','-bufsize',limit+'k'];
    const video=encoder==='h264_nvenc'?['-c:v',encoder,'-preset','p1','-rc','cbr',...rate()]
      :encoder==='h264_amf'?['-c:v',encoder,'-quality','speed','-rc','cbr',...rate()]
      :encoder==='h264_qsv'?['-c:v',encoder,'-preset','veryfast',...rate()]
      :encoder==='h264_videotoolbox'?['-c:v',encoder,...rate(Math.round(goal*1.5))]
      :['-c:v','libx264','-preset','ultrafast',...rate(),'-x264-params',(filled?'vbv-init=1:filler=1':'vbv-init=0.5')+(x264Threads?':threads='+x264Threads:'')];
    return [...video,'-pix_fmt','yuv420p','-c:a','aac','-b:a',P.tiktok.audioBitrate+'k'];
  }
  /** TikTok mode: every video is re-encoded once, without edits, layers or verification, at the chosen bitrate.
      Several files run at the same time (FFmpeg start-up, demuxing, sound and the faststart pass are mostly
      single-threaded), a GPU encoder is preferred, and one broken file does not stop the rest of the batch. */
  async processTikTok(s,inputs,outDir,{signal,onUpdate=()=>{}}={}){
    if(inputs.some(i=>!videoExts.includes(path.extname(i.path).toLowerCase())))throw Error('Режим TikTok принимает только видео.');
    const hardware=s.acceleration==='cpu'?{available:[],preferred:'libx264'}:await this.hardware();
    const requested=s.acceleration==='auto'||s.acceleration==='cpu'?null:({amd:'h264_amf',nvidia:'h264_nvenc',intel:'h264_qsv',apple:'h264_videotoolbox'})[s.acceleration];
    if(requested&&!hardware.available.includes(requested))throw Error('Выбранный GPU-кодировщик недоступен. Выберите «Авто» или CPU.');
    const encoders=s.acceleration==='cpu'?['libx264']:requested?[requested]:[...hardware.available,'libx264'];
    let encoderIndex=0;
    const cores=Math.max(1,this.cores||os.availableParallelism?.()||os.cpus().length||1);
    const {parallel,x264Threads,threads}=tiktokWorkers({cores,gpu:!encoders[0].startsWith('lib'),files:inputs.length,limit:s.threads});
    const work=await workFolder(outDir);
    const outputs=[],failed=[],active=new Map(),total=inputs.length;let next=0,done=0;
    const working=()=>[...active.keys()].map(i=>inputs[i].name);
    const label=()=>{const names=working();return 'TikTok · '+(done+failed.length)+' из '+total+(names.length?' · '+names.join(', '):'');};
    const update=(text=label())=>{const running=[...active.values()].reduce((a,b)=>a+b,0);onUpdate({label:text,progress:Math.min(1,(done+failed.length+running)/total),done,total,outputs:[...outputs],active:working()});};
    const encName=e=>({h264_videotoolbox:'Apple VideoToolbox (GPU)',h264_nvenc:'NVIDIA NVENC (GPU)',h264_amf:'AMD AMF (GPU)',h264_qsv:'Intel QSV (GPU)'})[e]||'CPU (x264 ultrafast)';
    update('TikTok · '+(s.tiktokBitrate/1000).toLocaleString('ru-RU')+' Мбит/с · '+encName(encoders[0])+' · одновременно файлов: '+parallel);
    const encodeOne=async index=>{
      const input=inputs[index],name=P.outputName({index,name:input.name,target:'tiktok',mode:'tiktok',tag:s.nameTag});
      const part=path.join(work,'tiktok-'+index+'.mp4'),output=path.join(outDir,name);
      const probe=await this.probe(input.path,signal);
      if(!probe.width||probe.image||!Number.isInteger(probe.videoIndex))throw Error('нет видеодорожки');
      const dw=probe.displayWidth||probe.width,dh=probe.displayHeight||probe.height,[w,h]=P.tiktokFrame(dw,dh,s.tiktokSize);
      const vf=[];if(w!==(probe.frameWidth||dw)||h!==(probe.frameHeight||dh))vf.push('scale='+w+':'+h,'setsar=1');if(probe.frameRate>P.tiktok.maxFps+.5)vf.push('fps='+P.tiktok.maxFps);
      const encode=(encoder,filled)=>this.runAccelerated(['-y','-i',input.path,'-map','0:'+probe.videoIndex,...(probe.audio?['-map','0:'+probe.audioIndex]:[]),...(vf.length?['-vf',vf.join(',')]:[]),
        ...this.tiktokCodec(encoder,s.tiktokBitrate,x264Threads,filled),...this.metadata(s),'-movflags','+faststart+use_metadata_tags',part],
        {signal,threads,duration:probe.duration,progress:v=>{active.set(index,v);update();}},()=>{},{filtered:vf.length>0||Boolean(probe.rotation)});
      // A failed encode is retried on the next encoder. The batch switches over only when that retry works,
      // so a broken source file does not move the remaining files from the GPU to the CPU.
      for(let attempt=encoderIndex;;attempt++){
        const encoder=encoders[attempt];
        try{
          await encode(encoder);
          if(attempt>encoderIndex){encoderIndex=attempt;update('Кодировщик '+encName(encoders[attempt-1])+' недоступен · дальше '+encName(encoder));}
          break;
        }catch(error){
          if(signal?.aborted||attempt===encoders.length-1)throw error;
          update('Повтор «'+input.name+'» · '+encName(encoders[attempt+1]));
        }
      }
      // A still picture needs fewer bits than TikTok asks for, and other graphics cards may miss the bitrate by more.
      let finalProbe=await this.probe(part,signal);
      if(finalProbe.videoBitrate&&finalProbe.videoBitrate<P.tiktok.minBitrate*1000){
        update('Повтор «'+input.name+'» · вышло '+(finalProbe.videoBitrate/1e6).toLocaleString('ru-RU')+' Мбит/с, меньше минимума TikTok · '+encName('libx264'));
        await encode('libx264',true);finalProbe=await this.probe(part,signal);
      }
      await move(part,output);
      const size=(await fs.stat(output)).size;
      return {name,input:input.id,target:'tiktok',size,duration:finalProbe.duration,width:finalProbe.width,height:finalProbe.height,bitrate:finalProbe.duration>0?Math.round(size*8/finalProbe.duration/1000):null};
    };
    const worker=async()=>{
      while(next<inputs.length){
        if(signal?.aborted)throw Error('Обработка остановлена.');
        const index=next++;active.set(index,0);update();
        try{outputs.push(await encodeOne(index));outputs.sort((a,b)=>a.name.localeCompare(b.name));done++;}
        catch(error){if(signal?.aborted)throw error;failed.push({name:inputs[index].name,cause:error});}
        finally{active.delete(index);}
        update();
      }
    };
    try{
      const results=await Promise.allSettled(Array.from({length:parallel},worker));
      const rejected=results.find(r=>r.status==='rejected');if(rejected)throw rejected.reason;
    }finally{await discard(work);}
    if(failed.length)throw total===1?failed[0].cause:batchError(failed,total);
    update('Готово · '+done+' из '+total);
    return outputs;
  }
}
module.exports={Engine,workPrefix,tiktokWorkers,decodeAttempts,withDecode,config,videoGain,musicFilter,musicSpan,editConfig,uniqueFilter,processingSettings,formats,defaults,videoExts,imageExts,audioExts};
