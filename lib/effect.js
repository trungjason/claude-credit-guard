'use strict';
// What a limit command really does, for its reply: the view the next hook will use, the real
// decision, and the reason when the new limit can't act. Pure: no I/O.
const { decide, effectiveWindow, runningWindow, unreadFigure, linePassed, dollars, capStop } = require('./decide');
const { sessionVerdict, sessionSummary, hasCaps } = require('./session');
const { windowKey, meterOf, shownPct } = require('./meters');
const { ageText } = require('./format');

const MAX_NOTES = 2;
const SCOPE = { global: 'everywhere', project: 'this project', session: 'this session', launch: 'set at launch' };
const FLAG = { global: '', project: ' --project', session: ' --session' };

// The same steps as the hook: the decision, then the session's own budget.
function nextVerdict({ state, cfg, now, fmt, view, sid }) {
  const d = decide(state, cfg, now, fmt, view);
  if (d.verdict === 'block' && d.stop !== 'ask') return d;
  const sv = sid && hasCaps(view.budgets) ? sessionVerdict(state, sid, view.budgets, cfg, now, fmt) : null;
  return d.verdict !== 'block' && sv && sv.verdict === 'block' ? sv : d;
}

const willStop = (asks) => `so the next prompt will stop${asks ? ' and ask' : ''}.`;
const reasonOf = (d) => d.message.replace(/^Usage guard: /, '').split('. ')[0].replace(/\.$/, '');

function lineName(l) {
  if (l.scope === 'default') return `the built-in stop at ${l.value}%`;
  return l.kind === 'hard' ? `your hard stop at ${l.value}% (${SCOPE[l.scope]})` : `your ${l.value}% limit (${SCOPE[l.scope]})`;
}
const upper = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// The line that stops work before line l ever does, or null. Lines apply together, so a lower
// one always comes first. An ask below a hard stop is the normal pair, not a conflict.
function comesFirst(l, lines) {
  const lower = lines.filter((o) => o !== l && o.key === l.key && !(o.kind === l.kind && o.scope === l.scope)
    && (o.value < l.value || (o.value === l.value && o.kind === 'hard' && l.kind === 'ask')));
  const hard = lower.filter((o) => o.kind === 'hard');
  const pool = l.kind === 'hard' ? hard : hard.length ? hard : lower;
  return pool.sort((a, b) => a.value - b.value)[0] || null;
}

// What a line is doing now, for the limits table and the doctor. Empty when it just waits.
function lineMark(l, { state, cfg, now, view, acting = true }) {
  let eff = effectiveWindow(state, l.key, cfg, now, view);
  // An ask limit also stops on the last figure of the running window.
  const last = eff.status !== 'known' && l.kind === 'ask' ? unreadFigure(state, l.key, now) : null;
  if (last) eff = { status: 'known', ...last };
  const running = eff.status === 'known' && (eff.resetsAt === null || eff.resetsAt > now);
  if (running && linePassed(view.passes && view.passes[l.key], l, eff)) return 'passed with continue';
  if (acting && running && eff.pct >= l.value) return 'stopping now';
  const first = comesFirst(l, view.lines);
  return first && first.kind === 'hard' && first.scope !== 'default' ? 'never reached' : '';
}

// Why the guard won't act on this session at all, or null.
function notActing({ pause, off, cloud, fmt }) {
  if (cloud) return `This session runs on ${cloud}, so your plan's limits don't apply here.`;
  if (off) return 'The guard is off in this session, because USAGE_GUARD_OFF is set.';
  if (!pause) return null;
  const until = pause.until ? ` until ${fmt(pause.until)}` : '';
  return `The guard is off ${pause.scope === 'all' ? 'everywhere' : 'in this session'}${until}; this applies after that.`;
}

function lowNote(value, slot, command, meter, scope) {
  if (slot === 'budget' || value >= 20) return null;
  const meant = value < 1 ? Math.round(value * 100) : value < 10 && Number.isInteger(value) ? value * 10 : null;
  const guess = meant && meant >= 20 && meant <= 100
    ? ` If you meant ${meant}, type ${command(`${meter} ${meant}${slot === 'hard' ? ' --hard' : ''}${FLAG[scope]}`)}.` : '';
  return `${value}% is very low.${guess}`;
}

function creditNotes(ctx) {
  const { state, cfg, parsed, now } = ctx;
  const still = notActing(ctx);
  const d = still ? null : nextVerdict(ctx);
  const other = d && d.verdict === 'block' && d.cause !== 'budget' ? [`The next prompt will stop: ${reasonOf(d)}.`] : [];
  if (parsed.value === 0 && still) return [still];
  if (typeof parsed.value !== 'number' || parsed.value === 0) return other;
  if (state.creditsOn === false) return ['Usage credits are off on your account, so this starts when you turn them on.', ...other];
  const c = state.credits;
  const stop = capStop(cfg);
  const notes = [];
  const used = c && typeof c.used === 'number' ? c.used : null;
  let text = `Work stops at ${dollars(stop)}, a little before it`;
  const read = state.readings && state.readings.endpoint;
  if (used !== null && used >= stop) {
    // The figure can be too old to stop on: then the next prompt decides on a new one.
    if (d && d.verdict !== 'block') text += `; ${dollars(used)} was already spent when it was last read${read ? ` (${ageText(now - read.at)})` : ''}.`;
    else text += `; ${dollars(used)} is already spent${d && d.cause === 'budget' ? `, ${willStop(false)}` : '.'}`;
  }
  else text += used !== null ? `; ${dollars(used)} spent so far.` : '.';
  notes.push(text);
  if (still) notes.push(still);
  else notes.push(...other);
  if (c && typeof c.limit === 'number' && c.limit < stop) notes.push(`Your account's own cap is ${dollars(c.limit)}, so that comes first.`);
  return notes;
}

