'use strict';
// 0.7.0: what a limit command replies must be what the next prompt does.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { box, usage, stopped, T0, MIN, HOUR, RESET_5H, RESET_WEEK } = require('./helpers/box');

const SEC = 1000;
const PROMPT = { hook_event_name: 'UserPromptSubmit', prompt: 'hi' };
const halts = (r) => stopped(r) || !!(r && r.decision === 'block');
const iso = (ms) => new Date(ms).toISOString();
const withFable = (body, percent) => ({ ...body, limits: [{ kind: 'weekly_scoped', percent, resets_at: iso(RESET_WEEK), scope: { model: { display_name: 'Fable' } } }] });
const lineIn = (b, five, week, now, extra = {}) => b.run(['statusline'], {
  now, env: { NO_COLOR: '1' },
  stdin: { session_id: 's1', model: { id: 'x', display_name: extra.model || 'Opus 5.6' }, workspace: { project_dir: b.project }, rate_limits: { five_hour: { used_percentage: five, resets_at: RESET_5H / 1000 }, seven_day: { used_percentage: week, resets_at: RESET_WEEK / 1000 } } },
}).then((r) => r.stdout);

// A box with usage at five/week, read once at T0. tell() types a command, ask() sends a prompt;
// each moves the clock on by a second.
async function start(body = usage(50, 50), { model = 'claude-opus-5-6' } = {}) {
  const b = box();
  b.body = body;
  let now = T0;
  const tick = (ms = SEC) => { now += ms; return now; };
  if (model) await b.hook({ hook_event_name: 'SessionStart', model }, now);
  await b.hook({}, now);
  return {
    b, tick,
    now: () => now,
    tell: async (line, env) => (await b.type(`/credit-guard:${line}`, tick(), 's1', env)).reason,
    ask: async (env) => b.hook(PROMPT, tick(), env),
  };
}

// --- phase 1 ---
test('a new session budget after continue counts again', async () => {
  const s = await start();
  assert.match(await s.tell('limit 5h +10 --session'), /10 points from now \(this session\)/);
  s.tick(2 * MIN);
  s.b.body = usage(60, 50);
  assert.ok(halts(await s.ask()));
  await s.tell('continue');
  assert.equal(halts(await s.ask()), false);
  const reply = await s.tell('limit 5h +30 --session');
  assert.match(reply, /30 points \(this session\): 10\.0 used, 20\.0 left/);
  assert.equal(halts(await s.ask()), false);
  s.tick(2 * MIN);
  s.b.body = usage(80, 50);
  assert.ok(halts(await s.ask()));
});

test('a limit set again after continue applies again, in every session', async () => {
  const s = await start();
  await s.tell('limit 5h 40');
  for (const id of ['s1', 's2']) { await s.b.hook({ ...PROMPT, session_id: id }, s.tick()); await s.b.type('/credit-guard:continue', s.tick(), id); }
  assert.equal(halts(await s.b.hook({ ...PROMPT, session_id: 's2' }, s.tick())), false);
  assert.match(await s.tell('limit 5h 30'), /the next prompt will stop and ask/);
  assert.ok(halts(await s.b.hook({ ...PROMPT, session_id: 's2' }, s.tick())));
  assert.ok(halts(await s.ask()));
  await s.tell('continue');
  assert.equal(halts(await s.ask()), false);
});

test('a limit set in one session leaves another session\'s continue alone', async () => {
  const s = await start();
  await s.tell('limit 5h 40');
  await s.b.hook({ ...PROMPT, session_id: 's2' }, s.tick());
  await s.b.type('/credit-guard:continue', s.tick(), 's2');
  await s.tell('limit 5h 30 --session');
  assert.equal(halts(await s.b.hook({ ...PROMPT, session_id: 's2' }, s.tick())), false);
});

test('a limit set while the guard does not act says so', async () => {
  const s = await start();
  await s.tell('off 30m');
  assert.match(await s.tell('limit 5h 40'), /guard is off in this session until Wed 2 Dec 03:30.*applies after that/);
  await s.tell('off --all');
  assert.match(await s.tell('limit 5h 41'), /guard is off everywhere/);
  await s.tell('on --all');
  assert.match(await s.tell('limit 5h 42', { USAGE_GUARD_OFF: '1' }), /USAGE_GUARD_OFF/);
  assert.match(await s.tell('limit 5h 43', { CLAUDE_CODE_USE_BEDROCK: '1' }), /Amazon Bedrock/);
});

