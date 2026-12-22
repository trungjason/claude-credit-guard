'use strict';
// The limit, limits and continue commands. The same code answers a typed
// /credit-guard:<cmd> line in the prompt hook and a terminal run.
//
// Ctx = { cfg, p, env, now, fmt, state, sessionId, projectDir, model, lock, where, decision? }
//   lock(mutate, waitMs) runs mutate on fresh state under the state lock and saves it
//   (null when busy). where is 'hook' or 'terminal'. decision is the hook's live decision.
const { parseLimitWords, setLine, linesFor, globalLimits, creditMode, parseLaunch, budgetsFor, EXAMPLE, DEFAULT_HARD } = require('./limits');
const path = require('path');
const { STYLES, saveGlobalLimits, saveSetting, loadConfig } = require('./config');
const { withFileLock } = require('./state');
const { readProjectLimits, writeProjectLimits } = require('./project');
const { setSessionLine, sessionLimits, applyContinue, setPaused, pausedFor } = require('./session');
const { ageOf, effectiveWindow, ackCommand, dollars, freshCredits, endpointValidMs } = require('./decide');
const { windowKey, label } = require('./meters');

const TYPED = /^\/credit-guard:(limit|limits|continue|off|on|ack|doctor|set)(?:\s+(.*))?$/s;

function parseTyped(line) {
  if (typeof line !== 'string') return null;
  const m = line.trim().match(TYPED);
  if (!m) return null;
  return { cmd: m[1], words: (m[2] || '').trim().split(/\s+/).filter(Boolean) };
}

const fail = (reason, example = EXAMPLE) => ({ error: `Usage guard: ${reason}. ${example}` });
// Strict on numbers: most session ids start with a digit.
const looksLikeValue = (w) => /^[+$]?\d+(\.\d+)?%?$/.test(w) || /^5-?h/i.test(w) || /^7d$/i.test(w) || /^off$/i.test(w) || w.startsWith('-');

function parseLimitCommand(words) {
  const list = (words || []).filter((w) => typeof w === 'string' && w !== '');
  let project = false;
  let session = false;
  let sessionId;
  const rest = [];
  for (let i = 0; i < list.length; i++) {
    const w = list[i].toLowerCase();
    if (w === '--project') { project = true; continue; }
    if (w === '--session') {
      session = true;
      // The next word is the session id only when the command still parses without it.
      const next = list[i + 1];
      if (next !== undefined && !looksLikeValue(next)) {
        const without = [...rest, ...list.slice(i + 2)].filter((x) => !/^--(project|session)$/i.test(x));
        if (!parseLimitWords(without).error) { sessionId = next; i++; }
      }
      continue;
    }
    rest.push(list[i]);
  }
  if (project && session) return fail('use --project or --session, not both');
  const r = parseLimitWords(rest);
  if (r.error) return r;
  const scope = project ? 'project' : session ? 'session' : 'global';
  if (r.meter === 'credits' && scope !== 'global') return fail('credits can only be set everywhere', 'Example: limit credits 35');
  if (r.slot === 'budget' && scope !== 'session') return fail('a "+N" budget is for one session; add --session', 'Example: limit 5h +25 --session');
  const out = { meter: r.meter, slot: r.slot, value: r.value, scope };
  if (sessionId) out.sessionId = sessionId;
  return out;
}

const SCOPE_WORDS = { global: 'everywhere', project: 'this project', session: 'this session' };
const reply = (text, exitCode = 0) => ({ text, exitCode });
const meterLabel = (meter) => label(windowKey(meter));

// The model meters the account reports, from a fresh endpoint reading (null when there is none).
function reportedMeters(ctx) {
  const r = ctx.state && ctx.state.readings && ctx.state.readings.endpoint;
  if (!r || ageOf(r, ctx.now) > endpointValidMs(ctx.state, ctx.cfg, ctx.now)) return null;
  return Object.keys(r.models || {});
}

function describe(parsed) {
  const { meter, slot, value, scope } = parsed;
  const where = SCOPE_WORDS[scope];
  if (meter === 'credits') {
    if (value === 'off') return 'Usage guard: credit protection is off: the guard no longer stops for usage credits.';
    if (value === 0) return 'Usage guard: credits set to stop work at the first cent spent.';
    return `Usage guard: credit budget set to ${dollars(value * 100)} a month.`;
  }
  if (value === 'off') {
    const what = slot === 'hard' ? 'hard stop' : 'ask limit';
    return `Usage guard: ${meterLabel(meter)} ${what} turned off (${where}).`;
  }
  if (slot === 'budget') return `Usage guard: ${meterLabel(meter)} budget set: ${value} more points (${where}).`;
  const what = slot === 'hard' ? `hard stop at ${value}%` : `ask at ${value}%`;
  return `Usage guard: ${meterLabel(meter)} limit set: ${what} (${where}).`;
}

