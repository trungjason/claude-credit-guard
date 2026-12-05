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

// Dotted versions compared part by part as numbers. A missing or invalid version is 0.0.0.
function compareVersions(a, b) {
  const parts = (v) => (typeof v === 'string' && /^\d+(\.\d+)*$/.test(v) ? v.split('.').map(Number) : [0, 0, 0]);
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

// Copies the guard into dataDir unless that copy is already at this version or newer: a
// session still running an older version must not overwrite a newer copy.
// Returns true when it copied.
function syncRuntime(srcRoot, dataDir, version) {
  if (path.resolve(srcRoot) === path.resolve(dataDir)) return false;
  const marker = path.join(dataDir, MARKER);
  try {
    const have = fs.readFileSync(marker, 'utf8');
    if (compareVersions(version, have) <= 0 && fs.existsSync(path.join(dataDir, 'usage-guard.js'))) return false;
  } catch {}
  fs.mkdirSync(path.join(dataDir, 'lib'), { recursive: true });
  for (const rel of runtimeFiles(srcRoot)) writeAtomic(path.join(dataDir, rel), fs.readFileSync(path.join(srcRoot, rel)));
  writeAtomic(marker, version);
  return true;
}

function packageVersion(srcRoot) {
  return JSON.parse(fs.readFileSync(path.join(srcRoot, 'package.json'), 'utf8')).version;
}

// This copy's version: package.json in a plugin or repo folder, the marker in the runtime copy
// (which has no package.json), else 0.0.0. Never throws.
function ownVersion(dir) {
  try { return packageVersion(dir); } catch {}
  try { return fs.readFileSync(path.join(dir, MARKER), 'utf8').trim(); } catch {}
  return '0.0.0';
}

module.exports = { pluginEnv, syncRuntime, packageVersion, ownVersion, compareVersions, MARKER };
