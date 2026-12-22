'use strict';
/* FFmpeg filter strings of CreoMaker: pure functions, no files and no processes.
   Everything about time and framing comes from the shared montage model (creo-timeline.js), which also drives
   the live preview, so the exported frame matches the one on the stage. */
const crypto = require('node:crypto');
const T = require('../shared/creo-timeline.js');
const P = require('../shared/creo-profiles.js');

const SAMPLE_RATE = 44100;
function num(v, min, max, fallback) {
  const n = Number(v ?? fallback);
  if (!Number.isFinite(n) || n < min || n > max) throw Error(`Значение должно быть от ${min} до ${max}.`);
  return n;
}
const f=n=>Number(n).toFixed(6).replace(/\.?0+$/,'')||'0';
const random=(a,b)=>a+crypto.randomInt(0,1000000)/1000000*(b-a);

/** Validates one source's edit. Bad numbers are errors here (the page never sends them), not silent corrections. */
function editConfig(raw = {}, duration) {
  const start = num(raw.start, 0, Math.max(0, duration - .01), 0), end = num(P.trimEnd(raw.end, duration), 0, duration, duration);
  if (end - start < Math.min(duration, .05) - 1e-9) throw Error('Конец фрагмента должен быть позже начала хотя бы на 0,05 с.');
  const zones = raw.zones || [];
  if (!Array.isArray(zones) || zones.length > 20) throw Error('Не более 20 зон размытия.');
  const segments = raw.segments || [];
  if (!Array.isArray(segments) || segments.length > T.limits.maxPieces) throw Error('Не более ' + T.limits.maxPieces + ' фрагментов в одном ролике.');
  const pieces = (segments.length ? segments : [{ start, end }]).map(piece => {
    const from = num(piece?.start, 0, duration, 0), to = num(P.trimEnd(piece?.end, duration), 0, duration, duration);
    if (to - from < Math.min(duration, .05) - 1e-9) throw Error('Фрагмент ролика короче 0,05 с.');
    return { start: from, end: to, speed: num(piece?.speed, T.limits.minSpeed, T.limits.maxSpeed, 1) };
  });
  const frame = { x: num(raw.frame?.x, 0, 1, .5), y: num(raw.frame?.y, 0, 1, .5), zoom: num(raw.frame?.zoom, 1, T.limits.maxZoom, 1) };
  return {
    start, end, pieces, frame, strength: num(raw.strength, 4, 40, 18), zoneSpace: raw.zoneSpace === 'source' ? 'source' : 'frame',
    zones: zones.map(z => ({ x: num(z.x, 0, 1, 0), y: num(z.y, 0, 1, 0), w: num(z.w, .002, 1, .1), h: num(z.h, .002, 1, .1) })),
    overlays: overlayConfig(raw.overlays)
  };
}

/** Text layers arrive as ready pictures, one per output format, already sized and placed in output pixels. */
function overlayConfig(raw) {
  const result = {};
  for (const [format, list] of Object.entries(raw || {})) {
    if (!P.formats[format]) continue;
    if (!Array.isArray(list) || list.length > T.limits.maxTexts) throw Error('Не более ' + T.limits.maxTexts + ' надписей на ролике.');
    result[format] = list.map(o => {
      if (!/^[a-f0-9]{40}$/.test(o?.image)) throw Error('Неверная картинка надписи.');
      const start = num(o.start, 0, 86400, 0), end = num(o.end, 0, 86400, 86400);
      return { image: o.image, x: Math.round(num(o.x, -8192, 8192, 0)), y: Math.round(num(o.y, -8192, 8192, 0)), start, end };
    });
  }
  return result;
}

/* ---------- Time: pieces of the clip on an exact frame grid ---------- */

/** Frame rate of «Подготовка»: the source's own rate, halved until it fits the limit, so motion stays even
    (60 → 30, 50 → 25, 24 stays 24). Odd and variable rates become 30. */
function outputRate(settings, probe) {
  if (settings.outputFps) return settings.outputFps;
  const cap = settings.quality ? 60 : 30, rate = probe?.frameRate || 30, standard = [24, 25, 30, 50, 60].filter(r => r <= cap);
  for (let r = rate; r > 23; r /= 2) {
    const match = standard.find(s => Math.abs(r - s) / s < .02);
    if (match) return match;
  }
  return rate > 45 ? cap : 30;
}

/** Splits the montage into runs of whole output frames: [{piece, frames}], each at least one frame long. */
const frameRuns = (pieces, fps) => pieces.map((piece, index) => ({ piece, index, frames: Math.max(1, Math.round(T.lengthOf(piece) * fps)) }));