const isClaude = (ctx) => ctx.where === 'terminal' && !!(ctx.env && ctx.env.CLAUDECODE);

// The limits stored in the scope a command changes.
function storedLimits(ctx, { scope, sessionId }) {
  if (scope === 'global') return globalLimits(loadConfig(ctx.p.dir));
  if (scope === 'project') return readProjectLimits(ctx.projectDir).limits;
  return sessionLimits(ctx.state, sessionId || ctx.sessionId);
}

// True when a limit command would let more usage through than what is set now. The built-in
// 95% stops and the credit tripwire count as set.
function loosens(ctx, parsed) {
  const { meter, slot, value, scope } = parsed;
  const limits = storedLimits(ctx, parsed);
  const cur = limits[meter] ? limits[meter][slot] : undefined;
  if (meter === 'credits') {
    const allowed = (v) => (v === 'off' ? Infinity : v || 0);
    return allowed(value) > allowed(cur);
  }
  let now = typeof cur === 'number' ? cur : Infinity;
  const creditsMatter = value === 'off' || !ctx.state || ctx.state.creditsOn !== false;
  if (cur === undefined && scope === 'global' && slot === 'hard' && (meter === '5h' || meter === 'week') && creditsMatter) now = DEFAULT_HARD;
  return (value === 'off' ? Infinity : value) > now;
}

function asTyped({ meter, slot, value, scope }) {
  const flags = `${slot === 'hard' && meter !== 'credits' ? ' --hard' : ''}${scope === 'global' ? '' : ` --${scope}`}`;
  return `/credit-guard:limit ${meter} ${slot === 'budget' ? '+' : ''}${value}${flags}`;
}

function runLimit(ctx, parsed) {
  if (!parsed || parsed.error) return reply(parsed ? parsed.error : fail('say which limit to set').error, 1);
  const { meter, slot, value, scope } = parsed;
  let notes = '';

  if (!['5h', 'week', 'credits'].includes(meter) && value !== 'off') {
    const models = reportedMeters(ctx);
    if (models && !models.includes(meter)) {
      return reply(`Usage guard: your account has no "${meter}" limit. Available: ${['5h', 'week', ...models].join(', ')}. ${EXAMPLE}`, 1);
    }
    if (!models) notes += ` Usage guard couldn't check that your account reports a ${meter} limit.`;
  }

  if (isClaude(ctx) && loosens(ctx, parsed)) {
    return reply(`Usage guard: this would loosen a limit, so it must come from you, not from Claude: type ${asTyped(parsed)}`, 1);
  }

  // One lock for both files: two commands at once must not undo each other.
  const lockFile = path.join(ctx.p.dir, 'config.lock');
  const saved = (fn) => withFileLock(lockFile, ctx.cfg.lock_stale_ms, 3000, () => { fn(); return true; });
  const busy = reply('Usage guard: another limit command is running; try again.', 1);
  try {
    if (scope === 'global') {
      const storeOff = value === 'off' && (meter === 'credits' || (slot === 'hard' && (meter === '5h' || meter === 'week')));
      if (!saved(() => saveGlobalLimits(ctx.p.dir, (l) => setLine(l, meter, slot, value, { storeOff })))) return busy;
    } else if (scope === 'project') {
      if (!ctx.projectDir) return reply(`Usage guard: can't tell which project this is; run it from the project folder. Example: limit ${meter} 80 --project`, 1);
      if (!saved(() => writeProjectLimits(ctx.projectDir, (l) => setLine(l, meter, slot, value)))) return busy;
    } else {
      const sid = parsed.sessionId || ctx.sessionId;
      if (!sid) return reply('Usage guard: in a terminal, say which session. Example: limit 5h 80 --session <session-id>', 1);
      const done = ctx.lock((fresh) => setSessionLine(fresh, sid, meter, slot, value, ctx.now), 3000);
      if (!done) return reply('Usage guard: state is busy; try again. Example: limit 5h 80 --session', 1);
    }
  } catch (e) {
    if (e.forUser) return reply(`Usage guard: ${e.message}.`, 1);
    return reply(`Usage guard: could not save (${e.code || e.message}); try again. ${EXAMPLE}`, 1);
  }

  if (typeof value === 'number' && (slot === 'ask' || slot === 'hard') && meter !== 'credits') {
    const eff = effectiveWindow(ctx.state, windowKey(meter), ctx.cfg, ctx.now);
    if (eff.status === 'known' && eff.pct >= value) {
      notes += ` It is already at ${eff.pct.toFixed(1)}%, so the next prompt will ${slot === 'hard' ? 'stop.' : 'stop and ask.'}`;
    }
  }
  return reply(describe(parsed) + notes);
}

