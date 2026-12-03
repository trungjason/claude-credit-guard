'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeLimits, parseLimitWords, setLine, legacyLimits, globalLimits, creditMode, linesFor, budgetsFor, parseLaunch } = require('../lib/limits');
const { DEFAULTS } = require('../lib/config');

test('parseLimitWords', () => {
  assert.deepEqual(parseLimitWords(['5h', '80']), { meter: '5h', slot: 'ask', value: 80 });
  assert.deepEqual(parseLimitWords(['5H', '80%', '--hard']), { meter: '5h', slot: 'hard', value: 80 });
  assert.deepEqual(parseLimitWords(['week', '+10']), { meter: 'week', slot: 'budget', value: 10 });
  assert.deepEqual(parseLimitWords(['credits', '$35']), { meter: 'credits', slot: 'hard', value: 35 });
  assert.deepEqual(parseLimitWords(['credits', '0']), { meter: 'credits', slot: 'hard', value: 0 });
  assert.deepEqual(parseLimitWords(['fable', 'off']), { meter: 'fable', slot: 'ask', value: 'off' });
  assert.deepEqual(parseLimitWords(['5h', 'off', '--hard']), { meter: '5h', slot: 'hard', value: 'off' });
  assert.deepEqual(parseLimitWords(['credits', 'off']), { meter: 'credits', slot: 'hard', value: 'off' });
  for (const bad of [[], ['5h'], ['5h', 'abc'], ['5h', '0'], ['5h', '101'], ['5h', '+25', '--hard'],
    ['fable', '+5'], ['credits', '50%'], ['credits', '-1'], ['5h', '80', '--loud'], ['80', '5h'],
    ['5h', '$5'], ['5h', '80', '90'], ['week', '+0']]) {
    const r = parseLimitWords(bad);
    assert.equal(typeof r.error, 'string', bad.join(' '));
    assert.match(r.error, /^Usage guard: .+ Example: limit 5h 80$/, bad.join(' '));
  }
});

test('normalizeLimits drops what is invalid and says why (Review Focus 1)', () => {
  const r = normalizeLimits({ '5h': { ask: 500, hard: 90 }, week: 'x', FABLE: { ask: 50 }, credits: { hard: 35 }, '': { ask: 1 } }, 'project');
  assert.deepEqual(r.limits, { '5h': { hard: 90 }, fable: { ask: 50 } });
  assert.equal(r.problems.length, 4); // 5h.ask, week, credits outside global, the empty key
  assert.deepEqual(normalizeLimits(null, 'global'), { limits: {}, problems: [] });
  assert.deepEqual(normalizeLimits(undefined, 'global'), { limits: {}, problems: [] });
  assert.deepEqual(normalizeLimits([1], 'global').limits, {});
  assert.equal(normalizeLimits([1], 'global').problems.length, 1);
  assert.equal(normalizeLimits('x', 'project').problems.length, 1);
});

test('normalizeLimits: scope rules for off, credits and budgets', () => {
  assert.deepEqual(normalizeLimits({ '5h': { hard: 'off' } }, 'global').limits, { '5h': { hard: 'off' } });
  assert.deepEqual(normalizeLimits({ '5h': { hard: 'off' } }, 'project').limits, {});
  assert.deepEqual(normalizeLimits({ credits: { hard: 0 } }, 'global').limits, { credits: { hard: 0 } });
  assert.deepEqual(normalizeLimits({ credits: { hard: 'off' } }, 'global').limits, { credits: { hard: 'off' } });
  assert.deepEqual(normalizeLimits({ credits: { hard: -1, ask: 5 } }, 'global').limits, {});
  assert.deepEqual(normalizeLimits({ '5h': { budget: 25 }, fable: { budget: 5 } }, 'session').limits, { '5h': { budget: 25 } });
  assert.deepEqual(normalizeLimits({ '5h': { budget: 25 } }, 'global').limits, {});
  assert.deepEqual(normalizeLimits({ '5h': { ask: -5, hard: '90' } }, 'global').limits, {});
});

