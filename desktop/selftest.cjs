'use strict';
/*
 * Packaged-app self-test (used by CI on real macOS runners and locally on Windows).
 * Enabled only when CREOMAKER_SELFTEST=<output dir> is set. It drives the real UI,
 * captures screenshots and writes report.json, then quits.
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const { once } = require('node:events');

const sleep = ms => new Promise(r => setTimeout(r, ms));

/** Function that kept the window busy the longest in a part of a CPU profile, with its callers. Times in ms. */
function busiest({ nodes, samples, timeDeltas }, from, length) {
  const byId = new Map(nodes.map(n => [n.id, n])), parent = new Map(), spent = new Map();
  for (const n of nodes) for (const child of n.children || []) parent.set(child, n.id);
  let t = 0;
  samples.forEach((id, i) => { const ms = timeDeltas[i] / 1000; t += ms; if (t >= from && t - ms <= from + length) spent.set(id, (spent.get(id) || 0) + ms); });
  const [id, ms] = [...spent].sort((a, b) => b[1] - a[1])[0] || [], stack = [];
  for (let n = id; n && stack.length < 8; n = parent.get(n)) stack.push(byId.get(n).callFrame.functionName || 'anonymous');
  return stack.length ? Math.round(ms) + ' ms in ' + stack.join(' < ') : '';
}