const ROW_LABEL = (key) => (key === 'five_hour' ? '5-hour' : key === 'seven_day' ? 'weekly' : label(key).replace(/ weekly$/, ''));
const WHERE_SHORT = { default: 'default', global: 'everywhere', project: 'this project', session: 'this session', launch: 'set at launch' };

function lineText(l) {
  return `${l.kind === 'hard' ? 'hard stop' : 'ask'} at ${l.value}% (${WHERE_SHORT[l.scope] || l.scope})`;
}

function runLimits(ctx) {
  const state = ctx.state || {};
  const project = readProjectLimits(ctx.projectDir);
  const launch = parseLaunch(ctx.env || {});
  const session = sessionLimits(state, ctx.sessionId);
  const lines = linesFor({ global: globalLimits(ctx.cfg), project: project.limits, session, launch: launch.limits, creditsOn: state.creditsOn, creditMode: creditMode(ctx.cfg) });
  const budgets = budgetsFor({ session, launch: launch.limits });

  const r = state.readings && state.readings.endpoint;
  const keys = ['five_hour', 'seven_day', ...Object.keys((r && r.models) || {})];
  for (const l of lines) if (!keys.includes(l.key)) keys.push(l.key);

  const rows = [];
  const width = Math.max(...keys.map((k) => ROW_LABEL(k).length));
  for (const key of keys) {
    const eff = effectiveWindow(state, key, ctx.cfg, ctx.now);
    const pct = eff.status === 'known' ? `${Math.round(eff.pct)}%` : '?';
    const parts = lines.filter((l) => l.key === key).sort((a, b) => a.value - b.value).map(lineText);
    if (budgets[key] !== undefined && budgets[key] !== null) parts.push(`budget +${budgets[key]} points (this session)`);
    const resets = eff.status === 'known' && eff.resetsAt !== null ? ` · resets ${ctx.fmt(eff.resetsAt)}` : '';
    rows.push(`  ${ROW_LABEL(key).padEnd(width)}  ${pct.padStart(4)}  ${parts.length ? parts.join(', ') : 'no limit'}${resets}`);
  }

  if (state.creditsOn !== false) {
    const mode = creditMode(ctx.cfg);
    const c = freshCredits(state, ctx.cfg, ctx.now) || state.credits;
    const used = c && typeof c.used === 'number' ? `${dollars(c.used)} used` : 'spend unknown';
    const g = globalLimits(ctx.cfg).credits;
    const how = mode === 'off' ? 'protection off'
      : mode === 'budget' ? `budget ${dollars(g.hard * 100)} a month`
        : 'stops at the first cent spent';
    // Not read yet (fresh install, or the usage address refusing): the account is treated as
    // credits-on, so the defaults apply until the plan is known.
    const known = state.creditsOn === true ? `${used} · ${how}`
      : `not known yet · ${how}, until the usage address answers${mode === 'tripwire' ? ' (the 95% defaults too)' : ''}`;
    rows.push(`  ${'credits'.padEnd(width)}  ${known}`);
  }

  const out = ['Usage guard: limits for this session'];
  out.push(...rows);
  if (!lines.length && budgets.five_hour === null && budgets.seven_day === null) out.push(`No limits set. ${EXAMPLE}`);
  if (lines.some((l) => l.scope === 'launch') || budgets.five_hour !== null || budgets.seven_day !== null) {
    if (Object.keys(launch.limits).length) out.push('Lines set at launch go away when you resume without USAGE_GUARD_LIMIT (or USAGE_GUARD_SESSION_5H / _WEEK).');
  }
  const problems = [...(ctx.cfg.configError ? [ctx.cfg.configError] : []), ...(ctx.cfg.limitProblems || []).map((x) => `config.json: ${x}`), ...project.problems,
    ...launch.invalid.map((x) => `ignoring ${x.name}=${x.value}`)];
  if (problems.length) {
    out.push('Problems:');
    for (const x of problems) out.push(`  ${x}`);
  }
  return reply(out.join('\n'));
}

