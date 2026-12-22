#!/usr/bin/env node
'use strict';
// Install: node install.js      Uninstall: node install.js --uninstall
// Copies the guard into <Claude config dir>/claude-credit-guard/ and wires it into
// settings.json (hooks + status line), after backing settings.json up.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EVENTS, guardCommands, validateShape, planInstall, planUninstall, detectFormat, serialize, hasGuardHook, guardDirOf } = require('./lib/settings');
const { readJsonObject } = require('./lib/files');
const { syncRuntime, packageVersion } = require('./lib/runtime');

const NAME = 'claude-credit-guard';
const COPY = ['usage-guard.js', 'lib', 'README.md', 'LICENSE'];

function locations(env) {
  const configDir = env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  const installDir = path.join(configDir, NAME);
  return { configDir, installDir, settings: path.join(configDir, 'settings.json'), config: path.join(installDir, 'config.json') };
}

function stamp(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

// Returns { text, settings, fmt } or { error }.
function readSettings(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return { text: null, settings: {}, fmt: { indent: '  ', eol: '\n' } };
    return { error: `could not be read (${e.code || e.message})` };
  }
  let settings;
  try {
    settings = JSON.parse(text.replace(/^﻿/, ''));
  } catch {
    return { error: 'is not valid JSON' };
  }
  const bad = validateShape(settings);
  if (bad) return { error: bad };
  return { text, settings, fmt: detectFormat(text) };
}

// Returns { config } or { error }. A broken config.json holds limits and the user's own status
// line, so it is never replaced.
function readConfig(file) {
  const r = readJsonObject(file);
  return r.why ? { error: `${file} ${r.why}; nothing changed. Fix the file or delete it, then try again.` } : { config: r.raw || {} };
}

// The config of another guard copy that holds the status line now (manual install and plugin).
function previousGuard(settings) {
  const dir = guardDirOf(settings.statusLine);
  return dir ? readConfig(path.join(dir, 'config.json')).config || {} : undefined;
}

function backup(loc, text, nowMs, lines) {
  if (text === null) return;
  let file = `${loc.settings}.bak-credit-guard-${stamp(nowMs)}`;
  for (let i = 2; fs.existsSync(file); i++) file = `${loc.settings}.bak-credit-guard-${stamp(nowMs)}-${i}`;
  // settings.json can hold keys (its env block): the copy is for its owner only.
  fs.writeFileSync(file, text, { mode: 0o600, flag: 'wx' });
  lines.push(`Backed up settings.json to ${file}`);
}

function install({ env = process.env, srcDir = __dirname, nowMs = Date.now() } = {}) {
  const loc = locations(env);
  const lines = [];
  const cur = readSettings(loc.settings);
  if (cur.error) return { exitCode: 1, lines: [`${NAME}: settings.json ${cur.error}; nothing changed.`] };
  const own = readConfig(loc.config);
  if (own.error) return { exitCode: 1, lines: [`${NAME}: ${own.error}`] };

  fs.mkdirSync(loc.installDir, { recursive: true });
  for (const item of COPY) {
    const from = path.join(srcDir, item);
    if (fs.existsSync(from)) fs.cpSync(from, path.join(loc.installDir, item), { recursive: true });
  }
  lines.push(`Copied the guard to ${loc.installDir}`);

  const cmds = guardCommands(loc.installDir);
  const { settings, config } = planInstall(cur.settings, cmds, own.config, { previous: previousGuard(cur.settings) });
  backup(loc, cur.text, nowMs, lines);
  fs.writeFileSync(loc.config, serialize(config, { indent: '  ', eol: '\n' }));
  fs.writeFileSync(loc.settings, serialize(settings, cur.fmt));
  lines.push(`Hooks: ${EVENTS.map((e) => (e.matcher ? `${e.name} (${e.matcher})` : e.name)).join(', ')} run the guard.`);
  lines.push(config.statusline_passthrough
    ? `Status line: the guard, wrapping your existing one (${config.statusline_passthrough}).`
    : 'Status line: the guard.');
  lines.push(`Check it: node "${loc.installDir.replace(/\\/g, '/')}/usage-guard.js" status`);
  lines.push('Restart Claude Code sessions that are already running.');
  return { exitCode: 0, lines };
}

function uninstall({ env = process.env, nowMs = Date.now() } = {}) {
  const loc = locations(env);
  const lines = [];
  const cur = readSettings(loc.settings);
  if (cur.error) return { exitCode: 1, lines: [`${NAME}: settings.json ${cur.error}; nothing changed.`] };
  const own = readConfig(loc.config);
  if (own.error) return { exitCode: 1, lines: [`${NAME}: ${own.error}`] };
  const cmds = guardCommands(loc.installDir);
  const settings = planUninstall(cur.settings, cmds, own.config);
  if (cur.text !== null) {
    backup(loc, cur.text, nowMs, lines);
    fs.writeFileSync(loc.settings, serialize(settings, cur.fmt));
    lines.push('Removed the guard from settings.json (your original status line is restored).');
  }
  fs.rmSync(loc.installDir, { recursive: true, force: true });
  lines.push(`Deleted ${loc.installDir}`);
  lines.push('Backups of settings.json were kept.');
  return { exitCode: 0, lines };
}

