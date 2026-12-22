'use strict';
const { runningWindow, dollars, NO_TOKEN_ERRORS, capMode, capUsd, creditsStale, linePassed } = require('./decide');

function formatReset(ms, timeZone) {
  const s = new Intl.DateTimeFormat('en-GB', {
    weekday: 'short', day: 'numeric', month: 'short',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone,
  }).format(new Date(ms));
  return s.replace(/,/g, '').replace(/\s+/g, ' ').trim();
}

// A typed guard command is answered by blocking the prompt: the only way to keep it from
// Claude. Claude Code heads every block "blocked by hook", so the reply says it isn't a stop,
// and the prompt echo is left out.
const ANSWERED = '\n(Claude Code labels this "blocked by hook" because the guard answered the command itself, without using Claude. It isn\'t a stop.)';

function blockOutput(eventName, message, { answered = false } = {}) {
  if (eventName === 'UserPromptSubmit') {
    if (!answered) return { decision: 'block', reason: message };
    return {
      decision: 'block',
      reason: message + ANSWERED,
      hookSpecificOutput: { hookEventName: 'UserPromptSubmit', suppressOriginalPrompt: true },
    };
  }
  if (eventName === 'PreToolUse') {
    return {
      continue: false,
      stopReason: message,
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: message },
    };
  }
  return { continue: false, stopReason: message };
}

// session: { id, caps } when this session has a budget (see lib/session.js), else null.
// decision: the object from decide (0.2.0 passed the verdict string; both are accepted).
// paused: 'session' or 'all' when /credit-guard:off is in force (no stop marker then).
// view: the lines for this session; "/N" shows the lowest user line not yet passed.
// How old a figure is, for the status line: minutes under an hour, then hours.
function ageText(ms) {
  if (ms < 3600e3) return `${Math.max(1, Math.floor(ms / 60e3))}m ago`;
  return `${Math.floor(ms / 3600e3)}h ago`;
}

// A percentage to show, rounded, but never up to a stop (or 100) that isn't reached yet.
function shownPct(pct, stops = [], digits = 0) {
  const rounded = Number(pct.toFixed(digits));
  const over = [...stops, 100].some((s) => pct < s && rounded >= s);
  const p = 10 ** digits;
  return `${(over ? Math.floor(pct * p) / p : rounded).toFixed(digits)}%`;
}

function sessionFigures(state, session, cfg, nowMs) {
  const { sessionSummary } = require('./session');
  return session ? sessionSummary(state, session.id, session.caps, cfg, nowMs) : {};
}

// One meter: "41%/80", plus the session budget when there is one.
function meterFigure(state, cfg, nowMs, w, userLines, view, sum) {
  const e = runningWindow(state, w, cfg, nowMs);
  const pass = view && view.passes ? view.passes[w] : null;
  const waits = (l) => l.key === w && !(e.status === 'known' && linePassed(pass, l, e));
  const open = userLines.filter(waits);
  // The built-in stop counts too, when it comes before the user's own.
  const stop = open.length ? Math.min(...[...open, ...view.lines.filter(waits)].map((l) => l.value)) : null;
  let t = e.status === 'known' ? shownPct(e.pct, stop === null ? [] : [stop]) : '?';
  if (stop !== null) t += `/${stop}`;
  const s = sum[w];
  if (s === 'not-started') t += ' (session: not started)';
  else if (s) t += ` (session +${s.used === null ? '?' : Math.round(s.used)}/${s.cap})`;
  return t;
}

// The credits part, or null when the account can't spend any.
function creditsFigure(state, cfg, nowMs, view) {
  if (state.creditsOn === false) return null;
  const c = state.credits;
  const known = c && typeof c.used === 'number';
  // After a failed refresh, the last figure is shown with its age rather than hidden.
  const r = state.readings && state.readings.endpoint;
  const age = state.lastError && known && r ? ` (${ageText(nowMs - r.at)})` : '';
  if (NO_TOKEN_ERRORS.has(state.lastError)) return 'credits: off (no token)';
  if (!known && state.lastError && creditsStale(state, cfg, nowMs, view || undefined)) return `credits ? (stale: ${state.lastError})`;
  if (known && capMode(cfg)) return `credits ${dollars(c.used)}/${dollars(capUsd(cfg) * 100)} cap${age}`;
  if (known) return `credits ${dollars(c.used)}/${typeof c.limit === 'number' ? dollars(c.limit) : '?'}${age}`;
  return 'credits ?';
}

function statusLineText(state, cfg, nowMs, decision, session = null, view = null, paused = null) {
  const sum = sessionFigures(state, session, cfg, nowMs);
  const userLines = view ? view.lines.filter((l) => l.scope !== 'default') : [];
  const pct = (w) => meterFigure(state, cfg, nowMs, w, userLines, view, sum);
  const parts = [`5h ${pct('five_hour')}`, `wk ${pct('seven_day')}`];
  const models = [];
  for (const l of userLines) if (l.key !== 'five_hour' && l.key !== 'seven_day' && !models.includes(l.key)) models.push(l.key);
  for (const k of models) parts.push(`${k} ${pct(k)}`);
  const credits = creditsFigure(state, cfg, nowMs, view);
  if (credits) parts.push(credits);
  const line = parts.join(' · ');
  if (paused) return `${paused === 'all' ? 'guard off (all)' : 'guard off'} · ${line}`;
  const d = typeof decision === 'string' ? { verdict: decision } : decision || {};
  if (d.verdict !== 'block') return line;
  return d.stop === 'ask' ? `⏸ PAUSED · ${line}` : `⛔ STOPPED · ${line}`;
}

module.exports = { shownPct, sessionFigures, meterFigure, creditsFigure, formatReset, blockOutput, statusLineText, ageText };
