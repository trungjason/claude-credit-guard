'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { guardCommands, validateShape, planInstall, planUninstall, detectFormat, serialize } = require('../lib/settings');

const cmds = guardCommands('/home/u/.claude/claude-credit-guard');
const clone = (o) => JSON.parse(JSON.stringify(o));
const guardHook = { type: 'command', command: cmds.hook, timeout: 10 };

const ORIGINALS = {
  empty: {},
  statusLine: { statusLine: { type: 'command', command: 'echo mine', padding: 2 }, model: 'x' },
  otherHooks: {
    hooks: {
      UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'other-prompt' }] }],
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'other-pre' }] }],
      PostToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: 'other-post' }] }],
      Stop: [{ hooks: [{ type: 'command', command: 'other-stop' }] }],
    },
  },
};

test('fresh install adds five groups and statusLine', () => {
  const { settings, config } = planInstall({}, cmds, {});
  assert.deepEqual(settings.hooks, {
    UserPromptSubmit: [{ hooks: [guardHook] }],
    PreToolUse: [{ matcher: '*', hooks: [guardHook] }],
    PostToolUse: [{ matcher: '*', hooks: [guardHook] }],
    SessionStart: [{ hooks: [guardHook] }],
    PostModelSwitch: [{ hooks: [guardHook] }],
  });
  assert.deepEqual(settings.statusLine, { type: 'command', command: cmds.statusline });
  assert.equal(config.statusline_passthrough, undefined);
  assert.equal(config.statusline_original, undefined);
});

test('existing statusLine saved whole and wrapped', () => {
  const { settings, config } = planInstall(clone(ORIGINALS.statusLine), cmds, { threshold_seven_day: 90 });
  assert.deepEqual(settings.statusLine, { type: 'command', command: cmds.statusline, padding: 2 });
  assert.deepEqual(config.statusline_original, { type: 'command', command: 'echo mine', padding: 2 });
  assert.equal(config.statusline_passthrough, 'echo mine');
  assert.equal(config.threshold_seven_day, 90);
});

test('existing hooks are kept, in order', () => {
  const { settings } = planInstall(clone(ORIGINALS.otherHooks), cmds, {});
  assert.deepEqual(settings.hooks.PreToolUse, [ORIGINALS.otherHooks.hooks.PreToolUse[0], { matcher: '*', hooks: [guardHook] }]);
  assert.deepEqual(settings.hooks.Stop, ORIGINALS.otherHooks.hooks.Stop);
});

test('second install is a no-op', () => {
  const first = planInstall(clone(ORIGINALS.statusLine), cmds, {});
  const second = planInstall(clone(first.settings), cmds, clone(first.config));
  assert.deepEqual(second.settings, first.settings);
  assert.deepEqual(second.config, first.config);
});

test('round trip deep-equals the original', () => {
  for (const [name, original] of Object.entries(ORIGINALS)) {
    const { settings, config } = planInstall(clone(original), cmds, {});
    assert.deepEqual(planUninstall(settings, cmds, config), original, name);
  }
});

test('validateShape rejects bad shapes', () => {
  assert.equal(validateShape({}), null);
  assert.equal(validateShape(ORIGINALS.otherHooks), null);
  assert.equal(validateShape([]), 'is not a JSON object');
  assert.equal(validateShape({ hooks: [] }), '"hooks" is not an object');
  assert.equal(validateShape({ hooks: { PreToolUse: {} } }), '"hooks.PreToolUse" is not a list');
  assert.equal(validateShape({ hooks: { PreToolUse: [{ matcher: '*' }] } }), '"hooks.PreToolUse[0]" has no "hooks" list');
  assert.equal(validateShape({ statusLine: 'x' }), '"statusLine" is not an object');
});

test('guardCommands uses forward slashes and quotes a path with spaces', () => {
  const c = guardCommands('D:\\Tools\\A B\\.claude\\claude-credit-guard');
  assert.equal(c.hook, 'node "D:/Tools/A B/.claude/claude-credit-guard/usage-guard.js" hook');
  assert.equal(c.statusline, 'node "D:/Tools/A B/.claude/claude-credit-guard/usage-guard.js" statusline');
  const { settings, config } = planInstall({}, c, {});
  assert.deepEqual(planUninstall(settings, c, config), {});
});

test('detectFormat keeps 4-space and CRLF', () => {
  const text = '{\r\n    "a": 1\r\n}\r\n';
  const fmt = detectFormat(text);
  assert.deepEqual(fmt, { indent: '    ', eol: '\r\n' });
  assert.equal(serialize({ a: 1 }, fmt), text);
  assert.deepEqual(detectFormat('{\n  "a": 1\n}'), { indent: '  ', eol: '\n' });
  assert.deepEqual(detectFormat('{}'), { indent: '  ', eol: '\n' });
});

test('F5: reinstall after the user changed the status line keeps the newer one', () => {
  const first = planInstall({ statusLine: { type: 'command', command: 'old' } }, cmds, {});
  const changed = { ...first.settings, statusLine: { type: 'command', command: 'newer' } };
  const second = planInstall(changed, cmds, first.config);
  assert.equal(second.config.statusline_passthrough, 'newer');
  assert.deepEqual(planUninstall(second.settings, cmds, second.config).statusLine, { type: 'command', command: 'newer' });
});

test('a second install over 0.2.0 hooks adds only the two new events', () => {
  const { guardCommands, planInstall, EVENTS } = require('../lib/settings');
  const cmds = guardCommands('/x/claude-credit-guard');
  const group = (matcher) => ({ ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command: cmds.hook, timeout: 10 }] });
  const old = { hooks: { UserPromptSubmit: [group(null)], PreToolUse: [group('*')], PostToolUse: [group('*')] } };
  const { settings } = planInstall(old, cmds, {});
  assert.deepEqual(Object.keys(settings.hooks).sort(), ['PostModelSwitch', 'PostToolUse', 'PreToolUse', 'SessionStart', 'UserPromptSubmit']);
  for (const e of EVENTS) assert.equal(settings.hooks[e.name].length, 1, e.name);
});
