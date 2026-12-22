#!/usr/bin/env node
'use strict';
// Usage guard: stops Claude Code before plan limits spill into usage credits.
// Modes: hook | statusline | status | limit | limits | continue | off | on | ack | doctor | set. See README.md and
// docs/superpowers/specs/2026-12-02-claude-credit-guard-design.md.
const fs = require('fs');
const path = require('path');
const { loadConfig, paths, ENDPOINT } = require('./lib/config');
const { readState, writeState, tryLock, log } = require('./lib/state');
const { parseEndpoint, parseStatusline, parseStatuslineMeta, readToken, fetchUsage } = require('./lib/sources');
const { applyReading, ack, effectiveWindow, needsRefresh, linePassed, decide, defaultView, dollars, capMode, capStop, ackCommand } = require('./lib/decide');
const { formatReset, blockOutput, statusLineText, shownPct } = require('./lib/format');
const { prune, hasCaps, sessionLimits, updateSession, sessionVerdict, sessionSummary, recordStop, recordModel, modelOf, modelFromHook, pausedFor } = require('./lib/session');
const { buildView, parseLaunch, globalLimits } = require('./lib/limits');
const { projectDirFor, readProjectLimits } = require('./lib/project');
const { lastModel } = require('./lib/transcript');
const { label, meterOf, normalizeMeter } = require('./lib/meters');
const { cloudProvider, otherLogin } = require('./lib/billing');
const { protectedCall } = require('./lib/protect');
const { pluginEnv, syncRuntime, packageVersion, ownVersion, compareVersions } = require('./lib/runtime');
const { parseTyped, parseLimitCommand, runLimit, runLimits, runContinue, runOff, runOn, runSet, parseDuration, tidyDurations, continueCommand } = require('./lib/commands');
const { headsUp } = require('./lib/pace');
// The hook runs twice per tool call, so what most calls don't use (the proxy, the doctor, the
// status line, notifications) is loaded where it's needed.

