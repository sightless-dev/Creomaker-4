'use strict';
/* Files the live preview needs next to the media itself: text pictures drawn by the page, sound waves for the
   timeline, and light H.264 copies of clips the window cannot play (ProRes, MPEG-2, HEVC without a decoder…).
   Everything lives in the data folder, is named by content and can be deleted at any time. */
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const Filters = require('./creo-filters.cjs');
const { move } = require('./creo-files.cjs');
const { reason, plain } = require('./creo-errors.cjs');

const DAY = 86400e3;
const sha1 = value => crypto.createHash('sha1').update(value).digest('hex');

/** Deletes the oldest files of a folder until it fits `bytes`, and everything unused for `days`. */
async function prune(dir, { bytes = Infinity, days = 60 } = {}) {
  const files = [];
  for (const name of await fsp.readdir(dir).catch(() => [])) {
    const file = path.join(dir, name), stat = await fsp.stat(file).catch(() => null);
    if (stat?.isFile()) files.push({ file, size: stat.size, used: stat.mtimeMs });
  }
  files.sort((a, b) => b.used - a.used);
  let total = 0;
  for (const item of files) {
    total += item.size;
    if (total > bytes || Date.now() - item.used > days * DAY) await fsp.rm(item.file, { force: true }).catch(() => {});
  }
}

/* ---------- Text layers: ready pictures, one per output format ---------- */

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
class Overlays {
  constructor(dir) { this.dir = dir; }
  async put(data) {
    if (!Buffer.isBuffer(data) || data.length < 57 || !data.subarray(0, 8).equals(PNG)) throw Error('Надпись должна быть картинкой PNG.');
    const width = data.readUInt32BE(16), height = data.readUInt32BE(20);
    if (!width || !height || width > 4096 || height > 4096) throw Error('Слишком большая надпись.');
    const id = sha1(data), file = path.join(this.dir, id + '.png');
    if (!fs.existsSync(file)) {
      await fsp.mkdir(this.dir, { recursive: true });
      const part = file + '.' + crypto.randomUUID() + '.part';
      await fsp.writeFile(part, data);
      await move(part, file);
    }
    return id;
  }
  /** Path of a stored picture; using it keeps it from being pruned. */
  resolve(id) {
    const file = path.join(this.dir, String(id) + '.png');
    if (!/^[a-f0-9]{40}$/.test(id) || !fs.existsSync(file)) throw Error('Картинка надписи удалена. Откройте монтаж и запустите обработку заново.');
    const now = new Date();
    fs.utimes(file, now, now, () => {});
    return file;
  }
  prune() { return prune(this.dir, { bytes: 512 * 1024 ** 2, days: 120 }); }
}

/** A cache key that changes when the file on disk changes. */
async function fileKey(file) {
  const stat = await fsp.stat(file);
  return sha1(file + '\n' + stat.size + '\n' + stat.mtimeMs);
}

/* ---------- Sound waves ---------- */

