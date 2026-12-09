'use strict';
// Pure decision logic: no I/O. Times are epoch ms.
const path = require('path');
const { pluginEnv } = require('./runtime');
const { winOf, label } = require('./meters');
const { linesFor, globalLimits, creditMode } = require('./limits');

const WINDOWS = ['five_hour', 'seven_day'];
const LABEL = { five_hour: '5-hour', seven_day: 'weekly' };
const TOLERANCE = 0.5; // cents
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

// Credit modes (lib/limits creditMode): 'tripwire' stops at the first cent, 'budget' stops at
// a monthly dollar amount, 'off' does neither.
function capMode(cfg) {
  return creditMode(cfg) === 'budget';
}

function capUsd(cfg) {
  const c = globalLimits(cfg).credits;
  return c && typeof c.hard === 'number' ? c.hard : null;
}

// A reset time that moved by more than this is a new window. The status line reports whole
// seconds and the endpoint microseconds, so smaller differences are jitter.
const RESET_TOLERANCE_MS = 300000;

function isNewWindow(entry, eff) {
  if (eff.resetsAt === null) return false;
  if (entry.resetsAt === null || entry.resetsAt === undefined) return true;
  return eff.resetsAt - entry.resetsAt > RESET_TOLERANCE_MS;
}

const WHERE = { global: 'set everywhere', project: 'set for this project', session: 'set for this session', launch: 'set at launch' };

// The lines that apply when nothing is known about the session: global and default lines.
function defaultView(state, cfg) {
  return {
    lines: linesFor({ global: globalLimits(cfg), creditsOn: state ? state.creditsOn : null, creditMode: creditMode(cfg) }),
    budgets: { five_hour: null, seven_day: null },
    passes: {},
    unknownModelLines: [],
  };
}

// The lowest hard line for each window key, in a stable order: 5-hour, weekly, then models.
function hardByKey(lines) {
  const out = new Map([['five_hour', null], ['seven_day', null]]);
  for (const l of lines || []) {
    if (l.kind !== 'hard') continue;
    const cur = out.get(l.key);
    if (!cur || l.value < cur.value) out.set(l.key, l);
  }
  return out;
}

