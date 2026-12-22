'use strict';
// The new program code takes the place of the old one, also while an antivirus still reads the new files.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createFixtures, fixtures, root } = require('./creo-fixtures.cjs');
const { Engine } = require('../src/server/creo-engine.cjs');
const { replaceFolder } = require('../desktop/files.cjs');

/** Two folders: the old code with a file that the new one does not have, and the new code with a clip to hold on to. */
async function folders(run) {
  await createFixtures();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'creo-replace-')), from = path.join(dir, 'app.new'), to = path.join(dir, 'app');
  await fs.mkdir(path.join(to, 'old'), { recursive: true }); await fs.writeFile(path.join(to, 'old', 'gone.js'), 'old');
  await fs.mkdir(path.join(from, 'src'), { recursive: true }); await fs.writeFile(path.join(from, 'server.cjs'), 'new');
  await fs.copyFile(path.join(fixtures, 'source.mp4'), path.join(from, 'src', 'clip.mp4'));
  const children = [];
  // FFmpeg reads the clip without letting others rename its folder, as some antivirus programs do.
  const hold = async () => {
    const child = spawn(new Engine(root).ffmpeg, ['-v', 'error', '-re', '-stream_loop', '-1', '-i', path.join(from, 'src', 'clip.mp4'), '-progress', 'pipe:1', '-f', 'null', '-'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    children.push(child); await once(child.stdout, 'data');
    if (process.platform === 'win32') await assert.rejects(fs.rename(from, to + '.x'), /EBUSY|EPERM|EACCES/);
    return child;
  };
  try {
    await run({ from, to, hold });
    assert.deepEqual((await fs.readdir(to, { recursive: true })).sort(), ['server.cjs', 'src', path.join('src', 'clip.mp4')], 'exactly the new code');
    assert.equal(await fs.readFile(path.join(to, 'server.cjs'), 'utf8'), 'new');
  } finally {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) { child.kill(); await once(child, 'close'); }
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

test('new code replaces the old one', () => folders(({ from, to }) => replaceFolder(from, to)));
test('files that are read for a moment only delay it', { timeout: 60000 }, () => folders(async ({ from, to, hold }) => {
  const reader = await hold();
  setTimeout(() => reader.kill(), 600);
  await replaceFolder(from, to);
  await assert.rejects(fs.access(from), 'the folder was moved');
}));
test('files that stay open are copied', { timeout: 60000 }, () => folders(async ({ from, to, hold }) => {
  await hold();
  await replaceFolder(from, to);
}));
