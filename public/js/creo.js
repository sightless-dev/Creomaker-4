/* CreoMaker web workspace: sources → frame editor → output, plus job queue and results.
   Only media and settings use the local API; vault data, accounts and API keys never enter creoWorkspace. */
(() => {
 'use strict';
 const $=id=>document.getElementById(id),P=CreoProfiles;
 const workspaceStore = window.CreoWorkspaceStore || window.VaultStorage;
 const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const icon=name=>window.UIIcons?.icon(name)||'';
 const initial={...P.defaults,mode:'clean',tiktokBitrate:P.tiktok.bitrate,tiktokSize:'source',quality:false,compression:'custom',acceleration:'auto',country:'',metadataTitle:'',metadataTopic:'',metadataLanguage:'',metadataTags:{},nameTag:'',formats:['9:16','1:1'],scale:'crop',previewFormat:'',crf:28,preset:'ultrafast',threads:0,noise:false,bitrateEnabled:false,bitrate:12000,tailmix:true,intro:false,introSeconds:0,musicMix:true,musicNormalize:false,tailNoMusic:false,videoVolume:100,tailSeconds:60,fade:1.5,copies:1,uniqueNoise:5,hue:2,saturation:1.02,contrast:1.03,brightness:0,speed:2,flip:true,metadata:true,jpeg:95,zoom:2,rotate:1.5,blur:1,pitch:15,_speedVersion:2};
 /* One switch decides quality. Off = the fastest encode on any device (auto GPU, x264 ultrafast, CRF 28);
    on = a slower, cleaner encode. Nothing else about the encoder is exposed. */
 const SPEED={compression:'custom',acceleration:'auto',preset:'ultrafast',crf:28,threads:0,bitrateEnabled:false};
 const QUALITY={...SPEED,preset:'faster',crf:19};
 const applyQuality=s=>Object.assign(s,s.quality?QUALITY:SPEED);
 /* Settings saved by older versions: a compression profile or a low CRF meant «quality». */
 const migrateQuality=s=>{if(typeof s.quality!=='boolean')s.quality=(s.compression&&s.compression!=='custom')||Number(s.crf)<=22;return applyQuality(s);};
 /* «Подготовка» and TikTok take only videos; «Варианты» also takes photos. */
 const videoOnly=()=>workspace.settings.mode!=='unique';
 const modeNames={clean:'Подготовка',unique:'Варианты',tiktok:'TikTok'};
 const mbps=kbps=>(Math.round(Number(kbps)/100)/10).toLocaleString('ru-RU')+' Мбит/с';
 const runLabel=mode=>mode==='unique'?'Создать варианты':mode==='tiktok'?'Перекодировать для TikTok':'Создать видео';
 const formatLabels={'9:16':'Вертикаль','1:1':'Квадрат','16:9':'Широкий','4:5':'Лента','4:3':'Классика'};
 const scaleLabels={crop:'обрезка краёв',letterbox:'поля',stretch:'растяжение'};
 const statusLabels={queued:'В очереди',running:'В работе',completed:'Готово',failed:'Ошибка',cancelled:'Остановлена',interrupted:'Прервана'};
 const terminal=new Set(['completed','failed','cancelled','interrupted']);
 const rank=s=>terminal.has(s)?2:s==='running'?1:0;
 /* Video layers stored as ordered id lists (tails at the end, intros at the start); audio layers carry a volume. */
 const idKinds=new Set(['tails','intros']);
 const blankWorkspace=()=>({settings:{...initial},selected:[],tails:[],intros:[],music:[],tailMusic:[],edits:{},userPresets:[],hiddenInputs:[],hiddenSelected:[]});
 let platform='win32',libraryRefresh,libraryDir='';
 let token=null,opening=null,loaded=false,source=null,media=[],jobs=[],workspace=blankWorkspace(),current=null,selectedJob=null,saveTimer,previewSerial=0,busy=false,drag=null,visible=false,available=true;
 let frameReady=false,previewQueue=Promise.resolve(),previewTimer,importTask=null,uploadController=null,settingsDirty=false,presetFormMode=null;
 const timelineCache=new Map(),sourceCache=new Map(),refs=new Map(),history=P.createHistory(60);let lastCheckpoint={key:'',time:0};

 /* ---------- Basics ---------- */
 /* Fractional fields show a decimal comma like every other number in the app; code keeps reading and writing dot decimals. */
 const valueDesc=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value');
 function decimalize(root){for(const el of root.querySelectorAll('input[type=number]')){const step=Number(el.getAttribute('step'));if(!(step>0&&step<1))continue;
  const raw=valueDesc.get.call(el),dec=(String(el.getAttribute('step')).split('.')[1]||'').length;el.type='text';el.inputMode='decimal';el.dataset.decimal='1';el.autocomplete='off';el.spellcheck=false;el.pattern='\\s*-?\\d*((\\.|,)\\d+)?\\s*';
  Object.defineProperty(el,'value',{configurable:true,get(){return valueDesc.get.call(this).trim().replace(',','.');},set(v){const n=Number(String(v).replace(',','.'));valueDesc.set.call(this,v===''||v==null?'':Number.isFinite(n)?n.toFixed(dec).replace('.',','):String(v));}});
  el.value=raw;}}
 document.addEventListener('keydown',e=>{const t=e.target;if(!t?.dataset?.decimal||e.key!=='ArrowUp'&&e.key!=='ArrowDown'||t.disabled||t.readOnly)return;e.preventDefault();
  const step=Number(t.getAttribute('step'))||1,min=t.min===''?-Infinity:Number(t.min),max=t.max===''?Infinity:Number(t.max),dec=(String(step).split('.')[1]||'').length;
  const next=Math.min(max,Math.max(min,Math.round(((Number(t.value)||0)+(e.key==='ArrowUp'?step:-step))/step)*step));t.value=next.toFixed(dec);
  t.dispatchEvent(new Event('input',{bubbles:true}));t.dispatchEvent(new Event('change',{bubbles:true}));});
 const showFirstClip=()=>{const list=visibleInputs().filter(m=>!m.missing),first=list.find(m=>workspace.selected.includes(m.id)&&!(videoOnly()&&isImage(m)))||list.find(m=>!(videoOnly()&&isImage(m)));if(first)selectFile(first.id).catch(()=>{});};
 let activeToast = null;
 function showToast(text, error = false) {
  const container = $('cm-toasts');
  if (!container || !text || !text.trim()) return;
  const isProgress = /^(Копирование|Подключение|Подключаем|Сохраняем|Обновляем|Скачиваем|Проверяем|Останавливаем)/.test(text);
  // A «…» progress message is replaced by whatever comes next (its result), never left stacked under it.
  if (activeToast && activeToast.isConnected && !activeToast.classList.contains('is-leaving') && activeToast.dataset.progress === '1') {
   activeToast.classList.toggle('is-error', !!error);activeToast.classList.toggle('is-info', !error);
   activeToast.setAttribute('role', error ? 'alert' : 'status');activeToast.dataset.progress = isProgress ? '1' : '';
   const iconBox = activeToast.querySelector('.cm-toast-icon');if (iconBox) iconBox.innerHTML = icon(error ? 'alert' : 'info');
   const body = activeToast.querySelector('.cm-toast-body');if (body) body.textContent = text;
   activeToast.restartTimer?.(error ? 6500 : 3500);
   return;
  }
  if (activeToast && activeToast.isConnected && !activeToast.classList.contains('is-leaving')) {
   const isSameKind = (activeToast.classList.contains('is-error') === !!error);
   const prevText = activeToast.querySelector('.cm-toast-body')?.textContent || '';
   if (prevText === text || (isProgress && isSameKind)) {
    const body = activeToast.querySelector('.cm-toast-body');
    if (body) body.textContent = text;
    activeToast.restartTimer?.(error ? 6500 : 3500);
    return;
   }
  }
  while (container.children.length >= 3) {
   container.firstElementChild?.remove();
  }
  const toast = document.createElement('div');
  toast.className = 'cm-toast ' + (error ? 'is-error' : 'is-info');
  toast.dataset.progress = isProgress ? '1' : '';
  toast.setAttribute('role', error ? 'alert' : 'status');
  toast.innerHTML = '<span class="cm-toast-icon" aria-hidden="true">' + icon(error ? 'alert' : 'info') + '</span><div class="cm-toast-body">' + esc(text) + '</div><button type="button" class="cm-toast-close" aria-label="Закрыть">' + icon('close') + '</button>';
  let timer = null;
  const dismiss = () => {
   if (toast.classList.contains('is-leaving')) return;
   toast.classList.add('is-leaving');
   clearTimeout(timer);
   if (activeToast === toast) activeToast = null;
   setTimeout(() => toast.remove(), 220);
  };
  const startTimer = (ms) => {
   clearTimeout(timer);
   timer = setTimeout(dismiss, ms);
  };
  toast.dismiss = dismiss;
  toast.restartTimer = startTimer;
  toast.querySelector('.cm-toast-close')?.addEventListener('click', (e) => {
   e.stopPropagation();
   dismiss();
  });
  toast.addEventListener('mouseenter', () => clearTimeout(timer));
  toast.addEventListener('mouseleave', () => startTimer(2500));
  startTimer(error ? 6500 : 3500);
  container.appendChild(toast);
  activeToast = toast;
 }
 function dismissToasts(re) {
  for (const t of [...($('cm-toasts')?.children || [])]) if (re.test(t.querySelector('.cm-toast-body')?.textContent || '')) t.dismiss ? t.dismiss() : t.remove();
 }
 function clearToast() {
  activeToast?.dismiss?.();
 }
 const status = (text, error = false) => {
  const el = $('cm-status');
  if (el) {
   el.textContent = text;
   el.classList.toggle('error', error);
  }
  if (text && text.trim()) {
   showToast(text, error);
  } else {
   clearToast();
  }
 };
 // Messages written for people are plain Errors; a TypeError & co. is a bug and must not leak as raw text.
 const userMessage=err=>{if(err instanceof TypeError||err instanceof ReferenceError||err instanceof RangeError||err instanceof SyntaxError){console.error(err);return 'Не получилось выполнить действие. Попробуйте ещё раз.';}return err?.message||String(err);};
 const on=(id,event,fn)=>{const el=$(id);if(!el)return;el.addEventListener(event,e=>{try{Promise.resolve(fn(e)).catch(err=>status(userMessage(err),true));}catch(err){status(userMessage(err),true);}});};
 async function api(route,{method='GET',data,body,signal,query=''}={}){
  const res=await fetch('/api/creo/'+route+query,{method,headers:{'X-Creo-Token':token,...(data?{'Content-Type':'application/json'}:{})},body:data?JSON.stringify(data):body,signal});
  let out;try{out=await res.json();}catch{throw Error('Локальный обработчик вернул некорректный ответ ('+res.status+').');}
  if(!res.ok)throw Error(out.error||'Ошибка локального обработчика.');return out;
 }
 const mediaURL=id=>'/api/creo/media?id='+encodeURIComponent(id)+'&token='+token;
 const outputURL=(j,name,download=false)=>'/api/creo/output?job='+encodeURIComponent(j)+'&name='+encodeURIComponent(name)+'&token='+token+(download?'&download=1':'');
 const bytes=v=>(v>1024**3?(v/1024**3).toFixed(2)+' ГБ':(v/1024**2).toFixed(1)+' МБ').replace('.',',');
 const time=v=>Number.isFinite(Number(v))?Number(v).toFixed(2).replace('.',',')+' с':'—';
 const roundTime=v=>{const n=typeof v==='string'?Number(v.trim().replace(',','.')):Number(v);return Number.isFinite(n)?Math.round(n*100)/100:0;};
 const wholeTime=v=>Math.round(v)+' с';
 const plural=(n,one,few,many)=>{const a=Math.abs(n)%100,b=a%10;return n+' '+(a>10&&a<20?many:b===1?one:b>=2&&b<=4?few:many);};
 const askConfirm=(title,message,accept='OK',danger=/^(Удалить|Очистить)/.test(accept||''))=>new Promise(resolve=>{const d=$('cm-confirm-dialog');if(!d?.showModal){resolve(window.confirm(title+'\n'+message));return;}
  if(d.open)d.close('');$('cm-confirm-title').textContent=title;$('cm-confirm-message').textContent=message;const ok=$('cm-confirm-ok');ok.textContent=accept||'OK';ok.classList.toggle('danger',!!danger);ok.classList.toggle('primary',!danger);
  d.returnValue='';const done=()=>{d.removeEventListener('close',done);resolve(d.returnValue==='ok');};d.addEventListener('close',done);d.showModal();(danger?$('cm-confirm-cancel'):ok).focus();});
 const previewAPI=(options,valid=()=>true)=>{const next=previewQueue.catch(()=>{}).then(()=>valid()?api('preview',options):null);previewQueue=next;return next;};

 /* ---------- Persistence and undo ---------- */
 function save(){settingsDirty=true;clearTimeout(saveTimer);setSaved('Сохраняем…');saveTimer=setTimeout(()=>persist().catch(e=>status('Настройки не сохранены: '+e.message,true)),450);}
 function setSaved(text,error=false){$('cm-saved').textContent=text;$('cm-saved').classList.toggle('error',error);}
 async function persist(){clearTimeout(saveTimer);try{await workspaceStore.setting('creoWorkspace',structuredClone(workspace));}catch(e){setSaved('Не сохранено',true);throw e;}settingsDirty=false;setSaved('Сохранено');}
 const snapshot=()=>({settings:workspace.settings,selected:workspace.selected,tails:workspace.tails,intros:workspace.intros,music:workspace.music,tailMusic:workspace.tailMusic,edits:workspace.edits,hiddenInputs:workspace.hiddenInputs||[],hiddenSelected:workspace.hiddenSelected||[]});
 /** Records the state BEFORE a change. Repeated keyboard nudges with the same key within 1.5 s form one undo step. */
 function checkpoint(label,key=''){if($('cm-run-feedback')?.textContent)runFeedback();const now=Date.now();if(key&&lastCheckpoint.key===key&&now-lastCheckpoint.time<1500){lastCheckpoint.time=now;return;}lastCheckpoint={key,time:now};history.push(label,snapshot());updateUndo();}
 function updateUndo(){const b=$('cm-undo');b.disabled=!history.size||busyEditing();const label=history.peek();b.setAttribute('aria-label',label?'Отменить: '+label:'Отменить последнее изменение');b.dataset.tooltip=(label?'Отменить: '+label:'Нечего отменять')+' · Ctrl+Z';}
 const busyEditing=()=>!!drag;
 async function undo(){const step=history.pop();if(!step){status('Нечего отменять.');return;}Object.assign(workspace,step.state);lastCheckpoint={key:'',time:0};settingsHTML();renderFiles();renderLibrary();updateMode();if(current&&refs.has(current.id))loadEditorValues();save();schedulePreview();updateUndo();status('Отменено: '+step.label+'.');}

 /* ---------- Derived state ---------- */
 const visibleInputs=()=>media.filter(m=>m.kind==='inputs'&&!(workspace.hiddenInputs||[]).includes(m.id));
 const selectedMedia=()=>workspace.selected.map(id=>refs.get(id)).filter(Boolean);
 const isImage=m=>P.isImage(m);
 const durationOf=m=>m?.probe?.duration;
 function edit(){if(!current?.probe)return null;const duration=current.probe.duration;const e=workspace.edits[current.id] ||= {start:0,end:duration,strength:18,zones:[],time:0};e.end=P.trimEnd(e.end,duration);return e;}
 const hasEdit=id=>{const e=workspace.edits[id],m=refs.get(id);if(!e)return false;const d=roundTime(durationOf(m));return e.zones?.length>0||roundTime(e.start)>0||(d&&roundTime(e.end)<d-.01);};
 function plan(){return P.planBatch({settings:workspace.settings,inputs:selectedMedia().map(m=>({id:m.id,name:m.name,image:isImage(m),duration:durationOf(m)})),edits:workspace.edits,tails:workspace.tails,intros:workspace.intros,music:workspace.music});}
 const matchedPreset=()=>P.matchUserPreset(workspace.settings,workspace.userPresets);

 /* ---------- Settings column ---------- */
 const settingIcons={
  uniqueNoise:'grain',hue:'palette',saturation:'drop',contrast:'contrast',brightness:'sun',speed:'gauge',
  jpeg:'scene',zoom:'zoom',rotate:'rotate',blur:'focus',pitch:'music',
  gamma:'curve',vignette:'vignette',colorShift:'channels',pixelation:'grid',textureOpacity:'texture',tone:'moon',
  outputFps:'film',signalLevel:'volume',signalPitch:'waveform',signalCrop:'crop',crf:'target',preset:'clock',threads:'layers',compression:'chart'
 };
 const profileVectors={
  light:'<svg class="cm-profile-vec" viewBox="0 0 36 36" fill="none" aria-hidden="true"><rect x="1" y="1" width="34" height="34" rx="7" fill="currentColor" fill-opacity="0.04" stroke="currentColor" stroke-opacity="0.16"/><path d="M8 24c4-1.5 6.5-10 11.5-10 4 0 5.5 3.5 8.5-2" stroke="currentColor" stroke-opacity="0.8" stroke-width="1.5" stroke-linecap="round"/><circle cx="13" cy="14" r="2.2" stroke="currentColor" stroke-opacity="0.55" stroke-width="1.2"/></svg>',
  medium:'<svg class="cm-profile-vec" viewBox="0 0 36 36" fill="none" aria-hidden="true"><rect x="1" y="1" width="34" height="34" rx="7" fill="currentColor" fill-opacity="0.04" stroke="currentColor" stroke-opacity="0.16"/><rect x="8" y="9" width="20" height="18" rx="3" transform="rotate(-4 18 18)" stroke="currentColor" stroke-opacity="0.45" stroke-width="1.2"/><path d="M11 22l4.5-5 4.5 3.5 5.5-6.5" stroke="currentColor" stroke-opacity="0.85" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  heavy:'<svg class="cm-profile-vec" viewBox="0 0 36 36" fill="none" aria-hidden="true"><rect x="1" y="1" width="34" height="34" rx="7" fill="currentColor" fill-opacity="0.04" stroke="currentColor" stroke-opacity="0.16"/><rect x="7" y="10" width="17" height="16" rx="2.5" stroke="currentColor" stroke-opacity="0.3" stroke-width="1.2"/><rect x="12" y="10" width="17" height="16" rx="2.5" stroke="currentColor" stroke-opacity="0.75" stroke-width="1.3"/><path d="M15 21l3.5-4.5 3.5 3 4-5" stroke="currentColor" stroke-opacity="0.9" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  hardcore:'<svg class="cm-profile-vec" viewBox="0 0 36 36" fill="none" aria-hidden="true"><rect x="1" y="1" width="34" height="34" rx="7" fill="currentColor" fill-opacity="0.04" stroke="currentColor" stroke-opacity="0.16"/><g fill="currentColor"><rect x="8" y="8" width="5" height="5" rx="1" fill-opacity="0.75"/><rect x="15.5" y="8" width="5" height="5" rx="1" fill-opacity="0.25"/><rect x="23" y="8" width="5" height="5" rx="1" fill-opacity="0.55"/><rect x="8" y="15.5" width="5" height="5" rx="1" fill-opacity="0.25"/><rect x="15.5" y="15.5" width="5" height="5" rx="1" fill-opacity="0.8"/><rect x="23" y="15.5" width="5" height="5" rx="1" fill-opacity="0.3"/><rect x="8" y="23" width="11" height="4" rx="1" fill-opacity="0.65"/><rect x="21" y="23" width="7" height="4" rx="1" fill-opacity="0.35"/></g></svg>'
 };
 const metadataIcons={subtitle:'type',description:'list',synopsis:'book',keywords:'tag',genre:'flag',comment:'social',language:'globe',artist:'portrait',copyright:'lock'};
 const settingRow=(glyph,label,control)=>`<label class="cm-setting-row"><span class="cm-setting-label">${icon(glyph)}<span>${esc(label)}</span></span>${control}</label>`;
 $('cm-style-presets').innerHTML=P.presets.map(p=>`<button type="button" class="cm-style-preset" data-cm-profile="${p.id}" aria-pressed="false">${profileVectors[p.id]||''}<div class="cm-profile-info"><strong>${p.label}</strong></div></button>`).join('');
 function syncCopyPills(){
  const c=workspace.settings.copies,input=$('cm-copy-input');if(input&&document.activeElement!==input||input&&Number(input.value)!==c)input.value=c;
  document.querySelectorAll('[data-copy-step]').forEach(b=>{b.disabled=Number(b.dataset.copyStep)<0?c<=1:c>=50;});
 }
 function syncScaleUI(){
  const s=workspace.settings.scale||'crop';
  document.querySelectorAll('[data-scale]').forEach(b=>{const active=b.dataset.scale===s;b.classList.toggle('active',active);b.setAttribute('aria-checked',String(active));});
  if($('cm-scale'))$('cm-scale').value=s;
 }
 function showTailDuration(seconds){
  const mins=Math.floor(seconds/60),rest=seconds%60;
  const label=mins?mins+' мин'+(rest?' '+rest+' с':''):rest+' с';
  $('cm-tail-duration-val').textContent=label;
  $('cm-tail-slider').setAttribute('aria-valuetext',label);
 }
 function syncTailPills(){
  const sec=workspace.settings.tailSeconds||60;
  document.querySelectorAll('[data-quick-tail]').forEach(b=>{
   const active=Number(b.dataset.quickTail)===sec;
   b.classList.toggle('active',active);
   b.setAttribute('aria-pressed',String(active));
  });
  $('cm-tail-slider').value=sec;
  showTailDuration(sec);
 }
 function configurePlatform(){
  const isMac=platform==='darwin'||/macintosh|mac os x/i.test(navigator.userAgent);
  document.documentElement.classList.toggle('is-mac',isMac);
  $('cm-detect-gpu').hidden=false;
  $('cm-undo').dataset.tooltip=isMac?'Отменить · ⌘Z':'Отменить · Ctrl+Z';
  $('cm-undo').title=isMac?'Отменить · ⌘Z':'Отменить · Ctrl+Z';
 }
 /* The status bar and «Устройство» name the encoder CreoMaker picked, in plain words. */
 const encoderNames={h264_nvenc:'Видеокарта NVIDIA',hevc_nvenc:'Видеокарта NVIDIA',h264_amf:'Видеокарта AMD',hevc_amf:'Видеокарта AMD',h264_qsv:'Графика Intel',hevc_qsv:'Графика Intel',h264_videotoolbox:'Apple VideoToolbox',hevc_videotoolbox:'Apple VideoToolbox',libx264:'Процессор'};
 let hardwareInfo=null;
 function engineStatus(){const el=$('cm-ffmpeg');if(!el)return;el.classList.toggle('is-ready',available);el.classList.toggle('is-error',!available);
  const name=hardwareInfo?encoderNames[hardwareInfo.preferred]||hardwareInfo.preferred:'';
  el.textContent=available?'Готов'+(name?' · '+name:''):'FFmpeg не найден';
  el.title=available?'Кодирование: '+(name||'определяется')+'. Всё обрабатывается на этом компьютере.':'Без FFmpeg обработка недоступна.';
  if($('cm-hardware-name'))$('cm-hardware-name').textContent=name||(available?'Определяем…':'FFmpeg не найден');}
 async function detectHardware(){try{hardwareInfo=await api('hardware');}catch{hardwareInfo=null;}engineStatus();return hardwareInfo;}
 function settingsHTML(){const s=workspace.settings;
  const number=(key,label,min,max,step=1)=>settingRow(settingIcons[key],label,`<input data-cm-setting="${key}" type="number" min="${min}" max="${max}" step="${step}" value="${esc(s[key])}">`);
  const select=(key,label,options)=>settingRow(settingIcons[key],label,`<select data-cm-setting="${key}">${options.map(([v,text])=>`<option value="${v}" ${s[key]===v?'selected':''}>${text}</option>`).join('')}</select>`);
  $('cm-pro-fields').innerHTML=P.fields.filter(([key])=>key!=='outputFps'&&!key.startsWith('signal')).map(args=>number(...args)).join('')+select('tone','Тонирование',Object.entries(P.tones));profileStatus();
  $('cm-verification-fields').innerHTML=P.fields.filter(([key])=>key==='outputFps'||key.startsWith('signal')).map(args=>number(...args)).join('');decimalize($('creo-view'));
  $('cm-signal-change').checked=s.signalChange;$('cm-verify-results').checked=s.verifyResults;
  syncQuality();
  $('cm-formats').innerHTML=Object.entries(formatLabels).map(([key,label])=>{const [w,h]=P.formats[key]||[];return `<label class="cm-format" title="${key} · ${label} · ${w}×${h}"><input type="checkbox" data-format="${key}" ${s.formats.includes(key)?'checked':''}><span class="cm-ratio" data-ratio="${key}" aria-hidden="true"></span><strong>${key}</strong><small>${label}</small><em class="cm-format-dim">${w}×${h}</em></label>`;}).join('');
  $('cm-preview-format').value=s.previewFormat||'';if($('cm-scale'))$('cm-scale').value=s.scale;syncScaleUI();$('cm-noise').checked=s.noise;$('cm-tailmix').checked=s.tailmix;if($('cm-intro'))$('cm-intro').checked=!!s.intro;syncIntroDuration();$('cm-music-mix').checked=s.musicMix!==false;$('cm-music-normalize').checked=!!s.musicNormalize;if($('cm-tail-no-music'))$('cm-tail-no-music').checked=!!s.tailNoMusic;syncVideoVolume();$('cm-fade').value=s.fade;
  $('cm-unique-fields').innerHTML=[['uniqueNoise','Шум',0,15,1],['hue','Оттенок ±',0,10,.1],['saturation','Насыщенность',.95,1.1,.01],['contrast','Контраст',.95,1.1,.01],['brightness','Яркость',-.1,.1,.01],['speed','Скорость ± %',0,5,1],['jpeg','Качество JPEG',80,100,1],['zoom','Зум до %',0,5,.1],['rotate','Поворот ± °',0,5,.1],['blur','Размытие / резкость',0,5,.1],['pitch','Тон аудио ± %',0,30,1]].map(args=>number(...args)).join('');
  syncCopyPills();$('cm-flip').checked=s.flip;$('cm-metadata').checked=s.metadata;$('cm-name-tag').value=s.nameTag||'';
  $('cm-country').value=s.country;$('cm-metadata-title').value=s.metadataTitle;$('cm-meta-status').textContent='';metadataFields();
  syncTikTok();updateTailFields();renderPresets();updateNameExample();updateAdvancedSummary();
 }
 /* ---------- TikTok: bitrate (stored in kbit/s, shown in Mbit/s) and frame size ---------- */
 function syncTikTok(){const s=workspace.settings,kbps=s.tiktokBitrate||P.tiktok.bitrate,input=$('cm-tiktok-bitrate');if(!input)return;
  if(document.activeElement!==input)input.value=kbps/1000;
  document.querySelectorAll('[data-tiktok-bitrate]').forEach(b=>{const on=Number(b.dataset.tiktokBitrate)===kbps;b.classList.toggle('active',on);b.setAttribute('aria-pressed',String(on));});
  document.querySelectorAll('[data-tiktok-size]').forEach(b=>{const on=b.dataset.tiktokSize===(s.tiktokSize||'source');b.classList.toggle('active',on);b.setAttribute('aria-checked',String(on));});
  const m=current&&!isImage(current)&&current.probe?.width?current:selectedMedia().find(x=>!isImage(x)&&x.probe?.width),note=$('cm-tiktok-frame');
  if(note){if(m){const [w,h]=P.tiktokFrame(m.probe.displayWidth||m.probe.width,m.probe.displayHeight||m.probe.height,s.tiktokSize);note.textContent='«'+m.name+'»: '+(m.probe.displayWidth||m.probe.width)+'×'+(m.probe.displayHeight||m.probe.height)+' → '+w+'×'+h;}else note.textContent='';}}
 function setTikTokBitrate(kbps){const v=Math.round(Number(kbps));if(!(v>=P.tiktok.minBitrate&&v<=P.tiktok.maxBitrate))return;if(v!==workspace.settings.tiktokBitrate){checkpoint('битрейт TikTok','tiktokBitrate');workspace.settings.tiktokBitrate=v;save();updateEstimate();updateCaptions();}syncTikTok();}
 function profileStatus(){const p=P.match(workspace.settings),description=$('cm-profile-description');
  description.textContent=p?.description||'Свои настройки: готовый пресет не выбран. Выберите пресет выше или настройте эффекты ниже.';description.hidden=workspace.settings.mode!=='unique';
  document.querySelectorAll('[data-cm-profile]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.cmProfile===p?.id)));}
 function updateTailFields(){const s=workspace.settings,unique=s.mode==='unique',off=unique||!s.tailmix,musicOn=s.musicMix!==false;
  if($('cm-intro-duration-control'))$('cm-intro-duration-control').hidden=unique||!s.intro;
  $('cm-fade').disabled=off;$('cm-tail-fields').classList.toggle('is-off',off);
  if($('cm-tail-duration-control'))$('cm-tail-duration-control').hidden=off;
  syncTailPills();
  $('cm-music-normalize-row').hidden=!musicOn;
  const quietTail=!off&&!!s.tailNoMusic;if($('cm-tail-no-music-row'))$('cm-tail-no-music-row').hidden=off||!musicOn;
  const sub=$('cm-music-mix-sub');if(sub)sub.textContent=unique?'Музыка поверх каждого варианта':off?'Музыка поверх ролика, видеохвосты выключены':quietTail?'Фоновая музыка только поверх ролика, хвосты без неё':'Фоновая музыка поверх ролика и видеохвостов';
  const n=k=>workspace[k].length,seconds=s.tailSeconds;
  const length=seconds%60===0?seconds/60+' мин':seconds+' с';
  const parts=[];
  if(!unique&&s.intro)parts.push(n('intros')?'Вставка в начале: '+n('intros')+(s.introSeconds>0?' · '+introLabel(s.introSeconds):''):'Вставка: 0');
  if(!unique)parts.push(s.tailmix?(n('tails')?'Хвосты '+length:'Хвосты: 0'):'Без хвостов');
  parts.push(musicOn?(off?'Только аудио: '+n('music'):'Музыка: '+n('music')):'Аудио выкл.');
  if(quietTail&&musicOn)parts.push('хвосты без музыки');else if(!unique&&s.tailmix&&musicOn&&n('tailMusic'))parts.push('для хвостов: '+n('tailMusic'));
  if($('cm-layers-summary'))$('cm-layers-summary').textContent=parts.join(' · ');}
 function updateNameExample(){const s=workspace.settings,m=current&&workspace.selected.includes(current.id)?current:selectedMedia()[0]||current;const unique=s.mode==='unique';
  $('cm-name-example').textContent=P.outputName({index:0,name:m?.name||'ролик.mp4',target:unique?1:s.mode==='tiktok'?'tiktok':(s.formats[0]||'9:16'),mode:s.mode,image:unique&&isImage(m),tag:s.nameTag});}
 function updateMode(){const mode=workspace.settings.mode,unique=mode==='unique',tiktok=mode==='tiktok',clean=mode==='clean';
  document.querySelectorAll('[data-cm-mode]').forEach(b=>{const active=b.dataset.cmMode===mode;b.classList.toggle('active',active);b.setAttribute('aria-pressed',String(active));});
  $('cm-copy-control').hidden=!unique;$('cm-clean-settings').hidden=!clean;$('cm-tailmix-row').hidden=!clean;if($('cm-intro-row'))$('cm-intro-row').hidden=!clean;$('cm-unique-settings').hidden=!unique;$('cm-library').hidden=false;$('cm-preview-format').closest('label').hidden=!clean;
  if($('cm-scale-box'))$('cm-scale-box').hidden=!clean;
  // TikTok re-encodes the videos alone: no layers, sound overlays, frame edits or change checks.
  $('cm-tiktok-settings').hidden=!tiktok;$('cm-audio-tails-box').hidden=tiktok;$('cm-play-mix').hidden=tiktok;
  {const b=document.querySelector('[data-adv-tab="cm-verify-page"]');if(b)b.hidden=tiktok;}
  if(tiktok&&advTab==='cm-verify-page')selectAdvTab('cm-naming');
  // TikTok is governed by its bitrate, so the quality switch only applies to the other modes.
  if($('cm-quality-row'))$('cm-quality-row').hidden=tiktok;
  if($('cm-clean-extra'))$('cm-clean-extra').hidden=!clean;$('cm-style-presets').hidden=!unique;profileStatus();syncCopyPills();syncScaleUI();syncTailPills();syncTikTok();
  const ind=$('cm-mode-indicator');if(ind)ind.textContent=unique?'Стили и копии':tiktok?'Битрейт для TikTok':'Форматы и слои';
  syncPresetSectionVisibility();
  $('creo-view').dataset.cmMode=workspace.settings.mode;renderFiles();updateStage();updateNameExample();updateEstimate();
 }

 /* Copies: an inline stepper (− N +), typed values are clamped to 1–50. */
 function setCopies(value){const n=Math.max(1,Math.min(50,Math.round(Number(value))||1));
  if(n!==workspace.settings.copies){checkpoint('количество копий','copies');workspace.settings.copies=n;save();updateEstimate();}
  syncCopyPills();}
 on('cm-copy-control','click',event=>{const b=event.target.closest('[data-copy-step]');if(b)setCopies(workspace.settings.copies+Number(b.dataset.copyStep));});
 on('cm-copy-input','change',e=>setCopies(e.target.value));

 /* ---------- Advanced settings dialog: one level, a side list of sections ---------- */
 let advTab='cm-naming';
 function selectAdvTab(id){advTab=id;for(const b of document.querySelectorAll('[data-adv-tab]')){const on=b.dataset.advTab===id;b.setAttribute('aria-selected',String(on));b.tabIndex=on?0:-1;b.classList.toggle('active',on);}
  for(const page of document.querySelectorAll('.cm-adv-page'))page.hidden=page.id!==id;}
 function openAdvanced(tab){const first=[...document.querySelectorAll('[data-adv-tab]')].find(b=>!b.hidden)?.dataset.advTab;const want=tab||advTab;
  selectAdvTab(document.querySelector(`[data-adv-tab="${want}"]:not([hidden])`)?want:first);if(!$('cm-advanced-dialog').open)$('cm-advanced-dialog').showModal();document.querySelector(`[data-adv-tab="${advTab}"]`)?.focus();}
 function updateAdvancedSummary(){const s=workspace.settings,btn=$('cm-advanced-open');if(!btn)return;const parts=[],tiktok=s.mode==='tiktok';
  if(s.nameTag)parts.push('метка '+s.nameTag);if(s.country)parts.push('регион '+s.country);if(!s.verifyResults&&!tiktok)parts.push('без проверки');
  btn.classList.toggle('has-changes',parts.length>0);
  const label='Дополнительно'+(parts.length?': '+parts.join(', '):'');btn.title=label;btn.setAttribute('aria-label',label);}
 function syncQuality(){const t=$('cm-quality-toggle');if(t){t.checked=!!workspace.settings.quality;t.closest('label')?.setAttribute('title',workspace.settings.quality?'Качество: медленнее, чище картинка':'Скорость: максимально быстро на любом компьютере');}}
 on('cm-advanced-open','click',()=>openAdvanced());
 on('cm-advanced-close','click',()=>$('cm-advanced-dialog').close());on('cm-advanced-done','click',()=>$('cm-advanced-dialog').close());
 document.querySelector('.cm-adv-nav')?.addEventListener('click',e=>{const b=e.target.closest('[data-adv-tab]');if(b)selectAdvTab(b.dataset.advTab);});
 document.querySelector('.cm-adv-nav')?.addEventListener('keydown',e=>{if(!['ArrowDown','ArrowUp','Home','End'].includes(e.key))return;const tabs=[...document.querySelectorAll('[data-adv-tab]')].filter(b=>!b.hidden),i=tabs.findIndex(b=>b.dataset.advTab===advTab);
  const next=e.key==='Home'?0:e.key==='End'?tabs.length-1:(i+(e.key==='ArrowDown'?1:-1)+tabs.length)%tabs.length;e.preventDefault();selectAdvTab(tabs[next].dataset.advTab);tabs[next].focus();});
 $('cm-advanced-dialog')?.addEventListener('close',()=>{updateAdvancedSummary();$('cm-advanced-open')?.focus({preventScroll:true});});

 /* ---------- User presets ---------- */
 function syncPresetSectionVisibility(){const section=$('cm-preset-options');if(section)section.hidden=workspace.settings.mode!=='unique'&&!(workspace.userPresets||[]).length&&!presetFormMode;}
 function renderPresets(){const list=workspace.userPresets||[],sel=$('cm-user-preset'),chosen=list.find(p=>p.id===workspace.activePreset)?workspace.activePreset:'';
  sel.innerHTML='<option value="">— не выбран —</option>'+list.map(p=>`<option value="${esc(p.id)}">${esc(p.name)} · ${(modeNames[p.settings.mode]||modeNames.clean).toLowerCase()}${p.library?' · слои':''}</option>`).join('');sel.value=chosen;
  const has=!!chosen;
  $('cm-preset-bar').hidden=!list.length;$('cm-preset-manage').hidden=!has;
  for(const id of ['cm-preset-apply','cm-preset-update','cm-preset-rename','cm-preset-delete'])$(id).disabled=!has||!!presetFormMode;
  syncPresetSectionVisibility();presetState();}
 function presetState(){const match=matchedPreset(),active=(workspace.userPresets||[]).find(p=>p.id===workspace.activePreset);
  $('cm-preset-state').textContent=active&&match?.id!==active.id?'Настройки отличаются от выбранного пресета.':'';}
 function openPresetForm(mode){presetFormMode=mode;const active=workspace.userPresets.find(p=>p.id===workspace.activePreset);$('cm-preset-form').hidden=false;$('cm-preset-error').textContent='';
  $('cm-preset-form-title').textContent=mode==='rename'?'Новое название':'Название пресета';$('cm-preset-library-label').hidden=mode==='rename';$('cm-preset-library').checked=false;
  $('cm-preset-name').value=mode==='rename'?active?.name||'':'Пресет '+(workspace.userPresets.length+1);$('cm-preset-confirm').textContent=mode==='rename'?'Переименовать':'Сохранить';renderPresets();$('cm-preset-name').focus();$('cm-preset-name').select();}
 function closePresetForm(){presetFormMode=null;$('cm-preset-form').hidden=true;renderPresets();}
 const layers=()=>({tails:[...workspace.tails],intros:[...workspace.intros],music:structuredClone(workspace.music),tailMusic:structuredClone(workspace.tailMusic)});
 async function submitPresetForm(){const name=$('cm-preset-name').value;let list;
  try{if(presetFormMode==='rename')list=P.renamePreset(workspace.userPresets,workspace.activePreset,name);else{const p=P.createPreset(workspace.userPresets,{name,settings:workspace.settings,library:$('cm-preset-library').checked?layers():null});list=[...workspace.userPresets,p];workspace.activePreset=p.id;}}
  catch(e){$('cm-preset-error').textContent=e.message;$('cm-preset-name').setAttribute('aria-invalid','true');$('cm-preset-name').focus();return;}
  $('cm-preset-name').removeAttribute('aria-invalid');const mode=presetFormMode;workspace.userPresets=list;closePresetForm();
  try{await persist();status(mode==='rename'?'Пресет переименован.':'Пресет «'+list.find(p=>p.id===workspace.activePreset).name+'» сохранён.');}catch(e){status('Пресет создан, но не сохранён на устройстве: '+e.message,true);}
 }
 function applyUserPreset(){const p=workspace.userPresets.find(x=>x.id===workspace.activePreset);if(!p)throw Error('Выберите пресет.');checkpoint('пресет «'+p.name+'»');
  const kinds={tails:'tails',intros:'intros',music:'music',tailMusic:'tailMusic'};const r=P.applyPreset(workspace.settings,p,id=>refs.has(id));
  workspace.settings=migrateQuality({...initial,...r.settings,previewFormat:workspace.settings.previewFormat});if(r.library)for(const k of Object.keys(kinds))if(k!=='intros'||p.library?.intros)workspace[k]=r.library[k].filter(v=>refs.get(typeof v==='string'?v:v.id)?.kind===k);
  settingsHTML();renderLibrary();updateMode();save();schedulePreview();status('Применён пресет «'+p.name+'»'+(r.missing?' · '+plural(r.missing,'слой отсутствует','слоя отсутствуют','слоёв отсутствуют')+' на этом компьютере':'')+'. Ctrl+Z — отменить.');}

 /* ---------- Sources ---------- */
 function renderFiles(){const clean=videoOnly(),all=visibleInputs();
  const focused=$('cm-files').contains(document.activeElement)?document.activeElement:null,focusRow=focused?.closest('[data-media-id]')?.dataset.mediaId,focusPart=focused?.matches('input')?'input':focused?.matches('[data-remove-file]')?'[data-remove-file]':'[data-select-file]';
  $('cm-files').innerHTML=all.map(m=>{const image=isImage(m),skip=clean&&image,checked=workspace.selected.includes(m.id),active=current?.id===m.id;
   const cut=m.name.length>14?m.name.length-7:m.name.length,info=mediaInfo(m),thumb=thumbs.get(m.id);if(!thumb)requestThumb(m);
   return `<div class="cm-file${active?' active':''}${skip&&checked?' is-skipped':''}${m.missing?' is-missing':''}" role="listitem" data-media-id="${m.id}"><input type="checkbox" aria-label="В пакет: ${esc(m.name)}" ${checked?'checked':''}><button type="button" class="cm-file-select" data-select-file aria-current="${active}" title="${esc(m.name+(m.linked&&m.location?'\n'+m.location:''))}"><span class="cm-thumb${image?' is-photo':''}" data-thumb="${m.id}">${thumb?.url?`<img src="${thumb.url}" alt="">`:icon(image?'scene':'film')}</span><span class="cm-file-text"><strong class="cm-file-name"><span class="cm-name-head">${esc(m.name.slice(0,cut))}</span><span class="cm-name-tail">${esc(m.name.slice(cut))}</span></strong><small class="cm-file-meta" data-meta="${m.id}"${skip?' title="Фото обрабатываются только в «Вариантах», в «'+esc(modeNames[workspace.settings.mode])+'» они пропускаются"':''}>${skip?'<span class="cm-skip-tag">пропуск</span> ':''}${esc(info)}</small></span></button>${hasEdit(m.id)&&!image?`<span class="cm-file-flag" title="Есть обрезка или зоны размытия" aria-label="Есть монтаж">${icon('crop')}</span>`:''}${m.missing?`<button type="button" class="cm-badge cm-badge-missing" data-relink-file title="${esc(missingNote(m))}">нет файла</button>`:''}<button type="button" class="icon-button cm-file-remove" data-remove-file title="Удалить файл" aria-label="Удалить ${esc(m.name)}">${icon('close')}</button></div>`;}).join('');
  const hidden=media.filter(m=>m.kind==='inputs'&&(workspace.hiddenInputs||[]).includes(m.id)).length;
  const toggleBtn=$('cm-toggle-all-files');
  if(toggleBtn){toggleBtn.hidden=!all.length;const allChecked=all.length>0&&all.every(m=>workspace.selected.includes(m.id));toggleBtn.textContent=allChecked?'Снять все':'Выбрать все';}
  if(focusRow)$('cm-files').querySelector(`[data-media-id="${focusRow}"] ${focusPart}`)?.focus({preventScroll:true});
  $('cm-source-actions').hidden=!all.length&&!hidden;
  $('cm-empty-list').disabled=!all.length;$('cm-restore-list').disabled=!hidden;
  const copies=hiddenCopies(),dropCopies=$('cm-delete-copies');if(dropCopies){dropCopies.hidden=!copies.length;dropCopies.lastChild.textContent='Удалить копии ('+copies.length+')';dropCopies.title='Удалить копии убранных файлов из папки CreoMaker ('+bytes(copies.reduce((a,m)=>a+(m.size||0),0))+'). Исходные файлы не трогаются.';}
  $('cm-restore-list').hidden=!hidden;$('cm-restore-list').lastChild.textContent='Вернуть'+(hidden?' ('+hidden+')':'');$('cm-restore-list').title=hidden?'Вернуть в список '+plural(hidden,'убранный файл','убранных файла','убранных файлов'):'Убранных файлов нет';
  $('cm-drop').classList.toggle('is-empty',!all.length);
  updateEstimate();}
 /* Media list rows: a small frame, duration and size. Frames are grabbed in the page from the file itself, one at a
    time, so a long list never floods the local server or the FFmpeg preview queue. */
 const thumbs=new Map(),thumbQueue=[];let thumbBusy=false;
 const clock=v=>{const s=Math.max(0,Math.round(Number(v)||0));return Math.floor(s/60)+':'+String(s%60).padStart(2,'0');};
 function mediaInfo(m){const t=thumbs.get(m.id)||{},p=m.probe||{},w=p.width||t.width,h=p.height||t.height,d=p.duration||t.duration;
  if(m.missing)return 'Файл не найден';if(isImage(m))return 'Фото'+(w?' · '+w+'×'+h:'');return [d?clock(d):'',w?w+'×'+h:''].filter(Boolean).join(' · ')||'Видео';}
 function requestThumb(m){if(thumbs.has(m.id)||m.missing||!token)return;thumbs.set(m.id,{pending:true});thumbQueue.push(m);pumpThumbs();}
 async function pumpThumbs(){if(thumbBusy)return;thumbBusy=true;try{while(thumbQueue.length){const m=thumbQueue.shift();let r;try{r=await makeThumb(m);}catch{r={failed:true};}if(!m.url&&!refs.has(m.id))continue;thumbs.set(m.id,r);paintThumb(m);}}finally{thumbBusy=false;}}
 function drawThumb(source,w,h,fit){const c=document.createElement('canvas');
  // «contain» keeps the frame's own shape (result cards); «cover» fills a small list thumbnail.
  if(fit==='contain'){const k=240/Math.max(w,h);c.width=Math.max(1,Math.round(w*k));c.height=Math.max(1,Math.round(h*k));c.getContext('2d').drawImage(source,0,0,c.width,c.height);return c.toDataURL('image/jpeg',.78);}
  c.width=96;c.height=64;const k=Math.max(96/w,64/h),dw=w*k,dh=h*k;c.getContext('2d').drawImage(source,(96-dw)/2,(64-dh)/2,dw,dh);return c.toDataURL('image/jpeg',.72);}
 function makeThumb(m){const url=m.url||mediaURL(m.id),fit=m.fit;
  if(m.image??isImage(m))return new Promise((resolve,reject)=>{const img=new Image();img.onload=()=>{try{resolve({url:drawThumb(img,img.naturalWidth,img.naturalHeight,fit),width:img.naturalWidth,height:img.naturalHeight});}catch(e){reject(e);}};img.onerror=()=>reject(Error('image'));img.src=url;});
  return new Promise((resolve,reject)=>{const v=document.createElement('video');v.muted=true;v.preload='metadata';v.playsInline=true;
   const finish=(r,err)=>{clearTimeout(timer);v.removeAttribute('src');v.load();err?reject(err):resolve(r);},timer=setTimeout(()=>finish(null,Error('timeout')),10000);
   v.addEventListener('loadedmetadata',()=>{v.currentTime=Math.min(2,Math.max(.1,(v.duration||1)*.1));},{once:true});
   v.addEventListener('seeked',()=>{try{finish({url:drawThumb(v,v.videoWidth,v.videoHeight,fit),duration:v.duration,width:v.videoWidth,height:v.videoHeight});}catch(e){finish(null,e);}},{once:true});
   v.addEventListener('error',()=>finish({failed:true,duration:v.duration||0}),{once:true});v.src=url;});}
 function paintThumb(m){const t=thumbs.get(m.id);if(t?.url)for(const box of document.querySelectorAll(`[data-thumb="${CSS.escape(m.id)}"]`)){const keep=box.querySelector('.cm-output-play');box.innerHTML=`<img src="${t.url}" alt="">`;if(keep)box.append(keep);}
  if(t&&m.kind)for(const box of document.querySelectorAll(`[data-track-thumb="${CSS.escape(m.id)}"]`)){const portrait=(t.height||0)>(t.width||0);box.classList.toggle('is-portrait',portrait);if(t.url)box.innerHTML=`<img src="${t.url}" alt="">`;}
  const meta=$('cm-files').querySelector(`[data-meta="${m.id}"]`);if(meta){const tag=meta.querySelector('.cm-skip-tag');meta.textContent=mediaInfo(m);if(tag)meta.prepend(tag,' ');}}
 // Desktop: the real path of a dropped/picked file. Empty in the browser or with an older desktop shell.
 const localPath=file=>{if(!linkFiles||!window.creoDesktop?.getPathForFile)return '';try{return window.creoDesktop.getPathForFile(file)||'';}catch{return '';}};
 const missingNote=m=>m.missing?'Файл не найден: '+(m.location||m.name)+'. Нажмите, чтобы указать его заново.':'';
 function replaceMedia(m){const i=media.findIndex(x=>x.id===m.id);if(i>=0)media[i]=m;else media.push(m);refs.set(m.id,m);if(current?.id===m.id)current=m;}
 let relinkId=null;
 function relink(id){if(!refs.get(id)?.linked)return;relinkId=id;const input=$('cm-pick-relink');input.accept=refs.get(id).kind==='inputs'?'.mp4,.mov,.avi,.mkv,.webm,.jpg,.jpeg,.png,.webp,.bmp,.tiff':idKinds.has(refs.get(id).kind)?'.mp4,.mov,.avi,.mkv,.webm':'.mp3,.wav,.aac,.m4a,.ogg,.flac';input.click();}
 async function relinkPicked(file){const id=relinkId;relinkId=null;if(!id||!file)return;const local=localPath(file);if(!local)throw Error('Не удалось получить путь к файлу.');
  const m=await api('relink',{method:'POST',data:{id,path:local}});replaceMedia(m);renderFiles();renderLibrary();status('Файл найден: '+m.location);if(current?.id===id)await selectFile(id);}
 const hiddenCopies=()=>media.filter(m=>m.kind==='inputs'&&!m.builtin&&!m.linked&&(workspace.hiddenInputs||[]).includes(m.id));
 async function deleteHiddenCopies(){const list=hiddenCopies();if(!list.length)return;if(busy||importTask)throw Error('Дождитесь окончания обработки.');
  const size=list.reduce((a,m)=>a+(m.size||0),0);
  if(!await askConfirm('Удалить копии убранных файлов?',plural(list.length,'копия','копии','копий')+' · '+bytes(size)+'. Это копии внутри CreoMaker, ваши исходные файлы не трогаются. Вернуть их из библиотеки будет нельзя.','Удалить',true))return;
  const r=await api('forget-media',{method:'POST',data:{ids:list.map(m=>m.id)}});const gone=new Set(list.map(m=>m.id));
  media=media.filter(m=>!gone.has(m.id));for(const id of gone)refs.delete(id);workspace.hiddenInputs=(workspace.hiddenInputs||[]).filter(id=>!gone.has(id));await persist();renderFiles();
  status('Удалено '+plural(r.removed,'копия','копии','копий')+', освобождено '+bytes(r.freed)+'.');}
 async function upload(files,kind){if(importTask)throw Error('Дождитесь добавления предыдущих файлов.');uploadController=new AbortController();importTask=uploadFiles(files,kind,uploadController.signal).finally(()=>{importTask=null;uploadController=null;updateEstimate();});updateEstimate();return importTask;}
 async function uploadFiles(files,kind,signal){const exts=kind==='inputs'?/\.(mp4|mov|avi|mkv|webm|jpg|jpeg|png|webp|bmp|tiff)$/i:idKinds.has(kind)?/\.(mp4|mov|avi|mkv|webm)$/i:/\.(mp3|wav|aac|m4a|ogg|flac)$/i;
  const selected=[...files].filter(f=>exts.test(f.name));if(!selected.length)throw Error('Нет подходящих медиафайлов.');let added=0,last=null;const failed=[],imported=[];
  for(const file of selected){const local=localPath(file);status(`${local?'Подключение без копирования':'Копирование на этот компьютер'}: ${added+failed.length+1}/${selected.length} · ${file.name}`);
   try{const m=local?await api('link',{method:'POST',data:{kind,path:local},signal}):await api('upload?kind='+kind+'&name='+encodeURIComponent(file.name),{method:'POST',body:file,signal});
    // Linking the same file twice returns the existing library entry.
    if(refs.has(m.id))media[media.findIndex(x=>x.id===m.id)]=m;else media.push(m);refs.set(m.id,m);added++;last=m;imported.push(m);
    if(kind==='inputs'){if(!workspace.selected.includes(m.id))workspace.selected.push(m.id);workspace.hiddenInputs=(workspace.hiddenInputs||[]).filter(v=>v!==m.id);}
    else if(!workspace[kind].some(v=>(typeof v==='string'?v:v.id)===m.id))workspace[kind].push(idKinds.has(kind)?m.id:{id:m.id,volume:8});await persist();}
   catch(e){if(signal.aborted)throw e;failed.push(file.name+': '+e.message);}}
  renderFiles();renderLibrary();
  if(failed.length)status('Добавлено '+added+' из '+selected.length+'. Не добавлены: '+failed.slice(0,3).join('; '),true);else status('');
  // The import ends here; the first preview renders independently and never holds the run button.
  // Open the first file of this import that the current mode can process (a photo is skipped in Подготовка).
  const first=imported.find(m=>!(videoOnly()&&isImage(m)))||last;
  if(kind==='inputs'&&first)selectFile(first.id).catch(e=>status(userMessage(e),true));}

 /* ---------- Editor ---------- */
 const compactPreview=matchMedia('(max-width:600px)');
 function setCompactPreview(expanded){
  $('cm-editor').dataset.compactPreview=expanded?'open':'closed';
  const toggle=$('cm-preview-toggle'),label=expanded?'Свернуть предпросмотр':'Показать предпросмотр';
  toggle.setAttribute('aria-expanded',String(expanded));
  toggle.setAttribute('aria-label',label);toggle.title=label;
 }
 on('cm-preview-toggle','click',()=>setCompactPreview($('cm-editor').dataset.compactPreview!=='open'));
 const previewStatus=(message='')=>{$('cm-preview-status').textContent=message;};
 function updateStage(){const mode=workspace.settings.mode,whole=mode!=='clean',tiktok=mode==='tiktok',image=current&&isImage(current),cleanImage=videoOnly()&&image;
  $('cm-edit-controls').hidden=whole||!!image;$('cm-scrub').hidden=!!image;
  const qm=$('cm-quick-montage');if(qm)qm.hidden=whole||!!image;
  $('cm-trim-range').hidden=whole;
  const note=$('cm-mode-note');if(note){const edited=whole&&current&&!image&&hasEdit(current.id);note.hidden=!edited;if(edited)note.textContent=tiktok?'В режиме TikTok ролик перекодируется целиком: обрезка и размытие из «Подготовки» здесь не применяются.':'В «Вариантах» ролик обрабатывается целиком: обрезка и размытие из «Подготовки» здесь не применяются.';}
  // TikTok changes no pixels apart from the frame size, so «До / после» would show the same frame twice.
  const view=tiktok?'result':workspace.view||'result';
  $('cm-compare').dataset.view=cleanImage?'source':view;
  $('cm-image-note').hidden=!cleanImage;if(cleanImage)$('cm-image-note').innerHTML='Фото не обрабатываются в «'+esc(modeNames[mode])+'» и будут пропущены. <button type="button" class="cm-text-button" data-switch-mode="unique">Перейти к «Вариантам»</button>';
  document.querySelector('.cm-view-switch').hidden=tiktok;
  document.querySelectorAll('[data-cm-view]').forEach(b=>{b.setAttribute('aria-pressed',String(b.dataset.cmView===view));b.disabled=cleanImage;});
  $('cm-preview-empty').hidden=!!current;$('cm-stage').hidden=!current;
  if(!current){$('cm-selected-name').textContent='';setCompactPreview(false);previewStatus();}
  updateTrimUI();updateCropGuide();syncTikTok();}
 function trimEndDisplay(end,duration){return end===duration&&duration>=1?Math.round(duration):roundTime(end);}
 function loadEditorValues(){const e=edit();if(!e)return;$('cm-start').value=roundTime(e.start);$('cm-end').value=trimEndDisplay(e.end,current.probe.duration);$('cm-strength').value=e.strength;$('cm-seek').value=e.time||0;$('cm-position').textContent=positionText(e.time||0);renderZones();updateTrimUI();}
 async function selectFile(id,{showEditor=false}={}){const serial=++previewSerial;frameReady=false;drag=null;closeCopyPanel();resetStageVideo();$('cm-zones').replaceChildren();$('cm-drawing').hidden=true;$('cm-frame').hidden=true;$('cm-source-frame').hidden=true;
  current=refs.get(id);if(!current)return;renderFiles();$('cm-selected-name').textContent=current.name;const selected=current;
  if(!selected.probe){selected.probe=await api('probe',{method:'POST',data:{id}});paintThumb(selected);}if(serial!==previewSerial)return;
  if(!current.probe.width)throw Error('Файл не содержит изображения.');
  const fps=current.probe.frameRate||30;$('cm-seek').max=current.probe.duration;$('cm-seek').step=String(Math.max(.001,Math.round(1000/fps)/1000));$('cm-seek').disabled=current.probe.image;
  loadEditorValues();updateStage();
  if(showEditor){if(compactPreview.matches)setCompactPreview(true);$('cm-editor').scrollIntoView({block:'nearest'});}
  $('cm-timeline').hidden=true;
  updateNameExample();await preview();
  if(current?.id===id&&!current.probe.image&&workspace.settings.mode==='clean'&&!busy){try{const key=id+':'+(workspace.settings.previewFormat||workspace.settings.formats[0])+':'+workspace.settings.scale;let image=timelineCache.get(key);
   if(!image){const p=await previewAPI({method:'POST',data:{id,settings:structuredClone(workspace.settings),timeline:true}},()=>current?.id===id&&visible);if(!p)return;image=await readPreview(p.id);timelineCache.set(key,image);if(timelineCache.size>20)timelineCache.delete(timelineCache.keys().next().value);}
   if(current?.id===id&&token){$('cm-timeline').src=image;$('cm-timeline').hidden=false;}}catch(e){status(e.message,true);}}
 }
 async function readPreview(id){const res=await fetch('/api/creo/preview-image?id='+id+'&token='+token);if(!res.ok)throw Error('Кадр недоступен. Нажмите «Обновить кадр».');const blob=await res.blob();
  const data=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsDataURL(blob);});const image=new Image();image.src=data;await image.decode();if(!image.naturalWidth)throw Error('Пустое изображение кадра');return data;}
 function schedulePreview(){clearTimeout(previewTimer);if(!current||busy)return;previewStatus('Обновляем кадр…');previewTimer=setTimeout(()=>preview().catch(e=>status(e.message,true)),350);}
 const targetFormat=()=>workspace.settings.previewFormat||workspace.settings.formats[0];
 async function preview(){
  if(!current||!current.probe)return;if(busy){previewStatus('Кадр обновится после обработки');return;}
  const id=current.id,serial=++previewSerial,t=edit()?.time||0,cleanImage=videoOnly()&&isImage(current);frameReady=false;
  previewStatus($('cm-frame').hidden?'Загружаем кадр…':'Обновляем кадр…');
  const valid=()=>serial===previewSerial&&current?.id===id&&!!token;
  try{
   if(!cleanImage){const r=await previewAPI({method:'POST',data:structuredClone({id,settings:workspace.settings,edit:edit(),time:t})},valid);if(!r||!valid())return;
    const image=await readPreview(r.id);if(!valid())return;$('cm-frame').src=image;$('cm-frame').hidden=false;if(stageVideo.paused)stageVideo.hidden=true;
    const ratio=workspace.settings.mode==='clean'?targetFormat().split(':').map(Number):[current.probe.width,current.probe.height];$('cm-frame-wrap').style.setProperty('--ar',ratio[0]+'/'+ratio[1]);$('cm-frame-wrap').classList.toggle('cm-wide',ratio[0]>ratio[1]);
    frameReady=true;renderZones();}
   if(cleanImage||workspace.view==='split'&&workspace.settings.mode!=='tiktok')await sourcePreview(id,t,valid);
   if(!valid())return;
   previewStatus();$('cm-position').textContent=positionText(t);updateCaptions();
  }catch(error){if(serial===previewSerial){previewStatus('Кадр недоступен');status(error.message,true);}throw error;}
 }
 async function sourcePreview(id,t,valid){let image;const m=refs.get(id);
  if(isImage(m))image=mediaURL(id);else{const key=id+':'+t.toFixed(3);image=sourceCache.get(key);if(!image){const r=await previewAPI({method:'POST',data:{id,settings:{},source:true,time:t}},valid);if(!r||!valid())return;image=await readPreview(r.id);sourceCache.set(key,image);if(sourceCache.size>30)sourceCache.delete(sourceCache.keys().next().value);}}
  if(!valid())return;$('cm-source-frame').src=image;$('cm-source-frame').hidden=false;$('cm-source-wrap').style.setProperty('--ar',m.probe.width+'/'+m.probe.height);updateCropGuide();}
 function updateCaptions(){stageFit();if(!current?.probe)return;const s=workspace.settings,f=targetFormat(),[w,h]=P.formats[f]||[];
  $('cm-source-caption').textContent=(videoOnly()&&isImage(current)?'Исходник · ':'До · ')+current.probe.width+'×'+current.probe.height;
  if(s.mode==='tiktok'){const [tw,th]=P.tiktokFrame(current.probe.displayWidth||current.probe.width,current.probe.displayHeight||current.probe.height,s.tiktokSize);$('cm-result-caption').textContent='TikTok · '+tw+'×'+th+' · '+mbps(s.tiktokBitrate);return;}
  $('cm-result-caption').textContent=s.mode==='unique'?'После · пример варианта':'После · '+f+' · '+w+'×'+h+' · '+scaleLabels[s.scale];}
 /** Shows on the original frame which area survives the selected format (crop) or that bars/stretch are used. */
 function updateCropGuide(){const g=$('cm-crop-guide');if(!current?.probe?.width||workspace.settings.mode!=='clean'){g.hidden=true;return;}
  const [fw,fh]=targetFormat().split(':').map(Number),W=current.probe.width,H=current.probe.height,target=fw/fh,src=W/H,s=workspace.settings.scale;g.hidden=false;g.dataset.scale=s;
  if(s==='crop'){let w=1,h=1;if(src>target)w=target/src;else h=src/target;Object.assign(g.style,{left:(1-w)/2*100+'%',top:(1-h)/2*100+'%',width:w*100+'%',height:h*100+'%'});g.textContent=Math.abs(w*h-1)<.005?'Кадр целиком':'Остаётся в кадре '+targetFormat();}
  else{Object.assign(g.style,{left:'0',top:'0',width:'100%',height:'100%'});g.textContent=s==='letterbox'?(Math.abs(src-target)<.01?'Кадр целиком':'Целиком + поля'):'Растягивается до '+targetFormat();}}
 function updateTrimUI(){const e=edit(),d=current?.probe?.duration;if(!e||!d||current.probe.image){$('cm-trim-length').textContent='';return;}
  Object.assign($('cm-trim-range').style,{left:e.start/d*100+'%',width:Math.max(0,(e.end-e.start)/d*100)+'%'});for(const h of $('cm-trim-range').querySelectorAll('[data-trim]')){const v=e[h.dataset.trim];h.setAttribute('aria-valuemin','0');h.setAttribute('aria-valuemax',String(Math.round(d*100)/100));h.setAttribute('aria-valuenow',String(Math.round(v*100)/100));h.setAttribute('aria-valuetext',time(v));}$('cm-playhead').style.left=Math.min(100,(e.time||0)/d*100)+'%';
  const len=e.end-e.start,s=workspace.settings,hasAudio=s.musicMix!==false&&workspace.music.length>0;
  const trimmed=s.mode==='clean'&&(e.start>0||e.end<d-.01),info=$('cm-trim-info');if(info){info.hidden=!trimmed;if(trimmed)info.textContent='Фрагмент '+time(e.start).replace(' с','')+'–'+time(e.end)+' · '+time(len);}
  $('cm-trim-length').textContent=s.mode!=='clean'?'Длительность '+wholeTime(d)+(hasAudio?' · с музыкой':''):'Фрагмент '+(e.start===0&&e.end===d&&d>=1?wholeTime(len):time(len))+(s.intro&&workspace.intros.length?' · со вставкой в начале':'')+(s.tailmix?' · с хвостами '+wholeTime(len+s.tailSeconds):hasAudio?' · с музыкой':'');}
 function setTime(t){const e=edit();if(!e)return;const d=current.probe.duration;e.time=Math.max(0,Math.min(d,roundTime(t)));$('cm-seek').value=e.time;$('cm-position').textContent=positionText(e.time);updateTrimUI();save();schedulePreview();}
 function stepFrame(dir){if(!current?.probe||current.probe.image)return;stopStagePlayback();setTime((edit().time||0)+dir/(current.probe.frameRate||30));}
 function setTrim(key,value){const e=edit(),d=current.probe.duration,rounded=roundTime(value),v=key==='end'?P.trimEnd(rounded,d):rounded;
  const start=key==='start'?v:e.start,end=key==='end'?v:e.end;
  if(v<0||v>d)throw Error('Время должно быть от 0 до '+time(d)+'.');
  if(end-start<Math.min(d,.05)-1e-9)throw Error(key==='start'?'Начало должно быть раньше конца хотя бы на 0,05 с.':'Конец должен быть позже начала хотя бы на 0,05 с.');
  checkpoint(key==='start'?'начало фрагмента':'конец фрагмента');e[key]=v;$('cm-'+key).value=key==='end'?trimEndDisplay(v,d):v;$('cm-'+key).setCustomValidity('');updateTrimUI();save();renderFiles();updatePlanIfOpen();}
 function renderZones(){const e=edit();$('cm-zones').replaceChildren();if(!e||workspace.settings.mode!=='clean'||isImage(current))return;
  for(const [i,z]of e.zones.entries()){const rect=document.createElement('div');rect.className='cm-zone';rect.dataset.zone=i;rect.tabIndex=0;rect.setAttribute('role','group');rect.setAttribute('aria-label','Зона '+(i+1)+'. Перетаскивание или стрелки; Delete — удалить');rect.style.setProperty('--zone-color','hsl('+Math.round(i*137.5%360)+' 80% 65%)');
   rect.innerHTML='<span class="cm-zone-label">'+(i+1)+'</span><button type="button" class="cm-zone-remove" aria-label="Удалить зону '+(i+1)+'">×</button>'+['nw','ne','sw','se'].map(v=>'<span class="cm-zone-handle '+v+'" data-resize="'+v+'"></span>').join('');
   Object.assign(rect.style,{left:z.x*100+'%',top:z.y*100+'%',width:z.w*100+'%',height:z.h*100+'%'});rect.querySelector('button').onclick=event=>{event.stopPropagation();if(busy)return;checkpoint('удаление зоны');e.zones.splice(i,1);save();renderZones();renderFiles();schedulePreview();};$('cm-zones').append(rect);}
  $('cm-zone-count').textContent=plural(e.zones.length,'зона','зоны','зон');
  const qClear=$('cm-quick-clear-zones');if(qClear){qClear.hidden=!e.zones.length;qClear.lastChild.textContent='Убрать размытие ('+e.zones.length+')';}}

 /* ---------- Stage playback: ▶ / Space plays the clip in the viewer; pausing brings back the exact processed frame ----------
    The clip is framed like the export (cover = обрезка, contain = поля, fill = растяжение) with the blur zones drawn on top. */
 const stageVideo=$('cm-stage-video');let stageRaf=0,stageCommitted=true;
 const stagePlaying=()=>!stageVideo.paused&&!stageVideo.hidden;
 function stageTime(){return stagePlaying()?stageVideo.currentTime:(edit()?.time||0);}
 function positionText(t){const d=current?.probe?.duration;return d&&!current.probe.image?time(t).replace(' с','')+' / '+time(d):time(t);}
 function syncPlayButton(){const b=$('cm-play');if(!b)return;const playing=stagePlaying(),label=playing?'Пауза':'Воспроизвести';b.innerHTML=icon(playing?'pause':'play');b.setAttribute('aria-label',label);b.title=label+' · Пробел';b.classList.toggle('is-playing',playing);}
 function stageFit(){const s=workspace.settings;stageVideo.style.objectFit=s.mode==='clean'?({crop:'cover',letterbox:'contain',stretch:'fill'}[s.scale]||'cover'):'contain';}
 function startStagePlayback(){const e=edit();if(!e||!current||isImage(current)||!token)return;stopInlineAudio();
  const clean=workspace.settings.mode==='clean',start=clean?e.start:0,end=clean?e.end:current.probe.duration;let t=stageTime();if(t<start-.01||t>=end-.05)t=start;
  const url=mediaURL(current.id);if(stageVideo.dataset.src!==url){stageVideo.src=url;stageVideo.dataset.src=url;}
  stageFit();const vol=Number(workspace.settings.videoVolume??100);stageVideo.volume=Math.min(1,Math.max(0,vol/100));stageVideo.muted=vol===0;
  const go=()=>{stageVideo.currentTime=t;stageVideo.hidden=false;stageVideo.play().catch(()=>{stageVideo.hidden=true;syncPlayButton();status('Этот файл не воспроизводится в окне просмотра. Кадры и обработка через FFmpeg работают как обычно.',true);});};
  if(stageVideo.readyState>=1)go();else{stageVideo.addEventListener('loadedmetadata',go,{once:true});stageVideo.load();}}
 function stopStagePlayback(){if(!stageVideo.paused){stageVideo.pause();commitStagePause();}syncPlayButton();}
 function toggleStagePlayback(){if(stagePlaying())stopStagePlayback();else startStagePlayback();}
 function resetStageVideo(){cancelAnimationFrame(stageRaf);stageRaf=0;stageCommitted=true;stageVideo.hidden=true;if(!stageVideo.paused)stageVideo.pause();if(stageVideo.dataset.src){stageVideo.removeAttribute('src');stageVideo.dataset.src='';stageVideo.load();}syncPlayButton();}
 function stageTick(){stageRaf=0;if(!stagePlaying())return;const e=edit();if(!e)return;const t=stageVideo.currentTime;
  if(workspace.settings.mode==='clean'&&t>=e.end-.02){stageVideo.pause();return;}
  e.time=roundTime(t);$('cm-seek').value=t;$('cm-position').textContent=positionText(t);updateTrimUI();stageRaf=requestAnimationFrame(stageTick);}
 stageVideo.addEventListener('play',()=>{stageCommitted=false;syncPlayButton();cancelAnimationFrame(stageRaf);stageRaf=requestAnimationFrame(stageTick);});
 stageVideo.addEventListener('pause',()=>{syncPlayButton();commitStagePause();});
 /* Runs once per pause, right away when the app pauses (so a frame step starts from the paused position). */
 function commitStagePause(){if(stageCommitted)return;stageCommitted=true;cancelAnimationFrame(stageRaf);stageRaf=0;const e=edit();if(!e||stageVideo.hidden)return;
  const d=current.probe.duration;e.time=roundTime(Math.min(d,workspace.settings.mode==='clean'?Math.min(e.end,stageVideo.currentTime):stageVideo.currentTime));$('cm-seek').value=e.time;$('cm-position').textContent=positionText(e.time);updateTrimUI();save();schedulePreview();}
 on('cm-play','click',toggleStagePlayback);

 /* Timeline: click or drag to seek; the red edges of the fragment are handles for its start and end. */
 const timelineWrap=document.querySelector('.cm-timeline-wrap');let scrub=null;
 const timeAt=ev=>{const r=timelineWrap.getBoundingClientRect();return Math.max(0,Math.min(1,(ev.clientX-r.left)/r.width))*(current?.probe?.duration||0);};
 function seekTo(t,commit){const e=edit();if(!e)return;t=Math.max(0,Math.min(current.probe.duration,t));if(stagePlaying()){stageVideo.currentTime=t;return;}
  e.time=roundTime(t);$('cm-seek').value=e.time;$('cm-position').textContent=positionText(e.time);updateTrimUI();if(commit){save();schedulePreview();}}
 function moveTrim(s,t){const e=edit(),d=current.probe.duration,gap=Math.min(d,.05);t=roundTime(Math.max(0,Math.min(d,t)));
  if(s.trim==='start')e.start=Math.min(t,roundTime(e.end-gap));else e.end=P.trimEnd(Math.max(t,roundTime(e.start+gap)),d);
  $('cm-start').value=roundTime(e.start);$('cm-end').value=trimEndDisplay(e.end,d);e.time=s.trim==='start'?e.start:e.end;$('cm-seek').value=e.time;$('cm-position').textContent=positionText(e.time);updateTrimUI();}
 function finishTrim(s,cancel){const e=edit();if(!e)return;if(cancel||e.start===s.start&&e.end===s.end){e.start=s.start;e.end=s.end;loadEditorValues();return;}
  history.push(s.trim==='start'?'начало фрагмента':'конец фрагмента',s.before);lastCheckpoint={key:'',time:0};updateUndo();save();renderFiles();updatePlanIfOpen();schedulePreview();}
 timelineWrap.addEventListener('pointerdown',ev=>{if(ev.button!==0||!current?.probe||isImage(current)||!edit())return;ev.preventDefault();timelineWrap.setPointerCapture(ev.pointerId);
  const handle=ev.target.closest('[data-trim]');
  if(handle&&workspace.settings.mode==='clean'){stopStagePlayback();const e=edit();scrub={trim:handle.dataset.trim,before:structuredClone(snapshot()),start:e.start,end:e.end};timelineWrap.classList.add('is-trimming');return;}
  scrub={seek:true};seekTo(timeAt(ev),false);});
 timelineWrap.addEventListener('pointermove',ev=>{if(!scrub)return;if(scrub.seek)seekTo(timeAt(ev),false);else moveTrim(scrub,timeAt(ev));});
 const endScrub=(ev,cancel)=>{if(!scrub)return;const s=scrub;scrub=null;timelineWrap.classList.remove('is-trimming');if(s.seek){if(!cancel)seekTo(timeAt(ev),true);}else finishTrim(s,cancel);};
 /* Trim handles are sliders: arrows move one frame, Shift+arrows one second, Home/End jump to the limits. */
 $('cm-trim-range').addEventListener('keydown',ev=>{const h=ev.target.closest('[data-trim]');if(!h||!current?.probe||isImage(current)||!edit()||ev.ctrlKey||ev.metaKey||ev.altKey)return;
  const e=edit(),d=current.probe.duration,key=h.dataset.trim,frame=1/(current.probe.frameRate||30),gap=Math.min(d,.05),cur=e[key],step=ev.shiftKey?1:frame;let t;
  if(ev.key==='ArrowLeft'||ev.key==='ArrowDown')t=cur-step;else if(ev.key==='ArrowRight'||ev.key==='ArrowUp')t=cur+step;else if(ev.key==='Home')t=key==='start'?0:e.start+gap;else if(ev.key==='End')t=key==='end'?d:e.end-gap;else return;
  ev.preventDefault();ev.stopPropagation();stopStagePlayback();t=key==='start'?Math.max(0,Math.min(t,e.end-gap)):Math.min(d,Math.max(t,e.start+gap));
  try{setTrim(key,t);e.time=e[key];$('cm-seek').value=e.time;$('cm-position').textContent=positionText(e.time);updateTrimUI();schedulePreview();}catch(err){status(err.message,true);}});
 timelineWrap.addEventListener('pointerup',ev=>endScrub(ev,false));timelineWrap.addEventListener('pointercancel',ev=>endScrub(ev,true));

 /* ---------- Copy current edit to the batch ---------- */
 const copyTargets=()=>selectedMedia().filter(m=>m.id!==current?.id&&!isImage(m));
 function openCopyPanel(){if(!current)return;const targets=copyTargets();$('cm-copy-panel').hidden=false;$('cm-copy-edit').setAttribute('aria-expanded','true');
  $('cm-copy-targets').textContent=targets.length?(targets.length===1?'Изменится ':'Изменятся ')+plural(targets.length,'видео','видео','видео')+': '+targets.slice(0,4).map(m=>m.name).join(', ')+(targets.length>4?' и ещё '+(targets.length-4):'')+'. Монтаж других файлов не затрагивается.':'Отметьте в списке исходников другие видео — монтаж копируется только на них.';
  $('cm-copy-apply').disabled=!targets.length;$('cm-copy-trim').focus();}
 function closeCopyPanel(){$('cm-copy-panel').hidden=true;$('cm-copy-edit').setAttribute('aria-expanded','false');}
 async function applyCopy(){const trim=$('cm-copy-trim').checked,zones=$('cm-copy-zones').checked;if(!trim&&!zones)throw Error('Выберите, что копировать.');const from=structuredClone(edit()),targets=copyTargets();if(!targets.length)return;
  for(const m of targets)if(!m.probe)m.probe=await api('probe',{method:'POST',data:{id:m.id}});
  checkpoint('монтаж на '+plural(targets.length,'файл','файла','файлов'));for(const m of targets)workspace.edits[m.id]=P.copyEdit(from,m.probe.duration,{trim,zones},workspace.edits[m.id]);
  closeCopyPanel();save();renderFiles();updatePlanIfOpen();status('Монтаж применён к '+plural(targets.length,'видео','видео','видео')+'. Обрезка ограничена длиной каждого файла. Ctrl+Z — отменить.');}

 /* ---------- Library (tails/music) ---------- */
 const inlineAudio=new Audio();let playingTrackKey=null;
 const previewTrackVolume=pct=>{const v=Number(pct??8);return !Number.isFinite(v)?0.35:v<=0?0:Math.min(1,Math.max(0.25,v/100));};
 function syncPlayingButtons(){
  const lib=$('cm-library');if(!lib)return;
  for(const btn of lib.querySelectorAll('[data-play-track]')){
   const row=btn.closest('[data-track-id]');
   const active=!!row&&playingTrackKey===row.dataset.kind+':'+row.dataset.trackId&&!inlineAudio.paused;
   btn.classList.toggle('is-playing',active);row?.classList.toggle('is-playing',active);
   btn.setAttribute('aria-pressed',String(active));
   btn.innerHTML=icon(active?'pause':'play');
  }
 }
 function stopInlineAudio(){
  playingTrackKey=null;
  inlineAudio.pause();
  inlineAudio.removeAttribute('src');
  inlineAudio.load();
  syncPlayingButtons();
 }
 function toggleInlineAudio(kind,id,url,rawVolume,name=''){
  const key=kind+':'+id;
  if(playingTrackKey===key&&!inlineAudio.paused){stopInlineAudio();status('');return;}
  if($('cm-player-dialog')?.open)$('cm-player-dialog').close();
  playingTrackKey=key;
  inlineAudio.volume=previewTrackVolume(rawVolume);
  inlineAudio.src=url;
  syncPlayingButtons();
  inlineAudio.play().then(()=>{
   syncPlayingButtons();
   
  }).catch(()=>{
   stopInlineAudio();
   status('Не удалось воспроизвести аудиофайл.',true);
  });
 }
 inlineAudio.addEventListener('ended',()=>{stopInlineAudio();status('');});
 inlineAudio.addEventListener('pause',()=>{if(!inlineAudio.ended)syncPlayingButtons();});
 inlineAudio.addEventListener('play',syncPlayingButtons);

 /* ---------- Assets Download Banner ---------- */
 function updateAssetsProgressUI(p){
  const banner=$('cm-assets-banner'),btn=$('cm-assets-download-btn'),lbl=$('cm-assets-download-label'),wrap=$('cm-assets-progress-wrap'),bar=$('cm-assets-progress-bar'),st=$('cm-assets-progress-status'),pct=$('cm-assets-progress-percent');
  if(!banner)return;
  if(!p||p.status==='idle'){wrap.hidden=true;if(btn)btn.disabled=false;if(lbl)lbl.textContent='Скачать библиотеку (1.2 ГБ)';return;}
  wrap.hidden=false;if(btn)btn.disabled=true;
  if(bar)bar.value=p.percent||0;
  if(pct)pct.textContent=(p.percent||0)+'%';
  if(st)st.textContent=p.message||(p.status==='extracting'?'Распаковка файлов в библиотеку…':'Скачивание библиотеки…');
  if(p.status==='ready'){
   setTimeout(()=>{wrap.hidden=true;banner.hidden=true;},1500);
   status('Библиотека успешно установлена и готова к работе!');
   refreshLibrary();
  }else if(p.status==='error'){
   if(btn)btn.disabled=false;
   if(st)st.textContent='Ошибка скачивания: '+(p.error||'сбой сети');
   status('Не удалось скачать библиотеку: '+(p.error||'сбой сети'),true);
  }
 }
 async function checkAssetsStatus(){
  const hasBuiltin=media.some(m=>m.builtin);
  const banner=$('cm-assets-banner');if(!banner)return;
  if(hasBuiltin){banner.hidden=true;return;}
  try{
   const s=await api('assets-status');
   if(s.installed){banner.hidden=true;return;}
   banner.hidden=false;
   if(s.downloading&&s.progress)updateAssetsProgressUI(s.progress);
  }catch{}
 }
 async function triggerAssetsDownload(){
  const btn=$('cm-assets-download-btn');if(btn)btn.disabled=true;
  updateAssetsProgressUI({status:'connecting',percent:0,message:'Подключение к GitHub…'});
  try{
   const r=await api('assets-download',{method:'POST',data:{}});
   if(r.progress)updateAssetsProgressUI(r.progress);
  }catch(e){
   if(btn)btn.disabled=false;
   updateAssetsProgressUI({status:'error',error:e.message});
  }
 }

 /* ---------- Output Directory Settings ---------- */
 let currentOutputRoot='',defaultOutputRoot='',isCustomOutput=false,linkFiles=false,outputMode='folder';
 /* Long paths keep their start and their last two folders: «D:\…\Креативы\Декабрь». */
 const shortPath=full=>{const str=String(full||''),parts=str.split(/[\\/]/).filter(Boolean),sep=str.includes('\\')?'\\':'/';if(parts.length<=3||str.length<=34)return str;return parts[0]+sep+'…'+sep+parts.slice(-2).join(sep);};
 function updateOutputDirUI(root,defRoot,isCustom){
  if(root)currentOutputRoot=root;
  if(defRoot)defaultOutputRoot=defRoot;
  if(typeof isCustom==='boolean')isCustomOutput=isCustom;
  else isCustomOutput=Boolean(currentOutputRoot&&defaultOutputRoot&&currentOutputRoot!==defaultOutputRoot);
  const text=$('cm-output-dir-text'),resetBtn=$('cm-reset-dir-btn');
  const beside=linkFiles&&outputMode==='beside',toggle=$('cm-beside-source');
  if(toggle){toggle.closest('label').hidden=!linkFiles;toggle.checked=beside;}
  if(text){text.textContent=beside?'Рядом с исходником':shortPath(currentOutputRoot);
   $('cm-open-root-btn').title=beside?'Каждый результат попадает в папку CreoMaker рядом со своим исходником. Если туда нельзя записать: '+currentOutputRoot:'Открыть папку: '+currentOutputRoot;}
  if(resetBtn)resetBtn.hidden=!isCustomOutput||beside;
 }
 function updateLibraryDirUI(){const text=$('cm-library-dir-text');if(!text)return;text.textContent=libraryDir?shortPath(libraryDir):'Медиатека';
  $('cm-library-folder').title=(libraryDir?'Открыть '+libraryDir:'Открыть папку медиатеки')+'. Положите туда хвосты, вставки и музыку, и они появятся здесь.';}
 async function openLibraryFolder(kind){const r=await api('open-library-folder',{method:'POST',data:kind?{kind}:{}});if(!libraryDir){libraryDir=r.path;updateLibraryDirUI();}}
 function openOutputDirDialog(){
  const dlg=$('cm-dir-dialog'),inp=$('cm-dir-input'),hint=$('cm-dir-hint'),err=$('cm-dir-error');
  if(!dlg)return;
  if(inp)inp.value=currentOutputRoot||'';
  if(hint)hint.textContent=defaultOutputRoot?'По умолчанию: '+defaultOutputRoot:'';
  if(err){err.hidden=true;err.textContent='';}
  dlg.showModal();
  inp?.focus();
 }
 function closeOutputDirDialog(){$('cm-dir-dialog')?.close();}
 async function setOutputDir(pathVal){
  const err=$('cm-dir-error');if(err)err.hidden=true;
  try{
   const r=await api('set-output-dir',{method:'POST',data:{path:pathVal}});
   updateOutputDirUI(r.outputRoot,r.defaultOutputRoot,r.isCustom);
   closeOutputDirDialog();
   status(r.isCustom?'Папка вывода сохранена: '+r.outputRoot:'Папка вывода сброшена по умолчанию.');
   // Picking a folder explicitly means «save there», not next to the source.
   if(r.isCustom&&linkFiles&&outputMode==='beside')await setOutputMode(false);
  }catch(e){
   if(err){err.hidden=false;err.textContent=e.message;}
   else status(e.message,true);
   throw e;
  }
 }
 async function browseOutputDir(){
  if(window.creoDesktop?.selectDirectory){
   const picked=await window.creoDesktop.selectDirectory(currentOutputRoot||defaultOutputRoot);
   if(picked){
    const inp=$('cm-dir-input');
    if(inp&&$('cm-dir-dialog')?.open)inp.value=picked;
    else await setOutputDir(picked);
   }
   return;
  }
  try{
   const r=await api('browse-output-dir',{method:'POST',data:{}});
   if(r.path){
    const inp=$('cm-dir-input');
    if(inp&&$('cm-dir-dialog')?.open)inp.value=r.path;
    else await setOutputDir(r.path);
    return;
   }
   if(r.canceled)return;
  }catch{}
  openOutputDirDialog();
 }
 async function openRootFolder(){
  try{
   if(window.creoDesktop?.openPath&&currentOutputRoot){
    await window.creoDesktop.openPath(currentOutputRoot);
    status('Папка открыта: '+currentOutputRoot);
    return;
   }
   const r=await api('open-root-folder',{method:'POST',data:{}});
   status('Папка открыта: '+r.path);
  }catch(e){
   status('Не удалось открыть папку: '+e.message,true);
  }
 }
 async function setOutputMode(beside){const r=await api('set-output-mode',{method:'POST',data:{mode:beside?'beside':'folder'}});outputMode=r.outputMode;updateOutputDirUI();status(beside?'Результаты будут сохраняться рядом с исходниками.':'Результаты будут сохраняться в папку вывода: '+currentOutputRoot);}
 window.changeOutputDir=browseOutputDir;
 window.openOutputDir=openRootFolder;

 /* Where a library file comes from, in two words. */
 const originLabel=m=>m.missing?'Файл не найден':String(m.source||'').startsWith('folder/')?'Из папки':m.builtin?'Встроенный':m.linked?'На месте':'Добавлен';
 function renderLibrary(){for(const kind of ['tails','intros','music','tailMusic']){const selected=workspace[kind];const files=media.filter(m=>m.kind===kind);const order=new Map(selected.map((v,i)=>[typeof v==='string'?v:v.id,i]));files.sort((a,b)=>(order.get(a.id)??10000)-(order.get(b.id)??10000));
  const video=idKinds.has(kind),noun=kind==='intros'?'вставку':'хвост';
  $('cm-'+kind+'-list').innerHTML=files.map(m=>{const found=selected.find(v=>(typeof v==='string'?v:v.id)===m.id);
   let thumb='';if(video){const t=thumbs.get(m.id);if(!t&&!m.missing)requestThumb({id:m.id,kind,url:mediaURL(m.id),image:false});thumb=`<span class="cm-thumb${t&&(t.height||0)>(t.width||0)?' is-portrait':''}" data-track-thumb="${m.id}">${t?.url?`<img src="${t.url}" alt="">`:icon('film')}</span>`;}
   else thumb=`<span class="cm-thumb is-audio">${icon('music')}</span>`;
   return `<div class="cm-track" data-track-id="${m.id}" data-kind="${kind}"><input type="checkbox" aria-label="Использовать ${esc(m.name)}" ${found?'checked':''}>${thumb}<span class="cm-track-name" title="${esc(m.missing?missingNote(m):m.location||m.name)}">${esc(m.name.replace(/\.[^.]+$/,''))}<small>${originLabel(m)}</small></span>${m.missing?`<button type="button" class="cm-badge cm-badge-missing" data-relink-file>нет файла</button>`:''}${video?`<button type="button" class="icon-button" data-order="-1" aria-label="Переместить ${noun} ${esc(m.name)} выше" title="Выше"><span class="cm-up">${icon('chevron')}</span></button><button type="button" class="icon-button" data-order="1" aria-label="Переместить ${noun} ${esc(m.name)} ниже" title="Ниже"><span class="cm-down">${icon('chevron')}</span></button>`:`<label class="cm-volume" title="Громкость"><input type="number" min="0" max="200" value="${found?.volume??8}" aria-label="Громкость ${esc(m.name)}, %">%</label>`}${kind==='music'?`<button type="button" class="icon-button cm-play-mix" data-play-mix aria-label="Прослушать вместе с видео: ${esc(m.name)}" title="Вместе с видео">${icon('film')}</button>`:''}<button type="button" class="icon-button" data-play-track aria-label="${video?'Посмотреть':'Прослушать'} ${esc(m.name)}" title="${video?'Посмотреть':'Прослушать'}">${icon('play')}</button></div>`;}).join('')||'<p class="hint">Пусто. Нажмите «Добавить» или положите файлы в папку.</p>';
  $('cm-'+kind+'-count').textContent=selected.length+' / '+files.length;}
  syncPlayingButtons();renderIntroPicks();updateTailFields();updateEstimate();checkAssetsStatus();}
 /* Intros are chosen right under the «Начальная вставка» switch; the Library keeps the full list and order. */
 function renderIntroPicks(){const box=$('cm-intro-picks');if(!box)return;const all=media.filter(m=>m.kind==='intros');
  box.innerHTML=all.length?all.map(m=>{const on=workspace.intros.includes(m.id);return `<button type="button" class="cm-chip${on?' active':''}" data-intro-pick="${m.id}" aria-pressed="${on}" title="${esc(m.name)}">${icon(on?'check':'plus')}<span>${esc(m.name.replace(/\.[^.]+$/,''))}</span></button>`;}).join('')+`<button type="button" class="cm-link-button" data-goto-view="library">Порядок — в медиатеке${icon('chevron')}</button>`
   :'<span class="hint">В медиатеке пока нет вставок.</span><button type="button" class="cm-link-button" data-add-intro>Добавить файл…</button>';}

 /* ---------- Batch plan, validation and launch ---------- */
 function runBlockers(p=plan()){if(!available)return 'FFmpeg не найден — обработка недоступна.';const lost=(p.included||[]).map(id=>refs.get(id)).find(m=>m?.missing);if(lost)return 'Файл «'+lost.name+'» не найден на прежнем месте. Нажмите «нет файла», чтобы указать его заново, или уберите его из списка.';if(importTask)return 'Дождитесь окончания добавления файлов.';if(p.blocking)return p.warnings.find(w=>w.level==='error').text;return '';}
 function updateEstimate(){if(!loaded&&!opening)return;const p=plan(),s=workspace.settings,n=p.included.length,queued=jobs.filter(j=>j.status==='queued').length;
  $('cm-estimate').textContent=p.total?'На выходе: '+plural(p.total,'файл','файла','файлов'):'';
  $('cm-plan-line').textContent=n?(s.mode==='tiktok'?plural(n,'видео','видео','видео')+' · '+mbps(s.tiktokBitrate)+(p.bytes?' · ≈ '+bytes(p.bytes):''):s.mode==='clean'?plural(n,'видео','видео','видео')+' × '+plural(p.formats.length,'формат','формата','форматов'):plural(n,'файл','файла','файлов')+' × '+plural(p.copies,'копия','копии','копий'))+(p.skipped.length?' · пропуск фото: '+p.skipped.length:''):'';
  const sel=selectedMedia(),usable=videoOnly()?sel.filter(m=>!isImage(m)):sel,skippedPhotos=sel.length-usable.length;$('cm-input-count').hidden=!sel.length;$('cm-input-count').textContent=usable.length+' / '+visibleInputs().length;$('cm-input-count').setAttribute('aria-label','В пакете: '+usable.length);$('cm-input-count').title=skippedPhotos?'Ещё '+plural(skippedPhotos,'фото','фото','фото')+' отмечено, в «'+modeNames[s.mode]+'» фото пропускаются':'';
  const reason=runBlockers(p);$('cm-run').hidden=busy;$('cm-queue').hidden=!busy;$('cm-run').textContent=runLabel(s.mode);$('cm-run').classList.toggle('cm-run-tiktok',s.mode==='tiktok');
  if((s.mode!=='clean'||p.formats.length)&&$('cm-status').textContent==='Нужен хотя бы один формат.')status('');
  $('cm-run').disabled=$('cm-queue').disabled=!!reason;if($('cm-plan-open'))$('cm-plan-open').disabled=!sel.length;
  $('cm-run-reason').textContent=reason&&available&&!importTask&&!sel.length?'Сначала добавьте и выберите файлы.':reason||(queued?'В очереди: '+queued:'');
  $('cm-run-reason').classList.toggle('is-blocked',!!reason&&!!sel.length);
  updateNameExample();updateTailFields();presetState();updatePlanIfOpen(p);updateAdvancedSummary();}
 function renderPlan(p=plan()){const s=workspace.settings,preset=matchedPreset(),hasMusic=s.musicMix!==false&&workspace.music.length>0;
  $('cm-plan-totals').innerHTML=`<strong>${plural(p.total,'файл','файла','файлов')}</strong> · ${s.mode==='tiktok'?'TikTok: '+mbps(s.tiktokBitrate)+' · '+esc(P.tiktok.sizes[s.tiktokSize]||'')+' · '+(p.bytes?'≈ '+bytes(p.bytes):''):s.mode==='clean'?'Подготовка: '+esc(p.formats.join(', '))+' · '+scaleLabels[s.scale]+(s.intro?' · вставка в начале'+(s.introSeconds>0?' '+introLabel(s.introSeconds):''):'')+(s.tailmix?' · хвосты '+s.tailSeconds+' с'+(hasMusic&&s.tailNoMusic?' без музыки':''):hasMusic?' · с музыкой':' · без хвостов'):'уникализация: '+plural(p.copies,'копия','копии','копий')+(hasMusic?' · с музыкой':'')}${preset?' · пресет «'+esc(preset.name)+'»':''}${p.seconds?' · видео суммарно ≈ '+Math.round(p.seconds/60*10)/10+' мин':''}`;
  $('cm-plan-warnings').innerHTML=p.warnings.map(w=>`<li class="is-${w.level}">${esc(w.text)}</li>`).join('');
  $('cm-plan-list').innerHTML=p.items.map(i=>`<details class="cm-plan-item${i.skipped?' is-skipped':''}" ${p.items.length<=4&&!i.skipped?'open':''}><summary><span>${esc(i.name)}</span><small>${i.skipped?esc(i.skipped):plural(i.outputs.length,'файл','файла','файлов')+(i.length&&!i.image?' · '+time(i.length):'')}</small></summary>${i.outputs.length?'<ul>'+i.outputs.map(n=>'<li><code>'+esc(n)+'</code></li>').join('')+'</ul>':''}</details>`).join('')||'<p class="hint">Отметьте исходники слева.</p>';
  const reason=runBlockers(p);$('cm-plan-run').disabled=!!reason;$('cm-plan-run').textContent=busy?'В очередь':runLabel(s.mode);}
 function updatePlanIfOpen(p){if($('cm-plan-dialog').open)renderPlan(p||plan());}
 function validateFields(){for(const input of $('creo-view').querySelectorAll('.cm-settings input[type=number],.cm-editor input[type=number],.cm-tracks input[type=number],#cm-advanced-dialog input[type=number],#creo-view input[data-decimal]')){if(input.disabled||input.closest('[hidden]:not(.cm-adv-page)'))continue;if(!input.checkValidity()){const page=input.closest('.cm-adv-page');if(page){if(!$('cm-advanced-dialog').open)$('cm-advanced-dialog').showModal();selectAdvTab(page.id);}if(compactPreview.matches&&input.closest('.cm-editor'))setCompactPreview(true);for(let d=input.closest('details');d;d=d.parentElement.closest('details'))d.open=true;input.reportValidity();input.focus();return false;}}return true;}
 function runFeedback(message='',tone=''){
  const field=$('cm-run-feedback');field.textContent=message;field.dataset.tone=tone;
 }
 async function run(){if(!validateFields())return;stopInlineAudio();stopStagePlayback();const p=plan(),reason=runBlockers(p);if(reason){renderPlan(p);if(!$('cm-plan-dialog').open)$('cm-plan-dialog').showModal();status(reason,true);return;}
  status('');runFeedback();clearTimeout(previewTimer);await previewQueue.catch(()=>{});try{await persist();}catch(e){status('Настройки не сохранены на устройстве, но задача будет запущена: '+e.message,true);}
  const ids=new Set(p.included),edits={};for(const id of ids)if(workspace.edits[id])edits[id]=structuredClone(workspace.edits[id]);
  const tiktok=workspace.settings.mode==='tiktok';
  const request={settings:structuredClone(workspace.settings),inputs:p.included,tails:tiktok?[]:[...workspace.tails],intros:tiktok?[]:[...workspace.intros],music:tiktok?[]:structuredClone(workspace.music),tailMusic:tiktok?[]:structuredClone(workspace.tailMusic),edits:tiktok?{}:edits,presetName:matchedPreset()?.name||''};
  const queued=busy;const j=await api('jobs',{method:'POST',data:request,query:queued?'?queue=1':''});selectedJob=j.id;jobEvent(j);if($('cm-plan-dialog').open)$('cm-plan-dialog').close();
  if(j.split>1)status('Исходники лежат в разных папках, поэтому задача разделена на '+j.split+': результат каждой сохранится рядом со своими исходниками.');}

 /* ---------- Jobs and results ---------- */
 function jobEvent(j){const i=jobs.findIndex(v=>v.id===j.id),previous=i<0?null:jobs[i];
  if(!previous){jobs.unshift(j);}
  else if(rank(j.status)<rank(previous.status)||previous.status===j.status&&previous.progress>j.progress)j=previous;
  else jobs[i]=j;
  const was=busy;busy=jobs.some(v=>v.status==='running');
  if(previous&&previous.status!==j.status&&terminal.has(j.status)){
   if(j.status==='completed')runFeedback('Готово · '+plural(j.outputs.length,'файл','файла','файлов'),'ready');
   else runFeedback(j.error||j.label,j.status==='cancelled'?'':'error');
  }
  $('cm-cancel').disabled=$('cm-cancel').hidden=!busy;renderActive();updateEstimate();renderJobs();if(was&&!busy&&current)schedulePreview();}
 function renderActive(){const j=jobs.find(v=>v.status==='running');$('cm-launch-progress').hidden=!j;if(!j)return;$('cm-active-progress').value=Math.round(j.progress*100);$('cm-active-label').textContent=Math.round(j.progress*100)+'% · '+j.outputs.length+' из '+(j.total||'?')+' · '+j.label;}
 /* A job is named after what it processed, so a list of jobs is not a column of identical «mode · date» rows. */
 const jobWhen=j=>(modeNames[j.mode]||modeNames.clean)+' · '+new Date(j.createdAt).toLocaleString('ru-RU',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});
 const jobName=j=>{const src=j.sources||[],first=(src[0]?.name||'').replace(/\.[^.]+$/,'');return first?first+(src.length>1?' +'+(src.length-1):''):(modeNames[j.mode]||modeNames.clean);};
 const jobTitle=j=>jobName(j)+' · '+jobWhen(j);
 function jobMeta(j){const s=j.summary;if(!s)return 'Задача из прежней версии · параметры доступны через «Взять настройки».';return [s.mode==='tiktok'?'TikTok · '+mbps(s.bitrate)+(s.size==='1080'?' · 1080p':''):s.mode==='clean'?'Форматы '+s.formats.join(', ')+' · '+(scaleLabels[s.scale]||s.scale)+(s.intro?' · вставка в начале':'')+(s.tailmix?' · хвосты':s.music?' · с музыкой':''):plural(s.copies,'копия','копии','копий')+(s.music?' · с музыкой':''),j.sources?plural(j.sources.length,'исходник','исходника','исходников'):'',s.preset?'пресет «'+s.preset+'»':'',s.nameTag?'метка '+s.nameTag:''].filter(Boolean).join(' · ');}
 /** Groups outputs by source: new jobs carry input IDs; older jobs fall back to the NNN_ name prefix. */
 function groupOutputs(j){const groups=new Map(),sources=j.sources||[];
  for(const o of j.outputs){let key=o.input,name;if(!key){const n=Number(/^(\d{3})_/.exec(o.name)?.[1]);key=sources[n-1]?.id||'#'+(n||0);}name=sources.find(s=>s.id===key)?.name||refs.get(key)?.name||(key.startsWith('#')?'Исходник '+key.slice(1):'Исходник');
   if(!groups.has(key))groups.set(key,{id:key.startsWith('#')?null:key,name,outputs:[]});groups.get(key).outputs.push(o);}
  return [...groups.values()];}
 function verificationHTML(output, job) {
  const result = output.verification;
  if (!result) return '';
  const labels = {pending:'Проверяется',verified:'Изменения подтверждены',warning:'Есть совпадения',unavailable:'Проверка не завершена'};
  const shortLabels = {pending:'Проверка',verified:'Проверено',warning:'Совпадения',unavailable:'Не проверено'};
  const matched = (result.checks||[]).filter(check=>check.state==='same'||check.state==='unavailable').map(check=>check.label.toLowerCase());
  const label = result.status==='warning'&&matched.length ? 'Совпало: '+matched.slice(0,2).join(', ')+(matched.length>2?' и ещё '+(matched.length-2):'') : labels[result.status]||result.status;
  const states = {changed:'Изменено',same:'Совпало',na:'Не применяется',unavailable:'Не измерено'};
  const reportURL='/api/creo/verification?job='+encodeURIComponent(job.id)+'&name='+encodeURIComponent(output.name)+'&token='+token+'&download=1';
  return '<details class="cm-verification"><summary class="cm-verification-'+esc(result.status)+'" title="'+esc(label)+'">'+esc(shortLabels[result.status]||label)+'</summary><div class="cm-verification-body"><strong>'+esc(label)+'</strong>'+
   (result.error?'<p class="error">'+esc(result.error)+'</p>':'')+
   '<ul>'+(result.checks||[]).map(check=>'<li><span class="cm-check-label">'+esc(check.label)+'</span><span class="cm-check-state '+esc(check.state)+'">'+esc(states[check.state])+'</span><small>'+esc(check.message)+'</small></li>').join('')+'</ul>'+
   (result.sourceSha256?'<p>SHA-256 исходника<code>'+esc(result.sourceSha256)+'</code></p><p>SHA-256 результата<code>'+esc(result.outputSha256)+'</code></p>':'')+
   (result.report?'<a class="button small quiet" href="'+esc(reportURL)+'" download>Отчёт JSON</a>':'')+'</div></details>';
 }
 function renderJobs(){const chosen=jobs.find(j=>j.id===selectedJob)||jobs[0],queued=jobs.filter(j=>j.status==='queued').length;
  $('cm-delivery').hidden=!chosen;
  $('cm-queue-count').hidden=!queued;$('cm-queue-count').textContent='В очереди: '+queued;
  if($('cm-clear-jobs'))$('cm-clear-jobs').disabled=!jobs.some(j=>terminal.has(j.status));
  $('cm-jobs').innerHTML=jobs.map(j=>`<button type="button" class="cm-job ${chosen?.id===j.id?'active':''}" data-job="${j.id}" aria-pressed="${chosen?.id===j.id}" title="${esc((j.sources||[]).map(v=>v.name).join(', '))}"><strong>${esc(jobName(j))}</strong><small class="cm-job-when">${esc(jobWhen(j))}</small><small><span class="cm-state is-${j.status}">${esc(statusLabels[j.status]||j.status)}${j.status==='queued'&&j.queuePosition?' · '+j.queuePosition:''}</span> ${j.total?j.outputs.length+' / '+plural(j.total,'файл','файла','файлов'):plural(j.outputs.length,'файл','файла','файлов')}${j.summary?.preset?' · '+esc(j.summary.preset):''}</small></button>`).join('')||'<p class="hint">Здесь появятся задачи обработки.</p>';
  if(!chosen){$('cm-job-title').textContent='Пока нет задач';for(const id of ['cm-folder','cm-export-folder','cm-delete-job','cm-reuse-job','cm-retry-job'])$(id)&&($(id).disabled=true);$('cm-job-cancel').hidden=true;return;}
  selectedJob=chosen.id;const active=chosen.status==='running'||chosen.status==='queued';
  $('cm-job-title').textContent=jobName(chosen);$('cm-job-title').title=(chosen.sources||[]).map(v=>v.name).join(', ');
  if($('cm-job-meta')){$('cm-job-meta').textContent=[statusLabels[chosen.status]||chosen.status,jobWhen(chosen),jobMeta(chosen)].join(' · ');$('cm-job-meta').title=$('cm-job-meta').textContent;}
  $('cm-progress').hidden=!active;$('cm-progress').value=chosen.progress*100;
  // A finished job needs no «Готово» line: the status already says it. Warnings and errors stay.
  $('cm-progress-label').textContent=chosen.status==='queued'?'Ждёт своей очереди'+(chosen.queuePosition?' · позиция '+chosen.queuePosition:''):active?Math.round(chosen.progress*100)+'% · '+chosen.label:chosen.status==='completed'&&!/замечани/i.test(chosen.label||'')?'':chosen.label;
  $('cm-job-error').hidden=!chosen.error;$('cm-job-error').textContent=chosen.error?'Ошибка: '+chosen.error:'';
  $('cm-log').textContent=(chosen.logs||[]).map(l=>new Date(l.time).toLocaleTimeString('ru-RU')+'  '+l.text).join('\n')+(chosen.error?'\n'+chosen.error:'');$('cm-output-path').textContent=chosen.outputDir;
  const desktop=!!window.creoDesktop?.isDesktop;
  $('cm-results').innerHTML=groupOutputs(chosen).map(g=>`<section class="cm-result-group"><header><strong>${esc(g.name)}</strong><span class="pill">${g.outputs.length}</span>${g.id&&refs.has(g.id)?`<button type="button" class="cm-text-button" data-open-source="${esc(g.id)}">${icon('edit_pen')}В монтаж</button>`:''}</header><div class="cm-output-grid">${g.outputs.map(o=>{const key='out:'+chosen.id+':'+o.name,image=/\.(png|jpe?g|webp|bmp|tiff)$/i.test(o.name),t=thumbs.get(key);if(!t)requestThumb({id:key,url:outputURL(chosen.id,o.name),image,fit:'contain'});
   return `<div class="cm-output">${verificationHTML(o,chosen)}<button type="button" class="cm-output-thumb" data-thumb="${esc(key)}" data-preview-output="${esc(o.name)}" data-source="${esc(g.id||'')}" aria-label="Посмотреть ${esc(o.name)}">${t?.url?`<img src="${t.url}" alt="">`:icon(image?'scene':'film')}<span class="cm-output-play">${icon('play')}</span></button><div class="cm-output-body"><div class="cm-output-text"><strong title="${esc(o.name)}">${esc(o.name)}</strong><small>${o.width}×${o.height} · ${bytes(o.size)}${o.duration?' · '+time(o.duration):''}</small></div>${desktop?`<button type="button" class="icon-button" data-reveal-output="${esc(o.name)}" aria-label="Показать в папке" title="Показать в папке">${icon('reveal')}</button>`:`<a class="icon-button" href="${esc(outputURL(chosen.id,o.name,true))}" download aria-label="Скачать ${esc(o.name)}" title="Скачать">${icon('download')}</a>`}</div></div>`;}).join('')}</div></section>`).join('')||(terminal.has(chosen.status)?'<p class="hint">Готовых файлов нет.</p>':'');
  $('cm-folder').disabled=chosen.status==='queued';$('cm-export-folder').hidden=desktop||!window.showDirectoryPicker;$('cm-export-folder').disabled=!chosen.outputs.length;
  if($('cm-delete-job'))$('cm-delete-job').disabled=active;
  $('cm-reuse-job').disabled=false;$('cm-retry-job').disabled=active;{const label=busy?'Повторить в очереди':'Повторить';$('cm-retry-job').title=label;$('cm-retry-job').setAttribute('aria-label',label);}
  $('cm-job-cancel').hidden=!active;$('cm-job-cancel').textContent=chosen.status==='queued'?'Убрать из очереди':'Остановить';}
 function events(){source?.close();source=new EventSource('/api/creo/events?token='+token);source.addEventListener('job',e=>jobEvent(JSON.parse(e.data)));source.addEventListener('assets-progress',e=>updateAssetsProgressUI(JSON.parse(e.data)));source.onerror=()=>status('Связь с локальным обработчиком прервана. Проверьте, запущен ли start.cmd.',true);}
 async function reuseJob(){const r=await api('job-request?id='+encodeURIComponent(selectedJob));checkpoint('настройки задачи');const missing=[];
  const settings={...r.settings};delete settings.encoder;delete settings.tailMode;delete settings.musicMode;workspace.settings=migrateQuality({...initial,...settings});
  const keep=(id,kind)=>{const ok=refs.get(id)?.kind===kind;if(!ok)missing.push(id);return ok;};
  workspace.selected=(r.inputs||[]).filter(id=>keep(id,'inputs'));workspace.hiddenInputs=(workspace.hiddenInputs||[]).filter(id=>!workspace.selected.includes(id));
  if(settings.mode!=='tiktok'){workspace.tails=(r.tails||[]).filter(id=>keep(id,'tails'));workspace.intros=(r.intros||[]).filter(id=>keep(id,'intros'));for(const k of ['music','tailMusic'])workspace[k]=(r[k]||[]).filter(v=>keep(v.id,k));}
  for(const [id,e]of Object.entries(r.edits||{}))if(refs.has(id))workspace.edits[id]=e;
  settingsHTML();renderFiles();renderLibrary();updateMode();if(current)loadEditorValues();save();schedulePreview();
  status('Настройки задачи загружены в редактор'+(missing.length?' · отсутствуют '+plural(missing.length,'файл','файла','файлов'):'')+'. Проверьте план и запустите. Ctrl+Z — отменить.');}

 /* ---------- Open / close ---------- */
 async function open(){visible=true;if(opening)return opening;if(loaded){events();if(current)await preview();return;}
  opening=(async()=>{status('Подключаем локальный CreoMaker…');token=sessionStorage.getItem('creoToken');let catalog;
   if(token){try{catalog=await api('catalog');}catch{token=null;sessionStorage.removeItem('creoToken');}}
   if(!token){const res=await fetch('/api/creo/session');const auth=await res.json();if(!res.ok)throw Error(auth.error);token=auth.token;sessionStorage.setItem('creoToken',token);catalog=await api('catalog');}
   platform=catalog.platform||'win32';configurePlatform();media=catalog.media;refs.clear();media.forEach(m=>refs.set(m.id,m));jobs=catalog.jobs;busy=jobs.some(j=>j.status==='running');available=!!catalog.available;const saved=await workspaceStore.getSetting('creoWorkspace');let dropped=[];
   if(saved&&saved.settings){
     const s={...initial,...saved.settings};
     if(!s._speedVersion||s._speedVersion<2){s.noise=false;s._speedVersion=2;}
     migrateQuality(s);
     workspace={...blankWorkspace(),...saved,settings:s};workspace.selected=workspace.selected.filter(id=>refs.has(id));for(const kind of ['tails','intros','music','tailMusic'])workspace[kind]=(workspace[kind]||[]).filter(v=>refs.has(typeof v==='string'?v:v.id));
    const n=P.normalizePresets(saved.userPresets);workspace.userPresets=n.presets;dropped=n.dropped;if(dropped.length)workspace.rejectedPresets=[...(saved.rejectedPresets||[]),...(saved.userPresets||[]).filter(p=>!n.presets.some(x=>x.id===p?.id))].slice(-40);save();}
   else{workspace=blankWorkspace();workspace.selected=visibleInputs().map(m=>m.id);for(const kind of ['tails','music','tailMusic'])workspace[kind]=media.filter(m=>m.kind===kind).map(m=>kind==='tails'?m.id:{id:m.id,volume:8});workspace.intros=[];}
   history.clear();loaded=true;engineStatus();setTimeout(()=>{if(available)detectHardware();},2500);linkFiles=!!catalog.linkFiles;libraryDir=catalog.libraryDir||'';updateLibraryDirUI();outputMode=catalog.outputMode||'folder';updateOutputDirUI(catalog.outputRoot,catalog.defaultOutputRoot,catalog.isCustomOutput);
   settingsHTML();renderFiles();renderLibrary();updateMode();renderActive();renderJobs();$('cm-cancel').disabled=$('cm-cancel').hidden=!busy;updateUndo();if(visible)events();
   // Reopening the app shows a clip right away instead of an empty viewer over a full batch.
   if(!current)showFirstClip();
   status(!available?'FFmpeg не найден. Запустите CreoMaker через файл запуска.':dropped.length?'Повреждённые пресеты не загружены ('+dropped.map(d=>d.name).join(', ')+'). Остальные настройки восстановлены.':'',!available||!!dropped.length);
  })().catch(e=>{loaded=false;throw e;}).finally(()=>{opening=null;});return opening;}
 function setVisible(value){visible=value;if(!value){previewSerial++;frameReady=false;clearTimeout(previewTimer);stopInlineAudio();resetStageVideo();for(const id of ['cm-player-dialog','cm-plan-dialog','cm-advanced-dialog','cm-confirm-dialog'])if($(id)?.open)$(id).close();$('cm-player').pause();source?.close();source=null;}}
 async function close(){$('cm-meta-status').textContent='';$('cm-meta-fields').replaceChildren();
  uploadController?.abort();if(importTask)await importTask.catch(()=>{});if(opening)await opening.catch(()=>{});setVisible(false);if(!loaded&&!token)return;if(loaded)await persist().catch(()=>{});source?.close();
  if(token)await api('session',{method:'DELETE'}).catch(()=>{});token=null;previewSerial++;timelineCache.clear();sourceCache.clear();thumbs.clear();thumbQueue.length=0;history.clear();sessionStorage.removeItem('creoToken');loaded=false;current=null;media=[];jobs=[];refs.clear();workspace=blankWorkspace();closePresetForm();closeCopyPanel();
  for(const id of ['cm-files','cm-results','cm-jobs','cm-log','cm-zones','cm-tails-list','cm-intros-list','cm-music-list','cm-tailMusic-list','cm-plan-list','cm-plan-warnings','cm-user-preset'])$(id)?.replaceChildren();
  for(const id of ['cm-original','cm-player','cm-frame','cm-original-image','cm-player-image','cm-timeline','cm-source-frame'])$(id)?.removeAttribute('src');if($('cm-player-image'))$('cm-player-image').hidden=true;if($('cm-player'))$('cm-player').hidden=true;
  for(const id of ['cm-selected-name','cm-player-name','cm-output-path','cm-progress-label','cm-status','cm-job-title','cm-job-error','cm-preset-state','cm-run-reason','cm-active-label']){const el=$(id);if(el)el.textContent='';}
  clearToast();
  $('cm-launch-progress').hidden=true;runFeedback();updateStage();renderJobs();}

 /* ---------- Event wiring ---------- */
 function refreshLibrary(){
  if(!loaded)return Promise.resolve();
  libraryRefresh??=api('library').then(bundled=>{
   if(!loaded)return;
   const known=media.filter(item=>item.builtin);
   if(known.length===bundled.length&&bundled.every(item=>refs.get(item.id)?.source===item.source))return;
   for(const [id,item] of refs)if(item.builtin)refs.delete(id);
   for(const item of bundled)refs.set(item.id,item);
   media=[...media.filter(item=>!item.builtin),...bundled].sort((a,b)=>a.name.localeCompare(b.name,'ru',{numeric:true}));
   let changed=false;
   for(const kind of ['tails','intros','music','tailMusic']){
    const keep=workspace[kind].filter(item=>refs.has(typeof item==='string'?item:item.id));
    changed||=keep.length!==workspace[kind].length;
    workspace[kind]=keep;
   }
   renderLibrary();
   if(changed)save();
  }).finally(()=>{libraryRefresh=null;});
  return libraryRefresh;
 }
 on('cm-library-refresh','click',async()=>{
  const button=$('cm-library-refresh');
  button.disabled=true;
  try{await refreshLibrary();status('Библиотека обновлена.');}
  finally{button.disabled=false;}
 });
 on('cm-assets-download-btn','click',triggerAssetsDownload);
 document.querySelectorAll('[data-cm-mode]').forEach(b=>b.onclick=()=>switchMode(b.dataset.cmMode));
 function switchMode(mode){if(mode===workspace.settings.mode)return;stopStagePlayback();checkpoint('режим');workspace.settings.mode=mode;save();updateMode();renderZones();if(current)preview().catch(e=>status(e.message,true));}
 on('cm-image-note','click',e=>{const b=e.target.closest('[data-switch-mode]');if(b)switchMode(b.dataset.switchMode);});
 on('cm-style-presets','click',e=>{const b=e.target.closest('[data-cm-profile]');if(!b)return;const p=P.presets.find(p=>p.id===b.dataset.cmProfile);if(!p)return;checkpoint('профиль «'+p.label+'»');Object.assign(workspace.settings,p.settings);settingsHTML();save();schedulePreview();updateEstimate();});
 for(const kind of ['inputs','tails','intros','music','tailMusic']){on('cm-add-'+kind,'click',()=>$('cm-pick-'+kind).click());on('cm-pick-'+kind,'change',async e=>{const files=[...e.target.files];e.target.value='';await upload(files,kind);});}
 on('cm-add-folder','click',()=>$('cm-pick-folder').click());on('cm-pick-folder','change',async e=>{const files=[...e.target.files];e.target.value='';await upload(files,'inputs');});
 $('cm-drop').addEventListener('dragover',e=>{e.preventDefault();$('cm-drop').classList.add('drag-over');});$('cm-drop').addEventListener('dragleave',()=>$('cm-drop').classList.remove('drag-over'));$('cm-drop').addEventListener('drop',e=>{e.preventDefault();$('cm-drop').classList.remove('drag-over');upload(e.dataTransfer.files,'inputs').catch(err=>status(err.message,true));});
 on('cm-files','click',e=>{
  const row=e.target.closest('[data-media-id]');if(!row)return;
  const id=row.dataset.mediaId;
  if(e.target.closest('[data-relink-file]'))return relink(id);
  if(e.target.closest('[data-remove-file]')){
   checkpoint('удаление файла');
   workspace.hiddenSelected=(workspace.hiddenSelected||[]).filter(v=>v!==id).concat(workspace.selected.includes(id)?[id]:[]);
   workspace.hiddenInputs=[...new Set([...(workspace.hiddenInputs||[]),id])];
   workspace.selected=workspace.selected.filter(v=>v!==id);
   if(current?.id===id){
    const remaining=visibleInputs().filter(m=>m.id!==id);
    current=remaining[0]||null;
    if(current)selectFile(current.id);
    else{
     previewSerial++;clearTimeout(previewTimer);
     $('cm-selected-name').textContent='Выберите исходник';
     updateStage();
    }
   }
   save();renderFiles();updateStage();
   status('Файл убран из списка. Его можно вернуть кнопкой «Вернуть убранные» внизу списка.');
   return;
  }
  if(e.target.closest('[data-select-file]'))return selectFile(id,{showEditor:true});
 });
 on('cm-files','change',e=>{if(e.target.type!=='checkbox')return;const id=e.target.closest('[data-media-id]').dataset.mediaId;checkpoint('состав пакета','batch:'+id);workspace.selected=e.target.checked?[...new Set([...workspace.selected,id])]:workspace.selected.filter(v=>v!==id);save();renderFiles();});
 /* An out-of-range number is corrected in place (capture phase, before any handler) instead of a browser bubble,
    so the field and its label never disagree. */
 $('creo-view').addEventListener('change',e=>{const t=e.target;if(t.type!=='number'&&!t.dataset?.decimal||t.value==='')return;const v=Number(t.value),min=t.min===''?-Infinity:Number(t.min),max=t.max===''?Infinity:Number(t.max);
  if(!Number.isFinite(v)||v>=min&&v<=max)return;const fixed=Math.min(max,Math.max(min,v)),num=x=>String(x).replace('.',',');t.value=fixed;t.setCustomValidity('');
  status('Допустимо '+(Number.isFinite(min)&&Number.isFinite(max)?'от '+num(min)+' до '+num(max):Number.isFinite(max)?'не больше '+num(max):'не меньше '+num(min))+'. Поставлено '+num(fixed)+'.');},true);
 on('creo-view','change',e=>{
  const key=e.target.dataset.cmSetting;
  if(key){if(key==='outputFps')e.target.setCustomValidity(Number(e.target.value)>0&&Number(e.target.value)<12?'Укажите 0 или от 12 до 60 кадров/с.':'');if(!e.target.checkValidity()){e.target.reportValidity();return;}checkpoint('параметр','setting:'+key);workspace.settings[key]=e.target.type==='checkbox'?e.target.checked:e.target.tagName==='SELECT'?e.target.value:Number(e.target.value);profileStatus();save();updateEstimate();if(key==='compression')settingsHTML();else if(workspace.settings.mode==='unique')schedulePreview();}
  if(e.target.dataset.format){const next=[...$('cm-formats').querySelectorAll('input:checked')].map(c=>c.dataset.format);if(!next.length){e.target.checked=true;status('Нужен хотя бы один формат.',true);return;}status('');checkpoint('форматы');workspace.settings.formats=next;save();updateEstimate();updateCaptions();updateCropGuide();schedulePreview();}
 });
 for(const [id,key]of [['cm-scale','scale'],['cm-noise','noise'],['cm-tailmix','tailmix'],['cm-intro','intro'],['cm-music-mix','musicMix'],['cm-music-normalize','musicNormalize'],['cm-tail-no-music','tailNoMusic'],['cm-tail-seconds','tailSeconds'],['cm-fade','fade'],['cm-flip','flip'],['cm-metadata','metadata'],['cm-country','country'],['cm-metadata-title','metadataTitle']])
  on(id,'change',e=>{if(!e.target.checkValidity()){e.target.reportValidity();return;}checkpoint('параметр','setting:'+key);workspace.settings[key]=e.target.type==='checkbox'?e.target.checked:(e.target.tagName==='SELECT'||e.target.type==='text'&&!e.target.dataset.decimal)?e.target.value:Number(e.target.value);profileStatus();
   // Turning the intro on with nothing chosen picks the first intro, so the switch never leads to a blocked run.
   if(key==='intro'&&e.target.checked&&!workspace.intros.length){const first=media.find(m=>m.kind==='intros'&&!m.missing);if(first){workspace.intros=[first.id];renderLibrary();}}
   save();updateEstimate();updateTrimUI();if(['tailmix','intro','musicMix','tailNoMusic','tailSeconds','fade'].includes(key)){updateTailFields();syncTailPills();}if(['scale','noise','flip'].includes(key)){updateCaptions();updateCropGuide();schedulePreview();}});
 /* Volume of the clip's own sound (0–200 %, 100 = as recorded). Music volume stays per track in the Library. */
 function syncVideoVolume(){const v=Math.round(Number(workspace.settings.videoVolume??100));$('cm-video-volume-slider').value=v;$('cm-video-volume').value=v;$('cm-video-volume-val').textContent=v===0?'Без звука':v+' %';
  document.querySelectorAll('[data-quick-video-volume]').forEach(b=>{const hit=Number(b.dataset.quickVideoVolume)===v;b.classList.toggle('active',hit);b.setAttribute('aria-pressed',String(hit));});
  for(const input of document.querySelectorAll('#cm-mix-panel [data-mix-video] input'))if(Number(input.value)!==v)input.value=v;
  if(mix&&$('cm-player'))$('cm-player').volume=Math.min(1,v/100);}
 function setVideoVolume(value,commit){const v=Math.max(0,Math.min(200,Math.round(Number(value))));if(!Number.isFinite(v))return;
  if(workspace.settings.videoVolume!==v){checkpoint('громкость видео','setting:videoVolume');workspace.settings.videoVolume=v;}
  syncVideoVolume();if(commit){save();presetState();}}
 on('cm-video-volume-slider','input',e=>setVideoVolume(e.target.value,false));
 on('cm-video-volume-slider','change',e=>setVideoVolume(e.target.value,true));
 on('cm-video-volume','change',e=>{if(!e.target.checkValidity()){e.target.reportValidity();return;}setVideoVolume(e.target.value,true);});
 on('cm-video-volume-control','click',e=>{const b=e.target.closest('[data-quick-video-volume]');if(b)setVideoVolume(b.dataset.quickVideoVolume,true);});
 on('cm-scale-box','click',e=>{
  const b=e.target.closest('[data-scale]');if(!b)return;
  const s=b.dataset.scale;if(!s||workspace.settings.scale===s)return;
  checkpoint('заполнение кадра','scale');workspace.settings.scale=s;
  syncScaleUI();save();updateEstimate();updateCaptions();updateCropGuide();schedulePreview();
 });
 function introLabel(v){return String(v).replace('.',',')+' с';}
 function syncIntroDuration(){const v=Number(workspace.settings.introSeconds)||0;
  $('cm-intro-seconds').value=v>0?v:'';$('cm-intro-duration-val').textContent=v>0?introLabel(v):'целиком';
  document.querySelectorAll('[data-quick-intro]').forEach(b=>{const hit=Number(b.dataset.quickIntro)===v;b.classList.toggle('active',hit);b.setAttribute('aria-pressed',String(hit));});}
 function setIntroDuration(value){const raw=Number(value);if(!Number.isFinite(raw))return;
  const v=raw<=0?0:Math.round(Math.max(1,Math.min(600,raw))*10)/10;
  if(workspace.settings.introSeconds!==v){checkpoint('длина вставки','setting:introSeconds');workspace.settings.introSeconds=v;}
  syncIntroDuration();updateTailFields();save();updateEstimate();presetState();}
 on('cm-intro-seconds','input',e=>e.target.setCustomValidity(Number(e.target.value)>0&&Number(e.target.value)<1?'Укажите 0 (целиком) или от 1 до 600 секунд.':''));
 on('cm-intro-seconds','change',e=>{if(!e.target.checkValidity()){e.target.reportValidity();return;}setIntroDuration(e.target.value);});
 on('cm-intro-duration-control','click',e=>{if(e.target.closest('[data-add-intro]')){$('cm-pick-intros').click();return;}const pick=e.target.closest('[data-intro-pick]');if(pick){const id=pick.dataset.introPick;checkpoint('вставки');workspace.intros=workspace.intros.includes(id)?workspace.intros.filter(v=>v!==id):[...workspace.intros,id];renderLibrary();save();presetState();pick.isConnected||$('cm-intro-picks').querySelector(`[data-intro-pick="${id}"]`)?.focus();return;}const b=e.target.closest('[data-quick-intro]');if(b){const i=$('cm-intro-seconds');i.setCustomValidity('');setIntroDuration(b.dataset.quickIntro);}});
 function setTailDuration(sec){
  if(workspace.settings.tailSeconds===sec)return;
  checkpoint('длительность хвостов','tailSeconds');workspace.settings.tailSeconds=sec;
  updateTailFields();save();updateEstimate();updateTrimUI();
 }
 on('cm-tail-slider','input',e=>showTailDuration(e.target.valueAsNumber));
 on('cm-tail-slider','change',e=>setTailDuration(e.target.valueAsNumber));
 on('cm-tail-duration-control','click',e=>{
  const b=e.target.closest('[data-quick-tail]');if(!b)return;
  setTailDuration(Number(b.dataset.quickTail));
 });
 on('cm-tiktok-settings','click',e=>{const b=e.target.closest('[data-tiktok-bitrate]');if(b){setTikTokBitrate(b.dataset.tiktokBitrate);return;}
  const size=e.target.closest('[data-tiktok-size]');if(size&&size.dataset.tiktokSize!==workspace.settings.tiktokSize){checkpoint('размер кадра TikTok');workspace.settings.tiktokSize=size.dataset.tiktokSize;save();syncTikTok();updateEstimate();updateCaptions();}});
 on('cm-tiktok-bitrate','change',e=>{if(!e.target.checkValidity()){e.target.reportValidity();return;}setTikTokBitrate(Number(e.target.value)*1000);});
 on('cm-name-tag','change',e=>{const tag=P.safeTag(e.target.value);checkpoint('метка имени');workspace.settings.nameTag=tag;e.target.value=tag;save();updateEstimate();});
 on('cm-name-tag','input',e=>{$('cm-name-example').textContent=P.outputName({index:0,name:(selectedMedia()[0]||current)?.name||'ролик.mp4',target:workspace.settings.mode==='unique'?1:workspace.settings.mode==='tiktok'?'tiktok':workspace.settings.formats[0],mode:workspace.settings.mode,image:workspace.settings.mode==='unique'&&isImage(selectedMedia()[0]||current),tag:e.target.value});});
 on('cm-goto-library','click',()=>{const l=$('cm-library');l.open=true;l.scrollIntoView({block:'start'});l.querySelector('summary').focus({preventScroll:true});});
 on('cm-library','change',e=>{const row=e.target.closest('[data-track-id]');if(!row)return;const {trackId:id,kind}=row.dataset;
  if(e.target.type==='checkbox'){checkpoint('слои');workspace[kind]=workspace[kind].filter(v=>(typeof v==='string'?v:v.id)!==id);if(e.target.checked)workspace[kind].push(idKinds.has(kind)?id:{id,volume:Number(row.querySelector('input[type=number]')?.value??8)});renderLibrary();}
  else{const v=Number(e.target.value);if(!e.target.checkValidity()){e.target.reportValidity();return;}if(playingTrackKey===kind+':'+id)inlineAudio.volume=previewTrackVolume(v);const track=workspace[kind].find(t=>t.id===id);if(track){checkpoint('громкость','volume:'+id);track.volume=v;}}save();presetState();});
 on('cm-library','click',e=>{const all=e.target.closest('[data-library-all]');if(all){const kind=all.dataset.libraryAll;checkpoint('слои');workspace[kind]=media.filter(m=>m.kind===kind).map(m=>idKinds.has(kind)?m.id:{id:m.id,volume:workspace[kind].find(t=>t.id===m.id)?.volume??8});renderLibrary();save();return;}
  const none=e.target.closest('[data-library-none]');if(none){checkpoint('слои');workspace[none.dataset.libraryNone]=[];renderLibrary();save();return;}
  const row=e.target.closest('[data-track-id]');if(!row)return;const m=refs.get(row.dataset.trackId);if(!m)return;
  if(e.target.closest('[data-relink-file]'))return relink(m.id);
  if(e.target.closest('[data-play-mix]')){const volInput=row.querySelector('input[type=number]');openMixPreview([{id:m.id,kind:row.dataset.kind,volume:volInput?Number(volInput.value):8}]);return;}
  if(e.target.closest('[data-play-track]')){const kind=row.dataset.kind;if(idKinds.has(kind)){stopInlineAudio();openPlayer({url:mediaURL(m.id),name:m.name,audio:false,volume:1});}else{const volInput=row.querySelector('input[type=number]'),rawVol=volInput?Number(volInput.value):(workspace[kind].find(v=>v.id===m.id)?.volume??8);toggleInlineAudio(kind,m.id,mediaURL(m.id),rawVol,m.name);}return;}
  const move=e.target.closest('[data-order]');if(move){const list=workspace[row.dataset.kind],index=list.indexOf(m.id),target=index+Number(move.dataset.order);if(index>=0&&target>=0&&target<list.length){checkpoint(row.dataset.kind==='intros'?'порядок вставок':'порядок хвостов');[list[index],list[target]]=[list[target],list[index]];renderLibrary();save();$('cm-'+row.dataset.kind+'-list')?.querySelector(`[data-track-id="${m.id}"] [data-order="${move.dataset.order}"]`)?.focus();}}});
 on('cm-preview-format','change',e=>{workspace.settings.previewFormat=e.target.value;save();updateCaptions();updateCropGuide();schedulePreview();});
 on('cm-refresh-preview','click',()=>{sourceCache.clear();return preview();});
 document.querySelectorAll('[data-cm-view]').forEach(b=>b.addEventListener('click',()=>{workspace.view=b.dataset.cmView;save();updateStage();if(workspace.view==='split'&&current)preview().catch(e=>status(e.message,true));}));
 on('cm-seek','input',e=>{const ed=edit();if(!ed)return;if(stagePlaying()){stageVideo.currentTime=Number(e.target.value);return;}ed.time=Number(e.target.value);$('cm-position').textContent=positionText(ed.time);updateTrimUI();});
 on('cm-seek','change',()=>{if(stagePlaying())return;save();schedulePreview();});
 $('cm-seek').addEventListener('keydown',e=>{if(!e.shiftKey||!['ArrowLeft','ArrowRight'].includes(e.key)||!edit())return;e.preventDefault();setTime((edit().time||0)+(e.key==='ArrowLeft'?-1:1));});
 on('cm-frame-prev','click',()=>stepFrame(-1));on('cm-frame-next','click',()=>stepFrame(1));
 for(const key of ['start','end']){
  on('cm-'+key,'change',e=>{if(!current)return;try{setTrim(key,e.target.value);}catch(err){e.target.setCustomValidity(err.message);e.target.reportValidity();e.target.value=edit()[key];e.target.setCustomValidity('');throw err;}});
  on('cm-'+key,'blur',e=>{if(!current)return;const v=roundTime(e.target.value);if(Number.isFinite(v)&&e.target.value!==''&&String(v)!==e.target.value.trim().replace(',','.')){try{setTrim(key,v);}catch{e.target.value=edit()[key];}}});
  $('cm-'+key)?.addEventListener('invalid',e=>{if(e.target.validity.stepMismatch){e.preventDefault();const v=roundTime(e.target.value);e.target.value=v;try{setTrim(key,v);}catch{}}});
 }
 on('cm-strength','change',e=>{if(!current)return;if(!e.target.checkValidity()){e.target.reportValidity();return;}checkpoint('сила размытия');edit().strength=Number(e.target.value);save();schedulePreview();});
 on('cm-use-start','click',()=>{if(current)setTrim('start',roundTime(edit().time||0));});on('cm-use-end','click',()=>{if(current)setTrim('end',roundTime(edit().time||0));});
 on('cm-quick-in','click',()=>{if(current)setTrim('start',roundTime(edit().time||0));});on('cm-quick-out','click',()=>{if(current)setTrim('end',roundTime(edit().time||0));});
 on('cm-quick-clear-zones','click',()=>{if(!current||!edit().zones.length)return;checkpoint('очистка зон');edit().zones=[];save();renderZones();renderFiles();return preview();});
 on('cm-empty-pick','click',()=>$('cm-pick-inputs').click());on('cm-drop-pick','click',()=>$('cm-pick-inputs').click());
 on('cm-toggle-all-files','click',()=>{
  const all=visibleInputs();if(!all.length)return;
  checkpoint('выбор всех файлов');
  const allChecked=all.every(m=>workspace.selected.includes(m.id));
  workspace.selected=allChecked?[]:all.map(m=>m.id);
  save();renderFiles();
 });
 on('cm-library-folder','click',()=>openLibraryFolder());
 document.querySelector('.cm-layers-grid')?.addEventListener('click',e=>{const b=e.target.closest('[data-library-folder]');if(!b)return;e.preventDefault();openLibraryFolder(b.dataset.libraryFolder).catch(err=>status(userMessage(err),true));});
 on('cm-reset-edit','click',()=>{if(!current)return;checkpoint('сброс монтажа');workspace.edits[current.id]={start:0,end:current.probe.duration,strength:18,zones:[],time:edit()?.time||0};loadEditorValues();save();renderFiles();schedulePreview();status('Монтаж файла сброшен. Ctrl+Z — вернуть.');});
 on('cm-copy-edit','click',()=>$('cm-copy-panel').hidden?openCopyPanel():closeCopyPanel());on('cm-copy-cancel','click',()=>{closeCopyPanel();$('cm-copy-edit').focus();});on('cm-copy-apply','click',applyCopy);
 $('cm-copy-panel').addEventListener('keydown',e=>{if(e.key==='Escape'){e.stopPropagation();closeCopyPanel();$('cm-copy-edit').focus();}});
 /* Editing shortcuts work anywhere on the «Монтаж» screen, not only with focus on the frame: after a click in the
    file list I/O/,/./Space still act on the open clip. Text fields, dialogs and zones keep their own keys. */
 const typing=t=>/^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName)&&!['range','checkbox','radio'].includes(t.type)||t.isContentEditable;
 document.addEventListener('keydown',e=>{if(e.ctrlKey||e.metaKey||e.altKey||e.repeat&&e.key!==','&&e.key!=='.'||typing(e.target)||e.target.closest?.('[data-zone]'))return;
  if(document.getElementById('app')?.dataset.view!=='edit'||document.querySelector('dialog[open]'))return;if(!current||isImage(current))return;
  const k=e.key.toLowerCase();try{if(k===','||k==='б'){stopStagePlayback();stepFrame(-1);}else if(k==='.'||k==='ю'){stopStagePlayback();stepFrame(1);}else if(e.key===' '&&!e.target.closest?.('summary')){toggleStagePlayback();}else if(workspace.settings.mode==='clean'&&(k==='i'||k==='ш')){setTrim('start',roundTime(stageTime()));}else if(workspace.settings.mode==='clean'&&(k==='o'||k==='щ')){setTrim('end',roundTime(stageTime()));}else return;e.preventDefault();}catch(err){e.preventDefault();status(userMessage(err),true);}});
 $('creo-view').addEventListener('keydown',e=>{if(!(e.ctrlKey||e.metaKey)||e.shiftKey||e.key.toLowerCase()!=='z'&&e.key.toLowerCase()!=='я'||/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)&&!['checkbox','range','radio'].includes(e.target.type)||e.target.isContentEditable)return;e.preventDefault();undo().catch(err=>status(err.message,true));});
 on('cm-undo','click',undo);
 const point=e=>{const r=$('cm-frame-wrap').getBoundingClientRect();return {x:Math.max(0,Math.min(1,(e.clientX-r.left)/r.width)),y:Math.max(0,Math.min(1,(e.clientY-r.top)/r.height))};};
 const clamp=(v,min,max)=>Math.max(min,Math.min(max,v));
 $('cm-frame-wrap').addEventListener('pointerdown',event=>{
  if(event.button!==0||!current||busy||!frameReady||workspace.settings.mode!=='clean'||isImage(current)||event.target.closest('.cm-zone-remove'))return;
  const zone=event.target.closest('[data-zone]'),index=zone?Number(zone.dataset.zone):-1;if(index<0&&edit().zones.length>=20){status('Не более 20 зон размытия.',true);return;}
  event.preventDefault();drag={origin:point(event),index,resize:event.target.dataset.resize,original:index>=0?{...edit().zones[index]}:null,id:current.id,before:structuredClone(snapshot()),moved:false};$('cm-frame-wrap').setPointerCapture(event.pointerId);updateUndo();});
 $('cm-frame-wrap').addEventListener('pointermove',event=>{
  if(!drag||drag.id!==current?.id)return;const p=point(event),dx=p.x-drag.origin.x,dy=p.y-drag.origin.y;drag.moved=true;
  if(drag.index<0){const r=$('cm-drawing');r.hidden=false;Object.assign(r.style,{left:Math.min(drag.origin.x,p.x)*100+'%',top:Math.min(drag.origin.y,p.y)*100+'%',width:Math.abs(dx)*100+'%',height:Math.abs(dy)*100+'%'});return;}
  const z=drag.original;let next;
  if(!drag.resize)next={...z,x:clamp(z.x+dx,0,1-z.w),y:clamp(z.y+dy,0,1-z.h)};
  else{let left=z.x,top=z.y,right=z.x+z.w,bottom=z.y+z.h;if(drag.resize.includes('w'))left=clamp(z.x+dx,0,right-.01);else right=clamp(right+dx,left+.01,1);if(drag.resize.includes('n'))top=clamp(z.y+dy,0,bottom-.01);else bottom=clamp(bottom+dy,top+.01,1);next={x:left,y:top,w:right-left,h:bottom-top};}
  edit().zones[drag.index]=next;renderZones();});
 function finishZone(event,cancel=false){if(!drag)return;const d=drag;drag=null;$('cm-drawing').hidden=true;updateUndo();if(d.id!==current?.id)return;
  if(cancel){if(d.original)edit().zones[d.index]=d.original;renderZones();return;}
  let changed=d.moved&&d.index>=0;if(d.index<0){const p=point(event),z={x:Math.min(d.origin.x,p.x),y:Math.min(d.origin.y,p.y),w:Math.abs(p.x-d.origin.x),h:Math.abs(p.y-d.origin.y)};if(z.w>.005&&z.h>.005){edit().zones.push(z);changed=true;}}
  if(changed){history.push(d.index<0?'новая зона':'изменение зоны',d.before);lastCheckpoint={key:'',time:0};updateUndo();}renderZones();renderFiles();if(changed){save();schedulePreview();}}
 $('cm-frame-wrap').addEventListener('pointerup',e=>finishZone(e));$('cm-frame-wrap').addEventListener('pointercancel',e=>finishZone(e,true));
 $('cm-zones').addEventListener('keydown',event=>{const element=event.target.closest('[data-zone]');if(!element||busy)return;const i=Number(element.dataset.zone),z=edit().zones[i],delta=event.shiftKey?.025:.005;if(!z)return;
  const moves={ArrowLeft:['x',-1],ArrowRight:['x',1],ArrowUp:['y',-1],ArrowDown:['y',1]};
  if(event.key==='Delete'||event.key==='Backspace'){checkpoint('удаление зоны');edit().zones.splice(i,1);}
  else if(moves[event.key]){checkpoint('сдвиг зоны','zone:'+i);const [axis,sign]=moves[event.key];z[axis]=clamp(z[axis]+sign*delta,0,1-(axis==='x'?z.w:z.h));}
  else return;event.preventDefault();renderZones();renderFiles();$('cm-zones').querySelector('[data-zone="'+i+'"]')?.focus();save();schedulePreview();});
 on('cm-run','click',run);on('cm-queue','click',run);
 on('cm-plan-open','click',()=>{renderPlan();$('cm-plan-dialog').showModal();});on('cm-plan-run','click',run);
 on('cm-plan-close','click',()=>$('cm-plan-dialog').close());on('cm-plan-cancel','click',()=>$('cm-plan-dialog').close());
 on('cm-cancel','click',async()=>{const j=jobs.find(j=>j.status==='running');if(j){await api('cancel',{method:'POST',data:{id:j.id}});status('Останавливаем задачу… Уже готовые файлы сохранятся.');}});
 on('cm-job-cancel','click',async()=>{const j=jobs.find(v=>v.id===selectedJob);if(j&&(j.status==='running'||j.status==='queued'))await api('cancel',{method:'POST',data:{id:j.id}});});
 on('cm-jobs','click',e=>{const b=e.target.closest('[data-job]');if(b){selectedJob=b.dataset.job;renderJobs();}});
 on('cm-folder','click',async()=>{const r=await api('open-folder',{method:'POST',data:{id:selectedJob}});status('Папка передана Проводнику: '+r.path);});
 on('cm-change-dir-btn','click',browseOutputDir);
 on('cm-open-root-btn','click',openRootFolder);
 on('cm-reset-dir-btn','click',()=>setOutputDir(''));
 on('cm-beside-source','change',e=>setOutputMode(e.target.checked).catch(err=>{e.target.checked=!e.target.checked;throw err;}));
 on('cm-pick-relink','change',async e=>{const file=e.target.files[0];e.target.value='';await relinkPicked(file);});
 on('cm-delete-copies','click',deleteHiddenCopies);
 on('cm-dir-browse-btn','click',async()=>{
  const inp=$('cm-dir-input');
  if(window.creoDesktop?.selectDirectory){
   const p=await window.creoDesktop.selectDirectory(inp?.value||currentOutputRoot);
   if(p&&inp)inp.value=p;
  }else{
   try{
    const r=await api('browse-output-dir',{method:'POST',data:{}});
    if(r.path&&inp)inp.value=r.path;
   }catch{}
  }
 });
 on('cm-dir-save-btn','click',()=>setOutputDir($('cm-dir-input')?.value||''));
 $('cm-dir-input')?.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();setOutputDir($('cm-dir-input')?.value||'');}});
 on('cm-dir-reset-btn','click',()=>setOutputDir(''));
 on('cm-dir-cancel-btn','click',closeOutputDirDialog);
 on('cm-dir-modal-close','click',closeOutputDirDialog);
 on('cm-copy-path','click',async()=>{const j=jobs.find(j=>j.id===selectedJob);await navigator.clipboard.writeText(j?.outputDir||currentOutputRoot||'');status('Путь папки скопирован.');});
 on('cm-quality-toggle','change',e=>{checkpoint('качество','setting:quality');workspace.settings.quality=e.target.checked;applyQuality(workspace.settings);syncQuality();save();updateEstimate();
  status(e.target.checked?'Качество: чище картинка, обработка медленнее.':'Скорость: самая быстрая обработка на этом компьютере.');});
 on('cm-detect-gpu','click',async()=>{$('cm-detect-gpu').disabled=true;status('Проверяем видеокарту…');try{const h=await detectHardware();const readable=(h?.available||[]).map(a=>encoderNames[a]||a);$('cm-hardware').textContent=readable.length?'Доступно: '+[...new Set(readable)].join(', ')+'. CreoMaker сам выбирает самый быстрый способ.':'Видеокарта не подошла, кодирует процессор.';status('Готово: '+(encoderNames[h?.preferred]||'Процессор'));}finally{$('cm-detect-gpu').disabled=false;}});
 on('cm-empty-list','click',async()=>{if(busy||importTask)throw Error('Дождитесь обработки или загрузки.');checkpoint('скрытие списка');workspace.hiddenSelected=[...new Set([...(workspace.hiddenSelected||[]).filter(id=>(workspace.hiddenInputs||[]).includes(id)),...workspace.selected])];workspace.hiddenInputs=media.filter(m=>m.kind==='inputs').map(m=>m.id);workspace.selected=[];current=null;previewSerial++;clearTimeout(previewTimer);$('cm-selected-name').textContent='Выберите исходник';await persist();renderFiles();updateStage();status('Список очищен. Файлы остались в локальной библиотеке — их можно вернуть.');});
 const restore=async()=>{checkpoint('возврат списка');const back=(workspace.hiddenInputs||[]).filter(id=>refs.has(id)),marks=new Set(workspace.hiddenSelected||[]),picked=back.filter(id=>marks.has(id)&&!workspace.selected.includes(id));
  workspace.selected=[...workspace.selected,...picked];workspace.hiddenInputs=[];workspace.hiddenSelected=[];dismissToasts(/^(Файл убран|Список очищен)/);await persist();renderFiles();updateStage();if(!current)showFirstClip();
  const n=back.length,head=n===1?'Файл возвращён в список':plural(n,'файл','файла','файлов')+' возвращены в список';
  status(!n?'Убранных файлов нет.':picked.length===n?head+' и снова в пакете.':!picked.length?head+'. Отметьте нужные для обработки.':head+', прежние отметки восстановлены.');};
 on('cm-restore-list','click',restore);
 on('cm-retry-job','click',async()=>{const request=await api('job-request?id='+encodeURIComponent(selectedJob));const j=await api('jobs',{method:'POST',data:request,query:busy?'?queue=1':''});selectedJob=j.id;jobEvent(j);status(j.status==='queued'?'Повтор задачи добавлен в очередь.':'Задача повторно запущена с сохранёнными параметрами.');});
 on('cm-reuse-job','click',reuseJob);
 on('cm-clear-jobs','click',async()=>{
  const finished=jobs.filter(j=>terminal.has(j.status));
  if(!finished.length){status('Нет завершённых задач для очистки.');return;}
  if(!await askConfirm('Очистить список задач?','Завершённые задачи ('+finished.length+') будут удалены из списка. Готовые файлы на диске останутся сохранены.','Очистить'))return;
  try{
   await api('clear-jobs',{method:'POST',data:{}});
   jobs=jobs.filter(j=>!terminal.has(j.status));
   selectedJob=jobs[0]?.id||null;
   renderJobs();
   status('Список задач очищен.');
  }catch(e){status('Не удалось очистить список: '+e.message,true);}
 });
 on('cm-delete-job','click',async()=>{
  if(!selectedJob)return;
  const j=jobs.find(x=>x.id===selectedJob);
  if(!j)return;
  if(j.status==='running'||j.status==='queued'){status('Нельзя удалить выполняющуюся задачу. Сначала остановите её.',true);return;}
  if(!await askConfirm('Удалить задачу?','Задача будет удалена из списка. Готовые файлы на диске останутся сохранены.','Удалить'))return;
  try{
   await api('delete-job',{method:'POST',data:{id:j.id}});
   jobs=jobs.filter(x=>x.id!==j.id);
   selectedJob=jobs[0]?.id||null;
   renderJobs();
   status('Задача удалена из списка.');
  }catch(e){status('Не удалось удалить задачу: '+e.message,true);}
 });
 on('cm-results','click',e=>{const src=e.target.closest('[data-open-source]');if(src){const id=src.dataset.openSource;if((workspace.hiddenInputs||[]).includes(id)&&(workspace.hiddenSelected||[]).includes(id)&&!workspace.selected.includes(id))workspace.selected.push(id);workspace.hiddenSelected=(workspace.hiddenSelected||[]).filter(v=>v!==id);workspace.hiddenInputs=(workspace.hiddenInputs||[]).filter(v=>v!==id);save();window.CreoShell?.showView('edit');renderFiles();$('cm-files').querySelector(`[data-media-id="${id}"]`)?.scrollIntoView({block:'nearest'});return selectFile(id,{showEditor:true});}
  const r=e.target.closest('[data-reveal-output]');if(r){const j=jobs.find(x=>x.id===selectedJob),dir=(j?.outputDir||'').replace(/[\\/]+$/,''),sep=window.creoDesktop?.platform==='win32'?'\\':'/';if(!dir)return;if(window.creoDesktop?.revealPath)window.creoDesktop.revealPath(dir+sep+r.dataset.revealOutput);else window.creoDesktop?.openPath?.(dir);return;}
  const b=e.target.closest('[data-preview-output]');if(!b)return;const name=b.dataset.previewOutput;openPlayer({url:outputURL(selectedJob,name),name,image:/\.(png|jpg|jpeg|webp|bmp|tiff)$/i.test(name),source:b.dataset.source&&refs.has(b.dataset.source)?b.dataset.source:null});});
 /* Player: result ↔ source toggle keeps the playback position for a direct comparison. */
 let playerState=null;
 function openPlayer({url,name,image=false,audio=false,volume=1,source=null}){stopInlineAudio();stopMix();stopStagePlayback();$('cm-player-dialog').classList.remove('is-mix');playerState={url,name,image,source,showingSource:false};fitPlayerFrame();$('cm-player').classList.toggle('cm-audio',audio);$('cm-player-name').textContent=name;$('cm-player-compare').hidden=!source;$('cm-player-compare').setAttribute('aria-pressed','false');$('cm-player-compare').textContent='Показать исходник';$('cm-player-meta').textContent='';showMedia(url,image,volume);if(!$('cm-player-dialog').open)$('cm-player-dialog').showModal();$('cm-player-box').focus({preventScroll:true});}
 function showMedia(url,image,volume=1,at=0){if(image){$('cm-player').pause();$('cm-player').hidden=true;$('cm-player-controls').hidden=true;$('cm-player-bigplay').hidden=true;$('cm-player-image').src=url;$('cm-player-image').hidden=false;return;}$('cm-player-image').hidden=true;$('cm-player').volume=volume;$('cm-player').src=url;$('cm-player').hidden=false;if(at)$('cm-player').addEventListener('loadedmetadata',()=>{$('cm-player').currentTime=Math.min(at,$('cm-player').duration||at);},{once:true});$('cm-player').play().catch(()=>{});}
 on('cm-player-compare','click',()=>{if(!playerState?.source)return;const s=playerState,at=$('cm-player').hidden?0:$('cm-player').currentTime,srcMedia=refs.get(s.source);s.showingSource=!s.showingSource;
  if(s.showingSource)showMedia(mediaURL(s.source),isImage(srcMedia),1,at);else showMedia(s.url,s.image,1,at);
  $('cm-player-compare').setAttribute('aria-pressed',String(s.showingSource));$('cm-player-compare').textContent=s.showingSource?'Показать результат':'Показать исходник';$('cm-player-meta').textContent=s.showingSource?'Исходник: '+srcMedia.name:'';});
 $('cm-player-close').onclick=()=>{$('cm-player-dialog').close();};$('cm-player-dialog').addEventListener('close',()=>{stopMix();$('cm-player').pause();$('cm-player').removeAttribute('src');$('cm-player').load();playerState=null;});
 /* ---------- Own player controls instead of the native Chromium bar. Space/K play, ←/→ 5 s, M sound, F full screen ---------- */
 {
  const v=$('cm-player'),box=$('cm-player-box'),dlg=$('cm-player-dialog'),seek=$('cm-player-seek'),vol=$('cm-player-volume'),bar=$('cm-player-controls');
  let idleTimer=0,dragging=false;
  const fmt=t=>{t=Math.max(0,Number(t)||0);return Math.floor(t/60)+':'+String(Math.floor(t%60)).padStart(2,'0');};
  const wake=()=>{box.classList.remove('is-idle');clearTimeout(idleTimer);if(!v.paused)idleTimer=setTimeout(()=>{if(!v.paused&&!bar.matches(':hover,:focus-within'))box.classList.add('is-idle');},2200);};
  const syncPlay=()=>{const playing=!v.paused&&!v.ended;$('cm-player-play').innerHTML=icon(playing?'pause':'play');$('cm-player-play').setAttribute('aria-label',playing?'Пауза · Пробел':'Воспроизвести · Пробел');$('cm-player-bigplay').hidden=playing||v.hidden;wake();};
  const syncTime=()=>{if(!dragging&&v.duration)seek.value=Math.round(v.currentTime/v.duration*1000);$('cm-player-time').textContent=fmt(v.currentTime);};
  const syncVol=()=>{const muted=v.muted||v.volume===0;$('cm-player-mute').innerHTML=icon(muted?'volume-off':'volume');vol.value=Math.round((v.muted?0:v.volume)*100);};
  const toggle=()=>{if(v.hidden)return;if(v.paused||v.ended)v.play().catch(()=>{});else v.pause();};
  const fullscreen=()=>{if(document.fullscreenElement)document.exitFullscreen().catch(()=>{});else box.requestFullscreen?.().catch(()=>{});};
  for(const ev of ['play','pause','ended'])v.addEventListener(ev,syncPlay);
  v.addEventListener('timeupdate',syncTime);v.addEventListener('volumechange',syncVol);
  v.addEventListener('loadedmetadata',()=>{$('cm-player-duration').textContent=fmt(v.duration);bar.hidden=v.hidden;syncTime();syncVol();});
  v.addEventListener('emptied',()=>{seek.value=0;$('cm-player-time').textContent=$('cm-player-duration').textContent='0:00';});
  v.addEventListener('click',toggle);v.addEventListener('dblclick',fullscreen);
  $('cm-player-bigplay').addEventListener('click',toggle);$('cm-player-play').addEventListener('click',toggle);$('cm-player-fs').addEventListener('click',fullscreen);
  seek.addEventListener('input',()=>{dragging=true;if(v.duration){v.currentTime=seek.value/1000*v.duration;$('cm-player-time').textContent=fmt(v.currentTime);}});
  seek.addEventListener('change',()=>{dragging=false;});
  vol.addEventListener('input',()=>{v.volume=vol.value/100;v.muted=v.volume===0;});
  $('cm-player-mute').addEventListener('click',()=>{if(v.muted||v.volume===0){v.muted=false;if(v.volume===0)v.volume=1;}else v.muted=true;});
  document.addEventListener('fullscreenchange',()=>{const on=document.fullscreenElement===box;$('cm-player-fs').innerHTML=icon(on?'fullscreen-exit':'fullscreen');$('cm-player-fs').setAttribute('aria-label',on?'Выйти из полноэкранного режима · F':'Во весь экран · F');});
  box.addEventListener('pointermove',wake);box.addEventListener('pointerleave',()=>{if(!v.paused)box.classList.add('is-idle');});
  dlg.addEventListener('keydown',e=>{const t=e.target;if(t.closest('.cm-mix-panel')||(/^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName)&&t.type!=='range'))return;
   const k=e.key.toLowerCase();
   if(k===' '||k==='k'||k==='л'){if(t.tagName==='BUTTON'&&k===' ')return;e.preventDefault();toggle();}
   else if(k==='arrowleft'||k==='arrowright'){if(t.type==='range')return;e.preventDefault();if(v.duration){v.currentTime=Math.max(0,Math.min(v.duration,v.currentTime+(k==='arrowleft'?-5:5)));wake();}}
   else if((k==='m'||k==='ь')&&!e.ctrlKey&&!e.metaKey){if(!dlg.classList.contains('is-mix'))v.muted=!v.muted;}
   else if((k==='f'||k==='а')&&!e.ctrlKey&&!e.metaKey){e.preventDefault();fullscreen();}});
  dlg.addEventListener('close',()=>{if(document.fullscreenElement)document.exitFullscreen().catch(()=>{});clearTimeout(idleTimer);box.classList.remove('is-idle');bar.hidden=true;$('cm-player-bigplay').hidden=true;});
 }
 /* ---------- Mix preview: the source clip with background music, mixed the way the export mixes it ----------
    The engine starts every music track at the trimmed start of the clip, loops it, keeps the clip's own sound
    and applies the track volume as a plain gain (8% = 0.08). Web Audio gives the same gain, including >100%. */
 let mixCtx=null,mix=null;
 const mixGain=pct=>Math.max(0,Math.min(2,(Number(pct)||0)/100));
 function mixSourceMedia(){
  if(current&&!isImage(current))return current;
  const hidden=new Set(workspace.hiddenInputs||[]);
  for(const id of workspace.selected){const m=refs.get(id);if(m&&!isImage(m))return m;}
  return media.find(m=>m.kind==='inputs'&&!isImage(m)&&!hidden.has(m.id))||null;
 }
 function stopMix(){
  if(!mix)return;
  for(const t of mix.tracks){try{t.el.pause();t.el.removeAttribute('src');t.el.load();t.node.disconnect();t.gain.disconnect();}catch{}}
  $('cm-mix-panel')?.remove();mix=null;
  // Belt and braces: with the context suspended no routed track can keep sounding after the player closes.
  mixCtx?.suspend().catch(()=>{});
 }
 function selectedMixTracks(){return workspace.settings.musicMix?(workspace.music||[]).filter(t=>refs.has(t.id)).map(t=>({id:t.id,kind:'music',volume:t.volume??8})):[];}
 function openMixPreview(list=selectedMixTracks()){
  const src=mixSourceMedia();
  if(!src){status('Добавьте видео в разделе «Монтаж», чтобы послушать музыку вместе с ним.',true);return;}
  if(!list.length){status(workspace.settings.musicMix?'Отметьте музыку в Медиатеке: в экспорт попадут отмеченные треки.':'Фоновое аудио выключено. Включите «Наложить фоновое аудио», чтобы добавить музыку к ролику.',true);return;}
  stopInlineAudio();stopMix();stopStagePlayback();
  const e=workspace.edits[src.id]||{},start=Math.max(0,Number(e.start)||0),end=Number(e.end)>start?Number(e.end):0;
  try{mixCtx??=new AudioContext();mixCtx.resume().catch(()=>{});}catch{status('Звуковая система недоступна для предпрослушивания.',true);return;}
  mix={source:src.id,start,end,tracks:list.map(t=>{const el=new Audio(mediaURL(t.id));el.loop=true;el.preload='auto';const node=mixCtx.createMediaElementSource(el),gain=mixCtx.createGain();gain.gain.value=mixGain(t.volume);node.connect(gain).connect(mixCtx.destination);return {...t,el,node,gain,name:refs.get(t.id)?.name||'Трек'};})};
  const clean=workspace.settings.mode==='clean',fmt=targetFormat();
  playerState={url:mediaURL(src.id),name:src.name,image:false,source:null,showingSource:false,mix:true,frame:clean?fmt.split(':').map(Number):null,fit:{crop:'cover',letterbox:'contain',stretch:'fill'}[workspace.settings.scale]||'cover'};
  $('cm-player').classList.remove('cm-audio');$('cm-player-dialog').classList.add('is-mix');$('cm-player-name').textContent=src.name+' · с музыкой';$('cm-player-compare').hidden=true;
  $('cm-player-meta').textContent='Как в экспорте: музыка начинается с начала фрагмента'+(start?' ('+start.toFixed(2).replace('.',',')+' с)':'')+' и повторяется по кругу, звук ролика сохраняется. Громкость можно подстроить на слух, она сохранится в треке.'+(workspace.settings.musicNormalize?' Нормализация музыки применяется при экспорте, здесь треки звучат как в исходнике.':'')+(Number(workspace.settings.videoVolume??100)>100?' Звук видео выше 100 % в предпрослушивании звучит как 100 %, в экспорте будет громче.':'')+(clean?' Кадр показан в формате '+fmt+' ('+scaleLabels[workspace.settings.scale]+'), размытие зон появится в экспорте.':'');
  renderMixPanel();
  showMedia(playerState.url,false,Math.min(1,(Number(workspace.settings.videoVolume??100))/100),start);
  if(!$('cm-player-dialog').open)$('cm-player-dialog').showModal();
  requestAnimationFrame(fitPlayerFrame);
 }
 /* «С музыкой» shows the clip framed like the export: a box of the output format, filled the way the export fills it. */
 function fitPlayerFrame(){const v=$('cm-player');if(!playerState?.frame){v.style.width='';v.style.height='';v.style.objectFit='';return;}
  const [fw,fh]=playerState.frame,avail=v.parentElement.clientWidth,maxH=parseFloat(getComputedStyle(v).maxHeight)||window.innerHeight*.6,w=Math.min(avail,maxH*fw/fh);
  v.style.width=Math.round(w)+'px';v.style.height=Math.round(w*fh/fw)+'px';v.style.objectFit=playerState.fit;}
 window.addEventListener('resize',()=>{if($('cm-player-dialog').open)fitPlayerFrame();});
 function renderMixPanel(){
  $('cm-mix-panel')?.remove();if(!mix)return;
  const panel=document.createElement('div');panel.id='cm-mix-panel';panel.className='cm-mix-panel';
  const vv=Math.round(Number(workspace.settings.videoVolume??100));
  panel.innerHTML=`<h3 class="cm-mix-head">Громкость</h3><div class="cm-mix-row" data-mix-video><span class="cm-mix-name">${icon('film')}<span>Звук видео</span></span><input type="range" min="0" max="200" step="1" value="${vv}" aria-label="Громкость звука видео"><input type="number" min="0" max="200" step="1" value="${vv}" aria-label="Громкость звука видео, %"><span class="hint">%</span></div>`+mix.tracks.map((t,i)=>`<div class="cm-mix-row" data-mix-index="${i}"><span class="cm-mix-name">${icon('music')}<span>${esc(t.name)}</span></span><input type="range" min="0" max="100" step="1" value="${Math.min(100,Number(t.volume)||0)}" aria-label="Громкость ${esc(t.name)}"><input type="number" min="0" max="200" step="1" value="${Number(t.volume)||0}" aria-label="Громкость ${esc(t.name)}, %"><span class="hint">%</span></div>`).join('');
  $('cm-player-meta').before(panel);
 }
 function setMixVolume(i,value,persistValue){
  const t=mix?.tracks[i];if(!t)return;const v=Math.max(0,Math.min(200,Math.round(Number(value)||0)));t.volume=v;t.gain.gain.value=mixGain(v);
  const row=$('cm-mix-panel')?.querySelector(`[data-mix-index="${i}"]`);if(row){const r=row.querySelector('input[type=range]'),n=row.querySelector('input[type=number]');if(Number(r.value)!==Math.min(100,v))r.value=Math.min(100,v);if(Number(n.value)!==v)n.value=v;}
  if(!persistValue)return;
  const lib=document.querySelector(`#cm-${t.kind}-list [data-track-id="${t.id}"] input[type=number]`);if(lib)lib.value=v;
  const track=(workspace[t.kind]||[]).find(x=>x.id===t.id);if(track&&track.volume!==v){checkpoint('громкость','volume:'+t.id);track.volume=v;save();presetState();}
 }
 $('cm-player-dialog').addEventListener('input',e=>{if(e.target.closest('[data-mix-video]')){setVideoVolume(e.target.value,false);return;}const row=e.target.closest('[data-mix-index]');if(row)setMixVolume(Number(row.dataset.mixIndex),e.target.value,false);});
 $('cm-player-dialog').addEventListener('change',e=>{if(e.target.closest('[data-mix-video]')){setVideoVolume(e.target.value,true);return;}const row=e.target.closest('[data-mix-index]');if(row)setMixVolume(Number(row.dataset.mixIndex),e.target.value,true);});
 {
  const player=$('cm-player');
  const syncMix=(force=false)=>{
   if(!mix||playerState?.mix!==true)return;
   const t=player.currentTime-mix.start,atEnd=mix.end&&player.currentTime>=mix.end-0.02;
   if(atEnd&&!player.paused){player.pause();return;}
   const playing=!player.paused&&!player.seeking&&player.readyState>=3&&t>=0&&!atEnd;
   if(playing&&mixCtx?.state==='suspended')mixCtx.resume().catch(()=>{});
   for(const tr of mix.tracks){
    const d=tr.el.duration,want=t<=0?0:(d>0?t%d:t);
    if(force||Math.abs(tr.el.currentTime-want)>0.2){try{tr.el.currentTime=want;}catch{}}
    if(tr.el.playbackRate!==player.playbackRate)tr.el.playbackRate=player.playbackRate;
    if(playing&&tr.el.paused)tr.el.play().catch(()=>{});else if(!playing&&!tr.el.paused)tr.el.pause();
   }
  };
  player.addEventListener('play',()=>{if(mix&&playerState?.mix&&(player.currentTime<mix.start-0.01||(mix.end&&player.currentTime>=mix.end-0.05)))player.currentTime=mix.start;syncMix(true);});
  for(const ev of ['playing','pause','waiting','seeking','ratechange'])player.addEventListener(ev,()=>syncMix(false));
  player.addEventListener('seeked',()=>syncMix(true));
  player.addEventListener('timeupdate',()=>syncMix(false));
 }
 on('cm-play-mix','click',()=>openMixPreview());
 document.addEventListener('keydown',e=>{
  if(e.ctrlKey||e.metaKey||e.altKey||e.repeat||!['p','з'].includes(e.key.toLowerCase()))return;
  if(/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)||e.target.isContentEditable||document.querySelector('dialog[open]'))return;
  const view=document.getElementById('app')?.dataset.view;if(view&&view!=='edit')return;
  e.preventDefault();openMixPreview();
 });
 for(const id of ['cm-player-dialog','cm-plan-dialog','cm-dir-dialog','cm-advanced-dialog','cm-confirm-dialog'])$(id)?.addEventListener('click',e=>{if(e.target===$(id))$(id).close();});
 on('cm-export-folder','click',async()=>{const dir=await window.showDirectoryPicker({mode:'readwrite'}),j=jobs.find(j=>j.id===selectedJob);const outputDir=await dir.getDirectoryHandle('CreoMaker-'+j.id,{create:true});let n=0;for(const file of j.outputs){status('Сохраняем '+(++n)+'/'+j.outputs.length+' · '+file.name);const response=await fetch(outputURL(j.id,file.name));if(!response.ok)throw Error('Не удалось прочитать результат '+file.name+'. Сохранено '+(n-1)+' из '+j.outputs.length+'.');const handle=await outputDir.getFileHandle(file.name,{create:true}),stream=await handle.createWritable();await response.body.pipeTo(stream);}status('Все результаты ('+n+') сохранены в папку CreoMaker-'+j.id.slice(0,8)+'….');});
 // Presets
 on('cm-user-preset','change',e=>{workspace.activePreset=e.target.value||undefined;save();renderPresets();});
 on('cm-preset-apply','click',applyUserPreset);on('cm-preset-save','click',()=>openPresetForm('create'));on('cm-preset-rename','click',()=>openPresetForm('rename'));
 on('cm-preset-form','submit',e=>{e.preventDefault();return submitPresetForm();});on('cm-preset-cancel','click',()=>{closePresetForm();$('cm-preset-save')?.focus();});
 $('cm-preset-form').addEventListener('keydown',e=>{if(e.key==='Escape'){e.stopPropagation();closePresetForm();$('cm-preset-save')?.focus();}});
 on('cm-preset-update','click',async()=>{const p=workspace.userPresets.find(x=>x.id===workspace.activePreset);if(!p)return;if(!await askConfirm('Перезаписать пресет «'+p.name+'»?','Текущие параметры обработки заменят сохранённые'+(p.library?' вместе с выбранными хвостами и музыкой':'')+'.','Перезаписать'))return;
  workspace.userPresets=P.updatePreset(workspace.userPresets,p.id,workspace.settings,p.library?layers():undefined);renderPresets();try{await persist();status('Пресет «'+p.name+'» обновлён.');}catch(e){status('Пресет обновлён, но не сохранён на устройстве: '+e.message,true);}});
 on('cm-preset-delete','click',async()=>{const p=workspace.userPresets.find(x=>x.id===workspace.activePreset);if(!p)return;if(!await askConfirm('Удалить пресет «'+p.name+'»?','Текущие настройки и прошлые результаты не изменятся.','Удалить',true))return;
  workspace.userPresets=P.deletePreset(workspace.userPresets,p.id);workspace.activePreset=undefined;renderPresets();try{await persist();status('Пресет удалён.');}catch(e){status('Пресет удалён, но изменение не сохранено: '+e.message,true);}});
 /* Every hidden player falls silent: collapsing «Оригинал со звуком» pauses it, and so does leaving the view. */
 function stopPlayback({keepLibrary=false}={}){if(!keepLibrary)stopInlineAudio();stopStagePlayback();if($('cm-player-dialog').open)$('cm-player-dialog').close();else stopMix();}
 window.addEventListener('beforeunload',e=>{if(settingsDirty||importTask){e.preventDefault();e.returnValue='';}});

 /* ---------- Metadata (explicit AI fill: only country/topic/language leave the device) ---------- */
 function metadataFields(){const t=MediaMetadata.normalize(workspace.settings.metadataTags||{});
  $('cm-meta-fields').innerHTML=Object.entries(MediaMetadata.fields).filter(([k])=>k!=='title')
   .map(([k,f])=>settingRow(metadataIcons[k],f.label,`<textarea data-meta-field="${k}" rows="${['description','synopsis'].includes(k)?3:2}" maxlength="${f.max}">${esc(t[k])}</textarea>`)).join('');}
 on('cm-metadata-title','input',e=>{workspace.settings.metadataTitle=e.target.value;save();});
 on('cm-meta-fields','input',e=>{const k=e.target.dataset.metaField;if(!k)return;workspace.settings.metadataTags={...workspace.settings.metadataTags,[k]:e.target.value};save();});
 on('cm-meta-generate','click',()=>{
  const s=workspace.settings,tags=MediaMetadata.generateEnglish(s.mode,s.metadataTags);
  checkpoint('метаданные');s.metadataTags=tags;s.metadataTitle=tags.title;s.metadata=true;
  $('cm-metadata-title').value=tags.title;$('cm-metadata').checked=true;
  $('cm-meta-status').textContent='Английские теги готовы.';
  metadataFields();save();updateEstimate();
 });

 /* ---------- GitHub Updater ---------- */
 let updatePending=null,updateResetTimer=null;
 async function installUpdate(){
  const btn=$('cm-update-btn'),lbl=$('cm-update-label');if(!btn)return;
  btn.disabled=true;if(lbl)lbl.textContent='Обновляем…';
  status('Скачиваем и устанавливаем обновление с GitHub…');
  try{
   if(source){source.onerror=null;source.close();source=null;}
   const r=await api('update-apply',{method:'POST',data:{}});
   updatePending=null;
   sessionStorage.removeItem('creoToken');
   if(lbl)lbl.textContent='Обновлено!';
   status('Обновление успешно установлено ('+plural(r.filesUpdated||0,'файл','файла','файлов')+'). Перезагружаем студию…');
   setTimeout(()=>window.location.reload(),600);
  }catch(e){
   events();
   btn.disabled=false;
   if(lbl)lbl.textContent=updatePending?'Установить обновление':'Проверить обновления';
   throw e;
  }
 }
 if($('cm-update-btn'))on('cm-update-btn','click',async()=>{
  clearTimeout(updateResetTimer);
  if(updatePending)return installUpdate();
  const btn=$('cm-update-btn'),lbl=$('cm-update-label');
  btn.disabled=true;if(lbl)lbl.textContent='Проверяем…';
  status('Проверяем наличие обновлений на GitHub…');
  try{
   const res=await api('update-check');
   btn.disabled=false;
   if(res.available){
    updatePending=res;
    btn.classList.remove('quiet');btn.classList.add('primary');
    if(lbl)lbl.textContent='Установить обновление';
    const verInfo=res.remoteVersion&&res.remoteVersion!==res.currentVersion?'v'+res.currentVersion+' → v'+res.remoteVersion:(res.remoteSha?'коммит '+res.remoteSha:'новая сборка');
    const msg='На GitHub доступна новая версия ('+verInfo+(res.message?' · '+res.message:'')+'). Ваши исходники, пресеты и результаты сохранятся. Установить обновление сейчас?';
    status('Доступно обновление на GitHub ('+verInfo+').');
    if(await askConfirm('Доступно обновление CreoMaker',msg,'Установить обновление'))await installUpdate();
   }else{
    updatePending=null;
    btn.classList.remove('primary');btn.classList.add('quiet');
    if(lbl)lbl.textContent='Актуальная версия';
    status('У вас установлена актуальная версия CreoMaker (v'+(res.currentVersion||'1.1.0')+(res.currentSha?' · '+res.currentSha:'')+').');
    updateResetTimer=setTimeout(()=>{if(!updatePending&&lbl)lbl.textContent='Проверить обновления';},4000);
   }
  }catch(e){
   btn.disabled=false;
   if(lbl)lbl.textContent='Проверить обновления';
   throw e;
  }
 });

 window.CreoMaker={open,setVisible,close,refreshLibrary,stopPlayback};
})();

