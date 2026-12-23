'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { main } = require('../usage-guard');
const { formatReset } = require('../lib/format');

const NOW = Date.parse('2026-12-02T03:00:00Z');
const SCRIPT = path.join(__dirname, '..', 'usage-guard.js');
const NO_NET = ['--require', path.join(__dirname, 'helpers', 'no-network.js')];
const fixture = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'endpoint-sample.json'), 'utf8'));

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ug-cli-'));
  const cred = path.join(dir, '.credentials.json');
  fs.writeFileSync(cred, JSON.stringify({ claudeAiOauth: { accessToken: 'tok', expiresAt: NOW + 1e9 } }));
  const env = { USAGE_GUARD_DIR: dir, USAGE_GUARD_CREDENTIALS: cred, USAGE_GUARD_TZ: 'UTC' };
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ endpoint_ttl_s: 30 })); // tests assume a 30 s TTL
  return { dir, env };
}

function fakeFetch(bodyFn) {
  const f = async () => {
    f.calls++;
    const b = bodyFn();
    if (typeof b === 'number') return { status: b, text: async () => '' };
    return { status: 200, text: async () => JSON.stringify(b) };
  };
  f.calls = 0;
  return f;
}

const hookIn = (event, session = 's1') => JSON.stringify({ hook_event_name: event, session_id: session });
// These tests read the plain status line; the default look has its own in features.test.js.
function plainStyle(env) {
  const file = path.join(env.USAGE_GUARD_DIR, 'config.json');
  let c = {};
  try { c = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  fs.writeFileSync(file, JSON.stringify({ ...c, statusline_style: 'plain' }));
}
const run = async (mode, { env, stdin = '', nowMs = NOW, fetchImpl }) => (mode === 'statusline' ? plainStyle(env) : null) || main([mode], { stdin, env, nowMs, fetchImpl, platform: 'linux' });
const at96 = () => { const b = fixture(); b.seven_day.utilization_precise = 96; return b; };

test('formatReset', () => {
  assert.equal(formatReset(Date.parse('2026-12-07T08:59:59Z'), 'UTC'), 'Mon 7 Dec 08:59');
});

test('hook allows under limit and caches', async () => {
  const { env } = setup();
  const f = fakeFetch(fixture);
  let r = await run('hook', { env, stdin: hookIn('PreToolUse'), fetchImpl: f });
  assert.equal(r.exitCode, 0);
  assert.equal(r.stdout, '');
  r = await run('hook', { env, stdin: hookIn('PreToolUse'), nowMs: NOW + 10e3, fetchImpl: f });
  assert.equal(r.stdout, '');
  assert.equal(f.calls, 1);
});

test('hook blocks UserPromptSubmit at limit', async () => {
  const { env } = setup();
  const r = await run('hook', { env, stdin: hookIn('UserPromptSubmit'), fetchImpl: fakeFetch(at96) });
  const out = JSON.parse(r.stdout);
  assert.equal(out.decision, 'block');
  assert.equal(out.hookSpecificOutput, undefined); // a real stop keeps the prompt echo
  assert.ok(out.reason.startsWith('Usage guard: weekly limit at 96.0%'));
  assert.ok(out.reason.includes('Resets Mon 7 Dec 09:00'));
});

test('hook blocks PreToolUse at limit', async () => {
  const { env } = setup();
  const r = await run('hook', { env, stdin: hookIn('PreToolUse'), fetchImpl: fakeFetch(at96) });
  const out = JSON.parse(r.stdout);
  assert.equal(out.continue, false);
  assert.equal(out.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.equal(out.hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(r.exitCode, 0);
});

test('hook blocks PostToolUse at limit with continue:false', async () => {
  const { env } = setup();
  const r = await run('hook', { env, stdin: hookIn('PostToolUse'), fetchImpl: fakeFetch(at96) });
  const out = JSON.parse(r.stdout);
  assert.equal(out.continue, false);
  assert.ok(out.stopReason.startsWith('Usage guard: weekly limit'));
});

test('USAGE_GUARD_OFF=1 allows at limit', async () => {
  const { env } = setup();
  const f = fakeFetch(at96);
  const r = await run('hook', { env: { ...env, USAGE_GUARD_OFF: '1' }, stdin: hookIn('PreToolUse'), fetchImpl: f });
  assert.equal(r.stdout, '');
  assert.equal(f.calls, 0);
});

test('tripwire end-to-end', async () => {
  const { env } = setup();
  let used = 1250;
  const f = fakeFetch(() => { const b = fixture(); b.extra_usage.used_credits = used; return b; });
  let r = await run('hook', { env, stdin: hookIn('PreToolUse'), fetchImpl: f });
  assert.equal(r.stdout, '');
  used = 1268;
  r = await run('hook', { env, stdin: hookIn('PreToolUse'), nowMs: NOW + 31e3, fetchImpl: f });
  assert.match(JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason, /usage credits rose from \$12\.50 to \$12\.68/);
  r = await run('ack', { env, nowMs: NOW + 32e3, fetchImpl: f });
  assert.equal(r.exitCode, 0);
  assert.equal(r.stdout.trim(), 'Usage guard: tripwire cleared; baseline $12.68.');
  r = await run('hook', { env, stdin: hookIn('PreToolUse'), nowMs: NOW + 33e3, fetchImpl: f });
  assert.equal(r.stdout, '');
});

test('ack fails when credits unknown', async () => {
  const { env } = setup();
  const r = await run('ack', { env, fetchImpl: fakeFetch(() => 401) });
  assert.equal(r.exitCode, 1);
  assert.match(r.stderr, /credits unknown/);
});

test('401 with low last-known warns once per session', async () => {
  const { env } = setup();
  let fail = false;
  const f = fakeFetch(() => (fail ? 401 : fixture()));
  await run('hook', { env, stdin: hookIn('PreToolUse'), fetchImpl: f });
  fail = true;
  let r = await run('hook', { env, stdin: hookIn('PreToolUse'), nowMs: NOW + 400e3, fetchImpl: f });
  assert.match(JSON.parse(r.stdout).systemMessage, /http-401/);
  r = await run('hook', { env, stdin: hookIn('PreToolUse'), nowMs: NOW + 401e3, fetchImpl: f });
  assert.equal(r.stdout, '');
  r = await run('hook', { env, stdin: hookIn('PreToolUse', 's2'), nowMs: NOW + 402e3, fetchImpl: f });
  assert.match(JSON.parse(r.stdout).systemMessage, /http-401/);
});

test('bad stdin is harmless', async () => {
  const { env } = setup();
  for (const stdin of ['', 'not json', '{"hook_event_name":"Weird"}']) {
    const r = await run('hook', { env, stdin, fetchImpl: fakeFetch(at96) });
    assert.equal(r.exitCode, 0, stdin);
    assert.equal(r.stdout, '', stdin);
  }
});

test('internal error allows with a warning', async () => {
  const { env } = setup();
  const boom = async () => { throw new Error('kaboom'); };
  const r = await run('hook', { env, stdin: hookIn('PreToolUse'), fetchImpl: boom });
  assert.equal(r.exitCode, 0);
  // fetch errors are handled as "network", not as internal errors: data unavailable warning
  assert.match(JSON.parse(r.stdout).systemMessage, /Usage guard/);
});

test('statusline prints usage', async () => {
  const { env, dir } = setup();
  const r = await run('statusline', { env, stdin: '{}', fetchImpl: fakeFetch(fixture) });
  assert.equal(r.stdout, '5h 12% · wk 34% · credits $12.50/$40.00');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')).statuslineSeen, false);
});

test('statusline uses rate_limits', async () => {
  const { env, dir } = setup();
  const stdin = JSON.stringify({ rate_limits: { seven_day: { used_percentage: 97, resets_at: Date.parse('2026-12-07T09:00:00Z') / 1000 } } });
  const r = await run('statusline', { env, stdin, fetchImpl: fakeFetch(fixture) });
  assert.ok(r.stdout.startsWith('⛔ STOPPED · '), r.stdout);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')).statuslineSeen, true);
});

test('status prints a JSON summary', async () => {
  const { env } = setup();
  const r = await run('status', { env, fetchImpl: fakeFetch(fixture) });
  const s = JSON.parse(r.stdout);
  assert.equal(s.seven_day.pct, 33.7);
  assert.equal(s.tripwire.baseline, 1250);
  assert.equal(s.decision.verdict, 'allow');
  assert.ok(!r.stdout.includes('tok'));
});

test('spawned process works', () => {
  const { env } = setup();
  const r = spawnSync(process.execPath, [...NO_NET, SCRIPT, 'hook'], {
    input: hookIn('PreToolUse', 's'),
    env: { ...process.env, ...env },
    encoding: 'utf8',
    timeout: 10000,
  });
  assert.equal(r.status, 0, r.stderr);
});

test('I1: a failed state write does not turn a block into an allow', async () => {
  const { env, dir } = setup();
  fs.mkdirSync(path.join(dir, 'state.json.' + process.pid + '.tmp'));
  const r = await run('hook', { env, stdin: hookIn('PreToolUse'), fetchImpl: fakeFetch(at96) });
  const out = JSON.parse(r.stdout);
  assert.equal(out.continue, false);
  assert.equal(out.hookSpecificOutput.permissionDecision, 'deny');
});

test('I3: ack does not wait for stdin', async () => {
  const { env } = setup();
  const { spawn } = require('child_process');
  const child = spawn(process.execPath, [...NO_NET, SCRIPT, 'ack'], {
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const code = await new Promise((resolve) => {
    const t = setTimeout(() => { child.kill(); resolve('hung'); }, 8000);
    child.on('exit', (c) => { clearTimeout(t); resolve(c); });
  });
  child.stdin.destroy();
  assert.equal(code, 1);
});

test('I5: statusline does not write state while another session holds the lock', async () => {
  const { env, dir } = setup();
  fs.writeFileSync(path.join(dir, 'refresh.lock'), 'other');
  const stdin = JSON.stringify({ rate_limits: { seven_day: { used_percentage: 50, resets_at: Math.floor((NOW + 1e6) / 1000) } } });
  const r = await run('statusline', { env, stdin, fetchImpl: fakeFetch(fixture) });
  assert.equal(fs.existsSync(path.join(dir, 'state.json')), false);
  assert.match(r.stdout, /wk 50%/);
});

test('statusline shows credits off with no token', async () => {
  const { env, dir } = setup();
  fs.unlinkSync(path.join(dir, '.credentials.json'));
  const stdin = JSON.stringify({ rate_limits: { five_hour: { used_percentage: 10, resets_at: Math.floor((NOW + 1e6) / 1000) }, seven_day: { used_percentage: 20, resets_at: Math.floor((NOW + 2e6) / 1000) } } });
  const r = await run('statusline', { env, stdin, fetchImpl: fakeFetch(fixture) });
  assert.ok(r.stdout.endsWith('· credits: off (no token)'), r.stdout);
});

const withCap = (dir, cap) => fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ endpoint_ttl_s: 30, credit_cap_usd: cap }));

test('ack in cap mode', async () => {
  const { env, dir } = setup();
  withCap(dir, 35);
  const r = await run('ack', { env, fetchImpl: fakeFetch(fixture) });
  assert.equal(r.exitCode, 0);
  assert.equal(r.stdout, 'Usage guard: a credit cap is set, so there is no tripwire to clear.\n');
});

test('statusline in cap mode', async () => {
  const { env, dir } = setup();
  withCap(dir, 35);
  const r = await run('statusline', { env, stdin: '{}', fetchImpl: fakeFetch(fixture) });
  assert.ok(r.stdout.endsWith('credits $12.50/$35.00 cap'), r.stdout);
});

test('status in cap mode', async () => {
  const { env, dir } = setup();
  withCap(dir, 10);
  const r = await run('status', { env, fetchImpl: fakeFetch(fixture) });
  const s = JSON.parse(r.stdout);
  assert.equal(s.decision.verdict, 'block');
  assert.ok(s.decision.message.startsWith('Usage guard: monthly credit cap reached'));
});

// ---- Session cap (Task 5) ----
const at5h = (pct) => () => { const b = fixture(); b.five_hour.utilization_precise = pct; return b; };

test('hook blocks only the capped session', async () => {
  const { env } = setup();
  const capped = { ...env, USAGE_GUARD_SESSION_5H: '25' };
  let r = await run('hook', { env: capped, stdin: hookIn('PreToolUse', 's1'), fetchImpl: fakeFetch(at5h(20)) });
  assert.equal(r.stdout, '');
  r = await run('hook', { env: capped, stdin: hookIn('PreToolUse', 's1'), nowMs: NOW + 31e3, fetchImpl: fakeFetch(at5h(46)) });
  const out = JSON.parse(r.stdout);
  assert.equal(out.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(out.stopReason, /this session's 5-hour budget is used up \(26\.0 of 25 points/);
  r = await run('hook', { env, stdin: hookIn('PreToolUse', 's2'), nowMs: NOW + 32e3, fetchImpl: fakeFetch(at5h(46)) });
  assert.equal(r.stdout, '');
});

test('lock busy skips the session check and allows', async () => {
  const { env, dir } = setup();
  const capped = { ...env, USAGE_GUARD_SESSION_5H: '25' };
  await run('hook', { env: capped, stdin: hookIn('PreToolUse', 's1'), fetchImpl: fakeFetch(at5h(10)) });
  const st = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
  st.readings.endpoint.five_hour.pct = 50; // used 40 > 25 if the check ran
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(st));
  fs.writeFileSync(path.join(dir, 'refresh.lock'), 'someone-else');
  const r = await run('hook', { env: capped, stdin: hookIn('PreToolUse', 's1'), nowMs: NOW + 1e3, fetchImpl: fakeFetch(at5h(50)) });
  assert.equal(r.stdout.includes('budget'), false, r.stdout);
});

test('invalid USAGE_GUARD_SESSION_5H warns once', async () => {
  const { env } = setup();
  const bad = { ...env, USAGE_GUARD_SESSION_5H: 'abc' };
  let r = await run('hook', { env: bad, stdin: hookIn('PreToolUse', 's1'), fetchImpl: fakeFetch(fixture) });
  assert.equal(JSON.parse(r.stdout).systemMessage, 'Usage guard: ignoring USAGE_GUARD_SESSION_5H=abc (must be a number above 0 and at most 100).');
  r = await run('hook', { env: bad, stdin: hookIn('PreToolUse', 's1'), nowMs: NOW + 1e3, fetchImpl: fakeFetch(fixture) });
  assert.equal(r.stdout, '');
});

test('statusline shows session +n/cap and not started', async () => {
  const { env } = setup();
  const capped = { ...env, USAGE_GUARD_SESSION_5H: '25' };
  await run('hook', { env: capped, stdin: hookIn('PreToolUse', 's1'), fetchImpl: fakeFetch(at5h(20)) });
  let r = await run('statusline', { env: capped, stdin: JSON.stringify({ session_id: 's1' }), nowMs: NOW + 31e3, fetchImpl: fakeFetch(at5h(38)) });
  assert.ok(r.stdout.startsWith('5h 38% (session +18/25) · wk 34%'), r.stdout);
  r = await run('statusline', { env: capped, stdin: JSON.stringify({ session_id: 's9' }), nowMs: NOW + 32e3, fetchImpl: fakeFetch(at5h(38)) });
  assert.ok(r.stdout.startsWith('5h 38% (session: not started) · wk'), r.stdout);
});

// ---- Final review fixes ----
test('F3: 429 backs off instead of polling every TTL', async () => {
  const { env, dir } = setup();
  fs.writeFileSync(path.join(dir, 'config.json'), '{}'); // default 60 s TTL
  const f = fakeFetch(() => 429);
  await run('hook', { env, stdin: hookIn('PreToolUse'), fetchImpl: f });
  assert.equal(f.calls, 1);
  await run('hook', { env, stdin: hookIn('PreToolUse'), nowMs: NOW + 61e3, fetchImpl: f });
  assert.equal(f.calls, 2);
  await run('hook', { env, stdin: hookIn('PreToolUse'), nowMs: NOW + 122e3, fetchImpl: f });
  assert.equal(f.calls, 2, 'second 429 doubles the wait to 120 s');
  await run('hook', { env, stdin: hookIn('PreToolUse'), nowMs: NOW + 182e3, fetchImpl: f });
  assert.equal(f.calls, 3);
});

test('F3: statusline marks stale credits', async () => {
  const { env } = setup();
  let fail = false;
  const f = fakeFetch(() => (fail ? 429 : fixture()));
  await run('statusline', { env, stdin: '{}', fetchImpl: f });
  fail = true;
  const r = await run('statusline', { env, stdin: '{}', nowMs: NOW + 400e3, fetchImpl: f });
  assert.ok(r.stdout.endsWith('credits $12.50/$40.00 (6m ago)'), r.stdout);
});

test('F3: endpoint default TTL is 60 s', () => {
  assert.equal(require('../lib/config').DEFAULTS.endpoint_ttl_s, 60);
});

// --- 0.3.0: commands from the command line (Task 8) ---
test('limit, limits and continue run from the command line', async () => {
  const { env } = setup();
  let r = await main(['limit', '5h', '80'], { env, nowMs: NOW, fetchImpl: fakeFetch(fixture), platform: 'linux', cwd: os.tmpdir() });
  assert.equal(r.exitCode, 0);
  assert.match(r.stdout, /^Usage guard: 5-hour limit set: ask at 80% \(everywhere\)/);
  r = await main(['limits'], { env, nowMs: NOW, fetchImpl: fakeFetch(fixture), platform: 'linux', cwd: os.tmpdir() });
  assert.match(r.stdout, /ask at 80% \(everywhere\)/);
  r = await main(['continue'], { env, nowMs: NOW, platform: 'linux' });
  assert.equal(r.exitCode, 1); // needs a session id or --all
  r = await main(['continue', '--all'], { env, nowMs: NOW, platform: 'linux' });
  assert.equal(r.exitCode, 0);
  r = await main(['limit', '5h'], { env, nowMs: NOW, fetchImpl: fakeFetch(fixture), platform: 'linux' });
  assert.equal(r.exitCode, 1);
  assert.match(r.stderr, /Example: /);
});

// --- 0.3.0: hook and status line wiring (Task 9) ---
const limitsBody = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'endpoint-limits-sample.json'), 'utf8'));
function setup9() {
  const s = setup();
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ug-proj-'));
  return { ...s, projectDir, f: fakeFetch(limitsBody) };
}
const typed = (line, session = 's1', cwd) => JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: session, prompt: line, ...(cwd ? { cwd } : {}) });
const evIn = (event, session, extra = {}) => JSON.stringify({ hook_event_name: event, session_id: session, ...extra });
const json = (r) => JSON.parse(r.stdout);
// Allowed: no output, or only a note or warning (never a block).
const allowed = (r) => r.stdout === '' || Object.keys(json(r)).join() === 'systemMessage';
const fable = { id: 'claude-fable-5-2', display_name: 'Fable 5.2' };
const sonnet = { id: 'claude-sonnet-5-5', display_name: 'Sonnet 5.5' };
const writeGlobal = (dir, limits) => fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ endpoint_ttl_s: 30, limits }));
const writeTranscript = (dir, model) => {
  const f = path.join(dir, `t-${model}.jsonl`);
  fs.writeFileSync(f, JSON.stringify({ type: 'assistant', message: { model } }) + '\n');
  return f;
};