test('setLine sets, deletes, and stores off when asked', () => {
  assert.deepEqual(setLine({}, '5h', 'ask', 80), { '5h': { ask: 80 } });
  assert.deepEqual(setLine({ '5h': { ask: 80 } }, '5h', 'ask', 'off'), {});
  assert.deepEqual(setLine({ '5h': { ask: 80, hard: 95 } }, '5h', 'ask', 'off'), { '5h': { hard: 95 } });
  assert.deepEqual(setLine({}, '5h', 'hard', 'off', { storeOff: true }), { '5h': { hard: 'off' } });
  const before = { '5h': { ask: 80 } };
  setLine(before, '5h', 'hard', 90);
  assert.deepEqual(before, { '5h': { ask: 80 } }); // not mutated
});

test('legacyLimits and globalLimits accept a hand-built cfg', () => {
  assert.deepEqual(legacyLimits({ ...DEFAULTS }), {});
  assert.deepEqual(legacyLimits({ ...DEFAULTS, credit_cap_usd: 35 }), { credits: { hard: 35 } });
  const cfg = { ...DEFAULTS, threshold_five_hour: 90 };
  Object.defineProperty(cfg, 'explicit', { value: new Set(['threshold_five_hour']) });
  assert.deepEqual(legacyLimits(cfg), { '5h': { hard: 90 } });
  assert.deepEqual(globalLimits(cfg), { '5h': { hard: 90 } });
  assert.deepEqual(globalLimits({ limits: { fable: { ask: 5 } } }), { fable: { ask: 5 } });
});

test('creditMode', () => {
  assert.equal(creditMode({ limits: {} }), 'tripwire');
  assert.equal(creditMode({ ...DEFAULTS }), 'tripwire');
  assert.equal(creditMode({ limits: { credits: { hard: 0 } } }), 'tripwire');
  assert.equal(creditMode({ limits: { credits: { hard: 35 } } }), 'budget');
  assert.equal(creditMode({ limits: { credits: { hard: 'off' } } }), 'off');
});

test('default lines exist only with credits on or unknown, and a tripwire', () => {
  const d = (creditsOn, mode, global = {}) => linesFor({ global, creditsOn, creditMode: mode }).filter((l) => l.scope === 'default').map((l) => `${l.key} ${l.kind} ${l.value}`);
  assert.deepEqual(d(true, 'tripwire'), ['five_hour hard 95', 'seven_day hard 95']);
  assert.deepEqual(d(null, 'tripwire').length, 2);
  assert.deepEqual(d(false, 'tripwire'), []);
  assert.deepEqual(d(true, 'budget'), []);
  assert.deepEqual(d(true, 'off'), []);
  assert.deepEqual(d(true, 'tripwire', { '5h': { hard: 'off' } }), ['seven_day hard 95']);
  assert.deepEqual(d(true, 'tripwire', { '5h': { hard: 90 } }), ['seven_day hard 95']);
  assert.deepEqual(d(true, 'tripwire', { '5h': { ask: 80 } }).length, 2);
});

test('lines from every scope are all returned; none replaces another', () => {
  const lines = linesFor({ global: { '5h': { ask: 80 }, credits: { hard: 5 } }, project: { '5h': { ask: 90 }, fable: { ask: 50 } }, session: { '5h': { hard: 60, budget: 10 } }, launch: { week: { ask: 70 } }, creditsOn: false, creditMode: 'tripwire' });
  assert.deepEqual(lines.map((l) => `${l.key} ${l.kind} ${l.value} ${l.scope}`).sort(), [
    'fable ask 50 project', 'five_hour ask 80 global', 'five_hour ask 90 project', 'five_hour hard 60 session', 'seven_day ask 70 launch']);
  assert.deepEqual(linesFor({}), linesFor({ creditsOn: null, creditMode: 'tripwire' }));
});

test('budgetsFor keeps the lower budget', () => {
  assert.deepEqual(budgetsFor({}), { five_hour: null, seven_day: null });
  assert.deepEqual(budgetsFor({ session: { '5h': { budget: 30 } }, launch: { '5h': { budget: 25 }, week: { budget: 10 } } }), { five_hour: 25, seven_day: 10 });
});