const HOOK_EVENTS = new Set(['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'SessionStart', 'PostModelSwitch']);
const MODEL_EVENTS = new Set(['SessionStart', 'PostModelSwitch']);
const BACKOFF_MAX_MS = 300000;
const RETRY_AFTER_MAX_MS = 1800000; // a server asking for more is asked again after this
const out = (stdout = '', exitCode = 0, stderr = '') => ({ stdout, stderr, exitCode });

// view: the lines that apply to the calling session; undefined means the default view.
async function refreshIfNeeded(state, cfg, p, nowMs, fetchImpl, force = false, tokenOpts = {}, view = undefined) {
  const ttl = cfg.endpoint_ttl_s * 1000;
  const throttled = () => (state.lastAttemptAt && nowMs - state.lastAttemptAt < ttl && nowMs >= state.lastAttemptAt)
    || (typeof state.backoffUntil === 'number' && nowMs < state.backoffUntil && state.backoffUntil - nowMs <= RETRY_AFTER_MAX_MS);
  if (!force && (!needsRefresh(state, cfg, nowMs, view) || throttled())) return state;
  const release = tryLock(p.lock, cfg.lock_stale_ms, Date.now());
  if (!release) return state;
  try {
    state = readState(p.state); // another session may have refreshed meanwhile
    if (!force && (!needsRefresh(state, cfg, nowMs, view) || throttled())) return state;
    state = { ...state, lastAttemptAt: nowMs };
    const failedBefore = state.failStreak || 0;
    let note = '';
    const t = readToken(p.credentials, nowMs, { service: p.keychainService, ...tokenOpts });
    if (t.error) {
      state.lastError = t.error;
    } else {
      const r = await fetchUsage({ endpoint: ENDPOINT, token: t.token, timeoutMs: cfg.timeout_ms, fetchImpl });
      if (r.error) {
        state.lastError = r.error;
        if (r.error === 'http-429') {
          // Rate limited: honour Retry-After, else double the wait each time, up to 5 minutes.
          // The count stops at the step where the wait first reaches the cap, so a long streak
          // doesn't take as many successes to ease back.
          const top = Math.max(1, Math.ceil(Math.log2(BACKOFF_MAX_MS / ttl)) + 1);
          const count = Math.min((state.backoffCount || 0) + 1, top);
          const wait = r.retryAfterS ? Math.min(r.retryAfterS * 1000, RETRY_AFTER_MAX_MS) : Math.min(ttl * 2 ** (count - 1), BACKOFF_MAX_MS);
          state.backoffCount = count;
          state.backoffUntil = nowMs + wait;
        }
        if (r.retryAfterS) note = ` (retry-after ${r.retryAfterS}s)`;
      } else {
        // Ease off one step per success: snapping back to the shortest wait gets refused again.
        state.backoffCount = Math.max(0, (state.backoffCount || 0) - 1);
        state.backoffUntil = null;
        const reading = parseEndpoint(r.body, nowMs);
        if (reading) state = applyReading(state, reading, 'endpoint', cfg);
        else state.lastError = 'unknown-shape';
      }
    }
    if (state.lastError) {
      state.failStreak = failedBefore + 1;
      log(p.log, `refresh failed: ${state.lastError}${note}`);
    } else {
      state.failStreak = 0;
      if (failedBefore > 0) log(p.log, `refresh ok after ${failedBefore} failures`);
    }
    // A failed write must not turn a correct decision into an error-allow:
    // keep going with the in-memory state.
    try { writeState(p.state, state); } catch (e) { log(p.log, `ERROR write: ${e.code || e.message}`); }
    return state;
  } finally {
    release();
  }
}

// Every state writer holds the refresh lock and re-reads state under it, so no writer
// overwrites another's update. mutate(freshState) returns the state to write.
// Returns null if the lock could not be taken within waitMs (default: don't wait).
function withLock(ctx, mutate, waitMs = 0) {
  let release = tryLock(ctx.p.lock, ctx.cfg.lock_stale_ms, Date.now());
  const deadline = Date.now() + waitMs;
  while (!release && Date.now() < deadline) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    release = tryLock(ctx.p.lock, ctx.cfg.lock_stale_ms, Date.now());
  }
  if (!release) return null;
  try {
    const next = mutate(readState(ctx.p.state));
    if (next.sessions) next.sessions = prune(next.sessions, ctx.now);
    writeState(ctx.p.state, next);
    return next;
  } finally {
    release();
  }
}

// Everything the guard knows about one session at this moment: the lines that apply to it
// (the view) and the decision. Used by the hook and by a typed continue.
async function evaluate(ctx, ev, opts = {}) {
  let state = readState(ctx.p.state);
  const sid = ev.session_id ? String(ev.session_id) : null;
  const projectDir = projectDirFor({ env: ctx.env, ev });
  const project = readProjectLimits(projectDir);
  const launch = parseLaunch(ctx.env);
  // How often to ask the usage address depends on this session's lines (project, model…).
  const before = buildView({ state, cfg: ctx.cfg, sessionId: sid, project: project.limits, launch: launch.limits, model: modelOf(state, sid) });
  state = await refreshIfNeeded(state, ctx.cfg, ctx.p, ctx.now, ctx.fetchImpl, false, ctx.tokenOpts, before);
  let model = modelOf(state, sid);
  const viewFor = (m) => buildView({ state, cfg: ctx.cfg, sessionId: sid, project: project.limits, launch: launch.limits, model: m });
  let view = viewFor(model);
  // Model unknown and a model line at its stop: the transcript names the model.
  const atStop = (lines) => lines.filter((l) => {
    const e = effectiveWindow(state, l.key, ctx.cfg, ctx.now);
    return e.status === 'known' && e.pct >= l.value;
  });
  if (!model && atStop(view.unknownModelLines).length && ev.transcript_path) {
    const id = lastModel(ev.transcript_path);
    if (id) {
      model = { id, name: null };
      if (sid) {
        try { withLock(ctx, (fresh) => recordModel(fresh, sid, model, ctx.now), 500); } catch (e) { log(ctx.p.log, `ERROR write: ${e.code || e.message}`); }
      }
      view = viewFor(model);
    }
  }
  const caps = view.budgets;
  let sessionRecorded = false;
  if (hasCaps(caps) && sid && !opts.noSessionWrite) {
    // Record or rebase this session's baseline. If the lock stays busy, skip the
    // session check for this call; the next hook records it.
    try {
      const next = withLock(ctx, (fresh) => updateSession(fresh, sid, caps, ctx.cfg, ctx.now), 500);
      if (next) { state = { ...state, sessions: next.sessions }; sessionRecorded = true; }
    } catch (e) {
      log(ctx.p.log, `ERROR write: ${e.code || e.message}`);
    }
  }
  let d = decide(state, ctx.cfg, ctx.now, ctx.fmt, view);
  if (sessionRecorded && (d.verdict !== 'block' || d.stop === 'ask')) {
    const sv = sessionVerdict(state, sid, caps, ctx.cfg, ctx.now, ctx.fmt);
    if (sv.verdict === 'block') d = d.verdict === 'block' ? { ...d, budgets: sv.budgets } : sv;
  }
  return { state, sid, projectDir, project, launch, model, view, d, unknownAtStop: atStop(view.unknownModelLines) };
}

// Ask stops are remembered so that a continue knows what to pass.
function recordAskStop(ctx, e) {
  if (!e.sid || e.d.verdict !== 'block' || (e.d.stop !== 'ask' && e.d.stop !== 'default')) return;
  try {
    withLock(ctx, (fresh) => recordStop(fresh, e.sid, { reached: e.d.reached || [], budgets: e.d.budgets || [] }, ctx.now), 500);
  } catch (err) {
    log(ctx.p.log, `ERROR write: ${err.code || err.message}`);
  }
}

// The way out of a stop, appended to its message: every stop names a command the user can
// type in Claude Code (the hook answers it, so no usage is spent).
function wayOut(ctx, e) {
  const d = e.d;
  const plugin = !!pluginEnv(ctx.env);
  const sid = e.sid || '<session-id>';
  const ackCmd = ackCommand(ctx.env);
  const base = ackCmd.replace(/ ack$/, '');
  // Slash commands exist only in the plugin. A manual install gets terminal commands.
  const off = plugin ? 'type /credit-guard:off' : `run ${base} off ${sid} in a terminal`;
  const limit = (words) => (plugin ? `type /credit-guard:limit ${words}` : `run ${base} limit ${words} in a terminal`);
  if (d.cause === 'tripwire') {
    return plugin ? ` Check your spend, then type /credit-guard:ack (in a terminal: ${ackCmd}). Or ${off}.`
      : ` Check your spend, then run ${ackCmd} in a terminal. Or ${off}.`;
  }
  if (d.cause === 'budget') return ` To raise it, ${limit('credits <dollars>')}. Or ${off}.`;
  if (d.cause === 'unconfirmed') return ` It clears when usage can be read again. To pause the guard, ${off}.`;
  if (d.stop === 'hard' && d.line) {
    const m = meterOf(d.line.key);
    if (d.line.scope === 'launch') return ` It was set at launch (USAGE_GUARD_LIMIT): start Claude Code without it, or ${off}.`;
    const scope = d.line.scope === 'project' ? ' --project' : d.line.scope === 'session' ? (plugin ? ' --session' : ` --session ${sid}`) : '';
    return ` To change it, ${limit(`${m} off --hard${scope}`)} (or a higher number). Or ${off}.`;
  }
  const cmd = continueCommand(ctx.env, sid);
  let hint = plugin
    ? ` Type /credit-guard:continue to use the rest in this session, or /credit-guard:off to pause the guard. (In a terminal: ${cmd}.)`
    : ` To use the rest in this session, run ${cmd} in a terminal. To pause the guard, run ${base} off ${sid}.`;
  const keys = (d.reached || []).map((r) => r.key);
  if (keys.some((k) => k !== 'five_hour' && k !== 'seven_day')) hint += ' Or switch model with /model.';
  return hint;
}

const CHANGE_HINT = 'To change one, type /credit-guard:limit <5h|week|fable|credits> <number|off> [--hard] [--project|--session].';

// The limits table, as /credit-guard:limits shows it.
async function limitsReply(ctx, base, sid) {
  let state = readState(ctx.p.state);
  state = await refreshIfNeeded(state, ctx.cfg, ctx.p, ctx.now, ctx.fetchImpl, false, ctx.tokenOpts);
  return runLimits({ ...base, state, model: modelOf(state, sid) });
}

// Messages say "Example: limit 5h 80", which is the terminal form. Typed in Claude Code it
// needs the /credit-guard: prefix, or it goes to Claude as a plain prompt.
const typedForm = (text) => text.replace(/(Example: |^)limit /gm, '$1/credit-guard:limit ');

// True when settings.json also runs the manual install's hook next to this copy.
function manualInstallToo(ctx) {
  const { readJsonObject } = require('./lib/files');
  const { guardCommands, hasGuardHook } = require('./lib/settings');
  const other = path.join(ctx.p.configDir, 'claude-credit-guard');
  if (path.resolve(other) === path.resolve(ctx.p.dir)) return false;
  const { raw } = readJsonObject(path.join(ctx.p.configDir, 'settings.json'));
  const groups = Object.values((raw && raw.hooks) || {}).filter((g) => Array.isArray(g) && g.every((x) => x && Array.isArray(x.hooks)));
  return groups.some((g) => hasGuardHook(g, guardCommands(other).hook));
}

async function doctorReply(ctx, ev) {
  const e = await evaluate(ctx, ev, { noSessionWrite: true });
  const newer = compareVersions(ctx.version, e.state.newestVersion) < 0;
  return require('./lib/doctor').runDoctor({
    state: e.state, cfg: ctx.cfg, now: ctx.now, fmt: ctx.fmt, view: e.view,
    launchInvalid: e.launch.invalid, projectProblems: e.project.problems,
    pause: pausedFor(e.state, e.sid, ctx.now), off: ctx.env.USAGE_GUARD_OFF === '1',
    cloud: cloudProvider(ctx.env), login: otherLogin(ctx.env), proxy: ctx.proxy && require('./lib/proxy').describeProxy(ctx.proxy),
    version: ctx.version, newest: newer ? e.state.newestVersion : null, twoGuards: manualInstallToo(ctx),
    inSession: ctx.where === 'hook',
    decision: e.d.verdict === 'block' ? { ...e.d, message: e.d.message + wayOut(ctx, e) } : e.d,
  });
}

// Words after a command that takes none: an option it doesn't have here, or a message.
function aboutExtraWords(ctx, { cmd, words }) {
  if (cmd === 'continue' && words.length === 1) {
    if (words[0] === '--all') return `Typed here, continue is for only this session. For every stopped one, run ${continueCommand(ctx.env, '--all')} in a terminal.`;
    if (normalizeMeter(words[0])) return 'It takes no meter name: it covers every limit that stopped this session.';
  }
  return 'The text after the command was not sent to Claude. Send it as its own message.';
}

const IGNORES_WORDS = new Set(['continue', 'ack', 'limits', 'doctor']);

// A typed /credit-guard:limit, :limits or :continue line, answered by the hook itself.
async function typedCommand(ctx, ev, typed) {
  const lock = (mutate, waitMs) => withLock(ctx, mutate, waitMs);
  const sid = ev.session_id ? String(ev.session_id) : null;
  const base = { ...ctx, lock, where: 'hook', sessionId: sid, projectDir: projectDirFor({ env: ctx.env, ev }) };
  let r;
  if (typed.cmd === 'continue') {
    const e = await evaluate(ctx, ev);
    recordAskStop(ctx, e);
    const hint = e.d.verdict === 'block' ? wayOut(ctx, e) : '';
    r = runContinue({ ...base, state: readState(ctx.p.state), model: e.model, decision: e.d, hint }, { sessionId: sid });
  } else if (typed.cmd === 'ack') {
    r = await runAck(ctx);
  } else if (typed.cmd === 'doctor') {
    r = await doctorReply(base, ev);
  } else if (typed.cmd === 'set') {
    r = runSet(base, typed.words);
  } else if (typed.cmd === 'off' || typed.cmd === 'on') {
    const run = typed.cmd === 'off' ? runOff : runOn;
    r = run({ ...base, state: readState(ctx.p.state) }, { sessionId: sid, all: typed.words.includes('--all'), words: typed.words });
  } else if (typed.cmd === 'limits' || !typed.words.length) {
    // A bare /credit-guard:limit is what Enter sends after picking it from the menu.
    r = await limitsReply(ctx, base, sid);
    if (typed.cmd === 'limit') r = { ...r, text: `${r.text}\n${CHANGE_HINT} Example: /credit-guard:limit week 95` };
  } else {
    let state = readState(ctx.p.state);
    state = await refreshIfNeeded(state, ctx.cfg, ctx.p, ctx.now, ctx.fetchImpl, false, ctx.tokenOpts);
    // As in evaluate: with no model recorded, the transcript names it.
    const id = modelOf(state, sid) || !ev.transcript_path ? null : lastModel(ev.transcript_path);
    r = runLimit({ ...base, state, model: modelOf(state, sid) || (id ? { id, name: null } : null) }, parseLimitCommand(typed.words));
  }
  if (IGNORES_WORDS.has(typed.cmd) && typed.words.length) r = { ...r, text: `${r.text}\n${aboutExtraWords(ctx, typed)}` };
  log(ctx.p.log, `COMMAND ${typed.cmd} ${typed.words.join(' ')} -> ${r.exitCode}`);
  return out(JSON.stringify(blockOutput('UserPromptSubmit', typedForm(r.text), { answered: true })));
}

function launchWarnings(invalid) {
  return invalid.map((x) => (x.unknown
    ? `Usage guard: ${x.name} isn't a setting, so it is ignored. To set limits at launch: USAGE_GUARD_LIMIT="5h 80, week 90".`
    : x.name === 'USAGE_GUARD_LIMIT'
    ? `Usage guard: ignoring "${x.value}" in USAGE_GUARD_LIMIT (example: USAGE_GUARD_LIMIT="5h 80, week 90").`
    : `Usage guard: ignoring ${x.name}=${x.value} (must be a number above 0 and at most 100).`));
}

// The newest guard version any session has run. A session keeps the hooks of the version it
// started with, so an older one tells the user to reload.
function noteVersion(ctx) {
  try {
    if (compareVersions(ctx.version, readState(ctx.p.state).newestVersion) <= 0) return;
    withLock(ctx, (fresh) => (compareVersions(ctx.version, fresh.newestVersion) > 0 ? { ...fresh, newestVersion: ctx.version } : fresh), 500);
  } catch (err) {
    log(ctx.p.log, `ERROR write: ${err.code || err.message}`);
  }
}

function reloadHint(ctx, state) {
  const newest = state && state.newestVersion;
  return compareVersions(ctx.version, newest) < 0
    ? ` This session runs credit-guard ${ctx.version}, but ${newest} is installed: type /reload-plugins first.` : '';
}

// Paused by /credit-guard:off: allow. A pause everywhere is easy to forget, so each session
// is reminded once.
function pausedReminder(ctx, ev, pause) {
  if (pause.scope !== 'all') return out();
  const key = `paused:${pause.at}:${ev.session_id || 'unknown'}`;
  let first = false;
  try {
    withLock(ctx, (fresh) => {
      first = !fresh.warned.includes(key);
      return first ? { ...fresh, warned: [...fresh.warned, key] } : fresh;
    }, 500);
  } catch (err) {
    log(ctx.p.log, `ERROR write: ${err.code || err.message}`);
  }
  if (!first) return out();
  return out(JSON.stringify({ systemMessage: `Usage guard is off everywhere since ${ctx.fmt(pause.at)}${pause.until ? `, until ${ctx.fmt(pause.until)}` : ''}. /credit-guard:on --all turns it back on.` }));
}

// One desktop notification per stop. Not for a prompt just typed: that user is at the screen.
function notifyStop(ctx, e) {
  const d = e.d;
  const at = d.line || (d.reached && d.reached[0]) || {};
  const key = `notified:${e.sid || 'unknown'}:${d.cause}:${at.key || ''}:${at.value || ''}:${Math.floor(ctx.now / 3600e3)}`;
  if (readState(ctx.p.state).warned.includes(key)) return;
  try {
    withLock(ctx, (fresh) => ({ ...fresh, warned: [...fresh.warned, key] }), 500);
    ctx.notify({ title: 'Claude Code stopped', body: d.message });
  } catch (err) {
    log(ctx.p.log, `ERROR notify: ${err.code || err.message}`);
  }
}

// Shows each kind of warning once per session, so a small one doesn't use up the only chance to
// report a serious one later. Null when every kind was already shown.
function warnOnce(ctx, sessionId, warnings) {
  const keyOf = (w) => `${sessionId || 'unknown'}:${w.kind}`;
  const { warned } = readState(ctx.p.state);
  const news = warnings.filter((w) => !warned.includes(keyOf(w)));
  if (!news.length) return null;
  const keys = [...new Set(news.map(keyOf))];
  try {
    withLock(ctx, (fresh) => ({ ...fresh, warned: [...fresh.warned.filter((x) => !keys.includes(x)), ...keys] }));
  } catch (err) {
    log(ctx.p.log, `ERROR write: ${err.code || err.message}`);
  }
  const text = news.map((w) => w.text).join(' ');
  log(ctx.p.log, `WARN ${sessionId || 'unknown'} ${text}`);
  return out(JSON.stringify({ systemMessage: text }));
}

const NOTE = 'Usage guard: installed, but no limits are set for this account. Run /credit-guard:setup to set one.';

async function hookMode(io, ctx) {
  let ev;
  try {
    ev = JSON.parse(io.stdin);
  } catch {
    return out();
  }
  if (!ev || !HOOK_EVENTS.has(ev.hook_event_name)) return out();
  try {
    if (MODEL_EVENTS.has(ev.hook_event_name)) {
      // These events only tell the guard which model the session uses. They never block.
      const m = modelFromHook(ev);
      if (m && ev.session_id) withLock(ctx, (fresh) => recordModel(fresh, String(ev.session_id), m, ctx.now), 500);
      return out();
    }
    if (ev.hook_event_name === 'UserPromptSubmit' || ev.hook_event_name === 'PreToolUse') noteVersion(ctx);
    const typed = ev.hook_event_name === 'UserPromptSubmit' ? parseTyped(ev.prompt) : null;
    if (typed) return await typedCommand(ctx, ev, typed);
    if (ctx.env.USAGE_GUARD_OFF === '1') {
      // A repo's settings file can set this too, so it isn't left unsaid.
      if (ev.hook_event_name !== 'UserPromptSubmit') return out();
      return warnOnce(ctx, ev.session_id, [{ kind: 'off-env', text: 'Usage guard: off in this session, because USAGE_GUARD_OFF is set.' }]) || out();
    }
    if (ev.hook_event_name === 'PreToolUse') {
      const plugin = pluginEnv(ctx.env);
      const reason = protectedCall(ev, { dir: ctx.p.dir, root: plugin && plugin.root, projectDir: projectDirFor({ env: ctx.env, ev }) });
      if (reason) {
        log(ctx.p.log, `REFUSED ${ev.tool_name} ${reason}`);
        return out(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }));
      }
    }
    const pause = pausedFor(readState(ctx.p.state), ev.session_id ? String(ev.session_id) : null, ctx.now);
    if (pause) return pausedReminder(ctx, ev, pause);
    const cloud = cloudProvider(ctx.env);
    if (cloud) {
      return warnOnce(ctx, ev.session_id, [{ kind: 'billing', text: `Usage guard: this session runs on ${cloud}, so your plan's limits don't apply and the guard won't stop it.` }]) || out();
    }

    const e = await evaluate(ctx, ev);
    let d = e.d;
    if (d.verdict === 'block') {
      if (d.stop === 'ask' || d.stop === 'default') recordAskStop(ctx, e);
      let message = d.message + wayOut(ctx, e) + reloadHint(ctx, e.state);
      const own = ev.hook_event_name === 'UserPromptSubmit' && typeof ev.prompt === 'string' && ev.prompt.trim().match(/^\/credit-guard:(\S+)/);
      if (own) {
        // setup, status and statusline need Claude, so the stop holds. Answer with what can
        // be done from here instead of only repeating the stop.
        const sid = ev.session_id ? String(ev.session_id) : null;
        const lim = await limitsReply(ctx, { ...ctx, where: 'hook', sessionId: sid, projectDir: projectDirFor({ env: ctx.env, ev }) }, sid);
        message += `\n/credit-guard:${own[1]} needs Claude, so it can't run while work is stopped.\n${lim.text}\n${CHANGE_HINT} Example: /credit-guard:limit 5h 90`;
      }
      log(ctx.p.log, `BLOCK ${ev.hook_event_name} ${ev.tool_name || ''} ${message}`);
      if (ctx.cfg.notify && ev.hook_event_name !== 'UserPromptSubmit') notifyStop(ctx, e);
      return out(JSON.stringify(blockOutput(ev.hook_event_name, message)));
    }
    const as = (kind) => (text) => ({ kind, text });
    const login = otherLogin(ctx.env);
    const warnings = [
      ...(ctx.cfg.configError ? [as('config')(`Usage guard: ${ctx.cfg.configError}.`)] : []),
      ...(login ? [as('billing')(`Usage guard: ${login} is set. If this session uses it, your plan's limits don't apply here, but the guard still checks them. /status shows which login is in use.`)] : []),
      ...launchWarnings(e.launch.invalid).map(as('launch')),
      ...(ctx.cfg.limitProblems || []).map((x) => `Usage guard: config.json: ${x}; ignored.`).map(as('config')),
      ...e.project.problems.map((x) => `Usage guard: ${x}; ignored.`).map(as('project')),
      ...e.unknownAtStop.filter((l, i, a) => a.findIndex((x) => x.key === l.key) === i)
        .map((l) => ({ kind: `model-${l.key}`, text: `Usage guard: can't tell which model this session uses, so the ${label(l.key)} limit isn't applied here.` })),
      ...(d.warns || []),
      ...headsUp(e.state, ctx.cfg, ctx.now, ctx.fmt, e.view, {
        effective: effectiveWindow, passed: linePassed, shownPct,
        budgets: e.sid && hasCaps(e.view.budgets) ? sessionSummary(e.state, e.sid, e.view.budgets, ctx.cfg, ctx.now) : {},
        credits: capMode(ctx.cfg) && e.state.creditsOn !== false && e.state.credits && typeof e.state.credits.used === 'number'
          ? { used: e.state.credits.used, stop: capStop(ctx.cfg) } : null,
      }),
    ];
    if (warnings.length) return warnOnce(ctx, e.sid, warnings) || out();
    // Nothing set anywhere for this account (not just nothing for this session's model).
    const nothingSet = !Object.keys(globalLimits(ctx.cfg)).length && !Object.keys(e.project.limits).length
      && !Object.keys(e.launch.limits).length && !Object.keys(sessionLimits(e.state, e.sid)).length;
    if (!e.state.noted && e.state.creditsOn === false && nothingSet) {
      try { withLock(ctx, (fresh) => ({ ...fresh, noted: true })); } catch (err) { log(ctx.p.log, `ERROR write: ${err.code || err.message}`); }
      return out(JSON.stringify({ systemMessage: NOTE }));
    }
    return out();
  } catch (e) {
    log(ctx.p.log, `ERROR hook: ${e && e.stack ? e.stack : e}`);
    return out(JSON.stringify({ systemMessage: `Usage guard error: ${e && e.message}; allowing work.` }));
  }
}