test('a typed limit is answered by the hook and never sent', async () => {
  const { env, f } = setup9();
  const out = json(await run('hook', { env, stdin: typed('/credit-guard:limit 5h 10'), fetchImpl: f }));
  assert.equal(out.decision, 'block');
  assert.match(out.reason, /^Usage guard: 5-hour limit set: ask at 10% \(everywhere\)/);
});

test('an ask stop tells you how to continue, and continue lets this session through', async () => {
  const { env, f, dir } = setup9();
  await run('hook', { env, stdin: typed('/credit-guard:limit 5h 10'), fetchImpl: f });
  let r = await run('hook', { env, stdin: hookIn('PreToolUse', 's1'), fetchImpl: f });
  assert.match(json(r).stopReason, /your limit: 10%, set everywhere\).*continue s1 in a terminal/);
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ug-pdata-'));
  const penv = { ...env, CLAUDE_PLUGIN_ROOT: path.join(__dirname, '..'), CLAUDE_PLUGIN_DATA: data };
  r = await run('hook', { env: penv, stdin: hookIn('PreToolUse', 's1'), fetchImpl: f });
  assert.match(json(r).stopReason, /Type \/credit-guard:continue to use the rest in this session, or \/credit-guard:off to pause the guard\. \(In a terminal: node ".*" continue s1\.\)/);
  r = await run('hook', { env, stdin: typed('/credit-guard:continue'), fetchImpl: f });
  assert.match(json(r).reason, /continuing past the 5-hour limit \(10%\)/);
  assert.equal((await run('hook', { env, stdin: hookIn('PreToolUse', 's1'), fetchImpl: f })).stdout, '');
  assert.notEqual((await run('hook', { env, stdin: hookIn('PreToolUse', 's2'), fetchImpl: f })).stdout, ''); // another session stays stopped
  assert.ok(fs.existsSync(dir));
});

