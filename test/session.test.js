'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { DEFAULTS } = require('../lib/config');
const { defaultState } = require('../lib/state');
const { applyReading } = require('../lib/decide');
const { parseSessionCaps, updateSession, sessionVerdict, sessionSummary, MAX_SESSIONS, recordModel, modelOf, modelFromHook, recordStop, applyContinue, passesOf } = require('../lib/session');

const NOW = Date.parse('2026-12-02T03:00:00Z');
const R = NOW + 3 * 3600e3;
const cfg = { ...DEFAULTS };
const fmt = () => 'T';
const caps25 = { five_hour: 25, seven_day: null };

// A fresh endpoint reading for both windows; the 5-hour value is the one under test.
function reading(state, pct, resetsAt = R, at = NOW) {
  return applyReading(state, { at, five_hour: { pct, resetsAt }, seven_day: { pct: 10, resetsAt: R + 4 * 86400e3 }, credits: null }, 'endpoint');
}

test('parseSessionCaps accepts 25 and rejects 0, 101, abc, empty', () => {
  assert.deepEqual(parseSessionCaps({ USAGE_GUARD_SESSION_5H: '25' }), { caps: { five_hour: 25, seven_day: null }, invalid: [] });
  assert.deepEqual(parseSessionCaps({ USAGE_GUARD_SESSION_WEEK: '10' }).caps, { five_hour: null, seven_day: 10 });
  for (const value of ['0', '101', 'abc']) {
    const r = parseSessionCaps({ USAGE_GUARD_SESSION_5H: value });
    assert.equal(r.caps.five_hour, null);
    assert.deepEqual(r.invalid, [{ name: 'USAGE_GUARD_SESSION_5H', value }]);
  }
  assert.deepEqual(parseSessionCaps({ USAGE_GUARD_SESSION_5H: '' }), { caps: { five_hour: null, seven_day: null }, invalid: [] });
  assert.deepEqual(parseSessionCaps({}), { caps: { five_hour: null, seven_day: null }, invalid: [] });
});

test('baseline set on first sight', () => {
  const s = updateSession(reading(defaultState(), 20), 's1', caps25, cfg, NOW);
  assert.deepEqual(s.sessions.s1.five_hour, { base: 20, resetsAt: R });
  assert.equal(s.sessions.s1.lastSeenAt, NOW);
  assert.equal(s.sessions.s1.seven_day, undefined);
});

test('baseline deferred while unknown, set on first known reading', () => {
  let s = updateSession(defaultState(), 's1', caps25, cfg, NOW);
  assert.equal(s.sessions.s1.five_hour, undefined);
  s = updateSession(reading(s, 30), 's1', caps25, cfg, NOW);
  assert.deepEqual(s.sessions.s1.five_hour, { base: 30, resetsAt: R });
});

test('blocks at exactly the cap, allows just under', () => {
  let s = updateSession(reading(defaultState(), 20), 's1', caps25, cfg, NOW);
  s = updateSession(reading(s, 44.9), 's1', caps25, cfg, NOW);
  assert.deepEqual(sessionVerdict(s, 's1', caps25, cfg, NOW, fmt), { verdict: 'allow' });
  s = updateSession(reading(s, 45), 's1', caps25, cfg, NOW);
  assert.deepEqual(sessionVerdict(s, 's1', caps25, cfg, NOW, fmt), {
    verdict: 'block',
    stop: 'ask',
    cause: 'budget-session',
    budgets: [{ key: 'five_hour', resetsAt: R }],
    message: "Usage guard: this session's 5-hour budget is used up (25.0 of 25 points since it started). Resets T. Work stopped.",
  });
});

test('new window rebases to the first reading in it', () => {
  let s = updateSession(reading(defaultState(), 20), 's1', caps25, cfg, NOW);
  s = updateSession(reading(s, 3, R + 5 * 3600e3), 's1', caps25, cfg, NOW);
  assert.deepEqual(s.sessions.s1.five_hour, { base: 3, resetsAt: R + 5 * 3600e3 });
});

