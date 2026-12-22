'use strict';
/* Which video encoder is really the fastest on this computer, and the fastest way to feed it.

   A graphics card is not always faster: the frames first have to travel to it, and an old card can lose to a new
   processor. So «Авто» measures the real work once (decode a 1080×1920 clip, scale, encode, several encodes side by
   side) and remembers the result until FFmpeg changes or a month has passed. The measurement waits for a quiet
   moment: an export never waits for it and starts with the graphics card if one works. A result from a computer that
   was busy with something else is thrown away: an antivirus once made a Radeon look nine times slower than it is. */
const fs = require('node:fs/promises');
const { statSync } = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

const VERSION = 1, MONTH = 30 * 86400000;
const CLIP_FRAMES = 240, WARM_FRAMES = 24, TYPICAL_FRAMES = 600;
/** Share of the processor that other programs may use, and the longest believable start of FFmpeg in seconds. */
const BUSY = .3, SLOW_START = 3;

const candidates = platform => platform === 'darwin' ? ['h264_videotoolbox'] : platform === 'win32' ? ['h264_nvenc', 'h264_amf', 'h264_qsv'] : ['h264_nvenc', 'h264_vaapi', 'h264_qsv'];

/** Seconds one encode of a typical 20-second piece takes, start-up included, while `parallel` of them run. */
const estimate = speed => speed.start + TYPICAL_FRAMES * speed.parallel / speed.rate;

const memory = engine => engine.dataDir && path.join(engine.dataDir, 'encoders.json');
const identity = file => { try { const s = statSync(file); return [s.size, Math.round(s.mtimeMs)]; } catch { return []; } };
const keyOf = (engine, settings) => crypto.createHash('sha1').update(JSON.stringify([VERSION, engine.platform || process.platform, os.cpus()[0]?.model, engine.cores, identity(engine.ffmpeg), settings.preset, settings.crf])).digest('hex');
async function remember(engine, settings, result) {
  const file = memory(engine);
  if (file) await fs.writeFile(file, JSON.stringify({ key: keyOf(engine, settings), measuredAt: Date.now(), result }, null, 2)).catch(() => {});
}

/** What this computer can encode with, known within a second: the remembered comparison, or only a tiny encode with
    every GPU encoder, and then a graphics card that works goes first. `measured: false` asks for compare() later. */
async function detect(engine, { settings, refresh = false } = {}) {
  const file = memory(engine);
  if (file && !refresh) {
    const known = await fs.readFile(file, 'utf8').then(JSON.parse).catch(() => null);
    if (known?.key === keyOf(engine, settings)) return { ...known.result, measured: Date.now() - known.measuredAt < MONTH };
  }
  const checked = await Promise.all(candidates(engine.platform || process.platform).map(async encoder => {
    try {
      const start = performance.now();
      await engine.run('ffmpeg', ['-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=30', '-frames:v', '10', ...engine.codec({ ...settings, encoder }), '-an', '-f', 'null', '-'], { signal: AbortSignal.timeout(10000) });
      return { encoder, elapsed: performance.now() - start };
    } catch { return null; }
  }));
  const available = checked.filter(Boolean).sort((a, b) => a.elapsed - b.elapsed).map(x => x.encoder), order = [...available, 'libx264'];
  const result = { available, preferred: order[0], order, speed: {} };
  if (!available.length) await remember(engine, settings, result);
  return { ...result, measured: !available.length };
}

/** How much of the processor is in use, 0…1, over half a second. */
async function processorLoad(ms = 500) {
  const count = () => os.cpus().reduce(([busy, all], { times: t }) => { const total = t.user + t.nice + t.sys + t.idle + t.irq; return [busy + total - t.idle, all + total]; }, [0, 0]);
  const before = count();
  await new Promise(done => setTimeout(done, ms));
  const after = count(), all = after[1] - before[1];
  return all > 0 ? (after[0] - before[0]) / all : 0;
}

/** Times the working GPU encoders against the processor and remembers the order. It takes some seconds of a busy
    processor, so it runs at a low priority, and `signal` ends it as soon as there is real work to do. On a computer that
    has other work nothing is remembered: `busy` asks to come back later. */
async function compare(engine, hardware, { settings, slots, signal }) {
  const { available } = hardware, order = [...available, 'libx264'], speed = await measure(engine, order, { settings, slots, signal });
  if (!speed) return { ...hardware, measured: false, busy: true };
  if (Object.keys(speed).length) order.sort((a, b) => (speed[a] ? estimate(speed[a]) : Infinity) - (speed[b] ? estimate(speed[b]) : Infinity));
  const result = { available, preferred: order[0], order, speed };
  await remember(engine, settings, result);
  return { ...result, measured: true };
}

/** {encoder: {rate, start, parallel}}: frames per second of all parallel encodes together and seconds of start-up.
    Nothing when other programs had the processor before, between or after the encodes. The test clip always lies in the
    same place, so what a program closed in the middle left there goes away with the next attempt. */
