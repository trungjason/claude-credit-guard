'use strict';
// Plugin packaging: manifests, data folder choice, and the stable runtime copy.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { paths } = require('../lib/config');
const { syncRuntime, pluginEnv } = require('../lib/runtime');
const { ackCommand } = require('../lib/decide');
const { EVENTS } = require('../lib/settings');
const { main } = require('../usage-guard');

const ROOT = path.join(__dirname, '..');
const NOW = Date.parse('2026-12-02T03:00:00Z');
const readJson = (...p) => JSON.parse(fs.readFileSync(path.join(ROOT, ...p), 'utf8'));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ug-plugin-'));

test('plugin.json: allowed name, version matches package.json, declares the endpoint host', () => {
  const p = readJson('.claude-plugin', 'plugin.json');
  assert.equal(p.name, 'credit-guard');
  assert.equal(/^(claude|anthropic|anthropics|cc-plugin)-/.test(p.name), false);
  assert.equal(p.version, readJson('package.json').version);
  assert.deepEqual(p.network.hosts, ['api.anthropic.com']);
});

test('marketplace.json lists the repo root as the plugin', () => {
  const m = readJson('.claude-plugin', 'marketplace.json');
  assert.equal(m.name, 'trungjason');
  assert.equal(m.plugins.length, 1);
  assert.equal(m.plugins[0].name, 'credit-guard');
  assert.equal(m.plugins[0].source, './');
});