// Notes for the reply, most important first. ctx: { state, cfg, now, view, lines, sid, parsed,
// was, applies, pause, off, cloud, command }. view is the session's own; lines holds every line for
// this meter, also when the session's model isn't the one it is for; applies is false when the session's model isn't the one the limit is for (or isn't known).
function limitNotes(ctx) {
  const { state, cfg, now, view, lines, sid, parsed, was, applies, command } = ctx;
  const { meter, slot, value, scope } = parsed;
  if (meter === 'credits') return creditNotes(ctx).slice(0, MAX_NOTES);
  const key = windowKey(meter);
  const notes = [];
  const still = notActing(ctx);
  const eff = runningWindow(state, key, cfg, now, view);
  const last = eff.status === 'known' ? null : unreadFigure(state, key, now);
  const line = value === 'off' ? null : { key, kind: slot, value, scope };
  const seen = eff.status === 'known' ? eff.pct : last ? last.pct : null;
  const pct = seen === null ? null : shownPct(seen, lines.map((l) => l.value), 1);

  // What the next prompt does.
  const d = still ? null : nextVerdict(ctx);
  const mine = !!d && d.verdict === 'block' && (
    (slot === 'budget' && d.cause === 'budget-session')
    || (line && ((d.reached || []).some((r) => r.key === key && r.value === value && !r.default) || (d.line && d.line.key === key && d.line.value === value))));
  const reached = line && slot !== 'budget' && seen !== null && seen >= value;
  if (still) notes.push(still);
  if (!applies && line) {
    const name = upper(meter);
    notes.push(reached ? `It applies in sessions that use ${name}, which is already at ${pct}.` : `It applies in sessions that use ${name}.`);
  }
  if (value !== 'off' && eff.status !== 'known') {
    // No error means the figure is only old: the next hook asks for a new one.
    const why = state.lastError ? `Usage can't be read right now (${state.lastError})` : 'The next prompt reads usage again';
    const seenText = last ? `; it was last seen at ${pct}${typeof last.at === 'number' ? ` (${ageText(now - last.at)})` : ''}` : '';
    notes.push(`${why}${seenText}${mine ? `, ${willStop(d.stop === 'ask')}` : '.'}`);
  } else if (mine && slot !== 'budget') {
    notes.push(`It is already at ${pct}, ${willStop(d.stop === 'ask' || d.stop === 'default')}${scope === 'global' ? ' This goes for every open session.' : ''}`);
  }
  if (d && d.verdict === 'block' && !mine) notes.unshift(`The next prompt will stop: ${reasonOf(d)}.`);
  else if (mine && slot === 'budget') notes.push(`That is used up, ${willStop(true)}`);

  if (value === 'off') {
    const [rest] = lines.filter((l) => l.key === key).sort((a, b) => a.value - b.value);
    if (rest && rest.scope === 'default') notes.push('The built-in stop at 95% stays.');
    else if (rest && rest.scope === 'launch') notes.push(`Still set at launch: ${rest.kind === 'hard' ? 'hard stop' : 'ask'} at ${rest.value}%.`);
    else if (rest) {
      const words = `${meterOf(key)} off${rest.kind === 'hard' ? ' --hard' : ''}${FLAG[rest.scope]}`;
      notes.unshift(`Still set: ${rest.kind === 'hard' ? 'hard stop' : 'ask'} at ${rest.value}% (${SCOPE[rest.scope]}). To remove it, type ${command(words)}.`);
    }
    return notes.slice(0, MAX_NOTES);
  }

  // A line this session already passed with continue no longer stops it.
  const passes = (view.passes && view.passes[key]) || null;
  const open = eff.status === 'known' ? lines.filter((l) => !linePassed(passes, l, eff)) : lines;
  if (slot === 'budget') {
    const s = sid ? sessionSummary(state, sid, view.budgets, cfg, now)[key] : null;
    const used = s && typeof s === 'object' ? s.used : null;
    const left = value - (used || 0);
    const before = eff.status === 'known' && eff.pct < 100
      ? open.filter((l) => l.key === key && l.value > eff.pct && l.value < eff.pct + left).sort((a, b) => a.value - b.value)[0] : null;
    if (before) notes.push(`${upper(lineName(before))} comes first.`);
    else if (eff.status === 'known' && eff.pct + left > 100) {
      notes.push(`Only ${(100 - eff.pct).toFixed(1)} points are left in this window, so it resets before the budget runs out.`);
    }
    return notes.slice(0, MAX_NOTES);
  }

  const first = comesFirst(line, open);
  if (first) {
    const fix = first.scope === 'default' ? ` (continue gets past it). To remove it, type ${command(`${meter} off --hard`)}` : '';
    notes.push(`${upper(lineName(first))} comes first${fix}.`);
  } else if (slot === 'hard') {
    const ask = lines.filter((l) => l.key === key && l.kind === 'ask' && l.value >= value).sort((a, b) => a.value - b.value)[0];
    if (ask) notes.push(`It comes before ${lineName(ask)}, so that one won't ask.`);
  }
  if (value === 100) notes.push('At 100% the limit is already used up. 95 leaves some room.');
  const low = was === value ? null : lowNote(value, slot, command, meter, scope);
  // A likely typo is always shown: a very low hard stop is hard to get out of.
  return low ? [...notes.slice(0, MAX_NOTES - 1), low] : notes.slice(0, MAX_NOTES);
}

module.exports = { notActing, reasonOf, limitNotes, lineMark, comesFirst, nextVerdict };
