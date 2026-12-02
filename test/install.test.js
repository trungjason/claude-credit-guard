'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { install, uninstall } = require('../install');

const NOW = Date.parse('2026-12-02T03:04:05Z');
const SRC = path.join(__dirname, '..');

function cfgDir(settings) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ug-inst-'));
  if (settings !== undefined) fs.writeFileSync(path.join(dir, 'settings.json'), settings);
  return dir;
}
const read = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
const backups = (dir) => fs.readdirSync(dir).filter((n) => n.startsWith('settings.json.bak-credit-guard-'));

test('install copies files, backs up, writes settings', () => {
  const dir = cfgDir('{\n  "model": "x",\n  "statusLine": { "type": "command", "command": "echo mine" }\n}\n');
  const r = install({ env: { CLAUDE_CONFIG_DIR: dir }, srcDir: SRC, nowMs: NOW });
  assert.equal(r.exitCode, 0, r.lines.join('\n'));
  const inst = path.join(dir, 'claude-credit-guard');
  for (const f of ['usage-guard.js', 'lib/decide.js', 'lib/session.js', 'lib/settings.js']) assert.ok(fs.existsSync(path.join(inst, f)), f);
  assert.equal(backups(dir).length, 1);
  const s = read(dir);
  assert.equal(s.model, 'x');
  assert.match(s.statusLine.command, /claude-credit-guard\/usage-guard\.js" statusline$/);
  assert.equal(s.hooks.PreToolUse.length, 1);
  const config = JSON.parse(fs.readFileSync(path.join(inst, 'config.json'), 'utf8'));
  assert.equal(config.statusline_passthrough, 'echo mine');
  assert.ok(r.lines.some((l) => l.includes('usage-guard.js" status')), r.lines.join('\n'));
});

test('install works with no settings.json at all', () => {
  const dir = cfgDir(undefined);
  const r = install({ env: { CLAUDE_CONFIG_DIR: dir }, srcDir: SRC, nowMs: NOW });
  assert.equal(r.exitCode, 0, r.lines.join('\n'));
  assert.equal(backups(dir).length, 0);
  assert.equal(read(dir).hooks.UserPromptSubmit.length, 1);
});

test('reinstall keeps config.json and state.json', () => {
  const dir = cfgDir('{}');
  install({ env: { CLAUDE_CONFIG_DIR: dir }, srcDir: SRC, nowMs: NOW });
  const inst = path.join(dir, 'claude-credit-guard');
  fs.writeFileSync(path.join(inst, 'config.json'), '{"credit_cap_usd": 35}');
  fs.writeFileSync(path.join(inst, 'state.json'), '{"keep": true}');
  const r = install({ env: { CLAUDE_CONFIG_DIR: dir }, srcDir: SRC, nowMs: NOW + 1000 });
  assert.equal(r.exitCode, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(inst, 'config.json'), 'utf8')).credit_cap_usd, 35);
  assert.equal(fs.readFileSync(path.join(inst, 'state.json'), 'utf8'), '{"keep": true}');
  assert.equal(read(dir).hooks.PreToolUse.length, 1);
});

