'use strict';
// 0.6.0: cases a real user runs into: hand-edited files, several windows, odd clocks, small budgets.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { box, usage, stopped, T0, MIN, HOUR, RESET_5H } = require('./helpers/box');
const { install, uninstall, installPluginStatusline, uninstallPluginStatusline } = require('../install');

const ROOT = path.join(__dirname, '..');
const HARD_80 = { limits: { '5h': { hard: 80 } } };

// --- files edited by hand ---
test('a config.json saved with a byte-order mark still applies', async () => {
  const b = box();
  b.config('\uFEFF' + JSON.stringify(HARD_80));
  b.body = usage(85, 10);
  assert.ok(stopped(await b.hook()));
});

test('a broken config.json is reported, not silently ignored', async () => {
  const b = box();
  b.config('{"limits":{"5h":{"hard":80},}}');
  b.body = usage(85, 10);
  assert.match((await b.hook()).systemMessage, /config\.json is not valid JSON.*limits.*not applied/);
  assert.match((await b.run(['limits'])).stdout, /config\.json is not valid JSON/);
});

test('limit refuses to overwrite a broken config.json', async () => {
  const b = box();
  const text = '{"limits":{"5h":{"hard":80},}}';
  b.config(text);
  const r = await b.run(['limit', 'week', '90']);
  assert.equal(r.exitCode, 1);
  assert.match(r.stderr, /config\.json is not valid JSON.*nothing changed/i);
  assert.equal(b.readConfig(), text);
});

test('limit --project refuses to overwrite a broken project file', async () => {
  const b = box();
  const text = '{"limits":{"5h":{"hard":50}},"note":"team",}';
  b.projectLimits(text);
  const r = await b.run(['limit', 'week', '90', '--project']);
  assert.equal(r.exitCode, 1);
  assert.equal(fs.readFileSync(b.projectFile, 'utf8'), text);
});

test('limit commands run at the same moment all take effect', async () => {
  // The race doesn't show every time, so it gets three rounds.
  for (let round = 0; round < 3; round++) {
  const b = box();
  fs.unlinkSync(b.cred);
  const go = (args) => new Promise((resolve) => {
    const p = spawn(process.execPath, ['--require', path.join(__dirname, 'helpers', 'no-network.js'), path.join(ROOT, 'usage-guard.js'), ...args],
      { env: { ...process.env, ...b.env, CLAUDECODE: '' }, cwd: b.project, stdio: 'ignore' });
    p.on('close', resolve);
  });
  const codes = await Promise.all([['5h', '80'], ['week', '90'], ['5h', '95', '--hard'], ['credits', '35']].map((w) => go(['limit', ...w])));
  assert.deepEqual(codes, [0, 0, 0, 0]);
  assert.deepEqual(JSON.parse(b.readConfig()).limits, { '5h': { ask: 80, hard: 95 }, week: { ask: 90 }, credits: { hard: 35 } });
  }
});

// --- several windows open ---
test('an idle window cannot lower the figure within one 5-hour window', async () => {
  const b = box();
  b.config(HARD_80);
  b.body = usage(41, 20);
  await b.statusline(41, 20, T0);
  await b.statusline(84, 20, T0 + 4 * MIN);
  await b.statusline(41, 20, T0 + 4 * MIN + 5e3, { session: 'idle' });
  assert.ok(stopped(await b.hook({}, T0 + 4 * MIN + 6e3)));
});

test('a real drop is believed once the usage address confirms it', async () => {
  const b = box();
  b.config(HARD_80);
  b.body = usage(84, 20);
  await b.statusline(84, 20, T0);
  b.body = usage(5, 20);
  await b.statusline(5, 20, T0 + 2 * MIN);
  assert.equal(stopped(await b.hook({}, T0 + 2 * MIN + 1e3)), false);
});

test('rounding between the two sources is not taken for an old reading', async () => {
  const b = box();
  b.body = usage(41.6, 20);
  await b.statusline(41, 20, T0);
  await b.statusline(41, 20, T0 + 5 * MIN);
  assert.equal(b.state().readings.statusline.at, T0 + 5 * MIN);
});

test('after a reset, an idle window with the old figure does not stop work', async () => {
  const b = box();
  b.config(HARD_80);
  const now = RESET_5H + HOUR;
  b.body = usage(3, 20, { r5: now + 4 * HOUR });
  await b.statusline(95, 20, now, { session: 'idle' });
  assert.equal(stopped(await b.hook({}, now + 1e3)), false);
});

test('after a reset, an idle window with the old figure does not hide the live one', async () => {
  const b = box();
  b.config({ limits: { '5h': { ask: 80 } } });
  const now = RESET_5H + HOUR;
  b.body = usage(83, 20, { r5: now + 4 * HOUR });
  await b.statusline(95, 20, now, { session: 'idle' });
  assert.ok(stopped(await b.hook({}, now + 1e3)));
});

