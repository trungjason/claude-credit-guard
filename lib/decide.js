'use strict';
// Pure decision logic: no I/O. Times are epoch ms.
const path = require('path');
const { pluginEnv } = require('./runtime');

const WINDOWS = ['five_hour', 'seven_day'];
const LABEL = { five_hour: '5-hour', seven_day: 'weekly' };
const THRESHOLD_KEY = { five_hour: 'threshold_five_hour', seven_day: 'threshold_seven_day' };
const TOLERANCE = 0.5; // cents
const OVERRIDE = 'To override, start Claude Code with USAGE_GUARD_OFF=1.';
// With no usable token the guard cannot refresh until Claude Code itself makes an API
// call (which refreshes the token). Failing closed at the 85% band could then block for
// up to a week, so only a last-known value at or above the real threshold blocks.
const TOKEN_ERRORS = new Set(['token-expired', 'no-credentials', 'bad-credentials']);
// No token at all (not just an expired one): credit protection is off until the user logs in.
const NO_TOKEN_ERRORS = new Set(['no-credentials', 'bad-credentials']);

// The ack command shown to the user, built from where this copy is installed. A plugin hook
// runs from a cache folder that moves on update, so it points at the stable runtime copy.
function ackCommand(env = process.env) {
  const plugin = pluginEnv(env);
  const base = plugin ? plugin.data : path.resolve(__dirname, '..');
  const script = path.join(base, 'usage-guard.js').replace(/\\/g, '/');
  return `node "${script}" ack`;
}

const dollars = (cents) => `$${(cents / 100).toFixed(2)}`;

function updateTripwire(tw, credits) {
  if (!credits || credits.enabled === false || typeof credits.used !== 'number') return tw;
  const used = credits.used;
  if (tw.baseline === null || tw.baseline === undefined) return { ...tw, baseline: used };
  if (tw.tripped) return tw;
  if (used > tw.baseline + TOLERANCE) return { ...tw, tripped: true, from: tw.baseline, to: used };
  if (used < tw.baseline - TOLERANCE) return { ...tw, baseline: used };
  return tw;
}

function ack(tw, credits) {
  if (!credits || typeof credits.used !== 'number') throw new Error('credits unknown');
  return { baseline: credits.used, tripped: false, from: null, to: null };
}

// Credit-cap mode: a monthly ceiling replaces the "stop at the first cent" tripwire.
function capMode(cfg) {
  return !!cfg && typeof cfg.credit_cap_usd === 'number';
}

// The stop threshold for a window, or null when that stop is off. In cap mode the 95%
// stops are off unless the user set them explicitly, since credits are only spent past 100%.
function thresholdFor(cfg, w) {
  const key = THRESHOLD_KEY[w];
  if (capMode(cfg) && !(cfg.explicit && cfg.explicit.has(key))) return null;
  return cfg[key];
}

function applyReading(state, reading, source, cfg = null) {
  const next = {
    ...state,
    readings: { ...state.readings, [source]: reading },
    lastKnown: { ...state.lastKnown },
  };
  for (const w of WINDOWS) {
    const win = reading[w];
    if (win) next.lastKnown[w] = { pct: win.pct, resetsAt: win.resetsAt, at: reading.at };
  }
  if (source === 'endpoint') {
    next.lastError = null;
    if (reading.credits) {
      next.credits = reading.credits;
      next.tripwire = capMode(cfg) && typeof reading.credits.used === 'number'
        ? { baseline: reading.credits.used, tripped: false, from: null, to: null }
        : updateTripwire(state.tripwire, reading.credits);
    }
  }
  return next;
}

function ttlMs(source, cfg) {
  return (source === 'endpoint' ? cfg.endpoint_ttl_s : cfg.statusline_ttl_s) * 1000;
}

function pickMax(candidates) {
  let best = null;
  for (const c of candidates) if (!best || c.pct > best.pct) best = c;
  return best ? { status: 'known', pct: best.pct, resetsAt: best.resetsAt, at: best.at } : { status: 'unknown' };
}