// Plugin mode. The plugin supplies the hooks, but plugins can't set a status line, so this
// sets only statusLine, pointing at the stable runtime copy in the plugin data folder.
// Run by the /credit-guard:statusline skill, which passes ${CLAUDE_PLUGIN_DATA}.
function checkDataDir(dataDir) {
  if (!dataDir || dataDir.includes('${') || !path.isAbsolute(dataDir)) {
    return `${NAME}: no plugin data folder given (got "${dataDir || ''}"). Run this from the /credit-guard:statusline skill; nothing changed.`;
  }
  return null;
}

function installPluginStatusline({ env = process.env, dataDir, srcDir = __dirname, nowMs = Date.now() } = {}) {
  const bad = checkDataDir(dataDir);
  if (bad) return { exitCode: 1, lines: [bad] };
  const loc = locations(env);
  const lines = [];
  const cur = readSettings(loc.settings);
  if (cur.error) return { exitCode: 1, lines: [`${NAME}: settings.json ${cur.error}; nothing changed.`] };
  const config = path.join(dataDir, 'config.json');
  const own = readConfig(config);
  if (own.error) return { exitCode: 1, lines: [`${NAME}: ${own.error}`] };

  syncRuntime(srcDir, dataDir, packageVersion(srcDir));
  const cmds = guardCommands(dataDir);
  const plan = planInstall(cur.settings, cmds, own.config, { hooks: false, previous: previousGuard(cur.settings) });
  backup(loc, cur.text, nowMs, lines);
  fs.writeFileSync(config, serialize(plan.config, { indent: '  ', eol: '\n' }));
  fs.writeFileSync(loc.settings, serialize(plan.settings, cur.fmt));
  lines.push(plan.config.statusline_passthrough
    ? `Status line: the guard, wrapping your existing one (${plan.config.statusline_passthrough}).`
    : 'Status line: the guard.');
  // validateShape has checked that every hook group is an object with a hooks list.
  const manualHook = guardCommands(loc.installDir).hook;
  if (Object.values(cur.settings.hooks || {}).some((groups) => hasGuardHook(groups, manualHook))) {
    lines.push(`Warning: the manual install's hooks are also in settings.json, so two guards are running. Remove the manual install with: node <repo>/install.js --uninstall`);
  }
  lines.push('Restart Claude Code if the status line does not appear.');
  return { exitCode: 0, lines };
}

function uninstallPluginStatusline({ env = process.env, dataDir, nowMs = Date.now() } = {}) {
  const bad = checkDataDir(dataDir);
  if (bad) return { exitCode: 1, lines: [bad] };
  const loc = locations(env);
  const lines = [];
  const cur = readSettings(loc.settings);
  if (cur.error) return { exitCode: 1, lines: [`${NAME}: settings.json ${cur.error}; nothing changed.`] };
  const configFile = path.join(dataDir, 'config.json');
  const own = readConfig(configFile);
  if (own.error) return { exitCode: 1, lines: [`${NAME}: ${own.error}`] };
  const { config } = own;
  const cmds = guardCommands(dataDir);
  if (cur.text !== null && cur.settings.statusLine && cur.settings.statusLine.command === cmds.statusline) {
    backup(loc, cur.text, nowMs, lines);
    fs.writeFileSync(loc.settings, serialize(planUninstall(cur.settings, cmds, config), cur.fmt));
    lines.push('Removed the guard\'s status line (your original one is restored).');
  } else {
    lines.push('The guard\'s status line was not set; settings.json unchanged.');
  }
  delete config.statusline_original;
  delete config.statusline_passthrough;
  if (fs.existsSync(dataDir)) fs.writeFileSync(configFile, serialize(config, { indent: '  ', eol: '\n' }));
  lines.push('The plugin keeps protecting you through its hooks.');
  return { exitCode: 0, lines };
}

function argAfter(argv, flag) {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  const un = argv.includes('--uninstall');
  let r;
  if (argv.includes('--plugin-statusline')) {
    const dataDir = argAfter(argv, '--plugin-statusline');
    r = un ? uninstallPluginStatusline({ dataDir }) : installPluginStatusline({ dataDir });
  } else {
    r = un ? uninstall() : install();
  }
  for (const l of r.lines) (r.exitCode ? process.stderr : process.stdout).write(l + '\n');
  process.exitCode = r.exitCode;
}

module.exports = { install, uninstall, installPluginStatusline, uninstallPluginStatusline, locations };
