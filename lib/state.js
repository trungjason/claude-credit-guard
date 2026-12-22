'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_WARNED = 300; // one entry per session and kind of warning
const RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

function defaultState() {
  return {
    readings: { endpoint: null, statusline: null },
    lastKnown: { five_hour: null, seven_day: null },
    tripwire: { baseline: null, tripped: false, from: null, to: null },
    credits: null,
    creditsOn: null,
    noted: false,
    lastError: null,
    statuslineSeen: null,
    warned: [],
    sessions: {},
    paused: { all: null },
  };
}

const TRIES = 10;
const LOG_MAX_BYTES = 262144;
const TMP_MAX_AGE_MS = 3600e3;
const RETRY_DELAY_MS = 25;

// Only a missing file means "fresh start". Transient read errors are retried and then
// thrown (never answered with a default, which would silently clear a tripped tripwire).
// A corrupt file is moved aside to state.json.corrupt so it can be inspected.
function readState(file, readFn = fs.readFileSync) {
  let text;
  for (let attempt = 1; ; attempt++) {
    try {
      text = readFn(file, 'utf8');
      break;
    } catch (e) {
      if (e.code === 'ENOENT') return defaultState();
      if (attempt >= TRIES || !RETRY_CODES.has(e.code)) throw e;
      sleepMs(RETRY_DELAY_MS);
    }
  }
  let raw;
  try { raw = JSON.parse(text); } catch { raw = undefined; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    try { fs.renameSync(file, file + '.corrupt'); } catch {}
    return defaultState();
  }
  {
    const d = defaultState();
    return {
      ...d,
      ...raw,
      readings: { ...d.readings, ...(raw.readings || {}) },
      lastKnown: { ...d.lastKnown, ...(raw.lastKnown || {}) },
      tripwire: { ...d.tripwire, ...(raw.tripwire || {}) },
      warned: Array.isArray(raw.warned) ? raw.warned.slice(-MAX_WARNED) : [],
      sessions: raw.sessions && typeof raw.sessions === 'object' && !Array.isArray(raw.sessions) ? raw.sessions : {},
      paused: { all: raw.paused && raw.paused.all && typeof raw.paused.all.at === 'number' ? raw.paused.all : null },
    };
  }
}

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function writeState(file, state, renameFn = fs.renameSync) {
  const tmp = `${file}.${process.pid}.tmp`;
  const out = { ...state, warned: (state.warned || []).slice(-MAX_WARNED) };
  fs.writeFileSync(tmp, JSON.stringify(out, null, 2));
  for (let attempt = 1; ; attempt++) {
    try {
      renameFn(tmp, file);
      cleanOldTmp(file);
      return;
    } catch (e) {
      if (attempt >= TRIES || !RETRY_CODES.has(e.code)) {
        try { fs.unlinkSync(tmp); } catch {}
        throw e;
      }
      sleepMs(RETRY_DELAY_MS);
    }
  }
}

// Leftover temp files from a crashed writer (state.json.<pid>.tmp) are removed once old.
function cleanOldTmp(file) {
  try {
    const dir = path.dirname(file);
    const prefix = path.basename(file) + '.';
    const now = Date.now();
    for (const name of fs.readdirSync(dir)) {
      if (!name.startsWith(prefix) || !name.endsWith('.tmp')) continue;
      const p = path.join(dir, name);
      try {
        if (now - fs.statSync(p).mtimeMs > TMP_MAX_AGE_MS) fs.unlinkSync(p);
      } catch {}
    }
  } catch {}
}

function tryLock(lockFile, staleMs, nowMs) {
  // The release only removes the lock if it still holds our token: a lock taken over
  // as stale by another process is left alone.
  const token = `${process.pid}:${crypto.randomBytes(6).toString('hex')}`;
  const take = () => {
    const fd = fs.openSync(lockFile, 'wx');
    fs.writeSync(fd, token);
    fs.closeSync(fd);
    return () => {
      try {
        if (fs.readFileSync(lockFile, 'utf8') === token) fs.unlinkSync(lockFile);
      } catch {}
    };
  };
  try {
    return take();
  } catch (e) {
    if (e.code !== 'EEXIST') return null;
  }
  try {
    const age = nowMs - fs.statSync(lockFile).mtimeMs;
    if (age <= staleMs) return null;
    fs.unlinkSync(lockFile);
    return take();
  } catch {
    return null;
  }
}

// Runs fn while holding a lock file, waiting up to waitMs for it. Null when it stays busy.
function withFileLock(lockFile, staleMs, waitMs, fn) {
  const deadline = Date.now() + waitMs;
  let release = tryLock(lockFile, staleMs, Date.now());
  while (!release && Date.now() < deadline) {
    sleepMs(RETRY_DELAY_MS);
    release = tryLock(lockFile, staleMs, Date.now());
  }
  if (!release) return null;
  try { return fn(); } finally { release(); }
}

function log(file, line, maxBytes = LOG_MAX_BYTES) {
  try {
    try {
      if (fs.statSync(file).size > maxBytes) fs.renameSync(file, file + '.1');
    } catch {}
    fs.appendFileSync(file, `${new Date().toISOString()} ${line}\n`);
  } catch {}
}

module.exports = { defaultState, readState, writeState, tryLock, withFileLock, log, MAX_WARNED };
