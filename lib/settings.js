'use strict';
// Pure edits to Claude Code's settings.json for install and uninstall. No I/O.
// The guard's entries are found by their exact command string, so a second install adds
// nothing and uninstall removes exactly what install added.

const EVENTS = [
  { name: 'UserPromptSubmit', matcher: null },
  { name: 'PreToolUse', matcher: '*' },
  { name: 'PostToolUse', matcher: '*' },
  { name: 'SessionStart', matcher: null },
  { name: 'PostModelSwitch', matcher: null },
];
const HOOK_TIMEOUT_S = 10;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

function guardCommands(installDir) {
  const dir = String(installDir).replace(/\\/g, '/').replace(/\/+$/, '');
  const script = `"${dir}/usage-guard.js"`;
  return { hook: `node ${script} hook`, statusline: `node ${script} statusline` };
}

// The folder of a guard copy whose status line this is, or null for any other command.
function guardDirOf(statusLine) {
  const m = isObj(statusLine) && typeof statusLine.command === 'string' && /^node "(.+)\/usage-guard\.js" statusline$/.exec(statusLine.command);
  return m ? m[1] : null;
}

function validateShape(settings) {
  if (!isObj(settings)) return 'is not a JSON object';
  if (settings.statusLine !== undefined && !isObj(settings.statusLine)) return '"statusLine" is not an object';
  if (settings.hooks === undefined) return null;
  if (!isObj(settings.hooks)) return '"hooks" is not an object';
  for (const [event, groups] of Object.entries(settings.hooks)) {
    if (!Array.isArray(groups)) return `"hooks.${event}" is not a list`;
    for (let i = 0; i < groups.length; i++) {
      if (!isObj(groups[i]) || !Array.isArray(groups[i].hooks)) return `"hooks.${event}[${i}]" has no "hooks" list`;
    }
  }
  return null;
}

const hasGuardHook = (groups, cmd) => groups.some((g) => g.hooks.some((h) => h && h.command === cmd));

// opts.hooks = false sets only the status line (plugin mode: the plugin supplies the hooks).
// opts.previous is the config of another guard copy that holds the status line now: its saved
// status line is the user's own, so that one is wrapped, not the other guard.
function planInstall(settings, cmds, existingConfig = {}, opts = {}) {
  const s = clone(settings) || {};
  const config = clone(existingConfig) || {};
  if (opts.hooks !== false) {
    s.hooks = isObj(s.hooks) ? s.hooks : {};
    for (const { name, matcher } of EVENTS) {
      const groups = Array.isArray(s.hooks[name]) ? s.hooks[name] : [];
      if (!hasGuardHook(groups, cmds.hook)) {
        const group = matcher === null ? {} : { matcher };
        group.hooks = [{ type: 'command', command: cmds.hook, timeout: HOOK_TIMEOUT_S }];
        groups.push(group);
      }
      s.hooks[name] = groups;
    }
  }
  let old = s.statusLine;
  const isGuard = isObj(old) && old.command === cmds.statusline;
  if (!isGuard && guardDirOf(old)) old = clone((opts.previous || {}).statusline_original);
  if (!isGuard) {
    // The status line in place now is the one to wrap and restore, even on a reinstall.
    delete config.statusline_original;
    delete config.statusline_passthrough;
    if (isObj(old)) {
      config.statusline_original = clone(old);
      if (typeof old.command === 'string') config.statusline_passthrough = old.command;
    }
    const next = { type: 'command', command: cmds.statusline };
    if (isObj(old) && old.padding !== undefined) next.padding = old.padding;
    s.statusLine = next;
  }
  return { settings: s, config };
}

function planUninstall(settings, cmds, config = {}) {
  const s = clone(settings) || {};
  if (isObj(s.hooks)) {
    for (const event of Object.keys(s.hooks)) {
      const groups = Array.isArray(s.hooks[event]) ? s.hooks[event] : null;
      if (!groups) continue;
      const kept = [];
      for (const g of groups) {
        if (!isObj(g) || !Array.isArray(g.hooks)) { kept.push(g); continue; }
        const hooks = g.hooks.filter((h) => !(h && h.command === cmds.hook));
        if (hooks.length === g.hooks.length) kept.push(g);
        else if (hooks.length) kept.push({ ...g, hooks });
      }
      if (kept.length) s.hooks[event] = kept;
      else delete s.hooks[event];
    }
    if (!Object.keys(s.hooks).length) delete s.hooks;
  }
  if (isObj(s.statusLine) && s.statusLine.command === cmds.statusline) {
    if (isObj(config.statusline_original)) s.statusLine = clone(config.statusline_original);
    else delete s.statusLine;
  }
  return s;
}

function detectFormat(text) {
  const m = /\n([ \t]+)\S/.exec(String(text));
  return { indent: m ? m[1] : '  ', eol: String(text).includes('\r\n') ? '\r\n' : '\n' };
}

function serialize(obj, fmt) {
  return JSON.stringify(obj, null, fmt.indent).replace(/\n/g, fmt.eol) + fmt.eol;
}

module.exports = { guardDirOf, guardCommands, validateShape, planInstall, planUninstall, detectFormat, serialize, hasGuardHook, EVENTS };
