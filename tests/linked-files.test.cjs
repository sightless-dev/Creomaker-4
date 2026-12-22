'use strict';
// Desktop: files are linked in place (no copy) and results go next to the source by default.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { Readable } = require('node:stream');
const { createCreoAPI } = require('../src/server/creo-api.cjs');
const { defaults } = require('../src/server/creo-engine.cjs');

const probe = { width: 320, height: 240, duration: 2, audio: true, video: true };
function stubEngine() {
  return {
    ffmpeg: __filename, ffprobe: __filename,
    async probe(file) { if (!fs.existsSync(file)) throw Error('no file'); return probe; },
    async hardware() { return { available: [], preferred: 'libx264' }; },
    async process(request, resolveMedia, outDir) {
      await fsp.mkdir(outDir, { recursive: true });
      const outputs = [];
      for (const id of request.inputs) {
        const name = path.parse(resolveMedia(id).name).name + '_out.mp4';
        await fsp.writeFile(path.join(outDir, name), 'x');
        outputs.push({ name, width: 320, height: 240, size: 1 });
      }
      return outputs;
    }
  };
}

function client(api) {
  let token = '';
  return async function request(method, route, data, rawBody) {
    if (!token) {
      await api.handle({ method: 'GET', headers: { host: '127.0.0.1' } }, { writeHead() {}, end(d) { token = JSON.parse(d).token; } }, new URL('http://127.0.0.1/api/creo/session'));
    }
    const req = Readable.from(rawBody ? [rawBody] : data ? [Buffer.from(JSON.stringify(data))] : []);
    req.method = method;
    req.headers = { host: '127.0.0.1', 'x-creo-token': token };
    let status = 200, body = '';
    const res = { writeHead(code) { status = code; this.headersSent = true; return this; }, end(d) { if (d) body += d; }, write(d) { body += d; return true; }, on() {}, headersSent: false };
    await api.handle(req, res, new URL('http://127.0.0.1/api/creo/' + route));
    return { status, json: body ? JSON.parse(body) : null };
  };
}

const waitIdle = async (request, ids) => {
  for (let i = 0; i < 100; i++) {
    const cat = await request('GET', 'catalog');
    // A split job also queues siblings: wait until nothing is running so the next start is not refused.
    if (ids.every(id => cat.json.jobs.find(j => j.id === id)?.status === 'completed') && !cat.json.jobs.some(j => ['queued', 'running'].includes(j.status))) return cat.json;
    await new Promise(r => setTimeout(r, 20));
  }
  throw Error('jobs did not finish');
};