test('a model limit says which sessions it is for', async () => {
  const s = await start(withFable(usage(50, 50), 50));
  const reply = await s.tell('limit fable 30');
  assert.match(reply, /sessions that use Fable/);
  assert.match(reply, /already at 50\.0%/);
  const f = await start(withFable(usage(50, 50), 50), { model: 'claude-fable-5-2' });
  assert.match(await f.tell('limit fable 30'), /already at 50\.0%, so the next prompt will stop and ask/);
});

test('a finished window shows no figure', async () => {
  const s = await start();
  await s.tell('limit 5h 80');
  s.b.status = 500;
  s.tick(RESET_5H - s.now() - 2 * MIN);
  await s.b.statusline(50, 50, s.now());
  s.tick(3 * MIN);
  const row = (await s.tell('limits')).split('\n').find((l) => l.includes('5-hour'));
  assert.match(row, /\?/);
  assert.doesNotMatch(row, /50%|resets/);
});

test('continue past two limits gives each its own reset time', async () => {
  const s = await start();
  await s.tell('limit 5h 40');
  await s.tell('limit week 40');
  await s.ask();
  assert.match(await s.tell('continue'), /5-hour limit \(40%\) until Wed 2 Dec 06:00 and the weekly limit \(40%\) until Sat 5 Dec 03:00/);
});

test('the built-in stop is not called a hard stop', async () => {
  const s = await start(usage(10, 10, { creditsOn: true }));
  const text = await s.tell('limits');
  assert.match(text, /stop at 95% \(built-in, continue works\)/);
  assert.doesNotMatch(text, /hard stop/);
});

