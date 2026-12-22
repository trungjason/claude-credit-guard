'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { DEFAULTS } = require('../lib/config');
const { defaultState } = require('../lib/state');
const { parseEndpoint } = require('../lib/sources');
const { applyReading, updateTripwire, ack, effectiveWindow, needsRefresh, decide, defaultView, WHERE } = require('../lib/decide');

const NOW = Date.parse('2026-12-02T03:00:00Z');
const cfg = { ...DEFAULTS, endpoint_ttl_s: 30 }; // tests were written for a 30 s endpoint TTL
const fmt = () => 'T';
const fixture = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'endpoint-sample.json'), 'utf8'));

function endpointReading({ at = NOW, five = null, seven = null, credits = null } = {}) {
  return { at, five_hour: five, seven_day: seven, credits };
}
function withEndpoint(r) { return applyReading(defaultState(), r, 'endpoint'); }

test('allows at 40%', () => {
  const s = withEndpoint(parseEndpoint(fixture(), NOW));
  const d = decide(s, cfg, NOW, fmt);
  assert.equal(d.verdict, 'allow');
  assert.equal(d.warn, undefined);
});

test('blocks weekly at 95', () => {
  const s = withEndpoint(endpointReading({ five: { pct: 5, resetsAt: NOW + 1e6 }, seven: { pct: 95, resetsAt: NOW + 3600e3 } }));
  const d = decide(s, cfg, NOW, fmt);
  assert.equal(d.verdict, 'block');
  assert.equal(d.message, 'Usage guard: weekly limit at 95.0% (stop at 95%). Resets T. Work stopped to avoid usage credits.');
});

test('blocks 5-hour at 99.9, allows 5-hour at 94.9', () => {
  let s = withEndpoint(endpointReading({ five: { pct: 99.9, resetsAt: NOW + 1e6 }, seven: { pct: 10, resetsAt: NOW + 1e6 } }));
  const d = decide(s, cfg, NOW, fmt);
  assert.equal(d.verdict, 'block');
  assert.match(d.message, /^Usage guard: 5-hour limit at 99\.9%/);
  s = withEndpoint(endpointReading({ five: { pct: 94.9, resetsAt: NOW + 1e6 }, seven: { pct: 10, resetsAt: NOW + 1e6 } }));
  assert.equal(decide(s, cfg, NOW, fmt).verdict, 'allow');
});

test('merge takes max of fresh sources', () => {
  let s = withEndpoint(endpointReading({ five: { pct: 5, resetsAt: NOW + 1e6 }, seven: { pct: 90, resetsAt: NOW + 1e6 } }));
  s = applyReading(s, { at: NOW, five_hour: null, seven_day: { pct: 96, resetsAt: NOW + 1e6 } }, 'statusline');
  assert.equal(decide(s, cfg, NOW, fmt).verdict, 'block');
});

test('old status line ignored when fresh endpoint exists', () => {
  let s = applyReading(defaultState(), { at: NOW - 120e3, five_hour: null, seven_day: { pct: 96, resetsAt: NOW + 1e6 } }, 'statusline');
  s = applyReading(s, endpointReading({ five: { pct: 5, resetsAt: NOW + 1e6 }, seven: { pct: 50, resetsAt: NOW + 1e6 } }), 'endpoint');
  assert.equal(decide(s, cfg, NOW, fmt).verdict, 'allow');
});

test('reading taken after its reset time still high: unconfirmed block (spec step 3)', () => {
  const s = withEndpoint(endpointReading({ five: { pct: 5, resetsAt: NOW + 1e6 }, seven: { pct: 97, resetsAt: NOW - 1 } }));
  assert.deepEqual(effectiveWindow(s, 'seven_day', cfg, NOW), { status: 'known', pct: 97, resetsAt: NOW - 1, at: NOW });
  const d = decide(s, cfg, NOW, fmt);
  assert.equal(d.verdict, 'block');
  assert.equal(d.message, "Usage guard: can't confirm weekly usage (last seen 97.0%, unconfirmed stop at 85%): reset-pending. Work stopped.");
});

test('old high reading from before a reset that has passed: allow with warning (Review Focus 3)', () => {
  const s = withEndpoint(endpointReading({ at: NOW - 10e3, five: { pct: 5, resetsAt: NOW + 1e6 }, seven: { pct: 97, resetsAt: NOW - 5e3 } }));
  s.lastError = 'timeout';
  const d = decide(s, cfg, NOW, fmt);
  assert.equal(d.verdict, 'allow');
  assert.equal(d.warn, 'Usage guard: usage data unavailable (timeout); allowing work.');
});

test('stale data near limit blocks', () => {
  const s = withEndpoint(endpointReading({ at: NOW - 400e3, five: { pct: 5, resetsAt: NOW + 1e6 }, seven: { pct: 88, resetsAt: NOW + 1e6 } }));
  s.lastError = 'http-401';
  assert.deepEqual(effectiveWindow(s, 'seven_day', cfg, NOW), { status: 'unknown' });
  const d = decide(s, cfg, NOW, fmt);
  assert.equal(d.verdict, 'block');
  assert.equal(d.message, "Usage guard: can't confirm weekly usage (last seen 88.0%, unconfirmed stop at 85%): http-401. Work stopped.");
});

