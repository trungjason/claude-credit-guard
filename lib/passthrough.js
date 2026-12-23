'use strict';
// Runs the user's own status line command (saved by install.js) so the guard can wrap it.
const fs = require('fs');
const { spawnSync } = require('child_process');

const WIN_BASH = ['C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\Program Files (x86)\\Git\\bin\\bash.exe'];

// Claude Code on Windows runs commands through Git Bash, so the user's status line command
// is written for bash. Use the same shell when it can be found; elsewhere the default shell.
function pickShell(env = process.env, platform = process.platform, exists = fs.existsSync) {
  if (platform !== 'win32') return true;
  const candidates = [env.CLAUDE_CODE_GIT_BASH_PATH, ...WIN_BASH].filter(Boolean);
  for (const c of candidates) {
    try { if (exists(c)) return c; } catch {}
  }
  return true;
}

// A command that ends without reading its input gives a broken pipe (EOF on Windows). It still
// ran, so its output counts.
const UNREAD_INPUT = new Set(['EPIPE', 'EOF']);

function runPassthrough(command, stdin, timeoutMs = 1000, spawnImpl = spawnSync, shell = pickShell()) {
  try {
    const r = spawnImpl(command, { shell, input: stdin, encoding: 'utf8', timeout: timeoutMs, windowsHide: true });
    if ((r.error && !UNREAD_INPUT.has(r.error.code)) || r.status !== 0 || typeof r.stdout !== 'string') return null;
    const text = r.stdout.trimEnd();
    return text ? text : null;
  } catch {
    return null;
  }
}

// The guard's segment goes at the end of the user's last line; earlier lines are untouched.
function combine(userText, guardText) {
  if (!userText) return guardText;
  return `${userText.trimEnd()} · ${guardText}`;
}

module.exports = { runPassthrough, combine, pickShell };
