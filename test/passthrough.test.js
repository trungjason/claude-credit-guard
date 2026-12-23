'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { runPassthrough, combine } = require('../lib/passthrough');
const { main } = require('../usage-guard');

const NOW = Date.parse('2026-12-02T03:00:00Z');
const node = JSON.stringify(process.execPath);

test('combine single line', () => {
  assert.equal(combine('mine', 'guard'), 'mine · guard');
  assert.equal(combine(null, 'guard'), 'guard');
  assert.equal(combine('', 'guard'), 'guard');
});

test('combine multi-line and ANSI keeps earlier lines and codes untouched', () => {
  const user = '\u001b[32mline one\u001b[0m\nline \u001b[1mtwo\u001b[0m\n';
  assert.equal(combine(user, 'guard'), '\u001b[32mline one\u001b[0m\nline \u001b[1mtwo\u001b[0m · guard');
});

test('runPassthrough returns stdout of a node -e echo command', () => {
  const cmd = `${node} -e "process.stdin.on('data',d=>process.stdout.write('got '+JSON.parse(d).x))"`;
  assert.equal(runPassthrough(cmd, JSON.stringify({ x: 7 }), 10000), 'got 7');
});

test('runPassthrough timeout returns null', () => {
  assert.equal(runPassthrough(`${node} -e "setTimeout(()=>{},5000)"`, '', 200), null);
});

test('runPassthrough failing command returns null', () => {
  assert.equal(runPassthrough(`${node} -e "process.exit(3)"`, ''), null);
});

test('cli statusline with passthrough prints user text · guard text', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ug-pt-'));
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ statusline_style: 'plain', statusline_passthrough: `${node} -e "process.stdout.write('mine')"`, statusline_passthrough_timeout_ms: 10000 }));
  const env = { USAGE_GUARD_DIR: dir, USAGE_GUARD_CREDENTIALS: path.join(dir, 'none.json'), USAGE_GUARD_TZ: 'UTC' };
  const r = await main(['statusline'], { stdin: '{}', env, nowMs: NOW, fetchImpl: async () => ({ status: 500, text: async () => '' }), platform: 'linux' });
  assert.ok(r.stdout.startsWith('mine · 5h '), r.stdout);
});

test('cli statusline waits statusline_passthrough_timeout_ms for a slow status line', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ug-pt-'));
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
    statusline_style: 'plain',
    statusline_passthrough: `${node} -e "setTimeout(()=>process.stdout.write('slow'),1500)"`,
    statusline_passthrough_timeout_ms: 5000,
  }));
  const env = { USAGE_GUARD_DIR: dir, USAGE_GUARD_CREDENTIALS: path.join(dir, 'none.json'), USAGE_GUARD_TZ: 'UTC' };
  const r = await main(['statusline'], { stdin: '{}', env, nowMs: NOW, fetchImpl: async () => ({ status: 500, text: async () => '' }), platform: 'linux' });
  assert.ok(r.stdout.startsWith('slow · 5h '), r.stdout);
});

const { pickShell } = require('../lib/passthrough');

test('F4: Windows passthrough uses Git Bash when it can be found', () => {
  assert.equal(pickShell({ CLAUDE_CODE_GIT_BASH_PATH: 'D:\\Git\\bin\\bash.exe' }, 'win32', () => true), 'D:\\Git\\bin\\bash.exe');
  assert.equal(pickShell({}, 'win32', (p) => p === 'C:\\Program Files\\Git\\bin\\bash.exe'), 'C:\\Program Files\\Git\\bin\\bash.exe');
  assert.equal(pickShell({}, 'win32', () => false), true);
  assert.equal(pickShell({}, 'linux', () => true), true);
});

test('a status line command that does not read its input is still shown', () => {
  // The input can't be delivered in full, which the system reports as a broken pipe.
  assert.equal(runPassthrough('echo mine', 'x'.repeat(4e6), 10000), 'mine');
  const spawned = (code, status) => () => ({ error: Object.assign(new Error(code), { code }), status, stdout: 'mine\n' });
  assert.equal(runPassthrough('x', '', 1000, spawned('EPIPE', 0)), 'mine');
  assert.equal(runPassthrough('x', '', 1000, spawned('EPIPE', 1)), null);
  assert.equal(runPassthrough('x', '', 1000, spawned('ETIMEDOUT', null)), null);
});
