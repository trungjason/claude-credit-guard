'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { DEFAULTS } = require('../lib/config');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const readJson = (f) => JSON.parse(read(f));

test('the README is short and covers the six setups and every command', () => {
  const readme = read('README.md');
  assert.ok(readme.split(/\r?\n/).length <= 170);
  for (const s of ['/credit-guard:setup', 'limit 5h 80', 'limit fable 50', 'limit credits 35', '--project', 'USAGE_GUARD_LIMIT', '/credit-guard:continue', '/credit-guard:limits', '2.1.251', '/plugin marketplace add']) assert.ok(readme.includes(s), s);
});

test('the detail pages exist and the README links to them', () => {
  for (const f of ['docs/how-it-works.md', 'docs/reference.md', 'docs/manual-install.md']) {
    assert.ok(fs.existsSync(path.join(ROOT, f)), f);
    assert.ok(read('README.md').includes(f), f);
  }
});

test('the reference names every setting and variable the code reads', () => {
  const ref = read('docs/reference.md');
  for (const k of Object.keys(DEFAULTS)) assert.ok(ref.includes(k), k);
  for (const v of ['USAGE_GUARD_OFF', 'USAGE_GUARD_TZ', 'USAGE_GUARD_LIMIT', 'USAGE_GUARD_SESSION_5H', 'USAGE_GUARD_SESSION_WEEK']) assert.ok(ref.includes(v), v);
});

test('version 0.6.0 everywhere, with a changelog entry', () => {
  assert.equal(readJson('package.json').version, '0.6.0');
  assert.equal(readJson('.claude-plugin/plugin.json').version, '0.6.0');
  assert.match(read('CHANGELOG.md'), /## \[0\.6\.0\]/);
  assert.match(read('CHANGELOG.md'), /## \[0\.5\.0\]/);
  assert.match(read('CHANGELOG.md'), /## \[0\.4\.2\]/);
  assert.match(read('CHANGELOG.md'), /## \[0\.4\.0\]/);
  assert.match(read('CHANGELOG.md').split('## [0.3.1]')[0], /\/reload-plugins/);
  assert.match(read('CHANGELOG.md'), /## \[0\.3\.1\]/);
  assert.match(read('CHANGELOG.md'), /## \[0\.3\.0\]/);
  assert.match(read('CHANGELOG.md'), /2\.1\.251/);
});

test('one description in every manifest', () => {
  const d = 'Set your own limits on Claude Code usage: 5-hour, weekly, per-model and credits.';
  assert.equal(readJson('package.json').description, d);
  assert.equal(readJson('.claude-plugin/plugin.json').description, d);
  assert.equal(readJson('.claude-plugin/marketplace.json').plugins[0].description, d);
});

test('0.4.0: the README names off and on; the reference names the new state fields', () => {
  const readme = read('README.md');
  for (const c of ['/credit-guard:off', '/credit-guard:on', '/credit-guard:ack']) assert.ok(readme.includes(c), c);
  const ref = read('docs/reference.md');
  for (const f of ['paused', 'newestVersion']) assert.ok(ref.includes(f), f);
});

test('0.6.0: the docs name the new commands and what can and cannot be protected', () => {
  const ref = read('docs/reference.md');
  for (const c of ['doctor', 'set <name> <value>', 'off [30m]', 'HTTPS_PROXY']) assert.ok(ref.includes(c), c);
  for (const c of ['/credit-guard:doctor', '/credit-guard:off 30m']) assert.ok(read('README.md').includes(c), c);
  assert.match(read('docs/how-it-works.md'), /best effort/);
});

test('0.5.0: how-it-works describes the paced checks and the credit inference', () => {
  const doc = read('docs/how-it-works.md');
  assert.doesNotMatch(doc, /at most once a minute/);
  assert.match(doc, /15 minutes/);
  assert.match(doc, /90%/);
});
