'use strict';
// 0.7.0: cases an independent review found after the first version.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { box, usage, stopped, T0, MIN, HOUR, RESET_5H, RESET_WEEK } = require('./helpers/box');
const { shownPct } = require('../lib/format');

const halts = (r) => stopped(r) || !!(r && r.decision === 'block');
const PROMISE = /the next prompt will stop/i;
const withFable = (body, percent) => ({ ...body, limits: [{ kind: 'weekly_scoped', percent, resets_at: new Date(RESET_WEEK).toISOString(), scope: { model: { display_name: 'Fable' } } }] });
const withCredits = (body, used, cap = 4000) => ({ ...body, extra_usage: { is_enabled: true, used_credits: used, monthly_limit: cap } });

async function start(body, model = 'claude-opus-5-6') {
  const b = box();
  b.body = body;
  let now = T0;
  const tick = (ms = 1000) => { now += ms; return now; };
  if (model) await b.hook({ hook_event_name: 'SessionStart', model }, now);
  await b.hook({}, now);
  return {
    b, tick,
    tell: async (line, { env, ...ev } = {}) => (await b.hook({ hook_event_name: 'UserPromptSubmit', prompt: `/credit-guard:${line}`, ...ev }, tick(), env)).reason,
    ask: async ({ env, ...ev } = {}) => b.hook({ hook_event_name: 'UserPromptSubmit', prompt: 'hi', ...ev }, tick(), env),
  };
}

test('a percentage written by hand for credits is refused and the built-in stops stay', async () => {
  const s = await start(withCredits(usage(96, 10), 0));
  s.b.config({ limits: { credits: '95%' } });
  assert.ok(halts(await s.ask()));
  assert.match(await s.tell('limits'), /credits\.hard|credits: /);
  s.b.config({ limits: { '5h': '$40' } });
  assert.match(await s.tell('limits'), /Problems:\n.*5h/);
});

test('the one-by-one lines keep where the limits were meant for', async () => {
  const s = await start(usage(10, 10));
  for (const where of ['--project', '--session']) {
    assert.match(await s.tell(`limit 5h 80 week 90 ${where}`), new RegExp(`\\n/credit-guard:limit 5h 80 ${where}\\n/credit-guard:limit week 90 ${where}(\\n|$)`));
  }
});

test('a number first is swapped only with a meter, not with any word', async () => {
  const s = await start(usage(50, 10));
  for (const words of ['80 percent', '80 hard', '80 off']) assert.match(await s.tell(`limit ${words}`), /"80" is not a meter/, words);
  const r = await s.ask({ env: { USAGE_GUARD_LIMIT: '40 percent' } });
  assert.match(JSON.stringify(r), /ignoring/);
});

