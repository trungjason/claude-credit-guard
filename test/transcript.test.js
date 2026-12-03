'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { lastModel } = require('../lib/transcript');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-transcript-'));
let n = 0;
const raw = (text) => { const f = path.join(dir, `t${n++}.jsonl`); fs.writeFileSync(f, text); return f; };
const file = (lines) => raw(lines.map((l) => JSON.stringify(l)).join('\n') + (lines.length ? '\n' : ''));
const a = (model, extra = {}) => ({ type: 'assistant', message: { model }, ...extra });

test('the last assistant entry names the model', () => {
  assert.equal(lastModel(file([a('claude-sonnet-5-5'), { type: 'user' }, a('claude-fable-5-2'), { type: 'system' }])), 'claude-fable-5-2');
});

test('subagent and synthetic entries are skipped', () => {
  assert.equal(lastModel(file([a('claude-fable-5-2'), a('claude-haiku-5-5', { isSidechain: true }), a('<synthetic>')])), 'claude-fable-5-2');
});

test('empty, missing, and broken files give null', () => {
  assert.equal(lastModel(file([])), null);
  assert.equal(lastModel(path.join(dir, 'nope.jsonl')), null);
  assert.equal(lastModel(raw('{"type":"assistant","message":{"mod')), null);
  assert.equal(lastModel(undefined), null);
  assert.equal(lastModel(dir), null);
});

test('only the tail is read: a cut first line is ignored', () => {
  const big = [a('claude-fable-5-2'), ...Array.from({ length: 400 }, () => ({ type: 'user', text: 'x'.repeat(500) })), a('claude-sonnet-5-5')];
  assert.equal(lastModel(file(big), 4096), 'claude-sonnet-5-5');
  const old = [a('claude-fable-5-2'), ...Array.from({ length: 400 }, () => ({ type: 'user', text: 'x'.repeat(500) }))];
  assert.equal(lastModel(file(old), 4096), null);
});
