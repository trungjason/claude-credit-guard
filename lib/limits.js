'use strict';
// The limits model. Pure: no I/O.
//
// Limits = { [meter]: { ask?: number, hard?: number | 'off', budget?: number } }, keyed by the
// user-facing meter word (5h, week, fable, credits).
// Line   = { key: window key, kind: 'ask' | 'hard', value: number, scope }.
// Every line that applies is checked; none overrides another.
const { normalizeMeter, windowKey, modelMatches } = require('./meters');

const EXAMPLE = 'Example: limit 5h 80';
const DEFAULT_HARD = 95;
const SLOTS = ['ask', 'hard', 'budget'];
const BUDGET_METERS = new Set(['5h', 'week']);

const isPct = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 100;
const isDollars = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const plain = (o) => !!o && typeof o === 'object' && !Array.isArray(o);

// Names and values from a limits file, made safe to show: the project file comes with a cloned
// repo, and messages reach both the user's terminal and Claude.
const shownName = (s) => (/^[\w.+%$-]{1,24}$/.test(s) ? `"${s}"` : 'a name');
const shownValue = (v) => (typeof v === 'number' || typeof v === 'boolean' ? String(v)
  : typeof v === 'string' && /^[\w.+%$-]{0,12}$/.test(v) ? `"${v}"` : 'the value');

// Why a slot value is not allowed here, or null when it is.
function slotProblem(meter, slot, v, scope) {
  if (!SLOTS.includes(slot)) return `unknown setting ${shownName(slot)}`;
  if (meter === 'credits') {
    if (scope !== 'global') return 'credits can only be set everywhere, not per project or session';
    if (slot !== 'hard') return 'credits take only a hard dollar amount';
    return v === 'off' || isDollars(v) ? null : `${shownValue(v)} is not a dollar amount of 0 or more`;
  }
  if (slot === 'budget') {
    if (scope !== 'session' && scope !== 'launch') return 'a "+N" budget is for one session only';
    if (!BUDGET_METERS.has(meter)) return 'a "+N" budget works only for 5h and week';
    return isPct(v) ? null : `${shownValue(v)} is not a number of points above 0 and at most 100`;
  }
  if (slot === 'hard' && v === 'off') return scope === 'global' ? null : '"off" is stored only for limits set everywhere';
  return isPct(v) ? null : `${shownValue(v)} is not a percentage above 0 and at most 100`;
}

// "80" and "80%" written as text are read as the number; for credits "30" and "$30". A percentage
// for credits, or dollars for a percentage, stays text and is refused.
const numberIn = (v, meter) => (typeof v === 'string' && (meter === 'credits' ? /^\$?\d+(\.\d+)?$/ : /^\d+(\.\d+)?%?$/).test(v.trim())
  ? Number(v.trim().replace(/[$%]/g, '')) : v);

function normalizeLimits(raw, scope) {
  if (raw === null || raw === undefined) return { limits: {}, problems: [] };
  if (!plain(raw)) return { limits: {}, problems: ['"limits" is not an object'] };
  const limits = {};
  const problems = [];
  for (const [word, slots] of Object.entries(raw)) {
    const meter = normalizeMeter(word);
    if (!meter) { problems.push(`${shownName(word)} is not a meter (use 5h, week, credits or a model name)`); continue; }
    // A bare number is taken as it is meant: "5h": 80 asks at 80%, "credits": 30 is the budget.
    const bare = numberIn(slots, meter);
    const own = plain(slots) ? slots : typeof bare === 'number' ? { [meter === 'credits' ? 'hard' : 'ask']: bare } : null;
    if (!own) { problems.push(`${meter}: expected an object like {"${meter === 'credits' ? 'hard' : 'ask'}": ${meter === 'credits' ? 30 : 80}}`); continue; }
    for (const [slot, given] of Object.entries(own)) {
      const v = numberIn(given, meter);
      const why = slotProblem(meter, slot, v, scope);
      if (why) { problems.push(`${meter}${SLOTS.includes(slot) ? `.${slot}` : ''}: ${why}`); continue; }
      limits[meter] = { ...(limits[meter] || {}), [slot]: v };
    }
  }
  return { limits, problems };
}

const EXAMPLES = { credits: 'Example: limit credits 35', week: 'Example: limit week 80' };
const exampleFor = (meter) => EXAMPLES[meter] || (meter && meter !== '5h' ? `Example: limit ${meter} 80` : EXAMPLE);

// The ways people write one: "80 %", "$ 30", "5h=80", "80 5h", "1,000".
function tidyWords(words) {
  const out = [];
  for (const w of (words || []).filter((x) => typeof x === 'string' && x !== '').flatMap((x) => (/^[^-=][^=]*=[^=]+$/.test(x) ? x.split('=') : [x]))) {
    const prev = out[out.length - 1];
    if (w === '%' && /\d$/.test(prev || '')) out[out.length - 1] = `${prev}%`;
    else if (prev === '$' && /^\d/.test(w)) out[out.length - 1] = `$${w}`;
    else out.push(/^[+$]*\d{1,3}(,\d{3})+(\.\d+)?%?$/.test(w) ? w.replace(/,/g, '') : w);
  }
  if (out.length > 1 && /^[+$]?\d+(\.\d+)?%?$/.test(out[0]) && ['5h', 'week', 'credits'].includes(normalizeMeter(out[1]))) out.splice(0, 2, out[1], out[0]);
  return out;
}

