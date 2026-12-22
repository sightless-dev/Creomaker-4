'use strict';
const fs = require('node:fs/promises');
/** Gives a finished file its place. Windows refuses to rename a file while an antivirus or the search index reads it;
    that takes a moment, so a finished export is not lost to it: about four seconds of attempts. */
async function move(from, to) {
  for (let wait = 15; ; wait *= 2) try { return await fs.rename(from, to); } catch (error) {
    if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || wait > 2000) throw error;
    await new Promise(done => setTimeout(done, wait));
  }
}
module.exports = { move };