async function run({ app, win, outDir, origin, tools, codeDir, log, logLines, stopServer }) {
  fs.mkdirSync(outDir, { recursive: true });
  const began = Date.now(), report = { ok: true, platform: process.platform, arch: process.arch, versions: process.versions, origin, codeDir, checks: [], screenshots: [] };
  const hardStop = setTimeout(() => { report.ok = false; report.error = 'timeout'; finish(4); }, 240000);
  const js = code => win.webContents.executeJavaScript(code, true);
  // `at`: milliseconds since the start, so a slow step stands out.
  const check = (name, pass, detail = '') => { report.checks.push({ name, pass: !!pass, detail, at: Date.now() - began }); if (!pass) report.ok = false; log('[selftest]', pass ? 'PASS' : 'FAIL', name, detail); };
  const shot = async name => {
    await sleep(700);
    const image = await win.webContents.capturePage();
    const file = path.join(outDir, name + '.png');
    fs.writeFileSync(file, image.toPNG());
    report.screenshots.push(name + '.png');
  };
  // Pauses of the window longer than half a second, with the step they came after. `main` is the part of the pause
  // in which this process itself was busy (it calls FFmpeg synchronously to make the test clip).
  report.pauses = [];
  let asked = false, tick = Date.now(), lag = 0;
  const pulse = setInterval(async () => {
    lag = Math.max(lag, Date.now() - tick - 100); tick = Date.now();
    if (asked) return;
    asked = true; lag = 0;
    const from = Date.now();
    await js('0').catch(() => {});
    const ms = Date.now() - from;
    if (ms > 500) report.pauses.push({ at: new Date(from).toISOString(), ms, main: Math.max(0, lag), after: report.checks.at(-1)?.name || 'start' });
    asked = false;
  }, 100);
  // CREOMAKER_SELFTEST_PROFILE=1 also writes window.cpuprofile: what the window was doing at every moment.
  const cdp = process.env.CREOMAKER_SELFTEST_PROFILE === '1' ? win.webContents.debugger : null;
  if (cdp) try { cdp.attach(); await cdp.sendCommand('Profiler.enable'); await cdp.sendCommand('Profiler.setSamplingInterval', { interval: 2000 }); await cdp.sendCommand('Profiler.start'); report.profileFrom = new Date().toISOString(); } catch (e) { log('[selftest] profile', e.message); }
  async function finish(code) {
    clearTimeout(hardStop); clearInterval(pulse);
    if (cdp?.isAttached()) try {
      const { profile } = await cdp.sendCommand('Profiler.stop');
      fs.writeFileSync(path.join(outDir, 'window.cpuprofile'), JSON.stringify(profile));
      for (const pause of report.pauses) pause.window = busiest(profile, Date.parse(pause.at) - Date.parse(report.profileFrom), pause.ms);
    } catch (e) { log('[selftest] profile', e.message); }
    try { report.encoders = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'data', 'encoders.json'), 'utf8')); } catch {}
    report.log = logLines.slice(-200);
    fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
    try { stopServer?.(); } catch {}
    app.exit(code);
  }

  try {
    win.setSize(1440, 900);
    win.center();
    // Only a window that is really on the screen draws at full speed (run-selftest.cjs shows it on build machines).
    if (win.isVisible()) win.setAlwaysOnTop(true);
    report.gpu = app.getGPUFeatureStatus();

    // 1. Native tools inside the bundle.
    try {
      execFileSync(tools.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=size=64x64:duration=1', '-frames:v', '5', '-c:v', 'libx264', '-f', 'null', '-'], { timeout: 60000 });
      check('ffmpeg H.264 encode', true, tools.ffmpeg);
    } catch (e) { check('ffmpeg H.264 encode', false, String(e.message).slice(0, 300)); }
    try {
      const v = execFileSync(tools.ffprobe, ['-version'], { timeout: 30000 }).toString().split('\n')[0];
      check('ffprobe runs', true, v);
    } catch (e) { check('ffprobe runs', false, String(e.message).slice(0, 300)); }

    // 2. UI loaded and catalog connected (wait until #cm-ffmpeg updates from initial "Локальный обработчик").
    let ready = false;
    for (let i = 0; i < 120 && !ready; i++) {
      ready = await js("(() => { const el = document.getElementById('cm-ffmpeg'); return !!window.CreoMaker && !!el && el.textContent.trim() !== '' && !['Локальный обработчик', 'Запуск…'].includes(el.textContent.trim()); })()");
      if (!ready) await sleep(500);
    }
    check('UI connected to local server', ready);
    const ff = await js("document.getElementById('cm-ffmpeg').textContent");
    check('Server sees FFmpeg', /готов/i.test(ff), ff);
    const lib = await js("({tails: document.querySelectorAll('#cm-tails-list [data-track-id]').length, music: document.querySelectorAll('#cm-music-list [data-track-id]').length, tailMusic: document.querySelectorAll('#cm-tailMusic-list [data-track-id]').length})");
    report.library = lib;
    const hasAssets = (lib.tails + lib.music + lib.tailMusic) > 0;
    check('Bundled library status', true, hasAssets ? 'Вшитая библиотека подключена (' + JSON.stringify(lib) + ')' : 'Сборка без вшитых ассетов (загрузка по запросу с GitHub)');
    if (!hasAssets) {
      let bannerVisible = false;
      for (let i = 0; i < 30 && !bannerVisible; i++) {
        bannerVisible = await js("(() => { const b = document.getElementById('cm-assets-banner'); return !!b && !b.hidden; })()");
        if (!bannerVisible) await sleep(200);
      }
      check('On-demand assets banner visible', bannerVisible);
    }
    // The interface uses the system face (Segoe UI Variable / SF Pro) for a native look; Inter stays as a fallback.
    const font = await js("getComputedStyle(document.body).fontFamily");
    check('System UI font in use', /segoe ui|-apple-system|system-ui/i.test(font), font);
    const outBar = await js("(() => { const b = document.getElementById('cm-output-bar'), t = document.getElementById('cm-output-dir-text'); return { exists: !!b, hasText: !!(t && t.textContent.trim()) }; })()");
    check('Output directory bar initialized', outBar.exists && outBar.hasText, JSON.stringify(outBar));

    const layout = async label => {
      const r = await js(`(() => {
        const vw = document.documentElement.clientWidth;
        const over = [...document.querySelectorAll('header, button, .panel, .cm-track, label')]
          .filter(el => { const b = el.getBoundingClientRect(); return b.width && b.right > vw + 2; })
          .slice(0, 8).map(el => (el.id ? '#' + el.id : el.className || el.tagName).toString().slice(0, 60));
        return { scrollW: document.documentElement.scrollWidth, vw, over };
      })()`);
      check('No horizontal overflow · ' + label, r.scrollW <= r.vw + 2 && !r.over.length, JSON.stringify(r));
    };

    // 3. Screens.
    await js("document.documentElement.dataset.theme = 'light'");
    await shot('01-clean-light');
    await layout('clean light');

    await js("document.documentElement.dataset.theme = 'dark'");
    await shot('02-clean-dark');

    await js("document.querySelector('[data-cm-mode=\"unique\"]')?.click()");
    await sleep(600);
    await shot('03-unique-dark');
    await layout('unique dark');

    await js("document.querySelector('[data-cm-mode=\"tiktok\"]')?.click()");
    await sleep(600);
    const tiktok = await js("(() => { const box = document.getElementById('cm-tiktok-settings'); return { shown: !!box && !box.hidden, run: document.getElementById('cm-run').textContent.trim() }; })()");
    check('TikTok mode shows its batch settings', tiktok.shown && /TikTok/.test(tiktok.run), JSON.stringify(tiktok));
    await shot('03b-tiktok-dark');
    await layout('tiktok dark');

    await js("document.querySelector('[data-cm-mode=\"clean\"]')?.click()");
    await js("(() => { const l = document.getElementById('cm-library'); if (l) { l.open = true; document.querySelectorAll('.cm-lib-card').forEach(d => d.open = true); l.scrollIntoView({ block: 'start' }); } })()");
    await shot('04-library');

    // 4. Tail video preview opens a visible dialog and closes again.
    if (lib.tails) {
      await js("document.querySelector('#cm-tails-list [data-play-track]').click()");
      await sleep(2500);
      const p = await js("(() => { const d = document.getElementById('cm-player-dialog'), v = document.getElementById('cm-player'); const b = d.getBoundingClientRect(); return { open: d.open, visible: b.width > 50 && b.height > 50, w: v.videoWidth, h: v.videoHeight, err: v.error && v.error.code, t: v.currentTime }; })()");
      check('Tail preview dialog visible', p.open && p.visible, JSON.stringify(p));
      check('Tail video decodes', p.w > 0 && !p.err, JSON.stringify(p));
      await shot('05-tail-player');
      await js("document.getElementById('cm-player-close').click()");
      await sleep(400);
      const closed = await js("!document.getElementById('cm-player-dialog').open");
      check('Tail preview closes', closed);
    }

    // 5. Music preview plays inline and does not block the page.
    if (lib.music > 1) {
      await js("document.querySelectorAll('#cm-music-list [data-play-track]')[0].click()");
      await sleep(1500);
      const first = await js("document.querySelectorAll('#cm-music-list [data-play-track]')[0].classList.contains('is-playing')");
      await js("document.querySelectorAll('#cm-music-list [data-play-track]')[1].click()");
      await sleep(1500);
      const state = await js("(() => { const b = document.querySelectorAll('#cm-music-list [data-play-track]'); return { a: b[0].classList.contains('is-playing'), b: b[1].classList.contains('is-playing'), modal: !!document.querySelector('dialog[open]') }; })()");
      check('Music plays inline (no modal)', first && !state.modal, JSON.stringify({ first, ...state }));
      check('Switching music track works', !state.a && state.b, JSON.stringify(state));
      await shot('06-music-inline');
      await js("document.querySelectorAll('#cm-music-list [data-play-track]')[1].click()");
    }

    // 5a. Desktop shell: native window chrome, workspace views, no CSP violations.
    const shell = await js(`(() => {
      const root = document.documentElement, bar = document.getElementById('titlebar'), cs = bar && getComputedStyle(bar);
      return { desktop: root.classList.contains('is-desktop'), platform: [...root.classList].find(c => c.startsWith('platform-')),
        commands: !!window.CreoShell, view: document.getElementById('app')?.dataset.view,
        barH: bar ? Math.round(bar.getBoundingClientRect().height) : 0, padL: cs ? parseFloat(cs.paddingLeft) : 0, padR: cs ? parseFloat(cs.paddingRight) : 0,
        drag: cs ? cs.webkitAppRegion || cs.getPropertyValue('-webkit-app-region') : '' };
    })()`);
    const chromeOk = process.platform === 'darwin' ? shell.padL >= 80 : shell.padR >= 140;
    check('Desktop shell · custom title bar', shell.desktop && shell.commands && shell.barH === 40 && shell.platform === 'platform-' + process.platform && chromeOk && shell.drag === 'drag', JSON.stringify(shell));
    const views = await js(`(async () => {
      const vis = s => { const el = document.querySelector(s); return !!el && el.getBoundingClientRect().height > 0; };
      const out = {};
      for (const v of ['library', 'results', 'edit']) { window.CreoShell.showView(v); await new Promise(r => setTimeout(r, 150)); out[v] = { edit: vis('.view-edit'), library: vis('.view-library'), results: vis('.view-results') }; }
      return out;
    })()`);
    // Real mouse clicks (through Chromium hit-testing, not element.click()) on every rail button.
    const railClicks = {};
    for (const v of ['library', 'results', 'edit']) {
      const c = await js(`(() => { const b = document.querySelector('.rail-btn[data-app-view=${v}]').getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`);
      win.webContents.sendInputEvent({ type: 'mouseMove', x: c.x, y: c.y });
      win.webContents.sendInputEvent({ type: 'mouseDown', x: c.x, y: c.y, button: 'left', clickCount: 1 });
      win.webContents.sendInputEvent({ type: 'mouseUp', x: c.x, y: c.y, button: 'left', clickCount: 1 });
      await sleep(400);
      railClicks[v] = await js("document.getElementById('app').dataset.view");
    }
    check('Rail buttons respond to real mouse clicks', railClicks.library === 'library' && railClicks.results === 'results' && railClicks.edit === 'edit', JSON.stringify(railClicks));
    check('Workspace views switch', views.library.library && !views.library.edit && views.results.results && !views.results.edit && views.edit.edit && !views.edit.library, JSON.stringify(views));

    // 5b. "Listen with video": upload a generated clip and a music track through the real UI, then play the mix.
    try {
      // The next self test removes this folder with the rest of the data (main.cjs): deleting it here once held the window for 12 s.
      const tmp = fs.mkdtempSync(path.join(app.getPath('userData'), 'creo-mix-'));
      const clip = path.join(tmp, 'selftest-clip.mp4'), song = path.join(tmp, 'selftest-music.m4a');
      execFileSync(tools.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=25:duration=5', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=5', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '64k', clip], { timeout: 60000 });
      execFileSync(tools.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=660:duration=7', '-c:a', 'aac', '-b:a', '64k', song], { timeout: 60000 });
      const put = (file, input) => js(`(() => {
        const bin = atob(${JSON.stringify(fs.readFileSync(file).toString('base64'))}), bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const dt = new DataTransfer(); dt.items.add(new File([bytes], ${JSON.stringify(path.basename(file))}));
        const el = document.getElementById(${JSON.stringify(input)}); el.files = dt.files; el.dispatchEvent(new Event('change', { bubbles: true })); return true;
      })()`);
      const waitFor = async (expr, tries = 60) => { for (let i = 0; i < tries; i++) { if (await js(expr)) return true; await sleep(500); } return false; };
      await js("window.CreoShell.showView('edit'); document.querySelector('[data-cm-mode=\"clean\"]')?.click()");
      await put(clip, 'cm-pick-inputs');
      const clipIn = await waitFor("[...document.querySelectorAll('#cm-files .cm-file-select')].some(b => /selftest-clip/.test(b.textContent))");
      await put(song, 'cm-pick-music');
      const songIn = await waitFor("[...document.querySelectorAll('#cm-music-list .cm-track-name')].some(n => /selftest-music/.test(n.textContent))");
      check('Upload through the UI (video + music)', clipIn && songIn, JSON.stringify({ clipIn, songIn }));
      await js("(() => { const m = document.getElementById('cm-music-mix'); if (m && !m.checked) m.click(); [...document.querySelectorAll('#cm-files .cm-file-select')].find(b => /selftest-clip/.test(b.textContent))?.click(); })()");
      // The viewer: a sum over the canvas tells one picture from another.
      const picture = "(() => { const c = document.getElementById('ed-canvas'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let sum = 0, light = 0; for (let i = 0; i < d.length; i += 4001) { sum = (sum * 31 + d[i]) | 0; light += d[i]; } return { sum, light }; })()";
      const opened = Date.now();
      const shown = await waitFor(`${picture}.light > 0`, 20);
      check('Viewer shows the clip', shown, (Date.now() - opened) + ' ms');
      const position = "(t => { const [m, s] = t.split(' / ')[0].split(':'); return m * 60 + parseFloat(s.replace(',', '.')); })(document.getElementById('cm-position').textContent)";
      const seeks = [];
      for (const part of [.2, .7, .4]) {
        const before = (await js(picture)).sum, at = await js(`(() => { const r = document.querySelector('.tl-clip.is-main').getBoundingClientRect(), y = document.querySelector('.tl-ruler').getBoundingClientRect(); return { x: Math.round(r.left + r.width * ${part}), y: Math.round(y.top + 8) }; })()`), started = Date.now();
        for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, ...at, ...(type !== 'mouseMove' && { button: 'left', clickCount: 1 }) });
        while (Date.now() - started < 5000 && (await js(picture)).sum === before) await sleep(10);
        seeks.push(Date.now() - started);
      }
      check('Viewer follows the timeline', seeks.every(ms => ms < 5000), seeks.join(', ') + ' ms');
      const pieces = "document.querySelectorAll('.tl-clip.is-main').length";
      await js("window.CreoShell.montage('cut')"); await sleep(200);
      const cut = await js(pieces); await js('window.CreoShell.undo()'); await sleep(200);
      const undone = await js(pieces); await js('window.CreoShell.redo()'); await sleep(200);
      check('Cut, undo and redo', cut === 2 && undone === 1 && await js(pieces) === 2, JSON.stringify({ cut, undone }));

      await js("window.__selftestAudio = []; { const play = HTMLMediaElement.prototype.play; HTMLMediaElement.prototype.play = function () { if (this.tagName === 'AUDIO') window.__selftestAudio.push(this); return play.call(this); }; } document.querySelector('.tl-ruler').dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })); window.CreoShell.playMix()");
      // Build machines are slow at times: every state gets some seconds to come true.
      await js("window.__selftestFrames = 0; { const count = () => { window.__selftestFrames++; requestAnimationFrame(count); }; count(); }");
      const playing = Date.now(), first = (await js(picture)).sum;
      let mixState;
      do {
        await sleep(400);
        mixState = await js(`(() => {
          const a = window.__selftestAudio.find(x => !x.paused);
          return { mixer: document.getElementById('ed-mixer').open, rows: document.querySelectorAll('.cm-mix-row').length, at: ${position}, music: a ? +a.currentTime.toFixed(2) : null, moved: ${picture}.sum !== ${first} };
        })()`);
        mixState.seconds = (Date.now() - playing) / 1000;
      } while (mixState.seconds < 12 && !(mixState.at > 1 && mixState.moved && mixState.music !== null && Math.abs(mixState.music - mixState.at) < 0.3));
      check('Listen with video · the mixer opens next to the timeline', mixState.mixer && mixState.rows >= 2, JSON.stringify(mixState));
      check('Listen with video · the clip plays', mixState.at > 1 && mixState.moved, JSON.stringify(mixState));
      check('Listen with video · music plays in sync', mixState.music !== null && Math.abs(mixState.music - mixState.at) < 0.3, JSON.stringify(mixState));
      if (win.isVisible()) {
        // A shared build machine can be busy with something else for some seconds, so the best of three tries counts.
        // Only a try during which the clip kept playing is valid: a still viewer costs nothing.
        const running = "document.getElementById('cm-play').classList.contains('is-playing')", tries = [];
        for (let i = 0; i < 6 && tries.length < 3 && !(Math.max(...tries) >= 15); i++) {
          if (!await js(running)) { await js("document.getElementById('cm-play').click()"); await sleep(300); }
          const from = await js('window.__selftestFrames'), start = Date.now(); await sleep(1500);
          const rate = Math.round((await js('window.__selftestFrames') - from) / (Date.now() - start) * 1000);
          if (await js(running)) tries.push(rate);
        }
        check('Playback with the mixer open is smooth', Math.max(...tries) >= 15, tries.join(', ') + ' frames/s');
      }
      await shot('09-listen-with-video');
      await js("window.CreoShell.showView('library')");
      const stopped = await js("window.__selftestAudio.length > 0 && window.__selftestAudio.every(a => a.paused)");
      check('Listen with video · leaving the screen stops the music', stopped);

      // 5c. A real export of the cut clip with the bundled FFmpeg.
      await js("window.CreoShell.showView('edit'); document.getElementById('ed-mixer').open = false; { const t = document.getElementById('cm-tailmix'); if (t.checked) t.click(); } document.querySelectorAll('#cm-files .cm-file > input:checked').forEach(c => { if (!/selftest-clip/.test(c.parentElement.textContent)) c.click(); })");
      const exporting = Date.now();
      await js("document.getElementById('cm-run').click()");
      const exported = await waitFor("document.getElementById('cm-run-feedback').textContent.trim()", 120);
      check('Export of a cut clip', exported && /^Готово/.test(await js("document.getElementById('cm-run-feedback').textContent")), await js("document.getElementById('cm-run-feedback').textContent + ' · ' + document.getElementById('cm-ffmpeg').textContent") + ' · ' + (Date.now() - exporting) + ' ms');
      await js("window.CreoShell.showView('results')");
      await shot('10-export');

      // TikTok at the default bitrate, with the encoder this machine has: the file must not end up below TikTok's minimum.
      const setup = (mode, size) => js(`window.CreoShell.showView('edit'); document.querySelector('[data-tiktok-size="${size}"]').click(); document.querySelector('[data-cm-mode="${mode}"]').click()`);
      await setup('tiktok', '1080');
      await js("document.getElementById('cm-run').click()");
      await waitFor("document.getElementById('cm-run-feedback').textContent.trim()", 120);
      const data = path.join(app.getPath('userData'), 'data'), id = fs.readdirSync(path.join(data, 'jobs')).find(name => name.startsWith('TikTok_'));
      const job = id ? JSON.parse(fs.readFileSync(path.join(data, 'jobs', id, 'job.json'), 'utf8')) : { outputs: [], logs: [] };
      const kbps = job.outputs.map(o => Number(execFileSync(tools.ffprobe, ['-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=bit_rate', '-of', 'csv=p=0', path.resolve(data, job.outputDir, o.name)], { encoding: 'utf8' })) / 1000);
      check('TikTok export reaches the minimum bitrate', kbps.length === 1 && kbps[0] >= 2500, kbps.join(', ') + ' kbit/s · ' + job.logs.map(l => l.text).join(' | '));
      await setup('clean', 'source');

      // 5d. The trash. Windows does not delete a file that a program has open: such a copy goes with the next deletion.
      const uploads = path.join(app.getPath('userData'), 'data', 'uploads'), row = name => `[...document.querySelectorAll('#cm-files .cm-file')].find(r => r.textContent.includes('${name}'))`;
      const addCopy = async name => { const file = path.join(tmp, name + '.mp4'); fs.copyFileSync(clip, file); await put(file, 'cm-pick-inputs'); await waitFor(row(name)); await sleep(500); return await js(row(name) + '.dataset.mediaId') + '.mp4'; };
      const erase = async name => {
        await js(row(name) + ".querySelector('[data-remove-file]').click(); document.querySelector('[data-open-trash]').click()"); await sleep(300);
        if (name === 'held') await shot('11-trash');
        await js("document.getElementById('cm-trash-empty').click()"); await waitFor("document.getElementById('cm-confirm-dialog').open", 10);
        await js("document.getElementById('cm-confirm-ok').click()"); await waitFor("!document.getElementById('cm-trash-dialog').open", 10);
        return js("document.getElementById('cm-status').textContent");
      };
      const held = await addCopy('held'), next = await addCopy('next'), there = file => fs.existsSync(path.join(uploads, file));
      const holder = spawn(tools.ffmpeg, ['-v', 'error', '-re', '-stream_loop', '-1', '-i', path.join(uploads, held), '-progress', 'pipe:1', '-f', 'null', '-'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
      await once(holder.stdout, 'data');
      const trash = { said: await erase('held'), kept: there(held) };
      holder.kill(); await once(holder, 'close');
      trash.then = await erase('next'); trash.left = [held, next].filter(there).length;
      check('Trash · a copy that another program holds is deleted later', trash.kept === (process.platform === 'win32') && trash.kept === /держит другая программа/.test(trash.said) && !trash.left, JSON.stringify(trash));

      // 5e. A folder dropped from the disk: its clips are linked where they lie, nothing is copied.
      const folder = path.join(tmp, 'folder'), beside = path.join('folder', 'drop 2.mp4'), inside = path.join('folder', 'inside', 'drop 1.mp4'), copies = () => fs.readdirSync(uploads).length, copied = copies();
      fs.mkdirSync(path.join(folder, 'inside'), { recursive: true }); for (const file of [beside, inside]) fs.copyFileSync(clip, path.join(tmp, file));
      const where = await js("(() => { const r = document.getElementById('cm-files').getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()"), hand = win.webContents.debugger;
      if (!cdp) hand.attach();
      for (const type of ['dragEnter', 'dragOver', 'dragOver', 'drop']) { await hand.sendCommand('Input.dispatchDragEvent', { type, ...where, data: { items: [], files: [folder], dragOperationsMask: 1 } }); await sleep(150); }
      await waitFor(row('drop 1'), 20);
      if (!cdp) hand.detach();
      const linked = await js("[...document.querySelectorAll('#cm-files .cm-file-select')].map(b => b.title).slice(-2)");
      check('A dropped folder brings its clips without copying', linked[0]?.endsWith(beside) && linked[1]?.endsWith(inside) && copies() === copied, JSON.stringify({ linked, copies: copies() - copied }));
    } catch (e) { check('Listen with video', false, String(e.message).slice(0, 300)); }

    const cspErrors = logLines.filter(l => /Content Security Policy/i.test(l));
    check('No Content-Security-Policy violations', !cspErrors.length, cspErrors.slice(0, 2).join(' | ').slice(0, 300));

    // 6. Updater wiring (talks to GitHub).
    await js("window.confirm = () => false; window.scrollTo(0, 0); document.getElementById('cm-update-btn')?.click()");
    let upd = '';
    for (let i = 0; i < 40; i++) {
      await sleep(500);
      upd = await js("document.getElementById('cm-status').textContent");
      if (/актуальн|доступно обновление|не удалось/i.test(upd)) break;
    }
    // A confirmation dialog may be open if the bundle is older than main — close it.
    await js("document.querySelectorAll('dialog[open]').forEach(d => d.close())");
    check('Update check responds', /актуальн|доступно обновление/i.test(upd), upd);
    await shot('07-update-check');

    // 7. Glass blurs what is behind it only where a graphics card draws the window.
    const solid = await js("document.documentElement.classList.contains('is-solid')"), drawing = app.getGPUFeatureStatus().gpu_compositing;
    check('Glass only with a graphics card', solid === (drawing !== 'enabled'), JSON.stringify({ solid, drawing }));

    await js("document.documentElement.dataset.theme = 'light'");
    win.setSize(1100, 720);
    await sleep(800);
    await shot('08-small-window');
    await layout('small window 1100x720');
  } catch (error) {
    report.ok = false;
    report.error = error.stack || error.message;
  }
  finish(report.ok ? 0 : 1);
}

module.exports = { run };
