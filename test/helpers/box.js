'use strict';
// A throwaway guard: its own data folder, project folder, fake login and fake usage address.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { main } = require('../../usage-guard');

const T0 = Date.parse('2026-12-02T03:00:00Z');
const MIN = 60e3;
const HOUR = 3600e3;
const RESET_5H = T0 + 3 * HOUR;
const RESET_WEEK = T0 + 72 * HOUR;
const iso = (ms) => new Date(ms).toISOString();

function usage(five, week, { creditsOn = false, used = 0, r5 = RESET_5H } = {}) {
  return {
    five_hour: { utilization: five, resets_at: iso(r5) },
    seven_day: { utilization: week, resets_at: iso(RESET_WEEK) },
    extra_usage: { is_enabled: creditsOn, used_credits: used, monthly_limit: 4000 },
  };
}

function box() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ug-box-'));
  const project = path.join(dir, 'project');
  fs.mkdirSync(project);
  const cred = path.join(dir, 'login.json');
  fs.writeFileSync(cred, JSON.stringify({ claudeAiOauth: { accessToken: 'tok', expiresAt: T0 + 1000 * HOUR } }));
  const b = {
    dir, project, cred, calls: 0, body: usage(10, 10), status: 200, retryAfter: null, sent: [],
    env: { USAGE_GUARD_DIR: dir, USAGE_GUARD_CREDENTIALS: cred, USAGE_GUARD_TZ: 'UTC' },
  };
  b.fetchImpl = async () => {
    b.calls++;
    return { status: b.status, headers: { get: () => b.retryAfter }, text: async () => JSON.stringify(b.body) };
  };
  b.run = (argv, { stdin = '', now = T0, env = {}, cwd = project } = {}) => main(argv, {
    stdin: typeof stdin === 'string' ? stdin : JSON.stringify(stdin),
    env: { ...b.env, ...env }, nowMs: now, fetchImpl: b.fetchImpl, platform: 'linux', cwd, notify: (n) => b.sent.push(n),
  });
  b.hook = async (ev = {}, now = T0, env = {}) => {
    const r = await b.run(['hook'], { stdin: { hook_event_name: 'PreToolUse', session_id: 's1', tool_name: 'Read', cwd: project, ...ev }, now, env });
    return r.stdout ? JSON.parse(r.stdout) : null;
  };
  b.type = (prompt, now = T0, session = 's1', env = {}) => b.hook({ hook_event_name: 'UserPromptSubmit', prompt, session_id: session, tool_name: undefined }, now, env);
  b.statusline = (five, week, now = T0, { session = 's1', r5 = RESET_5H, rWeek = RESET_WEEK } = {}) => b.run(['statusline'], {
    now,
    stdin: {
      session_id: session, model: { id: 'claude-opus-5-6', display_name: 'Opus' }, workspace: { project_dir: project },
      rate_limits: { five_hour: { used_percentage: five, resets_at: r5 / 1000 }, seven_day: { used_percentage: week, resets_at: rWeek / 1000 } },
    },
  });
  b.config = (c) => fs.writeFileSync(path.join(dir, 'config.json'), typeof c === 'string' ? c : JSON.stringify(c));
  b.readConfig = () => fs.readFileSync(path.join(dir, 'config.json'), 'utf8');
  b.projectFile = path.join(project, '.claude', 'credit-guard.json');
  b.projectLimits = (c) => {
    fs.mkdirSync(path.dirname(b.projectFile), { recursive: true });
    fs.writeFileSync(b.projectFile, typeof c === 'string' ? c : JSON.stringify(c));
  };
  b.state = () => JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
  return b;
}

const stopped = (r) => !!r && r.continue === false;

module.exports = { box, usage, stopped, T0, MIN, HOUR, RESET_5H, RESET_WEEK };