async function statuslineMode(io, ctx) {
  const { runPassthrough, combine } = require('./lib/passthrough');
  const { richStatusLine } = require('./lib/statusline');
  try {
    let input = {};
    try { input = JSON.parse(io.stdin || '{}'); } catch {}
    const seen = !!(input && typeof input === 'object' && input.rate_limits);
    const sl = parseStatusline(input, ctx.now);
    const meta = parseStatuslineMeta(input);
    const update = (s) => {
      let next = sl ? applyReading(s, sl, 'statusline') : { ...s };
      next.statuslineSeen = seen;
      if (meta.sessionId && meta.model) next = recordModel(next, meta.sessionId, meta.model, ctx.now);
      return next;
    };
    let state = null;
    try { state = withLock(ctx, update); } catch (e) { log(ctx.p.log, `ERROR write: ${e.code || e.message}`); }
    if (!state) state = update(readState(ctx.p.state)); // lock busy: in memory only
    const project = readProjectLimits(projectDirFor({ env: {}, input }));
    const launch = parseLaunch(ctx.env);
    const before = buildView({ state, cfg: ctx.cfg, sessionId: meta.sessionId, project: project.limits, launch: launch.limits, model: modelOf(state, meta.sessionId) });
    state = await refreshIfNeeded(state, ctx.cfg, ctx.p, ctx.now, ctx.fetchImpl, false, ctx.tokenOpts, before);
    const view = buildView({ state, cfg: ctx.cfg, sessionId: meta.sessionId, project: project.limits, launch: launch.limits, model: modelOf(state, meta.sessionId) });
    let d = { verdict: 'allow' };
    const pause = pausedFor(state, meta.sessionId, ctx.now);
    if (ctx.env.USAGE_GUARD_OFF !== '1' && !pause && !cloudProvider(ctx.env)) {
      d = decide(state, ctx.cfg, ctx.now, ctx.fmt, view);
      if (d.verdict !== 'block' && meta.sessionId && hasCaps(view.budgets)) {
        const sv = sessionVerdict(state, meta.sessionId, view.budgets, ctx.cfg, ctx.now, ctx.fmt);
        if (sv.verdict === 'block') d = sv;
      }
    }
    const session = hasCaps(view.budgets) && meta.sessionId ? { id: meta.sessionId, caps: view.budgets } : null;
    const rich = ctx.cfg.statusline_style !== 'plain';
    const guard = rich
      ? richStatusLine({ state, cfg: ctx.cfg, now: ctx.now, decision: d, session, view, pause, model: meta.model, env: ctx.env, timeZone: ctx.tz })
      : statusLineText(state, ctx.cfg, ctx.now, d, session, view, pause ? pause.scope : null);
    let user = null;
    if (ctx.cfg.statusline_passthrough) {
      const t = ctx.cfg.statusline_passthrough_timeout_ms;
      user = runPassthrough(ctx.cfg.statusline_passthrough, io.stdin || '', t > 0 ? t : 1000);
      if (user === null) log(ctx.p.log, 'passthrough: your status line command failed or printed nothing');
    }
    return out(rich && user ? `${user}\n${guard}` : combine(user, guard));
  } catch (e) {
    log(ctx.p.log, `ERROR statusline: ${e && e.stack ? e.stack : e}`);
    return out('usage-guard error');
  }
}

