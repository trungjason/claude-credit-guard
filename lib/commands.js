'use strict';
// The limit, limits and continue commands. The same code answers a typed
// /credit-guard:<cmd> line in the prompt hook and a terminal run.
//
// Ctx = { cfg, p, env, now, fmt, state, sessionId, projectDir, model, lock, where, decision? }
//   lock(mutate, waitMs) runs mutate on fresh state under the state lock and saves it
//   (null when busy). where is 'hook' or 'terminal'. decision is the hook's live decision.
const { parseLimitWords, oneByOne, setLine, linesFor, globalLimits, creditMode, parseLaunch, budgetsFor, buildView, exampleFor, EXAMPLE, DEFAULT_HARD } = require('./limits');
const path = require('path');
const { STYLES, saveGlobalLimits, saveSetting, loadConfig } = require('./config');
const { withFileLock } = require('./state');
const { readProjectLimits, writeProjectLimits } = require('./project');
const { setSessionLine, sessionLimits, sessionSummary, updateSession, renewLine, passesOf, applyContinue, setPaused, pausedFor } = require('./session');
const { ageOf, runningWindow, ackCommand, dollars, freshCredits, endpointValidMs } = require('./decide');
const { windowKey, label, meantBy, modelMatches } = require('./meters');
const { shownPct } = require('./format');
const { cloudProvider } = require('./billing');
const { limitNotes, lineMark, notActing, nextVerdict, reasonOf } = require('./effect');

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
  if (r.several) return oneByOne(r.several, project ? ' --project' : session ? ` --session${sessionId ? ` ${sessionId}` : ''}` : '');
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