test('desktop links files in place, keeps them across restarts and saves results next to the source', async () => {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'creo-linked-'));
  try {
    const dataDir = path.join(tmp, 'data');
    const srcA = path.join(tmp, 'Shoot A'), srcB = path.join(tmp, 'Shoot B');
    await fsp.mkdir(srcA); await fsp.mkdir(srcB);
    const a = path.join(srcA, 'clip-a.mp4'), b = path.join(srcB, 'clip-b.mp4');
    await fsp.writeFile(a, 'aaaa'); await fsp.writeFile(b, 'bbbb');

    let api = createCreoAPI(tmp, { dataDir, libraryDir: path.join(tmp, 'library'), engine: stubEngine(), desktop: true });
    let request = client(api);
    const cat = await request('GET', 'catalog');
    assert.equal(cat.json.linkFiles, true);
    assert.equal(cat.json.outputMode, 'beside', 'desktop saves next to the source by default');

    const la = await request('POST', 'link', { kind: 'inputs', path: a });
    assert.equal(la.status, 201);
    assert.equal(la.json.linked, true);
    assert.equal(la.json.location, a);
    assert.equal(la.json.missing, false);
    assert.deepEqual(await fsp.readdir(path.join(dataDir, 'uploads')), [], 'nothing is copied');
    const again = await request('POST', 'link', { kind: 'inputs', path: a });
    assert.equal(again.json.id, la.json.id, 'linking the same file twice reuses the entry');
    const lb = await request('POST', 'link', { kind: 'inputs', path: b });

    assert.equal((await request('POST', 'link', { kind: 'inputs', path: 'relative.mp4' })).status, 400);
    assert.equal((await request('POST', 'link', { kind: 'music', path: a })).status, 400, 'wrong group is rejected');
    assert.equal((await request('POST', 'link', { kind: 'inputs', path: path.join(srcA, 'nope.mp4') })).status, 400);

    // One source folder: one job, results in <source>/CreoMaker/<job>.
    const settings = { ...defaults, mode: 'unique', copies: 1 };
    const single = await request('POST', 'jobs', { settings, inputs: [la.json.id], tails: [], intros: [], music: [], tailMusic: [], edits: {} });
    assert.equal(single.status, 202);
    assert.equal(single.json.split, 1);
    assert.equal(path.dirname(single.json.outputDir), path.join(srcA, 'CreoMaker'));
    // Two source folders: split into two jobs, each next to its own source.
    const split = await request('POST', 'jobs?queue=1', { settings, inputs: [la.json.id, lb.json.id], tails: [], intros: [], music: [], tailMusic: [], edits: {} });
    assert.equal(split.status, 202);
    assert.equal(split.json.split, 2);
    const done = await waitIdle(request, [single.json.id, split.json.id]);
    const dirs = done.jobs.filter(j => j.id !== single.json.id).map(j => path.dirname(j.outputDir)).sort();
    assert.deepEqual(dirs, [path.join(srcA, 'CreoMaker'), path.join(srcB, 'CreoMaker')]);
    assert.ok(fs.existsSync(path.join(single.json.outputDir, 'clip-a_out.mp4')));

    // Switch back to the output folder.
    assert.equal((await request('POST', 'set-output-mode', { mode: 'folder' })).json.outputMode, 'folder');
    const inFolder = await request('POST', 'jobs', { settings, inputs: [la.json.id], tails: [], intros: [], music: [], tailMusic: [], edits: {} });
    assert.equal(path.dirname(inFolder.json.outputDir), path.resolve(done.outputRoot));
    await waitIdle(request, [inFolder.json.id]);
    await request('POST', 'set-output-mode', { mode: 'beside' });

    // A moved file is kept, marked missing, refused for processing and can be pointed to again.
    const moved = path.join(srcB, 'clip-a-renamed.mp4');
    await fsp.rename(a, moved);
    api.close?.();
    api = createCreoAPI(tmp, { dataDir, libraryDir: path.join(tmp, 'library'), engine: stubEngine(), desktop: true });
    request = client(api);
    const after = await request('GET', 'catalog');
    assert.equal(after.json.outputMode, 'beside', 'mode survives a restart');
    const entry = after.json.media.find(m => m.id === la.json.id);
    assert.equal(entry.missing, true);
    const refused = await request('POST', 'jobs', { settings, inputs: [la.json.id], tails: [], intros: [], music: [], tailMusic: [], edits: {} });
    assert.equal(refused.status, 400);
    assert.match(refused.json.error, /не найден/);
    const relinked = await request('POST', 'relink', { id: la.json.id, path: moved });
    assert.equal(relinked.json.missing, false);
    assert.equal(relinked.json.location, moved);
    assert.equal(relinked.json.name, 'clip-a-renamed.mp4');
    api.close?.();
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true });
  }
});

test('browser build never accepts paths; copied files can be deleted to free space', async () => {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'creo-linked-'));
  try {
    const dataDir = path.join(tmp, 'data'), src = path.join(tmp, 'clip.mp4');
    await fsp.writeFile(src, 'data');
    const api = createCreoAPI(tmp, { dataDir, engine: stubEngine(), desktop: false });
    const request = client(api);
    const cat = await request('GET', 'catalog');
    assert.equal(cat.json.linkFiles, false);
    assert.equal(cat.json.outputMode, 'folder');
    assert.equal((await request('POST', 'link', { kind: 'inputs', path: src })).status, 400);
    assert.equal((await request('POST', 'set-output-mode', { mode: 'beside' })).status, 400);

    const up = await request('POST', 'upload?kind=inputs&name=clip.mp4', null, Buffer.from('12345'));
    assert.equal(up.status, 201);
    assert.equal((await fsp.readdir(path.join(dataDir, 'uploads'))).length, 1);
    const gone = await request('POST', 'forget-media', { ids: [up.json.id] });
    assert.deepEqual(gone.json, { ok: true, removed: 1, freed: 5, held: 0, busy: [], kept: [] });
    assert.deepEqual(await fsp.readdir(path.join(dataDir, 'uploads')), []);
    assert.ok(fs.existsSync(src), 'the original is never touched');
    assert.equal((await request('GET', 'catalog')).json.media.some(m => m.id === up.json.id), false);
    api.close?.();
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true });
  }
});

