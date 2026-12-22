'use strict';
// 0.7.0: for every way to set a limit, the reply says a stop is coming exactly when the next
// prompt stops. Each situation is prepared once and its files are put back for every command.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { box, usage, stopped, T0, MIN, HOUR, RESET_WEEK } = require('./helpers/box');

const PROMPT = { hook_event_name: 'UserPromptSubmit', prompt: 'hi' };
const halts = (r) => stopped(r) || !!(r && r.decision === 'block');
const FABLE = { limits: [{ kind: 'weekly_scoped', percent: 50, resets_at: new Date(RESET_WEEK).toISOString(), scope: { model: { display_name: 'Fable' } } }] };

// Below, at, just above and far above the 50% used, in each place, for each kind and meter.
const COMMANDS = [
  '5h 30', '5h 50', '5h 51', '5h 90', '5h 30 --hard', '5h 90 --hard', '5h 30 --session', '5h 90 --project', '5h +10 --session', '5h +80 --session', '5h off',
  'week 30', 'week 50', 'week 90 --hard', 'week +5 --session', 'fable 30', 'fable 50 --hard', 'fable 90', 'credits 10', 'credits 0', 'credits 35',
];
const typed = async (s, line) => (await s.b.type(`/credit-guard:${line}`, s.now += 1000)).reason;
const ask = (s) => s.b.hook(PROMPT, s.now += 1000);
const SITUATIONS = {
  'as it is': async () => {},
  'in a Fable session': async (s) => { await s.b.hook({ hook_event_name: 'SessionStart', model: 'claude-fable-5-2' }, s.now += 1000); },
  'after off': async (s) => { await typed(s, 'off'); },
  'after a timed off': async (s) => { await typed(s, 'off 30m'); },
  'after continue': async (s) => { await typed(s, 'limit 5h 40'); await typed(s, 'limit week 40'); await ask(s); await typed(s, 'continue'); },
  'after continue past a budget': async (s) => { await typed(s, 'limit 5h +5 --session'); s.b.body = { ...usage(58, 50), ...FABLE }; s.now += 2 * MIN; await ask(s); await typed(s, 'continue'); },
  'with a lower hard stop': async (s) => { await typed(s, 'limit 5h 40 --hard'); },
  'usage unreadable for an hour': async (s) => { s.b.status = 500; s.now += HOUR; },
  'credits on, $26 spent': async (s) => { s.b.body = { ...usage(50, 50, { creditsOn: true, used: 2600 }), ...FABLE }; s.now += 6 * MIN; await ask(s); },
  'credits last read 40 minutes ago': async (s) => { s.b.body = { ...usage(50, 50, { creditsOn: true, used: 2600 }), ...FABLE }; s.now += 6 * MIN; await ask(s); s.b.status = 500; s.now += 40 * MIN; },
  'after the 5-hour window ended': async (s) => { s.b.status = 500; s.now += 3 * HOUR + MIN; },
};

for (const [name, prepare] of Object.entries(SITUATIONS)) {
  test(`the reply agrees with the next prompt: ${name}`, async () => {
    const s = { b: box(), now: T0 };
    s.b.body = { ...usage(50, 50), ...FABLE };
    await s.b.hook({ hook_event_name: 'SessionStart', model: 'claude-opus-5-6' }, s.now);
    await s.b.hook({}, s.now);
    await prepare(s);
    const files = [path.join(s.b.dir, 'config.json'), path.join(s.b.dir, 'state.json'), s.b.projectFile];
    const saved = files.map((f) => (fs.existsSync(f) ? fs.readFileSync(f) : null));
    const at = s.now;
    const wrong = [];
    for (const command of COMMANDS) {
      files.forEach((f, i) => (saved[i] === null ? fs.rmSync(f, { force: true }) : fs.writeFileSync(f, saved[i])));
      s.now = at;
      const reply = await typed(s, `limit ${command}`);
      const next = await ask(s);
      if (/the next prompt will stop/i.test(reply) !== halts(next)) wrong.push(`${command}\n  reply: ${reply.split('\n')[0]}\n  next: ${JSON.stringify(next)}`);
    }
    assert.equal(wrong.join('\n'), '');
  });
}