test('typed commands work while a hard stop is in force (Review Focus 2 and 4)', async () => {
  const { env, f } = setup9();
  await run('hook', { env, stdin: typed('/credit-guard:limit 5h 10 --hard'), fetchImpl: f });
  assert.ok(json(await run('hook', { env, stdin: hookIn('PreToolUse', 's1'), fetchImpl: f })).stopReason);
  let r = await run('hook', { env, stdin: typed('/credit-guard:continue'), fetchImpl: f });
  assert.match(json(r).reason, /hard stop/);
  r = await run('hook', { env, stdin: typed('/credit-guard:limit 5h 50 --hard'), fetchImpl: f });
  assert.match(json(r).reason, /hard stop at 50%/);
  r = await run('hook', { env, stdin: typed('/credit-guard:limits'), fetchImpl: f });
  // both hard lines are global: 50 replaced 10 in the same slot
  assert.match(json(r).reason, /hard stop at 50% \(everywhere\)/);
  assert.doesNotMatch(json(r).reason, /hard stop at 10%/);
});

test('a hard line set and then raised: work goes on', async () => {
  const { env, f } = setup9();
  await run('hook', { env, stdin: typed('/credit-guard:limit 5h 10 --hard'), fetchImpl: f });
  await run('hook', { env, stdin: typed('/credit-guard:limit 5h 50 --hard'), fetchImpl: f });
  assert.equal((await run('hook', { env, stdin: hookIn('UserPromptSubmit', 's1'), fetchImpl: f })).stdout, '');
});

