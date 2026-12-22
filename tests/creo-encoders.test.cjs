'use strict';
// «Авто»: the encoder an export starts with, and the comparison that finds the fastest one at a quiet moment.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { Readable } = require('node:stream');
const { Engine } = require('../src/server/creo-engine.cjs');
const { createCreoAPI } = require('../src/server/creo-api.cjs');

const sleep = ms => new Promise(done => setTimeout(done, ms));

/** An engine with one working graphics card whose FFmpeg only takes time: `full` ms for the long test encode. `load` is
    what other programs take of the processor, one number for every look at it. */
async function computer(name, { cards = ['h264_amf'], full = { h264_amf: 60, libx264: 20 }, load = [] } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'creomaker-encoders-' + name + '-')), calls = [];
  const start = () => {
    const engine = new Engine(path.resolve(__dirname, '..'));
    engine.platform = 'win32'; engine.cores = 12; engine.dataDir = dir; engine.processorLoad = async () => load.shift() || 0;
    engine.run = (tool, args, { signal, background = false } = {}) => new Promise((resolve, reject) => {
      const encoder = args[args.indexOf('-c:v') + 1], quick = args.some(arg => /^testsrc2=size=320x240/.test(arg)), frames = Number(args[args.indexOf('-frames:v') + 1]);
      calls.push({ encoder, kind: quick ? 'check' : args.includes('-y') ? 'clip' : 'speed', background });
      if (quick && !cards.includes(encoder)) return reject(Error('No such card'));
      const timer = setTimeout(resolve, quick || frames < 100 ? 2 : full[encoder]);
      signal?.addEventListener('abort', () => { clearTimeout(timer); reject(Error('stopped')); }, { once: true });
    });
    return engine;
  };
  return { dir, calls, start, file: path.join(dir, 'encoders.json'), done: () => fs.rm(dir, { recursive: true, force: true }) };
}

test('an export starts with the working graphics card and does not wait for the comparison', async () => {
  const pc = await computer('first');
  try {
    const engine = pc.start(), first = await engine.hardware();
    assert.deepEqual([first.available, first.order, first.preferred, first.measured], [['h264_amf'], ['h264_amf', 'libx264'], 'h264_amf', false]);
    assert.ok(pc.calls.every(call => call.kind === 'check'), 'only the quick check has run');
    const comparing = engine.compareEncoders();
    assert.equal(await engine.hardware(), first, 'the first answer stays while the comparison runs');
    const compared = await comparing;
    assert.deepEqual([compared.preferred, compared.order, compared.measured], ['libx264', ['libx264', 'h264_amf'], true], 'the processor of this computer is faster');
    assert.equal(await engine.hardware(), compared);
    assert.ok(pc.calls.filter(call => call.kind !== 'check').every(call => call.background), 'the comparison gives way to other work');
    // The next start knows the answer without running FFmpeg.
    pc.calls.length = 0;
    const next = await pc.start().hardware();
    assert.deepEqual([next.preferred, next.measured, pc.calls.length], ['libx264', true, 0]);
  } finally { await pc.done(); }
});

test('an interrupted comparison leaves nothing behind and runs again later', async () => {
  const pc = await computer('stop', { full: { h264_amf: 5000, libx264: 5000 } });
  try {
    await fs.mkdir(path.join(pc.dir, 'creomaker-speed'));
    await fs.writeFile(path.join(pc.dir, 'creomaker-speed', 'clip.mp4'), 'left by a program that was closed in the middle');
    const engine = pc.start(), ctrl = new AbortController(), comparing = engine.compareEncoders(ctrl.signal);
    while (!pc.calls.some(call => call.kind !== 'check')) await sleep(1);
    const from = performance.now();
    ctrl.abort();
    await assert.rejects(comparing);
    assert.ok(performance.now() - from < 1000, 'stops at once');
    assert.deepEqual(await fs.readdir(pc.dir), [], 'no test clip and no half of a comparison');
    assert.deepEqual([(await engine.hardware()).preferred, (await engine.hardware()).measured], ['h264_amf', false]);
  } finally { await pc.done(); }
});

test('a comparison on a computer that is busy with something else is thrown away and repeated later', async () => {
  for (const [name, load, encodes] of [['before', [.9], []], ['between', [0, .6], ['h264_amf']], ['after', [0, 0, .4], ['h264_amf', 'libx264']]]) {
    const pc = await computer('busy-' + name, { load });
    try {
      const engine = pc.start(), result = await engine.compareEncoders();
      assert.deepEqual([result.preferred, result.measured, result.busy], ['h264_amf', false, true], name);
      assert.deepEqual([...new Set(pc.calls.filter(call => call.kind === 'speed').map(call => call.encoder))], encodes);
      await assert.rejects(fs.access(pc.file), 'not remembered for a month');
      const later = await engine.compareEncoders();
      assert.deepEqual([later.preferred, later.measured, later.busy], ['libx264', true, undefined], 'measured in peace');
      assert.equal(JSON.parse(await fs.readFile(pc.file, 'utf8')).result.busy, undefined);
    } finally { await pc.done(); }
  }
});

