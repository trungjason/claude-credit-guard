'use strict';
// How fast each meter rises, from the readings of the last hour, and the early warning built on
// it. Pure: no I/O.
const { winOf, label } = require('./meters');

const SPAN_MS = 3600e3;
const SAMPLE_EVERY_MS = 300e3;
const MIN_SPAN_MS = 600e3;
const SAME_WINDOW_MS = 300e3;
const MAX_POINTS = 40;

// history: { [window key]: { resetsAt, points: [[at, pct], ...] } }, for the running window only.
function recordHistory(history, reading, keys) {
  const next = { ...(history || {}) };
  for (const key of keys) {
    const win = winOf(reading, key);
    if (!win || win.resetsAt === null || win.at) continue;
    const cur = next[key];
    const last = cur && cur.points[cur.points.length - 1];
    const sameWindow = last && Math.abs(cur.resetsAt - win.resetsAt) <= SAME_WINDOW_MS && reading.at >= last[0];
    if (!sameWindow || win.pct < last[1] - 1) {
      next[key] = { resetsAt: win.resetsAt, points: [[reading.at, win.pct]] };
    } else if (win.pct > last[1] || reading.at - last[0] >= SAMPLE_EVERY_MS) {
      const points = [...cur.points, [reading.at, Math.max(win.pct, last[1])]].filter(([at]) => reading.at - at <= SPAN_MS);
      next[key] = { resetsAt: win.resetsAt, points: points.slice(-MAX_POINTS) };
    }
  }
  return next;
}

// When a meter reaches target at the pace of the last hour. Null when there's too little to go on.
function reachedAt(state, key, target) {
  const h = state.history && state.history[key];
  if (!h || h.points.length < 2) return null;
  const [t0, p0] = h.points[0];
  const [t1, p1] = h.points[h.points.length - 1];
  if (t1 - t0 < MIN_SPAN_MS || p1 - p0 < 1) return null;
  return t1 + ((target - p1) * (t1 - t0)) / (p1 - p0);
}

// One heads-up per meter within cfg.heads_up_points of its next stop, and for the session's
// budgets and the credit budget. A low limit warns from half of it, or it would warn at once.
// The helpers come from decide.js, session.js and format.js (passed in, so this module needs none).
function headsUp(state, cfg, nowMs, fmt, view, { effective, passed, shownPct, budgets = {}, credits = null }) {
  const points = cfg.heads_up_points;
  if (!(points > 0)) return [];
  const near = (used, stop) => used < stop && used >= Math.max(stop - points, stop / 2);
  const out = [];
  for (const key of new Set(view.lines.map((l) => l.key))) {
    const eff = effective(state, key, cfg, nowMs, view);
    if (eff.status !== 'known' || eff.resetsAt === null || eff.resetsAt <= nowMs) continue;
    const pass = view.passes && view.passes[key];
    const [line] = view.lines.filter((l) => l.key === key && !passed(pass, l, eff)).sort((a, b) => a.value - b.value);
    if (!line || !near(eff.pct, line.value)) continue;
    const at = reachedAt(state, key, line.value);
    const pace = at === null ? '' : at >= eff.resetsAt ? ' At this pace it resets first.' : ` At this pace it gets there at about ${fmt(Math.max(at, nowMs))}.`;
    const what = line.scope === 'default' ? `the ${line.value}% stop` : `your ${line.value}% limit`;
    out.push({
      kind: `near-${key}-${line.value}-${Math.round(eff.resetsAt / 600e3)}`,
      text: `Usage guard: ${label(key)} limit at ${shownPct(eff.pct, [line.value], 1)}, near ${what}.${pace}`,
    });
  }
  for (const [key, b] of Object.entries(budgets)) {
    if (!b || typeof b.used !== 'number' || !near(b.used, b.cap) || (view.passes && view.passes[key] && view.passes[key].budget)) continue;
    const eff = effective(state, key, cfg, nowMs, view);
    out.push({
      kind: `near-budget-${key}-${b.cap}-${Math.round((eff.resetsAt || 0) / 600e3)}`,
      text: `Usage guard: ${label(key)} budget: ${b.used.toFixed(1)} of ${b.cap} points used in this session.`,
    });
  }
  // credits: { used, stop } in cents.
  if (credits && credits.used < credits.stop && credits.used >= credits.stop * (1 - points / 100)) {
    const money = (c) => `$${(c / 100).toFixed(2)}`;
    out.push({
      kind: `near-credits-${credits.stop}-${new Date(nowMs).toISOString().slice(0, 7)}`,
      text: `Usage guard: credits at ${money(credits.used)}, near the ${money(credits.stop)} stop.`,
    });
  }
  return out;
}

module.exports = { recordHistory, reachedAt, headsUp };