test('parseLaunch: new variable, old variables, bad entries', () => {
  const r = parseLaunch({ USAGE_GUARD_LIMIT: '5h 80, fable 50 --hard, nope', USAGE_GUARD_SESSION_5H: '25', USAGE_GUARD_SESSION_WEEK: 'x' });
  assert.deepEqual(r.limits, { '5h': { ask: 80, budget: 25 }, fable: { hard: 50 } });
  assert.deepEqual(r.invalid.map((x) => x.name), ['USAGE_GUARD_LIMIT', 'USAGE_GUARD_SESSION_WEEK']);
  assert.deepEqual(parseLaunch({ USAGE_GUARD_LIMIT: '5h +30', USAGE_GUARD_SESSION_5H: '25' }).limits, { '5h': { budget: 25 } });
  assert.deepEqual(parseLaunch({}), { limits: {}, invalid: [] });
  assert.deepEqual(parseLaunch({ USAGE_GUARD_LIMIT: 'credits 5' }).invalid.length, 1);
  assert.deepEqual(parseLaunch({ USAGE_GUARD_LIMIT: '5h off' }).invalid.length, 1);
  assert.deepEqual(parseLaunch({ USAGE_GUARD_LIMIT: '5h 80, 5h 60' }).limits, { '5h': { ask: 60 } });
});

// --- Task 6: the view ---
const { buildView } = require('../lib/limits');
const { setSessionLine, sessionLimits } = require('../lib/session');
const { defaultState } = require('../lib/state');
const cfg = { ...DEFAULTS };
const NOW = Date.parse('2026-12-02T03:00:00Z');

test('buildView: a looser project line does not lift a global one', () => {
  const state = { ...defaultState(), creditsOn: false };
  const v = buildView({ state, cfg: { ...cfg, limits: { '5h': { ask: 80 } } }, sessionId: 's1', project: { '5h': { ask: 95 } }, launch: {}, model: null });
  assert.deepEqual(v.lines.map((l) => l.value).sort(), [80, 95]);
});

test('buildView: model lines follow the session model', () => {
  const base = { state: { ...defaultState(), creditsOn: false }, cfg: { ...cfg, limits: { fable: { ask: 50 } } }, sessionId: 's1', project: {}, launch: {} };
  assert.equal(buildView({ ...base, model: { id: 'claude-fable-5-2' } }).lines.length, 1);
  const other = buildView({ ...base, model: { id: 'claude-sonnet-5-5' } });
  assert.equal(other.lines.length, 0);
  assert.equal(other.unknownModelLines.length, 0);
  const unknown = buildView({ ...base, model: null });
  assert.equal(unknown.lines.length, 0);
  assert.equal(unknown.unknownModelLines.length, 1);
});

test('buildView: session lines, launch lines, budgets and passes', () => {
  let state = setSessionLine({ ...defaultState(), creditsOn: false }, 's1', '5h', 'hard', 60, NOW);
  state = setSessionLine(state, 's1', 'week', 'budget', 30, NOW);
  state.sessions.s1.passes = { five_hour: { upTo: 80, budget: false, resetsAt: 1 } };
  const v = buildView({ state, cfg, sessionId: 's1', project: {}, launch: { week: { budget: 10 }, '5h': { ask: 50 } }, model: null });
  assert.deepEqual(v.lines.map((l) => `${l.kind} ${l.value} ${l.scope}`).sort(), ['ask 50 launch', 'hard 60 session']);
  assert.deepEqual(v.budgets, { five_hour: null, seven_day: 10 });
  assert.deepEqual(v.passes, { five_hour: { upTo: 80, budget: false, resetsAt: 1 } });
  assert.deepEqual(buildView({ state, cfg, sessionId: 's2', project: {}, launch: {}, model: null }).lines, []);
});

test('buildView with only state and cfg equals the default lines', () => {
  const v = buildView({ state: defaultState(), cfg });
  assert.deepEqual(v.lines.map((l) => l.scope), ['default', 'default']);
});

test('setSessionLine off removes only the command line', () => {
  let state = setSessionLine(defaultState(), 's1', '5h', 'ask', 60, NOW);
  assert.deepEqual(sessionLimits(state, 's1'), { '5h': { ask: 60 } });
  assert.equal(state.sessions.s1.lastSeenAt, NOW);
  state = setSessionLine(state, 's1', '5h', 'ask', 'off', NOW);
  assert.deepEqual(sessionLimits(state, 's1'), {});
  assert.deepEqual(sessionLimits(state, 'nobody'), {});
});
