'use strict';
// Plugin mode: Claude Code runs the hooks from CLAUDE_PLUGIN_ROOT, a cache folder that moves
// with every plugin update. The status line and the terminal ack/status commands need a path
// that stays put, so the hook keeps a copy of the guard in CLAUDE_PLUGIN_DATA. That copy
// behaves like a manual install: its own folder is its data folder.
const fs = require('fs');
const path = require('path');

const MARKER = '.runtime-version';

function pluginEnv(env) {
  return env && env.CLAUDE_PLUGIN_ROOT && env.CLAUDE_PLUGIN_DATA
    ? { root: env.CLAUDE_PLUGIN_ROOT, data: env.CLAUDE_PLUGIN_DATA }
    : null;
}

function runtimeFiles(srcRoot) {
  const lib = fs.readdirSync(path.join(srcRoot, 'lib')).filter((n) => n.endsWith('.js'));
  return ['usage-guard.js', ...lib.map((n) => path.join('lib', n))];
}

// Write to a temp file, then rename over the target, so a status line starting at the same
// moment never loads half a file.
function writeAtomic(dst, data) {
  const tmp = `${dst}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, dst);
}

// Copies the guard into dataDir unless that copy is already at this version.
// Returns true when it copied.
function syncRuntime(srcRoot, dataDir, version) {
  if (path.resolve(srcRoot) === path.resolve(dataDir)) return false;
  const marker = path.join(dataDir, MARKER);
  try {
    if (fs.readFileSync(marker, 'utf8') === version && fs.existsSync(path.join(dataDir, 'usage-guard.js'))) return false;
  } catch {}
  fs.mkdirSync(path.join(dataDir, 'lib'), { recursive: true });
  for (const rel of runtimeFiles(srcRoot)) writeAtomic(path.join(dataDir, rel), fs.readFileSync(path.join(srcRoot, rel)));
  writeAtomic(marker, version);
  return true;
}

function packageVersion(srcRoot) {
  return JSON.parse(fs.readFileSync(path.join(srcRoot, 'package.json'), 'utf8')).version;
}

module.exports = { pluginEnv, syncRuntime, packageVersion, MARKER };
