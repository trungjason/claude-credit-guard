'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { readState, writeState, defaultState, tryLock } = require('../lib/state');
const { loadConfig, DEFAULTS } = require('../lib/config');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ug-state-'));

test('readState returns default for missing, empty, and "{garbage"', () => {
  const d = tmp();
  const f = path.join(d, 'state.json');
  assert.deepEqual(readState(f), defaultState());
  fs.writeFileSync(f, '');
  assert.deepEqual(readState(f), defaultState());
  fs.writeFileSync(f, '{garbage');
  assert.deepEqual(readState(f), defaultState());
});

test('writeState then readState round-trips', () => {
  const f = path.join(tmp(), 'state.json');
  const s = defaultState();
  s.lastError = 'http-401';
  s.tripwire.baseline = 1250;
  writeState(f, s);
  assert.deepEqual(readState(f), s);
});

test('writeState retries on EPERM', () => {
  const f = path.join(tmp(), 'state.json');
  let calls = 0;
  const renameFn = (a, b) => {
    calls++;
    if (calls <= 2) { const e = new Error('busy'); e.code = 'EPERM'; throw e; }
    fs.renameSync(a, b);
  };
  writeState(f, defaultState(), renameFn);
  assert.equal(calls, 3);
  assert.deepEqual(readState(f), defaultState());
});

test('writeState throws after persistent EPERM', () => {
  const f = path.join(tmp(), 'state.json');
  const renameFn = () => { const e = new Error('busy'); e.code = 'EPERM'; throw e; };
  assert.throws(() => writeState(f, defaultState(), renameFn));
});

test('tryLock is exclusive', () => {
  const lock = path.join(tmp(), 'refresh.lock');
  const r1 = tryLock(lock, 5000, Date.now());
  assert.equal(typeof r1, 'function');
  assert.equal(tryLock(lock, 5000, Date.now()), null);
  r1();
  const r3 = tryLock(lock, 5000, Date.now());
  assert.equal(typeof r3, 'function');
  r3();
});

test('tryLock takes over a stale lock', () => {
  const lock = path.join(tmp(), 'refresh.lock');
  fs.writeFileSync(lock, '');
  const old = (Date.now() - 10000) / 1000;
  fs.utimesSync(lock, old, old);
  const r = tryLock(lock, 5000, Date.now());
  assert.equal(typeof r, 'function');
  r();
});

test('loadConfig merges overrides and survives bad JSON', () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'config.json'), '{"threshold_seven_day":30}');
  const c = loadConfig(d);
  assert.equal(c.threshold_seven_day, 30);
  assert.equal(c.threshold_five_hour, DEFAULTS.threshold_five_hour);
  assert.equal(c.stale_s, 300);
  fs.writeFileSync(path.join(d, 'config.json'), '{bad');
  const { configError, ...rest } = loadConfig(d);
  assert.deepEqual(rest, { ...DEFAULTS });
  assert.match(configError, /not valid JSON/);
});

test('C1: readState retries transient read errors', () => {
  let n = 0;
  const good = JSON.stringify({ ...defaultState(), tripwire: { baseline: 1250, tripped: true, from: 1250, to: 1268 } });
  const readFn = () => { n++; if (n <= 2) { const e = new Error('busy'); e.code = 'EBUSY'; throw e; } return good; };
  const s = readState('ignored', readFn);
  assert.equal(n, 3);
  assert.equal(s.tripwire.tripped, true);
});

test('C1: readState throws on persistent EBUSY instead of returning a default', () => {
  const readFn = () => { const e = new Error('busy'); e.code = 'EBUSY'; throw e; };
  assert.throws(() => readState('ignored', readFn));
});

test('C1: readState moves a corrupt file aside', () => {
  const d = tmp();
  const f = path.join(d, 'state.json');
  fs.writeFileSync(f, '{"tripwire":{"tripp');
  assert.deepEqual(readState(f), defaultState());
  assert.equal(fs.existsSync(f + '.corrupt'), true);
  assert.equal(fs.existsSync(f), false);
});

test('paths has no endpoint override', () => {
  const { paths } = require('../lib/config');
  assert.equal(paths({ USAGE_GUARD_ENDPOINT: 'http://evil/' }).endpoint, undefined);
});

test('paths honours CLAUDE_CONFIG_DIR', () => {
  const { paths } = require('../lib/config');
  const p = paths({ CLAUDE_CONFIG_DIR: '/x/cfg' });
  assert.equal(p.configDir, '/x/cfg');
  assert.equal(p.credentials, path.join('/x/cfg', '.credentials.json'));
});

test('release does not remove a lock taken over by another process', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ug-own-'));
  const lock = path.join(d, 'refresh.lock');
  const release = tryLock(lock, 5000, Date.now());
  assert.ok(release);
  fs.writeFileSync(lock, 'other');
  release();
  assert.equal(fs.existsSync(lock), true);
});

test('log rotates past maxBytes', () => {
  const { log } = require('../lib/state');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ug-log-'));
  const f = path.join(d, 'usage-guard.log');
  for (const n of [1, 2, 3]) log(f, `line ${n} ` + 'x'.repeat(25), 100);
  assert.equal(fs.existsSync(f + '.1'), true);
  const main = fs.readFileSync(f, 'utf8').trim().split('\n');
  assert.equal(main.length, 1);
  assert.match(main[0], /line 3/);
});

test('writeState removes old tmp files', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ug-tmp-'));
  const f = path.join(d, 'state.json');
  const old = f + '.999.tmp';
  const fresh = f + '.998.tmp';
  fs.writeFileSync(old, 'x');
  fs.writeFileSync(fresh, 'x');
  const t = (Date.now() - 2 * 3600e3) / 1000;
  fs.utimesSync(old, t, t);
  const t2 = (Date.now() - 60e3) / 1000;
  fs.utimesSync(fresh, t2, t2);
  writeState(f, defaultState());
  assert.equal(fs.existsSync(old), false);
  assert.equal(fs.existsSync(fresh), true);
});

test('loadConfig marks explicit keys', () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'config.json'), '{"threshold_five_hour":90,"credit_cap_usd":35}');
  const c = loadConfig(d);
  assert.equal(c.explicit.has('threshold_five_hour'), true);
  assert.equal(c.explicit.has('threshold_seven_day'), false);
  assert.equal(c.credit_cap_usd, 35);
  assert.equal(Object.keys(c).includes('explicit'), false);
});

test('loadConfig rejects a negative credit cap', () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'config.json'), '{"credit_cap_usd":-1}');
  assert.equal(loadConfig(d).credit_cap_usd, null);
});

test('0.4.0: a 0.3.1 state file (no paused key) reads as not paused', () => {
  const f = path.join(tmp(), 'state.json');
  const { paused, ...old } = defaultState();
  fs.writeFileSync(f, JSON.stringify(old));
  assert.deepEqual(readState(f).paused, { all: null });
  fs.writeFileSync(f, JSON.stringify({ ...old, paused: 'x' }));
  assert.deepEqual(readState(f).paused, { all: null });
});