// Clears a tripped credit tripwire, from a terminal or a typed /credit-guard:ack.
async function runAck(ctx) {
  if (capMode(ctx.cfg)) return { text: 'Usage guard: a credit cap is set, so there is no tripwire to clear.', exitCode: 0 };
  const refreshed = await refreshIfNeeded(readState(ctx.p.state), ctx.cfg, ctx.p, ctx.now, ctx.fetchImpl, true, ctx.tokenOpts);
  if (refreshed.lastError || !refreshed.credits) {
    return { text: `Usage guard: credits unknown (${refreshed.lastError || 'no-data'}); try again.`, exitCode: 1 };
  }
  const credits = refreshed.credits;
  let done;
  const tripped = !!(refreshed.tripwire && refreshed.tripwire.tripped);
  try {
    done = withLock(ctx, (s) => ({ ...s, credits, tripwire: ack(s.tripwire, credits) }), 3000);
  } catch (e) {
    return { text: `Usage guard: could not save (${e.code || e.message}); try again.`, exitCode: 1 };
  }
  if (!done) return { text: 'Usage guard: state is busy; try again.', exitCode: 1 };
  log(ctx.p.log, `ACK baseline ${credits.used}`);
  return { text: tripped ? `Usage guard: tripwire cleared; baseline ${dollars(credits.used)}.` : `Usage guard: nothing to clear: no credit stop. ${dollars(credits.used)} spent so far.`, exitCode: 0 };
}