test('an old result keeps its order until the next comparison; without a card there is nothing to compare', async () => {
  const pc = await computer('old'), plain = await computer('plain', { cards: [] });
  try {
    await pc.start().compareEncoders();
    const known = JSON.parse(await fs.readFile(pc.file, 'utf8'));
    await fs.writeFile(pc.file, JSON.stringify({ ...known, measuredAt: Date.now() - 40 * 86400000 }));
    pc.calls.length = 0;
    const engine = pc.start(), old = await engine.hardware();
    assert.deepEqual([old.preferred, old.measured, pc.calls.length], ['libx264', false, 0]);
    assert.equal((await engine.compareEncoders()).measured, true);
    assert.ok(Date.now() - JSON.parse(await fs.readFile(pc.file, 'utf8')).measuredAt < 60000);

    const none = plain.start(), info = await none.hardware();
    assert.deepEqual([info.order, info.measured], [['libx264'], true]);
    plain.calls.length = 0;
    assert.equal(await none.compareEncoders(), info);
    assert.equal(plain.calls.length, 0);
  } finally { await pc.done(); await plain.done(); }
});

test('the server compares only while nothing is exported, and an export ends the comparison', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'creomaker-encoders-api-')), video = path.join(dir, 'clip.mp4');
  const quick = { available: ['h264_amf'], preferred: 'h264_amf', order: ['h264_amf', 'libx264'], measured: false }, final = { ...quick, preferred: 'libx264', measured: true };
  let info = quick, comparisons = [], finishJob;
  const engine = {
    ffmpeg: __filename, ffprobe: __filename,
    async probe() { return { width: 320, height: 240, duration: 2, audio: true, video: true }; },
    async hardware() { return info; },
    compareEncoders: signal => new Promise((resolve, reject) => {
      comparisons.push({ signal, finish() { info = final; resolve(final); } });
      signal.addEventListener('abort', () => reject(Error('stopped')), { once: true });
    }),
    process: () => new Promise(resolve => { finishJob = () => resolve([]); })
  };
  try {
    await fs.writeFile(video, 'clip');
    const api = createCreoAPI(dir, { dataDir: path.join(dir, 'data'), assetRoot: path.join(dir, 'assets'), libraryDir: path.join(dir, 'library'), desktop: true, engine });
    await api.ready;
    let token = '';
    const request = async (method, route, data) => {
      const req = Readable.from(data ? [Buffer.from(JSON.stringify(data))] : []);
      Object.assign(req, { method, headers: { host: '127.0.0.1', 'x-creo-token': token } });
      let status = 200, body = '';
      await api.handle(req, { writeHead(code) { status = code; this.headersSent = true; return this; }, end(d) { body += d || ''; }, write(d) { body += d; return true; }, on() {}, headersSent: false }, new URL('http://127.0.0.1/api/creo/' + route));
      return { status, json: body ? JSON.parse(body) : null };
    };
    token = (await request('GET', 'session')).json.token;
    assert.equal((await request('GET', 'hardware')).json.measured, false);
    assert.equal(comparisons.length, 0, 'the plain question starts nothing');
    const first = [request('GET', 'hardware?compare=1'), request('GET', 'hardware?compare=1')];
    while (!comparisons.length) await sleep(1);

    const { id } = (await request('POST', 'link', { kind: 'inputs', path: video })).json;
    const job = await request('POST', 'jobs', { settings: { mode: 'clean', formats: ['9:16'], tailmix: false, musicMix: false }, inputs: [id], tails: [], music: [], tailMusic: [] });
    assert.equal(job.status, 202, JSON.stringify(job.json));
    assert.equal(comparisons[0].signal.aborted, true, 'the export has the computer for itself');
    assert.deepEqual((await Promise.all(first)).map(r => r.json), [quick, quick], 'an interrupted comparison changes nothing');
    assert.deepEqual((await request('GET', 'hardware?compare=1')).json, quick);
    assert.equal(comparisons.length, 1, 'one comparison for both, and none during an export');
    finishJob();
    while ((await request('GET', 'catalog')).json.jobs.some(j => j.status === 'running')) await sleep(1);

    const second = request('GET', 'hardware?compare=1');
    while (comparisons.length < 2) await sleep(1);
    comparisons[1].finish();
    assert.deepEqual((await second).json, final);
    assert.deepEqual((await request('GET', 'hardware?compare=1')).json, final);
    assert.equal(comparisons.length, 2, 'a known answer is not measured again');
    // «Проверить ещё раз» does everything from the start.
    info = quick;
    const again = request('GET', 'hardware?refresh=1');
    while (comparisons.length < 3) await sleep(1);
    comparisons[2].finish();
    assert.equal((await again).json.measured, true);
    api.close();
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