function passText(key, value, budget, isDefault) {
  if (isDefault) return `the default ${label(key)} stop (${value}%)`;
  if (budget && value === null) return `the ${label(key)} session budget`;
  const what = `the ${label(key)} limit (${value}%)`;
  return budget ? `${what} and the ${label(key)} session budget` : what;
}

function runContinue(ctx, { sessionId = null, all = false } = {}) {
  if (isClaude(ctx)) {
    return reply('Usage guard: continue must come from you, not from Claude. Type /credit-guard:continue in Claude Code, or run it in your own terminal.', 1);
  }
  const d = ctx.decision;
  if (d && d.verdict === 'block' && (d.stop === 'hard' || d.stop === 'credits')) {
    return reply(`Usage guard: this is a hard stop, so continue doesn't apply. ${d.message}${ctx.hint || ' To change a limit, use the limit command.'}`, 1);
  }
  const sid = sessionId || (all ? null : ctx.sessionId);
  if (!sid && !all) return reply('Usage guard: say which session. Example: continue <session-id>, or continue --all', 1);

  let results = [];
  const done = ctx.lock((fresh) => {
    results = [];
    let s = fresh;
    const ids = all ? Object.keys(s.sessions || {}).filter((id) => s.sessions[id] && s.sessions[id].stopped) : [sid];
    for (const id of ids) {
      const r = applyContinue(s, id, ctx.now);
      s = r.state;
      if (r.passed.length) results.push({ id, passed: r.passed, passes: s.sessions[id].passes });
    }
    return s;
  }, 3000);
  if (!done) return reply('Usage guard: state is busy; try again.', 1);
  if (!results.length) return reply('Usage guard: nothing to continue: no ask limit has stopped this session.');

  if (all) {
    return reply(`Usage guard: continuing in ${results.length} session${results.length === 1 ? '' : 's'} until their limits reset.`);
  }
  const { passed, passes } = results[0];
  const what = passed.map((x) => passText(x.key, x.value, x.budget, x.default)).join(' and ');
  const times = passed.map((x) => passes[x.key] && passes[x.key].resetsAt).filter((t) => typeof t === 'number');
  const until = times.length ? `it resets (${ctx.fmt(Math.min(...times))})` : 'it resets';
  const tripwire = passed.some((x) => x.default) && (!ctx.state || ctx.state.creditsOn !== false)
    ? ' The credit tripwire still stops at the first cent spent.' : '';
  return reply(`Usage guard: continuing past ${what} in this session until ${until}. Hard stops still apply.${tripwire}`);
}

const MAX_PAUSE_MIN = 7 * 24 * 60;

// "30m", "2h", "1h30m" or "1d" in minutes; null for any other word.
function parseDuration(word) {
  const m = /^(?:(\d{1,4})d)?(?:(\d{1,4})h)?(?:(\d{1,5})m)?$/i.exec(word || '');
  return m && word ? Number(m[1] || 0) * 1440 + Number(m[2] || 0) * 60 + Number(m[3] || 0) : null;
}

// /credit-guard:off and :on. off pauses the guard for this session (or with --all, for every
// session) until the matching on. Only a person may switch it off: from Claude Code's own
// shell tool (CLAUDECODE set) off is refused. on only makes the guard stricter, so it is not.
function pauseTarget(ctx, name, { sessionId = null, all = false, words = [] } = {}) {
  const lengths = name === 'off' ? words.map(parseDuration).filter((x) => x !== null) : [];
  if (lengths.length > 1 || lengths.some((x) => x < 1 || x > MAX_PAUSE_MIN)) {
    return { error: reply('Usage guard: say one length from 1m to 7d. Example: /credit-guard:off 30m', 1) };
  }
  const extra = (words || []).filter((w) => w !== '--all' && !(name === 'off' && parseDuration(w) !== null) && !(ctx.where === 'terminal' && w === sessionId));
  if (extra.length) return { error: reply(`Usage guard: unknown words "${extra.join(' ')}". Example: /credit-guard:${name} --all`, 1) };
  const sid = all ? null : sessionId || ctx.sessionId;
  if (!all && !sid) return { error: reply(`Usage guard: say which session. Example: ${name} <session-id>, or ${name} --all`, 1) };
  return { sid, all, until: lengths.length ? ctx.now + lengths[0] * 60e3 : null };
}