test('stale data far from limit warns', () => {
  const s = withEndpoint(endpointReading({ at: NOW - 400e3, five: { pct: 5, resetsAt: NOW + 1e6 }, seven: { pct: 40, resetsAt: NOW + 1e6 } }));
  s.lastError = 'http-401';
  const d = decide(s, cfg, NOW, fmt);
  assert.equal(d.verdict, 'allow');
  assert.equal(d.warn, 'Usage guard: usage data unavailable (http-401); allowing work.');
});

test('no data at all warns', () => {
  const s = defaultState();
  s.lastError = 'no-credentials';
  const d = decide(s, cfg, NOW, fmt);
  assert.equal(d.verdict, 'allow');
  assert.equal(d.warn, 'Usage guard: usage data unavailable (no-credentials); allowing work. ' + NO_TOKEN_WARN);
});

test('tripwire sequence', () => {
  const c = (used) => ({ enabled: true, used, limit: 4000 });
  let tw = updateTripwire(defaultState().tripwire, c(1250));
  assert.deepEqual(tw, { baseline: 1250, tripped: false, from: null, to: null });
  tw = updateTripwire(tw, c(1250.3));
  assert.equal(tw.tripped, false);
  tw = updateTripwire(tw, c(1258));
  assert.deepEqual(tw, { baseline: 1250, tripped: true, from: 1250, to: 1258 });

  const s = withEndpoint(parseEndpoint(fixture(), NOW));
  s.tripwire = tw;
  const d = decide(s, cfg, NOW, fmt);
  assert.equal(d.verdict, 'block');
  assert.equal(d.message, 'Usage guard: usage credits rose from $12.50 to $12.58. Work stopped.'); // 0.4.0: the way out is added by the hook

  tw = updateTripwire(tw, c(100));
  assert.equal(tw.tripped, true);
  tw = ack(tw, c(100));
  assert.deepEqual(tw, { baseline: 100, tripped: false, from: null, to: null });
  assert.throws(() => ack(tw, null), /credits unknown/);
});

test('rollover lowers baseline', () => {
  const tw = updateTripwire({ baseline: 1250, tripped: false, from: null, to: null }, { enabled: true, used: 0, limit: 4000 });
  assert.deepEqual(tw, { baseline: 0, tripped: false, from: null, to: null });
});

test('credits disabled leaves tripwire alone', () => {
  const before = { baseline: 1250, tripped: false, from: null, to: null };
  assert.deepEqual(updateTripwire(before, { enabled: false, used: 9999, limit: 4000 }), before);
  assert.deepEqual(updateTripwire(before, null), before);
});

test('applyReading from endpoint runs tripwire and clears lastError', () => {
  let s = defaultState();
  s.lastError = 'timeout';
  s = applyReading(s, parseEndpoint(fixture(), NOW), 'endpoint');
  assert.equal(s.lastError, null);
  assert.equal(s.tripwire.baseline, 1250);
  assert.deepEqual(s.credits, { enabled: true, used: 1250, limit: 4000 });
  assert.equal(s.lastKnown.seven_day.pct, 33.7);
});

test('needsRefresh', () => {
  assert.equal(needsRefresh(defaultState(), cfg, NOW), true);
  const mk = (at, seven) => withEndpoint(endpointReading({ at, five: { pct: 5, resetsAt: NOW + 1e6 }, seven }));
  assert.equal(needsRefresh(mk(NOW - 10e3, { pct: 40, resetsAt: NOW + 1e6 }), cfg, NOW), false);
  assert.equal(needsRefresh(mk(NOW - 31e3, { pct: 40, resetsAt: NOW + 1e6 }), cfg, NOW), true);
  assert.equal(needsRefresh(mk(NOW - 10e3, { pct: 97, resetsAt: NOW - 5e3 }), cfg, NOW), true);
  assert.equal(needsRefresh(mk(NOW - 1e3, { pct: 97, resetsAt: NOW - 5e3 }), cfg, NOW), false);
});

test('I4: expired token relaxes the unconfirmed band to the threshold', () => {
  const mk = (pct) => {
    const s = withEndpoint(endpointReading({ at: NOW - 400e3, five: { pct: 5, resetsAt: NOW + 1e6 }, seven: { pct, resetsAt: NOW + 1e6 } }));
    s.lastError = 'token-expired';
    return s;
  };
  const a = decide(mk(88), cfg, NOW, fmt);
  assert.equal(a.verdict, 'allow');
  assert.equal(a.warn, 'Usage guard: usage data unavailable (token-expired); allowing work.');
  assert.equal(decide(mk(96), cfg, NOW, fmt).verdict, 'block');
});

test('ackCommand points at this repo', () => {
  const { ackCommand } = require('../lib/decide');
  const c = ackCommand();
  assert.match(c, /^node ".*\/usage-guard\.js" ack$/);
  assert.equal(c.includes('\\'), false);
});

const NO_TOKEN_WARN = 'Usage guard: no login token found (no-credentials); credit protection is off. Plan limits still apply through the status line.';

