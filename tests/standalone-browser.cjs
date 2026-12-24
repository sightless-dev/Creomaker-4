'use strict';
/* The whole interface in a real browser, against the real server and FFmpeg: safety, layout, montage, export.
   Not part of `npm test`, because it needs Playwright with Chromium (or an installed Chrome):
     node tests/standalone-browser.cjs [folder for screenshots]
   CREO_BROWSER_PACKAGES points to another node_modules with Playwright. */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { Engine } = require('../src/server/creo-engine.cjs');
const { chromium } = require(process.env.CREO_BROWSER_PACKAGES ? path.join(process.env.CREO_BROWSER_PACKAGES, 'playwright') : 'playwright');

const root = path.resolve(__dirname, '..'), shots = process.argv[2];
const freePort = () => new Promise(resolve => {
  const server = net.createServer();
  server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
});
/* A picture for the comparison of the viewer with the finished file: 36×64 averaged colours. */
const GRID = [36, 64];

(async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'creomaker-web-'));
  const assets = path.join(temp, 'assets'), data = path.join(temp, 'data'), music = path.join(assets, 'music'), tails = path.join(assets, 'Tails');
  await Promise.all([music, tails].map(folder => fs.mkdir(folder, { recursive: true })));
  const engine = new Engine(root), clip = path.join(temp, 'clip.mp4');
  // Three seconds; the square is red, then green, then blue, so a wrong moment is a wrong colour.
  const square = (color, from) => `drawbox=x=280:y=120:w=80:h=120:color=${color}:t=fill:enable='between(t,${from},${from + 0.999})'`;
  await engine.run('ffmpeg', ['-y', '-f', 'lavfi', '-i', `smptebars=size=640x360:rate=30:duration=3,${square('red', 0)},${square('lime', 1)},${square('blue', 2)},format=yuv420p`, '-f', 'lavfi', '-i', 'sine=frequency=550:duration=3', '-c:v', 'libx264', '-crf', '12', '-c:a', 'aac', '-shortest', clip]);
  await engine.run('ffmpeg', ['-y', '-i', clip, '-vn', path.join(music, 'track.m4a')]);
  const addTails = async () => {
    for (const name of ['tail 1.mp4', 'tail 2.mp4']) await fs.copyFile(clip, path.join(tails, name));
    await fs.appendFile(path.join(tails, 'tail 2.mp4'), Buffer.alloc(8)); // another size, so another file for the library
  };
  await fs.copyFile(clip, path.join(music, 'ignore-video.mp4'));
  const pending = { id: 'pending-fixture', status: 'running', createdAt: '2000-01-01', mode: 'unique', progress: 0.9, logs: [], outputs: [{ name: '001_old.mp4', verification: { status: 'pending' } }] };
  await fs.mkdir(path.join(data, 'results', pending.id), { recursive: true });
  await fs.writeFile(path.join(data, 'results', pending.id, 'job.json'), JSON.stringify(pending));

  const port = await freePort(), base = 'http://127.0.0.1:' + port;
  const child = spawn(process.execPath, ['server.cjs'], { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CREOMAKER_PORT: String(port), CREO_DATA_DIR: data, CREO_ASSET_DIR: assets, CREO_LIBRARY_DIR: path.join(temp, 'library') } });
  let log = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { log += chunk; });
  // Scrollbars take up room in the real window, so they are shown here too.
  const options = { args: ['--autoplay-policy=no-user-gesture-required'], ignoreDefaultArgs: ['--hide-scrollbars'] };
  const browser = await chromium.launch(options).catch(() => chromium.launch({ ...options, channel: 'chrome' }));
  const external = [], errors = [];
  let page;
  try {
    for (let i = 0; i < 100 && !await fetch(base + '/api/health').then(r => r.ok, () => false); i++) await new Promise(r => setTimeout(r, 100));
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== base && !/^(data|blob):/.test(url.protocol)) { external.push(url.origin); return route.abort(); }
      return route.continue();
    });
    page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error' && /Content Security Policy|Refused to/i.test(message.text())) errors.push(message.text()); });
    const text = selector => page.textContent(selector), count = selector => page.locator(selector).count();
    const shot = async name => { if (shots) { await fs.mkdir(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, name + '.png') }); } };
    const total = async () => { const [m, s] = (await text('#cm-position')).split(' / ')[1].split(':'); return m * 60 + parseFloat(s.replace(',', '.')); };
    const until = async (check, what) => { for (let i = 0; i < 100; i++) { if (await check()) return; await page.waitForTimeout(50); } assert.fail(what); };
    /** Clicks the ruler over the first piece of the montage strip: 0 is its start, 1 its end. */
    const seek = async (part, piece = 0) => {
      const clipBox = await page.locator('.tl-clip.is-main').nth(piece).boundingBox(), ruler = await page.locator('.tl-ruler').boundingBox();
      await page.mouse.click(clipBox.x + clipBox.width * part, ruler.y + 8);
    };
    const view = () => page.evaluate(([w, h]) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(document.getElementById('ed-canvas'), 0, 0, w, h); return [...x.getImageData(0, 0, w, h).data]; }, GRID);
    /** Colour of the coloured square in the viewer: the biggest channel at the middle of the frame. */
    const colour = async () => { const p = await view(), at = (Math.floor(GRID[1] / 2) * GRID[0] + GRID[0] / 2) * 4; return ['red', 'green', 'blue'][[p[at], p[at + 1], p[at + 2]].indexOf(Math.max(p[at], p[at + 1], p[at + 2]))]; };

    await page.goto(base);
    await page.locator('#cm-ffmpeg').filter({ hasText: /готов/i }).waitFor();

    /* ---------- An empty window ---------- */
    const pick = page.locator('button:visible', { hasText: 'Выбрать файлы' });
    assert.deepEqual([await page.isVisible('#cm-preview-empty'), await pick.count()], [true, 1]);
    assert.equal(await page.isDisabled('#cm-run'), true);
    // A fresh install has no tails yet: they are off and do not block an export. With the first ones they are on again.
    assert.equal(await page.isChecked('#cm-tailmix'), false, 'tails rest while there are none');
    await page.evaluate(() => document.getElementById('cm-tailmix').click());
    assert.equal(await page.isVisible('#cm-library'), true, 'the switch leads to the library');
    assert.equal(await page.isChecked('#cm-tailmix'), false);
    await addTails();
    await page.click('#cm-library-refresh');
    await until(() => page.isChecked('#cm-tailmix'), 'tails are on once the library has them');
    assert.equal(await count('#cm-tails-list input:checked'), 2, 'all tails of the new library are chosen');
    await page.click('.rail-btn[data-app-view="edit"]');
    assert.equal(await count('#cm-tails-list [data-track-id]'), 2);
    assert.equal(await count('#cm-music-list [data-track-id]'), 1, 'a video in the music folder is not music');
    assert.deepEqual(await page.$$eval('#cm-formats input:checked', inputs => inputs.map(input => input.dataset.format)), ['9:16', '1:1']);
    assert.equal(await page.getAttribute('[data-resolution="1080"]', 'aria-checked'), 'true');
    await shot('empty');

    /* ---------- Safety ---------- */
    const status = async route => (await page.request.get(base + route)).status();
    assert.equal(await status('/src/server/creo-engine.cjs'), 404);
    assert.equal(await status('/data/library.json'), 404);
    assert.equal(await status('/api/creo/catalog'), 401);
    const { token } = await (await page.request.get(base + '/api/creo/session')).json(), headers = { 'X-Creo-Token': token };
    const catalog = async () => (await page.request.get(base + '/api/creo/catalog', { headers })).json();
    const old = (await catalog()).jobs.find(job => job.id === pending.id);
    assert.equal(old.status, 'interrupted', 'a job cut off by a crash does not look running');
    assert.equal(old.outputs[0].verification.status, 'unavailable');

    /* ---------- Montage ---------- */
    await page.setInputFiles('#cm-pick-inputs', clip);
    await page.locator('#cm-files [data-media-id]').waitFor();
    await page.click('label:has(#cm-tailmix)'); await page.click('label:has(#cm-music-mix)');
    await until(async () => await count('.tl-clip.is-main') === 1 && await colour() === 'red', 'the viewer shows the first frame');
    assert.equal(await total(), 3);
    await seek(0.5); await until(async () => await colour() === 'green', 'the viewer follows a click on the ruler');
    await page.keyboard.press('s');
    assert.equal(await count('.tl-clip.is-main'), 2, 'S cuts at the playhead');
    await page.click('#ed-speed > summary'); await page.click('[data-ed-speed="2"]'); await page.keyboard.press('Escape');
    const faster = await total();
    assert.ok(Math.abs(faster - 2.25) < 0.1, 'half of the clip at double speed takes 1,5 + 0,75 s, not ' + faster);
    await page.keyboard.press('Control+z'); await page.keyboard.press('Control+z');
    assert.deepEqual([await count('.tl-clip.is-main'), await total()], [1, 3], 'undo');
    await page.keyboard.press('Control+Shift+z'); await page.keyboard.press('Control+Shift+z');
    assert.deepEqual([await count('.tl-clip.is-main'), await total()], [2, faster], 'redo');
    await seek(0.95, 1); await until(async () => await colour() === 'blue', 'the sped-up piece ends with the end of the clip');
    await page.click('[data-ed-tool=text]'); await page.locator('#ed-text').waitFor(); await page.keyboard.type('Скидка 50 %'); await page.click('[data-style=button]');
    assert.equal(await count('.ed-textbox'), 1);
    await page.click('[data-ed-tool=blur]');
    const frame = await page.locator('#ed-frame').boundingBox();
    await page.mouse.move(frame.x + frame.width * 0.1, frame.y + frame.height * 0.72); await page.mouse.down();
    await page.mouse.move(frame.x + frame.width * 0.6, frame.y + frame.height * 0.9, { steps: 5 }); await page.mouse.up();
    await page.click('[data-ed-tool=frame]');
    await page.mouse.move(frame.x + frame.width / 2, frame.y + frame.height / 2); await page.mouse.wheel(0, -100);
    await until(async () => await text('#ed-zoom-value') !== '100 %', 'the wheel changes the scale of the frame');
    await shot('montage');
    await page.click('#cm-play'); await page.waitForTimeout(600); await page.click('#cm-play');

    /* ---------- The finished file is what the viewer showed ---------- */
    await page.click('#cm-run');
    await page.locator('#cm-run-feedback').filter({ hasText: 'Готово · 2 файла' }).waitFor({ timeout: 90000 });
    const job = (await catalog()).jobs.find(item => item.mode === 'clean'), output = job.outputs.find(item => item.target === '9:16'), file = path.join(job.outputDir, output.name);
    assert.deepEqual([output.width, output.height], [1080, 1920]);
    assert.ok(Math.abs(output.duration - 2.25) < 0.1, 'length ' + output.duration);
    for (const [piece, part, at, name] of [[0, 0.3, 0.45, 'red'], [0, 0.8, 1.2, 'green'], [1, 0.8, 2.1, 'blue']]) {
      await seek(part, piece); await until(async () => await colour() === name, `${name} at ${at} s`); await page.waitForTimeout(150);
      const raw = path.join(temp, name + '.rgb');
      await engine.run('ffmpeg', ['-y', '-ss', String(at), '-i', file, '-frames:v', '1', '-vf', `scale=${GRID.join(':')}:flags=area`, '-pix_fmt', 'rgba', '-f', 'rawvideo', raw]);
      const [made, shown] = [await fs.readFile(raw), await view()], difference = shown.reduce((sum, v, i) => sum + Math.abs(v - made[i]), 0) / shown.length;
      assert.ok(difference < 8, `the viewer and the file differ by ${difference.toFixed(1)} levels at ${at} s`);
    }

    /* ---------- The same job once more: the texts and the montage are kept with it ---------- */
    await page.click('.rail-btn[data-app-view=results]');
    await page.click('#cm-retry-job');
    const again = await (async () => { for (let i = 0; i < 300; i++) { const found = (await catalog()).jobs.find(item => item.mode === 'clean' && item.id !== job.id); if (found?.status === 'completed') return found; assert.notEqual(found?.status, 'failed', found?.error); await page.waitForTimeout(200); } assert.fail('the repeated job is not done'); })();
    const picture = async (folder, name) => { const raw = path.join(temp, 'repeat.rgb'); await engine.run('ffmpeg', ['-y', '-ss', '1.2', '-i', path.join(folder, name), '-frames:v', '1', '-vf', `scale=${GRID.join(':')}:flags=area`, '-pix_fmt', 'rgba', '-f', 'rawvideo', raw]); return fs.readFile(raw); };
    const [first, second] = [await picture(job.outputDir, output.name), await picture(again.outputDir, again.outputs.find(item => item.target === '9:16').name)];
    assert.ok(first.reduce((sum, v, i) => sum + Math.abs(v - second[i]), 0) / first.length < 1, 'a repeated job gives the same picture');
    await page.click('.rail-btn[data-app-view=edit]');

    /* ---------- The trash: a wrong click loses nothing, copies are deleted only there ---------- */
    const uploads = async () => (await fs.readdir(path.join(data, 'uploads'))).length, files = () => count('#cm-files .cm-file'), bin = page.locator('#cm-source-actions [data-open-trash]');
    const remove = async name => { const row = page.locator('#cm-files .cm-file', { hasText: name }); await row.hover(); await row.locator('[data-remove-file]').click(); };
    await remove('clip.mp4');
    assert.deepEqual([await files(), await bin.innerText()], [0, '1']);
    assert.deepEqual([await pick.count(), await page.isVisible('#ed-formats')], [1, false], 'the viewer is empty again');
    await page.locator('.cm-toast-action', { hasText: 'Вернуть' }).click();
    await until(async () => await files() === 1 && await count('.tl-clip.is-main') === 2, 'the clip returns with its montage');
    assert.equal(await bin.isVisible(), false);
    // Music picked while the clips are still being added waits for its turn; a broken file is named with its reason.
    await page.setInputFiles('#cm-pick-inputs', [{ name: 'second.mp4', mimeType: 'video/mp4', buffer: await fs.readFile(clip) }, { name: 'broken.mp4', mimeType: 'video/mp4', buffer: Buffer.from('not a video') }]);
    await page.setInputFiles('#cm-pick-music', { name: 'own.m4a', mimeType: 'audio/mp4', buffer: await fs.readFile(path.join(music, 'track.m4a')) });
    await until(async () => await files() === 2 && await count('#cm-music-list .cm-track') === 2, 'the second clip and the music are added');
    assert.match(await text('#cm-toasts'), /Добавлено 1 из 2\. Не добавлены: «broken\.mp4» \(файл повреждён или скачан не до конца\)\./);
    // The word «Все» belongs to the check box, only the button at the other end of the row removes files.
    const word = { position: { x: 34, y: 13 } }, marks = async () => [await files(), await count('#cm-files input:checked'), await text('#cm-remove-files')];
    await page.click('.cm-check-all', word); assert.deepEqual(await marks(), [2, 0, 'Убрать']);
    await page.click('.cm-check-all', word); assert.deepEqual(await marks(), [2, 2, 'Убрать все']);
    await remove('second.mp4'); await bin.click();
    assert.equal(await uploads(), 3, 'a removed file waits in the trash');
    await shot('trash');
    await page.click('[data-trash-delete]'); await page.click('#cm-confirm-ok');
    await until(async () => await uploads() === 2 && !await page.isVisible('#cm-trash-dialog'), 'the copy is deleted and the empty trash closes');
    await page.keyboard.press('Control+z');
    assert.equal(await files(), 1, 'undo does not bring back what was deleted for good');
    await until(async () => await count('.tl-clip.is-main') === 2, 'the first clip is open again');

    /* ---------- «Варианты»: tags and the report about the changes ---------- */
    await page.click('button[data-cm-mode=unique]');
    await page.click('#cm-advanced-open'); await page.click('[data-adv-tab=cm-meta-page]'); await page.click('#cm-meta-generate');
    const title = await page.inputValue('#cm-metadata-title');
    assert.match(title, /^[A-Z][a-z]+ [A-Z][a-z]+ [A-Z2-9]{6}$/);
    await page.click('#cm-advanced-done');
    await page.click('#cm-run');
    await page.click('.rail-btn[data-app-view=results]');
    await page.locator('#cm-results .cm-verification-verified, #cm-results .cm-verification-warning').waitFor({ timeout: 60000 });
    await shot('export');
    const variant = (await catalog()).jobs.find(item => item.mode === 'unique' && item.id !== pending.id), made = path.join(variant.outputDir, variant.outputs[0].name);
    assert.ok(Math.abs(variant.outputs[0].duration - 2.25) < 0.1, 'cuts and speed work in «Варианты» too');
    assert.equal(JSON.parse(await engine.run('ffprobe', ['-v', 'error', '-show_entries', 'format_tags=title', '-of', 'json', made])).format.tags.title, title);
    const report = await (await page.request.get(base + '/api/creo/verification?job=' + variant.id + '&name=' + encodeURIComponent(variant.outputs[0].name), { headers })).json();
    assert.notEqual(report.source.sha256, report.output.sha256);
    assert.equal((await page.request.get(base + '/api/creo/verification?job=' + variant.id + '&name=../secret', { headers })).status(), 400);

    /* ---------- Library, layout, return after a restart ---------- */
    await page.click('.rail-btn[data-app-view=library]');
    const names = () => page.$$eval('#cm-tails-list .cm-track-name', list => list.map(item => item.firstChild.textContent)), before = await names();
    await page.locator('#cm-tails-list .cm-track').nth(1).dragTo(page.locator('#cm-tails-list .cm-track').nth(0), { targetPosition: { x: 6, y: 60 } });
    assert.deepEqual(await names(), before.reverse(), 'a tail is dragged to another place');
    await shot('library');
    for (const [width, height] of [[1440, 900], [1100, 680], [820, 900]]) {
      await page.setViewportSize({ width, height });
      for (const name of ['library', 'results', 'edit']) {
        await page.click(`.rail-btn[data-app-view=${name}]`);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${name} fits into ${width} px`);
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    // Own presets: saved from the File menu, applied from the panel.
    await page.click('button[data-cm-mode=clean]');
    await page.evaluate(() => window.CreoShell.savePreset());
    await page.fill('#cm-preset-name', 'Для ленты'); await page.keyboard.press('Enter');
    await page.click('[data-resolution="720"]'); await page.click('#cm-preset-apply');
    assert.equal(await page.getAttribute('[data-resolution="1080"]', 'aria-checked'), 'true', 'a preset brings its settings back');

    /* ---------- Files dropped from the disk ---------- */
    const cdp = await context.newCDPSession(page), folder = path.join(temp, 'Ролики');
    /** The browser lets go of the files only after it has heard the answer to the last «over». */
    const drop = async (selector, dropped) => {
      const box = await page.locator(selector).boundingBox();
      const send = type => cdp.send('Input.dispatchDragEvent', { type, x: box.x + box.width / 2, y: box.y + box.height / 2, data: { items: [], files: dropped, dragOperationsMask: 1 } });
      for (const type of ['dragEnter', 'dragOver', 'dragOver']) { await send(type); await page.waitForTimeout(100); }
      assert.equal(await count('.drag-over'), 1, 'the place where the files will appear lights up');
      await send('drop'); await until(async () => await count('.drag-over') === 0, 'the files are dropped');
    };
    const listed = () => page.$$eval('#cm-files .cm-file-name', list => list.map(item => item.textContent)), order = ['clip.mp4', 'clip 1.mp4', 'clip 2.mp4', 'clip 10.mp4'];
    await fs.mkdir(path.join(folder, 'inside'), { recursive: true });
    for (const name of ['clip 10.mp4', 'clip 2.mp4', 'inside/clip 1.mp4', '._clip 2.mp4', 'notes.txt']) await fs.copyFile(clip, path.join(folder, name));
    await drop('#cm-stage', [folder]);
    await until(async () => await files() === 4, 'a folder brings its videos'); assert.deepEqual(await listed(), order);
    await until(async () => await text('#cm-selected-name') === 'clip 1.mp4', 'the first of the new clips opens');
    await drop('#cm-files', [path.join(folder, 'notes.txt')]);
    await until(async () => /Нет подходящих файлов\. Сюда можно добавить видео или фото\./.test(await text('#cm-toasts')), 'a wrong file is explained');
    assert.equal(await page.isChecked('#cm-music-mix'), false);
    await drop('#cm-stage', [path.join(music, 'track.m4a')]);
    await until(async () => await page.isChecked('#cm-music-mix') && await count('.cm-mix-row[data-kind=music]') === 3, 'a song dropped on the clip becomes its music');
    await shot('mixer');
    for (let left = 3; left--;) { await page.locator('[data-mix-remove]').first().click(); await until(async () => await count('.cm-mix-row[data-kind=music]') === left, 'a track leaves the clips'); }
    assert.equal(await count('#cm-music-list .cm-track'), 3, 'and stays in the library');
    await page.keyboard.press('Escape');

    await page.click('#theme-toggle'); await page.click('button[data-cm-mode=clean]'); await page.waitForTimeout(500);
    await shot('light');
    await page.reload();
    await until(async () => await count('.tl-clip.is-main') === 2, 'the montage is still there after a restart');
    assert.deepEqual(await listed(), order, 'and the order of the list');
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light');

    /* ---------- TikTok: who still has the default bitrate of 1.3.0 gets the new one, a chosen one stays ---------- */
    const bitrate = async () => [parseFloat((await page.inputValue('#cm-tiktok-bitrate')).replace(',', '.')), ...await page.$$eval('[data-tiktok-bitrate][aria-pressed=true]', list => list.map(item => item.textContent))];
    const settled = () => until(async () => await text('#cm-saved') === 'Сохранено', 'the workspace is saved');
    const restart = async () => { await page.reload(); await until(async () => await files() === 4, 'the app is open again'); };
    await page.click('button[data-cm-mode=tiktok]');
    assert.deepEqual(await bitrate(), [2.5, '2,5']);
    await settled(); await shot('tiktok');
    await page.evaluate(async () => { const store = window.CreoWorkspaceStore, { tiktokDefault, ...old } = await store.getSetting('creoWorkspace'); old.settings.tiktokBitrate = 12000; await store.setting('creoWorkspace', old); });
    await restart(); assert.deepEqual(await bitrate(), [2.5, '2,5']);
    await page.click('[data-tiktok-bitrate="12000"]'); await settled();
    await restart(); assert.deepEqual(await bitrate(), [12, '12']);
    // The settings of a «Подготовка» job bring no TikTok bitrate along.
    await page.click('.rail-btn[data-app-view=results]'); await page.locator('#cm-jobs [data-job]', { hasText: 'Подготовка' }).first().click(); await page.click('#cm-reuse-job');
    await until(async () => await page.getAttribute('button[data-cm-mode=clean]', 'aria-pressed') === 'true', 'the settings of the job are back');
    assert.deepEqual(await bitrate(), [12, '12']);

    assert.deepEqual(external, [], 'nothing leaves the computer');
    assert.deepEqual(errors, []);
    console.log('PASS first start, safety, montage with undo, viewer = finished file, repeated job, imports in a row, trash, variants with tags and report, library, layout, presets, dropped folder and song, restart, TikTok bitrate');
  } catch (error) { if (shots) await page?.screenshot({ path: path.join(shots, 'failure.png') }).catch(() => {}); error.message += log ? '\n--- server ---\n' + log.slice(-1500) : ''; throw error; } finally {
    await browser.close();
    child.kill();
    await new Promise(resolve => setTimeout(resolve, 300));
    await fs.rm(temp, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