/** Cuts the runs into `count` chunks of nearly equal length for parallel encoding. The last chunk is never shorter
    than `lastMin` frames, so the closing fade always fits into one chunk. */
function chunkRuns(runs, count, lastMin = 1) {
  const total = runs.reduce((sum, r) => sum + r.frames, 0), n = Math.max(1, Math.min(count, Math.floor(total / Math.max(1, lastMin))));
  const borders = Array.from({ length: n }, (_, i) => Math.round(total * (i + 1) / n)), chunks = [];
  if (n > 1 && total - borders[n - 2] < lastMin) borders[n - 2] = total - lastMin;
  let start = 0;
  for (const end of borders) {
    const parts = [];
    let at = 0;
    for (const run of runs) {
      const from = Math.max(start, at), to = Math.min(end, at + run.frames);
      if (to > from) parts.push({ piece: run.piece, index: run.index, from: from - at, frames: to - from });
      at += run.frames;
    }
    if (parts.length) chunks.push({ start, frames: end - start, parts });
    start = end;
  }
  return chunks;
}

/** Input options and filters that decode `frames` output frames of a piece, starting `from` frames into it.
    Decoding starts a little earlier and the extra frames are dropped, so a chunk border shows exactly the frame an
    uncut encode would show there, also for 24 → 30 fps, slow motion and phone clips with a variable rate.
    The quarter-frame offset keeps a frame that lies exactly on the grid from being rounded to its neighbour. */
function pieceVideo({ piece, from, frames, fps, probe }) {
  const source = 1 / (probe.frameRate || 30), step = piece.speed / fps, want = piece.start + from * step;
  const lead = want > 1e-6 ? Math.ceil(source / step) + 1 : 0, first = want - lead * step - source / 4, seek = Math.max(0, first), late = seek - first;
  const read = (lead + frames) * step + 2 * source + .1, clock = `PTS${late > 0 ? `+${f(late)}/TB` : ''}`;
  return {
    input: [...(seek > 0 ? ['-ss', f(seek)] : []), '-t', f(read)],
    filter: (piece.speed !== 1 ? `setpts=(${clock})/${f(piece.speed)},` : late > 0 ? `setpts=${clock},` : '')
      + `fps=${fps}:start_time=0,tpad=stop=-1:stop_mode=clone,trim=start_frame=${lead}:end_frame=${lead + frames},setpts=PTS-STARTPTS`
  };
}

/** One change of tempo. atempo swallows half of its first window (1024 samples), so without the extra silence
    before it the sound would run 23 ms ahead of the picture, and 70 ms after three changes. The rest of the silence
    only covers the start of the filter and is cut off again. */
const tempoStep = speed => `adelay=5120S:all=1,atempo=${f(speed)},atrim=start_sample=${Math.round(4096 / speed)},asetpts=PTS-STARTPTS`;
/** atempo accepts 0.5…2 without skipping sound, larger changes are chained. */
function tempo(speed) {
  const steps = [];
  let left = speed;
  while (left > 2 + 1e-9) { steps.push(2); left /= 2; }
  while (left < .5 - 1e-9) { steps.push(.5); left /= .5; }
  if (Math.abs(left - 1) > 1e-9) steps.push(left);
  return steps.map(tempoStep);
}

/** Sound of one piece, exactly `seconds` long. Several pieces get 4 ms edges, so the joins do not click. */
function pieceAudio({ piece, seconds, soft = false }) {
  const chain = [`aresample=${SAMPLE_RATE}:async=1:first_pts=0`, 'aformat=sample_fmts=fltp:channel_layouts=stereo', ...tempo(piece.speed), 'apad', `atrim=end_sample=${Math.round(seconds * SAMPLE_RATE)}`, 'asetpts=PTS-STARTPTS'];
  if (soft && seconds > .05) chain.push('afade=t=in:d=0.004', `afade=t=out:st=${f(seconds - .004)}:d=0.004`);
  return { input: [...(piece.start > 0 ? ['-ss', f(piece.start)] : []), '-t', f(piece.end - piece.start)], filter: chain.join(',') };
}

/* ---------- Picture: colours and framing ---------- */

