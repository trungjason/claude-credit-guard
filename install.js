#!/usr/bin/env node
'use strict';
// Install: node install.js      Uninstall: node install.js --uninstall
// Copies the guard into <Claude config dir>/claude-credit-guard/ and wires it into
// settings.json (hooks + status line), after backing settings.json up.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { guardCommands, validateShape, planInstall, planUninstall, detectFormat, serialize } = require('./lib/settings');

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

function readConfig(file) {
  try {
    const c = JSON.parse(fs.readFileSync(file, 'utf8'));
    return c && typeof c === 'object' && !Array.isArray(c) ? c : {};
  } catch {
    return {};
  }
}

function backup(loc, text, nowMs, lines) {
  if (text === null) return;
  let file = `${loc.settings}.bak-credit-guard-${stamp(nowMs)}`;
  for (let i = 2; fs.existsSync(file); i++) file = `${loc.settings}.bak-credit-guard-${stamp(nowMs)}-${i}`;
  fs.writeFileSync(file, text);
  lines.push(`Backed up settings.json to ${file}`);
}

function install({ env = process.env, srcDir = __dirname, nowMs = Date.now() } = {}) {
  const loc = locations(env);
  const lines = [];
  const cur = readSettings(loc.settings);
  if (cur.error) return { exitCode: 1, lines: [`${NAME}: settings.json ${cur.error}; nothing changed.`] };

  fs.mkdirSync(loc.installDir, { recursive: true });
  for (const item of COPY) {
    const from = path.join(srcDir, item);
    if (fs.existsSync(from)) fs.cpSync(from, path.join(loc.installDir, item), { recursive: true });
  }
  lines.push(`Copied the guard to ${loc.installDir}`);

  const cmds = guardCommands(loc.installDir);
  const { settings, config } = planInstall(cur.settings, cmds, readConfig(loc.config));
  backup(loc, cur.text, nowMs, lines);
  fs.writeFileSync(loc.config, serialize(config, { indent: '  ', eol: '\n' }));
  fs.writeFileSync(loc.settings, serialize(settings, cur.fmt));
  lines.push('Hooks: UserPromptSubmit, PreToolUse (*) and PostToolUse (*) run the guard.');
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
  const cmds = guardCommands(loc.installDir);
  const settings = planUninstall(cur.settings, cmds, readConfig(loc.config));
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

if (require.main === module) {
  const r = process.argv.includes('--uninstall') ? uninstall() : install();
  for (const l of r.lines) (r.exitCode ? process.stderr : process.stdout).write(l + '\n');
  process.exitCode = r.exitCode;
}

module.exports = { install, uninstall, locations };