test('a bad typed command gets its reason and is not sent', async () => {
  const { env, f } = setup9();
  const out = json(await run('hook', { env, stdin: typed('/credit-guard:limit 5h lots'), fetchImpl: f }));
  assert.equal(out.decision, 'block');
  assert.match(out.reason, /Example: /);
});

test('typed commands are answered even with USAGE_GUARD_OFF=1', async () => {
  const { env, f } = setup9();
  const out = json(await run('hook', { env: { ...env, USAGE_GUARD_OFF: '1' }, stdin: typed('/credit-guard:limits'), fetchImpl: f }));
  assert.equal(out.decision, 'block');
});

test('a project line applies only in its project', async () => {
  const { env, f, projectDir } = setup9();
  fs.mkdirSync(path.join(projectDir, '.claude'));
  fs.writeFileSync(path.join(projectDir, '.claude', 'credit-guard.json'), '{"limits": {"5h": {"ask": 10}}}');
  const r = await run('hook', { env, stdin: evIn('PreToolUse', 's1', { cwd: projectDir }), fetchImpl: f });
  assert.match(json(r).stopReason, /set for this project/);
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'ug-other-'));
  assert.ok(allowed(await run('hook', { env, stdin: evIn('PreToolUse', 's2', { cwd: other }), fetchImpl: f })));
});

test('a launch line applies to that session only and is not stored', async () => {
  const { env, f, dir } = setup9();
  const r = await run('hook', { env: { ...env, USAGE_GUARD_LIMIT: '5h 10' }, stdin: hookIn('PreToolUse', 's1'), fetchImpl: f });
  assert.match(json(r).stopReason, /set at launch/);
  const st = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
  assert.equal(st.sessions.s1.limits, undefined);
  assert.ok(allowed(await run('hook', { env, stdin: hookIn('PreToolUse', 's1'), fetchImpl: f })));
});

test('a Fable line stops a Fable session, not a Sonnet one', async () => {
  const { env, f, dir } = setup9();
  writeGlobal(dir, { fable: { ask: 20 } });
  assert.equal((await run('hook', { env, stdin: evIn('SessionStart', 's1', { model: fable }), fetchImpl: f })).stdout, '');
  await run('hook', { env, stdin: evIn('SessionStart', 's2', { model: sonnet }), fetchImpl: f });
  const r = await run('hook', { env, stdin: hookIn('PreToolUse', 's1'), fetchImpl: f });
  assert.match(json(r).stopReason, /Fable weekly limit at 20\.4%.*\/model/);
  assert.equal((await run('hook', { env, stdin: hookIn('PreToolUse', 's2'), fetchImpl: f })).stdout, '');
});

test('PostModelSwitch away from Fable lifts the stop', async () => {
  const { env, f, dir } = setup9();
  writeGlobal(dir, { fable: { ask: 20 } });
  await run('hook', { env, stdin: evIn('SessionStart', 's1', { model: fable }), fetchImpl: f });
  assert.ok(json(await run('hook', { env, stdin: hookIn('PreToolUse', 's1'), fetchImpl: f })).stopReason);
  await run('hook', { env, stdin: evIn('PostModelSwitch', 's1', { model: sonnet }), nowMs: NOW + 1, fetchImpl: f });
  assert.equal((await run('hook', { env, stdin: hookIn('PreToolUse', 's1'), nowMs: NOW + 2, fetchImpl: f })).stdout, '');
});

test('unknown model: the first prompt passes, the transcript decides at the first tool call', async () => {
  const { env, f, dir } = setup9();
  writeGlobal(dir, { fable: { ask: 20 } });
  const empty = path.join(dir, 'empty.jsonl'); fs.writeFileSync(empty, '');
  const r0 = await run('hook', { env, stdin: evIn('UserPromptSubmit', 's3', { transcript_path: empty }), fetchImpl: f });
  assert.equal(r0.stdout === '' || !!json(r0).systemMessage, true);
  const r = await run('hook', { env, stdin: evIn('PreToolUse', 's3', { transcript_path: writeTranscript(dir, 'claude-fable-5-2') }), fetchImpl: f });
  assert.match(json(r).stopReason, /Fable weekly/);
  assert.equal((await run('hook', { env, stdin: evIn('PreToolUse', 's5', { transcript_path: writeTranscript(dir, 'claude-sonnet-5-5') }), fetchImpl: f })).stdout, '');
});

test('unknown model and no transcript: allowed, with one warning', async () => {
  const { env, f, dir } = setup9();
  writeGlobal(dir, { fable: { ask: 20 } });
  const r = await run('hook', { env, stdin: hookIn('PreToolUse', 's4'), fetchImpl: f });
  assert.match(json(r).systemMessage, /can't tell which model.*Fable weekly limit isn't applied/);
  assert.equal((await run('hook', { env, stdin: hookIn('PreToolUse', 's4'), nowMs: NOW + 1, fetchImpl: f })).stdout, '');
});

