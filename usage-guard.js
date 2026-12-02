#!/usr/bin/env node
'use strict';
// Usage guard: stops Claude Code before plan limits spill into usage credits.
// Modes: statusline | hook | ack | status. See README.md and
// docs/superpowers/specs/2026-12-02-claude-credit-guard-design.md.
const fs = require('fs');
const { loadConfig, paths, ENDPOINT } = require('./lib/config');
const { readState, writeState, tryLock, log } = require('./lib/state');
const { parseEndpoint, parseStatusline, readToken, fetchUsage } = require('./lib/sources');
const { applyReading, ack, effectiveWindow, needsRefresh, decide, dollars, capMode } = require('./lib/decide');
const { formatReset, blockOutput, statusLineText } = require('./lib/format');
const { parseSessionCaps, hasCaps, updateSession, sessionVerdict } = require('./lib/session');
const { runPassthrough, combine } = require('./lib/passthrough');
const { pluginEnv, syncRuntime, packageVersion } = require('./lib/runtime');

const HOOK_EVENTS = new Set(['UserPromptSubmit', 'PreToolUse', 'PostToolUse']);
const BACKOFF_MAX_MS = 300000;
const out = (stdout = '', exitCode = 0, stderr = '') => ({ stdout, stderr, exitCode });

async function refreshIfNeeded(state, cfg, p, nowMs, fetchImpl, force = false, tokenOpts = {}) {
  const ttl = cfg.endpoint_ttl_s * 1000;
  const throttled = () => (state.lastAttemptAt && nowMs - state.lastAttemptAt < ttl && nowMs >= state.lastAttemptAt)
    || (typeof state.backoffUntil === 'number' && nowMs < state.backoffUntil);
  if (!force && (!needsRefresh(state, cfg, nowMs) || throttled())) return state;
  const release = tryLock(p.lock, cfg.lock_stale_ms, Date.now());
  if (!release) return state;
  try {
    state = readState(p.state); // another session may have refreshed meanwhile
    if (!force && (!needsRefresh(state, cfg, nowMs) || throttled())) return state;
    state = { ...state, lastAttemptAt: nowMs };
    const t = readToken(p.credentials, nowMs, tokenOpts);
    if (t.error) {
      state.lastError = t.error;
    } else {
      const r = await fetchUsage({ endpoint: ENDPOINT, token: t.token, timeoutMs: cfg.timeout_ms, fetchImpl });
      if (r.error) {
        state.lastError = r.error;
        if (r.error === 'http-429') {
          // Rate limited: honour Retry-After, else double the wait each time, up to 5 minutes.
          const count = (state.backoffCount || 0) + 1;
          const wait = r.retryAfterS ? r.retryAfterS * 1000 : Math.min(ttl * 2 ** (count - 1), BACKOFF_MAX_MS);
          state.backoffCount = count;
          state.backoffUntil = nowMs + wait;
        }
      } else {
        state.backoffCount = 0;
        state.backoffUntil = null;
        const reading = parseEndpoint(r.body, nowMs);
        if (reading) state = applyReading(state, reading, 'endpoint', cfg);
        else state.lastError = 'unknown-shape';
      }
    }
    if (state.lastError) log(p.log, `refresh failed: ${state.lastError}`);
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
    writeState(ctx.p.state, next);
    return next;
  } finally {
    release();
  }
}

async function hookMode(io, ctx) {
  let ev;
  try {
    ev = JSON.parse(io.stdin);
  } catch {
    return out();
  }
  if (!ev || !HOOK_EVENTS.has(ev.hook_event_name)) return out();
  if (ctx.env.USAGE_GUARD_OFF === '1') return out();
  try {
    let state = readState(ctx.p.state);
    state = await refreshIfNeeded(state, ctx.cfg, ctx.p, ctx.now, ctx.fetchImpl, false, ctx.tokenOpts);
    const sid = String(ev.session_id || 'unknown');
    const { caps, invalid } = parseSessionCaps(ctx.env);
    let sessionRecorded = false;
    if (hasCaps(caps) && ev.session_id) {
      // Record or rebase this session's baseline. If the lock stays busy, skip the
      // session check for this call; the next hook records it.
      try {
        const next = withLock(ctx, (fresh) => updateSession(fresh, sid, caps, ctx.cfg, ctx.now), 500);
        if (next) { state = { ...state, sessions: next.sessions }; sessionRecorded = true; }
      } catch (e) {
        log(ctx.p.log, `ERROR write: ${e.code || e.message}`);
      }
    }
    let d = decide(state, ctx.cfg, ctx.now, ctx.fmt);
    if (d.verdict !== 'block' && sessionRecorded) {
      const sv = sessionVerdict(state, sid, caps, ctx.cfg, ctx.now, ctx.fmt);
      if (sv.verdict === 'block') d = sv;
    }
    if (d.verdict === 'block') {
      log(ctx.p.log, `BLOCK ${ev.hook_event_name} ${ev.tool_name || ''} ${d.message}`);
      return out(JSON.stringify(blockOutput(ev.hook_event_name, d.message)));
    }
    const envWarn = invalid.map((x) => `Usage guard: ignoring ${x.name}=${x.value} (must be a number above 0 and at most 100).`).join(' ');
    if (envWarn) d = { ...d, warn: d.warn ? `${envWarn} ${d.warn}` : envWarn };
    if (d.warn) {
      if (!state.warned.includes(sid)) {
        try {
          withLock(ctx, (fresh) => ({ ...fresh, warned: [...fresh.warned.filter((x) => x !== sid), sid] }));
        } catch (e) {
          log(ctx.p.log, `ERROR write: ${e.code || e.message}`);
        }
        log(ctx.p.log, `WARN ${sid} ${d.warn}`);
        return out(JSON.stringify({ systemMessage: d.warn }));
      }
    }
    return out();
  } catch (e) {
    log(ctx.p.log, `ERROR hook: ${e && e.stack ? e.stack : e}`);
    return out(JSON.stringify({ systemMessage: `Usage guard error: ${e && e.message}; allowing work.` }));
  }
}

