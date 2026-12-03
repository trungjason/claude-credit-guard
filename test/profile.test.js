'use strict';
// Which Claude Code profile (config folder) the guard reads the login from.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { paths } = require('../lib/config');
const { readToken } = require('../lib/sources');

const NOW = Date.parse('2026-12-02T03:00:00Z');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ug-profile-'));
const hash8 = (s) => crypto.createHash('sha256').update(s.normalize('NFC')).digest('hex').slice(0, 8);

test('a plugin data copy reads the profile it sits in, whatever CLAUDE_CONFIG_DIR says', () => {
  const profile = path.join(tmp(), '.claude-work');
  const here = path.join(profile, 'plugins', 'data', 'credit-guard-trungjason');
  fs.mkdirSync(here, { recursive: true });
  for (const env of [{}, { CLAUDE_CONFIG_DIR: path.join(os.homedir(), '.claude') }]) {
    const p = paths(env, here);
    assert.equal(p.configDir, profile);
    assert.equal(p.credentials, path.join(profile, '.credentials.json'));
  }
});

test('a manual install reads the profile it was installed into', () => {
  const profile = path.join(tmp(), '.claude-work');
  const here = path.join(profile, 'claude-credit-guard');
  fs.mkdirSync(here, { recursive: true });
  fs.writeFileSync(path.join(profile, 'settings.json'), '{}');
  assert.equal(paths({}, here).configDir, profile);
});

test('a folder named claude-credit-guard outside a profile (the repo) is not a profile', () => {
  const here = path.join(tmp(), 'claude-credit-guard');
  fs.mkdirSync(here, { recursive: true });
  assert.equal(paths({}, here).configDir, path.join(os.homedir(), '.claude'));
  assert.equal(paths({ CLAUDE_CONFIG_DIR: '/x/cfg' }, here).configDir, '/x/cfg');
});

test('the plugin hook (cache root, data folder in env) reads the data folder\'s profile', () => {
  const profile = path.join(tmp(), '.claude-work');
  const data = path.join(profile, 'plugins', 'data', 'credit-guard-trungjason');
  const root = path.join(profile, 'plugins', 'cache', 'trungjason', 'credit-guard', '0.3.0');
  const p = paths({ CLAUDE_PLUGIN_ROOT: root, CLAUDE_PLUGIN_DATA: data }, root);
  assert.equal(p.configDir, profile);
});

test('Keychain name: default profile has no suffix, any other profile has Claude Code\'s hash suffix', () => {
  const here = path.join(tmp(), 'repo');
  assert.equal(paths({}, here).keychainService, 'Claude Code-credentials');
  assert.equal(paths({ CLAUDE_CONFIG_DIR: '/Users/a/.claude-work' }, here).keychainService,
    `Claude Code-credentials-${hash8('/Users/a/.claude-work')}`);
  // Claude Code hashes whenever CLAUDE_CONFIG_DIR is set, even to the default folder.
  const def = path.join(os.homedir(), '.claude');
  assert.equal(paths({ CLAUDE_CONFIG_DIR: def }, here).keychainService, `Claude Code-credentials-${hash8(def)}`);
  // CLAUDE_SECURESTORAGE_CONFIG_DIR wins: empty means no suffix.
  assert.equal(paths({ CLAUDE_CONFIG_DIR: '/a', CLAUDE_SECURESTORAGE_CONFIG_DIR: '' }, here).keychainService, 'Claude Code-credentials');
  assert.equal(paths({ CLAUDE_SECURESTORAGE_CONFIG_DIR: '/b' }, here).keychainService, `Claude Code-credentials-${hash8('/b')}`);
});

test('Keychain name for a copy inside a profile uses that profile, keeping CLAUDE_CONFIG_DIR\'s spelling when it is the same folder', () => {
  const profile = path.join(tmp(), '.claude-work');
  const here = path.join(profile, 'plugins', 'data', 'credit-guard-trungjason');
  fs.mkdirSync(here, { recursive: true });
  assert.equal(paths({}, here).keychainService, `Claude Code-credentials-${hash8(profile)}`);
  assert.equal(paths({ CLAUDE_CONFIG_DIR: profile + path.sep }, here).keychainService, `Claude Code-credentials-${hash8(profile + path.sep)}`);
});

test('readToken asks the Keychain for the profile\'s service name', () => {
  const asked = [];
  const keychain = (service) => { asked.push(service); return JSON.stringify({ claudeAiOauth: { accessToken: 'kc', expiresAt: NOW + 1e6 } }); };
  const missing = path.join(tmp(), 'none.json');
  assert.deepEqual(readToken(missing, NOW, { platform: 'darwin', keychain, service: 'Claude Code-credentials-abcd1234' }), { token: 'kc' });
  assert.deepEqual(asked, ['Claude Code-credentials-abcd1234']);
});

test('a status command on macOS asks the Keychain for the profile in CLAUDE_CONFIG_DIR', async () => {
  const { main } = require('../usage-guard');
  const data = tmp();
  const asked = [];
  const keychain = (service) => { asked.push(service); return null; };
  const env = { USAGE_GUARD_DIR: data, CLAUDE_CONFIG_DIR: '/Users/a/.claude-work', USAGE_GUARD_CREDENTIALS: path.join(data, 'none.json') };
  await main(['status'], { env, nowMs: NOW, platform: 'darwin', keychain, fetchImpl: async () => { throw new Error('no token, no call'); } });
  assert.deepEqual(asked, [`Claude Code-credentials-${hash8('/Users/a/.claude-work')}`]);
});