test('no-token warns that credit protection is off', () => {
  const s = applyReading(defaultState(), { at: NOW, five_hour: { pct: 40, resetsAt: NOW + 1e6 }, seven_day: { pct: 40, resetsAt: NOW + 1e6 } }, 'statusline');
  s.lastError = 'no-credentials';
  const d = decide(s, cfg, NOW, fmt);
  assert.equal(d.verdict, 'allow');
  assert.equal(d.warn, NO_TOKEN_WARN);
});

test('token-expired gets no no-token warning', () => {
  const s = applyReading(defaultState(), { at: NOW, five_hour: { pct: 40, resetsAt: NOW + 1e6 }, seven_day: { pct: 40, resetsAt: NOW + 1e6 } }, 'statusline');
  s.lastError = 'token-expired';
  const d = decide(s, cfg, NOW, fmt);
  assert.equal(d.verdict, 'allow');
  assert.equal(d.warn, "Usage guard: can't read credit spend (token-expired); the credit tripwire is paused. Plan limits still apply.");
});

// ---- Monthly credit cap (Task 4) ----
function capCfg(extra = {}) {
  const c = { ...DEFAULTS, credit_cap_usd: 35, ...extra };
  Object.defineProperty(c, 'explicit', { value: new Set(Object.keys(extra).filter((k) => k.startsWith('threshold_'))), enumerable: false });
  return c;
}
function capState({ used = 1250, five = 50, seven = 50, at = NOW, enabled = true, resetsAt = NOW + 1e6, c = capCfg() } = {}) {
  return applyReading(defaultState(), endpointReading({
    at,
    five: { pct: five, resetsAt },
    seven: { pct: seven, resetsAt },
    credits: { enabled, used, limit: 4000 },
  }), 'endpoint', c);
}

test('cap: 3449 allows, 3450 blocks', () => {
  const c = capCfg();
  assert.equal(decide(capState({ used: 3449 }), c, NOW, fmt).verdict, 'allow');
  const d = decide(capState({ used: 3450 }), c, NOW, fmt);
  assert.equal(d.verdict, 'block');
  assert.equal(d.message, 'Usage guard: monthly credit cap reached ($34.50 of $35.00, stop at $34.50). Work stopped until your monthly credits reset.');
});

test('cap below current spend blocks at once', () => {
  const c = capCfg({});
  c.credit_cap_usd = 10;
  const d = decide(capState({ used: 1250, c }), c, NOW, fmt);
  assert.equal(d.verdict, 'block');
  assert.equal(d.message, 'Usage guard: monthly credit cap reached ($12.50 of $10.00, stop at $9.50). Work stopped until your monthly credits reset.');
});

test('cap: monthly figure falls, so allow', () => {
  const c = capCfg();
  let s = capState({ used: 3460 });
  assert.equal(decide(s, c, NOW, fmt).verdict, 'block');
  s = applyReading(s, endpointReading({ at: NOW + 1, five: { pct: 1, resetsAt: NOW + 1e6 }, seven: { pct: 1, resetsAt: NOW + 1e6 }, credits: { enabled: true, used: 100, limit: 4000 } }), 'endpoint', c);
  assert.equal(decide(s, c, NOW + 1, fmt).verdict, 'allow');
});

test('cap: tripwire tripped is ignored and its baseline follows used', () => {
  const c = capCfg();
  const s0 = defaultState();
  s0.tripwire = { baseline: 1000, tripped: true, from: 1000, to: 1100 };
  const s = applyReading(s0, endpointReading({ five: { pct: 50, resetsAt: NOW + 1e6 }, seven: { pct: 50, resetsAt: NOW + 1e6 }, credits: { enabled: true, used: 1200, limit: 4000 } }), 'endpoint', c);
  assert.deepEqual(s.tripwire, { baseline: 1200, tripped: false, from: null, to: null });
  s.tripwire.tripped = true; // even if something set it, cap mode ignores it
  assert.equal(decide(s, c, NOW, fmt).verdict, 'allow');
});

test('cap: 99% weekly allows (95% stop off)', () => {
  const c = capCfg();
  assert.equal(decide(capState({ seven: 99 }), c, NOW, fmt).verdict, 'allow');
});

test('cap: explicit threshold_five_hour 95 blocks the 5-hour window at 96%, weekly 99% still allowed', () => {
  const c = capCfg({ threshold_five_hour: 95 });
  const d = decide(capState({ five: 96, c }), c, NOW, fmt);
  assert.equal(d.verdict, 'block');
  assert.match(d.message, /^Usage guard: 5-hour limit at 96\.0%/);
  assert.equal(decide(capState({ five: 50, seven: 99, c }), c, NOW, fmt).verdict, 'allow');
});

test('cap: credits stale and weekly last known 98 blocks; 97.9 allows with the existing warning', () => {
  const c = capCfg();
  const s = capState({ seven: 98, at: NOW - 400e3 });
  s.lastError = 'http-401';
  const d = decide(s, c, NOW, fmt);
  assert.equal(d.verdict, 'block');
  assert.equal(d.message, "Usage guard: can't confirm credit spend (last seen 98.0% of the weekly limit, stop at 98%): http-401. Work stopped.");
  const s2 = capState({ seven: 97.9, at: NOW - 400e3 });
  s2.lastError = 'http-401';
  const d2 = decide(s2, c, NOW, fmt);
  assert.equal(d2.verdict, 'allow');
  assert.equal(d2.warn, 'Usage guard: usage data unavailable (http-401); allowing work.');
});

