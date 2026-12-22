'use strict';
/* Export of «Подготовка» and «Варианты».

   How «Подготовка» stays fast without a video engine of its own:
     - the source is decoded once, every chosen format is made from the same frames;
     - the main clip is cut into chunks that are encoded side by side, so all CPU cores have work;
     - intros and tails are encoded once per format and kept in a cache on disk, also between exports;
     - unchanged chunks come from the same cache, so exporting again with other music takes seconds;
     - the sound is mixed once per file while the picture is still being encoded;
     - the finished pieces are joined without re-encoding.
   Every part has a whole number of frames, therefore picture and sound stay together after any number of joins. */
const fs = require('node:fs/promises');
const { statSync } = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const T = require('../shared/creo-timeline.js');
const P = require('../shared/creo-profiles.js');
const F = require('./creo-filters.cjs');
const { withDecode, isUpload } = require('./creo-encoders.cjs');
const Verification = require('./creo-verification.cjs');

const STOPPED = 'Обработка остановлена.';
const { f, SAMPLE_RATE } = F;

/** Runs tasks side by side, at most `size` at a time, in the order they were added. */
class Pool {
  constructor(size) { this.free = Math.max(1, size); this.waiting = []; this.running = new Set(); }
  async run(task, signal) {
    if (this.free > 0) this.free--;
    else await new Promise(resolve => this.waiting.push(resolve));
    let finished;
    const busy = new Promise(resolve => { finished = resolve; });
    this.running.add(busy);
    try {
      if (signal?.aborted) throw Error(STOPPED);
      return await task();
    } finally {
      this.running.delete(busy);
      finished();
      const next = this.waiting.shift();
      if (next) next(); else this.free++;
    }
  }
  /** Resolves when nothing runs any more, so temporary files can be removed safely. */
  async idle() { while (this.running.size) await Promise.all([...this.running]); }
}

/** How many encodes run at once and how many threads each of them gets.
    x264 alone cannot keep a many-core CPU busy, because decoding and filters wait for each other. Two GPU sessions
    per format stay within the limits of consumer cards. A limit set by the user is shared between the encodes. */
function encodeSlots({ cores = 1, gpu = false, formats = 1, limit = 0 } = {}) {
  const wanted = gpu ? (formats > 2 ? 1 : 2) : cores >= 16 ? 4 : cores >= 8 ? 3 : cores >= 4 ? 2 : 1;
  const parallel = limit ? Math.max(1, Math.min(wanted, limit)) : wanted;
  return { parallel, threads: limit ? Math.max(1, Math.floor(limit / parallel)) : Math.max(2, Math.ceil(cores * 1.5 / parallel)) };
}

/** Chunks for one clip: enough to fill every slot about twice over the whole job, never shorter than 5 seconds. */
function chunkCount(seconds, totalSeconds, parallel, shortest = 5) {
  if (parallel < 2) return 1;
  return Math.max(1, Math.round(seconds / Math.max(shortest, totalSeconds / (parallel * 2))));
}

/** Encoded parts that may be used again: intros, tails and unchanged chunks. The oldest files leave first. */
class PartCache {
  constructor(dir, limit = 2 * 1024 ** 3) { this.dir = dir; this.limit = limit; }
  key(...parts) { return crypto.createHash('sha1').update(JSON.stringify(parts)).digest('hex'); }
  async find(key) {
    if (!this.dir) return null;
    const file = path.join(this.dir, key + '.mp4');
    try {
      if (!(await fs.stat(file)).size) return null;
      const now = new Date();
      await fs.utimes(file, now, now).catch(() => {});
      return file;
    } catch { return null; }
  }
  async keep(part, key) {
    const file = path.join(this.dir, key + '.mp4');
    await fs.rename(part, file);
    return file;
  }
  async prune() {
    if (!this.dir) return;
    try {
      const names = await fs.readdir(this.dir), files = [];
      for (const name of names) {
        const file = path.join(this.dir, name), stat = await fs.stat(file).catch(() => null);
        if (stat?.isFile()) files.push({ file, size: stat.size, time: stat.mtimeMs });
      }
      files.sort((a, b) => b.time - a.time);
      let size = 0;
      const old = Date.now() - 30 * 86400000;
      for (const entry of files) {
        size += entry.size;
        if (size > this.limit || entry.time < old) await fs.rm(entry.file, { force: true }).catch(() => {});
      }
    } catch {}
  }
}

const fileIdentity = file => { try { const s = statSync(file); return [file, s.size, Math.round(s.mtimeMs)]; } catch { return [file]; } };
const encoderNames = { h264_videotoolbox: 'Apple VideoToolbox', h264_nvenc: 'NVIDIA NVENC', h264_amf: 'AMD AMF', h264_qsv: 'Intel QSV', h264_vaapi: 'VAAPI', libx264: 'процессор', libx265: 'процессор, H.265' };
const isGpu = encoder => !encoder.startsWith('lib');