test('many files linked at once: one entry per file, all of them survive a restart', async () => {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'creo-linked-many-'));
  try {
    const files = Array.from({ length: 30 }, (_, i) => path.join(tmp, 'clip-' + i + '.mp4'));
    await Promise.all(files.map(file => fsp.writeFile(file, 'x')));
    const open = () => createCreoAPI(tmp, { dataDir: path.join(tmp, 'data'), libraryDir: path.join(tmp, 'library'), engine: { ...stubEngine(), async probe() { await new Promise(r => setTimeout(r, 5)); return probe; } }, desktop: true });
    const request = client(open());
    await request('GET', 'catalog');
    const added = await Promise.all([...files, files[0], files[1]].map(file => request('POST', 'link', { kind: 'inputs', path: file })));
    assert.ok(added.every(r => [200, 201].includes(r.status)));
    assert.equal(added[30].json.id, added[0].json.id, 'the same file twice at the same time');
    assert.equal(added[31].json.id, added[1].json.id);
    const again = await client(open())('GET', 'catalog');
    assert.deepEqual(again.json.media.filter(m => m.kind === 'inputs').map(m => m.location).sort(), [...files].sort());
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true });
  }
});

test('the list keeps the order in which files were added, whichever was read first', async () => {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'creo-linked-order-')), library = path.join(tmp, 'library');
  try {
    const files = ['b', 'c', 'a'].map(name => path.join(tmp, name + '.mp4')), songs = path.join(library, 'Музыка');
    await fsp.mkdir(songs, { recursive: true });
    await Promise.all([...files, path.join(songs, '10.mp3'), path.join(songs, '9.mp3')].map(file => fsp.writeFile(file, path.basename(file))));
    // The first file takes the longest to read.
    const engine = { ...stubEngine(), async probe(file) { await new Promise(r => setTimeout(r, [30, 15, 0][files.indexOf(file)])); return probe; } };
    const open = () => client(createCreoAPI(tmp, { dataDir: path.join(tmp, 'data'), libraryDir: library, engine, desktop: true })), request = open();
    const names = async (ask, kind) => (await ask('GET', 'catalog')).json.media.filter(m => m.kind === kind).map(m => m.name);
    await request('GET', 'catalog');
    await Promise.all(files.map((file, i) => request('POST', 'link', { kind: 'inputs', path: file, at: 1000 + i })));
    assert.deepEqual(await names(request, 'inputs'), ['b.mp4', 'c.mp4', 'a.mp4']);
    await request('POST', 'link', { kind: 'inputs', path: files[0] });
    assert.deepEqual(await names(open(), 'inputs'), ['c.mp4', 'a.mp4', 'b.mp4'], 'a file added again stands with the last ones, also after a restart');
    assert.deepEqual(await names(request, 'music'), ['9.mp3', '10.mp3'], 'the library goes by name');
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true });
  }
});

/** A program with an empty data folder. `engine` replaces parts of the stub, `upload` adds a copy, `reopen` starts the program again. */
async function program(run, engine = {}) {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'creo-trash-')), dataDir = path.join(tmp, 'data');
  const uploads = () => fsp.readdir(path.join(dataDir, 'uploads')).then(names => names.length);
  let api, request;
  const open = async () => {
    api?.close?.();
    api = createCreoAPI(tmp, { dataDir, libraryDir: path.join(tmp, 'library'), engine: { ...stubEngine(), ...engine }, desktop: true });
    request = client(api);
    return (await request('GET', 'catalog')).json;
  };
  await open();
  try {
    await run({
      tmp, uploads, reopen: open, request: (...args) => request(...args),
      upload: async name => (await request('POST', 'upload?kind=inputs&name=' + name, null, Buffer.from('12345'))).json.id,
      names: async () => (await request('GET', 'catalog')).json.media.filter(m => !m.forgotten).map(m => m.name)
    });
  } finally {
    api.close?.();
    await fsp.rm(tmp, { recursive: true, force: true });
  }
}
/** Files whose path passes `held` cannot be deleted, as on Windows while another program has them open. */
function lockFiles(t, held) {
  const unlink = fsp.unlink;
  t.mock.method(fsp, 'unlink', async file => {
    if (held(file)) throw Object.assign(Error('EBUSY: resource busy or locked, unlink \'' + file + '\''), { code: 'EBUSY' });
    return unlink(file);
  });
}

