'use strict';
// Meter names. User words: 5h, week, credits, or a model name (fable). Internal window
// keys: five_hour, seven_day, or the model key itself.

const ALIASES = {
  '5h': '5h', '5-hour': '5h', '5hour': '5h', '5hours': '5h', '5-hours': '5h', '5hr': '5h', '5hrs': '5h', five_hour: '5h',
  week: 'week', weekly: 'week', wk: 'week', '7d': 'week', seven_day: 'week',
  credits: 'credits', credit: 'credits',
};
const MODEL_RE = /^[a-z][a-z0-9-]{0,30}$/;

function normalizeMeter(word) {
  if (typeof word !== 'string') return null;
  const w = word.trim().toLowerCase();
  if (Object.hasOwn(ALIASES, w)) return ALIASES[w];
  return MODEL_RE.test(w) ? w : null;
}

// Words people use for a meter, and the meter they likely mean.
const MEANT = {
  session: '5h', hour: '5h', hours: '5h', hourly: '5h', day: '5h', daily: '5h',
  month: 'credits', monthly: 'credits', money: 'credits', dollars: 'credits', usd: 'credits', spend: 'credits', budget: 'credits',
};

// Letters to add, drop, change or swap to turn a into b.
function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

// The word meant by a name that isn't known: a common synonym, or the closest known name.
function meantBy(word, known) {
  const w = String(word).toLowerCase().slice(0, 30);
  if (Object.hasOwn(MEANT, w)) return MEANT[w];
  const [best] = known.map((k) => [distance(w, k), k]).sort((a, b) => a[0] - b[0]);
  return best && best[0] <= (w.length > 4 ? 2 : 1) && best[1].length > 2 ? best[1] : null;
}

const TO_WINDOW = { '5h': 'five_hour', week: 'seven_day' };
const TO_METER = { five_hour: '5h', seven_day: 'week' };

function windowKey(meter) { return Object.hasOwn(TO_WINDOW, meter) ? TO_WINDOW[meter] : meter; }
function meterOf(key) { return Object.hasOwn(TO_METER, key) ? TO_METER[key] : key; }

function label(key) {
  if (key === 'five_hour') return '5-hour';
  if (key === 'seven_day') return 'weekly';
  return `${key.charAt(0).toUpperCase()}${key.slice(1)} weekly`;
}

// The first word of a display name that is not "claude", in lower case.
function modelKey(displayName) {
  if (typeof displayName !== 'string') return null;
  const words = displayName.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const w = words.find((x) => x !== 'claude' && /^[a-z]/.test(x));
  return w || null;
}

function modelMatches(key, model) {
  if (!key || !model) return false;
  const words = [model.id, model.name]
    .filter((s) => typeof s === 'string')
    .flatMap((s) => s.toLowerCase().split(/[^a-z0-9]+/));
  return words.includes(key);
}

function winOf(reading, key) {
  if (!reading) return null;
  if (key === 'five_hour' || key === 'seven_day') return reading[key] || null;
  return reading.models && Object.hasOwn(reading.models, key) ? reading.models[key] : null;
}

// A percentage to show, rounded, but never up to a stop (or 100) that isn't reached yet.
function shownPct(pct, stops = [], digits = 0) {
  const rounded = Number(pct.toFixed(digits));
  const over = [...stops, 100].some((s) => pct < s && rounded >= s);
  const p = 10 ** digits;
  return `${(over ? Math.floor(pct * p) / p : rounded).toFixed(digits)}%`;
}

module.exports = { shownPct, normalizeMeter, windowKey, meterOf, label, modelKey, modelMatches, winOf, meantBy };