/** Shared by both modes: progress over many parallel tasks, encoder fallback, one broken file does not stop the rest. */
class Job {
  constructor(engine, { settings, encoders, total, sources, signal, onUpdate }) {
    Object.assign(this, { engine, settings, encoders, total, sources, signal, onUpdate, outputs: [], failed: [], done: 0, tasks: [], active: new Map(), encoderIndex: 0 });
  }
  /** Reserves a share of the progress bar; call the result with 0…1. */
  share(units) {
    const task = { units: Math.max(0, units), value: 0 };
    this.tasks.push(task);
    return value => { task.value = Math.min(1, Math.max(0, value)); this.update(); };
  }
  get progress() {
    let all = 0, ready = 0;
    for (const t of this.tasks) { all += t.units; ready += t.units * t.value; }
    return all ? Math.min(1, ready / all) : 0;
  }
  update(label) {
    if (label) this.label = label;
    this.onUpdate({ label: this.label || 'Подготовка к экспорту', progress: this.progress, done: this.done, total: this.total, outputs: [...this.outputs], active: [...this.active.values()] });
  }
  status() {
    const names = [...this.active.values()];
    this.update(names.length ? 'Экспорт · ' + names.slice(0, 2).join(', ') + (names.length > 2 ? ' и ещё ' + (names.length - 2) : '') : undefined);
  }
  /** Runs `work(encoder)`; if the encoder fails, everything made for this file is done again on the next one. The batch
      switches over only when that retry works, so one broken source does not move the other files off the GPU. */
  async withEncoder(name, work) {
    for (let index = this.encoderIndex; ; index++) {
      const attempt = new AbortController(), stop = () => attempt.abort();
      this.signal?.addEventListener('abort', stop, { once: true });
      try {
        const result = await work(this.encoders[index], attempt.signal);
        if (index > this.encoderIndex) this.encoderIndex = index;
        return result;
      } catch (error) {
        attempt.abort();
        if (this.signal?.aborted || index >= this.encoders.length - 1) throw error;
        this.update('Повтор «' + name + '» · ' + (encoderNames[this.encoders[index + 1]] || this.encoders[index + 1]));
      } finally { this.signal?.removeEventListener('abort', stop); }
    }
  }
  /** Works through `count` items with `workers` at a time. */
  async each(count, workers, work, describe) {
    let next = 0;
    const lane = async () => {
      while (next < count) {
        if (this.signal?.aborted) throw Error(STOPPED);
        const index = next++;
        this.active.set(index, describe(index));
        this.status();
        try { await work(index); }
        catch (error) {
          if (this.signal?.aborted) throw error;
          this.failed.push({ name: describe(index), error: shortError(error), cause: error });
        } finally { this.active.delete(index); }
        this.status();
      }
    };
    const lanes = await Promise.allSettled(Array.from({ length: Math.min(count, workers) }, lane));
    const stopped = lanes.find(r => r.status === 'rejected');
    if (stopped) throw stopped.reason;
  }
  finish() {
    if (!this.failed.length) return this.outputs;
    if (this.sources === 1 && this.failed.length === 1) throw this.failed[0].cause;
    throw Error('Не удалось обработать ' + this.failed.length + ' из ' + this.sources + ': ' + this.failed.slice(0, 3).map(x => '«' + x.name + '» (' + x.error + ')').join('; ')
      + (this.failed.length > 3 ? ' и ещё ' + (this.failed.length - 3) : '') + '. Остальные файлы сохранены.');
  }
}

/** Last meaningful FFmpeg line without the «[mov,mp4 @ 0x…]» prefix, for a one-line reason in the job error. */
function shortError(error) {
  const lines = String(error?.message || error || '').replace(/^FFmpeg: /, '').split(/\r?\n/).map(l => l.replace(/^\[[^\]]*@ 0x[\da-f]+\]\s*/i, '').trim()).filter(Boolean);
  return (lines.at(-1) || 'ошибка').slice(0, 200);
}

/** Saved file with its facts, plus the measured comparison with the source where one was asked for. */
async function publish(job, { part, output, name, input, target, order, verify }) {
  await fs.rename(part, output);
  const probe = await job.engine.probe(output, job.signal);
  const entry = { name, input: input.id, target: String(target), size: (await fs.stat(output)).size, duration: probe.image ? null : probe.duration, width: probe.width, height: probe.height };
  Object.defineProperty(entry, 'order', { value: order });
  job.outputs.push(entry);
  job.outputs.sort((a, b) => a.order - b.order);
  if (verify) {
    entry.verification = { status: 'pending' };
    job.update('Проверка изменений · ' + name);
    try { entry.verification = await verify(output); }
    catch (error) {
      entry.verification = { status: 'unavailable', warnings: 1, error: error.message };
      job.update('Файл сохранён · проверка не завершена');
      if (job.signal?.aborted) throw error;
    }
  }
  job.done++;
  job.update((entry.verification?.warnings ? 'Сохранено с замечаниями · ' : 'Готово · ') + name);
  return entry;
}

