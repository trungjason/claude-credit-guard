'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseTyped, parseLimitCommand, runLimit, runLimits, runContinue, continueCommand } = require('../lib/commands');
const { loadConfig, paths } = require('../lib/config');
const { defaultState, readState: readStateFile, writeState } = require('../lib/state');
const { parseEndpoint } = require('../lib/sources');
const { applyReading } = require('../lib/decide');
const { recordStop } = require('../lib/session');

const NOW = Date.parse('2026-12-02T03:00:00Z');
const R = Date.parse('2026-12-03T07:00:00Z');
const fmt = () => 'T';
const limitsBody = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'endpoint-limits-sample.json'), 'utf8'));

let dataDir, projectDir, ctx;
const p = () => paths({ USAGE_GUARD_DIR: dataDir });
const readState = () => readStateFile(p().state);
const save = (s) => writeState(p().state, s);
const readJson = (...parts) => JSON.parse(fs.readFileSync(path.join(...parts), 'utf8'));
function lock(mutate) { const next = mutate(readState()); save(next); return next; }
function reload(c) { return { ...c, cfg: loadConfig(dataDir), state: readState() }; }

test.beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-cmd-data-'));
  projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-cmd-proj-'));
  fs.writeFileSync(path.join(dataDir, 'config.json'), '{}');
  save(applyReading(defaultState(), parseEndpoint(limitsBody(), NOW), 'endpoint'));
  ctx = { cfg: loadConfig(dataDir), p: p(), env: {}, now: NOW, fmt, state: readState(), sessionId: 's1', projectDir, model: null, lock, where: 'hook' };
});

test('parseTyped', () => {
  assert.deepEqual(parseTyped('/credit-guard:limit 5h 80'), { cmd: 'limit', words: ['5h', '80'] });
  assert.deepEqual(parseTyped('  /credit-guard:limit   FABLE   50%  --project '), { cmd: 'limit', words: ['FABLE', '50%', '--project'] });
  assert.deepEqual(parseTyped('/credit-guard:limits'), { cmd: 'limits', words: [] });
  assert.deepEqual(parseTyped('/credit-guard:continue'), { cmd: 'continue', words: [] });
  for (const no of ['/credit-guard:limitless', '/credit-guard:status', 'please /credit-guard:limit 5h 80', '/other:limit 5h 80', '', null]) assert.equal(parseTyped(no), null);
});

test('parseLimitCommand scopes', () => {
  assert.equal(parseLimitCommand(['5h', '80']).scope, 'global');
  assert.equal(parseLimitCommand(['--project', 'fable', '50']).scope, 'project');
  assert.deepEqual(parseLimitCommand(['5h', '+25', '--session', 'abc']), { meter: '5h', slot: 'budget', value: 25, scope: 'session', sessionId: 'abc' });
  assert.deepEqual(parseLimitCommand(['--session', '5h', '80']), { meter: '5h', slot: 'ask', value: 80, scope: 'session' });
  for (const bad of [['5h', '80', '--project', '--session'], ['5h', '+25'], ['credits', '35', '--project'], ['5h', '80', '--everywhere']]) {
    const r = parseLimitCommand(bad);
    assert.equal(typeof r.error, 'string', bad.join(' '));
    assert.match(r.error, /^Usage guard: .*Example: /, bad.join(' '));
  }
});

test('limit writes each scope to its own store', () => {
  runLimit(ctx, parseLimitCommand(['5h', '80']));
  runLimit(ctx, parseLimitCommand(['fable', '50', '--project']));
  runLimit(ctx, parseLimitCommand(['week', '70', '--hard', '--session']));
  assert.deepEqual(readJson(dataDir, 'config.json').limits, { '5h': { ask: 80 } });
  assert.deepEqual(readJson(projectDir, '.claude', 'credit-guard.json').limits, { fable: { ask: 50 } });
  assert.deepEqual(readState().sessions.s1.limits, { week: { hard: 70 } });
});