/** Loudest sample of every slice, 0…100. Long tracks get fewer slices per second, a wave is 100–6000 bars. */
class Waves {
  constructor(engine, dir) { this.engine = engine; this.dir = dir; this.pending = new Map(); }
  async get(file) {
    const key = await fileKey(file);
    if (!this.pending.has(key)) this.pending.set(key, this.load(file, path.join(this.dir, key + '.json')).finally(() => this.pending.delete(key)));
    return this.pending.get(key);
  }
  async load(file, cached) {
    try { return JSON.parse(await fsp.readFile(cached, 'utf8')); } catch {}
    const probe = await this.engine.probe(file);
    const rate = Math.min(50, Math.max(2, Math.ceil(5000 / Math.max(1, probe.duration))));
    const wave = { duration: probe.duration, rate, peaks: probe.audio ? await this.peaks(file, probe, rate) : [] };
    await fsp.mkdir(this.dir, { recursive: true });
    await fsp.writeFile(cached, JSON.stringify(wave)).catch(() => {});
    return wave;
  }
  peaks(file, probe, rate) {
    const samples = 4000, slice = Math.max(1, Math.round(samples / rate));
    return new Promise((resolve, reject) => {
      const child = this.engine.own(spawn(this.engine.ffmpeg, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-protocol_whitelist', 'file,pipe', '-i', file,
        '-map', '0:' + probe.audioIndex, '-ac', '1', '-ar', String(samples), '-f', 's16le', '-c:a', 'pcm_s16le', 'pipe:1'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }));
      const peaks = [];
      let max = 0, count = 0, rest = null, error = '';
      child.stdout.on('data', chunk => {
        const data = rest ? Buffer.concat([rest, chunk]) : chunk, usable = data.length - data.length % 2;
        for (let i = 0; i < usable; i += 2) {
          const value = Math.abs(data.readInt16LE(i));
          if (value > max) max = value;
          if (++count === slice) { peaks.push(Math.round(max / 327.68)); max = count = 0; }
        }
        rest = usable < data.length ? data.subarray(usable) : null;
      });
      child.stderr.on('data', data => { error = (error + data).slice(-2000); });
      child.on('error', reject);
      child.on('close', code => {
        // Stopped halfway (the file is being deleted, the program closes): half a wave must not be remembered.
        if (child.killed) return reject(Error('Чтение звука остановлено.'));
        if (count) peaks.push(Math.round(max / 327.68));
        // A damaged ending still leaves a useful wave.
        if (code && !peaks.length) reject(Error('Не удалось прочитать звук: ' + reason('FFmpeg: ' + (error.trim() || code)) + '.'));
        else resolve(peaks);
      });
    });
  }
  prune() { return prune(this.dir, { bytes: 64 * 1024 ** 2, days: 120 }); }
}

/* ---------- Copies for viewing ---------- */

/** One copy is made at a time; the page asks again for the state while it waits. */
class Proxies {
  constructor(engine, dir) { this.engine = engine; this.dir = dir; this.state = new Map(); this.queue = Promise.resolve(); }
  async file(source) { return path.join(this.dir, await fileKey(source) + '.mp4'); }
  async ensure(source) {
    const file = await this.file(source), known = this.state.get(file);
    if (fs.existsSync(file)) { const now = new Date(); fs.utimes(file, now, now, () => {}); return { state: 'ready', progress: 1 }; }
    if (known && known.state !== 'ready') { if (known.state === 'failed') this.state.delete(file); return known; }
    const entry = { state: 'working', progress: 0 };
    this.state.set(file, entry);
    this.queue = this.queue.catch(() => {}).then(() => this.make(source, file, entry))
      .then(() => this.state.delete(file), error => Object.assign(entry, { state: 'failed', error: plain(error) }));
    return entry;
  }
  async make(source, file, entry) {
    const probe = await this.engine.probe(source);
    if (!probe.width) throw Error('В файле нет видео.');
    await fsp.mkdir(this.dir, { recursive: true });
    const part = file.replace(/\.mp4$/, '.part.mp4'), hdr = Filters.colourPlan(probe).hdr;
    const mapped = hdr && await this.engine.supports('zscale') && await this.engine.supports('tonemap');
    const small = "scale='if(gt(iw,ih),-2,min(720,iw))':'if(gt(iw,ih),min(720,ih),-2)':flags=bilinear";
    try {
      // A key frame every 12 frames makes jumping around the clip instant.
      await this.engine.run('ffmpeg', ['-y', '-i', source, '-map', '0:' + probe.videoIndex, ...(probe.audio ? ['-map', '0:' + probe.audioIndex] : []),
        '-vf', [small, ...(mapped ? [Filters.toneMap(hdr)] : []), 'format=yuv420p'].join(','), '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '25', '-g', '12', '-bf', '0',
        '-c:a', 'aac', '-b:a', '160k', '-ac', '2', '-movflags', '+faststart', part],
        { duration: probe.duration, progress: value => { entry.progress = value; } });
      await move(part, file);
    } finally { await fsp.rm(part, { force: true }).catch(() => {}); }
    await prune(this.dir, { bytes: 4 * 1024 ** 3, days: 30 });
  }
  async resolve(source) {
    const file = await this.file(source);
    if (!fs.existsSync(file)) throw Error('Копия для просмотра ещё не готова.');
    return file;
  }
}

module.exports = { Overlays, Waves, Proxies, prune };
