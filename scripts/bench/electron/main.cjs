'use strict';
// Runs the WebCodecs + WebGL2 pipeline in Electron and writes the timings as JSON.
// electron <this folder> --clip=<file> --out=<json> [--features=<Chromium features>] [--seconds=<limit>]
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const arg = name => (process.argv.find(a => a.startsWith('--' + name + '=')) || '').slice(name.length + 3);
if (arg('features')) app.commandLine.appendSwitch('enable-features', arg('features'));
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 900, height: 700, webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false } });
  win.webContents.on('console-message', (event, level, message) => console.log('[page]', event.message ?? message));
  const done = new Promise(resolve => ipcMain.once('done', (_event, result) => resolve(result)));
  await win.loadFile(path.join(__dirname, 'bench.html'), { query: { clip: arg('clip'), seconds: arg('seconds') || '0' } });
  const result = await Promise.race([done, new Promise(resolve => setTimeout(() => resolve({ error: 'timeout' }), 900000))]);
  result.versions = { electron: process.versions.electron, chrome: process.versions.chrome };
  result.gpu = await app.getGPUInfo('basic').then(info => (info.gpuDevice || []).map(d => ({ vendorId: d.vendorId, deviceId: d.deviceId, active: d.active }))).catch(e => String(e));
  result.gpuFeatures = app.getGPUFeatureStatus();
  if (arg('out')) fs.writeFileSync(arg('out'), JSON.stringify(result, null, 2));
  console.log('RESULT ' + JSON.stringify(result));
  app.exit(0);
});
