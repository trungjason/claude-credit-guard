'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeMeter, windowKey, meterOf, label, modelKey, modelMatches, winOf } = require('../lib/meters');

test('meter words', () => {
  for (const w of ['5h', '5H', '5-hour', 'five_hour']) assert.equal(normalizeMeter(w), '5h');
  for (const w of ['week', 'Weekly', 'wk', '7d', 'seven_day']) assert.equal(normalizeMeter(w), 'week');
  assert.equal(normalizeMeter('FABLE'), 'fable');
  assert.equal(normalizeMeter('credit'), 'credits');
  for (const w of ['', '80', '--hard', 'a b', '$5', null, undefined]) assert.equal(normalizeMeter(w), null);
});

test('window keys and labels', () => {
  assert.equal(windowKey('5h'), 'five_hour');
  assert.equal(windowKey('week'), 'seven_day');
  assert.equal(meterOf('seven_day'), 'week');
  assert.equal(meterOf('five_hour'), '5h');
  assert.equal(windowKey('fable'), 'fable');
  assert.equal(meterOf('fable'), 'fable');
  assert.deepEqual(['five_hour', 'seven_day', 'fable'].map(label), ['5-hour', 'weekly', 'Fable weekly']);
});

test('model keys from display names (Review Focus 3)', () => {
  assert.equal(modelKey('Fable'), 'fable');
  assert.equal(modelKey('Fable 5.2'), 'fable');
  assert.equal(modelKey('Claude Fable'), 'fable');
  assert.equal(modelKey(''), null);
  assert.equal(modelKey(null), null);
});

test('modelMatches is by whole word', () => {
  assert.equal(modelMatches('fable', { id: 'claude-fable-5-2' }), true);
  assert.equal(modelMatches('fable', { id: null, name: 'Fable 5.2' }), true);
  assert.equal(modelMatches('fable', { id: 'claude-sonnet-5-5' }), false);
  assert.equal(modelMatches('son', { id: 'claude-sonnet-5-5' }), false);
  assert.equal(modelMatches('fable', null), false);
});

test('winOf reads base windows and model meters', () => {
  const r = { five_hour: { pct: 1, resetsAt: 2 }, seven_day: null, models: { fable: { pct: 3, resetsAt: 4, name: 'Fable' } } };
  assert.deepEqual(winOf(r, 'five_hour'), { pct: 1, resetsAt: 2 });
  assert.equal(winOf(r, 'seven_day'), null);
  assert.deepEqual(winOf(r, 'fable'), { pct: 3, resetsAt: 4, name: 'Fable' });
  assert.equal(winOf(r, 'sonnet'), null);
  assert.equal(winOf({ five_hour: null }, 'fable'), null);
  assert.equal(winOf(null, 'fable'), null);
});
