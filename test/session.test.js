'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { DEFAULTS } = require('../lib/config');
const { defaultState } = require('../lib/state');
const { applyReading } = require('../lib/decide');
const { parseSessionCaps, updateSession, sessionVerdict, sessionSummary, MAX_SESSIONS } = require('../lib/session');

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
    message: "Usage guard: this session's 5-hour budget is used up (25.0 of 25 points since it started). Resets T. Work stopped. To continue without the cap, resume without USAGE_GUARD_SESSION_5H.",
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