test('a broken project file warns once and does not stop work (Review Focus 1)', async () => {
  const { env, f, projectDir } = setup9();
  fs.mkdirSync(path.join(projectDir, '.claude'));
  fs.writeFileSync(path.join(projectDir, '.claude', 'credit-guard.json'), '{');
  const r = await run('hook', { env, stdin: evIn('PreToolUse', 's1', { cwd: projectDir }), fetchImpl: f });
  assert.match(json(r).systemMessage, /credit-guard\.json/);
  assert.equal((await run('hook', { env, stdin: evIn('PreToolUse', 's1', { cwd: projectDir }), nowMs: NOW + 1, fetchImpl: f })).stdout, '');
});

test('first-run note: once, only with credits off and nothing set', async () => {
  const { env, f } = setup9();
  const r = await run('hook', { env, stdin: hookIn('UserPromptSubmit', 's1'), fetchImpl: f });
  assert.equal(json(r).systemMessage, 'Usage guard: installed, but no limits are set for this account. Run /credit-guard:setup to set one.');
  assert.equal((await run('hook', { env, stdin: hookIn('UserPromptSubmit', 's2'), nowMs: NOW + 1, fetchImpl: f })).stdout, '');
  const old = setup();
  assert.equal((await run('hook', { env: old.env, stdin: hookIn('UserPromptSubmit', 's1'), fetchImpl: fakeFetch(fixture) })).stdout, '');
});

test('SessionStart and PostModelSwitch never block', async () => {
  const { env, f, dir } = setup9();
  writeGlobal(dir, { '5h': { hard: 10 } });
  assert.equal((await run('hook', { env, stdin: evIn('SessionStart', 's1', { model: fable }), fetchImpl: f })).stdout, '');
  assert.equal((await run('hook', { env, stdin: evIn('PostModelSwitch', 's1', { model: sonnet }), fetchImpl: f })).stdout, '');
});

test('status line text', async () => {
  const { env, f, dir, projectDir } = setup9();
  writeGlobal(dir, { '5h': { ask: 80 } });
  fs.mkdirSync(path.join(projectDir, '.claude'));
  fs.writeFileSync(path.join(projectDir, '.claude', 'credit-guard.json'), '{"limits": {"fable": {"ask": 50}}}');
  const input = { session_id: 's1', model: fable, workspace: { project_dir: projectDir, current_dir: projectDir } };
  let r = await run('statusline', { env, stdin: JSON.stringify(input), fetchImpl: f });
  assert.equal(r.stdout, '5h 12%/80 · wk 34% · fable 20%/50');
  r = await run('statusline', { env, stdin: JSON.stringify({ ...input, model: sonnet }), nowMs: NOW + 1, fetchImpl: f });
  assert.equal(r.stdout, '5h 12%/80 · wk 34%');
  const old = setup();
  r = await run('statusline', { env: old.env, stdin: '{}', fetchImpl: fakeFetch(fixture) });
  assert.equal(r.stdout, '5h 12% · wk 34% · credits $12.50/$40.00');
  writeGlobal(dir, { '5h': { ask: 10 } });
  r = await run('statusline', { env, stdin: JSON.stringify(input), nowMs: NOW + 2, fetchImpl: f });
  assert.ok(r.stdout.startsWith('⏸ PAUSED · 5h 12%/10'), r.stdout);
  writeGlobal(dir, { '5h': { hard: 10 } });
  r = await run('statusline', { env, stdin: JSON.stringify(input), nowMs: NOW + 3, fetchImpl: f });
  assert.ok(r.stdout.startsWith('⛔ STOPPED · 5h 12%/10'), r.stdout);
});

test('status JSON carries models, creditsOn and lines', async () => {
  const { env, f, dir } = setup9();
  writeGlobal(dir, { fable: { ask: 50 } });
  const s = JSON.parse((await run('status', { env, fetchImpl: f })).stdout);
  assert.equal(s.models.fable.pct, 20.4);
  assert.equal(s.creditsOn, false);
  assert.deepEqual(s.lines, [{ key: 'fable', kind: 'ask', value: 50, scope: 'global' }]);
});

// --- 0.4.0: off and on in the hook, the status line and the terminal ---
test('off lets a stopped session through, on stops it again', async () => {
  const { env, f, dir } = setup9();
  await run('hook', { env, stdin: typed('/credit-guard:limit 5h 10 --hard'), fetchImpl: f });
  assert.ok(json(await run('hook', { env, stdin: hookIn('PreToolUse', 's1'), fetchImpl: f })).stopReason);
  const off = json(await run('hook', { env, stdin: typed('/credit-guard:off'), fetchImpl: f }));
  assert.equal(off.decision, 'block');
  assert.match(off.reason, /^Usage guard: off in this session/);
  assert.equal((await run('hook', { env, stdin: hookIn('PreToolUse', 's1'), fetchImpl: f })).stdout, '');
  assert.equal((await run('hook', { env, stdin: hookIn('UserPromptSubmit', 's1'), fetchImpl: f })).stdout, '');
  assert.ok(json(await run('hook', { env, stdin: hookIn('PreToolUse', 's2'), fetchImpl: f })).stopReason); // Review Focus 2
  await run('hook', { env, stdin: typed('/credit-guard:on'), fetchImpl: f });
  assert.ok(json(await run('hook', { env, stdin: hookIn('PreToolUse', 's1'), fetchImpl: f })).stopReason);
  const log = fs.readFileSync(path.join(dir, 'usage-guard.log'), 'utf8');
  assert.match(log, /COMMAND off/);
  assert.match(log, /COMMAND on/);
});

test('off --all covers a session that started later, with one reminder', async () => {
  const { env, f } = setup9();
  await run('hook', { env, stdin: typed('/credit-guard:limit 5h 10 --hard'), fetchImpl: f });
  await run('hook', { env, stdin: typed('/credit-guard:off --all'), fetchImpl: f });
  const first = json(await run('hook', { env, stdin: hookIn('UserPromptSubmit', 's9'), fetchImpl: f }));
  assert.deepEqual(Object.keys(first), ['systemMessage']);
  assert.match(first.systemMessage, /^Usage guard is off everywhere since .*\. \/credit-guard:on --all turns it back on\.$/);
  assert.equal((await run('hook', { env, stdin: hookIn('UserPromptSubmit', 's9'), fetchImpl: f })).stdout, '');
});

test('status line shows the pause', async () => {
  const { env, f } = setup9();
  await run('hook', { env, stdin: typed('/credit-guard:limit 5h 10 --hard'), fetchImpl: f });
  await run('hook', { env, stdin: typed('/credit-guard:off'), fetchImpl: f });
  let r = await run('statusline', { env, stdin: JSON.stringify({ session_id: 's1' }), fetchImpl: f });
  assert.ok(r.stdout.startsWith('guard off · 5h'), r.stdout);
  await run('hook', { env, stdin: typed('/credit-guard:off --all'), fetchImpl: f });
  r = await run('statusline', { env, stdin: JSON.stringify({ session_id: 's2' }), fetchImpl: f });
  assert.ok(r.stdout.startsWith('guard off (all) · 5h'), r.stdout);
});

