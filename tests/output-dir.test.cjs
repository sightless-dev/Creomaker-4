'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { createCreoAPI } = require('../src/server/creo-api.cjs');

test('output directory: default detection, custom setting and reset', async () => {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'creo-output-test-'));
  const customOut = path.join(tmpRoot, 'my-creatives');
  try {
    const api = createCreoAPI(tmpRoot, { dataDir: path.join(tmpRoot, 'data') });
    await api.ready;

    // Helper to invoke handle
    async function request(method, pathname, bodyData = null, headers = {}) {
      const url = new URL('http://127.0.0.1' + pathname);
      const reqHeaders = { host: '127.0.0.1', origin: 'http://127.0.0.1', 'x-creo-token': 'test-token', ...headers };
      let resBody = '';
      let statusCode = 200;
      let resHeaders = {};

      const req = {
        method,
        headers: reqHeaders,
        [Symbol.asyncIterator]: async function* () {
          if (bodyData) yield Buffer.from(JSON.stringify(bodyData));
        }
      };

      const res = {
        writeHead(code, h) { statusCode = code; resHeaders = h; this.headersSent = true; },
        end(data) { if (data) resBody += data; },
        write(data) { if (data) resBody += data; },
        headersSent: false,
        destroyed: false
      };

      // Mock session token
      const sessionUrl = new URL('http://127.0.0.1/api/creo/session');
      let token = '';
      await api.handle({ method: 'GET', headers: { host: '127.0.0.1', origin: 'http://127.0.0.1' } }, {
        writeHead() {},
        end(d) { token = JSON.parse(d).token; }
      }, sessionUrl);
      req.headers['x-creo-token'] = token;

      await api.handle(req, res, url);
      return { status: statusCode, json: resBody ? JSON.parse(resBody) : null };
    }

    // 1. Initial catalog check
    const cat = await request('GET', '/api/creo/catalog');
    assert.equal(cat.status, 200);
    assert.equal(cat.json.isCustomOutput, false);
    assert.ok(cat.json.outputRoot);
    assert.equal(cat.json.outputRoot, cat.json.defaultOutputRoot);

    // 2. Set custom output directory
    const setRes = await request('POST', '/api/creo/set-output-dir', { path: customOut });
    assert.equal(setRes.status, 200);
    assert.equal(setRes.json.ok, true);
    assert.equal(setRes.json.isCustom, true);
    assert.equal(path.resolve(setRes.json.outputRoot), path.resolve(customOut));
    assert.ok(fs.existsSync(customOut));

    // Verify config.json was written
    const cfg = JSON.parse(fs.readFileSync(path.join(tmpRoot, 'data', 'config.json'), 'utf8'));
    assert.equal(path.resolve(cfg.outputDir), path.resolve(customOut));

    // 3. Catalog reflects custom output directory
    const cat2 = await request('GET', '/api/creo/catalog');
    assert.equal(cat2.json.isCustomOutput, true);
    assert.equal(path.resolve(cat2.json.outputRoot), path.resolve(customOut));

    // 4. Set custom output directory with surrounding quotes (Windows "Copy as path")
    const quotedDir = path.join(tmpRoot, 'quoted dir with spaces');
    const quotedRes = await request('POST', '/api/creo/set-output-dir', { path: `"${quotedDir}"` });
    assert.equal(quotedRes.status, 200);
    assert.equal(quotedRes.json.ok, true);
    assert.equal(path.resolve(quotedRes.json.outputRoot), path.resolve(quotedDir));
    assert.ok(fs.existsSync(quotedDir));

    // 5. Set custom output directory with Cyrillic characters
    const cyrillicDir = path.join(tmpRoot, 'Папка Креативов 2026');
    const cyrillicRes = await request('POST', '/api/creo/set-output-dir', { path: cyrillicDir });
    assert.equal(cyrillicRes.status, 200);
    assert.equal(cyrillicRes.json.ok, true);
    assert.equal(path.resolve(cyrillicRes.json.outputRoot), path.resolve(cyrillicDir));
    assert.ok(fs.existsSync(cyrillicDir));

    // 6. Attempting to set an existing file instead of directory must fail
    const dummyFile = path.join(tmpRoot, 'not-a-folder.txt');
    await fsp.writeFile(dummyFile, 'hello');
    const failRes = await request('POST', '/api/creo/set-output-dir', { path: dummyFile });
    assert.equal(failRes.status, 400);
    assert.match(failRes.json.error, /является файлом/);

    // 7. Open folder of non-existent job must fail
    const openFail = await request('POST', '/api/creo/open-folder', { id: 'non-existent-id' });
    assert.equal(openFail.status, 400);
    assert.match(openFail.json.error, /Задача не найдена/);

    // 8. Clear jobs and delete job API
    const clearRes = await request('POST', '/api/creo/clear-jobs', {});
    assert.equal(clearRes.status, 200);
    assert.equal(clearRes.json.ok, true);

    const deleteFail = await request('POST', '/api/creo/delete-job', { id: 'non-existent-id' });
    assert.equal(deleteFail.status, 400);
    assert.match(deleteFail.json.error, /Задача не найдена/);

    // 9. Reset back to default
    const resetRes = await request('POST', '/api/creo/set-output-dir', { path: '' });
    assert.equal(resetRes.status, 200);
    assert.equal(resetRes.json.ok, true);
    assert.equal(resetRes.json.isCustom, false);
    assert.equal(path.resolve(resetRes.json.outputRoot), path.resolve(cat.json.defaultOutputRoot));

    api.close();
  } finally {
    await fsp.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('job output folder: human-readable name format with date, mode and source', async () => {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'creo-job-folder-test-'));
  try {
    const api = createCreoAPI(tmpRoot, { dataDir: path.join(tmpRoot, 'data') });
    await api.ready;

    async function request(method, pathname, bodyData = null) {
      const url = new URL('http://127.0.0.1' + pathname);
      let resBody = '', statusCode = 200;
      const req = {
        method,
        headers: { host: '127.0.0.1', origin: 'http://127.0.0.1', 'x-creo-token': 'test-token' },
        [Symbol.asyncIterator]: async function* () { if (bodyData) yield Buffer.from(JSON.stringify(bodyData)); }
      };
      const res = {
        writeHead(code) { statusCode = code; },
        end(data) { if (data) resBody += data; },
        write(data) { if (data) resBody += data; }
      };
      const sessionUrl = new URL('http://127.0.0.1/api/creo/session');
      let token = '';
      await api.handle({ method: 'GET', headers: { host: '127.0.0.1', origin: 'http://127.0.0.1' } }, {
        writeHead() {}, end(d) { token = JSON.parse(d).token; }
      }, sessionUrl);
      req.headers['x-creo-token'] = token;
      await api.handle(req, res, url);
      return { status: statusCode, json: resBody ? JSON.parse(resBody) : null };
    }

    const uploadsDir = path.join(tmpRoot, 'data', 'uploads');
    await fsp.mkdir(uploadsDir, { recursive: true });
    await fsp.writeFile(path.join(uploadsDir, 'PL_PAR_006.mp4'), 'fake video');
    const lib = [{ id: 'mock1', name: 'PL_PAR_006.mp4', kind: 'inputs', path: 'PL_PAR_006.mp4', size: 10 }];
    await fsp.writeFile(path.join(tmpRoot, 'data', 'library.json'), JSON.stringify(lib));

    // Recreate API to read saved library
    api.close();
    const dataDir=path.join(tmpRoot,'data');
    const engine={
      async process(request,resolve,folder,{reportDir}){
        const name='001_result.mp4',report=name+'.verification.json';
        await fsp.writeFile(path.join(folder,name),'fixture');
        await fsp.writeFile(path.join(reportDir,report),JSON.stringify({crf:request.settings.crf}));
        return [{name,verification:{status:'verified',report}}];
      }
    };
    let api2 = createCreoAPI(tmpRoot, {dataDir,engine});
    await api2.ready;

    // Helper with api2
    async function request2(method, pathname, bodyData = null) {
      const url = new URL('http://127.0.0.1' + pathname);
      let resBody = '', statusCode = 200;
      const req = {
        method,
        headers: { host: '127.0.0.1', origin: 'http://127.0.0.1' },
        [Symbol.asyncIterator]: async function* () { if (bodyData) yield Buffer.from(JSON.stringify(bodyData)); }
      };
      const res = { writeHead(code) { statusCode = code; }, end(d) { if (d) resBody += d; } };
      let token = '';
      await api2.handle({ method: 'GET', headers: { host: '127.0.0.1', origin: 'http://127.0.0.1' } }, { writeHead() {}, end(d) { token = JSON.parse(d).token; } }, new URL('http://127.0.0.1/api/creo/session'));
      req.headers['x-creo-token'] = token;
      await api2.handle(req, res, url);
      return { status: statusCode, json: resBody ? JSON.parse(resBody) : null };
    }

    assert.equal((await request2('POST','/api/creo/set-output-dir',{path:path.join(dataDir,'jobs')})).status,400);
    const jobRequest = {
      inputs: ['mock1'],
      settings: { mode: 'clean', formats: ['9:16'], copies: 1, tailmix: false },
      tails: [], music: [], tailMusic: []
    };
    const [jobRes,second]=await Promise.all([
      request2('POST','/api/creo/jobs?queue=1',jobRequest),
      request2('POST','/api/creo/jobs?queue=1',{...jobRequest,settings:{...jobRequest.settings,crf:31}})
    ]);

    assert.equal(jobRes.status, 202);
    assert.equal(second.status,202);
    assert.notEqual(jobRes.json.id,second.json.id);
    assert.ok(jobRes.json.id);
    assert.doesNotMatch(jobRes.json.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'should not be a raw UUID');
    assert.match(jobRes.json.id, /^Подготовка_PL_PAR_006.*_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}(_\d+)?$/u, 'readable format [Mode]_[Source]_[Extra]_[date]');
    assert.ok(fs.existsSync(jobRes.json.outputDir), 'output folder exists on disk');
    assert.ok((await fsp.readdir(jobRes.json.outputDir)).every(name=>!name.endsWith('.json')));
    assert.ok(fs.existsSync(path.join(tmpRoot,'data','jobs',jobRes.json.id,'request.json')));
    const saved = await request2('GET', '/api/creo/job-request?id='+encodeURIComponent(jobRes.json.id));
    assert.deepEqual(saved.json.inputs,['mock1']);

    for(const job of [jobRes.json,second.json]){
      const file=path.join(dataDir,'jobs',job.id,'job.json');
      let status;
      for(let i=0;i<50&&status!=='completed';i++){
        status=JSON.parse(await fsp.readFile(file,'utf8')).status;
        if(status!=='completed')await new Promise(resolve=>setTimeout(resolve,10));
      }
      assert.equal(status,'completed');
      assert.deepEqual(await fsp.readdir(job.outputDir),['001_result.mp4']);
    }
    api2.close();
    api2=createCreoAPI(tmpRoot,{dataDir,engine});
    await api2.ready;
    const report=await request2('GET','/api/creo/verification?job='+encodeURIComponent(second.json.id)+'&name=001_result.mp4');
    assert.equal(report.status,200);
    assert.equal(report.json.crf,31);
    assert.equal((await request2('POST','/api/creo/delete-job',{id:second.json.id})).status,200);
    assert.deepEqual(await fsp.readdir(second.json.outputDir),['001_result.mp4']);
    api2.close();
  } finally {
    await fsp.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('unfinished parts of an export that was cut off are removed at a later start', async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'creo-leftover-test-')), beside = path.join(root, 'videos');
  try {
    const id = 'Подготовка_clip_2026-12-01_10-00', state = path.join(root, 'data', 'jobs', id), results = path.join(root, 'data', 'results');
    const old = new Date(Date.now() - 2 * 3600e3), make = async (dir, name, time) => { const full = path.join(dir, name); await fsp.mkdir(full, { recursive: true }); await fsp.writeFile(path.join(full, 'part.mp4'), 'part'); if (time) await fsp.utimes(full, time, time); return full; };
    const gone = [await make(results, '.creomaker-work-aaaaaa', old), await make(beside, '.creomaker-work-bbbbbb', old)];
    const kept = [await make(results, '.creomaker-work-cccccc'), await make(beside, 'My videos', old)];
    await fsp.mkdir(state, { recursive: true });
    await fsp.writeFile(path.join(state, 'job.json'), JSON.stringify({ id, status: 'running', progress: 0.4, label: '', logs: [], outputs: [], createdAt: old.toISOString(), mode: 'clean', outputDir: path.join(beside, id) }));
    const api = createCreoAPI(root, { dataDir: path.join(root, 'data'), libraryDir: path.join(root, 'library'), desktop: true });
    await api.ready;
    for (let i = 0; i < 200 && gone.some(dir => fs.existsSync(dir)); i++) await new Promise(done => setTimeout(done, 10));
    assert.deepEqual(gone.map(dir => fs.existsSync(dir)), [false, false]);
    assert.deepEqual(kept.map(dir => fs.existsSync(path.join(dir, 'part.mp4'))), [true, true], 'a running export and other folders are not touched');
    api.close();
  } finally {
    await fsp.rm(root, { recursive: true, force: true });
  }
});
