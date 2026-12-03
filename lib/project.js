'use strict';
// Project limits: <project>/.claude/credit-guard.json, { "limits": { ... } }. Lines here can
// only add stops (none overrides another), so a file in a cloned repo can't lift a limit.
const fs = require('fs');
const path = require('path');
const { normalizeLimits } = require('./limits');

const PROJECT_FILE = '.claude/credit-guard.json';

const str = (v) => (typeof v === 'string' && v ? v : null);

function projectDirFor({ env = {}, ev = null, input = null, cwd = null } = {}) {
  const ws = input && input.workspace && typeof input.workspace === 'object' ? input.workspace : {};
  return str(env.CLAUDE_PROJECT_DIR) || str(ev && ev.cwd) || str(ws.project_dir) || str(ws.current_dir) || str(cwd) || null;
}

const fileOf = (dir) => path.join(dir, ...PROJECT_FILE.split('/'));

function readRaw(file) {
  const text = fs.readFileSync(file, 'utf8');
  const raw = JSON.parse(text.replace(/^﻿/, ''));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('not an object');
  return raw;
}

function readProjectLimits(dir) {
  if (!dir) return { file: null, limits: {}, problems: [] };
  const file = fileOf(dir);
  let raw;
  try {
    raw = readRaw(file);
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return { file, limits: {}, problems: [] };
    return { file, limits: {}, problems: [`${file} is not a JSON object; it was ignored`] };
  }
  const { limits, problems } = normalizeLimits(raw.limits, 'project');
  return { file, limits, problems: problems.map((p) => `${file}: ${p}`) };
}

function writeProjectLimits(dir, mutate) {
  const file = fileOf(dir);
  let raw = {};
  try { raw = readRaw(file); } catch {}
  const limits = mutate(normalizeLimits(raw.limits, 'project').limits);
  const out = { ...raw, limits };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(out, null, 2) + '\n');
  fs.renameSync(tmp, file);
  return limits;
}

module.exports = { PROJECT_FILE, projectDirFor, readProjectLimits, writeProjectLimits };