// What was set, with the value it replaces. was: the old value in the same place, if any.
function describe(parsed, was, session) {
  const { meter, slot, value, scope } = parsed;
  const where = SCOPE_WORDS[scope];
  if (meter === 'credits') {
    if (value === 'off') return 'Usage guard: credit protection is off: the guard no longer stops for usage credits.';
    if (value === 0) return 'Usage guard: credits set to stop work at the first cent spent.';
    const old = typeof was === 'number' && was > 0 && was !== value ? ` (was ${dollars(was * 100)})` : '';
    return `Usage guard: credit budget set to ${dollars(value * 100)} a month${old}.`;
  }
  if (value === 'off') {
    const what = slot === 'hard' ? 'hard stop' : 'ask limit';
    return `Usage guard: ${meterLabel(meter)} ${what} turned off (${where}).`;
  }
  if (slot === 'budget') {
    // Counted from the session's first budget in this window: say what that leaves.
    const used = session && typeof session.used === 'number' && session.used > 0 ? session.used : 0;
    return used ? `Usage guard: ${meterLabel(meter)} budget set: ${value} points (${where}): ${used.toFixed(1)} used, ${Math.max(0, value - used).toFixed(1)} left.`
      : `Usage guard: ${meterLabel(meter)} budget set: ${value} points from now (${where}).`;
  }
  const what = slot === 'hard' ? `hard stop at ${value}%` : `ask at ${value}%`;
  if (was === value) return `Usage guard: ${meterLabel(meter)} limit was already set: ${what} (${where}).`;
  return `Usage guard: ${meterLabel(meter)} limit set: ${what} (${where}${typeof was === 'number' ? `, was ${was}%` : ''}).`;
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
      const known = ['5h', 'week', ...models, 'credits'];
      const meant = meantBy(meter, known);
      return reply(`Usage guard: your account has no "${meter}" limit.${meant ? ` Did you mean ${meant}?` : ` Available: ${known.join(', ')}.`} ${exampleFor(meant || '5h')}`, 1);
    }
    const meant = models ? null : meantBy(meter, ['week', 'credits']);
    if (meant) return reply(`Usage guard: "${meter}" is not a limit. Did you mean ${meant}? ${exampleFor(meant)}`, 1);
    if (!models) notes += ` Usage guard couldn't check that your account reports a ${meter} limit.`;
  }

  if (isClaude(ctx) && loosens(ctx, parsed)) {
    return reply(`Usage guard: this would loosen a limit, so it must come from you, not from Claude: type ${asTyped(parsed)}`, 1);
  }

  const old = storedLimits(ctx, parsed)[meter];
  const was = old ? old[slot] : undefined;
  const storeOff = scope === 'global' && value === 'off' && (meter === 'credits' || (slot === 'hard' && (meter === '5h' || meter === 'week')));
  const nothing = value === 'off' && was === undefined && !storeOff;

  // One lock for both files: two commands at once must not undo each other.
  const lockFile = path.join(ctx.p.dir, 'config.lock');
  const saved = (fn) => withFileLock(lockFile, ctx.cfg.lock_stale_ms, 3000, () => { fn(); return true; });
  const busy = reply('Usage guard: another limit command is running; try again.', 1);
  let state = ctx.state || {};
  try {
    if (scope === 'global') {
      if (!saved(() => saveGlobalLimits(ctx.p.dir, (l) => setLine(l, meter, slot, value, { storeOff })))) return busy;
    } else if (scope === 'project') {
      if (!ctx.projectDir) return reply(`Usage guard: can't tell which project this is; run it from the project folder. Example: limit ${meter} 80 --project`, 1);
      if (!saved(() => writeProjectLimits(ctx.projectDir, (l) => setLine(l, meter, slot, value)))) return busy;
    } else {
      const sid = parsed.sessionId || ctx.sessionId;
      if (!sid) return reply('Usage guard: in a terminal, say which session. Example: limit 5h 80 --session <session-id>', 1);
      const done = ctx.lock((fresh) => {
        let next = setSessionLine(fresh, sid, meter, slot, value, ctx.now);
        // A budget counts from this moment, not from the next prompt.
        if (slot === 'budget' && value !== 'off') next = updateSession(next, sid, budgetsFor({ session: sessionLimits(next, sid) }), ctx.cfg, ctx.now);
        return next;
      }, 3000);
      if (!done) return reply('Usage guard: state is busy; try again. Example: limit 5h 80 --session', 1);
      state = done;
    }
  } catch (e) {
    if (e.forUser) return reply(`Usage guard: ${e.message}.`, 1);
    return reply(`Usage guard: could not save (${e.code || e.message}); try again. ${EXAMPLE}`, 1);
  }

  const target = parsed.sessionId || ctx.sessionId || null;
  if (slot === 'ask' && typeof value === 'number') {
    const only = scope === 'session' ? target : null;
    if (renewLine(state, only, meter, value, scope) !== state) state = ctx.lock((fresh) => renewLine(fresh, only, meter, value, scope), 3000) || state;
  }

  const isBase = ['5h', 'week', 'credits'].includes(meter);
  const cfg = loadConfig(ctx.p.dir);
  const viewFor = (model) => buildView({
    state, cfg, sessionId: target, model,
    project: readProjectLimits(ctx.projectDir).limits, launch: parseLaunch(ctx.env || {}).limits,
  });
  const view = viewFor(ctx.model);
  const extra = limitNotes({
    state, cfg, now: ctx.now, fmt: ctx.fmt || String, view, sid: target, parsed, was,
    lines: isBase ? view.lines : viewFor({ id: meter, name: null }).lines, // every line for this meter
    applies: isBase || modelMatches(meter, ctx.model),
    pause: pausedFor(state, target, ctx.now),
    off: ctx.where === 'hook' && !!ctx.env && ctx.env.USAGE_GUARD_OFF === '1',
    cloud: ctx.where === 'hook' ? cloudProvider(ctx.env || {}) : null,
    command: (words) => (ctx.where === 'hook' ? `/credit-guard:limit ${words}` : `limit ${words}`.replace(/--session$/, `--session ${target}`)),
  });
  if (extra.length) notes += ` ${extra.join(' ')}`;
  const what = `${meterLabel(meter)} ${slot === 'hard' ? 'hard stop' : slot === 'budget' ? 'budget' : 'ask limit'}`;
  const session = slot === 'budget' && target ? sessionSummary(state, target, view.budgets, cfg, ctx.now)[windowKey(meter)] : null;
  return reply((nothing ? `Usage guard: no ${what} was set (${SCOPE_WORDS[scope]}), so nothing changed.` : describe(parsed, was, session)) + notes);
}