async function measure(engine, encoders, { settings, slots, signal }) {
  const dir = path.join(engine.dataDir || os.tmpdir(), 'creomaker-speed'), clip = path.join(dir, 'clip.mp4'), speed = {};
  const within = ms => signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms);
  const load = engine.processorLoad || processorLoad;
  try {
    if (await load() > BUSY) return null;
    await fs.mkdir(dir, { recursive: true });
    await engine.run('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'testsrc2=size=1080x1920:rate=30,noise=alls=5:allf=t', '-frames:v', String(CLIP_FRAMES), '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '26', '-pix_fmt', 'yuv420p', clip], { background: true, signal: within(60000) });
    for (const encoder of encoders) {
      try {
        const { parallel, threads } = slots(encoder), video = engine.codec({ ...settings, encoder });
        const args = frames => ['-threads', String(threads), '-i', clip, '-vf', 'crop=1058:1882,scale=1080:1920,format=yuv420p', '-frames:v', String(frames), ...video.slice(0, video.indexOf('-c:a')), '-bf', '0', '-an', '-f', 'null', '-'];
        const time = async frames => {
          const start = performance.now();
          await Promise.all(Array.from({ length: parallel }, () => engine.runAccelerated(args(frames), { threads, background: true, signal: within(30000) })));
          return (performance.now() - start) / 1000;
        };
        const warm = await time(WARM_FRAMES), full = await time(CLIP_FRAMES), rate = parallel * (CLIP_FRAMES - WARM_FRAMES) / Math.max(.05, full - warm);
        speed[encoder] = { rate: Math.round(rate), start: Math.round(Math.max(0, warm - WARM_FRAMES * parallel / rate) * 1000) / 1000, parallel };
      } catch (error) { if (signal?.aborted) throw error; }
      if (speed[encoder]?.start > SLOW_START || await load() > BUSY) return null;
    }
    return speed;
  } finally { await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {}); }
}

/** Ways to feed a GPU encoder, fastest first; the last one (no flags) is plain CPU decoding with frames in memory.
    Measured on Windows with a Ryzen 5 5600 and a Radeon RX 7900 XT, 126 s of 1080×1920 H.264 to AMF:
    - untouched frames (no filter, no rotation) stay on the card from decoder to encoder: 6,9 s instead of 13;
    - frames changed by CPU filters are put into the card's memory by the filter graph (toCard): 8,3 s. Left in
      ordinary memory, where the encoder fetches them itself, the same job takes 17,6 s; x264 ultrafast 11,9 s.
    Decoding on the card and copying the frames back is the slowest way of all (20 s) and is not used.
    NVENC keeps fetching frames itself: not measured. macOS decodes with VideoToolbox (unified memory). */
const keepOnCard = ['-hwaccel', 'd3d11va', '-hwaccel_output_format', 'd3d11'];
const toCard = ['-init_hw_device', 'd3d11va=card', '-filter_hw_device', 'card'], upload = 'format=nv12,hwupload';
const isUpload = flags => flags.includes('-filter_hw_device');

function decodeAttempts({ platform = process.platform, encoder, filtered = true } = {}) {
  if (!encoder || encoder.startsWith('lib') || encoder === 'copy') return [[]];
  if (platform === 'win32') {
    if (!filtered && ['h264_amf', 'h264_nvenc'].includes(encoder)) return [keepOnCard, []];
    return encoder === 'h264_amf' ? [toCard, []] : [[]];
  }
  if (platform === 'darwin') return [['-hwaccel', 'videotoolbox'], []];
  return [[]];
}

/** Applies one of those ways to FFmpeg arguments. Frames that reach the encoder on the card are already 8-bit 4:2:0,
    so the CPU pixel-format conversion (-pix_fmt) is dropped. Video outputs of a graph are named v, v0… or outv. */
function withDecode(args, flags) {
  if (!flags.length) return [...args];
  const out = [...args];
  if (isUpload(flags) || flags.includes('-hwaccel_output_format')) for (let i = out.indexOf('-pix_fmt'); i >= 0; i = out.indexOf('-pix_fmt')) out.splice(i, 2);
  if (isUpload(flags)) {
    const graph = out.indexOf('-filter_complex'), simple = out.indexOf('-vf');
    if (graph >= 0) for (const [i, arg] of out.entries()) {
      const label = out[i - 1] === '-map' && /^\[((?:out)?v\d*)\]$/.exec(arg)?.[1];
      if (label) { out[graph + 1] += `;[${label}]${upload}[${label}card]`; out[i] = `[${label}card]`; }
    } else if (simple >= 0) out[simple + 1] += ',' + upload;
    else out.splice(out.indexOf('-c:v'), 0, '-vf', upload);
  }
  out.splice(out.indexOf('-i'), 0, ...flags);
  return out;
}

module.exports = { detect, compare, estimate, candidates, decodeAttempts, withDecode, isUpload };