async function ackMode(io, ctx) {
  if (ctx.env.CLAUDECODE) return out('', 1, 'Usage guard: ack must come from you, not from Claude. Type /credit-guard:ack in Claude Code, or run it in your own terminal.\n');
  const r = await runAck(ctx);
  return r.exitCode ? out('', 1, r.text + '\n') : out(r.text + '\n');
}

async function statusMode(io, ctx) {
  let state = readState(ctx.p.state);
  state = await refreshIfNeeded(state, ctx.cfg, ctx.p, ctx.now, ctx.fetchImpl, false, ctx.tokenOpts);
  const summary = {
    five_hour: effectiveWindow(state, 'five_hour', ctx.cfg, ctx.now),
    seven_day: effectiveWindow(state, 'seven_day', ctx.cfg, ctx.now),
    models: Object.fromEntries(Object.keys((state.readings.endpoint && state.readings.endpoint.models) || {})
      .map((k) => [k, effectiveWindow(state, k, ctx.cfg, ctx.now)])),
    creditsOn: state.creditsOn,
    lines: defaultView(state, ctx.cfg).lines,
    tripwire: state.tripwire,
    credits: state.credits,
    lastError: state.lastError,
    statuslineSeen: state.statuslineSeen,
    decision: decide(state, ctx.cfg, ctx.now, ctx.fmt),
  };
  return out(JSON.stringify(summary, null, 2) + '\n');
}