test('resetsAt jitter under 5 minutes is the same window', () => {
  let s = updateSession(reading(defaultState(), 20), 's1', caps25, cfg, NOW);
  s = updateSession(reading(s, 30, R + 59e3), 's1', caps25, cfg, NOW);
  assert.equal(s.sessions.s1.five_hour.base, 20);
  s = updateSession(reading(s, 46, R + 59e3), 's1', caps25, cfg, NOW);
  assert.equal(sessionVerdict(s, 's1', caps25, cfg, NOW, fmt).verdict, 'block');
});

test('falling value rebases; null resetsAt alone does not', () => {
  let s = updateSession(reading(defaultState(), 20), 's1', caps25, cfg, NOW);
  s = updateSession(reading(s, 10), 's1', caps25, cfg, NOW);
  assert.deepEqual(s.sessions.s1.five_hour, { base: 10, resetsAt: R });
  s = updateSession(reading(s, 30, null), 's1', caps25, cfg, NOW);
  assert.equal(s.sessions.s1.five_hour.base, 10);
  s = updateSession(reading(s, 36, null), 's1', caps25, cfg, NOW);
  assert.equal(sessionVerdict(s, 's1', caps25, cfg, NOW, fmt).verdict, 'block');
});

test('prune drops 8-day-old entries and keeps 50 newest', () => {
  let s = reading(defaultState(), 20);
  s.sessions = {};
  s.sessions.old = { lastSeenAt: NOW - 9 * 86400e3, five_hour: { base: 1, resetsAt: R } };
  for (let i = 0; i < 60; i++) s.sessions[`x${i}`] = { lastSeenAt: NOW - 1000 + i, five_hour: { base: 1, resetsAt: R } };
  s = updateSession(s, 's1', caps25, cfg, NOW);
  const ids = Object.keys(s.sessions);
  assert.equal(ids.length, MAX_SESSIONS);
  assert.equal(ids.includes('old'), false);
  assert.equal(ids.includes('s1'), true);
  assert.equal(ids.includes('x0'), false);
  assert.equal(ids.includes('x59'), true);
});

test('other session ids are never blocked', () => {
  let s = updateSession(reading(defaultState(), 20), 's1', caps25, cfg, NOW);
  s = updateSession(reading(s, 90), 's1', caps25, cfg, NOW);
  assert.equal(sessionVerdict(s, 's1', caps25, cfg, NOW, fmt).verdict, 'block');
  assert.deepEqual(sessionVerdict(s, 's2', caps25, cfg, NOW, fmt), { verdict: 'allow' });
});

test('sessionSummary reports used points or not-started', () => {
  let s = updateSession(reading(defaultState(), 20), 's1', caps25, cfg, NOW);
  s = reading(s, 38);
  assert.deepEqual(sessionSummary(s, 's1', caps25, cfg, NOW), { five_hour: { used: 18, cap: 25 }, seven_day: null });
  assert.deepEqual(sessionSummary(s, 's9', caps25, cfg, NOW), { five_hour: 'not-started', seven_day: null });
});

// --- 0.3.0: stops and continue (Task 5) ---
test('recordStop then applyContinue turns the stop into passes', () => {
  const s = recordStop(defaultState(), 's1', { reached: [{ key: 'five_hour', value: 80, resetsAt: 5 }, { key: 'five_hour', value: 85, resetsAt: 5 }], budgets: [{ key: 'seven_day', resetsAt: 9 }] }, NOW);
  assert.deepEqual(s.sessions.s1.stopped.at, NOW);
  assert.equal(s.sessions.s1.lastSeenAt, NOW);
  const r = applyContinue(s, 's1', NOW);
  assert.deepEqual(r.state.sessions.s1.passes, {
    five_hour: { upTo: 85, budget: false, resetsAt: 5 },
    seven_day: { upTo: null, budget: true, resetsAt: 9 } });
  assert.equal(r.state.sessions.s1.stopped, undefined);
  assert.deepEqual(r.passed, [{ key: 'five_hour', value: 85, budget: false }, { key: 'seven_day', value: null, budget: true }]);
  assert.deepEqual(passesOf(r.state, 's1'), r.state.sessions.s1.passes);
});

test('applyContinue with nothing stopped changes nothing', () => {
  const s = defaultState();
  assert.deepEqual(applyContinue(s, 's1', NOW), { state: s, passed: [] });
});

