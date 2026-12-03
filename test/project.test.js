'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PROJECT_FILE, projectDirFor, readProjectLimits, writeProjectLimits } = require('../lib/project');
const { setLine } = require('../lib/limits');

let dir;
test.beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-project-')); });
const file = () => path.join(dir, '.claude', 'credit-guard.json');
const write = (text) => { fs.mkdirSync(path.dirname(file()), { recursive: true }); fs.writeFileSync(file(), text); };
const read = () => fs.readFileSync(file(), 'utf8');

test('PROJECT_FILE', () => {
  assert.equal(PROJECT_FILE, '.claude/credit-guard.json');
});

test('a missing file means no limits and no problems', () => {
  assert.deepEqual(readProjectLimits(dir), { file: file(), limits: {}, problems: [] });
  assert.deepEqual(readProjectLimits(null), { file: null, limits: {}, problems: [] });
});

test('broken or hostile files never throw (Review Focus 1)', () => {
  for (const text of ['{', '[]', '"x"', '{"limits": 5}', '{"limits": {"5h": {"ask": 500}, "week": {"hard": "off"}, "credits": {"hard": 5}}}']) {
    write(text);
    const r = readProjectLimits(dir);
    assert.deepEqual(r.limits, {}, text);
    assert.ok(r.problems.length >= 1, text);
  }
});

test('a good file is read', () => {
  write('{"limits": {"5h": {"ask": 80}, "Fable": {"hard": 50}}}');
  assert.deepEqual(readProjectLimits(dir).limits, { '5h': { ask: 80 }, fable: { hard: 50 } });
});

test('writeProjectLimits creates the folder and keeps other keys', () => {
  const out = writeProjectLimits(dir, (l) => setLine(l, '5h', 'ask', 80));
  assert.deepEqual(out, { '5h': { ask: 80 } });
  assert.deepEqual(JSON.parse(read()), { limits: { '5h': { ask: 80 } } });
  write('{"note": "keep me"}');
  writeProjectLimits(dir, (l) => setLine(l, 'fable', 'ask', 50));
  assert.deepEqual(JSON.parse(read()), { note: 'keep me', limits: { fable: { ask: 50 } } });
  assert.deepEqual(fs.readdirSync(path.join(dir, '.claude')), ['credit-guard.json']);
});

test('projectDirFor order', () => {
  assert.equal(projectDirFor({ env: { CLAUDE_PROJECT_DIR: '/a' }, ev: { cwd: '/b' } }), '/a');
  assert.equal(projectDirFor({ env: {}, ev: { cwd: '/b' } }), '/b');
  assert.equal(projectDirFor({ env: {}, input: { workspace: { project_dir: '/c', current_dir: '/d' } } }), '/c');
  assert.equal(projectDirFor({ env: {}, input: { workspace: { current_dir: '/d' } } }), '/d');
  assert.equal(projectDirFor({ env: {}, cwd: '/e' }), '/e');
  assert.equal(projectDirFor({ env: {} }), null);
  assert.equal(projectDirFor({}), null);
});