/** What has to happen to the source colours before they are standard HD video (BT.709, limited range). */
function colourPlan(probe) {
  const matrix = { bt709: 'bt709', smpte170m: 'bt601', bt470bg: 'bt601', bt2020nc: 'bt2020', bt2020c: 'bt2020' }[probe.colorSpace]
    || (Math.min(probe.width, probe.height) >= 700 ? 'bt709' : 'bt601');
  return { matrix, full: probe.colorRange === 'pc' || /^yuvj/.test(probe.pixelFormat || ''), hdr: probe.colorTransfer === 'smpte2084' ? 'pq' : probe.colorTransfer === 'arib-std-b67' ? 'hlg' : '' };
}
/** Extra options of the first scale filter; empty for ordinary HD video. */
const scaleColours = plan => plan.matrix === 'bt709' && !plan.full ? '' : `:in_color_matrix=${plan.matrix}:out_color_matrix=bt709:in_range=${plan.full ? 'full' : 'limited'}:out_range=limited`;
/** Phone HDR to ordinary video. Without it iPhone clips come out grey and flat. */
const toneMap = kind => `zscale=tin=${kind === 'pq' ? 'smpte2084' : 'arib-std-b67'}:pin=2020:min=2020_ncl:rin=limited:t=linear:npl=203,format=gbrpf32le,zscale=p=709,tonemap=tonemap=mobius:param=0.7:desat=0,zscale=t=709:m=709:r=limited,format=yuv420p`;
/** All parts of one file carry the same colour tags; players otherwise change colours at the joins. */
const finish = 'format=yuv420p,setsar=1,setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709';

const evenRound = n => Math.round(n / 2) * 2;
/** The visible part of the picture as a crop of the source and a place in the output, both on even pixels. */
function visible(rect, [w, h], [sw, sh]) {
  const x1 = Math.max(0, rect.x), y1 = Math.max(0, rect.y), x2 = Math.min(w, rect.x + rect.w), y2 = Math.min(h, rect.y + rect.h);
  const kx = sw / rect.w, ky = sh / rect.h, fit = (size, max) => Math.max(2, Math.min(max - max % 2, evenRound(size)));
  const cw = fit((x2 - x1) * kx, sw), ch = fit((y2 - y1) * ky, sh);
  const within = (v, max) => Math.min(Math.max(evenRound(v), 0), max);
  let ow = fit(x2 - x1, w), oh = fit(y2 - y1, h);
  if (w - ow <= 2) ow = w;
  if (h - oh <= 2) oh = h;
  return {
    crop: cw >= sw - 1 && ch >= sh - 1 ? '' : `crop=${cw}:${ch}:${within((x1 - rect.x) * kx, sw - cw)}:${within((y1 - rect.y) * ky, sh - ch)}`,
    size: [cw, ch], x: within(x1, w - ow), y: within(y1, h - oh), w: ow, h: oh
  };
}

/** Filters for one output format, from label [from] to label [to]: framing, colour, blur zones, texts, fade. */
function formatGraph({ from, to, id, settings, probe, edit, size, seed = {}, overlays = [], fade = null, preview = false }) {
  const [w, h] = size, source = [probe.displayWidth || probe.width, probe.displayHeight || probe.height], graph = [];
  const pixels = [probe.frameWidth || source[0], probe.frameHeight || source[1]]; // differ from `source` when pixels are not square
  const colours = colourPlan(probe), options = colours.hdr && settings.toneMap ? '' : scaleColours(colours);
  const rect = T.placement({ scale: settings.scale, source, out: size, frame: edit.frame, crop: settings.signalChange ? settings.signalCrop : 0 });
  const cut = visible(rect, size, pixels), chain = [];
  const resize = (part, target) => {
    if (part.crop) chain.push(part.crop);
    if (options || part.size[0] !== target[0] || part.size[1] !== target[1]) chain.push(`scale=${target[0]}:${target[1]}${options}`);
  };
  let label = from;
  const step = (filters, next) => { graph.push(`[${label}]${filters}[${next}]`); label = next; };
  if (settings.scale === 'blur' && (cut.w < w || cut.h < h)) {
    // Background: the same picture over the whole frame, blurred at a twelfth of the size (cheap and smooth).
    const small = [Math.max(16, evenRound(w / 12)), Math.max(16, evenRound(h / 12))];
    const back = visible(T.placement({ scale: 'crop', source, out: size }), size, pixels);
    resize(cut, [cut.w, cut.h]);
    graph.push(`[${from}]split=2[${id}b][${id}f]`,
      `[${id}b]${back.crop ? back.crop + ',' : ''}scale=${small[0]}:${small[1]}${options},gblur=sigma=${f(Math.min(...small) / 22)}:steps=2,eq=brightness=-0.06:saturation=1.1,scale=${w}:${h},setsar=1[${id}back]`,
      `[${id}f]${[...chain, 'setsar=1'].join(',')}[${id}front]`, `[${id}back][${id}front]overlay=${cut.x}:${cut.y}[${id}frame]`);
    chain.length = 0;
    label = id + 'frame';
  } else {
    resize(cut, [cut.w, cut.h]);
    if (cut.w < w || cut.h < h) chain.push(`pad=${w}:${h}:${cut.x}:${cut.y}:color=black`);
  }
  if (seed.noise) chain.push(`noise=alls=2:all_seed=${seed.noise}`);
  if (seed.saturation) chain.push(`hue=s=${f(seed.saturation)}:h=${f(seed.hue)}`, `eq=contrast=${f(seed.contrast)}`);
  if (chain.length) step(chain.join(','), id + 'c');
  for (const [i, zone] of T.zoneRects(edit, rect, size).entries()) {
    const zx = Math.min(w - 2, Math.floor(zone.x)), zy = Math.min(h - 2, Math.floor(zone.y)), zw = Math.max(2, Math.min(w - zx, Math.floor(zone.w))), zh = Math.max(2, Math.min(h - zy, Math.floor(zone.h)));
    graph.push(`[${label}]split[${id}z${i}a][${id}z${i}b]`, `[${id}z${i}b]crop=${zw}:${zh}:${zx}:${zy},gblur=sigma=${f(T.blurSigma(edit.strength, size))}[${id}z${i}c]`, `[${id}z${i}a][${id}z${i}c]overlay=${zx}:${zy}[${id}z${i}]`);
    label = `${id}z${i}`;
  }
  for (const [i, o] of overlays.entries()) {
    graph.push(`[${label}][${o.input}]overlay=${o.x}:${o.y}:enable='gte(t,${f(Math.max(0, o.start))})*lt(t,${f(Math.max(0, o.end))})'[${id}t${i}]`);
    label = `${id}t${i}`;
  }
  step([...(fade ? [`fade=t=out:start_frame=${fade.start}:nb_frames=${fade.frames}`] : []), ...(preview ? [preview] : [finish])].join(','), to);
  return graph;
}