test('a continue covers only its own session', () => {
  let s = recordStop(defaultState(), 's1', { reached: [{ key: 'five_hour', value: 80, resetsAt: 5 }], budgets: [] }, NOW);
  s = applyContinue(s, 's1', NOW).state;
  assert.deepEqual(passesOf(s, 's2'), {});
  assert.deepEqual(passesOf(s, null), {});
});

test('a passed budget does not stop until the window resets', () => {
  let s = updateSession(reading(defaultState(), 40), 's1', caps25, cfg, NOW);
  s = reading(s, 66);
  const v = sessionVerdict(s, 's1', caps25, cfg, NOW, fmt);
  assert.equal(v.verdict, 'block');
  assert.equal(v.stop, 'ask');
  assert.deepEqual(v.budgets, [{ key: 'five_hour', resetsAt: R }]);
  s = applyContinue(recordStop(s, 's1', { reached: [], budgets: v.budgets }, NOW), 's1', NOW).state;
  assert.equal(sessionVerdict(s, 's1', caps25, cfg, NOW, fmt).verdict, 'allow');
  // A new window: the baseline moves and the pass ends.
  const R2 = R + 5 * 3600e3;
  s = updateSession(reading(s, 5, R2, NOW + 1), 's1', caps25, cfg, NOW + 1);
  s = reading(s, 30, R2, NOW + 2);
  assert.equal(sessionVerdict(s, 's1', caps25, cfg, NOW + 2, fmt).verdict, 'block');
});

// --- 0.3.0: the session's model (Task 7) ---
test('recordModel keeps the newest record', () => {
  let s = recordModel(defaultState(), 's1', { id: 'claude-fable-5-2', name: 'Fable 5.2' }, NOW);
  assert.equal(s.sessions.s1.lastSeenAt, NOW);
  s = recordModel(s, 's1', { id: 'claude-sonnet-5-5', name: 'Sonnet 5.5' }, NOW - 1000);
  assert.deepEqual(modelOf(s, 's1'), { id: 'claude-fable-5-2', name: 'Fable 5.2' });
  s = recordModel(s, 's1', { id: 'claude-sonnet-5-5', name: null }, NOW + 1000);
  assert.deepEqual(modelOf(s, 's1'), { id: 'claude-sonnet-5-5', name: null });
  assert.equal(modelOf(s, 's2'), null);
  assert.equal(modelOf(s, null), null);
});

test('modelFromHook reads both events and tolerates a missing model', () => {
  assert.deepEqual(modelFromHook({ hook_event_name: 'SessionStart', model: 'claude-fable-5-2' }), { id: 'claude-fable-5-2', name: null });
  assert.deepEqual(modelFromHook({ hook_event_name: 'SessionStart', model: { id: 'claude-fable-5-2', display_name: 'Fable 5.2' } }), { id: 'claude-fable-5-2', name: 'Fable 5.2' });
  assert.deepEqual(modelFromHook({ hook_event_name: 'PostModelSwitch', to_model: 'claude-sonnet-5-5', from_model: 'claude-fable-5-2' }), { id: 'claude-sonnet-5-5', name: null });
  assert.deepEqual(modelFromHook({ hook_event_name: 'PostModelSwitch', model: { id: 'claude-sonnet-5-5' } }), { id: 'claude-sonnet-5-5', name: null });
  assert.equal(modelFromHook({ hook_event_name: 'SessionStart' }), null);
  assert.equal(modelFromHook({ hook_event_name: 'SessionStart', model: '' }), null);
  assert.equal(modelFromHook({ hook_event_name: 'UserPromptSubmit', model: 'claude-fable-5-2' }), null);
  assert.equal(modelFromHook(null), null);
});

test('0.4.0: applyContinue copies default into the pass', () => {
  const s = recordStop(defaultState(), 's1', { reached: [{ key: 'seven_day', value: 95, resetsAt: 9, default: true }], budgets: [] }, NOW);
  const r = applyContinue(s, 's1', NOW);
  assert.deepEqual(r.state.sessions.s1.passes.seven_day, { upTo: null, budget: false, default: true, resetsAt: 9 });
  assert.deepEqual(r.passed, [{ key: 'seven_day', value: 95, budget: false, default: true }]);
});
