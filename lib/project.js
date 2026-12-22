'use strict';
// Project limits: <project>/.claude/credit-guard.json, { "limits": { ... } }. Lines here can
// only add stops (none overrides another), so a file in a cloned repo can't lift a limit.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { normalizeLimits } = require('./limits');
const { readJsonObject, readForUpdate, writeJson } = require('./files');

const PROJECT_FILE = '.claude/credit-guard.json';
const MAX_BYTES = 65536;
const MAX_PROBLEMS = 5;

const str = (v) => (typeof v === 'string' && v ? v : null);

function projectDirFor({ env = {}, ev = null, input = null, cwd = null } = {}) {
  const ws = input && input.workspace && typeof input.workspace === 'object' ? input.workspace : {};
  const dir = str(env.CLAUDE_PROJECT_DIR) || str(ev && ev.cwd) || str(ws.project_dir) || str(ws.current_dir) || str(cwd) || null;
  return dir && rootOf(dir);
}

// The project a folder belongs to: the nearest folder upwards with a limits file or a .git, so
// a limit set from a subfolder and a session started at the root mean the same file. The home
// folder is never a project.
function rootOf(dir) {
  const home = path.resolve(os.homedir());
  for (let d = path.resolve(dir); d !== home; d = path.dirname(d)) {
    if (fs.existsSync(fileOf(d)) || fs.existsSync(path.join(d, '.git'))) return d;
    if (path.dirname(d) === d) break;
  }
  return dir;
}

const fileOf = (dir) => path.join(dir, ...PROJECT_FILE.split('/'));

// The file comes with a cloned repo, so it is untrusted: nothing in it may break the check or
// put its own text into a message (normalizeLimits shows only safe names).
function readProjectLimits(dir) {
  if (!dir) return { file: null, limits: {}, problems: [] };
  const file = fileOf(dir);
  try {
    const { raw, missing, why } = readJsonObject(file, { maxBytes: MAX_BYTES });
    if (missing) return { file, limits: {}, problems: [] };
    if (why) return { file, limits: {}, problems: [`${file} ${why}`] };
    const { limits, problems } = normalizeLimits(raw.limits, 'project');
    const more = problems.length - MAX_PROBLEMS;
    return {
      file,
      limits,
      problems: [...problems.slice(0, MAX_PROBLEMS).map((p) => `${file}: ${p}`), ...(more > 0 ? [`${file}: ${more} more problems`] : [])],
    };
  } catch {
    return { file, limits: {}, problems: [`${file} could not be read`] };
  }
}

function writeProjectLimits(dir, mutate) {
  const file = fileOf(dir);
  const raw = readForUpdate(file);
  const limits = mutate(normalizeLimits(raw.limits, 'project').limits);
  const out = { ...raw, limits };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeJson(file, out);
  return limits;
}

module.exports = { PROJECT_FILE, projectDirFor, readProjectLimits, writeProjectLimits };