/** Small random colour shift of «Подготовка», one set per output file. Only with «Изменять картинку и звук». */
function colourSeed(settings) {
  const seed = {};
  if (settings.noise) seed.noise = crypto.randomInt(1, 99999);
  if (settings.signalChange) Object.assign(seed, { saturation: random(1, 1.05), hue: random(-1.5, 1.5), contrast: random(1.01, 1.05) });
  return seed;
}

/* ---------- «Варианты» ---------- */
function uniqueFilter(s,image,seed) {
  let cursor=0;const rand=(a,b)=>seed? a+seed[(cursor++)%seed.length]*(b-a):random(a,b);const parts=[];
  if(s.uniqueNoise)parts.push(`noise=alls=${s.uniqueNoise}:all_seed=${Math.floor(rand(1,99999))}`);
  if(s.hue||s.saturation!==1)parts.push(`hue=s=${f(s.saturation)}:h=${f(rand(-s.hue,s.hue))}`);
  if(s.contrast!==1||s.brightness)parts.push(`eq=contrast=${f(s.contrast)}:brightness=${f(s.brightness)}`);
  if(s.flip&&rand(0,1)>.5)parts.push('hflip');
  if(s.blur){const b=rand(-s.blur,s.blur);if(b>.1)parts.push(`gblur=sigma=${f(b)}`);else if(b<-.1)parts.push(`unsharp=3:3:${f(-b)}`);}
  let zoom=1+s.zoom/100;
  if(s.rotate){const r=rand(-s.rotate,s.rotate);parts.push(`rotate=a=${f(r)}*PI/180:ow=iw:oh=ih:c=black`);zoom+=Math.abs(r)*.025;}
  if(zoom>1.001){const z=rand(1,zoom);parts.push(`scale=trunc(iw*${f(z)}/2)*2:trunc(ih*${f(z)}/2)*2,crop=trunc(iw/${f(z)}/2)*2:trunc(ih/${f(z)}/2)*2`);}
  if(s.gamma!==1&&s.gamma!=null)parts.push('eq=gamma='+f(s.gamma));
  if(s.tone==='warm')parts.push('colorbalance=rs=.06:bs=-.04');
  if(s.tone==='cool')parts.push('colorbalance=rs=-.04:bs=.06');
  if(s.tone==='mono')parts.push('hue=s=0');
  if(s.colorShift)parts.push('rgbashift=rh='+s.colorShift+':bh=-'+s.colorShift+':edge=smear');
  if(s.pixelation>1)parts.push("scale='max(1,trunc(iw/"+s.pixelation+"))':'max(1,trunc(ih/"+s.pixelation+"))':flags=neighbor",'scale=iw*'+s.pixelation+':ih*'+s.pixelation+':flags=neighbor');
  if(s.vignette)parts.push('vignette=angle='+f(s.vignette/100)+'*PI/4');
  const speed=!image&&s.speed?rand(1-s.speed/100,1+s.speed/100):1;
  if(speed!==1)parts.push(`setpts=${f(1/speed)}*(PTS-STARTPTS)`);
  if(!image&&s.outputFps)parts.push('fps='+s.outputFps);
  if(!image)parts.push('scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1');
  const pitch=s.pitch?rand(1-s.pitch/100,1+s.pitch/100):1;
  const audio=['aresample=44100',...tempo(speed),`asetrate=44100*${f(pitch)}`,'aresample=44100',...tempo(1/pitch)].join(',');
  return {video:parts.join(',')||'null',audio,speed};
}