function effectiveWindow(state, w, cfg, nowMs) {
  const all = [];
  for (const source of ['endpoint', 'statusline']) {
    const r = state.readings && state.readings[source];
    if (r && r[w]) all.push({ source, at: r.at, age: nowMs - r.at, pct: r[w].pct, resetsAt: r[w].resetsAt });
  }
  const fresh = all.filter((c) => c.age <= ttlMs(c.source, cfg));
  if (fresh.length) return pickMax(fresh);
  return pickMax(all.filter((c) => c.age <= cfg.stale_s * 1000));
}

function needsRefresh(state, cfg, nowMs) {
  const r = state.readings && state.readings.endpoint;
  if (!r) return true;
  if (nowMs - r.at > cfg.endpoint_ttl_s * 1000) return true;
  for (const w of WINDOWS) {
    const win = r[w];
    const thr = thresholdFor(cfg, w);
    if (win && thr !== null && win.pct >= thr && win.resetsAt !== null && r.at < win.resetsAt && win.resetsAt <= nowMs) return true;
  }
  return false;
}

function decide(state, cfg, nowMs, fmt) {
  const d = decideCore(state, cfg, nowMs, fmt);
  if (d.verdict !== 'allow') return d;
  let extra = null;
  if (NO_TOKEN_ERRORS.has(state.lastError)) {
    extra = `Usage guard: no login token found (${state.lastError}); credit protection is off. Plan limits still apply through the status line.`;
  } else if (!d.warn && !capMode(cfg) && state.lastError && creditsStale(state, cfg, nowMs)) {
    // Only when nothing else is being warned about: a "usage data unavailable" warning already covers it.
    extra = `Usage guard: can't read credit spend (${state.lastError}); the credit tripwire is paused. Plan limits still apply.`;
  }
  if (!extra) return d;
  return { verdict: 'allow', warn: d.warn ? `${d.warn} ${extra}` : extra };
}

// True when credit protection is blind: credits are on (or unknown) but no fresh figure exists.
function creditsStale(state, cfg, nowMs) {
  if (state.credits && state.credits.enabled === false) return false;
  return !freshCredits(state, cfg, nowMs);
}

// Credit data counts only when the latest endpoint reading carried it and is recent.
// A reading without credits (field missing or renamed) means "spend unknown".
function freshCredits(state, cfg, nowMs) {
  const r = state.readings && state.readings.endpoint;
  if (!r || nowMs - r.at > cfg.stale_s * 1000) return null;
  const c = r.credits;
  return c && typeof c.used === 'number' ? c : null;
}

function capVerdict(state, cfg, nowMs) {
  const cap = cfg.credit_cap_usd;
  const margin = cfg.credit_cap_margin_usd;
  const c = freshCredits(state, cfg, nowMs);
  const fresh = !!c;
  if (fresh) {
    if (c.enabled !== false && c.used >= (cap - margin) * 100) {
      return {
        verdict: 'block',
        message: `Usage guard: monthly credit cap reached (${dollars(c.used)} of ${dollars(cap * 100)}, stop at ${dollars((cap - margin) * 100)}). Work stopped until your monthly credits reset.`,
      };
    }
    return null;
  }
  // Spend unknown: never run on credits blind. With a token error the line moves to 100%,
  // because a blocked prompt never lets Claude Code refresh the token.
  const line = TOKEN_ERRORS.has(state.lastError) ? 100 : cfg.credit_unknown_block_pct;
  for (const w of WINDOWS) {
    const vals = [];
    const eff = effectiveWindow(state, w, cfg, nowMs);
    if (eff.status === 'known') vals.push(eff.pct);
    const lk = state.lastKnown && state.lastKnown[w];
    if (lk && !(lk.resetsAt !== null && lk.resetsAt <= nowMs)) vals.push(lk.pct);
    if (!vals.length) continue;
    const pct = Math.max(...vals);
    if (pct >= line) {
      return {
        verdict: 'block',
        message: `Usage guard: can't confirm credit spend (last seen ${pct.toFixed(1)}% of the ${LABEL[w]} limit, stop at ${line}%): ${state.lastError || 'no-data'}. Work stopped. ${OVERRIDE}`,
      };
    }
  }
  return null;
}