// Terminal commands: limit <words…>, limits, continue <session-id> | --all.
async function commandMode(argv, io, ctx) {
  const lock = (mutate, waitMs) => withLock(ctx, mutate, waitMs);
  const base = { ...ctx, lock, where: 'terminal', projectDir: projectDirFor({ cwd: io.cwd || process.cwd() }), sessionId: null, model: null };
  const send = (r) => (r.exitCode ? out('', r.exitCode, r.text + '\n') : out(r.text + '\n'));
  const cmd = argv[0];
  const words = argv.slice(1);
  if (cmd === 'continue') {
    const all = words.includes('--all');
    const sessionId = words.find((w) => !w.startsWith('--')) || null;
    return send(runContinue({ ...base, state: readState(ctx.p.state) }, { sessionId, all }));
  }
  if (cmd === 'doctor') {
    const r = await doctorReply(ctx, { cwd: base.projectDir });
    return out(`${r.text}\n`, r.exitCode); // findings are its output, not an error
  }
  if (cmd === 'set') return send(runSet(base, words));
  if (cmd === 'off' || cmd === 'on') {
    const said = cmd === 'off' ? tidyDurations(words) : words;
    const all = words.includes('--all');
    const sessionId = said.find((w) => !w.startsWith('--') && parseDuration(w) === null && !/^\d{1,5}(\.\d+)?$/.test(w)) || null;
    const run = cmd === 'off' ? runOff : runOn;
    return send(run({ ...base, state: readState(ctx.p.state) }, { sessionId, all, words: said }));
  }
  const parsed = cmd === 'limit' ? parseLimitCommand(words) : null;
  if (parsed && parsed.error) return send({ text: parsed.error, exitCode: 1 });
  let state = readState(ctx.p.state);
  state = await refreshIfNeeded(state, ctx.cfg, ctx.p, ctx.now, ctx.fetchImpl, false, ctx.tokenOpts);
  const c = { ...base, state, sessionId: parsed ? parsed.sessionId || null : null };
  if (cmd === 'limit') return send(runLimit(c, parsed));
  const sIdx = words.indexOf('--session');
  if (sIdx >= 0 && words[sIdx + 1]) c.sessionId = words[sIdx + 1];
  return send(runLimits(c));
}