test('a figure that is only old is not called unreadable', async () => {
  const s = await start(withFable(usage(10, 10), 50), 'claude-fable-5-2');
  const at = (ms) => ms / 1000;
  await s.b.run(['statusline'], {
    now: s.tick(10 * MIN),
    stdin: { session_id: 's1', model: { id: 'claude-fable-5-2', display_name: 'Fable' }, workspace: { project_dir: s.b.project }, rate_limits: { five_hour: { used_percentage: 10, resets_at: at(RESET_5H) }, seven_day: { used_percentage: 10, resets_at: at(RESET_WEEK) } } },
  });
  assert.doesNotMatch(await s.tell('limit fable 55'), /can't be read/);
});

test('a credit stop is promised only when the next prompt stops', async () => {
  const s = await start(withCredits(usage(10, 10), 2600));
  s.b.status = 500;
  s.tick(40 * MIN);
  const reply = await s.tell('limit credits 10');
  assert.match(reply, /\$26\.00/);
  assert.equal(PROMISE.test(reply), halts(await s.ask()), reply);
});

test('a model known only from the transcript counts for the reply', async () => {
  const s = await start(withFable(usage(10, 10), 50), null);
  const transcript_path = path.join(s.b.dir, 't.jsonl');
  fs.writeFileSync(transcript_path, `${JSON.stringify({ type: 'assistant', message: { model: 'claude-fable-5-2' } })}\n`);
  assert.match(await s.tell('limit fable 30', { transcript_path }), PROMISE);
  assert.ok(halts(await s.ask({ transcript_path })));
});

test('a stop already passed with continue is not said to come first', async () => {
  const s = await start(withCredits(usage(96, 10), 0));
  assert.ok(halts(await s.ask()));
  await s.tell('continue');
  assert.doesNotMatch(await s.tell('limit 5h 99 --project'), /comes first|off --hard/);
});

test('the typo hint is always shown for a very low limit', async () => {
  const s = await start(usage(50, 10));
  await s.tell('limit 5h 90');
  const reply = await s.tell('limit 5h 8 --hard');
  assert.match(reply, PROMISE);
  assert.match(reply, /8% is very low\. If you meant 80/);
});

test('limits says what stops work now, whatever the reason', async () => {
  const old = await start(usage(50, 10));
  await old.tell('limit 5h 40');
  old.b.status = 500;
  old.tick(HOUR);
  assert.match(await old.tell('limits'), /ask at 40% \(everywhere\): stopping now/);

  const money = await start(withCredits(usage(10, 10), 990));
  await money.tell('limit credits 10');
  assert.match(await money.tell('limits'), /Work is stopped right now: monthly credit cap/);

  const budget = await start(usage(50, 10));
  await budget.tell('limit 5h +5 --session');
  budget.b.body = usage(58, 10);
  budget.tick(2 * MIN);
  await budget.ask();
  assert.match(await budget.tell('limits'), /Work is stopped right now: this session's 5-hour budget/);

  const cloud = await start(usage(50, 10));
  await cloud.tell('limit 5h 40');
  for (const [env, why] of [[{ CLAUDE_CODE_USE_BEDROCK: '1' }, /Amazon Bedrock/], [{ USAGE_GUARD_OFF: '1' }, /USAGE_GUARD_OFF/]]) {
    const t = await cloud.tell('limits', { env });
    assert.match(t, why);
    assert.doesNotMatch(t, /stopping now|stopped right now/);
  }
});

test('a session budget names the limit that stops before it', async () => {
  const s = await start(usage(50, 10));
  await s.tell('limit 5h 60 --hard');
  assert.match(await s.tell('limit 5h +25 --session'), /hard stop at 60% \(everywhere\) comes first/);
  assert.doesNotMatch(await s.tell('limit 5h +5 --session'), /comes first/);
});

test('limit credits 0 while paused says the guard is off', async () => {
  const s = await start(withCredits(usage(10, 10), 0));
  await s.tell('off');
  assert.match(await s.tell('limit credits 0'), /guard is off in this session/);
});

test('a project limit set again does not undo continue in another project', async () => {
  const s = await start(usage(50, 10));
  await s.tell('limit 5h 40');
  const other = path.join(s.b.dir, 'other');
  fs.mkdirSync(other);
  const inOther = { session_id: 's2', cwd: other };
  assert.ok(halts(await s.ask(inOther)));
  await s.tell('continue', inOther);
  await s.tell('limit 5h 40 --project');
  assert.equal(halts(await s.ask(inOther)), false);
  await s.tell('limit 5h 40');
  assert.ok(halts(await s.ask(inOther)));
});

test('no figure is rounded up to a built-in stop or to 100', async () => {
  const s = await start(withCredits(usage(94.6, 10), 0));
  await s.b.run(['set', 'style', 'plain'], { now: s.tick() });
  assert.match((await s.b.statusline(94.6, 10, s.tick())).stdout, /5h 94%/);
  assert.equal(shownPct(99.97, [], 1), '99.9%');
  const t = await start(usage(99.97, 10));
  await t.tell('limit 5h 80');
  assert.match(JSON.stringify(await t.ask()), /limit at 99\.9%/);
});

test('in a terminal the suggested line keeps the session id', async () => {
  const s = await start(usage(10, 10));
  const r = await s.b.run(['limit', '5h', '8', '--session', 's1'], { now: s.tick() });
  assert.match(r.stdout, /limit 5h 80 --session s1/);
});