const withEditedOverlays = (edit, resolveOverlay) => {
  const overlays = {};
  for (const [format, list] of Object.entries(edit.overlays || {})) overlays[format] = list.map(o => ({ ...o, path: resolveOverlay(o.image) }));
  return { ...edit, overlays };
};

/* =============== «Подготовка» =============== */
async function renderClean(engine, request) {
  const { settings: s, inputs, tails, intros, music, tailMusic, edits, outDir, work, encoders, signal, reportDir, onUpdate, resolveOverlay } = request;
  const profile = P.compression[s.compression], gpu = isGpu(encoders[0]);
  const slots = encodeSlots({ cores: engine.cores, gpu, formats: s.formats.length, limit: s.threads });
  const job = new Job(engine, { settings: s, encoders, total: inputs.length * s.formats.length, sources: inputs.length, signal, onUpdate });
  const heavy = new Pool(slots.parallel), light = new Pool(s.threads === 1 ? 1 : 2), probing = new Pool(6);
  const cache = new PartCache(engine.cacheDir);
  if (cache.dir) await fs.mkdir(cache.dir, { recursive: true });
  const tools = fileIdentity(engine.ffmpeg);
  job.update('Кодирует ' + (encoderNames[encoders[0]] || encoders[0]) + (profile?.encoder ? ' · ' + profile.label.split(' · ')[0] : ''));

  const toneMap = await engine.supports('zscale') && await engine.supports('tonemap');
  const probeAll = list => Promise.all(list.map(item => probing.run(() => engine.probe(item.path, signal), signal)));
  const layer = async (list, message) => (await probeAll(list)).map((probe, i) => {
    if (!probe.width || probe.image) throw Error(message);
    return { ...list[i], probe, duration: Math.min(probe.videoDuration || probe.duration, probe.duration) || probe.duration };
  });
  const introMedia = await layer(intros, 'Начальная вставка должна быть видео.'), tailMedia = await layer(tails, 'Хвост должен быть видео.');
  const sizes = Object.fromEntries(s.formats.map(format => [format, T.frameSize(format, s.resolution)]));

  /* ---------- Plan: exact frame counts for everything before the first encode ---------- */
  const probes = await Promise.all(inputs.map(input => probing.run(() => engine.probe(input.path, signal).catch(error => ({ error })), signal)));
  if (signal?.aborted) throw Error(STOPPED);
  const files = inputs.map((input, index) => {
    const probe = probes[index];
    try {
      if (probe.error) throw probe.error;
      if (!probe.width) throw Error('Нужен файл видео или изображения.');
      const settings = { ...s, toneMap, signalChange: s.signalChange && s.tailmix };
      const edit = withEditedOverlays(F.editConfig(edits?.[input.id], probe.duration), resolveOverlay), fps = F.outputRate(s, probe);
      const runs = F.frameRuns(edit.pieces, fps), frames = runs.reduce((n, r) => n + r.frames, 0);
      const count = clips => clips.map(c => ({ ...c, frames: Math.round(c.length * fps) }));
      const introList = count(T.introClips(introMedia, s.introSeconds, fps)), tailList = s.tailmix ? count(T.tailClips(tailMedia, s.tailSeconds, fps)) : [];
      const sum = clips => clips.reduce((n, c) => n + c.frames, 0);
      const fade = tailList.length ? Math.round(T.fadeLength(s.fade, frames / fps) * fps) : 0;
      return { index, input, probe, settings, edit, fps, runs, frames, intros: introList, tails: tailList, introFrames: sum(introList), tailFrames: sum(tailList), fade, seeds: Object.fromEntries(s.formats.map(x => [x, F.colourSeed(settings)])) };
    } catch (error) { return { index, input, error }; }
  });
  const totalSeconds = files.reduce((n, file) => n + (file.error ? 0 : file.frames / file.fps), 0);
  const reusable = totalSeconds * s.formats.length <= 900; // long batches would only push useful parts out of the cache
  for (const file of files) {
    if (file.error) continue;
    const seconds = file.frames / file.fps;
    file.chunks = F.chunkRuns(file.runs, chunkCount(seconds, totalSeconds, slots.parallel, engine.shortestChunk), Math.max(file.fade, file.fps));
    for (const chunk of file.chunks) chunk.report = job.share(chunk.frames / file.fps * s.formats.length);
    file.report = job.share(seconds * .04 + .2);
  }

  /* ---------- Encoding ---------- */
  const videoArgs = encoder => {
    const args = engine.codec({ ...s, encoder }), audio = args.indexOf('-c:a');
    // Without B-frames every part starts and ends exactly on its frames, so parts join and cut cleanly.
    return [...args.slice(0, audio < 0 ? undefined : audio), ...(profile?.args ? [] : ['-bf', '0'])];
  };
  /** One FFmpeg run that decodes `parts` once and writes one file per target: [{file, lines, label}]. */
  const encode = async ({ inputsOf, source, targets, encoder, frames, fps, report, abort }) => {
    const build = way => {
      const args = ['-y'], decode = isUpload(way) ? [] : way;
      for (const input of inputsOf) args.push(...(input.picture ? [] : [...decode, '-threads', String(slots.threads)]), ...(input.options || []), '-i', input.path);
      args.push('-filter_complex', [...source, ...targets.flatMap(t => t.lines)].join(';'));
      for (const [i, t] of targets.entries()) args.push('-map', `[${t.label}]`, '-an', '-map_metadata', '-1', ...videoArgs(encoder), ...(i < targets.length - 1 ? ['-threads', String(slots.threads)] : []), t.file);
      return isUpload(way) ? withDecode(args, way) : args;
    };
    return engine.tryWays(engine.decodeWays(encoder), build, { signal: abort, threads: slots.threads, duration: frames / fps, progress: report });
  };
  const tempFile = key => path.join(cache.dir || work, key.slice(0, 24) + '-' + crypto.randomUUID().slice(0, 8) + '.part.mp4');

  /** Intro or tail clip in one format: encoded once, then shared by every file of this and of later jobs. */
  const layerParts = new Map(), layerFiles = new Set();
  const layerPart = (kind, media, frames, format, fps, encoder, settings) => {
    const size = sizes[format], edit = { frame: { x: .5, y: .5, zoom: 1 }, zones: [], strength: 18 };
    const look = { scale: kind === 'tail' ? 'crop' : s.scale, signalChange: settings.signalChange, signalCrop: s.signalCrop, toneMap };
    const video = F.pieceVideo({ piece: { start: 0, end: media.duration, speed: 1 }, from: 0, frames, fps, probe: media.probe });
    const { source, probe } = decodeStage([{ video, probe: media.probe }], look, usedScale(media.probe, look, edit.frame, [size]));
    const lines = F.formatGraph({ from: 'src', to: 'v', id: 'a', settings: look, probe, edit, size });
    const key = cache.key('layer', tools, fileIdentity(media.path), video.input, source, lines, videoArgs(encoder));
    if (!layerParts.has(key)) {
      const task = (async () => {
        const known = await cache.find(key);
        if (known) return known;
        return heavy.run(async () => {
          const part = tempFile(key);
          try {
            await encode({ inputsOf: [{ path: media.path, options: video.input }], source, targets: [{ file: part, lines, label: 'v' }], encoder, frames, fps, abort: signal });
            layerFiles.add(part);
            return cache.dir ? await cache.keep(part, key) : part;
          } catch (error) { await fs.rm(part, { force: true }).catch(() => {}); throw error; }
        }, signal);
      })();
      task.catch(() => layerParts.delete(key));
      layerParts.set(key, task);
    }
    return layerParts.get(key);
  };

  /** Largest magnification of the source among the formats: 0.5 means half of its pixels per side are enough. */
  const usedScale = (probe, settings, frame, list) => Math.max(...list.map(out => {
    const source = [probe.displayWidth || probe.width, probe.displayHeight || probe.height], scale = settings.scale === 'blur' ? 'crop' : settings.scale;
    const rect = T.placement({ scale, source, out, frame, crop: settings.signalChange ? settings.signalCrop : 0 });
    return Math.max(rect.w / source[0], rect.h / source[1]);
  }));
  /** Shared start of a graph: the pieces of a chunk joined into [src]; phone HDR is brought to ordinary colours once. */
  function decodeStage(parts, settings, scale) {
    const probe = parts[0].probe, plan = F.colourPlan(probe), graph = [], hdr = plan.hdr && settings.toneMap;
    const joined = hdr ? 'raw' : 'src';
    parts.forEach((p, i) => graph.push(`[${i}:${p.probe.videoIndex}]${p.video.filter}[${parts.length > 1 ? 'p' + i : joined}]`));
    if (parts.length > 1) graph.push(parts.map((_, i) => `[p${i}]`).join('') + `concat=n=${parts.length}:v=1:a=0[${joined}]`);
    if (!hdr) return { source: graph, probe };
    const w = probe.displayWidth || probe.width, h = probe.displayHeight || probe.height, k = Math.min(1, scale);
    const width = Math.round(w * k / 2) * 2, height = Math.round(h * k / 2) * 2, resized = k < 1 && { displayWidth: width, displayHeight: height, frameWidth: width, frameHeight: height };
    graph.push(`[raw]${resized ? `scale=${width}:${height},` : ''}${F.toneMap(plan.hdr)}[src]`);
    return { source: graph, probe: { ...probe, ...resized, colorSpace: 'bt709', colorTransfer: 'bt709', colorRange: 'tv', pixelFormat: 'yuv420p' } };
  }

  const encodeChunk = async (file, chunk, encoder, abort) => {
    const { settings, edit, fps } = file, decoded = chunk.parts.map(part => ({ video: F.pieceVideo({ ...part, fps, probe: file.probe }), probe: file.probe }));
    const { source, probe } = decodeStage(decoded, settings, usedScale(file.probe, settings, edit.frame, s.formats.map(x => sizes[x])));
    const inputsOf = decoded.map(d => ({ path: file.input.path, options: d.video.input })), from = chunk.start / fps, to = (chunk.start + chunk.frames) / fps;
    const last = chunk.start + chunk.frames === file.frames, result = {}, targets = [], stable = reusable && !settings.signalChange && !settings.noise;
    for (const [i, format] of s.formats.entries()) {
      const pictures = (edit.overlays[format] || []).filter(o => o.start < to && o.end > from), used = [];
      for (const o of pictures) { inputsOf.push({ path: o.path, picture: true }); used.push({ ...o, input: `${inputsOf.length - 1}:v`, start: o.start - from, end: o.end - from }); }
      const lines = F.formatGraph({ from: 'in' + i, to: 'v' + i, id: 'k' + i, settings, probe, edit, size: sizes[format], seed: file.seeds[format], overlays: used, fade: last && file.fade ? { start: chunk.frames - file.fade, frames: file.fade } : null });
      const key = stable ? cache.key('chunk', tools, fileIdentity(file.input.path), decoded.map(d => d.video), source, F.formatGraph({ from: 'x', to: 'y', id: 'z', settings, probe, edit, size: sizes[format], overlays: pictures.map(o => ({ ...o, input: o.image })), fade: last ? file.fade : 0 }), videoArgs(encoder)) : null;
      const known = key && await cache.find(key);
      if (known) result[format] = known; else targets.push({ format, key, lines, label: 'v' + i, from: 'in' + i });
    }
    if (targets.length) await heavy.run(async () => {
      for (const t of targets) t.file = t.key && cache.dir ? tempFile(t.key) : path.join(work, `${file.index}-${chunk.start}-${t.format.replace(':', '_')}-${crypto.randomUUID().slice(0, 8)}.mp4`);
      const share = targets.length > 1 ? [`[src]split=${targets.length}${targets.map(t => `[${t.from}]`).join('')}`] : [`[src]null[${targets[0].from}]`];
      try {
        await encode({ inputsOf, source: [...source, ...share], targets, encoder, frames: chunk.frames, fps, report: chunk.report, abort });
        for (const t of targets) result[t.format] = t.key && cache.dir ? await cache.keep(t.file, t.key) : t.file;
      } catch (error) {
        await Promise.all(targets.map(t => fs.rm(t.file, { force: true }).catch(() => {})));
        throw error;
      }
    }, abort);
    chunk.report(1);
    return result;
  };

  /* ---------- Sound ---------- */
  const layerSound = new Map();
  /** All intros, or one full round of tails, as one uncompressed file with exact lengths. */
  const soundOf = (kind, clips, media, fps) => {
    const id = kind + '@' + fps;
    if (!layerSound.has(id)) layerSound.set(id, light.run(async () => {
      const file = path.join(work, kind + '-' + fps + '.wav'), args = ['-y'], graph = [];
      for (const [i, clip] of clips.entries()) {
        const source = media[clip.index], seconds = clip.frames / fps;
        if (source.probe.audio) args.push('-t', f(seconds + .1), '-i', source.path); else args.push('-f', 'lavfi', '-t', f(seconds + .1), '-i', `anullsrc=r=${SAMPLE_RATE}:cl=stereo`);
        const chain = F.pieceAudio({ piece: { start: 0, end: seconds, speed: 1 }, seconds }).filter;
        // A shortened clip ends with a 40 ms fade, so the jump to the next picture does not click.
        graph.push(`[${i}:${source.probe.audio ? source.probe.audioIndex : 'a'}]${chain}${clip.cut && seconds > .08 ? `,afade=t=out:st=${f(seconds - .04)}:d=0.04` : ''}[s${i}]`);
      }
      graph.push(clips.map((_, i) => `[s${i}]`).join('') + `concat=n=${clips.length}:v=0:a=1[a]`);
      await engine.run('ffmpeg', [...args, '-filter_complex', graph.join(';'), '-map', '[a]', '-c:a', 'pcm_s16le', '-ar', String(SAMPLE_RATE), file], { signal });
      return file;
    }, signal));
    return layerSound.get(id);
  };
  const mixSound = async (file, abort) => {
    const { probe, edit, settings, fps } = file, main = file.frames / fps, introSeconds = file.introFrames / fps, tailSeconds = file.tailFrames / fps, total = main + introSeconds + tailSeconds;
    const round = file.tails.slice(0, tailMedia.length).filter((c, i, all) => all.findIndex(x => x.index === c.index) === i);
    const introFile = file.intros.length ? await soundOf('intro', file.intros, introMedia, fps) : null, tailFile = file.tails.length ? await soundOf('tails', round, tailMedia, fps) : null;
    return light.run(async () => {
      const args = ['-y'], graph = [], line = [], tracks = [];
      let n = 0;
      const exact = seconds => `apad,atrim=end_sample=${Math.round(seconds * SAMPLE_RATE)},asetpts=PTS-STARTPTS`;
      if (introFile) { args.push('-i', introFile); graph.push(`[${n++}:a]aformat=sample_fmts=fltp,${exact(introSeconds)}[intro]`); line.push('[intro]'); }
      const soft = file.runs.length > 1;
      for (const [i, run] of file.runs.entries()) {
        const seconds = run.frames / fps, sound = F.pieceAudio({ piece: run.piece, seconds, soft });
        if (probe.audio) { args.push(...sound.input, '-i', file.input.path); graph.push(`[${n++}:${probe.audioIndex}]${sound.filter}[p${i}]`); }
        else graph.push(`anullsrc=r=${SAMPLE_RATE}:cl=stereo,atrim=end_sample=${Math.round(seconds * SAMPLE_RATE)},aformat=sample_fmts=fltp,asetpts=PTS-STARTPTS[p${i}]`);
      }
      const fade = file.fade / fps;
      graph.push((file.runs.length > 1 ? file.runs.map((_, i) => `[p${i}]`).join('') + `concat=n=${file.runs.length}:v=0:a=1` : '[p0]anull') + F.videoGain(settings) + (fade ? `,afade=t=out:st=${f(main - fade)}:d=${f(fade)}` : '') + '[main]');
      line.push('[main]');
      if (tailFile) { args.push('-stream_loop', '-1', '-t', f(tailSeconds + .1), '-i', tailFile); graph.push(`[${n++}:a]aformat=sample_fmts=fltp,${exact(tailSeconds)}[tails]`); line.push('[tails]'); }
      graph.push((line.length > 1 ? line.join('') + `concat=n=${line.length}:v=0:a=1` : '[main]anull') + (settings.signalChange ? ',' + F.audioSignalFilter(settings) : '') + '[base]');
      const span = F.musicSpan(s, main, tailSeconds, fade), delay = Math.round(introSeconds * 1000);
      for (const track of music) { args.push('-stream_loop', '-1', '-t', f(span.duration), '-i', track.path); graph.push(`[${n}:a]${F.musicFilter(s, span.duration, track.volume, delay, span.fadeOut)}[m${n}]`); tracks.push(`[m${n++}]`); }
      if (tailFile && span.tailMusic) for (const track of tailMusic) { args.push('-stream_loop', '-1', '-t', f(tailSeconds), '-i', track.path); graph.push(`[${n}:a]${F.musicFilter(s, tailSeconds, track.volume, Math.round((introSeconds + main) * 1000))}[m${n}]`); tracks.push(`[m${n++}]`); }
      // Several sources together can exceed full scale; the limiter only touches those peaks.
      const limiter = tracks.length || settings.videoVolume > 100 ? ',alimiter=limit=0.97:level=disabled' : '';
      graph.push((tracks.length ? `[base]${tracks.join('')}amix=inputs=${tracks.length + 1}:duration=first:dropout_transition=2:normalize=0` : '[base]anull') + limiter + `,${exact(total)}[mix]`);
      const output = path.join(work, 'sound-' + file.index + '.m4a');
      await engine.run('ffmpeg', [...args, '-filter_complex', graph.join(';'), '-map', '[mix]', '-c:a', 'aac', '-b:a', '192k', '-ar', String(SAMPLE_RATE), output], { signal: abort, duration: total, threads: s.threads });
      return output;
    }, abort);
  };

  /* ---------- Joining ---------- */
  const quote = file => "file '" + file.replace(/\\/g, '/').replace(/'/g, "'\\''") + "'";
  const join = (file, format, parts, sound, part) => light.run(async () => {
    const lines = ['ffconcat version 1.0'];
    for (const p of parts) { lines.push(quote(p.file)); if (p.cut) lines.push('outpoint ' + f(p.cut)); }
    const list = path.join(work, `list-${file.index}-${format.replace(':', '_')}.txt`);
    await fs.writeFile(list, lines.join('\n'));
    await engine.run('ffmpeg', ['-y', '-f', 'concat', '-safe', '0', '-i', list, '-i', sound, '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy', ...engine.metadata(s), '-movflags', '+faststart+use_metadata_tags', part], { signal });
  }, signal);

  const baseline = s.verifyResults && s.signalChange && s.tailmix;
  const renderFile = async file => {
    if (file.error) throw file.error;
    const source = baseline ? light.run(() => Verification.inspect(engine, file.input.path, signal), signal) : null;
    source?.catch(() => {});
    const sound = mixSound(file, signal);
    sound.catch(() => {});
    const parts = await job.withEncoder(file.input.name, async (encoder, abort) => {
      const wait = async list => { const all = await Promise.allSettled(list), bad = all.find(r => r.status === 'rejected'); if (bad) throw bad.reason; return all.map(r => r.value); };
      const layers = (kind, clips, media) => Promise.all(s.formats.map(format => Promise.all(clips.map(async clip => {
        // A tail that repeats is encoded in full once and cut while joining; with B-frames the short copy is encoded.
        const whole = media[clip.index], full = Math.max(1, Math.round(whole.duration * file.fps)), cutLater = kind === 'tail' && !profile?.args && clip.frames < full && file.tails.some(c => c.index === clip.index && c.frames === full);
        return { file: await layerPart(kind, whole, cutLater ? full : clip.frames, format, file.fps, encoder, file.settings), cut: cutLater ? clip.frames / file.fps : 0 };
      }))));
      const [chunks, introParts, tailParts] = await wait([wait(file.chunks.map(chunk => encodeChunk(file, chunk, encoder, abort))), layers('intro', file.intros, introMedia), layers('tail', file.tails, tailMedia)]);
      return s.formats.map((format, i) => [...introParts[i], ...chunks.map(c => ({ file: c[format] })), ...tailParts[i]]);
    });
    const audio = await sound;
    const saved = await Promise.allSettled(s.formats.map(async (format, i) => {
      const name = P.outputName({ index: file.index, name: file.input.name, target: format, mode: 'clean', tag: s.nameTag }), part = path.join(work, `done-${file.index}-${i}.mp4`);
      await join(file, format, parts[i], audio, part);
      await publish(job, {
        part, output: path.join(outDir, name), name, input: file.input, target: format, order: file.index * 100 + i,
        verify: baseline ? async output => Verification.verify(engine, file.input.path, output, {
          reportDir, requireSignals: true, requireAudio: true, keepsRate: !s.outputFps, metadataEnabled: s.metadata,
          mainDuration: (file.introFrames + file.frames) / file.fps, tailSeconds: file.tailFrames / file.fps
        }, await source, signal) : null
      });
      // Chunks are not needed once the file is ready; parts in the cache stay.
      for (const p of parts[i]) if (path.dirname(p.file) === work && !layerFiles.has(p.file)) await fs.rm(p.file, { force: true }).catch(() => {});
    }));
    const bad = saved.find(r => r.status === 'rejected');
    if (bad) throw bad.reason;
    file.report(1);
  };
  try {
    await job.each(files.length, slots.parallel + 1, index => renderFile(files[index]), index => files[index].input.name);
    return job.finish();
  } finally {
    await Promise.all([heavy.idle(), light.idle()]);
    await cache.prune();
  }
}

/* =============== «Варианты» =============== */
async function renderVariants(engine, request) {
  const { settings: s, inputs, music, edits, outDir, work, encoders, signal, reportDir, onUpdate } = request;
  const slots = encodeSlots({ cores: engine.cores, gpu: isGpu(encoders[0]), limit: s.threads });
  const job = new Job(engine, { settings: s, encoders, total: inputs.length * s.copies, sources: inputs.length * s.copies, signal, onUpdate });
  const heavy = new Pool(slots.parallel), light = new Pool(2);
  job.update('Кодирует ' + (encoderNames[encoders[0]] || encoders[0]));
  const plan = [];
  for (const [index, input] of inputs.entries()) {
    const probe = await engine.probe(input.path, signal);
    if (!probe.width) throw Error('Нужен файл видео или изображения.');
    const edit = probe.image ? null : F.editConfig(edits?.[input.id], probe.duration), length = edit ? T.mainLength(edit.pieces) : 0;
    const file = { index, input, probe, edit, length, rendered: F.processingSettings(s, probe) };
    for (let copy = 1; copy <= s.copies; copy++) plan.push({ file, copy, report: job.share(probe.image ? 1 : length) });
  }

  const renderVideo = async ({ file, copy, report }, part, encoder, abort) => {
    const { input, probe, edit, length, rendered } = file, filter = F.variantFilter(rendered, probe), duration = length / filter.speed;
    const args = ['-y'], graph = [], [first] = edit.pieces, simple = edit.pieces.length === 1 && first.speed === 1;
    let n = 0, video, audio;
    if (simple) {
      if (first.start > 0) args.push('-ss', f(first.start));
      if (first.start > 0 || first.end < probe.duration - .001) args.push('-t', f(length));
      args.push('-i', input.path); n = 1;
      video = `[0:${probe.videoIndex}]`; audio = `[0:${probe.audioIndex}]`;
    } else {
      const fps = F.outputRate({ quality: true }, probe), runs = F.frameRuns(edit.pieces, fps);
      for (const [i, run] of runs.entries()) { const p = F.pieceVideo({ piece: run.piece, from: 0, frames: run.frames, fps, probe }); args.push(...p.input, '-i', input.path); graph.push(`[${n++}:${probe.videoIndex}]${p.filter}[v${i}]`); }
      graph.push(runs.map((_, i) => `[v${i}]`).join('') + `concat=n=${runs.length}:v=1:a=0[cut]`); video = '[cut]';
      if (probe.audio) {
        for (const [i, run] of runs.entries()) { const p = F.pieceAudio({ piece: run.piece, seconds: run.frames / fps, soft: true }); args.push(...p.input, '-i', input.path); graph.push(`[${n++}:${probe.audioIndex}]${p.filter}[a${i}]`); }
        graph.push(runs.map((_, i) => `[a${i}]`).join('') + `concat=n=${runs.length}:v=0:a=1[sound]`); audio = '[sound]';
      }
    }
    if (s.textureOpacity) {
      const w = Math.max(2, Math.floor((probe.displayWidth || probe.width) / 2) * 2), h = Math.max(2, Math.floor((probe.displayHeight || probe.height) / 2) * 2);
      args.push('-loop', '1', '-i', engine.texture);
      graph.push(`${video}${filter.video},scale=${w}:${h},format=yuv420p,setsar=1[basev]`, `[${n++}:v]scale=${w}:${h},format=yuv420p,setsar=1[paper]`, `[basev][paper]blend=all_mode=softlight:all_opacity=${f(s.textureOpacity / 100)}:shortest=1[outv]`);
    } else graph.push(`${video}${filter.video}[outv]`);
    const withSound = probe.audio || music.length;
    if (withSound) {
      const exact = `aresample=${SAMPLE_RATE},aformat=channel_layouts=stereo,apad,atrim=duration=${f(duration)},asetpts=PTS-STARTPTS`;
      graph.push(probe.audio ? `${audio}${filter.coreAudio},${exact}${F.videoGain(s)}[basea]` : `anullsrc=r=${SAMPLE_RATE}:cl=stereo,atrim=duration=${f(duration)},asetpts=PTS-STARTPTS[basea]`);
      const tracks = [];
      for (const track of music) { args.push('-stream_loop', '-1', '-t', f(duration), '-i', track.path); graph.push(`[${n}:a]${F.musicFilter(s, duration, track.volume)}[m${n}]`); tracks.push(`[m${n++}]`); }
      graph.push((tracks.length ? `[basea]${tracks.join('')}amix=inputs=${tracks.length + 1}:duration=first:dropout_transition=2:normalize=0` : '[basea]anull') + `,${F.audioSignalFilter(rendered)}[outa]`);
    }
    args.push('-filter_complex', graph.join(';'), '-map', '[outv]', ...(withSound ? ['-map', '[outa]'] : []), ...engine.codec({ ...rendered, encoder, bitrateEnabled: false }), ...(s.metadata ? engine.metadata(s) : []), '-t', f(duration), '-movflags', '+faststart+use_metadata_tags', part);
    await engine.runAccelerated(args, { signal: abort, threads: slots.threads, duration, progress: report });
  };
  const renderImage = async ({ file }, part, ext) => {
    const filter = F.variantFilter(file.rendered, file.probe), args = ['-y', '-i', file.input.path, ...engine.uniqueArgs(file.rendered, file.probe, filter), '-frames:v', '1'];
    if (['.jpg', '.jpeg'].includes(ext)) args.push('-q:v', String(Math.max(1, Math.round(31 - s.jpeg * .3))));
    if (ext === '.webp') args.push('-quality', '90');
    await engine.run('ffmpeg', [...args, ...(s.metadata ? engine.metadata(s) : []), part], { signal, threads: s.threads });
  };
  const baselines = new Map();
  try { await job.each(plan.length, slots.parallel + 1, async at => {
    const task = plan[at], { file, copy } = task, { input, probe } = file, ext = probe.image ? path.extname(input.name).toLowerCase() : '.mp4';
    const name = P.outputName({ index: file.index, name: input.name, target: copy, mode: 'unique', image: probe.image, tag: s.nameTag }), part = path.join(work, `variant-${at}${ext}`), check = s.verifyResults && !probe.image;
    if (check && !baselines.has(input.id)) { const base = light.run(() => Verification.inspect(engine, input.path, signal), signal); base.catch(() => {}); baselines.set(input.id, base); }
    if (probe.image) await heavy.run(() => renderImage(task, part, ext), signal);
    else await job.withEncoder(input.name, (encoder, abort) => heavy.run(() => renderVideo(task, part, encoder, abort), abort));
    task.report(1);
    await publish(job, {
      part, output: path.join(outDir, name), name, input, target: copy, order: at,
      verify: check ? async output => Verification.verify(engine, input.path, output, { reportDir, requireSignals: true, requireAudio: true, metadataEnabled: s.metadata, mainDuration: file.length, tailSeconds: 0 }, await baselines.get(input.id), signal) : null
    });
  }, at => plan[at].file.input.name); } finally { await Promise.all([heavy.idle(), light.idle()]); }
  return job.finish();
}

module.exports = { Pool, PartCache, encodeSlots, chunkCount, renderClean, renderVariants, shortError, encoderNames, isGpu };