// flag: --project or --session, for the limits that take it.
const oneByOne = (several, flag = '') => ({
  error: `Usage guard: set one limit at a time. Type these one by one:${several.map((s) => `\nlimit ${s}${s.startsWith('credits') ? '' : flag}`).join('')}`,
  several,
});

// "5h 80 week 90": the single commands it stands for, or null.
function severalLimits(words) {
  const groups = [];
  for (const w of words) {
    if (normalizeMeter(w) && !['off', 'hard'].includes(w.toLowerCase())) groups.push([w]);
    else if (groups.length) groups[groups.length - 1].push(w);
  }
  return groups.length > 1 && groups.every((g) => !parseLimitWords(g).error) ? groups.map((g) => g.join(' ')) : null;
}

// Words: <meter> <value> [--hard]. Values: 80, 80%, +25, $35, 35 (credits), off.
function parseLimitWords(words) {
  const list = tidyWords(words);
  const meter = list.length ? normalizeMeter(list[0]) : null;
  const fail = (reason, example = exampleFor(meter)) => ({ error: `Usage guard: ${reason}. ${example}` });
  if (!list.length) return fail('say which limit to set');
  if (!meter) return fail(`"${list[0]}" is not a meter (use 5h, week, credits or a model name)`);
  let hard = false;
  const rest = [];
  for (const w of list.slice(1)) {
    if (w.toLowerCase() === '--hard' || w.toLowerCase() === 'hard') hard = true;
    else if (w.startsWith('--')) return fail(`unknown option "${w}"`);
    else rest.push(w);
  }
  if (!rest.length) return fail(`say where ${meter} should stop`);
  if (rest.length > 1) {
    const several = severalLimits(list);
    if (several) return oneByOne(several);
    return fail(`too many values: ${rest.join(' ')}`);
  }
  const raw = rest[0].trim();
  if (raw.toLowerCase() === 'off') return { meter, slot: meter === 'credits' || hard ? 'hard' : 'ask', value: 'off' };

  if (meter === 'credits') {
    if (raw.endsWith('%')) return fail('credits take a dollar amount, not a percentage');
    if (raw.startsWith('+')) return fail('credits take a dollar amount, not "+N"');
    const n = Number(raw.replace(/^\$/, ''));
    if (raw.replace(/^\$/, '') === '' || !isDollars(n)) return fail(`"${raw}" is not a dollar amount of 0 or more`);
    if (n > 0 && n < 0.01) return fail(`"${raw}" is less than one cent. Use 0 to stop at the first cent`);
    return { meter, slot: 'hard', value: n };
  }
  if (raw.startsWith('$')) return fail('only credits take a dollar amount', EXAMPLES.credits);
  if (raw.startsWith('+')) {
    if (hard) return fail('a "+N" session budget can\'t be --hard');
    if (!BUDGET_METERS.has(meter)) return fail('a "+N" budget works only for 5h and week');
    const n = Number(raw.slice(1).replace(/%$/, ''));
    if (raw.length < 2 || !isPct(n)) return fail(`"${raw}" is not a number of points above 0 and at most 100`, `Example: limit ${meter} +25 --session`);
    return { meter, slot: 'budget', value: n };
  }
  const body = raw.endsWith('%') ? raw.slice(0, -1) : raw;
  const n = Number(body);
  if (body === '' || !isPct(n)) return fail(`"${raw}" is not a percentage above 0 and at most 100`);
  return { meter, slot: hard ? 'hard' : 'ask', value: n };
}

function setLine(limits, meter, slot, value, opts = {}) {
  const out = { ...(limits || {}) };
  const entry = { ...(out[meter] || {}) };
  if (value === 'off' && !opts.storeOff) delete entry[slot];
  else entry[slot] = value;
  if (Object.keys(entry).length) out[meter] = entry;
  else delete out[meter];
  return out;
}

// 0.2.0 settings as lines: thresholds the user set become hard lines, the cap a credit budget.
function legacyLimits(cfg) {
  const out = {};
  const explicit = cfg && cfg.explicit instanceof Set ? cfg.explicit : new Set();
  for (const [key, meter] of [['threshold_five_hour', '5h'], ['threshold_seven_day', 'week']]) {
    if (explicit.has(key) && isPct(cfg[key])) out[meter] = { hard: cfg[key] };
  }
  if (cfg && isDollars(cfg.credit_cap_usd)) out.credits = { hard: cfg.credit_cap_usd };
  return out;
}