function applyReading(state, reading, source, cfg = null) {
  const next = {
    ...state,
    readings: { ...state.readings, [source]: reading },
    lastKnown: { ...state.lastKnown },
  };
  const keys = [...WINDOWS, ...Object.keys(reading.models || {})];
  for (const w of keys) {
    const win = winOf(reading, w);
    if (win) next.lastKnown[w] = { pct: win.pct, resetsAt: win.resetsAt, at: reading.at };
  }
  // The highest plan figure seen since the last credit reading: once past the inference line,
  // the last credit figure can't be trusted until the endpoint reports credits again.
  const plan = WINDOWS.map((w) => winOf(reading, w)).filter(Boolean).map((win) => win.pct);
  const top = plan.length ? Math.max(...plan) : null;
  if (source === 'endpoint' && reading.credits && typeof reading.credits.used === 'number') next.peakSinceCredits = top === null ? 0 : top;
  else if (top !== null) next.peakSinceCredits = Math.max(state.peakSinceCredits || 0, top);
  if (source === 'endpoint') {
    next.lastError = null;
    if (reading.creditsOn === true || reading.creditsOn === false) next.creditsOn = reading.creditsOn;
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

// A model meter comes from the endpoint alone, so its reading lasts as long as the endpoint is
// left alone (interval + stale_s). The 5-hour and weekly meters keep stale_s.
function effectiveWindow(state, w, cfg, nowMs, view) {
  const all = [];
  for (const source of ['endpoint', 'statusline']) {
    const r = state.readings && state.readings[source];
    const win = winOf(r, w);
    if (win) all.push({ source, at: r.at, age: nowMs - r.at, pct: win.pct, resetsAt: win.resetsAt });
  }
  const fresh = all.filter((c) => c.age <= ttlMs(c.source, cfg));
  if (fresh.length) return pickMax(fresh);
  const limit = WINDOWS.includes(w) ? cfg.stale_s * 1000 : endpointValidMs(state, cfg, nowMs, view);
  return pickMax(all.filter((c) => c.age <= limit));
}

function statuslineFresh(state, cfg, nowMs) {
  const r = state.readings && state.readings.statusline;
  return !!r && nowMs - r.at <= cfg.statusline_ttl_s * 1000;
}

// The higher of the 5-hour and weekly figures, each the higher of its effective reading and
// its last known figure in the current window. Null when either window has no figure.
function planPct(state, cfg, nowMs) {
  let top = -Infinity;
  for (const w of WINDOWS) {
    const vals = [];
    const eff = effectiveWindow(state, w, cfg, nowMs);
    if (eff.status === 'known') vals.push(eff.pct);
    const lk = state.lastKnown && state.lastKnown[w];
    if (lk && (lk.resetsAt === null || lk.resetsAt > nowMs)) vals.push(lk.pct);
    if (!vals.length) return null;
    top = Math.max(top, ...vals);
  }
  return top;
}

const FAR_POINTS = 30;
const NEAR_POINTS = 10;
const MID_INTERVAL_MS = 300000;

// How long to leave the usage address alone, from the headroom to the nearest point the
// endpoint is needed for: credits (a plan meter at 100%) and model lines. Without a fresh
// status line the endpoint is the only source for the plan meters: the near-limit cadence.
function refreshIntervalMs(state, cfg, nowMs, view = defaultView(state, cfg)) {
  const min = cfg.endpoint_ttl_s * 1000;
  const max = Math.max(cfg.endpoint_max_s * 1000, min);
  const mid = Math.min(Math.max(MID_INTERVAL_MS, min), max);
  if (!statuslineFresh(state, cfg, nowMs)) return min;
  let headroom = Infinity;
  // Credits switched off on the account still count: the user may switch them on at the limit.
  if (creditMode(cfg) !== 'off') {
    const p = planPct(state, cfg, nowMs);
    if (p === null) return min;
    headroom = 100 - p;
  }
  const r = state.readings && state.readings.endpoint;
  const models = (r && r.models) || {};
  for (const l of [...(view.lines || []), ...(view.unknownModelLines || [])]) {
    if (WINDOWS.includes(l.key) || !models[l.key]) continue; // a model the account doesn't report
    // A line already reached stays reached until its window resets (needsRefresh checks that).
    if (models[l.key].pct >= l.value) continue;
    headroom = Math.min(headroom, l.value - models[l.key].pct);
  }
  if (headroom >= FAR_POINTS) return max;
  if (headroom >= NEAR_POINTS) return mid;
  return min;
}

function endpointValidMs(state, cfg, nowMs, view) {
  return refreshIntervalMs(state, cfg, nowMs, view || defaultView(state, cfg)) + cfg.stale_s * 1000;
}

function needsRefresh(state, cfg, nowMs, view = defaultView(state, cfg)) {
  const r = state.readings && state.readings.endpoint;
  if (!r) return true;
  if (nowMs - r.at > refreshIntervalMs(state, cfg, nowMs, view)) return true;
  for (const l of view.lines) {
    const win = winOf(r, l.key);
    if (win && win.pct >= l.value && win.resetsAt !== null && r.at < win.resetsAt && win.resetsAt <= nowMs) return true;
  }
  return false;
}

function decide(state, cfg, nowMs, fmt, view = defaultView(state, cfg)) {
  const d = decideCore(state, cfg, nowMs, fmt, view);
  if (d.verdict !== 'allow') return d;
  let extra = null;
  const mode = creditMode(cfg);
  if (mode === 'off' || state.creditsOn === false) {
    // Credits can't be spent (or the user turned their protection off): nothing to warn about.
  } else if (NO_TOKEN_ERRORS.has(state.lastError)) {
    extra = `Usage guard: no login token found (${state.lastError}); credit protection is off. Plan limits still apply through the status line.`;
  } else if (!d.warn && mode === 'tripwire' && state.lastError && creditsStale(state, cfg, nowMs, view)) {
    // Only when nothing else is being warned about: a "usage data unavailable" warning already covers it.
    extra = `Usage guard: can't read credit spend (${state.lastError}); the credit tripwire is paused. Plan limits still apply.`;
  }
  if (!extra) return d;
  return { verdict: 'allow', warn: d.warn ? `${d.warn} ${extra}` : extra };
}

// True when credit protection is blind: credits are on (or unknown) but no fresh figure exists.
function creditsStale(state, cfg, nowMs, view) {
  if (state.credits && state.credits.enabled === false) return false;
  return !freshCredits(state, cfg, nowMs, view) && !creditsInferred(state, cfg, nowMs);
}

const INFER_MAX_PCT = 90;

// Credits are spent only once a plan meter is used up. With a fresh status line, both plan
// meters at or under 90% and none above 90% since the last credit reading, that reading's
// figure still holds. The latest endpoint reading must have carried credits (see F1).
function creditsInferred(state, cfg, nowMs) {
  const r = state.readings && state.readings.endpoint;
  const c = r && r.credits;
  if (!c || typeof c.used !== 'number') return false;
  if (!statuslineFresh(state, cfg, nowMs)) return false;
  const p = planPct(state, cfg, nowMs);
  if (p === null || p > INFER_MAX_PCT) return false;
  return (state.peakSinceCredits || 0) <= INFER_MAX_PCT;
}

// Credit data counts only when the latest endpoint reading carried it and is recent.
// A reading without credits (field missing or renamed) means "spend unknown".
function freshCredits(state, cfg, nowMs, view) {
  const r = state.readings && state.readings.endpoint;
  if (!r || nowMs - r.at > endpointValidMs(state, cfg, nowMs, view)) return null;
  const c = r.credits;
  return c && typeof c.used === 'number' ? c : null;
}

function capVerdict(state, cfg, nowMs) {
  const cap = capUsd(cfg);
  const margin = cfg.credit_cap_margin_usd;
  const c = freshCredits(state, cfg, nowMs) || (creditsInferred(state, cfg, nowMs) ? state.readings.endpoint.credits : null);
  const fresh = !!c;
  if (fresh) {
    if (c.enabled !== false && c.used >= (cap - margin) * 100) {
      return {
        verdict: 'block',
        stop: 'credits',
        cause: 'budget',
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
        stop: 'credits',
        cause: 'unconfirmed',
        message: `Usage guard: can't confirm credit spend (last seen ${pct.toFixed(1)}% of the ${LABEL[w]} limit, stop at ${line}%): ${state.lastError || 'no-data'}. Work stopped.`,
      };
    }
  }
  return null;
}

function hardMessage(line, eff, fmt) {
  if (line.scope === 'default') {
    return `Usage guard: ${label(line.key)} limit at ${eff.pct.toFixed(1)}% (stop at ${line.value}%). Resets ${fmt(eff.resetsAt)}. Work stopped to avoid usage credits.`;
  }
  const resets = eff.resetsAt !== null ? ` Resets ${fmt(eff.resetsAt)}.` : '';
  return `Usage guard: ${label(line.key)} limit at ${eff.pct.toFixed(1)}% (hard stop at ${line.value}%, ${WHERE[line.scope] || line.scope}).${resets} Work stopped.`;
}

// Ask lines: reached when the window is known, at or above the line, and not yet reset.
// An unreadable window never causes an ask stop; it joins the "unavailable" warning
// (pushed onto unknown). A line is passed when the session's pass covers it in this window.
function askVerdict(state, cfg, nowMs, fmt, view, unknown) {
  const byKey = new Map();
  for (const l of view.lines || []) {
    if (l.kind !== 'ask') continue;
    if (!byKey.has(l.key)) byKey.set(l.key, []);
    byKey.get(l.key).push(l);
  }
  const keys = [...byKey.keys()].sort((a, b) => order(a) - order(b));
  const reached = [];
  let first = null;
  for (const key of keys) {
    const eff = effectiveWindow(state, key, cfg, nowMs, view);
    if (eff.status !== 'known') {
      if (!unknown.some((u) => u.w === key)) unknown.push({ w: key, reason: null, off: true });
      continue;
    }
    if (eff.resetsAt !== null && eff.resetsAt <= nowMs) continue;
    const pass = view.passes && view.passes[key];
    const lines = byKey.get(key)
      .filter((l) => eff.pct >= l.value && !linePassed(pass, l, eff))
      .sort((a, b) => a.value - b.value);
    for (const l of lines) {
      if (!reached.some((r) => r.key === key && r.value === l.value)) reached.push({ key, value: l.value, resetsAt: eff.resetsAt });
    }
    if (lines.length && !first) first = { line: lines[0], eff };
  }
  if (!first) return null;
  const { line, eff } = first;
  const resets = eff.resetsAt !== null ? ` Resets ${fmt(eff.resetsAt)}.` : '';
  return {
    verdict: 'block',
    stop: 'ask',
    cause: 'ask',
    reached,
    message: `Usage guard: ${label(line.key)} limit at ${eff.pct.toFixed(1)}% (your limit: ${line.value}%, ${WHERE[line.scope] || line.scope}).${resets} Work stopped.`,
  };
}

// True when this session's continue covers a line in the current window: an ask line up to
// the pass's upTo, or a built-in default hard line when the pass says default. A hard line the
// user set is never passed.
function linePassed(pass, line, eff) {
  if (!pass || isNewWindow(pass, eff)) return false;
  if (line.kind === 'ask') return typeof pass.upTo === 'number' && line.value <= pass.upTo;
  return line.kind === 'hard' && line.scope === 'default' && pass.default === true;
}

const order = (k) => (k === 'five_hour' ? 0 : k === 'seven_day' ? 1 : 2);

function decideCore(state, cfg, nowMs, fmt, view) {
  const mode = creditMode(cfg);
  if (mode === 'budget' && state.creditsOn !== false) {
    const v = capVerdict(state, cfg, nowMs);
    if (v) return v;
  }
  const tw = state.tripwire || {};
  if (tw.tripped && mode === 'tripwire') {
    return {
      verdict: 'block',
      stop: 'credits',
      cause: 'tripwire',
      message: `Usage guard: usage credits rose from ${dollars(tw.from)} to ${dollars(tw.to)}. Work stopped.`,
    };
  }

  // A default line passed by this session's continue is dropped, with its unconfirmed band.
  const passes = view.passes || {};
  const hardLines = (view.lines || []).filter((l) => !(l.scope === 'default'
    && linePassed(passes[l.key], l, effectiveWindow(state, l.key, cfg, nowMs, view))));
  const unknown = [];
  for (const [w, line] of hardByKey(hardLines)) {
    const eff = effectiveWindow(state, w, cfg, nowMs, view);
    if (!line) {
      if (eff.status === 'unknown') unknown.push({ w, reason: null, off: true });
      continue;
    }
    const thr = line.value;
    if (eff.status === 'known' && eff.pct >= thr) {
      if (eff.resetsAt !== null && eff.resetsAt > nowMs) {
        const isDefault = line.scope === 'default';
        const v = { verdict: 'block', stop: isDefault ? 'default' : 'hard', cause: 'line', line: { key: line.key, value: line.value, scope: line.scope }, message: hardMessage(line, eff, fmt) };
        if (isDefault) v.reached = [{ key: line.key, value: line.value, resetsAt: eff.resetsAt, default: true }];
        return v;
      }
      // A reading taken AFTER its own reset time that still reports >= threshold
      // contradicts itself: treat as "no data" with that reading as last known (spec step 3).
      // A reading taken BEFORE a reset that has since passed is simply outdated.
      const postReset = eff.resetsAt === null || eff.at >= eff.resetsAt;
      unknown.push({ w, thr, reason: 'reset-pending', lk: postReset ? { pct: eff.pct, resetsAt: null } : null });
    } else if (eff.status === 'unknown') {
      unknown.push({ w, thr, reason: null });
    }
  }

  const margin = typeof cfg.unconfirmed_margin === 'number' ? cfg.unconfirmed_margin : 10;
  for (const { w, thr, reason, lk: own, off } of unknown) {
    if (off) continue; // no hard line on that window
    const near = Math.max(0, thr - margin);
    if (own && own.pct >= near) {
      return {
        verdict: 'block',
        stop: 'hard',
        cause: 'unconfirmed',
        message: `Usage guard: can't confirm ${label(w)} usage (last seen ${own.pct.toFixed(1)}%, unconfirmed stop at ${near}%): ${reason}. Work stopped.`,
      };
    }
    if (reason === 'reset-pending') continue;
    const lk = state.lastKnown && state.lastKnown[w];
    if (!lk) continue;
    if (lk.resetsAt !== null && lk.resetsAt <= nowMs) continue; // that window has reset since
    const band = TOKEN_ERRORS.has(state.lastError) ? thr : near;
    if (lk.pct >= band) {
      const why = state.lastError || reason || 'no-data';
      return {
        verdict: 'block',
        stop: 'hard',
        cause: 'unconfirmed',
        message: `Usage guard: can't confirm ${label(w)} usage (last seen ${lk.pct.toFixed(1)}%, unconfirmed stop at ${band}%): ${why}. Work stopped.`,
      };
    }
  }

  const a = askVerdict(state, cfg, nowMs, fmt, view, unknown);
  if (a) return a;
  if (!unknown.length) return { verdict: 'allow' };
  const why = state.lastError || unknown[0].reason || 'no-data';
  return { verdict: 'allow', warn: `Usage guard: usage data unavailable (${why}); allowing work.` };
}

module.exports = { creditsInferred, statuslineFresh, planPct, refreshIntervalMs, endpointValidMs, WINDOWS, LABEL, WHERE, RESET_TOLERANCE_MS, isNewWindow, linePassed, applyReading, updateTripwire, ack, effectiveWindow, needsRefresh, decide, defaultView, dollars, ackCommand, capMode, capUsd, freshCredits, creditsStale, TOKEN_ERRORS, NO_TOKEN_ERRORS };