const ROW_LABEL = (key) => (key === 'five_hour' ? '5-hour' : key === 'seven_day' ? 'weekly' : label(key).replace(/ weekly$/, ''));
const WHERE_SHORT = { global: 'everywhere', project: 'this project', session: 'this session', launch: 'set at launch' };

function lineText(l, mark = '') {
  if (l.scope === 'default') return `stop at ${l.value}% (built-in, continue works)${mark && `: ${mark}`}`;
  return `${l.kind === 'hard' ? 'hard stop' : 'ask'} at ${l.value}% (${WHERE_SHORT[l.scope] || l.scope})${mark && `: ${mark}`}`;
}

function runLimits(ctx) {
  const state = ctx.state || {};
  const project = readProjectLimits(ctx.projectDir);
  const launch = parseLaunch(ctx.env || {});
  const session = sessionLimits(state, ctx.sessionId);
  const lines = linesFor({ global: globalLimits(ctx.cfg), project: project.limits, session, launch: launch.limits, creditsOn: state.creditsOn, creditMode: creditMode(ctx.cfg) });
  const budgets = budgetsFor({ session, launch: launch.limits });

  const r = state.readings && state.readings.endpoint;
  const pause = pausedFor(state, ctx.sessionId, ctx.now);
  const elsewhere = ctx.where === 'hook' ? notActing({ off: !!ctx.env && ctx.env.USAGE_GUARD_OFF === '1', cloud: cloudProvider(ctx.env || {}) }) : null;
  const seen = { state, cfg: ctx.cfg, now: ctx.now, acting: !pause && !elsewhere, view: { lines, budgets, passes: passesOf(state, ctx.sessionId) } };
  const keys = ['five_hour', 'seven_day', ...Object.keys((r && r.models) || {})];
  for (const l of lines) if (!keys.includes(l.key)) keys.push(l.key);

  // A model's lines act only in sessions that use it.
  const applies = (l) => l.key === 'five_hour' || l.key === 'seven_day' || modelMatches(l.key, ctx.model);
  const rows = [];
  const width = Math.max(...keys.map((k) => ROW_LABEL(k).length));
  for (const key of keys) {
    const eff = runningWindow(state, key, ctx.cfg, ctx.now);
    const pct = eff.status === 'known' ? shownPct(eff.pct, lines.filter((l) => l.key === key).map((l) => l.value)) : '?';
    const parts = lines.filter((l) => l.key === key).sort((a, b) => a.value - b.value).map((l) => lineText(l, applies(l) ? lineMark(l, seen) : ''));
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

  const waiting = state.creditsOn === false && creditMode(ctx.cfg) === 'budget';
  if (waiting) rows.push(`  ${'credits'.padEnd(width)}  off on your account · budget ${dollars(globalLimits(ctx.cfg).credits.hard * 100)} a month starts when they are on`);

  const out = ['Usage guard: limits for this session'];
  if (pause) out.push(`The guard is off ${pause.scope === 'all' ? 'everywhere' : 'in this session'}${pause.until ? ` until ${ctx.fmt(pause.until)}` : ''}.`);
  if (elsewhere) out.push(elsewhere);
  if (seen.acting && !rows.some((r2) => r2.includes(': stopping now'))) {
    // Stops that belong to no line: credits, a session budget, usage that can't be confirmed.
    const view = buildView({ state, cfg: ctx.cfg, sessionId: ctx.sessionId, project: project.limits, launch: launch.limits, model: ctx.model });
    const d = nextVerdict({ state, cfg: ctx.cfg, now: ctx.now, fmt: ctx.fmt, view, sid: ctx.sessionId });
    if (d.verdict === 'block') out.push(`Work is stopped right now: ${reasonOf(d)}.`);
  }
  out.push(...rows);
  if (!lines.length && budgets.five_hour === null && budgets.seven_day === null && creditMode(ctx.cfg) !== 'budget') out.push(`No limits set. ${EXAMPLE}`);
  if (lines.some((l) => l.scope === 'launch') || budgets.five_hour !== null || budgets.seven_day !== null) {
    if (Object.keys(launch.limits).length) out.push('Lines set at launch go away when you resume without USAGE_GUARD_LIMIT (or USAGE_GUARD_SESSION_5H / _WEEK).');
  }
  const problems = [...(ctx.cfg.configError ? [ctx.cfg.configError] : []), ...(ctx.cfg.limitProblems || []).map((x) => `config.json: ${x}`), ...project.problems,
    ...launch.invalid.map((x) => (x.unknown ? `${x.name} isn't a setting; ignored` : `ignoring ${x.name}=${x.value}`))];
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
    return reply(`Usage guard: this is a hard stop, so continue doesn't apply. ${d.message.replace(/^Usage guard: /, '').replace(/^./, (c) => c.toUpperCase())}${ctx.hint || ' To change a limit, use the limit command.'}`, 1);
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
  const timeOf = (x) => (passes[x.key] && typeof passes[x.key].resetsAt === 'number' ? ctx.fmt(passes[x.key].resetsAt) : null);
  const name = (x) => passText(x.key, x.value, x.budget, x.default);
  const tripwire = passed.some((x) => x.default) && (!ctx.state || ctx.state.creditsOn !== false)
    ? ' The credit tripwire still stops at the first cent spent.' : '';
  if (passed.length > 1) {
    const each = passed.map((x) => `${name(x)} until ${timeOf(x) || 'it resets'}`).join(' and ');
    return reply(`Usage guard: in this session, continuing past ${each}. Hard stops still apply.${tripwire}`);
  }
  const at = timeOf(passed[0]);
  return reply(`Usage guard: continuing past ${name(passed[0])} in this session until it resets${at ? ` (${at})` : ''}. Hard stops still apply.${tripwire}`);
}

const MAX_PAUSE_MIN = 7 * 24 * 60;

// "30m", "2h", "1h30m", "1.5h" or "1d" in minutes; null for any other word.
function parseDuration(word) {
  const m = /^(?:(\d{1,4}(?:\.\d{1,3})?)d)?(?:(\d{1,4}(?:\.\d{1,3})?)h)?(?:(\d{1,5}(?:\.\d{1,3})?)m)?$/i.exec(word || '');
  return m && word ? Number(m[1] || 0) * 1440 + Number(m[2] || 0) * 60 + Number(m[3] || 0) : null;
}

// "30 m", "45 minutes" and "2hours" as one short word each.
function tidyDurations(words) {
  return (words || []).join(' ').replace(/(\d)\s*(days?|d|hours?|hrs?|h|minutes?|mins?|m)(?=\s|$)/gi, (_, n, unit) => n + unit[0].toLowerCase()).split(/\s+/).filter(Boolean);
}
const BARE_NUMBER = /^\d{1,5}(\.\d+)?$/;

// /credit-guard:off and :on. off pauses the guard for this session (or with --all, for every
// session) until the matching on. Only a person may switch it off: from Claude Code's own
// shell tool (CLAUDECODE set) off is refused. on only makes the guard stricter, so it is not.
function pauseTarget(ctx, name, { sessionId = null, all = false, words = [] } = {}) {
  if (name === 'off' && words.some((w) => BARE_NUMBER.test(w))) {
    const n = words.find((w) => BARE_NUMBER.test(w));
    return { error: reply(`Usage guard: ${n} what? Say m, h or d. Example: /credit-guard:off ${n}m`, 1) };
  }
  const lengths = name === 'off' ? words.map(parseDuration).filter((x) => x !== null) : [];
  if (lengths.length > 1 || lengths.some((x) => x < 1 || x > MAX_PAUSE_MIN)) {
    return { error: reply('Usage guard: say one length from 1m to 7d. Example: /credit-guard:off 30m', 1) };
  }
  const extra = (words || []).filter((w) => w !== '--all' && !(name === 'off' && parseDuration(w) !== null) && !(ctx.where === 'terminal' && w === sessionId));
  if (extra.length) return { error: reply(`Usage guard: unknown words "${extra.join(' ')}". Example: /credit-guard:${name}${name === 'off' ? ' 30m' : ''}`, 1) };
  const sid = all ? null : sessionId || ctx.sessionId;
  if (!all && !sid) return { error: reply(`Usage guard: say which session. Example: ${name} <session-id>, or ${name} --all`, 1) };
  return { sid, all, until: lengths.length ? ctx.now + lengths[0] * 60e3 : null };
}

function runOff(ctx, opts = {}) {
  if (isClaude(ctx)) {
    return reply('Usage guard: off must come from you, not from Claude. Type /credit-guard:off in Claude Code, or run it in your own terminal.', 1);
  }
  const t = pauseTarget(ctx, 'off', { ...opts, words: tidyDurations(opts.words) });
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
  let before = null;
  const done = ctx.lock((fresh) => {
    before = t.all ? !!(fresh.paused && fresh.paused.all) || Object.values(fresh.sessions || {}).some((e) => e && e.paused) : !!pausedFor(fresh, t.sid, ctx.now);
    return setPaused(fresh, { sessionId: t.sid, all: t.all, on: false }, ctx.now);
  }, 3000);
  if (!done) return reply('Usage guard: state is busy; try again.', 1);
  if (ctx.where === 'hook' && ctx.env && ctx.env.USAGE_GUARD_OFF === '1') {
    return reply('Usage guard: still off in this session, because USAGE_GUARD_OFF is set. Start Claude Code without it.', 1);
  }
  if (t.all) return reply(before ? 'Usage guard: on everywhere.' : 'Usage guard: it was already on everywhere.');
  const still = pausedFor(done, t.sid, ctx.now);
  if (still && still.scope === 'all') return reply('Usage guard: the guard is off everywhere; type /credit-guard:on --all.', 1);
  return reply(before ? 'Usage guard: on in this session.' : 'Usage guard: it was already on in this session.');
}

const SWITCH = { on: true, yes: true, true: true, off: false, no: false, false: false };
const onOff = (v) => (Object.hasOwn(SWITCH, v) ? SWITCH[v] : undefined);
const shownSwitch = (v) => (v ? 'on' : 'off');
const SETTINGS = {
  notify: { key: 'notify', read: onOff, show: shownSwitch, takes: 'on or off', example: 'on', help: 'on or off: a desktop notification when work stops' },
  'heads-up': {
    key: 'heads_up_points',
    read: (v) => (SWITCH[v] === false ? 0 : /^\d{1,2}%?$/.test(v) ? parseInt(v, 10) : undefined),
    takes: 'a number of points from 1 to 99, or off',
    example: '10',
    show: (v) => (v > 0 ? String(v) : 'off'),
    help: 'warn this many points before a limit, or off',
  },
  style: { key: 'statusline_style', read: (v) => (STYLES.includes(v) ? v : undefined), show: String, takes: 'rich or plain', example: 'plain', help: 'rich or plain: how the status line looks' },
  model: { key: 'statusline_model', read: onOff, show: shownSwitch, takes: 'on or off', example: 'off', help: 'on or off: the model name in the status line' },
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
  if (v === undefined || rest.length) return reply(`Usage guard: ${name} takes ${s.takes}. Example: /credit-guard:set ${name} ${s.example}`, 1);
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

module.exports = { parseTyped, parseLimitCommand, runLimit, runLimits, runContinue, runOff, runOn, runSet, parseDuration, tidyDurations, continueCommand };
