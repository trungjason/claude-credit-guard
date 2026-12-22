'use strict';
// The status line's default look: model, meters with bars, and reset times.
// "set style plain" uses statusLineText (format.js) instead.
const { effectiveWindow, linePassed } = require('./decide');
const { meterFigure, creditsFigure, sessionFigures } = require('./format');

const BAR_CELLS = 8;
const SEPARATOR = ' │ ';
const CODES = { red: 31, green: 32, yellow: 33, cyan: 36, dim: 2 };
const visible = (s) => s.replace(/\u001b\[[0-9;]*m/g, '').length;

function clock(ms, timeZone, options) {
  return new Intl.DateTimeFormat('en-GB', { hourCycle: 'h23', timeZone, ...options }).format(new Date(ms)).replace(/,/g, '');
}
const TIME = { hour: '2-digit', minute: '2-digit' };

function richStatusLine({ state, cfg, now, decision, session, view, pause = null, model = null, env = {}, timeZone }) {
  const colour = env.NO_COLOR ? (_, s) => s : (c, s) => `\u001b[${CODES[c]}m${s}\u001b[0m`;
  const sums = sessionFigures(state, session, cfg, now);
  const userLines = view.lines.filter((l) => l.scope !== 'default');

  const meter = (name, key, { bars, resets }) => {
    const eff = effectiveWindow(state, key, cfg, now);
    const figure = meterFigure(state, cfg, now, key, userLines, view, sums);
    if (eff.status !== 'known') return `${name} ${figure}`;
    const pass = view.passes && view.passes[key];
    const stop = Math.min(100, ...view.lines.filter((l) => l.key === key && !linePassed(pass, l, eff)).map((l) => l.value));
    const tone = eff.pct >= stop ? 'red' : eff.pct >= stop - 10 ? 'yellow' : 'green';
    const full = Math.min(BAR_CELLS, Math.round((eff.pct / 100) * BAR_CELLS));
    const bar = bars ? `${colour(tone, '█'.repeat(full))}${colour('dim', '░'.repeat(BAR_CELLS - full))} ` : '';
    const soon = eff.resetsAt !== null && eff.resetsAt - now < 86400e3;
    const reset = resets && eff.resetsAt !== null && eff.resetsAt > now
      ? ` ${colour('dim', `↻ ${clock(eff.resetsAt, timeZone, soon ? TIME : { weekday: 'short', ...TIME })}`)}` : '';
    return `${name} ${bar}${colour(tone, figure)}${reset}`;
  };

  const build = (show) => {
    const parts = [];
    if (pause) {
      const until = pause.until ? ` until ${clock(pause.until, timeZone, TIME)}` : '';
      parts.push(colour('yellow', `guard off${pause.scope === 'all' ? ' (all)' : ''}${until}`));
    } else if (decision.verdict === 'block') {
      parts.push(decision.stop === 'ask' ? colour('yellow', '⏸ PAUSED') : colour('red', '⛔ STOPPED'));
    }
    const name = model && (model.name || model.id);
    // The name comes from outside: keep it to one short line of printable text.
    if (cfg.statusline_model && show.model && name) parts.push(colour('cyan', name.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').slice(0, 40)));
    parts.push(meter('5h', 'five_hour', show), meter('wk', 'seven_day', show));
    for (const key of new Set(userLines.map((l) => l.key))) {
      if (key !== 'five_hour' && key !== 'seven_day') parts.push(meter(key, key, { bars: false, resets: false }));
    }
    const credits = creditsFigure(state, cfg, now, view);
    if (credits) parts.push(credits);
    return parts.join(colour('dim', SEPARATOR));
  };

  // Too wide for the terminal: drop what matters least first. The figures always stay.
  const columns = Number(env.COLUMNS) > 0 ? Number(env.COLUMNS) : Infinity;
  const show = { bars: true, resets: true, model: true };
  let line = build(show);
  for (const part of ['bars', 'resets', 'model']) {
    if (visible(line) <= columns) break;
    show[part] = false;
    line = build(show);
  }
  return line;
}

module.exports = { richStatusLine };
