'use strict';
// Meter names. User words: 5h, week, credits, or a model name (fable). Internal window
// keys: five_hour, seven_day, or the model key itself.

const ALIASES = {
  '5h': '5h', '5-hour': '5h', five_hour: '5h',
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

module.exports = { normalizeMeter, windowKey, meterOf, label, modelKey, modelMatches, winOf };
