// Same-origin localhost API. Media paths are opaque IDs. The only exception is the desktop build:
// its own window may link a local file by absolute path (route `link`) so the file is read in place instead of copied.
const fs=require('node:fs');const fsp=require('node:fs/promises');const path=require('node:path');const os=require('node:os');const crypto=require('node:crypto');const {pipeline}=require('node:stream/promises');const {Transform}=require('node:stream');const {execFile,execFileSync,spawn}=require('node:child_process');
const {Engine,workPrefix,config,editConfig,defaults,formats,videoExts,imageExts,audioExts}=require('./creo-engine.cjs');
const Profiles=require('../shared/creo-profiles.js');
const {bundledLibrary,ensureUserLibrary,userGroups,userFolderFor}=require('./creo-library.cjs');
const Updater=require('./creo-updater.cjs');
const AssetsManager=require('./creo-assets-manager.cjs');
const {Overlays,Waves,Proxies}=require('./creo-studio.cjs');
const mime={'.mp4':'video/mp4','.m4v':'video/mp4','.webm':'video/webm','.mov':'video/quicktime','.mts':'video/mp2t','.m2ts':'video/mp2t','.ts':'video/mp2t','.mpg':'video/mpeg','.mpeg':'video/mpeg','.wmv':'video/x-ms-wmv','.flv':'video/x-flv','.3gp':'video/3gpp','.mp3':'audio/mpeg','.wav':'audio/wav','.m4a':'audio/mp4','.aac':'audio/aac','.ogg':'audio/ogg','.opus':'audio/ogg','.flac':'audio/flac','.aif':'audio/aiff','.aiff':'audio/aiff','.wma':'audio/x-ms-wma','.jpg':'image/jpeg','.jpeg':'image/jpeg','.png':'image/png','.webp':'image/webp','.bmp':'image/bmp','.tif':'image/tiff','.tiff':'image/tiff'};
const validId=v=>typeof v==='string'&&/^[\p{L}\p{N}._-]{1,140}$/u.test(v)&&!v.includes('..')&&path.basename(v)===v;
// Folder names follow the modes as the interface names them and end with the local date and time,
// e.g. «Подготовка_creo_vertical_01_и_ещё_2_2026-12-01_20-27» or «TikTok_clip_и_ещё_29_2026-12-20_19-30».
function generateJobFolder({mode='clean',inputs=[],tag='',preset='',createdAt=new Date()}={}){
  const modeStr=mode==='clean'?'Подготовка':mode==='tiktok'?'TikTok':'Варианты';
  const parts=[modeStr];
  if(inputs.length>0){
    const first=inputs[0];
    const firstName=typeof first==='string'?first:(first?.name||'');
    let base=Profiles.safeBase(firstName).replace(/_+/g,'_').replace(/^_|_$/g,'');
    if(base&&base!=='media'){
      const countSuffix=inputs.length>1?'_и_ещё_'+(inputs.length-1):'';
      parts.push(base+countSuffix);
    }else if(inputs.length>1){
      parts.push(inputs.length+'файлов');
    }
  }
  if(tag){
    const t=Profiles.safeTag(tag);
    if(t)parts.push(t);
  }else if(preset){
    const p=Profiles.safeTag(preset);
    if(p)parts.push(p);
  }
  const d=createdAt instanceof Date&&!Number.isNaN(createdAt.getTime())?createdAt:new Date(),pad=n=>String(n).padStart(2,'0');
  const stamp=d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())+'_'+pad(d.getHours())+'-'+pad(d.getMinutes());
  return parts.join('_').slice(0,110-stamp.length-1).replace(/_+$/,'')+'_'+stamp;
}
function createCreoAPI(root,{dataDir,engine:providedEngine,assetRoot=path.join(root,'assets'),libraryDir,onUpdated,desktop=process.env.CREOMAKER_DESKTOP==='1'}={}){
 const dir=dataDir||path.join(root,'data','creomaker'),uploads=path.join(dir,'uploads'),defaultResults=path.join(dir,'results'),previews=path.join(dir,'previews');
 // One visible folder for the user's tails, intros and music (Documents\\CreoMaker on the desktop).
 const userLibrary=path.resolve(libraryDir||process.env.CREO_LIBRARY_DIR||(desktop?path.join(os.homedir(),'Documents','CreoMaker'):path.join(dir,'library')));
 const configFile=path.join(dir,'config.json'),history=path.join(dir,'jobs');
 let results=defaultResults,outputMode=desktop?'beside':'folder';
 const mediaKinds=['inputs','tails','intros','music','tailMusic'];
 const allowedExts=kind=>kind==='inputs'?[...videoExts,...imageExts]:['tails','intros'].includes(kind)?videoExts:['music','tailMusic'].includes(kind)?audioExts:[];
 const samePath=(a,b)=>process.platform==='win32'||process.platform==='darwin'?a.toLowerCase()===b.toLowerCase():a===b;
 const isMissing=m=>Boolean(m.linked&&!fs.existsSync(m.path));
 async function checkLocalFile(raw,kind){
  if(typeof raw!=='string'||!raw||raw.length>4096||raw.includes('\0')||!path.isAbsolute(raw))throw Error('Нужен полный путь к файлу на этом компьютере.');
  const file=path.resolve(raw);if(!allowedExts(kind).includes(path.extname(file).toLowerCase()))throw Error('Этот тип файла не подходит для выбранной группы.');
  const stat=await fsp.stat(file).catch(()=>null);if(!stat?.isFile())throw Error('Файл не найден: '+file);
  return {path:file,size:stat.size,changed:stat.mtimeMs};
 }
 async function probeFor(file,kind){const probe=await engine.probe(file);if(['inputs','tails','intros'].includes(kind)&&!probe.width||['music','tailMusic'].includes(kind)&&!probe.audio)throw Error('В файле нет нужного видео или аудио потока.');return probe;}
 function ensureFile(m){if(isMissing(m))throw Error('Файл «'+m.name+'» не найден: '+m.path+'. Его переместили, переименовали или удалили. Укажите файл заново.');return m;}
 const engine=providedEngine||new Engine(root);
 // Measurements and finished parts (tails, intros, unchanged clips) survive a restart in the data folder.
 engine.dataDir||=dir;engine.cacheDir||=path.join(dir,'cache');
 const overlays=new Overlays(path.join(dir,'overlays')),waves=new Waves(engine,path.join(dir,'cache','waves')),proxies=new Proxies(engine,path.join(dir,'cache','proxy'));
 const media=new Map(),jobs=new Map(),tokens=new Map(),clients=new Set(),reservedJobs=new Set();let active=null,starting=false,queue=[],importCount=0,writeChain=Promise.resolve();
 const json=(res,status,value)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(value));};
 const atomic=(file,value)=>{
  writeChain=writeChain.catch(()=>{}).then(async()=>{
   const temp=file+'.tmp';
   await fsp.writeFile(temp,JSON.stringify(value));
   for(let attempt=0;;attempt++){
    try{await fsp.rename(temp,file);return;}
    catch(error){
     // Windows can briefly lock a file being read or scanned.
     if(process.platform!=='win32'||!['EPERM','EACCES','EBUSY'].includes(error.code)||attempt===4)throw error;
     await new Promise(resolve=>setTimeout(resolve,15*2**attempt));
    }
   }
  });
  return writeChain;
 };
 const saveConfig=()=>atomic(configFile,{outputDir:path.resolve(results)===path.resolve(defaultResults)?null:results,outputMode});
 const publicMedia=m=>({id:m.id,name:m.name,kind:m.kind,size:m.size,builtin:!!m.builtin,source:m.source,probe:m.probe,...(m.linked?{linked:true,location:m.path,missing:isMissing(m)}:{}),...(m.forgotten?{forgotten:true}:{})});
 const publicJob=j=>({id:j.id,status:j.status,progress:j.progress,label:j.label,logs:j.logs,outputs:j.outputs,createdAt:j.createdAt,mode:j.mode,error:j.error,outputDir:j.outputDir||path.join(results,j.id),total:j.total,active:j.status==='running'?j.active:undefined,sources:j.sources,summary:j.summary,queuePosition:j.status==='queued'?queue.findIndex(q=>q.job.id===j.id)+1:undefined});
 /* Files added together share one write: the one that waits for the write before it. */
 let waitingSave=null;
 const saveMedia=()=>waitingSave??=writeChain.catch(()=>{}).then(()=>{waitingSave=null;return atomic(path.join(dir,'library.json'),[...media.values()].filter(m=>!m.builtin).map(m=>({...m,path:m.linked?m.path:path.basename(m.path)})));});
 /* Deleting. A linked file stays on the disk and is only forgotten; while a job in the list still names it, the job can
    be repeated, so the entry is kept out of sight. A copy is deleted from the disk. Windows refuses that while a program
    has the file open: our own reading (waves, copies for viewing) is ended first, and a copy that something else holds
    is tried again with the next deletion and at every start. */
 async function sweep(){
  const named=new Set([...jobs.values()].flatMap(j=>(j.sources||[]).map(s=>s.id)));let freed=0,copies=[];
  for(const m of [...media.values()])if(m.forgotten){if(!m.linked&&path.dirname(m.path)===uploads)copies.push(m);else if(!named.has(m.id))media.delete(m.id);}
  await Promise.all(copies.map(m=>engine.release?.(m.path)));
  for(const wait of [0,200,800]){
   if(wait&&copies.length)await new Promise(resolve=>setTimeout(resolve,wait));
   const held=[];
   for(const m of copies){
    const error=await fsp.unlink(m.path).then(()=>null,e=>e);
    if(error&&error.code!=='ENOENT'){held.push(m);continue;}
    media.delete(m.id);if(!error)freed+=m.size||0;
   }
   copies=held;
  }
  return {freed,held:copies.length};
 }
 /** Files that the running export and the ones in the queue read. */
 const inWork=()=>new Set([active?.request,...queue.map(q=>q.request)].filter(Boolean).flatMap(r=>
  [...r.inputs,...r.tails||[],...r.intros||[],...[...r.music||[],...r.tailMusic||[]].map(t=>t.id)]));
 const stateDir=j=>j.stateDir||path.join(history,j.id);
 const reservationKey=id=>id.normalize('NFC').toLowerCase();
 async function isHistoryDir(target){
  const relative=path.relative(await fsp.realpath(history),await fsp.realpath(target));
  return relative===''||!path.isAbsolute(relative)&&relative!=='..'&&!relative.startsWith('..'+path.sep);
 }
 const persistJob=j=>{
  const saved=publicJob(j);
  if(path.dirname(saved.outputDir)===path.resolve(defaultResults))saved.outputDir='results/'+j.id;
  return atomic(path.join(stateDir(j),'job.json'),saved);
 };
 async function forgetJob(j){
  await writeChain.catch(()=>{});
  const folder=stateDir(j);
  await fsp.rm(path.join(folder,'job.json'),{force:true});
  jobs.delete(j.id);
  if(!j.stateDir){
   const reports=(j.outputs||[]).map(output=>output.verification?.report).filter(name=>name?.endsWith('.verification.json')&&path.basename(name)===name);
   await Promise.all(['request.json',...reports].map(name=>fsp.rm(path.join(folder,name),{force:true})));
   await fsp.rmdir(folder).catch(error=>{if(!['ENOENT','ENOTEMPTY'].includes(error.code))throw error;});
  }
 }
 let scanning;
 function refreshLibrary(){
  scanning??=Promise.all([bundledLibrary(assetRoot),bundledLibrary(userLibrary,{groups:userGroups,prefix:'folder/'})]).then(([assets,own])=>{
   const bundled=new Map([...assets,...own]);
   for(const [id,item] of media)if(item.builtin&&!bundled.has(id))media.delete(id);
   for(const [id,item] of bundled)media.set(id,item);
  }).finally(()=>{scanning=null;});
  return scanning;
 }
 function broadcast(j){const value='event: job\ndata: '+JSON.stringify(publicJob(j))+'\n\n';for(const c of clients)if(!c.write(value)){clients.delete(c);c.end();}}
 function broadcastAssets(p){const value='event: assets-progress\ndata: '+JSON.stringify(p)+'\n\n';for(const c of clients)if(!c.write(value)){clients.delete(c);c.end();}}
 const ready=(async()=>{
  try{
   const cfg=JSON.parse(await fsp.readFile(configFile,'utf8'));
   if(cfg&&typeof cfg.outputDir==='string'&&cfg.outputDir.trim())results=path.resolve(cfg.outputDir.trim());
   if(desktop&&['beside','folder'].includes(cfg?.outputMode))outputMode=cfg.outputMode;
  }catch{}
  if(process.env.CREO_OUTPUT_DIR)results=path.resolve(process.env.CREO_OUTPUT_DIR);
  await Promise.all([uploads,results,defaultResults,previews,history].map(d=>fsp.mkdir(d,{recursive:true})));
  await ensureUserLibrary(userLibrary).catch(()=>{});
  if(await isHistoryDir(results))results=defaultResults;
  try{const saved=JSON.parse(await fsp.readFile(path.join(dir,'library.json'),'utf8'));for(const m of saved){if(!validId(m.id)||typeof m.path!=='string'||!mediaKinds.includes(m.kind))continue;if(m.linked){if(path.isAbsolute(m.path))media.set(m.id,{...m,linked:true});continue;}if(path.basename(m.path)===m.path){const full=path.join(uploads,m.path);if(fs.existsSync(full))media.set(m.id,{...m,path:full});}}}catch(e){if(e.code!=='ENOENT')throw Error('Не удалось прочитать список файлов CreoMaker (library.json). Сам файл сохранён.');}
  await refreshLibrary();
  const scanDir=async (d,legacy=false)=>{
   try{
    for(const ent of await fsp.readdir(d,{withFileTypes:true})){
     if(!ent.isDirectory()||!validId(ent.name))continue;
     try{
      const j=JSON.parse(await fsp.readFile(path.join(d,ent.name,'job.json'),'utf8'));
      if(j.id!==ent.name||jobs.has(j.id))continue;
      delete j.stateDir;
      if(legacy)j.outputDir=j.stateDir=path.join(d,ent.name);
      else if(j.outputDir==='results/'+j.id)j.outputDir=path.resolve(defaultResults,j.id);
      else if(typeof j.outputDir!=='string'||!path.isAbsolute(j.outputDir)||path.basename(j.outputDir)!==j.id)continue;
      if(['running','queued'].includes(j.status)){
       j.status='interrupted';j.label='CreoMaker закрылся во время экспорта. Готовые файлы сохранены.';
       for(const output of j.outputs||[])if(output.verification?.status==='pending')output.verification={status:'unavailable',warnings:1,error:'Проверка прервана: CreoMaker закрылся.'};
      }
      jobs.set(j.id,j);
     }catch{}
    }
   }catch{}
  };
  await scanDir(history);
  await scanDir(results,true);
  if(path.resolve(results)!==path.resolve(defaultResults))await scanDir(defaultResults,true);
  for(const store of [overlays,waves])store.prune().catch(()=>{});
  removeLeftovers().catch(()=>{});
  if([...media.values()].some(m=>m.forgotten))sweep().then(saveMedia).catch(()=>{});
 })();
 /** Unfinished parts of exports that were cut off (a power loss, a killed process) stay next to the results. Folders
     touched within the last hour may belong to an export that is still running in another copy of the program. */
 async function removeLeftovers(){
  for(const folder of new Set([results,defaultResults,...[...jobs.values()].map(j=>path.dirname(j.outputDir))].map(d=>path.resolve(d))))
   for(const name of (await fsp.readdir(folder).catch(()=>[])).filter(name=>name.startsWith(workPrefix))){
    const file=path.join(folder,name),stat=await fsp.stat(file).catch(()=>null);
    if(stat&&Date.now()-stat.mtimeMs>3600e3)await fsp.rm(file,{recursive:true,force:true}).catch(()=>{});
   }
 }
 function openInFileManager(folder){
  const command={win32:'explorer.exe',darwin:'/usr/bin/open'}[process.platform]||'xdg-open';
  return new Promise((resolve,reject)=>{
   const child=spawn(command,[folder],{windowsHide:false,detached:true,stdio:'ignore'});
   child.once('error',()=>reject(Error('Не удалось открыть папку. Скопируйте её путь.')));
   child.once('spawn',()=>{child.unref();resolve();});
  });
 }
 async function bytes(req,limit){const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>limit)throw Error('Запрос слишком большой.');chunks.push(chunk);}return Buffer.concat(chunks);}
 async function body(req){const data=(await bytes(req,4e6)).toString('utf8');try{return JSON.parse(data||'{}')}catch{throw Error('Некорректный JSON.')}}
 function resolveMedia(id){const m=validId(id)&&media.get(id);if(!m||m.forgotten&&!m.linked)throw Error('Этого файла больше нет в CreoMaker. Добавьте его заново.');return m;}
 function authorize(req,url){const token=req.headers['x-creo-token']||url.searchParams.get('token');if(!tokens.has(token))return false;return true;}
 async function serve(req,res,file,download){const stat=await fsp.stat(file),headers={'Content-Type':mime[path.extname(file).toLowerCase()]||'application/octet-stream','Accept-Ranges':'bytes','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin'};
  if(download)headers['Content-Disposition']="attachment; filename*=UTF-8''"+encodeURIComponent(download);
  let start=0,end=stat.size-1,status=200;
  if(req.headers.range){const match=/^bytes=(\d*)-(\d*)$/.exec(req.headers.range);if(!match||(!match[1]&&!match[2])){res.writeHead(416,{'Content-Range':'bytes */'+stat.size});return res.end();}start=match[1]?Number(match[1]):Math.max(0,stat.size-Number(match[2]));end=match[1]&&match[2]?Math.min(end,Number(match[2])):end;if(start>end||start>=stat.size){res.writeHead(416,{'Content-Range':'bytes */'+stat.size});return res.end();}status=206;headers['Content-Range']=`bytes ${start}-${end}/${stat.size}`;}
  headers['Content-Length']=Math.max(0,end-start+1);res.writeHead(status,headers);if(req.method==='HEAD')return res.end();await pipeline(fs.createReadStream(file,{start,end}),res);
 }
 /* «Авто» compares the encoders only while nothing is being exported, and an export ends the comparison. */
 let comparison=null;
 function compareEncoders(){
  if(!comparison&&!active&&!starting&&!queue.length&&engine.compareEncoders){
   const ctrl=new AbortController();
   comparison={ctrl,done:engine.compareEncoders(ctrl.signal).catch(()=>{}).finally(()=>{comparison=null;})};
  }
  return comparison?.done;
 }
 function startJob(job,request,folder){
   const ctrl=new AbortController();active={id:job.id,ctrl,request};comparison?.ctrl.abort();job.status='running';job.label='Запуск';let last=0,lastLog='';const verifiedStates=new Map();broadcast(job);
   engine.process(request,resolveMedia,folder,{signal:ctrl.signal,reportDir:stateDir(job),resolveOverlay:id=>overlays.resolve(id),onUpdate:u=>{job.progress=Math.max(job.progress,u.progress);if(u.total)job.total=u.total;job.active=u.active;const completedFile=u.outputs.length>job.outputs.length;const checkChanged=u.outputs.some(output=>verifiedStates.get(output.name)!==output.verification?.status);for(const output of u.outputs)verifiedStates.set(output.name,output.verification?.status);job.outputs=u.outputs;if(completedFile||checkChanged)persistJob(structuredClone(job)).catch(e=>{job.error='Не удалось записать историю: '+e.message;ctrl.abort();});job.label=u.label;if(lastLog!==u.label){job.logs.push({time:new Date().toISOString(),text:u.label});job.logs=job.logs.slice(-250);lastLog=u.label;}if(Date.now()-last>300){last=Date.now();broadcast(job);}}})
   .then(outputs=>{job.outputs=outputs;job.status='completed';job.progress=1;const warnings=outputs.filter(output=>['warning','unavailable'].includes(output.verification?.status)).length;job.label=warnings?'Файлы сохранены. Проверка с замечаниями · '+warnings:'Готово. Все файлы сохранены локально.';})
   .catch(e=>{job.status=ctrl.signal.aborted&&!job.error?'cancelled':'failed';job.error=job.error||e.message;job.label=job.status==='cancelled'?(job.outputs.length?'Остановлено. Готовые файлы сохранены.':'Остановлено.'):'Обработка завершилась с ошибкой. Готовые файлы сохранены.';job.logs.push({time:new Date().toISOString(),text:job.label});})
   .finally(async()=>{active=null;await persistJob(job).catch(()=>{});broadcast(job);drain();});
 }
 function drain(){if(active||starting||!queue.length)return;const next=queue.shift();startJob(next.job,next.request,next.folder);persistJob(next.job).catch(()=>{});for(const q of queue)broadcast(q.job);}
 /* UI files that may be newer than the running server.cjs. After an in-app update only src/ is hot-reloaded;
    server.cjs (and its static file list) stays the old one until the app restarts. This module is reloaded,
    so it serves any UI stylesheet/script/page the old list does not know — otherwise new UI files 404 and
    the updated interface is broken until a restart. */
 async function serveUiFile(req,res,url){
  if(!['GET','HEAD'].includes(req.method))return false;
  const m=/^\/([\w-]+)\.(css|js|html)$/.exec(url.pathname);if(!m)return false;
  const dirs={css:['public/css'],js:['public/js','src/shared'],html:['public']}[m[2]];
  for(const dir of dirs){
   const file=path.join(root,dir,m[1]+'.'+m[2]);
   const stat=await fsp.stat(file).catch(()=>null);if(!stat?.isFile())continue;
   const type={css:'text/css',js:'text/javascript',html:'text/html'}[m[2]];
   if(m[1]==='macos-guide')res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
   const etag='"'+stat.size.toString(36)+'-'+Math.floor(stat.mtimeMs).toString(36)+'"';
   const common={'Cache-Control':'no-cache',ETag:etag,'X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY'};
   if(req.headers['if-none-match']===etag){res.writeHead(304,common).end();return true;}
   res.writeHead(200,{...common,'Content-Type':type,'Content-Length':stat.size});
   if(req.method==='HEAD')res.end();else fs.createReadStream(file).on('error',()=>res.destroy()).pipe(res);
   return true;
  }
  return false;
 }
 async function handle(req,res,url){
  if(!url.pathname.startsWith('/api/creo/'))return url.pathname==='/'?false:serveUiFile(req,res,url);
  try{
   await ready;
   const origin='http://'+req.headers.host;
   if(req.headers.origin&&req.headers.origin!==origin||req.headers['sec-fetch-site']&&!['same-origin','none'].includes(req.headers['sec-fetch-site'])){json(res,403,{error:'Разрешены только запросы локальной панели.'});return true;}
   const route=url.pathname.slice('/api/creo/'.length);
   if(route==='session'&&req.method==='GET'){
    if(tokens.size>64){json(res,429,{error:'Слишком много открытых сеансов. Перезапустите локальный сервер.'});return true;}
    const token=crypto.randomBytes(32).toString('hex');tokens.set(token,Date.now());json(res,200,{token});return true;
   }
   if(!authorize(req,url)){json(res,401,{error:'Откройте вкладку CreoMaker заново.'});return true;}
   if(route==='session'&&req.method==='DELETE'){tokens.delete(req.headers['x-creo-token']);json(res,200,{ok:true});return true;}
   if(route==='catalog'&&req.method==='GET'){await refreshLibrary();let ver='1.1.0';try{ver=JSON.parse(await fsp.readFile(path.join(root,'package.json'),'utf8')).version||ver;}catch{}json(res,200,{media:[...media.values()].filter(m=>m.linked||!m.forgotten).sort((a,b)=>a.name.localeCompare(b.name,'ru',{numeric:true})).map(publicMedia),jobs:[...jobs.values()].map(publicJob).reverse(),defaults,formats,platform:process.platform,version:ver,outputRoot:results,defaultOutputRoot:defaultResults,isCustomOutput:path.resolve(results)!==path.resolve(defaultResults),linkFiles:desktop,outputMode,libraryDir:userLibrary,available:fs.existsSync(engine.ffmpeg)&&fs.existsSync(engine.ffprobe)});return true;}
   if(route==='set-output-dir'&&req.method==='POST'){
    const b=await body(req);let raw=typeof b.path==='string'?b.path.trim():'';
    raw=raw.replace(/^["']+|["']+$/g,'').trim();
    if(!raw||path.resolve(raw)===path.resolve(defaultResults)){
     results=defaultResults;await saveConfig();
     json(res,200,{ok:true,outputRoot:results,defaultOutputRoot:defaultResults,isCustom:false});return true;
    }
    const target=path.resolve(raw);
    try{
     const st=await fsp.stat(target).catch(()=>null);
     if(st&&!st.isDirectory())throw Error('Указанный путь является файлом, а не папкой.');
     await fsp.mkdir(target,{recursive:true});
     if(await isHistoryDir(target))throw Error('Эта папка используется для истории задач.');
     const testFile=path.join(target,'.creo-write-test-'+Date.now());
     await fsp.writeFile(testFile,'creo');
     await fsp.unlink(testFile);
    }catch(err){throw Error('Не удалось получить доступ к папке ('+err.message+'). Проверьте путь и права записи.');}
    results=target;await saveConfig();
    json(res,200,{ok:true,outputRoot:results,defaultOutputRoot:defaultResults,isCustom:true});return true;
   }
   if(route==='open-root-folder'&&req.method==='POST'){
    await fsp.mkdir(results,{recursive:true});
    await openInFileManager(results);
    json(res,200,{ok:true,path:results});return true;
   }
   if(route==='open-library-folder'&&req.method==='POST'){
    const b=await body(req),sub=b.kind?userFolderFor(b.kind):'';
    if(b.kind&&!sub)throw Error('Неверная группа медиа.');
    await ensureUserLibrary(userLibrary);
    const folder=path.join(userLibrary,sub);
    await openInFileManager(folder);
    json(res,200,{ok:true,path:folder});return true;
   }
   if(route==='browse-output-dir'&&req.method==='POST'){
    let picked=null;
    if(process.platform==='darwin'){
     try{picked=execFileSync('osascript',['-e','POSIX path of (choose folder with prompt "Выберите папку для сохранения готовых креативов")'],{encoding:'utf8'}).trim()||null;}catch{}
    }else if(process.platform==='win32'){
     try{
      const ps="Add-Type -AssemblyName System.Windows.Forms; $f = New-Object System.Windows.Forms.FolderBrowserDialog; $f.Description = 'Выберите папку для вывода готовых роликов'; if($f.ShowDialog() -eq 'OK'){ $f.SelectedPath }";
      picked=execFileSync('powershell',['-NoProfile','-Sta','-Command',ps],{encoding:'utf8'}).trim()||null;
     }catch{}
    }
    json(res,200,{ok:true,path:picked,canceled:!picked});return true;
   }
   if(route==='update-check'&&req.method==='GET'){json(res,200,await Updater.checkUpdate(root));return true;}
   if(route==='update-apply'&&req.method==='POST'){
    if(active||starting)throw Error('Дождитесь завершения текущей обработки перед установкой обновления.');
    const result=await Updater.applyUpdate(root);
    if(typeof onUpdated==='function')await onUpdated();
    json(res,200,result);
    return true;
   }
   if(route==='assets-status'&&req.method==='GET'){json(res,200,await AssetsManager.getStatus(assetRoot));return true;}
   if(route==='assets-download'&&req.method==='POST'){
    AssetsManager.startDownload(assetRoot,{
     onProgress:p=>broadcastAssets(p),
     onComplete:async()=>{await refreshLibrary();broadcastAssets({status:'ready',percent:100,message:'Готово'});},
     onError:err=>broadcastAssets({status:'error',error:err.message})
    }).catch(()=>{});
    json(res,202,await AssetsManager.getStatus(assetRoot));
    return true;
   }
   if(route==='library'&&req.method==='GET'){await refreshLibrary();json(res,200,[...media.values()].filter(item=>item.builtin).map(publicMedia));return true;}
   if(route==='hardware'&&req.method==='GET'){
    // The plain answer comes at once. compare=1 also finds out which encoder is the fastest, refresh=1 forgets what is known.
    const refresh=url.searchParams.get('refresh')==='1'&&!active,compare=refresh||url.searchParams.get('compare')==='1';
    let info=await engine.hardware({refresh});if(compare&&info.measured===false){await compareEncoders();info=await engine.hardware();}
    json(res,200,info);return true;
   }
   if(route==='upload'&&req.method==='POST'){
    if(importCount>=2){json(res,429,{error:'Дождитесь завершения предыдущей загрузки.'});return true;}
    const kind=url.searchParams.get('kind'),name=path.basename(url.searchParams.get('name')||'').replace(/[\x00-\x1f]/g,''),ext=path.extname(name).toLowerCase();
    const allowed=allowedExts(kind);if(!allowed.includes(ext))throw Error('Этот тип файла не подходит для выбранной группы.');
    const id=crypto.randomUUID(),file=path.join(uploads,id+ext),temp=file+'.part';let size=0;importCount++;
    try{await pipeline(req,new Transform({transform(chunk,_,cb){size+=chunk.length;if(size>8*1024**3)return cb(Error('Один файл — максимум 8 ГБ.'));cb(null,chunk);}}),fs.createWriteStream(temp,{flags:'wx'}));await fsp.rename(temp,file);const probe=await engine.probe(file);if(['inputs','tails','intros'].includes(kind)&&!probe.width||['music','tailMusic'].includes(kind)&&!probe.audio)throw Error('В файле нет нужного видео или аудио потока.');const m={id,name,kind,size,path:file,probe};media.set(id,m);await saveMedia();json(res,201,publicMedia(m));}
    catch(e){await fsp.unlink(temp).catch(()=>{});if(!media.has(id))await fsp.unlink(file).catch(()=>{});throw e;}finally{importCount--;}
    return true;
   }
   if(route==='link'&&req.method==='POST'){
    // Desktop only: the file stays where it is, the library remembers its absolute path.
    if(!desktop)throw Error('Подключать файлы без копирования можно только в десктопной версии.');
    const b=await body(req),kind=b.kind;if(!mediaKinds.includes(kind))throw Error('Неверная группа медиа.');
    const file=await checkLocalFile(b.path,kind);
    const same=()=>[...media.values()].find(m=>m.linked&&m.kind===kind&&samePath(m.path,file.path));
    // A known file is read again only if it was replaced on the disk. One that was deleted here comes back under its old id.
    let m=same();const stale=!m||m.size!==file.size||m.changed!==file.changed,probe=stale?await probeFor(file.path,kind):m.probe;
    m||=same(); // several files are added at once, so the same one may have arrived meanwhile
    const added=!m;if(added){m={id:crypto.randomUUID(),name:path.basename(file.path),kind,path:file.path,linked:true};media.set(m.id,m);}
    if(stale||m.forgotten){Object.assign(m,{probe,size:file.size,changed:file.changed});delete m.forgotten;await saveMedia();}
    json(res,added?201:200,publicMedia(m));return true;
   }
   if(route==='relink'&&req.method==='POST'){
    if(!desktop)throw Error('Указать файл заново можно только в десктопной версии.');
    const b=await body(req),m=resolveMedia(b.id);if(!m.linked)throw Error('Этот файл хранится внутри CreoMaker, его не нужно указывать заново.');
    const file=await checkLocalFile(b.path,m.kind),probe=await probeFor(file.path,m.kind);
    Object.assign(m,{path:file.path,name:path.basename(file.path),size:file.size,changed:file.changed,probe});await saveMedia();json(res,200,publicMedia(m));return true;
   }
   if(route==='forget-media'&&req.method==='POST'){
    const b=await body(req);if(!Array.isArray(b.ids)||b.ids.length>20000)throw Error('Неверный список файлов.');
    const needed=inWork(),gone=[],busy=[];
    for(const id of new Set(b.ids)){
     const m=validId(id)&&media.get(id);if(!m||m.builtin||m.forgotten)continue;
     if(needed.has(id))busy.push(id);else{m.forgotten=true;gone.push(id);}
    }
    // Whatever happens to single files, the list on the disk says what is left.
    const swept=await sweep().finally(saveMedia);
    json(res,200,{ok:true,removed:gone.length,...swept,busy,kept:gone.filter(id=>media.get(id)?.linked)});return true;
   }
   if(route==='set-output-mode'&&req.method==='POST'){
    const b=await body(req);if(!['beside','folder'].includes(b.mode))throw Error('Неверный режим сохранения.');
    if(b.mode==='beside'&&!desktop)throw Error('Сохранение рядом с исходником доступно только в десктопной версии.');
    outputMode=b.mode;await saveConfig();json(res,200,{ok:true,outputMode});return true;
   }
   if(route==='probe'&&req.method==='POST'){const r=await body(req),m=ensureFile(resolveMedia(r.id));m.probe=await engine.probe(m.path);json(res,200,m.probe);return true;}
   if(route==='media'&&['GET','HEAD'].includes(req.method)){await serve(req,res,ensureFile(resolveMedia(url.searchParams.get('id'))).path);return true;}
   if(route==='preview'&&req.method==='POST'){
    // Stills are one short FFmpeg run each, so they also work while an export is running.
    const ctrl=new AbortController();res.on('close',()=>{if(!res.writableEnded)ctrl.abort()});
    const r=await body(req),m=ensureFile(resolveMedia(r.id)),s=config(r.settings),id=crypto.randomUUID(),file=path.join(previews,id+'.jpg');
    if(r.timeline)await engine.timeline(m.path,s,file,ctrl.signal);else if(r.source)await engine.sourceFrame(m.path,file,Number(r.time)||0,ctrl.signal);else await engine.preview(m.path,s,r.edit,file,Number(r.time)||0,ctrl.signal);
    const old=await Promise.all((await fsp.readdir(previews)).filter(n=>/^[\da-f-]+\.jpg$/.test(n)&&n!==id+'.jpg').map(async name=>({name,time:(await fsp.stat(path.join(previews,name))).mtimeMs})));old.sort((a,b)=>b.time-a.time);for(const entry of old.slice(49))await fsp.unlink(path.join(previews,entry.name)).catch(()=>{});
    json(res,200,{id});return true;
   }
   if(route==='overlay'&&req.method==='POST'){json(res,201,{id:await overlays.put(await bytes(req,24e6))});return true;}
   if(route==='waveform'&&req.method==='GET'){json(res,200,await waves.get(ensureFile(resolveMedia(url.searchParams.get('id'))).path));return true;}
   if(route==='proxy'&&req.method==='POST'){json(res,200,await proxies.ensure(ensureFile(resolveMedia((await body(req)).id)).path));return true;}
   if(route==='proxy'&&['GET','HEAD'].includes(req.method)){await serve(req,res,await proxies.resolve(ensureFile(resolveMedia(url.searchParams.get('id'))).path));return true;}
   if(route==='preview-image'&&['GET','HEAD'].includes(req.method)){const id=url.searchParams.get('id');if(!validId(id))throw Error('Неверное превью.');await serve(req,res,path.join(previews,id+'.jpg'));return true;}
   if(route==='jobs'&&req.method==='POST'){
    // Without ?queue=1 the single-job reservation is unchanged: a second concurrent start is rejected before reading the body.
    const wantsQueue=url.searchParams.get('queue')==='1';
    if(!wantsQueue&&(active||starting))throw Error('Дождитесь текущей обработки или добавьте задачу в очередь.');
    if(wantsQueue&&queue.length+reservedJobs.size>=20)throw Error('В очереди уже 20 задач. Дождитесь их выполнения.');
    if(!wantsQueue)starting=true;
    try{const request=await body(req);delete request.queue;request.settings=config(request.settings);
    if(!Array.isArray(request.inputs)||!request.inputs.length||request.inputs.length>200)throw Error('Добавьте от 1 до 200 исходников.');request.inputs=[...new Set(request.inputs)];if(request.settings.mode!=='unique'&&request.inputs.some(id=>!videoExts.includes(path.extname(resolveMedia(id).path).toLowerCase())))throw Error(request.settings.mode==='tiktok'?'Режим TikTok принимает только видео.':'«Подготовка» принимает только видео. Фото обрабатываются в «Вариантах».');request.inputs.forEach(id=>{if(resolveMedia(id).kind!=='inputs')throw Error('Нужен исходный файл.');});
    if(request.intros==null)request.intros=[];
    for(const key of ['tails','intros','music','tailMusic']){if(!Array.isArray(request[key])||request[key].length>100)throw Error('В группе должно быть не более 100 файлов.');request[key].forEach(v=>{if(resolveMedia(['tails','intros'].includes(key)?v:v.id).kind!==key)throw Error('Неверная группа медиа.');});}
    if(request.settings.mode==='clean'&&request.settings.tailmix&&!request.tails.length)throw Error('Хвосты включены, но не выбраны. Выберите хвосты или выключите их.');
    if(request.settings.mode==='clean'&&request.settings.intro&&!request.intros.length)throw Error('Начальная вставка включена, но не выбрана. Выберите вставку или выключите её.');
    if(request.presetName!=null&&(typeof request.presetName!=='string'||request.presetName.length>60))throw Error('Неверное название пресета.');
    const s=request.settings;
    // TikTok re-encodes the videos alone: tails, intros and music are not read, so they are not sent to the engine either.
    if(s.mode==='tiktok')Object.assign(request,{tails:[],intros:[],music:[],tailMusic:[],edits:{}});
    // Every file the engine will actually read must still exist (a linked file may have been moved).
    for(const id of request.inputs)ensureFile(resolveMedia(id));
    const used=[...(s.mode==='clean'&&s.tailmix?request.tails:[]),...(s.mode==='clean'&&s.intro?request.intros:[]),...(s.musicMix?request.music:[]),...(s.mode==='clean'&&s.tailmix&&s.musicMix&&!s.tailNoMusic?request.tailMusic||[]:[])];
    for(const v of used)ensureFile(resolveMedia(typeof v==='string'?v:v.id));
    // «Рядом с исходником»: one job per source folder, so each result lands next to its own source.
    const groups=new Map();
    for(const id of request.inputs){const m=resolveMedia(id),key=outputMode==='beside'&&m.linked?path.dirname(m.path):'';if(!groups.has(key))groups.set(key,[]);groups.get(key).push(id);}
    const extraQueued=wantsQueue?groups.size:groups.size-1;
    if(extraQueued&&queue.length+reservedJobs.size+extraQueued>20)throw Error('В очереди не хватит места: максимум 20 задач. Дождитесь их выполнения.');
    const created=[];
    for(const [sourceDir,ids] of groups){
     const sub={...request,inputs:ids};
     if(groups.size>1&&request.edits&&typeof request.edits==='object')sub.edits=Object.fromEntries(Object.entries(request.edits).filter(([k])=>ids.includes(k)));
     const resolvedInputs=ids.map(i=>resolveMedia(i));
     let root=results,note='';
     if(sourceDir){
      const beside=path.join(sourceDir,'CreoMaker');
      try{await fsp.mkdir(beside,{recursive:true});const probeFile=path.join(beside,'.creo-write-test-'+crypto.randomUUID());await fsp.writeFile(probeFile,'creo');await fsp.unlink(probeFile);root=beside;}
      catch(e){note='Не удалось сохранить рядом с исходником ('+sourceDir+': '+(e.code||e.message)+'). Результаты сохраняются в папку вывода: '+results;}
     }
     const baseId=generateJobFolder({createdAt:new Date(),mode:s.mode,inputs:resolvedInputs,tag:s.nameTag,preset:request.presetName});
     let id=baseId,suffix=1;
     while(jobs.has(id)||reservedJobs.has(reservationKey(id))||fs.existsSync(path.join(root,id))||fs.existsSync(path.join(results,id))||fs.existsSync(path.join(defaultResults,id))||fs.existsSync(path.join(history,id))){
       suffix++;
       id=`${baseId}_${suffix}`;
     }
     const tiktok=s.mode==='tiktok';
     const job={id,status:'running',progress:0,label:'Запуск',logs:[],outputs:[],createdAt:new Date().toISOString(),mode:s.mode,total:ids.length*(s.mode==='clean'?s.formats.length:tiktok?1:s.copies),
      sources:resolvedInputs.map(m=>({id:m.id,name:m.name})),summary:{mode:s.mode,formats:s.mode==='clean'?s.formats:[],...(s.mode==='clean'?{resolution:s.resolution}:{}),copies:s.mode==='unique'?s.copies:0,scale:s.scale,tailmix:s.mode==='clean'&&s.tailmix,intro:s.mode==='clean'&&s.intro,music:Boolean(!tiktok&&s.musicMix&&request.music?.length),nameTag:s.nameTag,preset:request.presetName||'',...(tiktok?{bitrate:s.tiktokBitrate,size:s.tiktokSize}:{})}};
     if(note)job.logs.push({time:new Date().toISOString(),text:note});
     const folder=path.resolve(root,id);job.outputDir=folder;
     const queued=wantsQueue||created.length>0;
     if(queued){job.status='queued';job.label='В очереди';}
     reservedJobs.add(reservationKey(id));
     try{
      await Promise.all([folder,stateDir(job)].map(d=>fsp.mkdir(d,{recursive:true})));
      await atomic(path.join(stateDir(job),'request.json'),sub);
      await persistJob(job);
     }finally{reservedJobs.delete(reservationKey(id));}
     jobs.set(id,job);
     if(queued){queue.push({job,request:sub,folder});broadcast(job);}
     else startJob(job,sub,folder);
     created.push(job);
    }
    drain();
    json(res,202,{...publicJob(created[0]),split:created.length});return true;}finally{if(!wantsQueue)starting=false;drain();}
   }
   if(route==='validate-project'&&req.method==='POST'){const w=await body(req);w.settings=config(w.settings);if(!Array.isArray(w.selected)||w.selected.length>200||!w.edits||typeof w.edits!=='object')throw Error('Некорректный проект.');for(const id of w.selected)if(resolveMedia(id).kind!=='inputs')throw Error('Неверный исходник.');if(w.intros==null)w.intros=[];for(const key of ['tails','intros','music','tailMusic']){if(!Array.isArray(w[key])||w[key].length>100)throw Error('Неверная группа '+key);for(const v of w[key]){const ids=['tails','intros'].includes(key);if(resolveMedia(ids?v:v.id).kind!==key)throw Error('Неверная группа медиа.');if(!ids&&(!Number.isFinite(v.volume)||v.volume<0||v.volume>200))throw Error('Неверная громкость.');}}const edits={};for(const [id,e]of Object.entries(w.edits)){const m=resolveMedia(id);if(m.kind!=='inputs')throw Error('Неверный исходник монтажа.');const p=await engine.probe(m.path);const {pieces,overlays:_,...checked}=editConfig(e,p.duration);edits[id]={...checked,...(e.segments?.length?{segments:pieces}:{}),...(Array.isArray(e.texts)?{texts:e.texts.slice(0,20)}:{}),time:Math.max(0,Math.min(p.duration,Number(e.time)||0))};}const {presets:userPresets,dropped}=Profiles.normalizePresets(w.userPresets);for(const p of userPresets){try{config({...w.settings,...p.settings});}catch(e){throw Error('Пресет «'+p.name+'»: '+e.message);}}json(res,200,{settings:w.settings,selected:w.selected,tails:w.tails,intros:w.intros,music:w.music,tailMusic:w.tailMusic,edits,userPresets,droppedPresets:dropped});return true;}
   if(route==='job-request'&&req.method==='GET'){const j=jobs.get(url.searchParams.get('id'));if(!j)throw Error('Задача не найдена.');const request=JSON.parse(await fsp.readFile(path.join(stateDir(j),'request.json'),'utf8'));delete request.queue;json(res,200,request);return true;}
   if(route==='cancel'&&req.method==='POST'){const r=await body(req);if(active?.id===r.id)active.ctrl.abort();else{const i=queue.findIndex(q=>q.job.id===r.id);if(i>=0){const [{job}]=queue.splice(i,1);job.status='cancelled';job.label='Убрана из очереди до запуска.';job.logs.push({time:new Date().toISOString(),text:job.label});await persistJob(job).catch(()=>{});broadcast(job);for(const q of queue)broadcast(q.job);}}json(res,200,{ok:true});return true;}
   if(route==='clear-jobs'&&req.method==='POST'){
    let cleared=0;
    for(const j of [...jobs.values()]){
     if(j.status==='running'||j.status==='queued')continue;
     await forgetJob(j);cleared++;
    }
    json(res,200,{ok:true,cleared});return true;
   }
   if(route==='delete-job'&&req.method==='POST'){
    const r=await body(req);const j=jobs.get(r.id);
    if(!j)throw Error('Задача не найдена.');
    if(j.status==='running'||j.status==='queued')throw Error('Нельзя удалить выполняющуюся задачу. Сначала остановите её.');
    await forgetJob(j);
    json(res,200,{ok:true,id:j.id});return true;
   }
   if(route==='events'&&req.method==='GET'){res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store','Connection':'keep-alive','X-Accel-Buffering':'no'});res.write(': connected\n\n');clients.add(res);for(const j of jobs.values())res.write('event: job\ndata: '+JSON.stringify(publicJob(j))+'\n\n');req.on('close',()=>clients.delete(res));return true;}
    if(route==='verification'&&req.method==='GET'){
     const job=jobs.get(url.searchParams.get('job')),name=url.searchParams.get('name');
     const output=job?.outputs.find(item=>item.name===name);
     const report=output?.verification?.report;
     if(!report||path.basename(report)!==report)throw Error('Отчёт проверки не найден.');
     const file=path.join(stateDir(job),report);
     if(url.searchParams.has('download'))await serve(req,res,file,report);
     else json(res,200,JSON.parse(await fsp.readFile(file,'utf8')));
     return true;
    }
    if(route==='output'&&['GET','HEAD'].includes(req.method)){const job=jobs.get(url.searchParams.get('job')),name=url.searchParams.get('name');if(!job||!job.outputs.some(o=>o.name===name)||path.basename(name)!==name)throw Error('Результат не найден.');await serve(req,res,path.join(job.outputDir||path.join(results,job.id),name),url.searchParams.has('download')?name:null);return true;}
   if(route==='open-folder'&&req.method==='POST'){
    const r=await body(req),job=jobs.get(r.id);
    if(!job)throw Error('Задача не найдена.');
    const folder=path.resolve(job.outputDir||path.join(results,job.id));
    const rel=path.relative(results,folder),relDef=path.relative(defaultResults,folder);
    const isInside=(!rel.startsWith('..')&&!path.isAbsolute(rel))||(!relDef.startsWith('..')&&!path.isAbsolute(relDef));
    if(!isInside&&path.basename(folder)!==job.id)throw Error('Неверный путь результата.');
    try{await fsp.access(folder);}catch{throw Error('Папка задачи не найдена на диске. Возможно, она была перемещена или удалена.');}
    const command={win32:'explorer.exe',darwin:'/usr/bin/open'}[process.platform]||'xdg-open';
    await new Promise((resolve,reject)=>{
     const child=spawn(command,[folder],{windowsHide:false,detached:true,stdio:'ignore'});
     child.once('error',()=>reject(Error('Не удалось открыть папку. Скопируйте её путь.')));
     child.once('spawn',()=>{child.unref();resolve();});
    });
    json(res,200,{ok:true,path:folder});return true;
   }
   json(res,404,{error:'Неизвестная операция CreoMaker.'});
  }catch(e){if(!res.headersSent&&!res.destroyed)json(res,400,{error:e.message});else if(!res.destroyed)res.end();}
  return true;
 }
 return {handle,ready,summaryJobs:()=>[...jobs.values()].map(j=>({id:'creo:'+j.id,kind:'creo',status:j.status})),close(){queue.length=0;active?.ctrl.abort();comparison?.ctrl.abort();engine.stop?.();for(const c of clients)c.end();clients.clear();}};
}
module.exports={createCreoAPI};