function globalLimits(cfg) {
  return cfg && plain(cfg.limits) ? cfg.limits : legacyLimits(cfg);
}

function creditMode(cfg) {
  const c = globalLimits(cfg).credits;
  const v = c ? c.hard : undefined;
  if (v === 'off') return 'off';
  return typeof v === 'number' && v > 0 ? 'budget' : 'tripwire';
}

function linesOf(limits, scope) {
  const out = [];
  for (const [meter, slots] of Object.entries(limits || {})) {
    if (meter === 'credits' || !plain(slots)) continue;
    for (const kind of ['ask', 'hard']) {
      if (isPct(slots[kind])) out.push({ key: windowKey(meter), kind, value: slots[kind], scope });
    }
  }
  return out;
}

// Default 95% hard lines belong to credit protection: they exist only while credits may be
// spent (on or unknown) and the tripwire is in use, and a global hard entry (a number or
// "off") replaces them.
function linesFor({ global = {}, project = {}, session = {}, launch = {}, creditsOn = null, creditMode: mode = 'tripwire' } = {}) {
  const lines = [];
  if (creditsOn !== false && mode === 'tripwire') {
    for (const meter of ['5h', 'week']) {
      const g = global && global[meter];
      if (!g || g.hard === undefined) lines.push({ key: windowKey(meter), kind: 'hard', value: DEFAULT_HARD, scope: 'default' });
    }
  }
  return lines.concat(linesOf(global, 'global'), linesOf(project, 'project'), linesOf(session, 'session'), linesOf(launch, 'launch'));
}

function budgetsFor({ session = {}, launch = {} } = {}) {
  const out = { five_hour: null, seven_day: null };
  for (const meter of ['5h', 'week']) {
    const vals = [session, launch].map((l) => l && l[meter] && l[meter].budget).filter(isPct);
    if (vals.length) out[windowKey(meter)] = Math.min(...vals);
  }
  return out;
}

// Two values for one slot: the stricter (lower) one is kept.
function addLower(limits, meter, slot, value) {
  const cur = limits[meter] && limits[meter][slot];
  return typeof cur === 'number' && cur <= value ? limits : setLine(limits, meter, slot, value);
}

const OLD_VARS = [['USAGE_GUARD_SESSION_5H', '5h'], ['USAGE_GUARD_SESSION_WEEK', 'week']];

const KNOWN_VARS = new Set(['USAGE_GUARD_LIMIT', 'USAGE_GUARD_DIR', 'USAGE_GUARD_CREDENTIALS', 'USAGE_GUARD_OFF', 'USAGE_GUARD_TZ', ...OLD_VARS.map(([name]) => name)]);

function parseLaunch(env = {}) {
  let limits = {};
  const invalid = [];
  const spec = env.USAGE_GUARD_LIMIT;
  if (typeof spec === 'string' && spec.trim()) {
    for (const entry of spec.split(',').map((s) => s.trim()).filter(Boolean)) {
      const r = parseLimitWords(entry.split(/\s+/));
      if (r.error || r.value === 'off' || r.meter === 'credits') { invalid.push({ name: 'USAGE_GUARD_LIMIT', value: entry }); continue; }
      limits = addLower(limits, r.meter, r.slot, r.value);
    }
  }
  for (const name of Object.keys(env)) {
    if (/^USAGE_GUARD_[A-Z0-9_]{1,30}$/.test(name) && !KNOWN_VARS.has(name)) invalid.push({ name, value: '', unknown: true });
  }
  for (const [name, meter] of OLD_VARS) {
    const value = env[name];
    if (value === undefined || value === '') continue;
    const v = Number(value);
    if (isPct(v)) limits = addLower(limits, meter, 'budget', v);
    else invalid.push({ name, value });
  }
  return { limits, invalid };
}

const BASE_KEYS = new Set(['five_hour', 'seven_day']);

// The lines that apply to one session. A model line applies only when the session's model is
// known and matches; with the model unknown it goes to unknownModelLines instead.
function buildView({ state, cfg, sessionId = null, project = {}, launch = {}, model = null }) {
  const { sessionLimits, passesOf } = require('./session');
  const session = sessionLimits(state, sessionId);
  const all = linesFor({ global: globalLimits(cfg), project, session, launch, creditsOn: state ? state.creditsOn : null, creditMode: creditMode(cfg) });
  const lines = [];
  const unknownModelLines = [];
  for (const l of all) {
    if (BASE_KEYS.has(l.key)) lines.push(l);
    else if (!model) unknownModelLines.push(l);
    else if (modelMatches(l.key, model)) lines.push(l);
  }
  return { lines, budgets: budgetsFor({ session, launch }), passes: passesOf(state, sessionId), unknownModelLines };
}

module.exports = { oneByOne, buildView, normalizeLimits, parseLimitWords, tidyWords, exampleFor, setLine, legacyLimits, globalLimits, creditMode, linesFor, budgetsFor, parseLaunch, DEFAULT_HARD, EXAMPLE };
