'use strict';
// What the live preview asks the local server for: text pictures, sound waves, light copies of clips, stills during an export.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const zlib = require('node:zlib');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { Readable, Writable } = require('node:stream');
const { createFixtures, fixtures, root } = require('./creo-fixtures.cjs');
const { createCreoAPI } = require('../src/server/creo-api.cjs');
const { Engine } = require('../src/server/creo-engine.cjs');
const { Waves } = require('../src/server/creo-studio.cjs');
const P = require('../src/shared/creo-profiles.js');

/** A solid PNG without any image library. */
function png(width, height, [r, g, b, a]) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]), out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(zlib.crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head.set([8, 6, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 4, Buffer.from([r, g, b, a]))]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head),
    chunk('IDAT', zlib.deflateSync(Buffer.concat(Array(height).fill(row)))), chunk('IEND', Buffer.alloc(0))]);
}

async function studio(run) {
  await createFixtures();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'creo-studio-')), engine = new Engine(root), api = createCreoAPI(root, { dataDir: dir, assetRoot: path.join(dir, 'assets'), desktop: true, engine });
  let token = '';
  async function request(method, route, data) {
    const req = Readable.from(data == null ? [] : [Buffer.isBuffer(data) ? data : Buffer.from(JSON.stringify(data))]);
    req.method = method; req.headers = { host: '127.0.0.1', 'x-creo-token': token };
    const chunks = [], res = new Writable({ write(chunk, _, done) { chunks.push(chunk); done(); } });
    let status = 200;
    res.writeHead = code => { status = code; res.headersSent = true; return res; };
    const closed = new Promise(resolve => res.on('finish', resolve));
    await api.handle(req, res, new URL('http://127.0.0.1/api/creo/' + route));
    await closed;
    const body = Buffer.concat(chunks);
    let json = null; try { json = JSON.parse(body.toString()); } catch {}
    return { status, json, body };
  }
  token = (await request('GET', 'session')).json.token;
  try { await run({ request, dir, api, engine }); }
  finally { await api.close?.(); await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
}
const add = async (request, kind, name) => (await request('POST', 'link', { kind, path: path.join(fixtures, name) })).json;
async function finish(request, id) {
  for (let i = 0; i < 400; i++) {
    const job = (await request('GET', 'catalog')).json.jobs.find(j => j.id === id);
    if (['completed', 'failed', 'cancelled'].includes(job.status)) return job;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw Error('the job did not finish');
}

test('text pictures are stored once, checked, and end up in the exported frame', { timeout: 90000 }, () => studio(async ({ request, dir }) => {
  const picture = png(200, 100, [255, 0, 0, 255]);
  const first = await request('POST', 'overlay', picture), again = await request('POST', 'overlay', picture);
  assert.equal(first.status, 201); assert.match(first.json.id, /^[a-f0-9]{40}$/); assert.equal(again.json.id, first.json.id);
  assert.equal((await request('POST', 'overlay', Buffer.from('not a picture, just some text that is long enough to be read'))).status, 400);
  const clip = await add(request, 'inputs', 'source.mp4');
  const settings = { mode: 'clean', formats: ['1:1'], resolution: 720, tailmix: false, musicMix: false, signalChange: false, verifyResults: false, acceleration: 'cpu' };
  const edits = { [clip.id]: { start: 0, end: 2, zones: [], overlays: { '1:1': [{ image: first.json.id, x: 100, y: 300, start: 0, end: 1 }] }, texts: [{ id: 't', text: 'Привет' }] } };
  const job = (await request('POST', 'jobs', { settings, inputs: [clip.id], tails: [], intros: [], music: [], tailMusic: [], edits })).json;
  const done = await finish(request, job.id);
  assert.equal(done.status, 'completed', done.error);
  const file = path.join(done.outputDir, done.outputs[0].name), engine = new Engine(root);
  const colour = async at => {
    const out = path.join(dir, 'pixel-' + at + '.raw');
    await engine.run('ffmpeg', ['-y', '-ss', String(at), '-i', file, '-frames:v', '1', '-vf', 'crop=40:40:180:330,scale=1:1:flags=area,format=rgb24', '-f', 'rawvideo', out]);
    return [...await fs.readFile(out)];
  };
  const [r, g, b] = await colour(.5);
  assert.ok(r > 200 && g < 60 && b < 60, 'the picture is visible: ' + [r, g, b]);
  const later = await colour(1.5);
  assert.ok(!(later[0] > 200 && later[1] < 60 && later[2] < 60), 'and gone after its end: ' + later);
  const saved = (await request('GET', 'job-request?id=' + encodeURIComponent(job.id))).json;
  assert.equal(saved.edits[clip.id].texts[0].text, 'Привет', '«Взять настройки» gets the editable text back');
  await fs.rm(done.outputDir, { recursive: true, force: true });
}));

test('sound waves show where the sound is', () => studio(async ({ request }) => {
  const track = await add(request, 'music', 'music-0.wav'), clip = await add(request, 'inputs', 'source.mp4'), silent = await add(request, 'tails', 'tail-red.mp4');
  const wave = (await request('GET', 'waveform?id=' + track.id)).json;
  assert.equal(wave.rate, 50); assert.ok(Math.abs(wave.peaks.length - 50) <= 1); assert.ok(wave.peaks.every(v => v >= 0 && v <= 100)); assert.ok(Math.max(...wave.peaks) > 5);
  assert.ok((await request('GET', 'waveform?id=' + clip.id)).json.peaks.length >= 95);
  assert.deepEqual((await request('GET', 'waveform?id=' + silent.id)).json.peaks, []);
}));

/** A program that has the file open until it is stopped. On Windows such a file cannot be deleted. */
async function reader(ffmpeg, file) {
  const child = spawn(ffmpeg, ['-v', 'error', '-re', '-stream_loop', '-1', '-i', file, '-progress', 'pipe:1', '-f', 'null', '-'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  await once(child.stdout, 'data');
  return child;
}

test('a copy that CreoMaker reads is deleted, one that another program reads waits for the next time', { timeout: 60000 }, () => studio(async ({ request, dir, engine }) => {
  const uploads = path.join(dir, 'uploads'), source = await fs.readFile(path.join(fixtures, 'source.mp4'));
  const copy = async name => (await request('POST', 'upload?kind=inputs&name=' + name, source)).json.id, read = id => reader(engine.ffmpeg, path.join(uploads, id + '.mp4'));
  const remove = async id => (await request('POST', 'forget-media', { ids: [id] })).json, ended = child => child.exitCode !== null || child.signalCode !== null;
  const [mine, foreign] = [await copy('mine.mp4'), await copy('foreign.mp4')], own = engine.own(await read(mine)), other = await read(foreign);
  try {
    assert.deepEqual(await remove(mine), { ok: true, removed: 1, freed: source.length, held: 0, busy: [], kept: [] });
    assert.deepEqual([ended(own), ended(other)], [true, false], 'only the own reading of this very file ends');
    assert.equal((await remove(foreign)).held, process.platform === 'win32' ? 1 : 0);
  } finally { other.kill(); await once(other, 'close'); }
  await remove(await copy('next.mp4'));
  assert.deepEqual(await fs.readdir(uploads), []);
}));

test('half a wave is not remembered', { timeout: 60000 }, () => studio(async ({ dir, engine }) => {
  const waves = new Waves(engine, path.join(dir, 'half')), file = path.join(fixtures, 'source.mp4'), half = waves.peaks(file, await engine.probe(file), 50);
  await Promise.all([assert.rejects(half, /остановлено/), engine.release(file)]);
  assert.ok((await waves.get(file)).peaks.length >= 95, 'the next reading is a whole one');
}));

test('a light copy for viewing is made once and can be read in parts', { timeout: 60000 }, () => studio(async ({ request }) => {
  const clip = await add(request, 'inputs', 'source.mp4');
  assert.equal((await request('GET', 'proxy?id=' + clip.id)).status, 400);
  let state;
  for (let i = 0; i < 200; i++) { state = (await request('POST', 'proxy', { id: clip.id })).json; if (state.state !== 'working') break; await new Promise(resolve => setTimeout(resolve, 50)); }
  assert.equal(state.state, 'ready', state.error);
  const copy = await request('GET', 'proxy?id=' + clip.id);
  assert.equal(copy.status, 200); assert.equal(copy.body.subarray(4, 8).toString(), 'ftyp');
}));

test('stills work while an export is running', { timeout: 90000 }, () => studio(async ({ request }) => {
  const clip = await add(request, 'inputs', 'source.mp4');
  const settings = { mode: 'clean', formats: ['9:16', '1:1', '16:9'], resolution: 1080, tailmix: false, musicMix: false, verifyResults: false, acceleration: 'cpu' };
  const job = (await request('POST', 'jobs', { settings, inputs: [clip.id], tails: [], intros: [], music: [], tailMusic: [], edits: {} })).json;
  assert.equal((await request('GET', 'catalog')).json.jobs[0].status, 'running');
  const still = await request('POST', 'preview', { id: clip.id, settings, time: 1 });
  assert.equal(still.status, 200, still.json?.error);
  assert.equal((await request('GET', 'preview-image?id=' + still.json.id)).body.readUInt16BE(0), 0xffd8);
  const done = await finish(request, job.id);
  assert.equal(done.status, 'completed', done.error);
  await fs.rm(done.outputDir, { recursive: true, force: true });
}));

test('plan and copying follow pieces, speed, framing and text', () => {
  const edit = { start: 1, end: 9, segments: [{ start: 1, end: 3, speed: 1 }, { start: 5, end: 9, speed: 2 }], zones: [{ x: .1, y: .1, w: .2, h: .2 }], zoneSpace: 'source', strength: 20, frame: { x: .3, y: .5, zoom: 1.5 }, texts: [{ id: 'a', text: 'A' }], time: 2 };
  const plan = P.planBatch({ settings: { mode: 'clean', formats: ['9:16'], tailmix: true, tailSeconds: 10 }, inputs: [{ id: 'v', name: 'v.mp4', duration: 10 }], edits: { v: edit }, tails: ['t'] });
  assert.equal(plan.items[0].length, 14, '2 s + 4 s at double speed + 10 s of tails');
  const all = P.copyEdit(edit, 6, { trim: true, zones: true, frame: true, texts: true });
  assert.deepEqual(all.segments, [{ start: 1, end: 3, speed: 1 }, { start: 5, end: 6, speed: 2 }]);
  assert.deepEqual([all.start, all.end, all.zoneSpace, all.frame.zoom, all.texts.length], [1, 6, 'source', 1.5, 1]);
  const cutOnly = P.copyEdit(edit, 20, { trim: true, zones: false }, { start: 0, end: 20, zones: [], texts: [{ id: 'b', text: 'B' }], frame: { x: .5, y: .5, zoom: 2 } });
  assert.deepEqual([cutOnly.segments.length, cutOnly.texts[0].text, cutOnly.frame.zoom], [2, 'B', 2]);
  assert.equal(P.copyEdit({ start: 0, end: 2, zones: [] }, 20, { trim: true, zones: false }, all).segments, undefined, 'a plain cut replaces the pieces');
});
