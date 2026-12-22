'use strict';
// What people read when something goes wrong: plain words with the next step, the original text only in the job's log.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { Readable } = require('node:stream');
const { createFixtures, fixtures, root } = require('./creo-fixtures.cjs');
const { createCreoAPI } = require('../src/server/creo-api.cjs');
const { Engine } = require('../src/server/creo-engine.cjs');
const { reason, plain, details } = require('../src/server/creo-errors.cjs');
const { move } = require('../src/server/creo-files.cjs');

const system = (code, message) => Object.assign(Error(message), { code });
/** Codes, addresses in memory, English phrases of FFmpeg and Node. */
const raw = /E[A-Z]{4,}\b|0x[\da-f]+|FFmpeg:|moov|Invalid data|no such file/;

test('system and FFmpeg errors are told in plain words, our own messages stay as they are', () => {
  for (const [error, short] of [
    [system('EBUSY', "EBUSY: resource busy or locked, unlink 'C:\\Видео\\клип.mp4'"), 'файл занят другой программой'],
    [system('EPERM', "EPERM: operation not permitted, mkdir 'X:\\Готовое'"), 'нет доступа к файлу или папке'],
    [system('ENOSPC', 'ENOSPC: no space left on device, write'), 'на диске закончилось место'],
    [Error('FFmpeg: [out#0/mp4 @ 0x55d0] Error writing trailer: No space left on device'), 'на диске закончилось место'],
    [system('ENOENT', "ENOENT: no such file or directory, stat 'E:\\Видео'"), 'файл или папка не найдены'],
    [system('ENOENT', 'spawn C:\\CreoMaker\\ffmpeg.exe ENOENT'), 'не найден FFmpeg'],
    [system('UNKNOWN', 'spawn UNKNOWN'), 'антивирус или система не дают запустить FFmpeg'],
    [system('ENOTFOUND', 'getaddrinfo ENOTFOUND github.com'), 'нет связи с сервером'],
    [Error('FFmpeg: [mov,mp4 @ 0x55e1] moov atom not found\nклип.mp4: Invalid data found when processing input'), 'файл повреждён или скачан не до конца'],
    [Error('FFmpeg: Decoder (codec av1) not found for input stream #0:0'), 'этот формат файла не поддерживается']
  ]) {
    assert.equal(reason(error), short);
    assert.ok(plain(error).toLowerCase().startsWith(short.toLowerCase() + '. '), plain(error));
    assert.doesNotMatch(plain(error), raw);
    assert.deepEqual(details(error), [error.message], 'the original goes to the log');
  }
  const own = Error('В файле нет нужного видео или аудио потока.');
  assert.equal(plain(own), own.message);
  assert.equal(reason(own), 'в файле нет нужного видео или аудио потока');
  assert.deepEqual(details(own), []);
  assert.equal(reason(Error('FFmpeg: [h264 @ 0x55d0] first\nlast line')), 'last line', 'an unknown one keeps its last line');
  assert.match(plain(new TypeError("Cannot read properties of undefined (reading 'x')")), /^Внутренняя ошибка/);
});

test('a broken file gives its reason on import and in the export', { timeout: 120000 }, async () => {
  await createFixtures();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'creo-errors-')), api = createCreoAPI(root, { dataDir: path.join(dir, 'data'), assetRoot: path.join(dir, 'assets'), libraryDir: path.join(dir, 'library'), desktop: true });
  let token = '';
  const request = async (method, route, data) => {
    const req = Object.assign(Readable.from(data ? [Buffer.from(JSON.stringify(data))] : []), { method, headers: { host: '127.0.0.1', 'x-creo-token': token } });
    let status = 200, body = '';
    await api.handle(req, { writeHead(code) { status = code; }, end(text) { body = text; }, on() {} }, new URL('http://127.0.0.1/api/creo/' + route));
    return { status, json: JSON.parse(body) };
  };
  const finish = async id => { for (;;) { const job = (await request('GET', 'catalog')).json.jobs.find(j => j.id === id); if (!['queued', 'running'].includes(job.status)) return job; await new Promise(done => setTimeout(done, 50)); } };
  try {
    token = (await request('GET', 'session')).json.token;
    const file = name => path.join(dir, name), link = async name => (await request('POST', 'link', { kind: 'inputs', path: file(name) }));
    await fs.writeFile(file('text.mp4'), 'not a video');
    const refused = await link('text.mp4');
    assert.deepEqual([refused.status, refused.json], [400, { error: 'Файл повреждён или скачан не до конца. Скачайте или сохраните его ещё раз.', reason: 'файл повреждён или скачан не до конца' }]);

    const ids = {};
    for (const name of ['good.mp4', 'broken.mp4']) { await fs.copyFile(path.join(fixtures, 'source.mp4'), file(name)); ids[name] = (await link(name)).json.id; }
    await fs.writeFile(file('broken.mp4'), 'overwritten after it was added');
    const settings = { mode: 'clean', formats: ['1:1'], resolution: 720, tailmix: false, musicMix: false, signalChange: false, verifyResults: false, acceleration: 'cpu' };
    const run = async names => finish((await request('POST', 'jobs', { settings, inputs: names.map(name => ids[name]), tails: [], intros: [], music: [], tailMusic: [], edits: {} })).json.id);
    const alone = await run(['broken.mp4']);
    assert.deepEqual([alone.status, alone.error, alone.label], ['failed', refused.json.error, 'Экспорт не удался.']);
    assert.ok(alone.logs.some(line => /moov atom not found/.test(line.text)), 'the log keeps what FFmpeg said');
    const pair = await run(['good.mp4', 'broken.mp4']);
    assert.deepEqual([pair.status, pair.outputs.length, pair.error, pair.label], ['failed', 1, 'Не удалось обработать 1 из 2: «broken.mp4» (файл повреждён или скачан не до конца). Остальные файлы сохранены.', 'Экспорт завершён с ошибкой.']);
    assert.ok(pair.logs.some(line => /^broken\.mp4: .*moov atom not found/s.test(line.text)));
  } finally { await api.close(); await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
});

test('a finished file gets its place once another program stops reading it', { timeout: 60000 }, async () => {
  await createFixtures();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'creo-move-')), from = path.join(dir, 'part.mp4'), to = path.join(dir, 'clip.mp4');
  await fs.copyFile(path.join(fixtures, 'source.mp4'), from);
  // On Windows a file cannot be renamed while FFmpeg has it open.
  const other = spawn(new Engine(root).ffmpeg, ['-v', 'error', '-re', '-stream_loop', '-1', '-i', from, '-progress', 'pipe:1', '-f', 'null', '-'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    await once(other.stdout, 'data');
    if (process.platform === 'win32') await assert.rejects(fs.rename(from, to), /EBUSY|EPERM|EACCES/);
    setTimeout(() => other.kill(), 500);
    await move(from, to);
    assert.deepEqual(await fs.readdir(dir), ['clip.mp4']);
  } finally { other.kill(); await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
});
