'use strict';
// Per-session usage cap. Pure: no I/O. Times are epoch ms.
//
// A session started with USAGE_GUARD_SESSION_5H=25 may use 25 percentage points of the
// 5-hour window, counted as the account's rise since the session started (other sessions'
// use counts too: Anthropic reports one percentage per account).
const { effectiveWindow, LABEL, WINDOWS, isNewWindow, RESET_TOLERANCE_MS } = require('./decide');
const SESSION_TTL_MS = 8 * 86400000;
const MAX_SESSIONS = 50;
const ENV = { five_hour: 'USAGE_GUARD_SESSION_5H', seven_day: 'USAGE_GUARD_SESSION_WEEK' };

function parseSessionCaps(env) {
  const caps = { five_hour: null, seven_day: null };
  const invalid = [];
  for (const w of WINDOWS) {
    const name = ENV[w];
    const value = env[name];
    if (value === undefined || value === '') continue;
    const v = Number(value);
    if (Number.isFinite(v) && v > 0 && v <= 100) caps[w] = v;
    else invalid.push({ name, value });
  }
  return { caps, invalid };
}

const hasCaps = (caps) => WINDOWS.some((w) => caps[w] !== null);

function prune(sessions, nowMs) {
  const live = Object.entries(sessions)
    .filter(([, v]) => v && typeof v.lastSeenAt === 'number' && nowMs - v.lastSeenAt <= SESSION_TTL_MS)
    .sort((a, b) => b[1].lastSeenAt - a[1].lastSeenAt)
    .slice(0, MAX_SESSIONS);
  return Object.fromEntries(live);
}

function updateSession(state, id, caps, cfg, nowMs) {
  const prev = (state.sessions && state.sessions[id]) || {};
  const entry = { ...prev, lastSeenAt: nowMs };
  for (const w of WINDOWS) {
    if (caps[w] === null) continue;
    const eff = effectiveWindow(state, w, cfg, nowMs);
    if (eff.status !== 'known') continue;
    const cur = entry[w];
    if (!cur || isNewWindow(cur, eff)) entry[w] = { base: eff.pct, resetsAt: eff.resetsAt };
    else if (eff.pct < cur.base) entry[w] = { ...cur, base: eff.pct };
  }
  return { ...state, sessions: prune({ ...(state.sessions || {}), [id]: entry }, nowMs) };
}

// Points used by this session in a window, or null when not known / not started.
function usedIn(state, id, w, cfg, nowMs) {
  const entry = state.sessions && state.sessions[id] && state.sessions[id][w];
  if (!entry) return { started: false };
  const eff = effectiveWindow(state, w, cfg, nowMs);
  if (eff.status !== 'known') return { started: true, used: null };
  if (isNewWindow(entry, eff)) return { started: true, used: 0, eff };
  return { started: true, used: Math.max(0, eff.pct - entry.base), eff };
}

function sessionVerdict(state, id, caps, cfg, nowMs, fmt) {
  const passes = passesOf(state, id);
  const over = [];
  for (const w of WINDOWS) {
    const cap = caps[w];
    if (cap === null) continue;
    const u = usedIn(state, id, w, cfg, nowMs);
    if (!u.started || u.used === null || u.used < cap) continue;
    const pass = passes[w];
    if (pass && pass.budget && !isNewWindow(pass, u.eff)) continue;
    over.push({ w, cap, u });
  }
  if (!over.length) return { verdict: 'allow' };
  const { w, cap, u } = over[0];
  const resets = u.eff.resetsAt !== null ? ` Resets ${fmt(u.eff.resetsAt)}.` : '';
  return {
    verdict: 'block',
    stop: 'ask',
    budgets: over.map((o) => ({ key: o.w, resetsAt: o.u.eff.resetsAt })),
    message: `Usage guard: this session's ${LABEL[w]} budget is used up (${u.used.toFixed(1)} of ${cap} points since it started).${resets} Work stopped.`,
  };
}

function entryOf(state, id) {
  return (id && state.sessions && state.sessions[id]) || null;
}

// The session's model, newest record wins. Sources: SessionStart and PostModelSwitch hooks,
// the status line input, and (as a fallback, by the caller) the transcript.
function recordModel(state, id, model, nowMs) {
  if (!id || !model) return state;
  const prev = entryOf(state, id) || {};
  if (prev.model && typeof prev.model.at === 'number' && prev.model.at > nowMs) return state;
  const entry = { ...prev, lastSeenAt: Math.max(prev.lastSeenAt || 0, nowMs), model: { id: model.id || null, name: model.name || null, at: nowMs } };
  return { ...state, sessions: { ...(state.sessions || {}), [id]: entry } };
}

