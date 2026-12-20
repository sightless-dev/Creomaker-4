'use strict';
/*
 * Startup regression test: the splash is on screen but still loading when the local server is ready.
 * Electron then aborts it with ERR_ABORTED (-3); the app took that for a failed start, showed an error box
 * and quit although the UI had loaded.
 *
 * Runs the unpackaged app (needs desktop/bundle and node_modules/electron):
 *   node scripts/test-startup.cjs [splash delays in ms, default 3000 8000]
 * 3000 – the app waits for the splash; 8000 – longer than it waits, so it has to load the UI again.
 *
 * The same file is also preloaded into Electron (-r), where it holds back the end of every file:// page.
 */
const fs = require('node:fs');
const path = require('node:path');

if (process.versions.electron && process.type === 'browser') {
  const { app, protocol } = require('electron');
  const { fileURLToPath } = require('node:url');
  const delay = Number(process.env.CREOMAKER_TEST_SPLASH_DELAY);
  app.whenReady().then(() => protocol.handle('file', async request => {
    const html = fs.readFileSync(fileURLToPath(request.url));
    const body = new ReadableStream({
      async start(stream) {
        stream.enqueue(html.subarray(0, -40));
        await new Promise(r => setTimeout(r, delay));
        try { stream.enqueue(html.subarray(-40)); stream.close(); } catch {} // the page was replaced meanwhile
      }
    });
    return new Response(body, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }));
} else {
  const os = require('node:os');
  const { spawn } = require('node:child_process');
  const desktopDir = path.resolve(__dirname, '..');

  const start = delay => new Promise(resolve => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'creomaker-startup-'));
    const child = spawn(require('electron'), ['-r', __filename, desktopDir], {
      cwd: desktopDir,
      env: { ...process.env, CREOMAKER_SELFTEST: outDir, CREOMAKER_SELFTEST_SHOW: '0', CREOMAKER_TEST_SPLASH_DELAY: delay, CREOMAKER_DESKTOP_PORT: '4391' },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let output = '';
    let done = false;
    const finish = (ok, message) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      console.log((ok ? 'PASS' : 'FAIL') + ' splash delay ' + delay + ' ms: ' + message);
      if (!ok) console.log(output.split('\n').slice(-25).join('\n'));
      if (child.exitCode !== null) return resolve(ok);
      child.once('exit', () => resolve(ok));
      child.kill();
    };
    const timer = setTimeout(() => finish(false, 'the app did not open in 90 s'), 90000);
    const onData = data => {
      output += data;
      // The first self-test check that needs the real page: from here on the start itself has succeeded.
      if (/\[selftest\] PASS UI connected to local server/.test(output)) finish(true, 'the app opened');
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', code => finish(false, 'the app quit with code ' + code));
  });

  (async () => {
    const delays = process.argv.length > 2 ? process.argv.slice(2) : ['3000', '8000'];
    for (const delay of delays) if (!await start(delay)) process.exitCode = 1;
  })();
}
