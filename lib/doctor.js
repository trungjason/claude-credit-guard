'use strict';
// "Is the guard really protecting me, and if not, why?" Pure: the caller collects the facts.
const { label } = require('./meters');
const { ageOf, statuslineFresh, effectiveWindow } = require('./decide');
const { creditMode, globalLimits } = require('./limits');
const { lineMark } = require('./effect');

const MARK = { ok: 'ok   ', note: 'note ', bad: 'FIX  ' };

function explain(error) {
  const http = /^http-(\d+)$/.exec(error || '');
  if (http) return http[1] === '429' ? 'it asked the guard to slow down (HTTP 429)' : `it answered HTTP ${http[1]}`;
  return {
    timeout: 'it took too long to answer',
    network: 'it could not be reached',
    proxy: 'the proxy did not let the request through',
    'bad-json': 'its answer could not be read',
    'unknown-shape': 'its answer has changed shape; the guard may need an update',
  }[error] || error;
}

const LOGIN = {
  'no-credentials': 'no login was found. Sign in with /login',
  'bad-credentials': 'the login file could not be read. Sign in again with /login',
  'token-expired': 'the login has expired. Send Claude a message, or run /login',
};

const minutes = (ms) => (ms < 90e3 ? 'just now' : ms < 5400e3 ? `${Math.round(ms / 60e3)} minutes ago` : `${Math.round(ms / 3600e3)} hours ago`);

// A capital to start with, except for a file name.
const sentence = (t) => (/^\S*\.json\b/.test(t) ? t : t.charAt(0).toUpperCase() + t.slice(1));

function runDoctor({ state, cfg, now, fmt, view, launchInvalid = [], projectProblems = [], pause = null, off = false, cloud = null, login = null, proxy = null, version, newest = null, twoGuards = false, inSession = false, decision = null }) {
  const found = [];
  const add = (level, text) => found.push({ level, text });
  const reading = state.readings && state.readings.endpoint;
  const age = reading ? ageOf(reading, now) : Infinity;
  const known = ['five_hour', 'seven_day'].some((w) => effectiveWindow(state, w, cfg, now, view).status === 'known');

  if (off) add('bad', 'the guard is switched off for this session by USAGE_GUARD_OFF. Start Claude Code without it');
  if (pause) {
    const where = pause.scope === 'all' ? 'everywhere' : 'in this session';
    add('bad', `the guard is switched off ${where}${pause.until ? ` until ${fmt(pause.until)}` : ''}. Type /credit-guard:on${pause.scope === 'all' ? ' --all' : ''}`);
  }
  if (cloud) add('bad', `this session runs on ${cloud}, so your plan's limits don't apply to it`);
  if (cfg.configError) add('bad', cfg.configError);

  const loginError = LOGIN[state.lastError];
  if (loginError) add(known ? 'note' : 'bad', loginError);
  else if (state.lastError) add(known ? 'note' : 'bad', `the usage address can't be read: ${explain(state.lastError)}`);
  else if (!known) add('bad', 'no usage figures yet. Send Claude a message, then try again');
  if (reading && age !== Infinity) add('ok', `Usage last read from Anthropic ${minutes(age)}`);

  const lines = [...view.lines].sort((a, b) => a.value - b.value);
  const budgets = Object.entries(view.budgets || {}).filter(([, v]) => v !== null);
  const mode = creditMode(cfg);
  const credits = state.creditsOn !== false && mode !== 'off';
  const acting = !off && !pause && !cloud;
  if (acting && decision && decision.verdict === 'block') add('note', `work is stopped right now: ${decision.message.replace(/^Usage guard: /, '').replace(' Work stopped.', '')}`);
  const waiting = state.creditsOn === false && mode === 'budget';
  if (waiting) add('note', `your $${globalLimits(cfg).credits.hard} credit budget starts when usage credits are on. They are off on your account`);
  if (!lines.length && waiting) { /* nothing else to stop, and credits can't be spent */ } else if (!lines.length && !budgets.length && !credits) add('bad', 'no limits are set. Run /credit-guard:setup');
  else {
    const markOf = (l) => { const m = lineMark(l, { state, cfg, now, view, acting }); return m ? ` (${m})` : ''; };
    const list = [...lines.map((l) => `${label(l.key)} ${l.kind === 'hard' ? 'stop' : 'ask'} at ${l.value}%${markOf(l)}`), ...budgets.map(([k, v]) => `${label(k)} budget +${v}`)];
    if (list.length) add('ok', `Limits here: ${list.join(', ')}`);
  }
  if (credits) {
    const g = globalLimits(cfg).credits;
    add('ok', `Usage credits: ${mode === 'budget' ? `stops near $${g.hard} a month` : 'stops at the first cent spent'}${state.creditsOn === null ? ' (your plan is not known yet)' : ''}`);
  } else if (state.creditsOn === true) add('note', 'usage credits are on, and their protection is off (limit credits off)');
  for (const key of new Set((view.unknownModelLines || []).map((l) => l.key))) add('note', `the ${label(key)} limit waits until the session's model is known`);

  if (login) add('note', `${login} is set. If this session uses it, your plan's limits don't apply here. /status shows which login is in use`);
  if (statuslineFresh(state, cfg, now)) add('ok', 'Status line is feeding live figures');
  else add('note', 'no live status line figures, so the guard asks Anthropic every minute. /credit-guard:statusline on adds them');
  if (proxy) add('ok', `Usage is read through the proxy ${proxy}`);
  if (newest) add('note', `this session runs version ${version}, but ${newest} is installed. Type /reload-plugins`);
  if (twoGuards) add('note', 'the manual install is active too, so two guards are running. Remove it with node <repo>/install.js --uninstall');
  for (const x of cfg.limitProblems || []) add('note', `config.json: ${x}`);
  for (const x of projectProblems) add('note', x);
  for (const x of launchInvalid) add('note', x.unknown ? `${x.name} isn't a setting, so it is ignored` : `${x.name}=${x.value} is not a limit, so it is ignored`);

  const bad = found.filter((f) => f.level === 'bad').length;
  const notes = found.filter((f) => f.level === 'note').length;
  const more = notes ? `, with ${notes} thing${notes === 1 ? '' : 's'} to know` : '';
  // Outside a session nothing shows whether Claude Code runs the guard's hooks.
  const good = inSession ? `Usage guard: protecting this session${more}.`
    : `Usage guard: set up${more}. This can't show whether it runs in a session: for that, type /credit-guard:doctor in Claude Code.`;
  const head = bad ? `Usage guard: NOT protecting ${inSession ? 'this session' : 'you'}.` : good;
  const order = { bad: 0, note: 1, ok: 2 };
  const rows = found.sort((a, b) => order[a.level] - order[b.level]).map((f) => `  ${MARK[f.level]}${sentence(f.text)}`);
  return { text: [head, ...rows, `  Version ${version}`].join('\n'), exitCode: bad ? 1 : 0 };
}

module.exports = { runDoctor };
