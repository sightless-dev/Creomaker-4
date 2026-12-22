'use strict';
/* How smoothly the viewer plays on this computer: frames per second, and what they cost with the effects off.
     electron scripts/bench/playback --ffmpeg=<folder with ffmpeg and ffprobe> --out=<report.json> [--clip=<video>] [--software] [--size=1440x900]
   Runs its own server with empty data, so nothing of the user's is touched. */
const { app, BrowserWindow } = require('electron');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const arg = (name, fallback) => { const found = process.argv.find(a => a.startsWith('--' + name)); return found ? found.split('=').slice(1).join('=') || true : fallback; };
const root = path.resolve(__dirname, '../../..'), temp = path.join(os.tmpdir(), 'creomaker-playback'), port = 4899;
// Always the same folder, emptied at the start: Windows keeps some files busy until this process is gone.
fs.rmSync(temp, { recursive: true, force: true });
fs.mkdirSync(temp, { recursive: true });
const exe = name => path.join(path.resolve(String(arg('ffmpeg'))), name + (process.platform === 'win32' ? '.exe' : ''));
const [width, height] = String(arg('size', '1440x900')).split('x').map(Number), sleep = ms => new Promise(r => setTimeout(r, ms));
app.setPath('userData', path.join(temp, 'electron'));
if (arg('software')) app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  let clip = arg('clip');
  if (!clip) {
    clip = path.join(temp, 'clip.mp4');
    const made = spawnSync(exe('ffmpeg'), ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1080x1920:rate=30:duration=40', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=40', '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', clip], { encoding: 'utf8' });
    if (made.status !== 0) throw Error(made.stderr);
  }
  const server = spawn(process.execPath, [path.join(root, 'server.cjs')], { cwd: root, stdio: 'ignore', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', CREOMAKER_DESKTOP: '1', CREOMAKER_PORT: String(port), CREO_DATA_DIR: path.join(temp, 'data'), CREO_LIBRARY_DIR: path.join(temp, 'library'), CREO_FFMPEG_PATH: exe('ffmpeg'), CREO_FFPROBE_PATH: exe('ffprobe') } });
  const report = { computer: `${os.cpus()[0].model.trim()} · ${os.cpus().length} threads · ${os.type()} ${os.release()}`, window: [width, height], software: !!arg('software'), rows: [] };
  try {
    for (let i = 0; i < 100 && !await fetch(`http://127.0.0.1:${port}/api/health`).then(r => r.ok, () => false); i++) await sleep(100);
    const win = new BrowserWindow({ width, height, useContentSize: true, webPreferences: { backgroundThrottling: false } });
    const js = code => win.webContents.executeJavaScript(code, true);
    // The page takes files by path only from the desktop shell; here the clip goes through the ordinary file field.
    await win.loadURL(`http://127.0.0.1:${port}/`);
    win.webContents.debugger.attach();
    const { root: doc } = await win.webContents.debugger.sendCommand('DOM.getDocument');
    const { nodeId } = await win.webContents.debugger.sendCommand('DOM.querySelector', { nodeId: doc.nodeId, selector: '#cm-pick-inputs' });
    await sleep(1500);
    await win.webContents.debugger.sendCommand('DOM.setFileInputFiles', { nodeId, files: [clip] });
    for (let i = 0; i < 200 && !await js("!!document.querySelector('.tl-clip.is-main')"); i++) await sleep(100);
    await js("document.getElementById('cm-tailmix').click()");
    await sleep(3000);
    report.gpu = app.getGPUFeatureStatus();
    report.card = await js("(() => { const g = document.createElement('canvas').getContext('webgl'), e = g?.getExtension('WEBGL_debug_renderer_info'); return e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : 'no WebGL'; })()");
    report.canvas = await js("[document.getElementById('ed-canvas').width, document.getElementById('ed-canvas').height, devicePixelRatio]");
    const row = async name => {
      const r = await js(`new Promise(resolve => {
        const start = performance.now(), gaps = []; let last = start, painted = 0;
        const c = CanvasRenderingContext2D.prototype, draw = c.drawImage; c.drawImage = function (...a) { if (this.canvas.id === 'ed-canvas') painted++; return draw.apply(this, a); };
        const step = now => { gaps.push(now - last); last = now; if (now - start > 2500) { c.drawImage = draw; gaps.sort((a, b) => a - b); resolve({ fps: +(gaps.length / (now - start) * 1000).toFixed(1), pictures: +(painted / (now - start) * 1000).toFixed(1), worst: Math.round(gaps.at(-1)), at: document.getElementById('cm-position').textContent.split(' / ')[0] }); } else requestAnimationFrame(step); };
        requestAnimationFrame(step); })`);
      report.rows.push({ name, ...r }); console.log(name.padEnd(44), JSON.stringify(r));
    };
    const style = css => js(`{ const s = new CSSStyleSheet(); s.replaceSync(${JSON.stringify(css)}); document.adoptedStyleSheets = [...document.adoptedStyleSheets, s]; }`);
    console.log(report.computer, '·', report.card, '·', JSON.stringify(report.gpu), '· canvas', report.canvas);
    await row('paused');
    await js("window.CreoShell.montage('play')"); await sleep(600); await row('playing');
    await js("document.getElementById('ed-mixer').open = true"); await sleep(400); await row('playing, mixer open');
    await style('*{backdrop-filter:none!important}'); await sleep(300); await row('… no blurred glass');
    await js("document.getElementById('ed-mixer').open = false"); await sleep(300); await row('… mixer closed');
    await style('*{box-shadow:none!important}.app::before{display:none!important}'); await sleep(300); await row('… no shadows, no backdrop');
    await style('#ed-timeline{display:none!important}'); await sleep(300); await row('… no montage strip');
    await style('#ed-canvas{visibility:hidden!important}'); await sleep(300); await row('… picture hidden');
  } catch (error) { report.error = String(error.stack || error); console.error(error); }
  fs.writeFileSync(String(arg('out', path.join(process.cwd(), 'playback.json'))), JSON.stringify(report, null, 2));
  server.kill(); await sleep(400);
  try { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 }); } catch {}
  app.exit(0);
});