test('limit replies name the meter, the number and the scope', () => {
  assert.match(runLimit(ctx, parseLimitCommand(['5h', '80'])).text, /^Usage guard: 5-hour limit set: ask at 80% \(everywhere\)\./);
  assert.match(runLimit(ctx, parseLimitCommand(['week', '90', '--hard', '--project'])).text, /^Usage guard: weekly limit set: hard stop at 90% \(this project\)\./);
  assert.match(runLimit(ctx, parseLimitCommand(['5h', '+25', '--session'])).text, /^Usage guard: 5-hour budget set: 25 points from now \(this session\)\./);
  assert.match(runLimit(ctx, parseLimitCommand(['credits', '35'])).text, /^Usage guard: credit budget set to \$35\.00 a month\./);
  assert.match(runLimit(ctx, parseLimitCommand(['credits', 'off'])).text, /credit protection is off/);
  assert.equal(readJson(dataDir, 'config.json').limits.credits.hard, 'off');
});

test('a limit below current usage is set and says what happens next (Review Focus 4)', () => {
  const r = runLimit(ctx, parseLimitCommand(['5h', '10']));
  assert.equal(r.exitCode, 0);
  assert.match(r.text, /already at 12\.3%.*next prompt will stop and ask/);
  assert.equal(readJson(dataDir, 'config.json').limits['5h'].ask, 10);
  assert.match(runLimit(ctx, parseLimitCommand(['5h', '10', '--hard'])).text, /already at 12\.3%.*next prompt will stop\./);
});

test('untidy or wrong input gets one line with an example (Review Focus 2)', () => {
  for (const words of [['5h'], ['5h', 'abc'], ['5h', '80', '--loud'], ['80'], []]) {
    const pr = parseLimitCommand(words);
    const r = pr.error ? { text: pr.error } : runLimit(ctx, pr);
    assert.match(r.text, /^Usage guard: .*Example: /, words.join(' '));
    assert.equal(r.text.includes('\n'), false);
  }
  assert.equal(runLimit(ctx, parseLimitCommand(['5h'])).exitCode, 1);
});

test('a model the account does not report is refused with the list', () => {
  const r = runLimit(ctx, parseLimitCommand(['opus', '50']));
  assert.equal(r.exitCode, 1);
  assert.match(r.text, /no "opus" limit\. Available: 5h, week, fable/);
});

