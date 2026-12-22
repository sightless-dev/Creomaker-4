'use strict';
const fsp = require('node:fs/promises');
/** Puts the folder `from` in the place of `to`. Right after installing, an antivirus still reads the new files, and
    Windows does not rename a folder with open files: some seconds of attempts, then the files are copied instead. */
async function replaceFolder(from, to) {
  const windows = process.platform === 'win32';
  await fsp.rm(to, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(error => { if (!windows) throw error; });
  for (let wait = 50; wait < 2000; wait *= 2) {
    try { return await fsp.rename(from, to); } catch (error) { if (!windows) throw error; }
    await new Promise(done => setTimeout(done, wait));
  }
  await fsp.cp(from, to, { recursive: true, force: true });
  await fsp.rm(from, { recursive: true, force: true }).catch(() => {});
}
module.exports = { replaceFolder };