function processingSettings(settings, probe) {
  const active = !probe.image && settings.signalChange && (settings.mode === 'unique' || settings.tailmix);
  const automaticFps = Math.abs(probe.frameRate - 30) < .1 ? 25 : 30;
  return { ...settings, signalChange: active, outputFps: settings.outputFps || (active ? automaticFps : 0) };
}

function compositionFilter(settings, width, height) {
  if (!settings.signalChange || !settings.signalCrop) return 'null';
  const ratio = 1 - settings.signalCrop * 2 / 100;
  return `crop=trunc(iw*${f(ratio)}/2)*2:trunc(ih*${f(ratio)}/2)*2,scale=${width}:${height},setsar=1`;
}

/* Gain for the source video's own sound (100% = unchanged). Applied only to the main clip, never to intros or tails. */
function videoGain(settings) {
  const v = Number(settings.videoVolume ?? 100);
  return v === 100 ? '' : `,volume=${f(v / 100)}`;
}

/* Music loudness: when enabled every track is first brought to one EBU R128 level (-14 LUFS, the usual
   streaming target), so quiet and loud tracks sound alike; the per-track volume is then applied on top. */
const musicLoudnorm = 'loudnorm=I=-14:TP=-1:LRA=11,aresample=44100';
function musicFilter(settings, duration, volume, delay = 0, fadeOut = 0) {
  return `aresample=44100,aformat=channel_layouts=stereo,atrim=duration=${f(duration)},asetpts=PTS-STARTPTS`
    + (settings.musicNormalize ? ',' + musicLoudnorm + ',aformat=channel_layouts=stereo' : '')
    + `,volume=${f(volume)}` + (fadeOut > 0 ? `,afade=t=out:st=${f(Math.max(0, duration - fadeOut))}:d=${f(fadeOut)}` : '')
    + (delay ? `,adelay=${delay}|${delay}` : '');
}

/* "No music on tails": overlays stop where the tails begin, so the tails keep only their own sound.
   Returns how long the main music plays and how it fades out (with the clip's own fade). */
function musicSpan(settings, duration, tailSeconds, fade) {
  const quietTail = Boolean(settings.tailNoMusic && tailSeconds > 0);
  return quietTail ? { duration, fadeOut: fade || 0, tailMusic: false } : { duration: duration + tailSeconds, fadeOut: 0, tailMusic: true };
}

function audioSignalFilter(settings) {
  if (!settings.signalChange) return 'anull';
  const ratio = 1 + settings.signalPitch / 100;
  return [`asetrate=44100*${f(ratio)}`, 'aresample=44100', ...tempo(1 / ratio), `volume=${f(settings.signalLevel / 100)}`].join(',');
}

function variantFilter(settings, probe, seed) {
  const filter = uniqueFilter(settings, probe.image, seed);
  if (!probe.image) {
    const w = Math.max(2, probe.displayWidth - probe.displayWidth % 2), h = Math.max(2, probe.displayHeight - probe.displayHeight % 2);
    filter.coreAudio = filter.audio;
    if (probe.frameWidth && (probe.frameWidth !== probe.displayWidth || probe.frameHeight !== probe.displayHeight)) filter.video = `scale=${w}:${h},setsar=1,` + filter.video;
    filter.video += ',' + compositionFilter(settings, w, h);
    filter.audio += ',' + audioSignalFilter(settings);
  }
  return filter;
}

module.exports = {
  SAMPLE_RATE, num, f, random, editConfig, outputRate, frameRuns, chunkRuns, pieceVideo, pieceAudio, tempo, colourPlan, scaleColours, toneMap, finish,
  visible, formatGraph, colourSeed, uniqueFilter, processingSettings, compositionFilter, videoGain, musicFilter, musicSpan, audioSignalFilter, variantFilter
};
