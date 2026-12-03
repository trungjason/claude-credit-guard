'use strict';
// The model named in a session's transcript: the last main-thread assistant entry.
// Reads only the file's tail, and never throws.
const fs = require('fs');

function lastModel(file, maxBytes = 65536) {
  if (typeof file !== 'string' || !file) return null;
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, maxBytes);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').split('\n');
    if (len < size) lines.shift(); // the first line was cut
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i].trim();
      if (!line) continue;
      let e;
      try { e = JSON.parse(line); } catch { continue; }
      if (!e || e.type !== 'assistant' || e.isSidechain === true) continue;
      const m = e.message && e.message.model;
      if (typeof m === 'string' && m && !m.startsWith('<')) return m;
    }
    return null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch {}
  }
}

module.exports = { lastModel };