test('a copy that another program holds does not stop the rest and is deleted at the next start', t => program(async ({ request, upload, uploads, names, reopen }) => {
  const ids = [await upload('a.mp4'), await upload('b.mp4'), await upload('c.mp4')];
  let locked = true;
  lockFiles(t, file => locked && path.basename(file).startsWith(ids[1]));
  const { status, json } = await request('POST', 'forget-media', { ids });
  assert.equal(status, 200, 'a locked file is not an error');
  assert.deepEqual(json, { ok: true, removed: 3, freed: 10, held: 1, busy: [], kept: [] });
  assert.equal(await uploads(), 1);
  assert.deepEqual(await names(), [], 'the locked copy does not come back to the list');
  const refused = await request('POST', 'jobs', { settings: { ...defaults, mode: 'unique', copies: 1 }, inputs: [ids[1]], tails: [], intros: [], music: [], tailMusic: [], edits: {} });
  assert.equal(refused.status, 400);
  assert.match(refused.json.error, /больше нет/);

  const still = await reopen();
  assert.equal(still.media.length, 0, 'nor after a restart');
  await new Promise(resolve => setTimeout(resolve, 1200));
  assert.equal(await uploads(), 1, 'still locked');
  locked = false;
  await reopen();
  for (let i = 0; i < 40 && await uploads(); i++) await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(await uploads(), 0, 'deleted once nothing holds it');
}));

test('own reading of a copy is ended before it is deleted', async t => {
  const reading = new Set(), name = target => path.basename(target);
  lockFiles(t, target => reading.has(name(target)));
  await program(async ({ request, upload, uploads }) => {
    const id = await upload('a.mp4');
    reading.add(id + '.mp4');
    const { json } = await request('POST', 'forget-media', { ids: [id] });
    assert.deepEqual([json.held, json.freed, await uploads()], [0, 5, 0]);
  }, { async release(target) { reading.delete(name(target)); } });
});

test('files of a running export stay until it ends; its links can be repeated after they are deleted', async () => {
  let finish;
  const running = new Promise(resolve => { finish = resolve; }), make = stubEngine().process;
  await program(async ({ tmp, request, upload, uploads, names }) => {
    const source = path.join(tmp, 'clip.mp4');
    await fsp.writeFile(source, 'x');
    const link = () => request('POST', 'link', { kind: 'inputs', path: source }).then(r => r.json);
    const copy = await upload('a.mp4'), spare = await upload('b.mp4'), linked = (await link()).id;
    await request('POST', 'set-output-mode', { mode: 'folder' });
    const job = (await request('POST', 'jobs', { settings: { ...defaults, mode: 'unique', copies: 1 }, inputs: [copy, linked], tails: [], intros: [], music: [], tailMusic: [], edits: {} })).json;

    const during = (await request('POST', 'forget-media', { ids: [copy, spare, linked] })).json;
    assert.deepEqual({ ...during, busy: during.busy.sort() }, { ok: true, removed: 1, freed: 5, held: 0, busy: [copy, linked].sort(), kept: [] });
    assert.equal(await uploads(), 1);
    finish();
    await waitIdle(request, [job.id]);

    const after = (await request('POST', 'forget-media', { ids: [copy, linked] })).json;
    assert.deepEqual(after, { ok: true, removed: 2, freed: 5, held: 0, busy: [], kept: [linked] });
    assert.deepEqual([await uploads(), await names()], [0, []]);
    assert.ok(fs.existsSync(source), 'the original is never touched');
    // The copy is gone for good; the link still works for the finished job and comes back under its old id.
    const saved = (await request('GET', 'job-request?id=' + job.id)).json;
    assert.equal((await request('POST', 'jobs', saved)).status, 400);
    const again = await request('POST', 'jobs', { ...saved, inputs: [linked] });
    assert.equal(again.status, 202);
    await waitIdle(request, [again.json.id]);
    assert.equal((await link()).id, linked);
    assert.deepEqual(await names(), ['clip.mp4']);
  }, { async process(...args) { await running; return make(...args); } });
});

test('a linked file is read again only after it was replaced on the disk', async () => {
  let probes = 0;
  await program(async ({ tmp, request }) => {
    const source = path.join(tmp, 'clip.mp4'), link = () => request('POST', 'link', { kind: 'inputs', path: source }).then(r => r.json);
    await fsp.writeFile(source, 'x');
    const first = await link();
    assert.deepEqual([(await link()).id, probes], [first.id, 1]);
    await fsp.writeFile(source, 'y');
    await fsp.utimes(source, new Date(), new Date(Date.now() + 5000));
    assert.deepEqual([(await link()).id, probes], [first.id, 2]);
  }, { async probe() { probes++; return probe; } });
});