function modelOf(state, id) {
  const e = entryOf(state, id);
  const m = e && e.model;
  return m && (m.id || m.name) ? { id: m.id || null, name: m.name || null } : null;
}

const MODEL_EVENTS = new Set(['SessionStart', 'PostModelSwitch']);

// The model in a SessionStart or PostModelSwitch hook input. Field names are not documented
// for PostModelSwitch, so the likely ones are all accepted: model, to_model, new_model.
function modelFromHook(ev) {
  if (!ev || typeof ev !== 'object' || !MODEL_EVENTS.has(ev.hook_event_name)) return null;
  for (const v of [ev.model, ev.to_model, ev.new_model]) {
    if (typeof v === 'string' && v) return { id: v, name: null };
    if (v && typeof v === 'object') {
      const id = typeof v.id === 'string' && v.id ? v.id : null;
      const name = typeof v.display_name === 'string' && v.display_name ? v.display_name : null;
      if (id || name) return { id, name };
    }
  }
  return null;
}

// Lines set for one session by command ("limit … --session"). Launch lines are not stored.
function sessionLimits(state, id) {
  const e = entryOf(state, id);
  return e && e.limits && typeof e.limits === 'object' && !Array.isArray(e.limits) ? e.limits : {};
}

function setSessionLine(state, id, meter, slot, value, nowMs) {
  const { setLine } = require('./limits');
  const prev = entryOf(state, id) || {};
  const limits = setLine(sessionLimits(state, id), meter, slot, value);
  const entry = { ...prev, lastSeenAt: nowMs, limits };
  if (!Object.keys(limits).length) delete entry.limits;
  return { ...state, sessions: { ...(state.sessions || {}), [id]: entry } };
}

function passesOf(state, id) {
  const e = entryOf(state, id);
  return e && e.passes && typeof e.passes === 'object' ? e.passes : {};
}

// Remembers what stopped this session, so a later continue knows what to pass.
function recordStop(state, id, { reached = [], budgets = [] } = {}, nowMs) {
  const prev = entryOf(state, id) || {};
  const entry = { ...prev, lastSeenAt: nowMs, stopped: { reached, budgets, at: nowMs } };
  return { ...state, sessions: { ...(state.sessions || {}), [id]: entry } };
}

// Turns the recorded stop into one pass per window key. Hard lines are never recorded, so
// they are never passed.
function applyContinue(state, id, nowMs) {
  const prev = entryOf(state, id);
  if (!prev || !prev.stopped) return { state, passed: [] };
  const passes = {};
  for (const r of prev.stopped.reached || []) {
    const cur = passes[r.key];
    if (!cur || r.value > cur.upTo) passes[r.key] = { upTo: r.value, budget: cur ? cur.budget : false, resetsAt: r.resetsAt };
  }
  for (const b of prev.stopped.budgets || []) {
    passes[b.key] = passes[b.key] ? { ...passes[b.key], budget: true } : { upTo: null, budget: true, resetsAt: b.resetsAt };
  }
  const { stopped, ...rest } = prev;
  const entry = { ...rest, lastSeenAt: nowMs, passes: { ...(prev.passes || {}), ...passes } };
  const passed = Object.entries(passes).map(([key, p]) => ({ key, value: p.upTo, budget: p.budget }));
  return { state: { ...state, sessions: { ...(state.sessions || {}), [id]: entry } }, passed };
}

function sessionSummary(state, id, caps, cfg, nowMs) {
  const out = { five_hour: null, seven_day: null };
  for (const w of WINDOWS) {
    if (caps[w] === null) continue;
    const u = usedIn(state, id, w, cfg, nowMs);
    if (!u.started) out[w] = 'not-started';
    else out[w] = { used: u.used === null ? null : Math.round(u.used * 10) / 10, cap: caps[w] };
  }
  return out;
}

module.exports = { recordModel, modelOf, modelFromHook, sessionLimits, setSessionLine, recordStop, applyContinue, passesOf, parseSessionCaps, hasCaps, updateSession, sessionVerdict, sessionSummary, RESET_TOLERANCE_MS, SESSION_TTL_MS, MAX_SESSIONS };
