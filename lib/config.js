'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pluginEnv } = require('./runtime');
const { normalizeLimits, legacyLimits } = require('./limits');

const DEFAULTS = Object.freeze({
  threshold_five_hour: 95,
  threshold_seven_day: 95,
  near_limit_fail_closed: 85,
  unconfirmed_margin: 10,
  endpoint_ttl_s: 60,
  statusline_ttl_s: 60,
  stale_s: 300,
  timeout_ms: 3000,
  lock_stale_ms: 5000,
  credit_cap_usd: null,
  credit_cap_margin_usd: 0.5,
  credit_unknown_block_pct: 98,
  statusline_passthrough: null,
  statusline_passthrough_timeout_ms: 1000,
});

const ENDPOINT = 'https://api.anthropic.com/api/oauth/usage';

function loadConfig(dir) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return withExplicit({ ...DEFAULTS }, new Set());
    const out = { ...DEFAULTS };
    const explicit = new Set();
    for (const k of Object.keys(DEFAULTS)) {
      if (typeof raw[k] !== 'number' || !Number.isFinite(raw[k])) continue;
      if (k === 'credit_cap_usd' && raw[k] < 0) continue;
      out[k] = raw[k];
      explicit.add(k);
    }
    if (typeof raw.statusline_passthrough === 'string' && raw.statusline_passthrough.trim()) {
      out.statusline_passthrough = raw.statusline_passthrough;
    }
    if (explicit.has('unconfirmed_margin') && out.unconfirmed_margin < 0) out.unconfirmed_margin = DEFAULTS.unconfirmed_margin;
    else if (!explicit.has('unconfirmed_margin') && explicit.has('near_limit_fail_closed')) {
      out.unconfirmed_margin = Math.max(0, 95 - out.near_limit_fail_closed);
    }
    withExplicit(out, explicit);
    const { limits, problems } = normalizeLimits(raw.limits, 'global');
    out.limits = foldLegacy(limits, legacyLimits(out));
    out.limitProblems = problems;
    const c = out.limits.credits;
    out.credit_cap_usd = c && typeof c.hard === 'number' && c.hard > 0 ? c.hard : null;
    return out;
  } catch {
    return withExplicit({ ...DEFAULTS }, new Set());
  }
}

// Legacy settings fill only the slots the limits key leaves unset.
function foldLegacy(limits, legacy) {
  const out = { ...limits };
  for (const [meter, slots] of Object.entries(legacy)) out[meter] = { ...slots, ...(out[meter] || {}) };
  return out;
}

const LEGACY_KEYS = ['threshold_five_hour', 'threshold_seven_day', 'credit_cap_usd'];

// Changes the limits set everywhere. A 0.2.0 file is rewritten once: its thresholds and cap
// become lines, and near_limit_fail_closed becomes unconfirmed_margin. Other keys stay.
function saveGlobalLimits(dir, mutate) {
  const file = path.join(dir, 'config.json');
  let raw = {};
  try {
    const r = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (r && typeof r === 'object' && !Array.isArray(r)) raw = r;
  } catch {}
  const cfg = loadConfig(dir);
  const limits = mutate(cfg.limits || {});
  const out = { ...raw };
  for (const k of LEGACY_KEYS) delete out[k];
  if (typeof raw.near_limit_fail_closed === 'number') {
    if (typeof raw.unconfirmed_margin !== 'number') out.unconfirmed_margin = cfg.unconfirmed_margin;
    delete out.near_limit_fail_closed;
  }
  out.limits = limits;
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(out, null, 2) + '\n');
  fs.renameSync(tmp, file);
  return limits;
}

// Which keys the user set in config.json, kept off the enumerable keys so cfg stays plain.
function withExplicit(cfg, explicit) {
  Object.defineProperty(cfg, 'explicit', { value: explicit, enumerable: false });
  return cfg;
}

// Data folder: USAGE_GUARD_DIR (tests), else the plugin's persistent data folder when running
// as a plugin hook, else this copy's own folder (manual install, or the plugin's runtime copy).
function paths(env = process.env) {
  const plugin = pluginEnv(env);
  const dir = env.USAGE_GUARD_DIR || (plugin && plugin.data) || path.resolve(__dirname, '..');
  const configDir = env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  return {
    dir,
    configDir,
    config: path.join(dir, 'config.json'),
    state: path.join(dir, 'state.json'),
    lock: path.join(dir, 'refresh.lock'),
    log: path.join(dir, 'usage-guard.log'),
    // USAGE_GUARD_CREDENTIALS is for tests. The endpoint is pinned: no override exists.
    credentials: env.USAGE_GUARD_CREDENTIALS || path.join(configDir, '.credentials.json'),
  };
}

module.exports = { DEFAULTS, ENDPOINT, loadConfig, saveGlobalLimits, paths };