test('invalid settings.json refused, file unchanged byte for byte', () => {
  for (const text of ['{ "hooks": ', '{"hooks": []}']) {
    const dir = cfgDir(text);
    const r = install({ env: { CLAUDE_CONFIG_DIR: dir }, srcDir: SRC, nowMs: NOW });
    assert.equal(r.exitCode, 1);
    assert.match(r.lines.join('\n'), /^claude-credit-guard: settings\.json .+; nothing changed\.$/m);
    assert.equal(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'), text);
    assert.equal(fs.existsSync(path.join(dir, 'claude-credit-guard')), false);
  }
});

test('uninstall restores settings, removes install dir, keeps backups', () => {
  const original = '{\r\n    "statusLine": {\r\n        "type": "command",\r\n        "command": "echo mine",\r\n        "padding": 1\r\n    }\r\n}\r\n';
  const dir = cfgDir(original);
  install({ env: { CLAUDE_CONFIG_DIR: dir }, srcDir: SRC, nowMs: NOW });
  const r = uninstall({ env: { CLAUDE_CONFIG_DIR: dir }, nowMs: NOW + 1000 });
  assert.equal(r.exitCode, 0, r.lines.join('\n'));
  assert.equal(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'), original);
  assert.equal(fs.existsSync(path.join(dir, 'claude-credit-guard')), false);
  assert.equal(backups(dir).length, 2);
});

// Plugin mode: the plugin supplies the hooks; install.js only manages the status line,
// pointing it at the stable runtime copy in the plugin data folder.
const { installPluginStatusline, uninstallPluginStatusline } = require('../install');

test('plugin statusline: copies runtime, sets only statusLine, wraps the existing one', () => {
  const dir = cfgDir('{\n  "model": "x",\n  "statusLine": { "type": "command", "command": "echo mine", "padding": 2 }\n}\n');
  const data = path.join(dir, 'plugins', 'data', 'credit-guard-credit-guard');
  const r = installPluginStatusline({ env: { CLAUDE_CONFIG_DIR: dir }, dataDir: data, srcDir: SRC, nowMs: NOW });
  assert.equal(r.exitCode, 0, r.lines.join('\n'));
  assert.ok(fs.existsSync(path.join(data, 'usage-guard.js')));
  const s = read(dir);
  assert.equal(s.hooks, undefined, 'no hooks: the plugin provides them');
  assert.equal(s.statusLine.command, `node "${data.split(path.sep).join('/')}/usage-guard.js" statusline`);
  assert.equal(s.statusLine.padding, 2);
  assert.equal(backups(dir).length, 1);
  const config = JSON.parse(fs.readFileSync(path.join(data, 'config.json'), 'utf8'));
  assert.equal(config.statusline_passthrough, 'echo mine');
  assert.equal(r.lines.some((l) => /manual install/i.test(l)), false);
});

test('plugin statusline: keeps existing config.json settings', () => {
  const dir = cfgDir('{}');
  const data = path.join(dir, 'data');
  fs.mkdirSync(data);
  fs.writeFileSync(path.join(data, 'config.json'), '{"credit_cap_usd": 35}');
  installPluginStatusline({ env: { CLAUDE_CONFIG_DIR: dir }, dataDir: data, srcDir: SRC, nowMs: NOW });
  assert.equal(JSON.parse(fs.readFileSync(path.join(data, 'config.json'), 'utf8')).credit_cap_usd, 35);
});

test('plugin statusline: warns when the manual install is also present', () => {
  const dir = cfgDir('{}');
  install({ env: { CLAUDE_CONFIG_DIR: dir }, srcDir: SRC, nowMs: NOW });
  const r = installPluginStatusline({ env: { CLAUDE_CONFIG_DIR: dir }, dataDir: path.join(dir, 'data'), srcDir: SRC, nowMs: NOW + 1000 });
  assert.equal(r.exitCode, 0);
  assert.ok(r.lines.some((l) => /manual install/i.test(l)), r.lines.join('\n'));
});

test('plugin statusline off: restores the original, keeps the data folder', () => {
  const original = '{\n  "statusLine": {\n    "type": "command",\n    "command": "echo mine"\n  }\n}\n';
  const dir = cfgDir(original);
  const data = path.join(dir, 'data');
  installPluginStatusline({ env: { CLAUDE_CONFIG_DIR: dir }, dataDir: data, srcDir: SRC, nowMs: NOW });
  const r = uninstallPluginStatusline({ env: { CLAUDE_CONFIG_DIR: dir }, dataDir: data, nowMs: NOW + 1000 });
  assert.equal(r.exitCode, 0, r.lines.join('\n'));
  assert.equal(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'), original);
  assert.ok(fs.existsSync(path.join(data, 'usage-guard.js')));
  const config = JSON.parse(fs.readFileSync(path.join(data, 'config.json'), 'utf8'));
  assert.equal(config.statusline_passthrough, undefined);
});

test('plugin statusline: refuses an unsubstituted data folder', () => {
  const dir = cfgDir('{}');
  const r = installPluginStatusline({ env: { CLAUDE_CONFIG_DIR: dir }, dataDir: '${CLAUDE_PLUGIN_DATA}', srcDir: SRC, nowMs: NOW });
  assert.equal(r.exitCode, 1);
  assert.equal(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'), '{}');
});
