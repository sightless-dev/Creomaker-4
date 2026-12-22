'use strict';
/* Which video encoder is really the fastest on this computer.

   A graphics card is not always faster: on a Ryzen 5 5600 with a Radeon RX 7900 XT the card needed 24 s for a job the
   processor finished in 17 s, because every frame first travels to the card. So «Авто» measures the real work once
   (decode a 1080×1920 clip, scale, encode, several encodes side by side) and remembers the result until FFmpeg changes
   or a month has passed. */
const fs = require('node:fs/promises');
const { statSync } = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

const VERSION = 1, MONTH = 30 * 86400000;
const CLIP_FRAMES = 240, WARM_FRAMES = 24, TYPICAL_FRAMES = 600;

const candidates = platform => platform === 'darwin' ? ['h264_videotoolbox'] : platform === 'win32' ? ['h264_nvenc', 'h264_amf', 'h264_qsv'] : ['h264_nvenc', 'h264_vaapi', 'h264_qsv'];

/** Seconds one encode of a typical 20-second piece takes, start-up included, while `parallel` of them run. */
const estimate = speed => speed.start + TYPICAL_FRAMES * speed.parallel / speed.rate;

/** GPU encoders first tried by a tiny encode, then timed together with the processor. */
async function detect(engine, { settings, slots, refresh = false } = {}) {
  const platform = engine.platform || process.platform, file = engine.dataDir && path.join(engine.dataDir, 'encoders.json');
  const key = crypto.createHash('sha1').update(JSON.stringify([VERSION, platform, os.cpus()[0]?.model, engine.cores, identity(engine.ffmpeg), settings.preset, settings.crf])).digest('hex');
  if (file && !refresh) {
    const known = await fs.readFile(file, 'utf8').then(JSON.parse).catch(() => null);
    if (known?.key === key && Date.now() - known.measuredAt < MONTH) return known.result;
  }
  const checked = await Promise.all(candidates(platform).map(async encoder => {
    try {
      const start = performance.now();
      await engine.run('ffmpeg', ['-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=30', '-frames:v', '10', ...engine.codec({ ...settings, encoder }), '-an', '-f', 'null', '-'], { signal: AbortSignal.timeout(10000) });
      return { encoder, elapsed: performance.now() - start };
    } catch { return null; }
  }));
  const available = checked.filter(Boolean).sort((a, b) => a.elapsed - b.elapsed).map(x => x.encoder);
  let speed = {};
  if (available.length) speed = await measure(engine, [...available, 'libx264'], { settings, slots }).catch(() => ({}));
  const order = [...available, 'libx264'];
  if (Object.keys(speed).length) order.sort((a, b) => (speed[a] ? estimate(speed[a]) : Infinity) - (speed[b] ? estimate(speed[b]) : Infinity));
  const result = { available, preferred: order[0], order, speed };
  if (file) await fs.writeFile(file, JSON.stringify({ key, measuredAt: Date.now(), result }, null, 2)).catch(() => {});
  return result;
}

const identity = file => { try { const s = statSync(file); return [s.size, Math.round(s.mtimeMs)]; } catch { return []; } };

/** {encoder: {rate, start, parallel}}: frames per second of all parallel encodes together and seconds of start-up. */
async function measure(engine, encoders, { settings, slots }) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'creomaker-speed-')), clip = path.join(dir, 'clip.mp4'), speed = {};
  try {
    await engine.run('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'testsrc2=size=1080x1920:rate=30,noise=alls=5:allf=t', '-frames:v', String(CLIP_FRAMES), '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '26', '-pix_fmt', 'yuv420p', clip], { signal: AbortSignal.timeout(60000) });
    for (const encoder of encoders) {
      try {
        const { parallel, threads } = slots(encoder), video = engine.codec({ ...settings, encoder });
        const args = frames => ['-threads', String(threads), '-i', clip, '-vf', 'crop=1058:1882,scale=1080:1920,format=yuv420p', '-frames:v', String(frames), ...video.slice(0, video.indexOf('-c:a')), '-bf', '0', '-an', '-f', 'null', '-'];
        const time = async frames => {
          const start = performance.now();
          await Promise.all(Array.from({ length: parallel }, () => engine.run('ffmpeg', args(frames), { threads, signal: AbortSignal.timeout(30000) })));
          return (performance.now() - start) / 1000;
        };
        const warm = await time(WARM_FRAMES), full = await time(CLIP_FRAMES), rate = parallel * (CLIP_FRAMES - WARM_FRAMES) / Math.max(.05, full - warm);
        speed[encoder] = { rate: Math.round(rate), start: Math.round(Math.max(0, warm - WARM_FRAMES * parallel / rate) * 1000) / 1000, parallel };
      } catch {}
    }
    return speed;
  } finally { await fs.rm(dir, { recursive: true, force: true }).catch(() => {}); }
}

module.exports = { detect, measure, estimate, candidates };
