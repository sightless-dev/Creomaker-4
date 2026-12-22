'use strict';
/* Times whole exports with the engine of any copy of CreoMaker, so two versions can be compared on one computer:
     node export-bench.cjs <folder with src/> <clip> <out.json> <folder with ffmpeg and ffprobe> [only these scenarios, a regular expression]
   Tails and music are generated once next to the report and are the same for every version. */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const [app, clip, out, tools, only] = process.argv.slice(2);
const dir = path.join(path.dirname(path.resolve(out)), 'export-bench'), exe = name => path.join(path.resolve(tools), name + (process.platform === 'win32' ? '.exe' : ''));
process.env.CREO_FFMPEG_PATH = exe('ffmpeg'); process.env.CREO_FFPROBE_PATH = exe('ffprobe');
const { Engine } = require(path.resolve(app, 'src/server/creo-engine.cjs'));

function fixture(name, args) {
  const file = path.join(dir, name);
  if (fs.existsSync(file)) return file;
  const run = spawnSync(exe('ffmpeg'), ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error', ...args, file], { encoding: 'utf8' });
  if (run.status !== 0) throw Error(run.stderr);
  return file;
}
(async () => {
  fs.mkdirSync(dir, { recursive: true });
  const tails = [220, 330, 440].map((hz, i) => fixture(`tail-${i + 1}.mp4`, ['-f', 'lavfi', '-i', `testsrc2=size=1080x1920:rate=30:duration=20,hue=h=${i * 90}`, '-f', 'lavfi', '-i', `sine=frequency=${hz}:duration=20`, '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest']));
  const music = fixture('music.m4a', ['-f', 'lavfi', '-i', 'sine=frequency=520:duration=60', '-c:a', 'aac']);
  const media = new Map([['clip', clip], ...[1, 2, 3].map(i => ['clip' + i, clip]), ...tails.map((file, i) => ['tail' + i, file]), ['music', music]].map(([id, file]) => [id, { id, name: id + path.extname(file), path: file }]));
  const engine = new Engine(path.resolve(app));
  engine.cacheDir = path.join(dir, 'cache-' + process.pid);
  const report = { app: path.basename(path.resolve(app)), computer: `${os.cpus()[0].model.trim()} · ${os.cpus().length} threads · ${os.type()} ${os.release()}`, ffmpeg: spawnSync(exe('ffmpeg'), ['-version'], { encoding: 'utf8' }).stdout.split('\n')[0], runs: [] };
  const save = () => fs.writeFileSync(out, JSON.stringify(report, null, 2));
  let started = performance.now();
  report.hardware = engine.compareEncoders ? await engine.compareEncoders() : await engine.hardware();
  report.hardwareSeconds = +((performance.now() - started) / 1000).toFixed(1);
  const gpu = { h264_amf: 'amd', h264_nvenc: 'nvidia', h264_qsv: 'intel', h264_videotoolbox: 'apple' }[report.hardware.available[0]];
  console.log('encoders', report.hardware.available.join(', ') || 'none', '· auto =', report.hardware.preferred, '· measured in', report.hardwareSeconds, 's');

  const layers = { tails: ['tail0', 'tail1', 'tail2'], music: [{ id: 'music', volume: 8 }] };
  const scenarios = [
    ['prepare, defaults, auto', {}, ['clip'], layers],
    ['prepare, defaults, auto, tails already made', {}, ['clip'], layers],
    ['prepare, defaults, auto, only the music changed', {}, ['clip'], { ...layers, music: [{ id: 'music', volume: 20 }] }],
    ['prepare, 720p, auto', { resolution: 720 }, ['clip'], layers],
    ['prepare, defaults, CPU', { acceleration: 'cpu' }, ['clip'], layers],
    ...(gpu ? [['prepare, defaults, GPU', { acceleration: gpu }, ['clip'], layers]] : []),
    ['tiktok, 1 file, auto', { mode: 'tiktok' }, ['clip'], {}],
    ['tiktok, 4 files, auto', { mode: 'tiktok' }, ['clip', 'clip1', 'clip2', 'clip3'], {}]
  ].filter(([name]) => !only || new RegExp(only).test(name));
  for (const [name, settings, inputs, extra] of scenarios) {
    // Runs that measure a cold start get an empty cache; «already made» and «only the music» continue from the run before.
    if (!/already|only the music/.test(name)) engine.cacheDir = path.join(dir, `cache-${process.pid}-${report.runs.length}`);
    const target = path.join(dir, 'result'), labels = new Set(), row = { name };
    fs.rmSync(target, { recursive: true, force: true }); fs.mkdirSync(target);
    started = performance.now();
    try {
      const outputs = await engine.process({ settings, inputs, tails: [], intros: [], music: [], tailMusic: [], edits: {}, ...extra }, id => media.get(id), target, { reportDir: path.join(dir, 'reports'), onUpdate: u => { if (/Повтор|Кодировщик|недоступен|Мбит/.test(u.label || '')) labels.add(u.label); } });
      row.seconds = +((performance.now() - started) / 1000).toFixed(2);
      row.files = outputs.map(o => `${o.width}x${o.height} ${o.duration?.toFixed(1)} s ${(o.size / 1e6).toFixed(1)} MB`);
    } catch (error) { row.error = String(error.message).slice(0, 600); }
    if (labels.size) row.notes = [...labels];
    report.runs.push(row); save();
    console.log(row.error ? 'ERROR ' + row.error : String(row.seconds).padStart(7) + ' s', '·', name, '·', (row.files || []).join(' | '));
  }
  fs.rmSync(path.join(dir, 'result'), { recursive: true, force: true });
  fs.rmSync(path.join(dir, 'reports'), { recursive: true, force: true });
  for (const name of fs.readdirSync(dir)) if (name.startsWith('cache-' + process.pid)) fs.rmSync(path.join(dir, name), { recursive: true, force: true });
  save();
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