function decideCore(state, cfg, nowMs, fmt) {
  if (capMode(cfg)) {
    const v = capVerdict(state, cfg, nowMs);
    if (v) return v;
  }
  const tw = state.tripwire || {};
  if (tw.tripped && !capMode(cfg)) {
    return {
      verdict: 'block',
      message: `Usage guard: usage credits rose from ${dollars(tw.from)} to ${dollars(tw.to)}. Work stopped. Run "${ackCommand()}" to resume.`,
    };
  }

  const unknown = [];
  for (const w of WINDOWS) {
    const eff = effectiveWindow(state, w, cfg, nowMs);
    const thr = thresholdFor(cfg, w);
    if (thr === null) {
      if (eff.status === 'unknown') unknown.push({ w, reason: null, off: true });
      continue;
    }
    if (eff.status === 'known' && eff.pct >= thr) {
      if (eff.resetsAt !== null && eff.resetsAt > nowMs) {
        return {
          verdict: 'block',
          message: `Usage guard: ${LABEL[w]} limit at ${eff.pct.toFixed(1)}% (stop at ${thr}%). Resets ${fmt(eff.resetsAt)}. Work stopped to avoid usage credits.`,
        };
      }
      // A reading taken AFTER its own reset time that still reports >= threshold
      // contradicts itself: treat as "no data" with that reading as last known (spec step 3).
      // A reading taken BEFORE a reset that has since passed is simply outdated.
      const postReset = eff.resetsAt === null || eff.at >= eff.resetsAt;
      unknown.push({ w, reason: 'reset-pending', lk: postReset ? { pct: eff.pct, resetsAt: null } : null });
    } else if (eff.status === 'unknown') {
      unknown.push({ w, reason: null });
    }
  }

  if (!unknown.length) return { verdict: 'allow' };

  const near = cfg.near_limit_fail_closed;
  for (const { w, reason, lk: own, off } of unknown) {
    if (off) continue; // that window's stop is off (credit-cap mode)
    if (own && own.pct >= near) {
      return {
        verdict: 'block',
        message: `Usage guard: can't confirm ${LABEL[w]} usage (last seen ${own.pct.toFixed(1)}%, unconfirmed stop at ${near}%): ${reason}. Work stopped. ${OVERRIDE}`,
      };
    }
    if (reason === 'reset-pending') continue;
    const lk = state.lastKnown && state.lastKnown[w];
    if (!lk) continue;
    if (lk.resetsAt !== null && lk.resetsAt <= nowMs) continue; // that window has reset since
    const band = TOKEN_ERRORS.has(state.lastError) ? thresholdFor(cfg, w) : near;
    if (lk.pct >= band) {
      const why = state.lastError || reason || 'no-data';
      return {
        verdict: 'block',
        message: `Usage guard: can't confirm ${LABEL[w]} usage (last seen ${lk.pct.toFixed(1)}%, unconfirmed stop at ${band}%): ${why}. Work stopped. ${OVERRIDE}`,
      };
    }
  }

  const why = state.lastError || unknown[0].reason || 'no-data';
  return { verdict: 'allow', warn: `Usage guard: usage data unavailable (${why}); allowing work.` };
}

module.exports = { WINDOWS, LABEL, applyReading, updateTripwire, ack, effectiveWindow, needsRefresh, decide, dollars, ackCommand, capMode, thresholdFor, freshCredits, creditsStale, TOKEN_ERRORS, NO_TOKEN_ERRORS };
