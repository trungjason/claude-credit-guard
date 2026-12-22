'use strict';
// Reading and writing the small JSON files people also edit by hand (config.json, the project
// file). A file that exists but can't be read is never treated as empty: that would drop its
// limits without a word, and the next write would erase them.
const fs = require('fs');

const TRIES = 10;
const RETRY_DELAY_MS = 25;
const RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function retrying(fn) {
  for (let attempt = 1; ; attempt++) {
    try {
      return fn();
    } catch (e) {
      if (attempt >= TRIES || !RETRY_CODES.has(e.code)) throw e;
      sleepMs(RETRY_DELAY_MS);
    }
  }
}

// { raw } when the file holds a JSON object, { missing: true } when there is none, else
// { why } in words that follow the file's name ("is not valid JSON").
function readJsonObject(file, { maxBytes = Infinity } = {}) {
  let text;
  try {
    const st = fs.statSync(file); // before opening: a pipe or a device would never end
    if (!st.isFile()) return { why: 'is not a regular file' };
    if (st.size > maxBytes) return { why: `is too big (over ${Math.round(maxBytes / 1024)} KB)` };
    text = retrying(() => fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return { missing: true };
    return { why: `could not be read (${e.code || 'error'})` };
  }
  let raw;
  try { raw = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { return { why: 'is not valid JSON' }; }
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? { raw } : { why: 'is not a JSON object' };
}

// The same, for a caller about to write the file back: missing is {}, unreadable throws.
function readForUpdate(file) {
  const r = readJsonObject(file);
  if (!r.why) return r.raw || {};
  const e = new Error(`${file} ${r.why}; nothing changed. Fix the file or delete it, then try again`);
  e.forUser = true;
  throw e;
}

function writeJson(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
  try {
    retrying(() => fs.renameSync(tmp, file));
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    throw e;
  }
}

module.exports = { readJsonObject, readForUpdate, writeJson, sleepMs };