test('with no usage reading, a model limit is set and the reply says it was not checked', () => {
  save(defaultState());
  const r = runLimit(reload(ctx), parseLimitCommand(['opus', '50']));
  assert.equal(r.exitCode, 0);
  assert.match(r.text, /couldn't check/);
});

test('turning a default off stores off; off elsewhere deletes', () => {
  runLimit(ctx, parseLimitCommand(['5h', 'off', '--hard']));
  assert.equal(readJson(dataDir, 'config.json').limits['5h'].hard, 'off');
  runLimit(ctx, parseLimitCommand(['5h', '80'])); runLimit(ctx, parseLimitCommand(['5h', 'off']));
  assert.equal(readJson(dataDir, 'config.json').limits['5h'].ask, undefined);
  runLimit(ctx, parseLimitCommand(['fable', '50', '--project']));
  runLimit(ctx, parseLimitCommand(['fable', 'off', '--project']));
  assert.deepEqual(readJson(projectDir, '.claude', 'credit-guard.json').limits, {});
});

test('--project without a project folder, --session without an id', () => {
  assert.equal(runLimit({ ...ctx, projectDir: null }, parseLimitCommand(['5h', '80', '--project'])).exitCode, 1);
  const r = runLimit({ ...ctx, sessionId: null }, parseLimitCommand(['5h', '80', '--session']));
  assert.equal(r.exitCode, 1);
  assert.match(r.text, /--session <session-id>/);
});

test('limits lists every meter with its lines and where they come from', () => {
  runLimit(ctx, parseLimitCommand(['5h', '80'])); runLimit(ctx, parseLimitCommand(['fable', '50', '--project']));
  const t = runLimits(reload(ctx)).text;
  assert.match(t, /5-hour\s+12%.*ask at 80% \(everywhere\)/);
  assert.match(t, /Fable\s+20%.*ask at 50% \(this project\)/);
  assert.equal(/credits/i.test(t), false); // credits are off on this account
});

test('limits shows launch lines and the credits row when credits may be spent', () => {
  const s = readState(); s.creditsOn = true; save(s);
  const t = runLimits({ ...reload(ctx), env: { USAGE_GUARD_LIMIT: 'week 60' } }).text;
  assert.match(t, /ask at 60% \(set at launch\)/);
  assert.match(t, /resume without USAGE_GUARD_LIMIT/);
  assert.match(t, /stop at 95% \(built-in, continue works\)/);
  assert.match(t, /credits/i);
});

test('limits shows file problems', () => {
  fs.mkdirSync(path.join(projectDir, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(projectDir, '.claude', 'credit-guard.json'), '{');
  assert.match(runLimits(reload(ctx)).text, /credit-guard\.json/);
});

test('continue passes the recorded stop, once', () => {
  save(recordStop(readState(), 's1', { reached: [{ key: 'five_hour', value: 10, resetsAt: R }], budgets: [] }, NOW));
  assert.match(runContinue(reload(ctx), { sessionId: 's1' }).text, /^Usage guard: continuing past the 5-hour limit \(10%\) in this session until /);
  assert.deepEqual(readState().sessions.s1.passes.five_hour, { upTo: 10, budget: false, resetsAt: R });
  const again = runContinue(reload(ctx), { sessionId: 's1' });
  assert.match(again.text, /nothing to continue/);
  assert.equal(again.exitCode, 0);
});

test('continue on a hard stop says continue does not apply', () => {
  const r = runContinue({ ...ctx, decision: { verdict: 'block', stop: 'hard', message: 'x' } }, { sessionId: 's1' });
  assert.match(r.text, /hard stop/);
});

test('continue from a terminal inside Claude Code is refused', () => {
  const r = runContinue({ ...ctx, where: 'terminal', env: { ...ctx.env, CLAUDECODE: '1' } }, { sessionId: 's1' });
  assert.equal(r.exitCode, 1);
  assert.equal(readState().sessions.s1, undefined);
});

test('continue without a session id or --all is an error', () => {
  assert.equal(runContinue({ ...ctx, where: 'terminal', sessionId: null }, {}).exitCode, 1);
});

test('continue --all covers every stopped session and no other', () => {
  let s = readState();
  s = recordStop(s, 's1', { reached: [{ key: 'five_hour', value: 10, resetsAt: R }], budgets: [] }, NOW);
  s = recordStop(s, 's2', { reached: [], budgets: [{ key: 'seven_day', resetsAt: R }] }, NOW);
  s.sessions.s3 = { lastSeenAt: NOW };
  save(s);
  const r = runContinue({ ...reload(ctx), where: 'terminal' }, { all: true });
  assert.equal(r.exitCode, 0);
  assert.match(r.text, /2 sessions/);
  const after = readState();
  assert.ok(after.sessions.s1.passes.five_hour);
  assert.ok(after.sessions.s2.passes.seven_day);
  assert.equal(after.sessions.s3.passes, undefined);
});

test('continueCommand ends with continue and the id', () => {
  assert.match(continueCommand({}, 'abc'), /usage-guard\.js" continue abc$/);
});

test('runLimits says when credits are not known yet, and that the defaults apply until then', () => {
  const s = readState(); s.creditsOn = null; save(s);
  const t = runLimits(reload(ctx)).text;
  assert.match(t, /stop at 95% \(built-in, continue works\)/);
  assert.match(t, /credits\s+not known yet/);
  assert.match(t, /until the usage address answers/);
  const off = readState(); off.creditsOn = false; save(off);
  assert.doesNotMatch(runLimits(reload(ctx)).text, /not known yet/);
  const on = readState(); on.creditsOn = true; save(on);
  assert.doesNotMatch(runLimits(reload(ctx)).text, /not known yet/);
});

// --- 0.4.0: off and on ---
const { runOff, runOn } = require('../lib/commands');
const { pausedFor } = require('../lib/session');

test('parseTyped knows off, on and ack', () => {
  assert.deepEqual(parseTyped('/credit-guard:off'), { cmd: 'off', words: [] });
  assert.deepEqual(parseTyped('/credit-guard:on --all'), { cmd: 'on', words: ['--all'] });
  assert.deepEqual(parseTyped('/credit-guard:ack'), { cmd: 'ack', words: [] });
  for (const no of ['/credit-guard:offline', '/credit-guard:onboard', 'please /credit-guard:off', '<task-notification>/credit-guard:off']) assert.equal(parseTyped(no), null);
});

test('off pauses this session only', () => {
  save({ ...readState(), creditsOn: true });
  const r = runOff(reload(ctx), { sessionId: 's1' });
  assert.equal(r.exitCode, 0);
  assert.equal(r.text, 'Usage guard: off in this session until you type /credit-guard:on. Credit protection is off too.');
  assert.equal(pausedFor(readState(), 's1').scope, 'session');
  assert.equal(pausedFor(readState(), 's2'), null);
});

test('off says nothing about credits when the account has them off', () => {
  save({ ...readState(), creditsOn: false });
  assert.equal(runOff(reload(ctx), { sessionId: 's1' }).text, 'Usage guard: off in this session until you type /credit-guard:on.');
});

test('off --all pauses everywhere', () => {
  const r = runOff(reload(ctx), { sessionId: 's1', all: true });
  assert.equal(r.text, 'Usage guard: off everywhere until /credit-guard:on --all.');
  assert.equal(pausedFor(readState(), 'any').scope, 'all');
});

test('on clears the session pause', () => {
  runOff(reload(ctx), { sessionId: 's1' });
  const r = runOn(reload(ctx), { sessionId: 's1' });
  assert.equal(r.text, 'Usage guard: on in this session.');
  assert.equal(pausedFor(readState(), 's1'), null);
});

test('on while off everywhere points to --all', () => {
  runOff(reload(ctx), { sessionId: 's1', all: true });
  const r = runOn(reload(ctx), { sessionId: 's1' });
  assert.equal(r.exitCode, 1);
  assert.equal(r.text, 'Usage guard: the guard is off everywhere; type /credit-guard:on --all.');
  assert.equal(runOn(reload(ctx), { sessionId: 's1', all: true }).text, 'Usage guard: on everywhere.');
  assert.equal(pausedFor(readState(), 's1'), null);
});

test('off twice and on with nothing paused are harmless (Review Focus 4)', () => {
  runOff(reload(ctx), { sessionId: 's1' });
  const before = readState().sessions.s1.paused;
  const r = runOff(reload(ctx), { sessionId: 's1' });
  assert.equal(r.exitCode, 0);
  assert.deepEqual(readState().sessions.s1.paused, before);
  const on = runOn(reload(ctx), { sessionId: 's2', all: true });
  assert.equal(on.exitCode, 0);
  assert.equal(pausedFor(readState(), 's2'), null);
});

test('off with extra words is an error (Review Focus 1)', () => {
  const r = runOff(reload(ctx), { sessionId: 's1', words: ['now'] });
  assert.equal(r.exitCode, 1);
  assert.match(r.text, /Example: \/credit-guard:off 30m/);
  assert.equal(pausedFor(readState(), 's1'), null);
});

test('off from a terminal inside Claude Code is refused; on is not', () => {
  const c = { ...reload(ctx), where: 'terminal', env: { CLAUDECODE: '1' } };
  const r = runOff(c, { sessionId: 's1' });
  assert.equal(r.exitCode, 1);
  assert.match(r.text, /must come from you/);
  assert.equal(pausedFor(readState(), 's1'), null);
  assert.equal(runOff(c, { all: true }).exitCode, 1);
  assert.equal(runOn(c, { sessionId: 's1' }).exitCode, 0);
});

test('off from a terminal without an id or --all is an error', () => {
  const r = runOff({ ...reload(ctx), where: 'terminal', sessionId: null }, {});
  assert.equal(r.exitCode, 1);
  assert.match(r.text, /Example: off <session-id>/);
});
