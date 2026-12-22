'use strict';
// Only a person may loosen the guard. Claude's own shell is refused by the commands themselves
// (CLAUDECODE); this catches the tool calls that would reach around that: feeding the hook a
// made-up typed command, clearing CLAUDECODE, or editing the guard's files. Best effort: it reads
// the text of a tool call, so a script written to hide what it does can still get past.
const os = require('os');
const path = require('path');

const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const START = '(?:^|[\\s;&|(])';
const PERSON_ONLY = /usage-guard\.js\s+(hook|off|continue|ack)\b/;
const CHANGES_FILES = new RegExp(`${START}(?:rm|rmdir|mv|cp|tee|truncate|dd|ln|del|erase|rd|ren|move|copy|set-content|add-content|out-file|clear-content|remove-item|move-item|copy-item|rename-item|new-item|ni|ri|sc)\\s|${START}sed\\s+(?:-\\S+\\s+)*(?:-\\w*i|--in-place)`);
const INLINE_CODE = new RegExp(`${START}(?:node|python3?|perl|ruby|deno|bun)(?:\\.exe)?\\s+(?:-\\S+\\s+)*(?:-e|-c|-p|-pe|--eval|--print)\\b`);
const NESTED_CLAUDE = /(?:^|[\s;&|(/])claude(?:\.exe|\.cmd)?\s[^\n]*?(?:-p|--print)\b/;
const REMOVES_PLUGIN = /(?:^|[\s;&|(/])claude(?:\.exe|\.cmd)?\s+plugins?\s+(?:disable|uninstall|remove|rm)\b[^\n;&|]*credit-guard/;
const NESTED_SHELL = new RegExp(`${START}(?:(?:ba|z|da)?sh|cmd|powershell|pwsh)(?:\\.exe)?\\s+(?:-\\S+\\s+)*(?:-\\w*c|/c|-command)\\b|${START}eval\\s`);
const NESTED_COMMAND = /\/credit-guard:(off|continue|ack|limit)\b/;

const slashes = (s) => s.replace(/\\/g, '/').toLowerCase();

function absolute(file, cwd) {
  const p = file.startsWith('~') ? path.join(os.homedir(), file.slice(1)) : file;
  return slashes(path.resolve(cwd || '.', p));
}

// The guard's folders: its data folder, and the installed plugin's code. A plugin run from a
// working copy (claude --plugin-dir .) is someone developing it, so that copy isn't protected.
function guardFolders({ dir, root }) {
  return [dir, root && /\/plugins\/cache\//.test(slashes(root)) ? root : null].filter(Boolean);
}

const escaped = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const END = '(?=[\\s;&|)/]|$)';

// Whether a command names one of the guard's folders: by its last two names (~, $HOME and full
// paths all end the same way), by a wildcard, by removing the folder above it, or by going to
// the folder above first.
function namesFolder(cmd, folder) {
  const parts = slashes(folder).split('/').filter(Boolean);
  const leaf = parts[parts.length - 1];
  if (cmd.includes(parts.slice(-2).join('/'))) return true;
  const above = parts.slice(0, -1);
  const parent = escaped(above[above.length - 1] === '.claude' ? '.claude' : above.slice(-2).join('/'));
  if (!new RegExp(`${parent}${END}`).test(cmd)) return false;
  const wildcard = cmd.match(new RegExp(`${parent}/([^\\s/*]*)\\*`));
  if (wildcard && leaf.startsWith(wildcard[1])) return true;
  if (new RegExp(`${START}(?:(?:rm|rmdir|rd|remove-item)\\s[^;&|]*${parent}/?(?=[\\s;&|)]|$)|(?:mv|move|move-item)\\s+(?:-\\S+\\s+)*[^\\s;&|]*${parent}/?\\s)`).test(cmd)) return true;
  return new RegExp(`(?:^|[\\s;&|(])(?:\\./)?${escaped(leaf)}${END}`).test(cmd);
}

// Settings that switch the guard off, in the text of an edit or a command.
const LOOSENS_SETTINGS = /usage_guard_(?!tz)|disableallhooks\s*:\s*true|credit-guard[^\s,:]*\s*:\s*false/;
const SETTINGS_FILE = /\.claude\/settings(?:\.\w+)?\.json/;
const PROJECT_FILE = '.claude/credit-guard.json';
const plainText = (s) => slashes(s).replace(/["']/g, '');

function shellProblem(command, folders) {
  const cmd = plainText(command);
  if (NESTED_CLAUDE.test(cmd) && NESTED_COMMAND.test(cmd)) return 'typing a guard command through another Claude';
  if (REMOVES_PLUGIN.test(cmd)) return 'switching the plugin off';
  // A ">" inside quotes is text, unless the quotes hold a script for another shell.
  const outside = NESTED_SHELL.test(cmd) ? cmd : slashes(command).replace(/"[^"]*"|'[^']*'/g, ' ');
  const redirects = />/.test(outside.replace(/\d?>+\s*(?:&\d|\/dev\/null|\$null|nul\b)/g, ''));
  const changes = redirects || CHANGES_FILES.test(cmd) || INLINE_CODE.test(cmd);
  if (changes && cmd.includes(PROJECT_FILE)) return 'changing the project limits';
  if (changes && SETTINGS_FILE.test(cmd) && LOOSENS_SETTINGS.test(cmd)) return 'switching it off in settings';
  if (!folders.some((f) => namesFolder(cmd, f))) return null;
  if (PERSON_ONLY.test(cmd)) return `running "${cmd.match(PERSON_ONLY)[1]}"`;
  if (/claudecode/.test(cmd)) return 'hiding that Claude runs it';
  return changes ? 'changing its files' : null;
}

// An edit to a settings file that switches the guard off, or takes out a line that runs it.
function settingsProblem(input) {
  const edits = Array.isArray(input.edits) ? input.edits : [input];
  const text = (k) => edits.map((e) => (e && typeof e[k] === 'string' ? plainText(e[k]) : '')).join('\n');
  const after = `${text('content')}\n${text('new_string')}`;
  const removed = text('old_string').includes('credit-guard') && !after.includes('credit-guard');
  return LOOSENS_SETTINGS.test(after) || removed ? 'switching it off in settings' : null;
}

// Why this tool call must not run, or null when it's no concern of the guard.
function protectedCall(ev, { dir, root = null, projectDir = null }) {
  const input = ev && ev.tool_input;
  if (!input || typeof input !== 'object') return null;
  const folders = guardFolders({ dir, root });
  let what = null;
  if (typeof input.command === 'string') what = shellProblem(input.command, folders);
  if (WRITE_TOOLS.has(ev.tool_name)) {
    const file = input.file_path || input.notebook_path;
    if (typeof file === 'string' && file) {
      const f = absolute(file, ev.cwd);
      const inside = folders.some((d) => f.startsWith(`${absolute(d)}/`));
      const project = projectDir && f === absolute(path.join(projectDir, '.claude', 'credit-guard.json'));
      if (inside || project) what = 'changing its files';
      else if (SETTINGS_FILE.test(f)) what = settingsProblem(input);
    }
  }
  if (!what) return null;
  return `Usage guard: this call was refused because it could switch the guard off or loosen a limit (${what}). `
    + 'Only the user can do that, by typing /credit-guard:limit, /credit-guard:off or /credit-guard:continue. '
    + 'You may add or tighten a limit with the guard\'s limit command.';
}

module.exports = { protectedCall };
