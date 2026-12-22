'use strict';
// 0.6.0 features: timed pause, early warning with pace, doctor, settings, notifications, status line.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { box, usage, stopped, T0, MIN, HOUR, RESET_5H } = require('./helpers/box');
const { notificationCommand } = require('../lib/notify');

const plainText = (s) => s.replace(/\u001b\[[0-9;]*m/g, '');
const ASK_80 = { limits: { '5h': { ask: 80 } } };

// --- off for a while ---
test('off 30m pauses this session and ends by itself', async () => {
  const b = box();
  b.config(ASK_80);
  b.body = usage(90, 10);
  assert.match((await b.type('/credit-guard:off 30m')).reason, /off in this session until Wed 2 Dec 03:30/);
  assert.equal(stopped(await b.hook({}, T0 + 29 * MIN)), false);
  assert.ok(stopped(await b.hook({}, T0 + 31 * MIN)));
});

test('off 1h30m --all works from a terminal, and the reminder says when it ends', async () => {
  const b = box();
  b.config(ASK_80);
  b.body = usage(90, 10);
  assert.match((await b.run(['off', '1h30m', '--all'])).stdout, /off everywhere until Wed 2 Dec 04:30/);
  assert.match((await b.hook()).systemMessage, /until Wed 2 Dec 04:30/);
  assert.ok(stopped(await b.hook({}, T0 + 91 * MIN)));
});

test('off refuses a length it cannot use, and a plain off stays until on', async () => {
  const b = box();
  for (const w of ['0m', '8d', 'soon']) assert.doesNotMatch((await b.type(`/credit-guard:off ${w}`)).reason, /^Usage guard: off/, w);
  await b.type('/credit-guard:off 5m');
  await b.type('/credit-guard:off');
  assert.equal(b.state().sessions.s1.paused.until, undefined);
});

// --- early warning ---
async function climb(b, points) {
  let r;
  for (const [min, pct] of points) { b.body = usage(pct, 10); r = await b.hook({}, T0 + min * MIN); }
  return r;
}

test('near a limit the guard warns once, with the time it will be reached at this pace', async () => {
  const b = box();
  b.config(ASK_80);
  const r = await climb(b, [[0, 60], [20, 66], [40, 72]]);
  assert.match(r.systemMessage, /5-hour limit at 72\.0%, near your 80% limit.*At this pace.*about Wed 2 Dec 04:0[67]/);
  assert.equal(await b.hook({}, T0 + 41 * MIN), null);
});

test('a pace too slow to matter before the reset is said so', async () => {
  const b = box();
  b.config(ASK_80);
  const r = await climb(b, [[0, 70], [30, 71.5]]);
  assert.match(r === null ? '' : r.systemMessage, /^$/); // warned at 70 already
  const c = box();
  c.config(ASK_80);
  assert.match((await climb(c, [[0, 68], [55, 71]])).systemMessage, /resets first/);
});

test('no early warning far from a limit, when switched off, or past a continue', async () => {
  const b = box();
  b.config(ASK_80);
  b.body = usage(60, 10);
  assert.equal(await b.hook(), null);
  await b.type('/credit-guard:set heads-up off');
  b.body = usage(75, 10);
  assert.equal(await b.hook({}, T0 + 2 * MIN), null);
  const c = box();
  c.config(ASK_80);
  c.body = usage(85, 10);
  await c.hook();
  await c.type('/credit-guard:continue', T0 + 1e3);
  assert.equal(await c.hook({}, T0 + 2e3), null);
});

// --- a limit reset used mid-window ---
test('using a limit reset puts a continued limit back in force', async () => {
  const b = box();
  b.config({ limits: { week: { ask: 80 } } });
  b.body = usage(10, 85);
  assert.ok(stopped(await b.hook()));
  await b.type('/credit-guard:continue', T0 + 1e3);
  assert.equal(stopped(await b.hook({}, T0 + 2e3)), false);
  b.body = usage(0, 0);
  await b.hook({}, T0 + 2 * MIN);
  b.body = usage(5, 82);
  assert.ok(stopped(await b.hook({}, T0 + 20 * MIN)));
});

// --- doctor ---
test('doctor: protected, with what protects you', async () => {
  const b = box();
  b.config({ limits: { '5h': { ask: 80 } } });
  await b.statusline(10, 10);
  const text = (await b.type('/credit-guard:doctor')).reason;
  assert.match(text, /^Usage guard: protecting this session/);
  assert.match(text, /5-hour ask at 80%/);
  assert.match(text, /Usage last read/);
});

test('doctor names what leaves you unprotected', async () => {
  const cases = [
    [async () => {}, /No limits are set.*\/credit-guard:setup/],
    [async (b) => { b.config('{bad'); }, /config\.json is not valid JSON/],
    [async (b) => { b.config(ASK_80); await b.type('/credit-guard:off'); }, /switched off in this session.*\/credit-guard:on/],
    [async (b) => { b.config(ASK_80); fs.unlinkSync(b.cred); }, /no login/i],
    [async (b) => { b.config(ASK_80); b.status = 500; }, /usage address.*HTTP 500/],
  ];
  for (const [prepare, expected] of cases) {
    const b = box();
    if (expected.source.includes('No limits')) await b.hook();
    await prepare(b);
    const text = (await b.type('/credit-guard:doctor', T0 + 1e3)).reason;
    assert.match(text, /^Usage guard: NOT protecting this session/, expected);
    assert.match(text, expected);
    assert.equal(text.includes('tok"'), false);
  }
});

test('doctor from a terminal exits 1 when unprotected and 0 when fine', async () => {
  const b = box();
  b.config('{bad');
  assert.equal((await b.run(['doctor'])).exitCode, 1);
  b.config(ASK_80);
  const r = await b.run(['doctor'], { now: T0 + 2 * MIN });
  assert.equal(r.exitCode, 0);
  // From outside a session it can't see whether the hooks run, so it must not claim protection.
  assert.doesNotMatch(r.stdout, /protecting this session/);
  assert.match(r.stdout, /type \/credit-guard:doctor in Claude Code/);
});

test('doctor names Bedrock and hides the proxy password', async () => {
  const b = box();
  b.config(ASK_80);
  const text = (await b.type('/credit-guard:doctor', T0, 's1', { CLAUDE_CODE_USE_BEDROCK: '1', HTTPS_PROXY: 'http://u:hunter2@corp:1' })).reason;
  assert.match(text, /Amazon Bedrock/);
  assert.match(text, /http:\/\/corp:1/);
  assert.equal(text.includes('hunter2'), false);
});

// --- settings ---
test('set changes one setting and keeps the rest of config.json', async () => {
  const b = box();
  b.config({ ...ASK_80, stale_s: 200 });
  assert.match((await b.type('/credit-guard:set notify on')).reason, /notify is on/);
  assert.deepEqual(JSON.parse(b.readConfig()), { ...ASK_80, stale_s: 200, notify: true });
  assert.match((await b.type('/credit-guard:set')).reason, /notify +on[\s\S]*heads-up +10/);
  for (const bad of ['volume 11', 'notify maybe', 'heads-up 200']) assert.match((await b.type(`/credit-guard:set ${bad}`)).reason, /Example: /, bad);
});

// --- notifications ---
test('a stop notifies once, only when switched on, and not for a prompt just typed', async () => {
  const b = box();
  b.body = usage(90, 10);
  b.config(ASK_80);
  await b.hook();
  assert.equal(b.sent.length, 0);
  b.config({ ...ASK_80, notify: true });
  await b.type('do something', T0 + 1e3);
  assert.equal(b.sent.length, 0);
  await b.hook({}, T0 + 2e3);
  await b.hook({}, T0 + 3e3);
  assert.equal(b.sent.length, 1);
  assert.match(b.sent[0].body, /5-hour limit at 90\.0%/);
});

test('notification text is never part of a script or a shell line', () => {
  const bad = { title: 'a', body: '"; rm -rf ~; $(x) \u001b[2J' };
  for (const platform of ['win32', 'darwin', 'linux']) {
    const c = notificationCommand(platform, bad);
    const script = c.args.filter((a) => /display notification|ToastNotification/.test(a)).join('\n');
    assert.equal(script.includes('rm -rf'), false, platform);
    assert.equal(JSON.stringify(c).includes('\\u001b'), false, platform);
  }
  assert.equal(notificationCommand('sunos', bad), null);
});

test('the macOS notification script compiles', { skip: process.platform !== 'darwin' && 'macOS only' }, () => {
  const { args } = notificationCommand('darwin', { title: 't', body: 'b' });
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ug-osa-')), 'n.scpt');
  execFileSync('osacompile', ['-o', out, ...args.slice(0, -2)]);
});

// --- status line ---
const DEC22 = Date.parse('2026-12-22T12:00:00Z');
const line = async (b, five, week, now, env = {}) => {
  const r = await b.run(['statusline'], {
    now, env,
    stdin: {
      session_id: 's1', model: { id: 'claude-opus-5-6', display_name: 'Opus 5.6' }, workspace: { project_dir: b.project },
      rate_limits: { five_hour: { used_percentage: five, resets_at: (now + 2 * HOUR) / 1000 }, seven_day: { used_percentage: week, resets_at: (now + 70 * HOUR) / 1000 } },
    },
  });
  return r.stdout;
};
const liveBody = (five, week, now) => ({ five_hour: { utilization: five, resets_at: new Date(now + 2 * HOUR).toISOString() }, seven_day: { utilization: week, resets_at: new Date(now + 70 * HOUR).toISOString() }, extra_usage: { is_enabled: false } });

test('the status line shows the model, bars, limits, and reset times', async () => {
  const b = box();
  b.config(ASK_80);
  b.body = liveBody(41, 52, DEC22);
  const text = await line(b, 41, 52, DEC22);
  assert.match(text, /\u001b\[/);
  assert.equal(plainText(text), 'Opus 5.6 │ 5h ███░░░░░ 41%/80 ↻ 14:00 │ wk ████░░░░ 52% ↻ Fri 10:00');
});

test('status line parts can be hidden, colour follows NO_COLOR, and plain brings the old text back', async () => {
  const b = box();
  b.config({ ...ASK_80, statusline_model: false });
  b.body = liveBody(41, 52, DEC22);
  assert.equal(await line(b, 41, 52, DEC22, { NO_COLOR: '1' }), '5h ███░░░░░ 41%/80 ↻ 14:00 │ wk ████░░░░ 52% ↻ Fri 10:00');
  b.config({ ...ASK_80, statusline_style: 'plain' });
  assert.equal(await line(b, 41, 52, DEC22), '5h 41%/80 · wk 52%');
});

test('a narrow terminal loses the bars before the figures', async () => {
  const b = box();
  b.config(ASK_80);
  b.body = liveBody(41, 52, DEC22);
  assert.equal(plainText(await line(b, 41, 52, DEC22, { COLUMNS: '60' })), 'Opus 5.6 │ 5h 41%/80 ↻ 14:00 │ wk 52% ↻ Fri 10:00');
});

test('the status line marks a stop and a pause, and stays on its own line below the user\'s', async () => {
  const b = box();
  b.config({ limits: { '5h': { ask: 40 } } });
  b.body = liveBody(41, 52, DEC22);
  assert.match(plainText(await line(b, 41, 52, DEC22)), /^⏸ PAUSED │ Opus 5\.6/);
  await b.type('/credit-guard:off 30m', DEC22 + 1e3);
  assert.match(plainText(await line(b, 41, 52, DEC22 + 2e3)), /^guard off until 12:30 │ Opus 5\.6/);
  b.config({ statusline_passthrough: 'echo mine', statusline_passthrough_timeout_ms: 10000 });
  assert.match(plainText(await line(b, 41, 52, DEC22 + 3e3)), /^mine\n/);
});

test('a model name cannot carry control characters into the terminal', async () => {
  const b = box();
  const r = await b.run(['statusline'], { env: { NO_COLOR: '1' }, stdin: { session_id: 's1', model: { display_name: 'Op\u001b[2Jus\n5' } } });
  assert.equal(r.stdout.includes('\u001b'), false);
  assert.equal(r.stdout.includes('\n'), false);
});

test('the doctor and set skills exist and are typed commands', () => {
  for (const n of ['doctor', 'set']) {
    const t = fs.readFileSync(path.join(__dirname, '..', 'skills', n, 'SKILL.md'), 'utf8');
    assert.match(t, new RegExp(`^name: ${n}$`, 'm'));
    assert.match(t, /\/reload-plugins/);
  }
});
