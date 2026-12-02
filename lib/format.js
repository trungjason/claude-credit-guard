'use strict';
const { effectiveWindow, dollars, NO_TOKEN_ERRORS, capMode, creditsStale } = require('./decide');

function formatReset(ms, timeZone) {
  const s = new Intl.DateTimeFormat('en-GB', {
    weekday: 'short', day: 'numeric', month: 'short',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone,
  }).format(new Date(ms));
  return s.replace(/,/g, '').replace(/\s+/g, ' ').trim();
}

function blockOutput(eventName, message) {
  if (eventName === 'UserPromptSubmit') {
    return { decision: 'block', reason: message, suppressOriginalPrompt: false };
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

// session: { id, caps } when this session has a cap (see lib/session.js), else null.
function statusLineText(state, cfg, nowMs, verdict, session = null) {
  const { sessionSummary } = require('./session');
  const sum = session ? sessionSummary(state, session.id, session.caps, cfg, nowMs) : {};
  const pct = (w) => {
    const e = effectiveWindow(state, w, cfg, nowMs);
    let t = e.status === 'known' ? `${Math.round(e.pct)}%` : '?';
    const s = sum[w];
    if (s === 'not-started') t += ' (session: not started)';
    else if (s) t += ` (session +${s.used === null ? '?' : Math.round(s.used)}/${s.cap})`;
    return t;
  };
  const c = state.credits;
  let credits;
  if (NO_TOKEN_ERRORS.has(state.lastError)) credits = 'credits: off (no token)';
  else if (state.lastError && creditsStale(state, cfg, nowMs)) credits = `credits ? (stale: ${state.lastError})`;
  else if (c && typeof c.used === 'number' && capMode(cfg)) credits = `credits ${dollars(c.used)}/${dollars(cfg.credit_cap_usd * 100)} cap`;
  else if (c && typeof c.used === 'number') credits = `credits ${dollars(c.used)}/${typeof c.limit === 'number' ? dollars(c.limit) : '?'}`;
  else credits = 'credits ?';
  const line = `5h ${pct('five_hour')} · wk ${pct('seven_day')} · ${credits}`;
  return verdict === 'block' ? `⛔ STOPPED · ${line}` : line;
}

module.exports = { formatReset, blockOutput, statusLineText };