test('without a login to confirm it, a lower figure is believed at once', async () => {
  const b = box();
  b.config(HARD_80);
  fs.unlinkSync(b.cred);
  await b.statusline(96, 20, T0);
  assert.ok(stopped(await b.hook({}, T0 + 1e3)));
  await b.statusline(3, 20, T0 + 2 * MIN);
  assert.equal(stopped(await b.hook({}, T0 + 2 * MIN + 1e3)), false);
});

test('while the usage address refuses, a real drop is not held back', async () => {
  const b = box();
  b.config(HARD_80);
  b.body = usage(96, 20);
  await b.statusline(96, 20, T0);
  b.status = 429;
  await b.statusline(3, 20, T0 + 2 * MIN);
  await b.statusline(3, 20, T0 + 3 * MIN);
  assert.equal(stopped(await b.hook({}, T0 + 3 * MIN + 1e3)), false);
});

test('an old status line reading for a later window does not hide a fresh figure', async () => {
  const b = box();
  b.config({ limits: { week: { ask: 50 } } });
  b.status = 500;
  await b.statusline(5, 5, T0, { rWeek: T0 + 120 * HOUR });
  b.status = 200;
  b.body = usage(5, 70);
  assert.ok(stopped(await b.hook({}, T0 + 10 * MIN)));
});

test('an ended window redrawn at 99% does not count as credits possibly spent', async () => {
  const b = box();
  const now = RESET_5H + HOUR;
  b.body = usage(3, 20, { creditsOn: true, r5: now + 4 * HOUR });
  await b.hook({}, now);
  await b.statusline(99, 20, now + 1e3, { session: 'idle' });
  assert.equal(b.state().peakSinceCredits, 20);
});

// --- credits ---
test('a small credit budget allows work until some of it is spent', async () => {
  for (const cap of ['0.25', '0.5']) {
    const b = box();
    b.body = usage(10, 10, { creditsOn: true });
    await b.run(['limit', 'credits', cap]);
    assert.equal(stopped(await b.hook()), false, cap);
    b.body = usage(10, 10, { creditsOn: true, used: Number(cap) * 100 });
    assert.ok(stopped(await b.hook({}, T0 + 2 * MIN)), cap);
  }
});

// --- warnings ---
test('an early warning does not hide a later, different one', async () => {
  const b = box();
  b.body = usage(10, 10, { creditsOn: true });
  b.projectLimits('{bad');
  assert.match((await b.hook()).systemMessage, /credit-guard\.json/);
  fs.unlinkSync(b.cred);
  const second = await b.hook({}, T0 + 20 * MIN);
  assert.match(second.systemMessage, /credit protection is off/);
  assert.doesNotMatch(second.systemMessage, /credit-guard\.json/);
  assert.equal(await b.hook({}, T0 + 21 * MIN), null);
});

// --- clocks and waits ---
test('a clock moved back does not freeze the guard on an old reading', async () => {
  const b = box();
  b.config(HARD_80);
  b.body = usage(10, 10, { r5: T0 + 27 * HOUR });
  await b.hook({}, T0 + 24 * HOUR);
  b.body = usage(90, 10);
  assert.ok(stopped(await b.hook({}, T0)));
});

test('a very long Retry-After is honoured for 30 minutes at most', async () => {
  const b = box();
  b.config(HARD_80);
  b.status = 429;
  b.retryAfter = '86400';
  await b.hook();
  b.status = 200;
  b.body = usage(90, 10);
  await b.hook({}, T0 + 20 * MIN);
  assert.equal(b.calls, 1);
  assert.ok(stopped(await b.hook({}, T0 + 31 * MIN)));
});

// --- many sessions ---
test('sessions are pruned even when none has a budget', async () => {
  const b = box();
  for (let i = 0; i < 60; i++) await b.hook({ hook_event_name: 'SessionStart', session_id: `n${i}`, model: 'claude-opus-5-6' }, T0 + i);
  assert.equal(Object.keys(b.state().sessions).length, 50);
});

test('a session limit and a pause survive many newer sessions', async () => {
  const b = box();
  await b.type('/credit-guard:limit week 50 --hard --session', T0, 'limited');
  await b.type('/credit-guard:off', T0, 'paused');
  for (let i = 0; i < 60; i++) await b.hook({ session_id: `n${i}` }, T0 + 1000 + i, { USAGE_GUARD_SESSION_5H: '25' });
  const s = b.state().sessions;
  assert.deepEqual(s.limited.limits, { week: { hard: 50 } });
  assert.ok(s.paused.paused);
});

// --- commands ---
test('--session takes an id that starts with a digit', async () => {
  const b = box();
  const id = '3f2a9c10-1111-4222-8333-abcdefabcdef';
  const r = await b.run(['limit', '5h', '60', '--hard', '--session', id]);
  assert.equal(r.exitCode, 0, r.stderr);
  assert.deepEqual(b.state().sessions[id].limits, { '5h': { hard: 60 } });
});