test('cap: token-expired with 99 allows, with 100 blocks', () => {
  const c = capCfg();
  const s = capState({ seven: 99, at: NOW - 400e3 });
  s.lastError = 'token-expired';
  assert.equal(decide(s, c, NOW, fmt).verdict, 'allow');
  const s2 = capState({ seven: 100, at: NOW - 400e3 });
  s2.lastError = 'token-expired';
  const d = decide(s2, c, NOW, fmt);
  assert.equal(d.verdict, 'block');
  assert.match(d.message, /stop at 100%\): token-expired/);
});

test('cap: lastKnown 99 whose window has reset does not block', () => {
  const c = capCfg();
  const s = capState({ seven: 99, at: NOW - 400e3, resetsAt: NOW - 1 });
  s.lastError = 'http-401';
  assert.equal(decide(s, c, NOW, fmt).verdict, 'allow');
});

test('cap: credits disabled, so no cap block', () => {
  const c = capCfg();
  assert.equal(decide(capState({ used: 9999, enabled: false }), c, NOW, fmt).verdict, 'allow');
});

// ---- Final review fixes ----
test('F1: cap mode does not trust credits the latest endpoint reading did not carry', () => {
  const c = capCfg();
  let s = capState({ used: 1000 });
  s = applyReading(s, endpointReading({ at: NOW + 31e3, five: { pct: 100, resetsAt: NOW + 1e6 }, seven: { pct: 50, resetsAt: NOW + 1e6 }, credits: null }), 'endpoint', c);
  const d = decide(s, c, NOW + 31e3, fmt);
  assert.equal(d.verdict, 'block');
  assert.match(d.message, /^Usage guard: can't confirm credit spend \(last seen 100\.0% of the 5-hour limit, stop at 98%\)/);
});

test('F3 (0.5.0): far from the plan limits, a stale credit reading is inferred unchanged', () => {
  const s = withEndpoint(endpointReading({ at: NOW - 1800e3, five: { pct: 5, resetsAt: NOW + 1e6 }, seven: { pct: 10, resetsAt: NOW + 1e6 }, credits: { enabled: true, used: 1250, limit: 4000 } }));
  s.readings.statusline = { at: NOW, five_hour: { pct: 5, resetsAt: NOW + 1e6 }, seven_day: { pct: 10, resetsAt: NOW + 1e6 } };
  s.lastError = 'http-429';
  assert.deepEqual(decide(s, cfg, NOW, fmt), { verdict: 'allow' });
});

// --- 0.3.0: model meters and credit state ---
const limitsFixture = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'endpoint-limits-sample.json'), 'utf8'));

test('a model meter is read like a window', () => {
  const s = applyReading(defaultState(), parseEndpoint(limitsFixture(), NOW), 'endpoint');
  assert.equal(effectiveWindow(s, 'fable', cfg, NOW).pct, 20.4);
  assert.equal(s.lastKnown.fable.pct, 20.4);
  assert.equal(s.creditsOn, false);
});

test('creditsOn is remembered through a reading that does not say', () => {
  let s = applyReading(defaultState(), parseEndpoint(limitsFixture(), NOW), 'endpoint');
  const b = limitsFixture(); delete b.extra_usage;
  s = applyReading(s, parseEndpoint(b, NOW + 1000), 'endpoint');
  assert.equal(s.creditsOn, false);
});

test('defaultState has creditsOn and noted', () => {
  assert.equal(defaultState().creditsOn, null);
  assert.equal(defaultState().noted, false);
});

// --- 0.3.0: decide from lines (Task 4) ---
const on = (s) => ({ ...s, creditsOn: true });
const at = (five, seven) => withEndpoint(endpointReading({ five: { pct: five, resetsAt: NOW + 1e6 }, seven: { pct: seven, resetsAt: NOW + 1e6 } }));
const withLimits = (limits) => ({ ...cfg, limits });

test('WHERE names every scope', () => {
  assert.deepEqual(WHERE, { global: 'set everywhere', project: 'set for this project', session: 'set for this session', launch: 'set at launch' });
});

test('credits off: no default stops', () => {
  assert.equal(decide({ ...at(96, 99), creditsOn: false }, cfg, NOW, fmt).verdict, 'allow');
});

test('credits unknown: default stops, as in 0.2.0', () => {
  const d = decide(at(96, 10), cfg, NOW, fmt);
  assert.equal(d.verdict, 'block');
  assert.equal(d.stop, 'default'); // 0.4.0: a default stop can be continued
  assert.equal(d.message, 'Usage guard: 5-hour limit at 96.0% (stop at 95%). Resets T. Work stopped to avoid usage credits.');
});

test('a hard line the user set stops with its own message', () => {
  const d = decide({ ...at(60.2, 10), creditsOn: false }, withLimits({ '5h': { hard: 60 } }), NOW, fmt);
  assert.equal(d.stop, 'hard');
  assert.equal(d.message, 'Usage guard: 5-hour limit at 60.2% (hard stop at 60%, set everywhere). Resets T. Work stopped.'); // 0.4.0: the way out is added by the hook
});

