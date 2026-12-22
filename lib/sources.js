'use strict';
// Usage data sources. This module must never print or log the token.
const fs = require('fs');
const { execFileSync } = require('child_process');
const { modelKey } = require('./meters');

const KEYCHAIN_SERVICE = 'Claude Code-credentials';

// macOS keeps Claude Code's login in the Keychain, one entry per profile (see keychainService
// in config.js). The output is parsed in memory only.
function defaultKeychain(service = KEYCHAIN_SERVICE) {
  try {
    return execFileSync('security', ['find-generic-password', '-s', service, '-w'], {
      encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return null;
  }
}

function parseCredentials(raw, nowMs) {
  let o;
  try {
    o = JSON.parse(raw).claudeAiOauth;
  } catch {
    return { error: 'bad-credentials' };
  }
  if (!o || typeof o.accessToken !== 'string' || !o.accessToken) return { error: 'bad-credentials' };
  if (typeof o.expiresAt === 'number' && o.expiresAt <= nowMs) return { error: 'token-expired' };
  return { token: o.accessToken };
}

function pctOf(v) {
  // Over-limit values (> 100) are exactly the dangerous case: clamp, never discard.
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(v, 100) : null;
}

function endpointWindow(w) {
  if (!w || typeof w !== 'object') return null;
  const pct = pctOf(w.utilization_precise) ?? pctOf(w.utilization);
  if (pct === null) return null;
  const t = typeof w.resets_at === 'string' ? Date.parse(w.resets_at) : NaN;
  return { pct, resetsAt: Number.isFinite(t) ? t : null };
}

function listWindow(e) {
  const pct = pctOf(e.percent_precise) ?? pctOf(e.percent);
  if (pct === null) return null;
  const t = typeof e.resets_at === 'string' ? Date.parse(e.resets_at) : NaN;
  return { pct, resetsAt: Number.isFinite(t) ? t : null };
}

// Two entries that reduce to the same key: the higher percentage is kept.
function keepHigher(map, key, win) {
  if (!map[key] || win.pct > map[key].pct) map[key] = win;
}

// The newer `limits` list: session (5-hour), weekly_all, and weekly_scoped per model.
function parseLimitsList(list) {
  const base = {};
  const models = {};
  if (!Array.isArray(list)) return { base, models };
  for (const e of list) {
    if (!e || typeof e !== 'object') continue;
    const win = listWindow(e);
    if (!win) continue;
    if (e.kind === 'session') keepHigher(base, 'five_hour', win);
    else if (e.kind === 'weekly_all') keepHigher(base, 'seven_day', win);
    else if (e.kind === 'weekly_scoped') {
      const m = e.scope && e.scope.model;
      const name = m && typeof m.display_name === 'string' ? m.display_name : null;
      const key = modelKey(name);
      if (key) keepHigher(models, key, { ...win, name: name.trim() });
    }
  }
  return { base, models };
}

const OLD_MODEL_KEYS = { seven_day_opus: ['opus', 'Opus'], seven_day_sonnet: ['sonnet', 'Sonnet'] };

function parseEndpoint(body, nowMs) {
  if (!body || typeof body !== 'object') return null;
  const list = parseLimitsList(body.limits);
  const five_hour = list.base.five_hour || endpointWindow(body.five_hour);
  const seven_day = list.base.seven_day || endpointWindow(body.seven_day);
  if (!five_hour && !seven_day) return null;
  const models = list.models;
  for (const [field, [key, name]] of Object.entries(OLD_MODEL_KEYS)) {
    const w = endpointWindow(body[field]);
    if (w && !models[key]) models[key] = { ...w, name };
  }
  const x = body.extra_usage;
  const creditsOn = x && typeof x === 'object' && typeof x.is_enabled === 'boolean' ? x.is_enabled : null;
  let credits = null;
  if (x && typeof x === 'object' && typeof x.used_credits === 'number' && Number.isFinite(x.used_credits)) {
    credits = {
      // Only an explicit false disables credit protection; a missing field must not.
      enabled: x.is_enabled !== false,
      used: x.used_credits,
      limit: typeof x.monthly_limit === 'number' ? x.monthly_limit : null,
    };
  }
  return { at: nowMs, five_hour, seven_day, models, credits, creditsOn };
}

// Session id, model and project folder from the status line input.
function parseStatuslineMeta(input) {
  const o = input && typeof input === 'object' ? input : {};
  const str = (v) => (typeof v === 'string' && v ? v : null);
  const m = o.model && typeof o.model === 'object' ? o.model : null;
  const model = m && (str(m.id) || str(m.display_name)) ? { id: str(m.id), name: str(m.display_name) } : null;
  const ws = o.workspace && typeof o.workspace === 'object' ? o.workspace : {};
  return { sessionId: str(o.session_id), model, projectDir: str(ws.project_dir) || str(ws.current_dir) };
}

function statuslineWindow(w) {
  if (!w || typeof w !== 'object') return null;
  const pct = pctOf(w.used_percentage);
  if (pct === null) return null;
  const s = w.resets_at;
  return { pct, resetsAt: typeof s === 'number' && Number.isFinite(s) ? s * 1000 : null };
}

function parseStatusline(input, nowMs) {
  const rl = input && typeof input === 'object' ? input.rate_limits : null;
  if (!rl || typeof rl !== 'object') return null;
  const five_hour = statuslineWindow(rl.five_hour);
  const seven_day = statuslineWindow(rl.seven_day);
  if (!five_hour && !seven_day) return null;
  return { at: nowMs, five_hour, seven_day };
}

// The credentials file comes first on every platform; only macOS falls back to the Keychain.
function readToken(credPath, nowMs, opts = {}) {
  const platform = opts.platform || process.platform;
  const keychain = opts.keychain || defaultKeychain;
  let raw;
  try {
    raw = fs.readFileSync(credPath, 'utf8');
  } catch {
    if (platform !== 'darwin') return { error: 'no-credentials' };
    let kc = null;
    try { kc = keychain(opts.service || KEYCHAIN_SERVICE); } catch { kc = null; }
    if (typeof kc !== 'string' || !kc.trim()) return { error: 'no-credentials' };
    return parseCredentials(kc, nowMs);
  }
  return parseCredentials(raw, nowMs);
}

async function fetchUsage({ endpoint, token, timeoutMs, fetchImpl = fetch }) {
  // A ref'd timer (unlike AbortSignal.timeout) guarantees the abort fires even if
  // nothing else keeps the event loop alive.
  const ctl = new AbortController();
  const timer = setTimeout(() => {
    const e = new Error('timeout');
    e.name = 'TimeoutError';
    ctl.abort(e);
  }, timeoutMs);
  try {
    let res;
    try {
      res = await fetchImpl(endpoint, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20' },
        signal: ctl.signal,
        redirect: 'error', // the token goes to this address and nowhere else
      });
    } catch (e) {
      const timedOut = ctl.signal.aborted || (e && (e.name === 'TimeoutError' || e.name === 'AbortError'));
      return { error: timedOut ? 'timeout' : e && e.code === 'EPROXY' ? 'proxy' : 'network' };
    }
    if (res.status < 200 || res.status >= 300) {
      const err = { error: `http-${res.status}` };
      if (res.status === 429) {
        let ra = null;
        try { ra = res.headers && typeof res.headers.get === 'function' ? res.headers.get('retry-after') : null; } catch {}
        const n = Number(ra);
        if (ra !== null && Number.isFinite(n) && n > 0) err.retryAfterS = n;
      }
      return err;
    }
    try {
      return { body: JSON.parse(await res.text()) };
    } catch {
      return { error: ctl.signal.aborted ? 'timeout' : 'bad-json' };
    }
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { parseEndpoint, parseStatusline, parseStatuslineMeta, readToken, fetchUsage };