function runOff(ctx, opts = {}) {
  if (isClaude(ctx)) {
    return reply('Usage guard: off must come from you, not from Claude. Type /credit-guard:off in Claude Code, or run it in your own terminal.', 1);
  }
  const t = pauseTarget(ctx, 'off', opts);
  if (t.error) return t.error;
  const done = ctx.lock((fresh) => setPaused(fresh, { sessionId: t.sid, all: t.all, on: true, until: t.until }, ctx.now), 3000);
  if (!done) return reply('Usage guard: state is busy; try again.', 1);
  const early = t.until ? `${ctx.fmt(t.until)}, or until ` : '';
  if (t.all) return reply(`Usage guard: off everywhere until ${early}/credit-guard:on --all.`);
  const credits = done.creditsOn !== false ? ' Credit protection is off too.' : '';
  return reply(`Usage guard: off in this session until ${early}you type /credit-guard:on.${credits}`);
}

function runOn(ctx, opts = {}) {
  const t = pauseTarget(ctx, 'on', opts);
  if (t.error) return t.error;
  const done = ctx.lock((fresh) => setPaused(fresh, { sessionId: t.sid, all: t.all, on: false }, ctx.now), 3000);
  if (!done) return reply('Usage guard: state is busy; try again.', 1);
  if (t.all) return reply('Usage guard: on everywhere.');
  const still = pausedFor(done, t.sid, ctx.now);
  if (still && still.scope === 'all') return reply('Usage guard: the guard is off everywhere; type /credit-guard:on --all.', 1);
  return reply('Usage guard: on in this session.');
}

const SWITCH = { on: true, off: false };
const onOff = (v) => SWITCH[v];
const shownSwitch = (v) => (v ? 'on' : 'off');
const SETTINGS = {
  notify: { key: 'notify', read: onOff, show: shownSwitch, help: 'on or off: a desktop notification when work stops' },
  'heads-up': {
    key: 'heads_up_points',
    read: (v) => (v === 'off' ? 0 : /^\d{1,2}$/.test(v) ? Number(v) : undefined),
    show: (v) => (v > 0 ? String(v) : 'off'),
    help: 'warn this many points before a limit, or off',
  },
  style: { key: 'statusline_style', read: (v) => (STYLES.includes(v) ? v : undefined), show: String, help: 'rich or plain: how the status line looks' },
  model: { key: 'statusline_model', read: onOff, show: shownSwitch, help: 'on or off: the model name in the status line' },
};
const SET_EXAMPLE = 'Example: /credit-guard:set notify on';

function runSet(ctx, words) {
  const [name, value, ...rest] = words.map((w) => w.toLowerCase());
  if (!name) {
    const rows = Object.entries(SETTINGS).map(([n, s]) => `  ${n.padEnd(9)} ${s.show(ctx.cfg[s.key]).padEnd(6)} ${s.help}`);
    return reply(['Usage guard: settings', ...rows, SET_EXAMPLE].join('\n'));
  }
  const s = Object.hasOwn(SETTINGS, name) ? SETTINGS[name] : null;
  if (!s) return reply(`Usage guard: there is no such setting. Use ${Object.keys(SETTINGS).join(', ')}. ${SET_EXAMPLE}`, 1);
  const v = value === undefined ? undefined : s.read(value);
  if (v === undefined || rest.length) return reply(`Usage guard: ${name} takes ${s.help}. ${SET_EXAMPLE}`, 1);
  try {
    const done = withFileLock(path.join(ctx.p.dir, 'config.lock'), ctx.cfg.lock_stale_ms, 3000, () => { saveSetting(ctx.p.dir, s.key, v); return true; });
    if (!done) return reply('Usage guard: another command is running; try again.', 1);
  } catch (e) {
    return reply(`Usage guard: ${e.forUser ? e.message : `could not save (${e.code || e.message}); try again`}.`, 1);
  }
  return reply(`Usage guard: ${name} is ${s.show(v)}.`);
}

function continueCommand(env, sessionId) {
  return ackCommand(env).replace(/ ack$/, ` continue ${sessionId}`);
}

module.exports = { parseTyped, parseLimitCommand, runLimit, runLimits, runContinue, runOff, runOn, runSet, parseDuration, continueCommand };
