'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadConfig, saveGlobalLimits, DEFAULTS } = require('../lib/config');
const { setLine } = require('../lib/limits');

function dirWith(obj) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-config-'));
  if (obj !== undefined) fs.writeFileSync(path.join(d, 'config.json'), typeof obj === 'string' ? obj : JSON.stringify(obj));
  return d;
}

test('DEFAULTS has an unconfirmed margin of 10', () => {
  assert.equal(DEFAULTS.unconfirmed_margin, 10);
});

test('loadConfig reads a 0.2.0 file as lines', () => {
  const cfg = loadConfig(dirWith({ threshold_five_hour: 90, credit_cap_usd: 35, near_limit_fail_closed: 80 }));
  assert.deepEqual(cfg.limits, { '5h': { hard: 90 }, credits: { hard: 35 } });
  assert.equal(cfg.credit_cap_usd, 35);
  assert.equal(cfg.unconfirmed_margin, 15);
  assert.deepEqual(cfg.limitProblems, []);
});

test('loadConfig: the limits key wins over a legacy key for the same slot', () => {
  const cfg = loadConfig(dirWith({ threshold_five_hour: 90, limits: { '5h': { hard: 70, ask: 50 } } }));
  assert.deepEqual(cfg.limits['5h'], { hard: 70, ask: 50 });
});

test('loadConfig: a credit budget from limits sets credit_cap_usd; 0 and off do not', () => {
  assert.equal(loadConfig(dirWith({ limits: { credits: { hard: 12 } } })).credit_cap_usd, 12);
  assert.equal(loadConfig(dirWith({ limits: { credits: { hard: 0 } } })).credit_cap_usd, null);
  assert.equal(loadConfig(dirWith({ limits: { credits: { hard: 'off' } } })).credit_cap_usd, null);
});

test('loadConfig reports bad entries instead of failing', () => {
  const cfg = loadConfig(dirWith({ limits: { '5h': { ask: 500 } } }));
  assert.deepEqual(cfg.limits, {});
  assert.equal(cfg.limitProblems.length, 1);
});

test('loadConfig: an explicit margin is kept, a near line above 95 gives 0', () => {
  assert.equal(loadConfig(dirWith({ unconfirmed_margin: 4 })).unconfirmed_margin, 4);
  assert.equal(loadConfig(dirWith({ near_limit_fail_closed: 99 })).unconfirmed_margin, 0);
});

test('saveGlobalLimits rewrites a 0.2.0 file once and keeps the other keys', () => {
  const dir = dirWith({ threshold_five_hour: 90, credit_cap_usd: 35, near_limit_fail_closed: 85, endpoint_ttl_s: 30, statusline_passthrough: 'x' });
  const out = saveGlobalLimits(dir, (l) => setLine(l, 'fable', 'ask', 50));
  const want = { '5h': { hard: 90 }, credits: { hard: 35 }, fable: { ask: 50 } };
  assert.deepEqual(out, want);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')), {
    endpoint_ttl_s: 30, statusline_passthrough: 'x', unconfirmed_margin: 10, limits: want });
  assert.deepEqual(fs.readdirSync(dir), ['config.json']); // no temp file left behind
});

test('saveGlobalLimits creates the file when there is none', () => {
  const dir = dirWith();
  saveGlobalLimits(dir, (l) => setLine(l, '5h', 'ask', 80));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')), { limits: { '5h': { ask: 80 } } });
});

test('0.5.0: endpoint_max_s defaults to 900 and can be set', () => {
  assert.equal(DEFAULTS.endpoint_max_s, 900);
  assert.equal(loadConfig(dirWith({ endpoint_max_s: 120 })).endpoint_max_s, 120);
});
