'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pluginEnv } = require('./runtime');

const DEFAULTS = Object.freeze({
  threshold_five_hour: 95,
  threshold_seven_day: 95,
  near_limit_fail_closed: 85,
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
    return withExplicit(out, explicit);
  } catch {
    return withExplicit({ ...DEFAULTS }, new Set());
  }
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

module.exports = { DEFAULTS, ENDPOINT, loadConfig, paths };
