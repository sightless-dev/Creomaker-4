'use strict';
// The user's library is one visible folder with a subfolder per group; files dropped there show up in the app.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { Readable } = require('node:stream');
const { createCreoAPI } = require('../src/server/creo-api.cjs');

function stubEngine() {
  return {
    ffmpeg: __filename, ffprobe: __filename,
    async probe(file) { if (!fs.existsSync(file)) throw Error('no file'); return { width: 320, height: 240, duration: 2, audio: true, video: true }; },
    async hardware() { return { available: [], preferred: 'libx264' }; }
  };
}

function client(api) {
  let token = '';
  return async function request(method, route, data) {
    if (!token) {
      await api.handle({ method: 'GET', headers: { host: '127.0.0.1' } }, { writeHead() {}, end(d) { token = JSON.parse(d).token; } }, new URL('http://127.0.0.1/api/creo/session'));
    }
    const req = Readable.from(data ? [Buffer.from(JSON.stringify(data))] : []);
    req.method = method;
    req.headers = { host: '127.0.0.1', 'x-creo-token': token };
    let status = 200, body = '';
    const res = { writeHead(code) { status = code; this.headersSent = true; return this; }, end(d) { if (d) body += d; }, write(d) { body += d; return true; }, on() {}, headersSent: false };
    await api.handle(req, res, new URL('http://127.0.0.1/api/creo/' + route));
    return { status, json: body ? JSON.parse(body) : null };
  };
}

test('library folder is created with one subfolder per group and its files appear in the library', async () => {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'creo-userlib-'));
  try {
    const libraryDir = path.join(tmp, 'Моя медиатека');
    const assetRoot = path.join(tmp, 'assets');
    await fsp.mkdir(path.join(assetRoot, 'Tails'), { recursive: true });
    await fsp.writeFile(path.join(assetRoot, 'Tails', 'builtin-tail.mp4'), 'bbbb');
    const api = createCreoAPI(tmp, { dataDir: path.join(tmp, 'data'), assetRoot, libraryDir, engine: stubEngine() });
    const request = client(api);

    const cat = await request('GET', 'catalog');
    assert.equal(cat.json.libraryDir, libraryDir);
    for (const name of ['Хвосты', 'Вставки', 'Музыка', 'Музыка для хвостов']) assert.ok(fs.statSync(path.join(libraryDir, name)).isDirectory(), name);

    await fsp.writeFile(path.join(libraryDir, 'Хвосты', 'my-tail.mp4'), 'tttt');
    await fsp.writeFile(path.join(libraryDir, 'Музыка', 'track.mp3'), 'mmmm');
    await fsp.writeFile(path.join(libraryDir, 'Хвосты', 'notes.txt'), 'skip');
    const lib = await request('GET', 'library');
    const byName = Object.fromEntries(lib.json.map(item => [item.name, item]));
    assert.equal(byName['my-tail.mp4'].kind, 'tails');
    assert.equal(byName['my-tail.mp4'].source, 'folder/Хвосты');
    assert.equal(byName['track.mp3'].kind, 'music');
    assert.equal(byName['builtin-tail.mp4'].source, 'assets/Tails');
    assert.equal(byName['notes.txt'], undefined);

    await fsp.unlink(path.join(libraryDir, 'Хвосты', 'my-tail.mp4'));
    const after = await request('GET', 'library');
    assert.ok(!after.json.some(item => item.name === 'my-tail.mp4'), 'a removed file leaves the library');

    const bad = await request('POST', 'open-library-folder', { kind: 'nope' });
    assert.equal(bad.status, 400);
    api.close();
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true });
  }
});