test('--project from a subfolder writes the file at the repo root', async () => {
  const b = box();
  fs.mkdirSync(path.join(b.project, '.git'));
  const sub = path.join(b.project, 'src', 'deep');
  fs.mkdirSync(sub, { recursive: true });
  await b.run(['limit', '5h', '80', '--project'], { cwd: sub });
  assert.ok(fs.existsSync(b.projectFile));
});

test('text typed after continue is not lost without a word', async () => {
  const b = box();
  b.config({ limits: { '5h': { ask: 80 } } });
  b.body = usage(85, 10);
  await b.hook();
  assert.match((await b.type('/credit-guard:continue\nnow finish the migration')).reason, /continuing past[\s\S]*was not sent to Claude/);
});

test('a meter named like an object member is just an unknown meter', async () => {
  const b = box();
  assert.match((await b.run(['limit', 'constructor', '80'])).stderr, /no "constructor" limit/);
});

// --- which account pays ---
test('a Bedrock session is not stopped by the subscription limits, and says so once', async () => {
  const b = box();
  b.config(HARD_80);
  b.body = usage(90, 10);
  const env = { CLAUDE_CODE_USE_BEDROCK: '1' };
  assert.match((await b.hook({}, T0, env)).systemMessage, /Bedrock.*limits don't apply/);
  assert.equal(await b.hook({}, T0 + 1e3, env), null);
  const line = await b.run(['statusline'], { now: T0 + 1500, env, stdin: { session_id: 's1' } });
  assert.doesNotMatch(line.stdout, /STOPPED|PAUSED/);
  assert.ok(stopped(await b.hook({}, T0 + 2e3, { CLAUDE_CODE_USE_BEDROCK: '0' })));
});

test('an API key in the environment warns, and the limits still apply', async () => {
  const b = box();
  b.config(HARD_80);
  const env = { ANTHROPIC_API_KEY: 'sk-secret-value' };
  const r = await b.hook({}, T0, env);
  assert.match(r.systemMessage, /ANTHROPIC_API_KEY is set/);
  assert.doesNotMatch(r.systemMessage, /sk-secret-value/);
  b.body = usage(90, 10);
  assert.ok(stopped(await b.hook({}, T0 + 2 * MIN, env)));
});

test('USAGE_GUARD_OFF is mentioned once per session, in case the user did not set it', async () => {
  const b = box();
  const ev = { hook_event_name: 'UserPromptSubmit', prompt: 'hi' };
  assert.match((await b.hook(ev, T0, { USAGE_GUARD_OFF: '1' })).systemMessage, /off in this session.*USAGE_GUARD_OFF/);
  assert.equal(await b.hook(ev, T0 + 1e3, { USAGE_GUARD_OFF: '1' }), null);
});

// --- installer ---
const newHome = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ug-home-'));
const readSettings = (home) => JSON.parse(fs.readFileSync(path.join(home, 'settings.json'), 'utf8'));

test('moving from the manual install to the plugin keeps the user\'s own status line', () => {
  const home = newHome();
  const env = { CLAUDE_CONFIG_DIR: home };
  const mine = { type: 'command', command: 'my-status' };
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ statusLine: mine }));
  const dataDir = path.join(home, 'plugins', 'data', 'credit-guard-trungjason');
  install({ env });
  installPluginStatusline({ env, dataDir });
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8')).statusline_passthrough, 'my-status');
  uninstall({ env });
  uninstallPluginStatusline({ env, dataDir });
  assert.deepEqual(readSettings(home).statusLine, mine);
});

test('statusline on keeps a config.json saved with a byte-order mark, and refuses a broken one', () => {
  const home = newHome();
  const env = { CLAUDE_CONFIG_DIR: home };
  const dataDir = path.join(home, 'plugins', 'data', 'cg');
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'config.json');
  fs.writeFileSync(file, '\uFEFF' + JSON.stringify(HARD_80));
  assert.equal(installPluginStatusline({ env, dataDir }).exitCode, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).limits, HARD_80.limits);
  fs.writeFileSync(file, '{"limits":{},}');
  const r = installPluginStatusline({ env, dataDir });
  assert.equal(r.exitCode, 1);
  assert.match(r.lines.join('\n'), /config\.json is not valid JSON/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{"limits":{},}');
});

test('a settings.json backup is readable by its owner only', { skip: process.platform === 'win32' }, () => {
  const home = newHome();
  fs.writeFileSync(path.join(home, 'settings.json'), '{}', { mode: 0o600 });
  install({ env: { CLAUDE_CONFIG_DIR: home } });
  const bak = fs.readdirSync(home).find((n) => n.includes('.bak-credit-guard-'));
  assert.equal(fs.statSync(path.join(home, bak)).mode & 0o777, 0o600);
});