async function main(argv, io) {
  const env = io.env || {};
  const p = paths(env);
  try { fs.mkdirSync(p.dir, { recursive: true }); } catch {}
  if (argv[0] === 'hook' && pluginEnv(env)) {
    // Keep the stable copy in the plugin data folder current (see lib/runtime.js).
    try { syncRuntime(__dirname, pluginEnv(env).data, packageVersion(__dirname)); } catch (e) {
      log(p.log, `ERROR runtime sync: ${e.code || e.message}`);
    }
  }
  const proxied = ['https_proxy', 'HTTPS_PROXY', 'http_proxy', 'HTTP_PROXY'].some((n) => env[n]);
  const proxy = proxied ? require('./lib/proxy').proxyFor(ENDPOINT, env) : null;
  const tz = env.USAGE_GUARD_TZ || undefined;
  const ctx = {
    env,
    p,
    cfg: loadConfig(p.dir),
    now: typeof io.nowMs === 'number' ? io.nowMs : Date.now(),
    version: io.version || ownVersion(__dirname),
    fetchImpl: io.fetchImpl || (proxy ? require('./lib/proxy').makeProxyFetch(proxy) : fetch),
    tokenOpts: { platform: io.platform, keychain: io.keychain },
    fmt: (ms) => formatReset(ms, tz),
    tz,
    proxy,
    notify: io.notify || ((m) => require('./lib/notify').sendNotification(m)),
  };
  switch (argv[0]) {
    case 'hook': return hookMode(io, ctx);
    case 'statusline': return statuslineMode(io, ctx);
    case 'ack': return ackMode(io, ctx);
    case 'status': return statusMode(io, ctx);
    case 'limit':
    case 'limits':
    case 'continue':
    case 'off':
    case 'doctor':
    case 'set':
    case 'on': return commandMode(argv, io, ctx);
    default: return out('', 1, 'usage: usage-guard.js limit <meter> <value> [--hard] [--project | --session [id]] | limits | continue <session-id> | continue --all | off <session-id> [30m] | off --all [30m] | doctor | set [<name> <value>] | on <session-id> | on --all | status | statusline | hook | ack\n');
  }
}

function readStdin() {
  if (process.stdin.isTTY) return Promise.resolve('');
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d) => { data += d; });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', () => resolve(data));
  });
}

if (require.main === module) {
  const mode = process.argv[2];
  // Only hook/statusline get piped input; ack/status must not wait for EOF (mintty).
  (mode === 'hook' || mode === 'statusline' ? readStdin() : Promise.resolve(''))
    .then((stdin) => main(process.argv.slice(2), { stdin, env: process.env }))
    .then((r) => {
      if (r.stdout) process.stdout.write(r.stdout);
      if (r.stderr) process.stderr.write(r.stderr);
      process.exitCode = r.exitCode;
    })
    .catch((e) => {
      // Never block the user because of a guard bug.
      process.stdout.write(JSON.stringify({ systemMessage: `Usage guard error: ${e && e.message}; allowing work.` }));
      process.exitCode = 0;
    });
}

module.exports = { main, refreshIfNeeded };