test('usage that cannot be read still stops a limit it had already reached', async () => {
  const s = await start();
  s.b.status = 500;
  s.tick(HOUR);
  assert.match(await s.tell('limit 5h 40'), /can't be read.*last seen at 50\.0%.*next prompt will stop and ask/);
  const stop = await s.ask();
  assert.match(stop.reason, /last seen at 50\.0%/);
  await s.tell('continue');
  assert.equal(halts(await s.ask()), false);
  assert.match(await s.tell('limit 5h 80'), /can't be read/);
  assert.equal(halts(await s.ask()), false);
});

// --- phase 2 ---
const SPENT_26 = usage(10, 10, { creditsOn: true, used: 2600 });
test('a credit budget says what is spent and where it stops', async () => {
  const s = await start(SPENT_26);
  assert.match(await s.tell('limit credits 10'), /\$26\.00 is already spent, so the next prompt will stop/);
  assert.ok(halts(await s.ask()));
  assert.match(await s.tell('limit credits 26.40'), /stops at \$25\.90.*next prompt will stop/);
  const fine = await s.tell('limit credits 39');
  assert.match(fine, /\(was \$26\.40\)/);
  assert.match(fine, /stops at \$38\.50.*\$26\.00 spent/);
  assert.equal(halts(await s.ask()), false);
  assert.match(await s.tell('limit credits 500'), /account's own cap is \$40\.00/);
});

test('a credit budget on an account without credits is kept, and shown', async () => {
  const s = await start();
  assert.match(await s.tell('limit credits 10'), /credits are off on your account/i);
  const limits = await s.tell('limits');
  assert.match(limits, /credits .*off on your account.*\$10\.00/);
  assert.doesNotMatch(limits, /No limits set/);
  assert.doesNotMatch(await s.tell('doctor'), /No limits are set/);
});

test('a limit another one comes before says which', async () => {
  const s = await start(usage(10, 10));
  await s.tell('limit 5h 60 --hard');
  assert.match(await s.tell('limit 5h 80'), /hard stop at 60% \(everywhere\) comes first/);
  assert.match(await s.tell('limit 5h 60'), /hard stop at 60% \(everywhere\) comes first/);
  await s.tell('limit week 60');
  assert.match(await s.tell('limit week 90 --project'), /60% limit \(everywhere\) comes first/);
  assert.match(await s.tell('limit week 90 --session'), /60% limit \(everywhere\) comes first/);
  assert.doesNotMatch(await s.tell('limit week 80 --hard'), /comes first/);
  assert.match(await s.tell('limit week 50 --hard'), /before your 60% limit/);
});

test('a limit above the built-in stop says so, and how to change it', async () => {
  const s = await start(usage(10, 10, { creditsOn: true }));
  assert.match(await s.tell('limit week 99'), /built-in stop at 95% comes first.*\/credit-guard:limit week off --hard/);
  assert.match(await lineIn(s.b, 10, 10, s.tick()), /wk .*10%\/95/);
});

test('turning a limit off says what still applies, or that nothing was set', async () => {
  const s = await start();
  await s.tell('limit 5h 40 --project');
  await s.tell('limit 5h 40');
  const off = await s.tell('limit 5h off');
  assert.match(off, /turned off/);
  assert.match(off, /ask at 40% \(this project\).*\/credit-guard:limit 5h off --project/);
  assert.match(off, /the next prompt will stop/i);
  assert.match(await s.tell('limit week off'), /no weekly ask limit was set/i);
});

test('budgets and limits that cannot act say so', async () => {
  const s = await start(usage(90, 10));
  assert.match(await s.tell('limit 5h +25 --session'), /only 10\.0 points are left/i);
  assert.match(await s.tell('limit week 100'), /100%.*95/);
});

test('a changed limit shows the old one, and a very low one is questioned', async () => {
  const s = await start(usage(1, 1));
  assert.match(await s.tell('limit 5h 8'), /8% is very low. If you meant 80, type \/credit-guard:limit 5h 80/);
  assert.match(await s.tell('limit 5h 80'), /ask at 80% \(everywhere, was 8%\)/);
  assert.match(await s.tell('limit 5h 80'), /already set.*80%/);
  assert.match(await s.tell('limit week 15 --hard'), /15% is very low/);
  assert.doesNotMatch(await s.tell('limit week 50'), /very low/);
});

test('a limit for everywhere that stops now mentions the other sessions', async () => {
  const s = await start();
  assert.match(await s.tell('limit 5h 40'), /every open session/);
  assert.doesNotMatch(await s.tell('limit 5h 40 --session'), /every open session/);
});

// --- phase 3 ---
test('limits can be written the ways people write them', async () => {
  const s = await start(usage(10, 10, { creditsOn: true }));
  for (const [line, want] of [
    ['limit 5h 80 %', /ask at 80%/], ['limit 5h=81', /ask at 81%/], ['limit 82 5h', /ask at 82%/], ['limit 5hour 83', /5-hour.*ask at 83%/],
    ['limit credits 1,000', /\$1000\.00/], ['limit credits $2,000', /\$2000\.00/], ['limit credits $ 30', /\$30\.00/],
  ]) assert.match(await s.tell(line), want, line);
  assert.match(await s.tell('limit credits 0.001'), /less than one cent/);
  assert.match(await s.tell('limit credits 1,5'), /not a dollar amount/);
});

test('a wrong name or number gets a matching suggestion', async () => {
  const s = await start(withFable(usage(10, 10), 10));
  assert.match(await s.tell('limit fabel 80'), /Did you mean fable\?/);
  assert.match(await s.tell('limit session 80'), /Did you mean 5h\?/);
  assert.match(await s.tell('limit month 80'), /Did you mean credits\?/);
  assert.match(await s.tell('limit weekk 80'), /Did you mean week\?/);
  assert.match(await s.tell('limit credits -5'), /Example: \/credit-guard:limit credits 35/);
  assert.match(await s.tell('limit week 101'), /Example: \/credit-guard:limit week 80/);
  const two = await s.tell('limit 5h 80 week 90');
  assert.match(two, /one limit at a time.*\/credit-guard:limit 5h 80.*\/credit-guard:limit week 90/s);
  assert.equal(s.b.readConfig && fs.existsSync(`${s.b.dir}/config.json`), false);
});

test('off takes a length in the ways people write it, and never suggests more than was asked', async () => {
  const s = await start();
  assert.match(await s.tell('off 30'), /30m/);
  assert.doesNotMatch(await s.tell('off 30'), /--all/);
  assert.doesNotMatch(await s.tell('off until 5pm'), /--all/);
  assert.match(await s.tell('off 30 m'), /until Wed 2 Dec 03:30/);
  assert.match(await s.tell('off 1.5h'), /until Wed 2 Dec 04:30/);
  assert.match(await s.tell('off 45 minutes'), /until Wed 2 Dec 03:45/);
  const r = await s.b.run(['off', '30'], { now: s.tick() });
  assert.equal(r.exitCode, 1); // not a session called "30"
});

test('continue says what its extra words mean', async () => {
  const s = await start();
  await s.tell('limit 5h 40');
  await s.ask();
  assert.match(await s.tell('continue 5h'), /every limit that stopped/);
  assert.match(await s.tell('continue --all'), /only this session/);
});

test('set reads yes, no and a percentage, and explains itself', async () => {
  const s = await start();
  assert.match(await s.tell('set notify yes'), /notify is on/);
  assert.match(await s.tell('set notify no'), /notify is off/);
  assert.match(await s.tell('set heads-up 5%'), /heads-up is 5/);
  assert.match(await s.tell('set heads-up lots'), /heads-up takes a number of points from 1 to 99, or off\. Example: \/credit-guard:set heads-up 10/);
  assert.match(await s.tell('set style fancy'), /style takes rich or plain\. Example: \/credit-guard:set style plain/);
});

test('on and ack say when there was nothing to do', async () => {
  const s = await start(usage(10, 10, { creditsOn: true }));
  assert.match(await s.tell('on'), /already on/);
  assert.match(await s.tell('ack'), /nothing to clear/i);
  assert.match(await s.tell('on', { USAGE_GUARD_OFF: '1' }), /USAGE_GUARD_OFF/);
});

test('launch limits accept 5h=40 and unknown names are pointed out', async () => {
  const a = await start();
  assert.ok(halts(await a.ask({ USAGE_GUARD_LIMIT: '5h=40' })));
  const b = await start();
  assert.match((await b.ask({ USAGE_GUARD_LIMIT_5H: '40' })).systemMessage, /USAGE_GUARD_LIMIT_5H isn't a setting.*USAGE_GUARD_LIMIT="5h 80, week 90"/);
});

test('hand-written limits may be a plain number or text', async () => {
  for (const limits of [{ '5h': 40 }, { '5h': '40%' }, { '5h': { ask: '40' } }]) {
    const b = box();
    b.config({ limits });
    b.body = usage(50, 50);
    assert.ok(halts(await b.hook(PROMPT)), JSON.stringify(limits));
  }
  const b = box();
  b.config({ limits: { credits: '$30' } });
  b.body = usage(10, 10, { creditsOn: true, used: 2990 });
  assert.ok(halts(await b.hook(PROMPT)));
});

// --- phase 4 ---
test('a figure is never rounded up to a limit it has not reached', async () => {
  const s = await start(usage(49.6, 99.97));
  await s.tell('limit 5h 50');
  await s.tell('limit week 100');
  const warned = (await s.ask()).systemMessage;
  assert.match(warned, /5-hour limit at 49\.6%/);
  assert.match(warned, /weekly limit at 99\.9%/);
  const line = await lineIn(s.b, 49.6, 99.97, s.tick());
  assert.match(line, /49%\/50/);
  assert.match(line, /99%\/100/);
});

test('limits and doctor mark what each limit is doing', async () => {
  const s = await start();
  await s.tell('limit 5h 40');
  await s.tell('limit week 80');
  await s.tell('limit week 60 --hard');
  let text = await s.tell('limits');
  assert.match(text, /ask at 40% \(everywhere\): stopping now/);
  assert.match(text, /ask at 80% \(everywhere\): never reached/);
  assert.match(await s.tell('doctor'), /stopped right now/i);
  await s.ask();
  await s.tell('continue');
  text = await s.tell('limits');
  assert.match(text, /ask at 40% \(everywhere\): passed with continue/);
  assert.doesNotMatch(await s.tell('doctor'), /stopped right now/i);
});

test('the early warning covers credit and session budgets, and waits on low limits', async () => {
  const s = await start(usage(10, 10, { creditsOn: true, used: 2600 }));
  await s.tell('limit credits 40');
  assert.equal(await s.ask(), null);
  s.tick(2 * MIN);
  s.b.body = usage(10, 10, { creditsOn: true, used: 3700 });
  assert.match((await s.ask()).systemMessage, /credits at \$37\.00, near the \$39\.50 stop/);
  assert.equal(await s.ask(), null);

  const t = await start(usage(10, 1));
  await t.tell('limit 5h +20 --session');
  await t.tell('limit week 8');
  assert.equal(await t.ask(), null);
  t.tick(2 * MIN);
  t.b.body = usage(22, 5);
  const text = (await t.ask()).systemMessage;
  assert.match(text, /5-hour budget: 12\.0 of 20 points used/);
  assert.match(text, /weekly limit at 5\.0%, near your 8% limit/);
});

test('continue at a hard stop names the guard once', async () => {
  const s = await start();
  await s.tell('limit 5h 40 --hard');
  await s.ask();
  assert.equal((await s.tell('continue')).match(/Usage guard:/g).length, 1);
});

// --- not covered before ---
test('a cloned project limit already below usage stops the first prompt', async () => {
  const b = box();
  b.projectLimits({ limits: { '5h': { ask: 30 } } });
  b.body = usage(50, 50);
  assert.match((await b.hook(PROMPT)).reason, /30%, set for this project/);
});

test('a session budget starts again in the next window', async () => {
  const s = await start();
  await s.tell('limit 5h +10 --session');
  s.tick(2 * MIN);
  s.b.body = usage(60, 50);
  assert.ok(halts(await s.ask()));
  s.tick(RESET_5H - s.now() + MIN);
  s.b.body = usage(3, 50, { r5: RESET_5H + 5 * HOUR });
  assert.equal(halts(await s.ask()), false);
});

test('two profiles keep their own limits', async () => {
  const one = await start();
  const two = await start();
  await one.tell('limit 5h 40');
  assert.ok(halts(await one.ask()));
  assert.equal(halts(await two.ask()), false);
});

// --- plan items found missing on a second look ---
test('an unreadable figure is shown with its age', async () => {
  const s = await start(usage(50, 10));
  s.b.status = 500; s.tick(2 * HOUR);
  assert.match(await s.tell('limit 5h 40'), /last seen at 50\.0% \(2h ago\)/);
});

test('an unknown word in a hand-written limit is pointed out', async () => {
  const s = await start(usage(10, 10));
  s.b.config({ limits: { '5h': { ask: 60, hrad: 80 } } });
  assert.match(await s.tell('limits'), /5h: unknown setting "?hrad"?/);
});

test('a second limit keeps the one written by hand as a plain number', async () => {
  const s = await start(usage(10, 10));
  s.b.config({ limits: { '5h': 60, week: '70%' } });
  await s.tell('limit 5h 90 --hard');
  await s.tell('limit week 95 --hard');
  s.b.projectLimits({ limits: { '5h': 50 } });
  await s.tell('limit 5h 85 --hard --project');
  const t = await s.tell('limits');
  for (const want of [/ask at 60% \(everywhere\)/, /ask at 70% \(everywhere\)/, /ask at 50% \(this project\)/, /hard stop at 85% \(this project\)/]) assert.match(t, want);
});

test('turning off a model limit that is not set only says so', async () => {
  const s = await start(withFable(usage(10, 10), 10));
  assert.doesNotMatch(await s.tell('limit fable off'), /applies in sessions/);
});

test('two limits in one line are shown as two lines to type', async () => {
  const s = await start(usage(10, 10));
  assert.match(await s.tell('limit 5h 80 week 90'), /\n\/credit-guard:limit 5h 80\n\/credit-guard:limit week 90(\n|$)/);
});

test('a clock set back or forward does not lose a limit', async () => {
  for (const jump of [-2 * HOUR, 40 * MIN]) {
    const s = await start(usage(50, 10));
    await s.tell('limit 5h 40');
    s.tick(jump);
    assert.equal(halts(await s.ask()), true, `clock moved ${jump / MIN} min`);
  }
});

test('no new spelling lets Claude loosen a limit from its own shell', async () => {
  const s = await start(usage(10, 10));
  await s.tell('limit 5h 40');
  await s.tell('limit credits 10');
  const before = s.b.readConfig();
  const env = { CLAUDECODE: '1' };
  for (const words of [['5h=90'], ['90', '5h'], ['5h', '90', '%'], ['5hour', '90'], ['5h', 'off'], ['off', '5h'], ['credits', '1,000'], ['$1,000', 'credits'], ['credits=1000']]) {
    const r = await s.b.run(['limit', ...words], { now: s.tick(), env });
    assert.equal(r.exitCode, 1, words.join(' '));
    assert.equal(s.b.readConfig(), before, words.join(' '));
  }
  assert.equal((await s.b.run(['limit', '5h=30'], { now: s.tick(), env })).exitCode, 0); // tightening is fine
});