test('the unconfirmed band follows the line: 10 points below it', () => {
  const s = { ...defaultState(), creditsOn: false, lastError: 'timeout' };
  s.lastKnown = { ...s.lastKnown, five_hour: { pct: 52, resetsAt: NOW + 1e6, at: NOW - 9e6 } };
  const d = decide(s, withLimits({ '5h': { hard: 60 } }), NOW, fmt);
  assert.equal(d.verdict, 'block');
  assert.match(d.message, /can't confirm 5-hour usage \(last seen 52\.0%, unconfirmed stop at 50%\)/);
  s.lastKnown.five_hour = { pct: 49, resetsAt: NOW + 1e6, at: NOW - 9e6 };
  assert.equal(decide(s, withLimits({ '5h': { hard: 60 } }), NOW, fmt).verdict, 'allow');
});

test('a default turned off stays off; the other default stays', () => {
  const c = withLimits({ '5h': { hard: 'off' } });
  assert.equal(decide(on(at(99, 10)), c, NOW, fmt).verdict, 'allow');
  assert.equal(decide(on(at(10, 96)), c, NOW, fmt).verdict, 'block');
});

test('credits off by the user: no tripwire, no default stops', () => {
  const s = on(at(99, 99)); s.tripwire = { baseline: 100, tripped: true, from: 100, to: 200 };
  assert.equal(decide(s, withLimits({ credits: { hard: 'off' } }), NOW, fmt).verdict, 'allow');
});

test('a tripped tripwire stops with stop: credits', () => {
  const s = on(at(10, 10)); s.tripwire = { baseline: 100, tripped: true, from: 100, to: 200 };
  assert.equal(decide(s, cfg, NOW, fmt).stop, 'credits');
});

test('a hard line on a model meter', () => {
  const s = applyReading(defaultState(), parseEndpoint(limitsFixture(), NOW), 'endpoint'); // fable 20.4%
  const view = { ...defaultView(s, cfg), lines: [{ key: 'fable', kind: 'hard', value: 20, scope: 'project' }] };
  assert.match(decide(s, cfg, NOW, fmt, view).message, /^Usage guard: Fable weekly limit at 20\.4% \(hard stop at 20%, set for this project\)/);
});

test('the lowest hard line wins when two scopes set one', () => {
  const s = { ...at(72, 10), creditsOn: false };
  const view = { ...defaultView(s, cfg), lines: [
    { key: 'five_hour', kind: 'hard', value: 90, scope: 'global' }, { key: 'five_hour', kind: 'hard', value: 70, scope: 'project' }] };
  assert.match(decide(s, cfg, NOW, fmt, view).message, /hard stop at 70%, set for this project/);
});

test('defaultView: global and default lines, empty budgets and passes', () => {
  const v = defaultView(defaultState(), withLimits({ fable: { ask: 50 } }));
  assert.deepEqual(v.lines.map((l) => `${l.key} ${l.kind} ${l.value} ${l.scope}`), ['five_hour hard 95 default', 'seven_day hard 95 default', 'fable ask 50 global']);
  assert.deepEqual(v.budgets, { five_hour: null, seven_day: null });
  assert.deepEqual(v.passes, {});
  assert.deepEqual(v.unknownModelLines, []);
});

test('needsRefresh follows a user hard line past its reset', () => {
  const s = { ...withEndpoint(endpointReading({ at: NOW - 10e3, five: { pct: 70, resetsAt: NOW - 1 }, seven: { pct: 10, resetsAt: NOW + 1e6 } })), creditsOn: false };
  assert.equal(needsRefresh(s, cfg, NOW), false);
  assert.equal(needsRefresh(s, withLimits({ '5h': { hard: 60 } }), NOW), true);
});

test('credits budget with credits off on the account: no blind-spend stop', () => {
  const s = { ...defaultState(), creditsOn: false, lastError: 'http-401' };
  s.lastKnown = { ...s.lastKnown, seven_day: { pct: 99, resetsAt: NOW + 1e6, at: NOW - 9e6 } };
  assert.equal(decide(s, withLimits({ credits: { hard: 35 } }), NOW, fmt).verdict, 'allow');
});

// --- 0.3.0: ask lines (Task 5) ---
const ask = (key, value, scope = 'global') => ({ key, kind: 'ask', value, scope });
const viewOf = (s, lines, passes = {}) => ({ ...defaultView(s, cfg), lines, passes });
const off = (s) => ({ ...s, creditsOn: false });

test('an ask line stops with stop: ask and lists what was reached', () => {
  const s = off(at(80.4, 10));
  const d = decide(s, cfg, NOW, fmt, viewOf(s, [ask('five_hour', 80, 'project'), ask('five_hour', 90)]));
  assert.equal(d.stop, 'ask');
  assert.equal(d.verdict, 'block');
  assert.deepEqual(d.reached, [{ key: 'five_hour', value: 80, resetsAt: NOW + 1e6 }]);
  assert.equal(d.message, 'Usage guard: 5-hour limit at 80.4% (your limit: 80%, set for this project). Resets T. Work stopped.');
});

test('a passed line is skipped; a higher one still stops', () => {
  const pass = { five_hour: { upTo: 80, budget: false, resetsAt: NOW + 1e6 } };
  let s = off(at(85, 10));
  assert.equal(decide(s, cfg, NOW, fmt, viewOf(s, [ask('five_hour', 80), ask('five_hour', 90)], pass)).verdict, 'allow');
  s = off(at(91, 10));
  assert.deepEqual(decide(s, cfg, NOW, fmt, viewOf(s, [ask('five_hour', 80), ask('five_hour', 90)], pass)).reached.map((r) => r.value), [90]);
});

test('a hard line is never passed', () => {
  const s = off(at(85, 10));
  const view = viewOf(s, [{ key: 'five_hour', kind: 'hard', value: 80, scope: 'global' }], { five_hour: { upTo: 100, budget: false, resetsAt: NOW + 1e6 } });
  assert.equal(decide(s, cfg, NOW, fmt, view).stop, 'hard');
});

test('a hard stop comes before an ask stop', () => {
  const s = off(at(85, 10));
  const view = viewOf(s, [ask('five_hour', 50), { key: 'five_hour', kind: 'hard', value: 80, scope: 'global' }]);
  assert.equal(decide(s, cfg, NOW, fmt, view).stop, 'hard');
});

test('a pass survives reset-time jitter and ends with a new window (Review Focus 5)', () => {
  const pass = { five_hour: { upTo: 80, budget: false, resetsAt: NOW + 1e6 } };
  const jitter = off(withEndpoint(endpointReading({ five: { pct: 85, resetsAt: NOW + 1e6 + 200000 }, seven: { pct: 10, resetsAt: NOW + 9e8 } })));
  assert.equal(decide(jitter, cfg, NOW, fmt, viewOf(jitter, [ask('five_hour', 80)], pass)).verdict, 'allow');
  const next = off(withEndpoint(endpointReading({ five: { pct: 85, resetsAt: NOW + 1e6 + 18000e3 }, seven: { pct: 10, resetsAt: NOW + 9e8 } })));
  assert.equal(decide(next, cfg, NOW, fmt, viewOf(next, [ask('five_hour', 80)], pass)).stop, 'ask');
});

test('with usage unreadable, an ask line stops only on what the running window had already reached (0.7.0)', () => {
  const s = off(defaultState()); s.lastError = 'timeout'; s.lastKnown.five_hour = { pct: 99, resetsAt: NOW + 1e6, at: NOW - 9e6 };
  const line = (v) => viewOf(s, [ask('five_hour', v)]);
  const d = decide(s, cfg, NOW, fmt, line(80));
  assert.equal(d.stop, 'ask');
  assert.match(d.message, /last seen at 99\.0%.*can't be read now \(timeout\)/);
  for (const lk of [{ pct: 79, resetsAt: NOW + 1e6, at: NOW - 9e6 }, { pct: 99, resetsAt: NOW - 1, at: NOW - 9e6 }]) {
    s.lastKnown.five_hour = lk;
    const a = decide(s, cfg, NOW, fmt, line(80));
    assert.equal(a.verdict, 'allow');
    assert.match(a.warn, /usage data unavailable/);
  }
});

test('an unreadable model meter with an ask line joins the warning', () => {
  const s = off(at(10, 10));
  const d = decide(s, cfg, NOW, fmt, viewOf(s, [ask('fable', 50)]));
  assert.equal(d.verdict, 'allow');
  assert.match(d.warn, /usage data unavailable/);
});

test('ask lines on two meters are both listed', () => {
  const s = off(applyReading(defaultState(), parseEndpoint(limitsFixture(), NOW), 'endpoint')); // 5h 12.3, fable 20.4
  const d = decide(s, cfg, NOW, fmt, viewOf(s, [ask('five_hour', 10), ask('fable', 20)]));
  assert.deepEqual(d.reached.map((r) => r.key).sort(), ['fable', 'five_hour']);
});

// --- 0.4.0: continue passes the default 95% stops; every stop carries a cause ---
const R95 = NOW + 1e6;
const dpass = (resetsAt = R95) => ({ seven_day: { upTo: null, budget: false, default: true, resetsAt } });

test('a default stop carries stop:"default", cause:"line" and reached', () => {
  const s = on(at(10, 96));
  const d = decide(s, cfg, NOW, fmt);
  assert.equal(d.stop, 'default');
  assert.equal(d.cause, 'line');
  assert.deepEqual(d.line, { key: 'seven_day', value: 95, scope: 'default' });
  assert.deepEqual(d.reached, [{ key: 'seven_day', value: 95, resetsAt: R95, default: true }]);
});

test('a default pass lets the default line through', () => {
  const s = on(at(10, 96));
  assert.equal(decide(s, cfg, NOW, fmt, { ...defaultView(s, cfg), passes: dpass() }).verdict, 'allow');
});

test('a default pass does not cover a user hard line at 95', () => {
  const s = on(at(10, 96));
  const c = withLimits({ week: { hard: 95 } });
  const d = decide(s, c, NOW, fmt, { ...defaultView(s, c), passes: dpass() });
  assert.equal(d.stop, 'hard');
  assert.equal(d.cause, 'line');
});

test('a default pass from the last window does not apply (Review Focus 5)', () => {
  const s = on(at(10, 96));
  const d = decide(s, cfg, NOW, fmt, { ...defaultView(s, cfg), passes: dpass(R95 - 7 * 86400e3) });
  assert.equal(d.stop, 'default');
});

test('the unconfirmed band is not passed', () => {
  const s = on({ ...defaultState(), lastError: 'timeout' });
  s.lastKnown = { ...s.lastKnown, seven_day: { pct: 90, resetsAt: R95, at: NOW - 9e6 } };
  const d = decide(s, withLimits({ week: { hard: 95 } }), NOW, fmt, { ...defaultView(s, withLimits({ week: { hard: 95 } })), passes: dpass() });
  assert.equal(d.stop, 'hard');
  assert.equal(d.cause, 'unconfirmed');
  assert.match(d.message, /Work stopped\.$/);
});

test('credit verdicts carry their cause', () => {
  const tw = on(at(10, 10)); tw.tripwire = { baseline: 100, tripped: true, from: 100, to: 200 };
  assert.equal(decide(tw, cfg, NOW, fmt).cause, 'tripwire');
  assert.equal(decide(capState({ used: 3450 }), capCfg(), NOW, fmt).cause, 'budget');
  const blind = capState({ seven: 98, at: NOW - 9e6 }); blind.lastError = 'http-401';
  blind.lastKnown = { ...blind.lastKnown, seven_day: { pct: 98, resetsAt: NOW + 1e6, at: NOW - 9e6 } };
  const d = decide(blind, capCfg(), NOW, fmt);
  assert.equal(d.stop, 'credits');
  assert.equal(d.cause, 'unconfirmed');
});

test('an ask stop carries cause:"ask"', () => {
  const s = off(at(80.4, 10));
  assert.equal(decide(s, cfg, NOW, fmt, viewOf(s, [ask('five_hour', 80)])).cause, 'ask');
});

// --- 0.5.0: headroom-paced checks ---
const { refreshIntervalMs } = require('../lib/decide');
const cfg60 = { ...DEFAULTS };
function planState({ five, seven, slAgeMs = 0, models = {}, epAgeMs = 0, credits = { enabled: true, used: 1250, limit: 4000 } }) {
  const win = (pct) => ({ pct, resetsAt: NOW + 1e6 });
  let s = applyReading(defaultState(), { at: NOW - epAgeMs, five_hour: win(five), seven_day: win(seven), models, credits, creditsOn: true }, 'endpoint');
  s = applyReading(s, { at: NOW - slAgeMs, five_hour: win(five), seven_day: win(seven) }, 'statusline');
  return s;
}

test('0.5.0: interval follows headroom', () => {
  assert.equal(refreshIntervalMs(planState({ five: 34, seven: 22 }), cfg60, NOW), 900e3);
  assert.equal(refreshIntervalMs(planState({ five: 75, seven: 22 }), cfg60, NOW), 300e3);
  assert.equal(refreshIntervalMs(planState({ five: 92, seven: 22 }), cfg60, NOW), 60e3);
});

test('0.5.0: a stale status line keeps the 60 s cadence', () => {
  assert.equal(refreshIntervalMs(planState({ five: 34, seven: 22, slAgeMs: 61e3 }), cfg60, NOW), 60e3);
  assert.equal(refreshIntervalMs(withEndpoint(endpointReading({ five: { pct: 5, resetsAt: NOW + 1e6 }, seven: { pct: 5, resetsAt: NOW + 1e6 } })), cfg60, NOW), 60e3);
});

test('0.5.0: a model line near its stop shortens the interval', () => {
  const s = planState({ five: 20, seven: 20, models: { fable: { pct: 45, resetsAt: NOW + 1e6, name: 'Fable' } } });
  const fable = { key: 'fable', kind: 'ask', value: 50, scope: 'project' };
  assert.equal(refreshIntervalMs(s, cfg60, NOW, { lines: [fable], unknownModelLines: [] }), 60e3);
  assert.equal(refreshIntervalMs(s, cfg60, NOW, { lines: [], unknownModelLines: [fable] }), 60e3);
});

test('0.5.0: a model line for an unreported model is ignored', () => {
  const s = planState({ five: 20, seven: 20 });
  const fable = { key: 'fable', kind: 'ask', value: 50, scope: 'global' };
  assert.equal(refreshIntervalMs(s, cfg60, NOW, { lines: [fable], unknownModelLines: [] }), 900e3);
});

test('0.5.0: credit protection off and no model lines still caps at endpoint_max_s', () => {
  const s = planState({ five: 95, seven: 22 });
  assert.equal(refreshIntervalMs(s, { ...cfg60, limits: { credits: { hard: 'off' } } }, NOW, { lines: [], unknownModelLines: [] }), 900e3);
});

test('final: credits switched off on the account still count plan headroom', () => {
  const s = planState({ five: 95, seven: 22 });
  s.creditsOn = false; // the user may switch extra usage on at the limit
  assert.equal(refreshIntervalMs(s, cfg60, NOW, { lines: [], unknownModelLines: [] }), 60e3);
});

test('final: a model line already reached does not pin the interval', () => {
  const s = planState({ five: 20, seven: 20, models: { fable: { pct: 70, resetsAt: NOW + 1e6, name: 'Fable' } } });
  const fable = { key: 'fable', kind: 'ask', value: 50, scope: 'global' };
  assert.equal(refreshIntervalMs(s, cfg60, NOW, { lines: [fable], unknownModelLines: [] }), 900e3);
});

test('0.5.0: endpoint_max_s at or below the TTL restores the old cadence', () => {
  const s = planState({ five: 10, seven: 10 });
  assert.equal(refreshIntervalMs(s, { ...cfg60, endpoint_max_s: 60 }, NOW), 60e3);
  assert.equal(refreshIntervalMs(s, { ...cfg60, endpoint_max_s: 10 }, NOW), 60e3);
  assert.equal(refreshIntervalMs(s, { ...cfg60, endpoint_max_s: 200 }, NOW), 200e3);
});

test('0.5.0: needsRefresh with a 10-minute-old reading', () => {
  assert.equal(needsRefresh(planState({ five: 34, seven: 22, epAgeMs: 600e3 }), cfg60, NOW), false);
  assert.equal(needsRefresh(planState({ five: 92, seven: 22, epAgeMs: 600e3 }), cfg60, NOW), true);
});

test('0.5.0: model readings last interval + stale_s', () => {
  const fable = { pct: 20, resetsAt: NOW + 1e6, name: 'Fable' };
  assert.equal(effectiveWindow(planState({ five: 10, seven: 10, epAgeMs: 720e3, models: { fable } }), 'fable', cfg60, NOW).status, 'known');
  assert.equal(effectiveWindow(planState({ five: 10, seven: 10, epAgeMs: 1500e3, models: { fable } }), 'fable', cfg60, NOW).status, 'unknown');
});

// --- 0.5.0: credits inferred safe ---
const { creditsInferred } = require('../lib/decide');
const STALE_CREDITS_WARN = "Usage guard: can't read credit spend (http-429); the credit tripwire is paused. Plan limits still apply.";
const inferState = ({ five = 50, slAgeMs = 0, used = 1250 } = {}) => {
  const s = planState({ five, seven: 20, slAgeMs, epAgeMs: 1800e3, credits: { enabled: true, used, limit: 4000 } });
  s.lastError = 'http-429';
  return s;
};

test('0.5.0: no inference near the plan limit', () => {
  const s = inferState({ five: 91 });
  assert.equal(creditsInferred(s, cfg60, NOW), false);
  assert.equal(decide(s, cfg60, NOW, fmt).warn, STALE_CREDITS_WARN);
});

test('0.5.0: no inference on a stale status line', () => {
  const s = inferState({ slAgeMs: 61e3 });
  assert.equal(creditsInferred(s, cfg60, NOW), false);
  assert.equal(decide(s, cfg60, NOW, fmt).warn, STALE_CREDITS_WARN);
});

test('0.5.0: a peak above 90 blocks inference until a credit reading', () => {
  let s = inferState({ five: 20 });
  assert.equal(creditsInferred(s, cfg60, NOW), true);
  s = applyReading(s, { at: NOW - 30e3, five_hour: { pct: 100, resetsAt: NOW - 10e3 }, seven_day: { pct: 20, resetsAt: NOW + 1e6 } }, 'statusline');
  s = applyReading(s, { at: NOW, five_hour: { pct: 10, resetsAt: NOW + 18000e3 }, seven_day: { pct: 20, resetsAt: NOW + 1e6 } }, 'statusline');
  s.lastError = 'http-429';
  assert.equal(creditsInferred(s, cfg60, NOW), false);
  assert.equal(decide(s, cfg60, NOW, fmt).warn, STALE_CREDITS_WARN);
  s = applyReading(s, { at: NOW, five_hour: { pct: 10, resetsAt: NOW + 18000e3 }, seven_day: { pct: 20, resetsAt: NOW + 1e6 }, models: {}, credits: { enabled: true, used: 1300, limit: 4000 }, creditsOn: true }, 'endpoint');
  assert.equal(s.peakSinceCredits, 20);
  assert.equal(creditsInferred(s, cfg60, NOW + 1800e3 - 1), false, 'status line no longer fresh then');
  s.readings.statusline.at = NOW + 1800e3;
  assert.equal(creditsInferred(s, cfg60, NOW + 1800e3), true);
});

test('0.5.0: budget mode compares the last known spend under inference', () => {
  const c = { ...cfg60, credit_cap_usd: 35 };
  const d = decide(inferState({ used: 3460 }), c, NOW, fmt);
  assert.equal(d.stop, 'credits');
  assert.equal(d.cause, 'budget');
  assert.deepEqual(decide(inferState({ used: 1000 }), c, NOW, fmt), { verdict: 'allow' });
});

test('0.5.0: an endpoint reading without credits blocks inference and keeps the baseline', () => {
  let s = inferState();
  const baseline = s.tripwire.baseline;
  s = applyReading(s, { at: NOW - 1700e3, five_hour: { pct: 50, resetsAt: NOW + 1e6 }, seven_day: { pct: 20, resetsAt: NOW + 1e6 }, models: {}, credits: null, creditsOn: null }, 'endpoint');
  s.lastError = 'http-429';
  assert.equal(s.tripwire.baseline, baseline);
  assert.deepEqual(s.credits, { enabled: true, used: 1250, limit: 4000 });
  assert.equal(creditsInferred(s, cfg60, NOW), false);
});
