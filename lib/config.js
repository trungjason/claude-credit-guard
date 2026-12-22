'use strict';
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pluginEnv } = require('./runtime');
const { normalizeLimits, legacyLimits } = require('./limits');
const { readJsonObject, readForUpdate, writeJson } = require('./files');

const DEFAULTS = Object.freeze({
  threshold_five_hour: 95,
  threshold_seven_day: 95,
  near_limit_fail_closed: 85,
  unconfirmed_margin: 10,
  endpoint_ttl_s: 60,
  endpoint_max_s: 900,
  statusline_ttl_s: 60,
  stale_s: 300,
  timeout_ms: 3000,
  lock_stale_ms: 5000,
  credit_cap_usd: null,
  credit_cap_margin_usd: 0.5,
  credit_unknown_block_pct: 98,
  statusline_passthrough: null,
  statusline_passthrough_timeout_ms: 1000,
  statusline_style: 'rich',
  statusline_model: true,
  heads_up_points: 10,
  notify: false,
});

const STYLES = ['rich', 'plain'];

const ENDPOINT = 'https://api.anthropic.com/api/oauth/usage';

function loadConfig(dir) {
  try {
    const { raw, why } = readJsonObject(path.join(dir, 'config.json'));
    if (!raw) {
      const cfg = withExplicit({ ...DEFAULTS }, new Set());
      if (why) cfg.configError = `config.json ${why}, so the limits and settings in it are not applied. Fix or delete ${path.join(dir, 'config.json')}`;
      return cfg;
    }
    const out = { ...DEFAULTS };
    const explicit = new Set();
    for (const k of Object.keys(DEFAULTS)) {
      if (typeof DEFAULTS[k] === 'boolean' && typeof raw[k] === 'boolean') out[k] = raw[k];
      if (typeof DEFAULTS[k] === 'boolean' || k === 'statusline_style') continue;
      if (typeof raw[k] !== 'number' || !Number.isFinite(raw[k])) continue;
      if (k === 'credit_cap_usd' && raw[k] < 0) continue;
      out[k] = raw[k];
      explicit.add(k);
    }
    if (typeof raw.statusline_passthrough === 'string' && raw.statusline_passthrough.trim()) {
      out.statusline_passthrough = raw.statusline_passthrough;
    }
    if (STYLES.includes(raw.statusline_style)) out.statusline_style = raw.statusline_style;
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
  const raw = readForUpdate(file);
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
  writeJson(file, out);
  return limits;
}

// Changes one setting and leaves the rest of the file as it is.
function saveSetting(dir, key, value) {
  const file = path.join(dir, 'config.json');
  writeJson(file, { ...readForUpdate(file), [key]: value });
}

// Which keys the user set in config.json, kept off the enumerable keys so cfg stays plain.
function withExplicit(cfg, explicit) {
  Object.defineProperty(cfg, 'explicit', { value: explicit, enumerable: false });
  return cfg;
}

// The Claude Code profile (config folder) a guard copy belongs to, judged by where it sits:
// <profile>/plugins/data/<name> (the plugin's data folder) or <profile>/claude-credit-guard
// next to that profile's settings.json (manual install). Null anywhere else, such as a repo clone.
function profileOf(dir) {
  const parent = path.dirname(dir);
  if (path.basename(parent) === 'data' && path.basename(path.dirname(parent)) === 'plugins') {
    return path.dirname(path.dirname(parent));
  }
  if (path.basename(dir) === 'claude-credit-guard' && fs.existsSync(path.join(parent, 'settings.json'))) return parent;
  return null;
}

// Claude Code's macOS Keychain entry: one per profile. With CLAUDE_CONFIG_DIR set (or
// CLAUDE_SECURESTORAGE_CONFIG_DIR non-empty), the name ends in the first 8 hex digits of
// sha256 of that folder, spelled as given.
function keychainService(env, configDir, envDirUsed) {
  const base = 'Claude Code-credentials';
  const secure = env.CLAUDE_SECURESTORAGE_CONFIG_DIR;
  let dir;
  if (secure !== undefined) dir = secure;
  else if (envDirUsed) dir = env.CLAUDE_CONFIG_DIR;
  else if (path.resolve(configDir) !== path.resolve(os.homedir(), '.claude')) dir = configDir;
  if (!dir) return base;
  return `${base}-${crypto.createHash('sha256').update(dir.normalize('NFC')).digest('hex').slice(0, 8)}`;
}

// Data folder: USAGE_GUARD_DIR (tests), else the plugin's persistent data folder when running
// as a plugin hook, else this copy's own folder (manual install, or the plugin's runtime copy).
// Profile: the one the data folder sits in, so a terminal command run without CLAUDE_CONFIG_DIR
// still reads the right login; else CLAUDE_CONFIG_DIR; else ~/.claude.
function paths(env = process.env, here = path.resolve(__dirname, '..')) {
  const plugin = pluginEnv(env);
  const dir = env.USAGE_GUARD_DIR || (plugin && plugin.data) || here;
  const own = profileOf(path.resolve(dir));
  const envDir = env.CLAUDE_CONFIG_DIR || null;
  const envDirUsed = !!envDir && (!own || path.resolve(envDir) === path.resolve(own));
  const configDir = envDirUsed ? envDir : (own || path.join(os.homedir(), '.claude'));
  return {
    dir,
    configDir,
    keychainService: keychainService(env, configDir, envDirUsed),
    config: path.join(dir, 'config.json'),
    state: path.join(dir, 'state.json'),
    lock: path.join(dir, 'refresh.lock'),
    log: path.join(dir, 'usage-guard.log'),
    // USAGE_GUARD_CREDENTIALS is for tests. The endpoint is pinned: no override exists.
    credentials: env.USAGE_GUARD_CREDENTIALS || path.join(configDir, '.credentials.json'),
  };
}

module.exports = { DEFAULTS, ENDPOINT, loadConfig, STYLES, saveGlobalLimits, saveSetting, paths };