test('hooks.json runs the guard on the same events as the installer', () => {
  const h = readJson('hooks', 'hooks.json').hooks;
  assert.deepEqual(Object.keys(h).sort(), EVENTS.map((e) => e.name).sort());
  for (const { name, matcher } of EVENTS) {
    assert.equal(h[name].length, 1, name);
    const g = h[name][0];
    assert.equal(g.matcher, matcher === null ? undefined : matcher, name);
    assert.deepEqual(g.hooks, [{ type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/usage-guard.js', 'hook'], timeout: 10 }], name);
  }
});

test('skills exist and reference plugin variables', () => {
  const status = fs.readFileSync(path.join(ROOT, 'skills', 'status', 'SKILL.md'), 'utf8');
  assert.match(status, /^---\r?\n[\s\S]*name: status[\s\S]*\r?\n---\r?\n/);
  assert.match(status, /node "\$\{CLAUDE_PLUGIN_DATA\}\/usage-guard\.js" status/);
  const sl = fs.readFileSync(path.join(ROOT, 'skills', 'statusline', 'SKILL.md'), 'utf8');
  assert.match(sl, /disable-model-invocation: true/);
  assert.match(sl, /node "\$\{CLAUDE_PLUGIN_ROOT\}\/install\.js" --plugin-statusline "\$\{CLAUDE_PLUGIN_DATA\}"/);
});

test('pluginEnv needs both plugin variables', () => {
  assert.equal(pluginEnv({}), null);
  assert.equal(pluginEnv({ CLAUDE_PLUGIN_DATA: '/d' }), null);
  assert.deepEqual(pluginEnv({ CLAUDE_PLUGIN_ROOT: '/r', CLAUDE_PLUGIN_DATA: '/d' }), { root: '/r', data: '/d' });
});

test('paths: plugin data folder in plugin mode; USAGE_GUARD_DIR still wins', () => {
  assert.equal(paths({ CLAUDE_PLUGIN_ROOT: '/r', CLAUDE_PLUGIN_DATA: '/d' }).dir, '/d');
  assert.equal(paths({ CLAUDE_PLUGIN_ROOT: '/r', CLAUDE_PLUGIN_DATA: '/d', USAGE_GUARD_DIR: '/u' }).dir, '/u');
  assert.equal(paths({ CLAUDE_PLUGIN_DATA: '/d' }).dir, ROOT);
  assert.equal(paths({}).dir, ROOT);
});

test('ackCommand points at the stable runtime copy in plugin mode', () => {
  assert.equal(ackCommand({ CLAUDE_PLUGIN_ROOT: '/r', CLAUDE_PLUGIN_DATA: 'D:\\data\\cg' }), 'node "D:/data/cg/usage-guard.js" ack');
  assert.match(ackCommand({}), /^node ".*\/usage-guard\.js" ack$/);
});

test('syncRuntime copies the guard once per version', () => {
  const data = tmp();
  assert.equal(syncRuntime(ROOT, data, '9.9.9'), true);
  for (const f of ['usage-guard.js', 'lib/config.js', 'lib/runtime.js', 'lib/decide.js']) assert.ok(fs.existsSync(path.join(data, f)), f);
  assert.equal(fs.readFileSync(path.join(data, '.runtime-version'), 'utf8'), '9.9.9');
  assert.equal(fs.readdirSync(data).some((n) => n.endsWith('.tmp')), false);
  assert.equal(syncRuntime(ROOT, data, '9.9.9'), false);
  fs.rmSync(path.join(data, 'usage-guard.js'));
  assert.equal(syncRuntime(ROOT, data, '9.9.9'), true, 'recopies a missing file');
  assert.equal(syncRuntime(ROOT, data, '9.9.10'), true, 'recopies on a new version');
});

test('syncRuntime never copies onto itself', () => {
  assert.equal(syncRuntime(ROOT, ROOT, '1.0.0'), false);
});

test('the runtime copy keeps its state in its own folder', () => {
  const data = tmp();
  syncRuntime(ROOT, data, '1.0.0');
  const copy = require(path.join(data, 'lib', 'config.js'));
  assert.equal(fs.realpathSync(copy.paths({}).dir), fs.realpathSync(data));
});

test('a plugin-mode hook syncs the runtime and writes state to the data folder', async () => {
  const data = tmp();
  const env = {
    CLAUDE_PLUGIN_ROOT: ROOT,
    CLAUDE_PLUGIN_DATA: data,
    USAGE_GUARD_CREDENTIALS: path.join(data, 'missing.json'),
    USAGE_GUARD_TZ: 'UTC',
  };
  const r = await main(['hook'], { stdin: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's1' }), env, nowMs: NOW, platform: 'linux' });
  assert.equal(r.exitCode, 0);
  assert.ok(fs.existsSync(path.join(data, 'usage-guard.js')));
  assert.equal(fs.readFileSync(path.join(data, '.runtime-version'), 'utf8'), readJson('package.json').version);
  assert.ok(fs.existsSync(path.join(data, 'state.json')));
});

test('the command skills exist, are user-invoked where they change things, and call the stable copy', () => {
  const skill = (n) => fs.readFileSync(path.join(ROOT, 'skills', n, 'SKILL.md'), 'utf8');
  for (const n of ['limit', 'limits', 'continue', 'setup']) assert.match(skill(n), new RegExp(`^---\\r?\\n[\\s\\S]*name: ${n}\\r?\\n`), n);
  for (const n of ['limit', 'continue']) assert.match(skill(n), /disable-model-invocation: true/, n);
  assert.match(skill('limit'), /node "\$\{CLAUDE_PLUGIN_DATA\}\/usage-guard\.js" limit \$ARGUMENTS/);
  assert.match(skill('limits'), /node "\$\{CLAUDE_PLUGIN_DATA\}\/usage-guard\.js" limits/);
  assert.equal(/usage-guard\.js" continue/.test(skill('continue').split('---')[2].replace(/`[^`]*`/g, '')), false); // shown as text only, never as a command to run
  assert.equal(/allowed-tools/.test(skill('continue')), false);
  assert.match(skill('setup'), /usage-guard\.js" limits/);
  assert.equal(skill('setup').includes('--session'), false);
  assert.match(skill('status'), /\/credit-guard:limits/);
});

// --- 0.4.0: versions ---
const { compareVersions } = require('../lib/runtime');

test('compareVersions compares numerically, part by part', () => {
  assert.equal(compareVersions('0.4.0', '0.3.1'), 1);
  assert.equal(compareVersions('0.3.10', '0.3.9'), 1);
  assert.equal(compareVersions('0.4.0', '0.4.0'), 0);
  assert.equal(compareVersions('x', '0.0.1'), -1);
  assert.equal(compareVersions('0.3.1', undefined), 1);
});

test('syncRuntime never downgrades the runtime copy', () => {
  const data = tmp();
  assert.equal(syncRuntime(ROOT, data, '0.5.0'), true);
  assert.equal(syncRuntime(ROOT, data, '0.4.0'), false);
  assert.equal(fs.readFileSync(path.join(data, '.runtime-version'), 'utf8'), '0.5.0');
  assert.equal(syncRuntime(ROOT, data, '0.6.0'), true);
});

test('the runtime copy runs without package.json (it reads its version marker)', () => {
  const { spawnSync } = require('child_process');
  const data = tmp();
  syncRuntime(ROOT, data, '0.4.0');
  assert.equal(fs.existsSync(path.join(data, 'package.json')), false);
  const r = spawnSync(process.execPath, ['--require', path.join(__dirname, 'helpers', 'no-network.js'), path.join(data, 'usage-guard.js'), 'statusline'],
    { input: '{}', encoding: 'utf8', env: { ...process.env, USAGE_GUARD_DIR: data, USAGE_GUARD_CREDENTIALS: path.join(data, 'none.json'), CLAUDE_PLUGIN_ROOT: '', CLAUDE_PLUGIN_DATA: '' } });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout + r.stderr, /ENOENT|error/i);
});

test('the off and on skills exist, are user-only and run nothing', () => {
  for (const n of ['off', 'on']) {
    const t = fs.readFileSync(path.join(ROOT, 'skills', n, 'SKILL.md'), 'utf8');
    assert.match(t, new RegExp(`^name: ${n}$`, 'm'));
    assert.match(t, /^disable-model-invocation: true$/m);
    assert.match(t, /Don't run any command/);
    assert.match(t, /\/reload-plugins/);
  }
});

test('review I4: an ack skill exists so /credit-guard:ack is a known command', () => {
  const t = fs.readFileSync(path.join(ROOT, 'skills', 'ack', 'SKILL.md'), 'utf8');
  assert.match(t, /^name: ack$/m);
  assert.match(t, /^disable-model-invocation: true$/m);
  assert.match(t, /Don't run any command/);
});
