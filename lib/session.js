'use strict';
// Per-session usage cap. Pure: no I/O. Times are epoch ms.
//
// A session started with USAGE_GUARD_SESSION_5H=25 may use 25 percentage points of the
// 5-hour window, counted as the account's rise since the session started (other sessions'
// use counts too: Anthropic reports one percentage per account).
const { effectiveWindow, LABEL, WINDOWS } = require('./decide');

const RESET_TOLERANCE_MS = 300000;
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

function isNewWindow(entry, eff) {
  if (eff.resetsAt === null) return false;
  if (entry.resetsAt === null) return true;
  return eff.resetsAt - entry.resetsAt > RESET_TOLERANCE_MS;
}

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
  for (const w of WINDOWS) {
    const cap = caps[w];
    if (cap === null) continue;
    const u = usedIn(state, id, w, cfg, nowMs);
    if (!u.started || u.used === null || u.used < cap) continue;
    const resets = u.eff.resetsAt !== null ? ` Resets ${fmt(u.eff.resetsAt)}.` : '';
    return {
      verdict: 'block',
      message: `Usage guard: this session's ${LABEL[w]} budget is used up (${u.used.toFixed(1)} of ${cap} points since it started).${resets} Work stopped. To continue without the cap, resume without ${ENV[w]}.`,
    };
  }
  return { verdict: 'allow' };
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

module.exports = { parseSessionCaps, hasCaps, updateSession, sessionVerdict, sessionSummary, RESET_TOLERANCE_MS, SESSION_TTL_MS, MAX_SESSIONS };