async function statuslineMode(io, ctx) {
  try {
    let input = {};
    try { input = JSON.parse(io.stdin || '{}'); } catch {}
    const seen = !!(input && typeof input === 'object' && input.rate_limits);
    const sl = parseStatusline(input, ctx.now);
    const update = (s) => {
      const next = sl ? applyReading(s, sl, 'statusline') : { ...s };
      next.statuslineSeen = seen;
      return next;
    };
    let state = null;
    try { state = withLock(ctx, update); } catch (e) { log(ctx.p.log, `ERROR write: ${e.code || e.message}`); }
    if (!state) state = update(readState(ctx.p.state)); // lock busy: in memory only
    state = await refreshIfNeeded(state, ctx.cfg, ctx.p, ctx.now, ctx.fetchImpl, false, ctx.tokenOpts);
    const d = ctx.env.USAGE_GUARD_OFF === '1' ? { verdict: 'allow' } : decide(state, ctx.cfg, ctx.now, ctx.fmt);
    const { caps } = parseSessionCaps(ctx.env);
    const session = hasCaps(caps) && input && input.session_id ? { id: String(input.session_id), caps } : null;
    const guard = statusLineText(state, ctx.cfg, ctx.now, d.verdict, session);
    let user = null;
    if (ctx.cfg.statusline_passthrough) {
      const t = ctx.cfg.statusline_passthrough_timeout_ms;
      user = runPassthrough(ctx.cfg.statusline_passthrough, io.stdin || '', t > 0 ? t : 1000);
      if (user === null) log(ctx.p.log, 'passthrough: your status line command failed or printed nothing');
    }
    return out(combine(user, guard));
  } catch (e) {
    log(ctx.p.log, `ERROR statusline: ${e && e.stack ? e.stack : e}`);
    return out('usage-guard error');
  }
}

async function ackMode(io, ctx) {
  if (capMode(ctx.cfg)) return out('Usage guard: a credit cap is set, so there is no tripwire to clear.\n');
  const refreshed = await refreshIfNeeded(readState(ctx.p.state), ctx.cfg, ctx.p, ctx.now, ctx.fetchImpl, true, ctx.tokenOpts);
  if (refreshed.lastError || !refreshed.credits) {
    return out('', 1, `Usage guard: credits unknown (${refreshed.lastError || 'no-data'}); try again.\n`);
  }
  const credits = refreshed.credits;
  let done;
  try {
    done = withLock(ctx, (s) => ({ ...s, credits, tripwire: ack(s.tripwire, credits) }), 3000);
  } catch (e) {
    return out('', 1, `Usage guard: could not save (${e.code || e.message}); try again.\n`);
  }
  if (!done) return out('', 1, 'Usage guard: state is busy; try again.\n');
  log(ctx.p.log, `ACK baseline ${credits.used}`);
  return out(`Usage guard: tripwire cleared; baseline ${dollars(credits.used)}.\n`);
}

async function statusMode(io, ctx) {
  let state = readState(ctx.p.state);
  state = await refreshIfNeeded(state, ctx.cfg, ctx.p, ctx.now, ctx.fetchImpl, false, ctx.tokenOpts);
  const summary = {
    five_hour: effectiveWindow(state, 'five_hour', ctx.cfg, ctx.now),
    seven_day: effectiveWindow(state, 'seven_day', ctx.cfg, ctx.now),
    tripwire: state.tripwire,
    credits: state.credits,
    lastError: state.lastError,
    statuslineSeen: state.statuslineSeen,
    decision: decide(state, ctx.cfg, ctx.now, ctx.fmt),
  };
  return out(JSON.stringify(summary, null, 2) + '\n');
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
  const tz = env.USAGE_GUARD_TZ || undefined;
  const ctx = {
    env,
    p,
    cfg: loadConfig(p.dir),
    now: typeof io.nowMs === 'number' ? io.nowMs : Date.now(),
    fetchImpl: io.fetchImpl || fetch,
    tokenOpts: { platform: io.platform, keychain: io.keychain },
    fmt: (ms) => formatReset(ms, tz),
  };
  switch (argv[0]) {
    case 'hook': return hookMode(io, ctx);
    case 'statusline': return statuslineMode(io, ctx);
    case 'ack': return ackMode(io, ctx);
    case 'status': return statusMode(io, ctx);
    default: return out('', 1, 'usage: usage-guard.js statusline|hook|ack|status\n');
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
