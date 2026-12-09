'use strict';
const { effectiveWindow, dollars, NO_TOKEN_ERRORS, capMode, capUsd, creditsStale, linePassed } = require('./decide');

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

function statusLineText(state, cfg, nowMs, decision, session = null, view = null, paused = null) {
  const { sessionSummary } = require('./session');
  const sum = session ? sessionSummary(state, session.id, session.caps, cfg, nowMs) : {};
  const userLines = view ? view.lines.filter((l) => l.scope !== 'default') : [];
  const pct = (w) => {
    const e = effectiveWindow(state, w, cfg, nowMs);
    let t = e.status === 'known' ? `${Math.round(e.pct)}%` : '?';
    const pass = view && view.passes ? view.passes[w] : null;
    const open = userLines.filter((l) => l.key === w && !(e.status === 'known' && linePassed(pass, l, e)));
    if (open.length) t += `/${Math.min(...open.map((l) => l.value))}`;
    const s = sum[w];
    if (s === 'not-started') t += ' (session: not started)';
    else if (s) t += ` (session +${s.used === null ? '?' : Math.round(s.used)}/${s.cap})`;
    return t;
  };
  const parts = [`5h ${pct('five_hour')}`, `wk ${pct('seven_day')}`];
  const models = [];
  for (const l of userLines) if (l.key !== 'five_hour' && l.key !== 'seven_day' && !models.includes(l.key)) models.push(l.key);
  for (const k of models) parts.push(`${k} ${pct(k)}`);
  if (state.creditsOn !== false) {
    const c = state.credits;
    let credits;
    const known = c && typeof c.used === 'number';
    // After a failed refresh, the last figure is shown with its age rather than hidden.
    const r = state.readings && state.readings.endpoint;
    const age = state.lastError && known && r ? ` (${ageText(nowMs - r.at)})` : '';
    if (NO_TOKEN_ERRORS.has(state.lastError)) credits = 'credits: off (no token)';
    else if (!known && state.lastError && creditsStale(state, cfg, nowMs, view || undefined)) credits = `credits ? (stale: ${state.lastError})`;
    else if (known && capMode(cfg)) credits = `credits ${dollars(c.used)}/${dollars(capUsd(cfg) * 100)} cap${age}`;
    else if (known) credits = `credits ${dollars(c.used)}/${typeof c.limit === 'number' ? dollars(c.limit) : '?'}${age}`;
    else credits = 'credits ?';
    parts.push(credits);
  }
  const line = parts.join(' · ');
  if (paused) return `${paused === 'all' ? 'guard off (all)' : 'guard off'} · ${line}`;
  const d = typeof decision === 'string' ? { verdict: decision } : decision || {};
  if (d.verdict !== 'block') return line;
  return d.stop === 'ask' ? `⏸ PAUSED · ${line}` : `⛔ STOPPED · ${line}`;
}

module.exports = { formatReset, blockOutput, statusLineText, ageText };