test('off and on from a terminal', async () => {
  const { env } = setup9();
  const t = (argv, e = env) => main(argv, { env: e, nowMs: NOW, platform: 'linux' });
  assert.equal((await t(['off', 's1'])).exitCode, 0);
  assert.equal((await t(['off'])).exitCode, 1);
  assert.equal((await t(['off', '--all'], { ...env, CLAUDECODE: '1' })).exitCode, 1);
  assert.equal((await t(['on', '--all'])).exitCode, 0);
});

test('continue passes the default 95% stop and says the tripwire still applies', async () => {
  const { env } = setup();
  const f = fakeFetch(at96);
  assert.ok(json(await run('hook', { env, stdin: hookIn('PreToolUse', 's1'), fetchImpl: f })).stopReason);
  const r = json(await run('hook', { env, stdin: typed('/credit-guard:continue'), fetchImpl: f }));
  assert.match(r.reason, /continuing past the default weekly stop \(95%\) in this session until it resets .* The credit tripwire still stops at the first cent spent\./);
  assert.equal((await run('hook', { env, stdin: hookIn('PreToolUse', 's1'), fetchImpl: f })).stdout, '');
});

// --- 0.4.0: every stop names its way out ---
const reasonOf = (r) => { const o = json(r); return o.stopReason || o.reason; };
const asPlugin = (env) => ({ ...env, CLAUDE_PLUGIN_ROOT: path.join(__dirname, '..'), CLAUDE_PLUGIN_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'ug-pdata-')) });

test('way out: an ask stop', async () => {
  const { env, f } = setup9();
  await run('hook', { env, stdin: typed('/credit-guard:limit 5h 10'), fetchImpl: f });
  assert.match(reasonOf(await run('hook', { env, stdin: hookIn('PreToolUse', 's1'), fetchImpl: f })), /run node ".*" continue s1 in a terminal\. To pause the guard, run node ".*" off s1\.$/);
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ug-pdata-'));
  const penv = { ...env, CLAUDE_PLUGIN_ROOT: path.join(__dirname, '..'), CLAUDE_PLUGIN_DATA: data };
  assert.match(reasonOf(await run('hook', { env: penv, stdin: hookIn('PreToolUse', 's1'), fetchImpl: f })), /Type \/credit-guard:continue to use the rest in this session, or \/credit-guard:off to pause the guard\. \(In a terminal: node ".*" continue s1\.\)$/);
});

test('way out: a hard line the user set', async () => {
  const { env, f } = setup9();
  await run('hook', { env, stdin: typed('/credit-guard:limit 5h 10 --hard'), fetchImpl: f });
  assert.match(reasonOf(await run('hook', { env: asPlugin(env), stdin: hookIn('PreToolUse', 's1'), fetchImpl: f })), / To change it, type \/credit-guard:limit 5h off --hard \(or a higher number\)\. Or type \/credit-guard:off\.$/);
});

test('way out: the credit tripwire, and a typed ack clears it without a model call', async () => {
  const { env } = setup();
  let used = 1250;
  const f = fakeFetch(() => { const b = fixture(); b.extra_usage.used_credits = used; return b; });
  await run('hook', { env, stdin: hookIn('PreToolUse'), fetchImpl: f });
  used = 1268;
  const stop = reasonOf(await run('hook', { env: asPlugin(env), stdin: hookIn('UserPromptSubmit'), nowMs: NOW + 31e3, fetchImpl: f }));
  assert.match(stop, /Work stopped\. Check your spend, then type \/credit-guard:ack \(in a terminal: node ".*" ack\)\. Or type \/credit-guard:off\.$/);
  const ackOut = json(await run('hook', { env, stdin: typed('/credit-guard:ack'), nowMs: NOW + 32e3, fetchImpl: f }));
  assert.equal(ackOut.decision, 'block');
  assert.match(ackOut.reason, /tripwire cleared/);
  assert.equal((await run('hook', { env, stdin: hookIn('UserPromptSubmit'), nowMs: NOW + 33e3, fetchImpl: f })).stdout, '');
});

test('way out: a credit budget', async () => {
  const { env, dir } = setup();
  withCap(dir, 10);
  assert.match(reasonOf(await run('hook', { env: asPlugin(env), stdin: hookIn('PreToolUse'), fetchImpl: fakeFetch(fixture) })), / To raise it, type \/credit-guard:limit credits <dollars>\. Or type \/credit-guard:off\.$/);
});

test('way out: usage that cannot be confirmed', async () => {
  const { env } = setup();
  let fail = false;
  const f = fakeFetch(() => { if (fail) return 500; const b = fixture(); b.seven_day.utilization_precise = 90; return b; });
  await run('hook', { env, stdin: hookIn('PreToolUse'), fetchImpl: f });
  fail = true;
  const r = reasonOf(await run('hook', { env: asPlugin(env), stdin: hookIn('PreToolUse'), nowMs: NOW + 400e3, fetchImpl: f }));
  assert.match(r, /can't confirm weekly usage.* It clears when usage can be read again\. To pause the guard, type \/credit-guard:off\.$/);
});

// --- 0.4.0: version awareness ---
const PKG = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version;

test('an older hook says to reload, and does not lower newestVersion', async () => {
  const { env, f, dir } = setup9();
  await run('hook', { env, stdin: typed('/credit-guard:limit 5h 10'), fetchImpl: f });
  const sf = path.join(dir, 'state.json');
  fs.writeFileSync(sf, JSON.stringify({ ...JSON.parse(fs.readFileSync(sf, 'utf8')), newestVersion: '9.9.9' }));
  const r = reasonOf(await run('hook', { env, stdin: hookIn('PreToolUse', 's1'), fetchImpl: f }));
  assert.ok(r.endsWith(` This session runs credit-guard ${PKG}, but 9.9.9 is installed: type /reload-plugins first.`), r);
  assert.equal(JSON.parse(fs.readFileSync(sf, 'utf8')).newestVersion, '9.9.9');
});

test('a hook records its version when it is newer', async () => {
  const { env, dir } = setup();
  await run('hook', { env, stdin: hookIn('PreToolUse', 's1'), fetchImpl: fakeFetch(fixture) });
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')).newestVersion, PKG);
});

// --- 0.4.0 final review fixes ---
test('review C1: continue past an ask line and then the default stop on one meter does not loop', async () => {
  const { env, dir } = setup();
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ endpoint_ttl_s: 30, limits: { week: { ask: 90 } } }));
  let pct = 91;
  const f = fakeFetch(() => { const b = fixture(); b.seven_day.utilization_precise = pct; return b; });
  assert.ok(json(await run('hook', { env, stdin: hookIn('UserPromptSubmit', 's1'), fetchImpl: f })).reason);
  await run('hook', { env, stdin: typed('/credit-guard:continue'), fetchImpl: f });
  // Not stopped: only told, once, that the next stop is near.
  assert.deepEqual(json(await run('hook', { env, stdin: hookIn('UserPromptSubmit', 's1'), fetchImpl: f })), { systemMessage: 'Usage guard: weekly limit at 91.0%, near the 95% stop.' });
  pct = 96;
  const t = NOW + 31e3;
  assert.match(json(await run('hook', { env, stdin: hookIn('UserPromptSubmit', 's1'), nowMs: t, fetchImpl: f })).reason, /stop at 95%/);
  await run('hook', { env, stdin: typed('/credit-guard:continue'), nowMs: t, fetchImpl: f });
  assert.equal((await run('hook', { env, stdin: hookIn('UserPromptSubmit', 's1'), nowMs: t, fetchImpl: f })).stdout, '');
  assert.equal((await run('hook', { env, stdin: hookIn('PreToolUse', 's1'), nowMs: t + 1, fetchImpl: f })).stdout, '');
});

