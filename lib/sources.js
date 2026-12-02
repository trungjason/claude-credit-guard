'use strict';
// Usage data sources. This module must never print or log the token.
const fs = require('fs');
const { execFileSync } = require('child_process');

const KEYCHAIN_SERVICE = 'Claude Code-credentials';

// macOS keeps Claude Code's login in the Keychain. The output is parsed in memory only.
function defaultKeychain() {
  try {
    return execFileSync('security', ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-w'], {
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

function parseEndpoint(body, nowMs) {
  if (!body || typeof body !== 'object') return null;
  const five_hour = endpointWindow(body.five_hour);
  const seven_day = endpointWindow(body.seven_day);
  if (!five_hour && !seven_day) return null;
  const x = body.extra_usage;
  let credits = null;
  if (x && typeof x === 'object' && typeof x.used_credits === 'number' && Number.isFinite(x.used_credits)) {
    credits = {
      // Only an explicit false disables credit protection; a missing field must not.
      enabled: x.is_enabled !== false,
      used: x.used_credits,
      limit: typeof x.monthly_limit === 'number' ? x.monthly_limit : null,
    };
  }
  return { at: nowMs, five_hour, seven_day, credits };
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
    try { kc = keychain(); } catch { kc = null; }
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
      });
    } catch (e) {
      const timedOut = ctl.signal.aborted || (e && (e.name === 'TimeoutError' || e.name === 'AbortError'));
      return { error: timedOut ? 'timeout' : 'network' };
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

module.exports = { parseEndpoint, parseStatusline, readToken, fetchUsage };