test('review I1: a typed continue at a stop it cannot pass names the way out', async () => {
  const { env } = setup();
  let used = 1250;
  const f = fakeFetch(() => { const b = fixture(); b.extra_usage.used_credits = used; return b; });
  await run('hook', { env, stdin: hookIn('PreToolUse'), fetchImpl: f });
  used = 1268;
  await run('hook', { env, stdin: hookIn('PreToolUse'), nowMs: NOW + 31e3, fetchImpl: f });
  const r = json(await run('hook', { env, stdin: typed('/credit-guard:continue'), nowMs: NOW + 32e3, fetchImpl: f })).reason;
  assert.match(r, /continue doesn't apply/);
  assert.match(r, /credit-guard\.js" ack|usage-guard\.js" ack/);
  assert.match(r, / off /);
});

test('review I2: on --all also ends every session pause', async () => {
  const { env, f } = setup9();
  await run('hook', { env, stdin: typed('/credit-guard:limit 5h 10 --hard'), fetchImpl: f });
  await run('hook', { env, stdin: typed('/credit-guard:off', 's1'), fetchImpl: f });
  assert.match(json(await run('hook', { env, stdin: typed('/credit-guard:on --all', 's1'), fetchImpl: f })).reason, /on everywhere/);
  assert.ok(json(await run('hook', { env, stdin: hookIn('PreToolUse', 's1'), fetchImpl: f })).stopReason);
});

test('review I3: the change-it hint names the line\'s scope', async () => {
  const { env, f, projectDir } = setup9();
  const ev = (sid) => JSON.stringify({ hook_event_name: 'PreToolUse', session_id: sid, cwd: projectDir });
  await run('hook', { env, stdin: typed('/credit-guard:limit 5h 10 --hard --project', 's1', projectDir), fetchImpl: f });
  assert.match(reasonOf(await run('hook', { env, stdin: ev('s1'), fetchImpl: f })), /limit 5h off --hard --project /);
  const { env: env2, f: f2 } = setup9();
  await run('hook', { env: env2, stdin: typed('/credit-guard:limit 5h 10 --hard --session'), fetchImpl: f2 });
  assert.match(reasonOf(await run('hook', { env: env2, stdin: hookIn('PreToolUse', 's1'), fetchImpl: f2 })), /limit 5h off --hard --session/);
  const { env: env3, f: f3 } = setup9();
  const r = reasonOf(await run('hook', { env: { ...env3, USAGE_GUARD_LIMIT: '5h 10 --hard' }, stdin: hookIn('PreToolUse', 's1'), fetchImpl: f3 }));
  assert.match(r, /set at launch \(USAGE_GUARD_LIMIT\)/);
  assert.doesNotMatch(r, /limit 5h off --hard/);
});

test('review I4: without the plugin, the way out names terminal commands', async () => {
  const { env, f } = setup9();
  await run('hook', { env, stdin: typed('/credit-guard:limit 5h 10 --hard'), fetchImpl: f });
  const r = reasonOf(await run('hook', { env, stdin: hookIn('PreToolUse', 's1'), fetchImpl: f }));
  assert.match(r, /usage-guard\.js" limit 5h off --hard/);
  assert.match(r, /usage-guard\.js" off s1/);
  assert.doesNotMatch(r, /\/credit-guard:/);
});

test('a bare typed limit (picked from autocomplete) shows the limits and how to change one', async () => {
  const { env, f } = setup9();
  await run('hook', { env, stdin: typed('/credit-guard:limit week 90'), fetchImpl: f });
  const out = json(await run('hook', { env, stdin: typed('/credit-guard:limit'), fetchImpl: f }));
  assert.equal(out.decision, 'block');
  assert.match(out.reason, /weekly .*ask at 90% \(everywhere\)/);
  assert.match(out.reason, /\/credit-guard:limit <5h\|week\|/);
  assert.match(out.reason, /Example: \/credit-guard:limit week 95/);
  assert.doesNotMatch(out.reason, /say which limit/);
});

test('a bad typed limit gives an example you can type', async () => {
  const { env, f } = setup9();
  const out = json(await run('hook', { env, stdin: typed('/credit-guard:limit week'), fetchImpl: f }));
  assert.match(out.reason, /Example: \/credit-guard:limit week 80/);
});

test('the guard\'s other commands are answered while stopped, not swallowed by the stop', async () => {
  const { env: e0, f } = setup9();
  const env = asPlugin(e0);
  await run('hook', { env, stdin: typed('/credit-guard:limit 5h 10'), fetchImpl: f });
  for (const line of ['/credit-guard:setup', '/credit-guard:status', '/credit-guard:statusline off']) {
    const out = json(await run('hook', { env, stdin: typed(line), fetchImpl: f }));
    assert.equal(out.decision, 'block', line);
    assert.match(out.reason, /5-hour .*ask at 10%/, line); // the limits, not just the stop
    assert.match(out.reason, /\/credit-guard:continue/, line);
    assert.match(out.reason, /\/credit-guard:limit 5h/, line);
  }
});

test('the guard\'s other commands go to their skill when not stopped', async () => {
  const { env, f } = setup9();
  assert.ok(allowed(await run('hook', { env, stdin: typed('/credit-guard:setup'), fetchImpl: f })));
});

test('every skill typed while stopped gets an answer with a way out, never only the stop', async () => {
  const skills = fs.readdirSync(path.join(__dirname, '..', 'skills'));
  assert.ok(skills.length >= 9);
  for (const name of skills) {
    const { env: e0, f } = setup9();
    const env = asPlugin(e0);
    await run('hook', { env, stdin: typed('/credit-guard:limit 5h 10'), fetchImpl: f });
    assert.ok(json(await run('hook', { env, stdin: hookIn('PreToolUse', 's1'), fetchImpl: f })).stopReason, 'stopped first');
    const r = await run('hook', { env, stdin: typed(`/credit-guard:${name}`), fetchImpl: f });
    const out = json(r);
    assert.equal(out.decision, 'block', name); // answered by the hook, never sent to Claude
    // Either the command did its job, or the reply shows the limits and how to change them.
    const answered = !/Work stopped\./.test(out.reason) || (/\/credit-guard:limit </.test(out.reason) && /\/credit-guard:(continue|off)/.test(out.reason));
    assert.ok(answered, `${name}: ${out.reason}`);
  }
});

test('a typed command reply says it was answered, not stopped, and drops the prompt echo', async () => {
  const { env, f } = setup9();
  const out = json(await run('hook', { env, stdin: typed('/credit-guard:limit 5h 80'), fetchImpl: f }));
  assert.equal(out.decision, 'block'); // the only way to keep it from Claude
  assert.equal(out.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
  assert.equal(out.hookSpecificOutput.suppressOriginalPrompt, true);
  assert.match(out.reason, /^Usage guard: 5-hour limit set/);
  assert.match(out.reason, /isn't a stop/);
});

test('a real stop keeps the prompt echo, so it can be sent again', async () => {
  const { env } = setup();
  const out = json(await run('hook', { env, stdin: hookIn('UserPromptSubmit'), fetchImpl: fakeFetch(at96) }));
  assert.ok(!out.hookSpecificOutput || out.hookSpecificOutput.suppressOriginalPrompt !== true);
  assert.doesNotMatch(out.reason, /isn't a stop/);
});

test('"hard" without dashes works like --hard', async () => {
  const { env, f } = setup9();
  const out = json(await run('hook', { env, stdin: typed('/credit-guard:limit 5h 10 hard'), fetchImpl: f }));
  assert.match(out.reason, /hard stop at 10%/);
});

// --- 0.5.0: headroom-paced refresh ---
// The reset times are the fixtures' own: both sources describe the same windows.
const slIn = (pct, extra = {}, r5 = '2026-12-02T07:00:00Z') => JSON.stringify({ ...extra, rate_limits: {
  five_hour: { used_percentage: pct, resets_at: Date.parse(r5) / 1000 },
  seven_day: { used_percentage: Math.max(pct, 34), resets_at: Date.parse('2026-12-07T09:00:00Z') / 1000 } } });
const defaultSetup = () => { const s = setup(); fs.writeFileSync(path.join(s.dir, 'config.json'), '{}'); return s; };
const readLog = (dir) => { try { return fs.readFileSync(path.join(dir, 'usage-guard.log'), 'utf8'); } catch { return ''; } };

test('0.5.0: far from limits the endpoint is called every 15 minutes', async () => {
  const { env } = defaultSetup();
  const f = fakeFetch(fixture);
  const counts = [];
  for (const t of [0, 61e3, 600e3, 901e3]) {
    await run('statusline', { env, stdin: slIn(30), nowMs: NOW + t, fetchImpl: f });
    counts.push(f.calls);
  }
  assert.deepEqual(counts, [1, 1, 1, 2]);
});

test('0.5.0: a 429 when far retries on the backoff, not after 15 minutes', async () => {
  const { env } = defaultSetup();
  const f = fakeFetch(() => (f.calls === 2 ? 429 : fixture()));
  await run('statusline', { env, stdin: slIn(30), fetchImpl: f });
  await run('statusline', { env, stdin: slIn(30), nowMs: NOW + 901e3, fetchImpl: f });
  assert.equal(f.calls, 2);
  await run('statusline', { env, stdin: slIn(30), nowMs: NOW + 962e3, fetchImpl: f });
  assert.equal(f.calls, 3);
});

test('0.5.0: a success lowers the backoff by one', async () => {
  const { env, dir } = defaultSetup();
  const f = fakeFetch(() => (f.calls <= 3 ? 429 : fixture()));
  for (const t of [0, 61e3, 182e3, 423e3]) await run('hook', { env, stdin: hookIn('PreToolUse'), nowMs: NOW + t, fetchImpl: f });
  assert.equal(f.calls, 4);
  const st = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
  assert.equal(st.backoffCount, 2);
  assert.equal(st.failStreak, 0);
  assert.match(readLog(dir), /refresh ok after 3 failures/);
});

test('0.5.0: the log names Retry-After', async () => {
  const { env, dir } = defaultSetup();
  const f = async () => ({ status: 429, headers: { get: (h) => (h.toLowerCase() === 'retry-after' ? '120' : null) }, text: async () => '' });
  await run('hook', { env, stdin: hookIn('PreToolUse'), fetchImpl: f });
  assert.match(readLog(dir), /refresh failed: http-429 \(retry-after 120s\)/);
});

async function projectLineCalls(withLine) {
  const { env, projectDir } = setup9();
  fs.writeFileSync(path.join(env.USAGE_GUARD_DIR, 'config.json'), '{}');
  if (withLine) {
    fs.mkdirSync(path.join(projectDir, '.claude'));
    fs.writeFileSync(path.join(projectDir, '.claude', 'credit-guard.json'), '{"limits": {"fable": {"ask": 25}}}');
  }
  const f = fakeFetch(limitsBody);
  const sl = slIn(20, { session_id: 's1', model: fable, workspace: { project_dir: projectDir } }, '2026-12-03T07:00:00Z');
  await run('statusline', { env, stdin: sl, fetchImpl: f });
  await run('statusline', { env, stdin: sl, nowMs: NOW + 30e3, fetchImpl: f });
  await run('hook', { env, stdin: evIn('PreToolUse', 's1', { cwd: projectDir }), nowMs: NOW + 61e3, fetchImpl: f });
  const hookCalls = f.calls;
  await run('statusline', { env, stdin: sl, nowMs: NOW + 122e3, fetchImpl: f });
  return [hookCalls, f.calls];
}

test('0.5.0: a project model line shortens the interval in the hook and the status line', async () => {
  assert.deepEqual(await projectLineCalls(true), [2, 3]);
  assert.deepEqual(await projectLineCalls(false), [1, 1]);
});

// --- 0.5.0: the credit figure's age ---
test('0.5.0: ageText', () => {
  const { ageText } = require('../lib/format');
  assert.equal(ageText(30e3), '1m ago');
  assert.equal(ageText(720e3), '12m ago');
  assert.equal(ageText(7300e3), '2h ago');
});

test('0.5.0: credits ? only when never read', async () => {
  const { env } = setup();
  const r = await run('statusline', { env, stdin: '{}', fetchImpl: fakeFetch(() => 429) });
  assert.ok(r.stdout.endsWith('credits ? (stale: http-429)'), r.stdout);
});

test('0.5.0: cap mode shows the age', async () => {
  const { env, dir } = setup();
  withCap(dir, 35);
  let fail = false;
  const f = fakeFetch(() => (fail ? 429 : fixture()));
  await run('statusline', { env, stdin: '{}', fetchImpl: f });
  fail = true;
  const r = await run('statusline', { env, stdin: '{}', nowMs: NOW + 400e3, fetchImpl: f });
  assert.ok(r.stdout.endsWith('credits $12.50/$35.00 cap (6m ago)'), r.stdout);
});

test('final: the backoff count stops growing once the wait reaches 5 minutes', async () => {
  const { env, dir } = defaultSetup();
  const f = fakeFetch(() => 429);
  for (let i = 0; i < 8; i++) await run('hook', { env, stdin: hookIn('PreToolUse'), nowMs: NOW + i * 301e3, fetchImpl: f });
  assert.equal(f.calls, 8);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')).backoffCount, 4);
});
