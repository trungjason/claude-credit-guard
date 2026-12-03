# Flexible Limits (0.3.0) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a user on any plan set their own limits (5-hour, weekly, per-model weekly, credits) everywhere, per project or per session, with commands instead of files, and continue past an "ask" limit by typing one command.

**Architecture:** The guard keeps its shape: one Node CLI (`usage-guard.js`) run by hooks, the status line and the terminal.
- Three new pure modules hold the new ideas: `lib/meters.js` (meter names), `lib/limits.js` (limit grammar, scopes, defaults, the list of lines that apply) and `lib/commands.js` (`limit`, `limits`, `continue`).
- `lib/decide.js` stops reading thresholds from config. It decides from a **view**: the lines that apply to one session.
- `usage-guard.js` builds the view on every call from four places: `config.json`, the project file, the session's entry in `state.json`, and the launch environment.

**Tech Stack:** Node ≥ 20, built-ins only, CommonJS, `node:test`. No dependencies.

**Spec:** `docs/superpowers/specs/2026-12-03-flexible-limits-design.md` (approved 2026-12-03). Read it before any task. Section numbers below ("spec §4") point into it.

## Global Constraints

- Node ≥ 20, no dependencies, CommonJS, `node:test`.
- The endpoint stays pinned to `https://api.anthropic.com/api/oauth/usage`. The token is never printed, logged, stored or refreshed.
- These names stay: `USAGE_GUARD_OFF`, `USAGE_GUARD_DIR`, `USAGE_GUARD_TZ`, `USAGE_GUARD_CREDENTIALS`, `USAGE_GUARD_SESSION_5H`, `USAGE_GUARD_SESSION_WEEK`. The one new name is `USAGE_GUARD_LIMIT`. Every message starts with `Usage guard:`.
- The plugin name stays `credit-guard`. Slash commands are `/credit-guard:<name>`.
- Internal window keys stay `five_hour` and `seven_day`. A model meter's key is its lower-case name, for example `fable`. User-facing meter words are `5h`, `week`, `<model>`, `credits`.
- Minimum Claude Code version for 0.3.0: **2.1.251**, the release that added `PreModelSwitch` and `PostModelSwitch` (from Claude Code's changelog).
- Existing tests pass unchanged, except a test whose expectation the spec changes on purpose. Name each such test in the commit message.
- `test/privacy.test.js` must pass: no author paths, real usage figures or work identity anywhere in the repo, `docs/` included. Use the made-up fixture values.
- **Commits.** Nothing is committed or pushed unless the author has said so. If they have, commit on branch `feat/flexible-limits`, never on `main`, and never push. Each task's last step is written for that case; skip it otherwise.
- Live `claude` runs spend the author's usage. Ask before each batch of them (Tasks 1 and 12).
- Every task ends with `node --test` fully green.

## Review Focus

1. **A project file that is broken or hostile:** invalid JSON, `limits` that is not an object, or values out of range (`"5h": {"ask": 500}`, a string, a negative number). The guard ignores the bad parts, warns once naming the file, and keeps working. Test in Task 6.
2. **A typed command with untidy input:** `5H`, `80%`, `$35`, extra spaces, an unknown flag, a missing number. Each gets a one-line reason with an example, and never reaches Claude as a prompt. Tests in Tasks 8 and 9.
3. **Model names in forms other than one word:** `Fable 5.2`, `Claude Fable`, a null id, or two limits that reduce to the same key. The key is the first word that isn't `claude`, and the higher percentage wins. Test in Task 2.
4. **A limit set below current usage** (`limit 5h 50` at 70%). The command itself succeeds and says the next prompt will stop and ask; `continue` then works at once. Tests in Tasks 8 and 9.
5. **Reset-time jitter against a pass.** The status line reports whole seconds and the endpoint microseconds. A difference under 5 minutes must not end a continue early, and a new window must end it. Test in Task 5.

---

### Task 1: Check first

The spec's "Check first" table lists facts the docs don't confirm. Three are already answered from this machine without spending usage (rows C4 to C6). This task answers the rest and records them in the table below, which later tasks read.

**Files:**
- Modify: this plan (fill in the table)
- Scratch only, never in the repo: a probe script and a temporary settings file

| # | Check | Result |
|---|---|---|
| C1 | Which hook event carries a typed `/credit-guard:…` line, and in which input field? | _to fill: `UserPromptSubmit` field `prompt` / `UserPromptExpansion` field … / neither_ |
| C2 | How does a blocked prompt's reason read on screen: as a plain reply, or as an error? | _to fill: `block` / `context`_ |
| C3 | Where is the model in `SessionStart` and `PostModelSwitch` input? | _to fill: field paths and value shape_ |
| C4 | Do transcript entries name the model? | **Yes** (checked 2026-12-03, Claude Code 2.1.335): entries with `type: "assistant"` carry `message.model`, for example `claude-fable-5-2`. Subagent entries have `isSidechain: true`. |
| C5 | Does the status line input carry the project folder? | **Yes**: `workspace.project_dir`, next to `workspace.current_dir`. |
| C6 | Does this Claude Code know the two new events? | **Yes**: both are in 2.1.335, and the changelog adds them in 2.1.251. Whether `claude plugin validate .` accepts them in `hooks.json` is checked in Task 9. |

- [ ] **Step 1: Ask the author** for an OK to run the probe. Say what it costs: one `claude -p` run whose prompt is blocked before it is sent, and one minute of their time in an interactive session.
- [ ] **Step 2: Write the probe** in the scratchpad folder.
  - `probe.js` appends its stdin (one JSON line) to `probe.log`. For `UserPromptSubmit` it prints `{"decision":"block","reason":"probe: blocked, nothing was sent"}`.
  - `probe-settings.json` wires `probe.js` to `UserPromptSubmit`, `UserPromptExpansion`, `SessionStart` and `PostModelSwitch`.
- [ ] **Step 3: Run** `claude -p "/credit-guard:status" --settings <probe-settings.json>`.
  - Expected: the run ends with the probe's reason, and `probe.log` has a `SessionStart` entry and at least one entry holding the typed line. Fill in C1 and the `SessionStart` half of C3.
- [ ] **Step 4: Ask the author** to start `claude --settings <probe-settings.json>`, type `/credit-guard:status`, switch model once with `/model`, switch back, and exit. Ask them how the blocked line read: as a normal message or as an error. Fill in C2 and the `PostModelSwitch` half of C3 from `probe.log`.
- [ ] **Step 5: Delete** the probe files and the log. They hold session data.
- [ ] **Step 6: If C1 is "neither", stop and tell the author** before Task 9: `continue` will then work from a terminal only (spec, "Check first").

---

### Task 2: Meters and sources

**Files:**
- Create: `lib/meters.js`, `test/meters.test.js`, `test/fixtures/endpoint-limits-sample.json`
- Modify: `lib/sources.js`, `lib/decide.js` (`applyReading`, `effectiveWindow`), `lib/state.js` (`defaultState`)
- Test: `test/sources.test.js`, `test/decide.test.js`

**Interfaces:**
- Produces, from `lib/meters.js`:
  - `normalizeMeter(word: string) → '5h' | 'week' | 'credits' | <model key> | null`. Aliases, any case: `5h`, `5-hour`, `five_hour` → `5h`; `week`, `weekly`, `wk`, `7d`, `seven_day` → `week`; `credits`, `credit` → `credits`. Anything else matching `/^[a-z][a-z0-9-]{0,30}$/i` is a model key in lower case.
  - `windowKey(meter) → 'five_hour' | 'seven_day' | <model key>` and its inverse `meterOf(windowKey)`.
  - `label(windowKey) → string`: `5-hour`, `weekly`, or `<Name> weekly` (`Fable weekly`).
  - `modelKey(displayName) → string | null`: the first word that is not `claude`, lower case.
  - `modelMatches(key, model: {id?: string, name?: string}) → boolean`: the key appears as a whole word in the id or the name, ignoring case.
  - `winOf(reading, windowKey) → {pct, resetsAt} | null`: `reading[key]` for the two base keys, else `reading.models[key]`.
- Produces, from `lib/sources.js`:
  - `parseEndpoint(body, nowMs) → { at, five_hour, seven_day, models: { [key]: {pct, resetsAt, name} }, credits, creditsOn: true | false | null }`.
  - `parseStatuslineMeta(input) → { sessionId: string | null, model: {id, name} | null, projectDir: string | null }`.
- Produces, from `lib/decide.js`: `effectiveWindow(state, windowKey, cfg, nowMs)` accepts model keys; `applyReading` keeps `state.lastKnown[key]` for model keys and sets `state.creditsOn` when the reading's `creditsOn` is not null.
- Produces, from `lib/state.js`: `defaultState()` gains `creditsOn: null` and `noted: false`.

- [ ] **Step 1: Write the fixture** `test/fixtures/endpoint-limits-sample.json`: the JSON sample in the spec's "Facts" section, unchanged.
- [ ] **Step 2: Write the failing tests.**

```js
// test/meters.test.js
test('meter words', () => {
  for (const w of ['5h', '5H', '5-hour', 'five_hour']) assert.equal(normalizeMeter(w), '5h');
  for (const w of ['week', 'Weekly', 'wk', '7d']) assert.equal(normalizeMeter(w), 'week');
  assert.equal(normalizeMeter('FABLE'), 'fable');
  assert.equal(normalizeMeter('credit'), 'credits');
  for (const w of ['', '80', '--hard', 'a b', '$5']) assert.equal(normalizeMeter(w), null);
});
test('window keys and labels', () => {
  assert.equal(windowKey('5h'), 'five_hour');
  assert.equal(meterOf('seven_day'), 'week');
  assert.equal(windowKey('fable'), 'fable');
  assert.deepEqual(['five_hour', 'seven_day', 'fable'].map(label), ['5-hour', 'weekly', 'Fable weekly']);
});
test('model keys from display names (Review Focus 3)', () => {
  assert.equal(modelKey('Fable'), 'fable');
  assert.equal(modelKey('Fable 5.2'), 'fable');
  assert.equal(modelKey('Claude Fable'), 'fable');
  assert.equal(modelKey(''), null);
  assert.equal(modelKey(null), null);
});
test('modelMatches is by whole word', () => {
  assert.equal(modelMatches('fable', { id: 'claude-fable-5-2' }), true);
  assert.equal(modelMatches('fable', { id: null, name: 'Fable 5.2' }), true);
  assert.equal(modelMatches('fable', { id: 'claude-sonnet-5-5' }), false);
  assert.equal(modelMatches('son', { id: 'claude-sonnet-5-5' }), false);
});
```

```js
// test/sources.test.js (limits = the new fixture, old = endpoint-sample.json)
test('limits list: three meters, credits off', () => {
  const r = parseEndpoint(limits(), NOW);
  assert.deepEqual(r.five_hour, { pct: 12.3, resetsAt: Date.parse('2026-12-03T07:00:00Z') });
  assert.equal(r.seven_day.pct, 33.7);
  assert.deepEqual(r.models.fable, { pct: 20.4, resetsAt: Date.parse('2026-12-07T09:00:00Z'), name: 'Fable' });
  assert.equal(r.credits, null);
  assert.equal(r.creditsOn, false);
});
test('the limits list wins over the old keys', () => {
  const b = limits(); b.five_hour.utilization_precise = 99;
  assert.equal(parseEndpoint(b, NOW).five_hour.pct, 12.3);
});
test('old keys are used when the limits list is missing or unusable', () => {
  for (const bad of [undefined, null, 'x', [{ kind: 'session' }]]) {
    const b = limits(); b.limits = bad;
    assert.equal(parseEndpoint(b, NOW).five_hour.pct, 12.3);
  }
});
test('the 0.2.0 fixture: no models, credits on', () => {
  const r = parseEndpoint(old(), NOW);
  assert.deepEqual(r.models, {});
  assert.equal(r.creditsOn, true);
});
test('seven_day_sonnet fills the sonnet meter when the list has none', () => {
  const b = limits(); b.seven_day_sonnet = { utilization: 40, resets_at: '2026-12-07T09:00:00+00:00' };
  assert.equal(parseEndpoint(b, NOW).models.sonnet.pct, 40);
});
test('two limits with the same model key: the higher percent is kept (Review Focus 3)', () => {
  const b = limits();
  b.limits.push({ ...b.limits[2], percent_precise: 61, scope: { model: { id: null, display_name: 'Fable 5.2' } } });
  assert.equal(parseEndpoint(b, NOW).models.fable.pct, 61);
});
test('a percent over 100 is clamped; an entry without a number is skipped', () => {
  const b = limits(); b.limits[2].percent_precise = 140; b.limits[1].percent_precise = 'x'; b.limits[1].percent = null;
  const r = parseEndpoint(b, NOW);
  assert.equal(r.models.fable.pct, 100);
  assert.equal(r.seven_day.pct, 33.7); // falls back to the old key
});
test('status line meta', () => {
  const m = parseStatuslineMeta({ session_id: 's1', model: { id: 'claude-fable-5-2', display_name: 'Fable 5.2' }, workspace: { project_dir: '/p', current_dir: '/p/sub' } });
  assert.deepEqual(m, { sessionId: 's1', model: { id: 'claude-fable-5-2', name: 'Fable 5.2' }, projectDir: '/p' });
  assert.deepEqual(parseStatuslineMeta({}), { sessionId: null, model: null, projectDir: null });
});
```

```js
// test/decide.test.js
test('a model meter is read like a window', () => {
  const s = applyReading(defaultState(), parseEndpoint(limits(), NOW), 'endpoint');
  assert.equal(effectiveWindow(s, 'fable', cfg, NOW).pct, 20.4);
  assert.equal(s.lastKnown.fable.pct, 20.4);
  assert.equal(s.creditsOn, false);
});
test('creditsOn is remembered through a reading that does not say', () => {
  let s = applyReading(defaultState(), parseEndpoint(limits(), NOW), 'endpoint');
  const b = limits(); delete b.extra_usage;
  s = applyReading(s, parseEndpoint(b, NOW + 1000), 'endpoint');
  assert.equal(s.creditsOn, false);
});
```

- [ ] **Step 3: Run** `node --test test/meters.test.js test/sources.test.js test/decide.test.js`. Expected: the new tests fail (`lib/meters` not found, `models` undefined).
- [ ] **Step 4: Implement** `lib/meters.js` and the changes to `parseEndpoint`, `applyReading`, `effectiveWindow` and `defaultState`.
  - `parseEndpoint` reads `body.limits` first: `kind: 'session'` is `five_hour`, `weekly_all` is `seven_day`, and `weekly_scoped` with a `scope.model.display_name` is a model meter. It uses `percent_precise`, else `percent`, through the existing `pctOf`. Any meter the list doesn't give falls back to the old key for that meter.
  - `creditsOn` is `true` or `false` only when `extra_usage.is_enabled` is that boolean; otherwise `null`.
  - `readState` must keep `lastKnown` entries for model keys (it already spreads the stored object).
- [ ] **Step 5: Run** `node --test`. Expected: all pass.
- [ ] **Step 6: Commit** `feat: read per-model weekly limits and credit state`.

---

### Task 3: The limits model

**Files:**
- Create: `lib/limits.js`, `test/limits.test.js`
- Modify: `lib/config.js`
- Test: `test/limits.test.js`, `test/state.test.js` or a new `test/config.test.js` for `loadConfig` and `saveGlobalLimits`

**Interfaces:**
- Consumes: `normalizeMeter`, `windowKey` from Task 2.
- Produces, from `lib/limits.js` (pure):
  - Type `Limits = { [meter]: { ask?: number, hard?: number | 'off', budget?: number } }`, keyed by user-facing meter word.
  - Type `Line = { key: <window key>, kind: 'ask' | 'hard', value: number, scope: 'default' | 'global' | 'project' | 'session' | 'launch' }`.
  - `normalizeLimits(raw, scope: 'global' | 'project' | 'session') → { limits: Limits, problems: string[] }`. It drops what is invalid and says why. Rules: `ask` and a numeric `hard` are above 0 and at most 100. `hard: 'off'` is kept only in `global`. `credits` is kept only in `global`, with `hard` a number ≥ 0 or `'off'`. `budget` is kept only in `session`, only for `5h` and `week`, above 0 and at most 100. A `raw` of `null` or `undefined` is no limits and no problem; any other value that is not a plain object is one problem.
  - `parseLimitWords(words: string[]) → { meter, slot: 'ask' | 'hard' | 'budget', value: number | 'off' } | { error: string }`. Words are `<meter> <value> [--hard]`. A value is `80`, `80%`, `+25` (budget), `$35` or `35` (credits), or `off`. `+N` with `--hard`, `+N` on a model meter or on credits, and credits with `%` are errors. An `error` is a complete one-line message: it starts with `Usage guard:`, gives the reason, and ends with `Example: limit 5h 80`.
  - `legacyLimits` and `globalLimits` must accept a hand-built `cfg` with no `explicit` set and no `limits` key, as the 0.2.0 tests build them.
  - `setLine(limits: Limits, meter, slot, value: number | 'off', opts?: { storeOff?: boolean }) → Limits`. `'off'` deletes the slot, or stores `'off'` when `storeOff` is true.
  - `legacyLimits(cfg) → Limits`: `threshold_five_hour` and `threshold_seven_day` (only when in `cfg.explicit`) become `hard` lines; `credit_cap_usd` becomes `credits.hard`.
  - `globalLimits(cfg) → Limits`: `cfg.limits` when present, else `legacyLimits(cfg)`.
  - `creditMode(cfg) → 'off' | 'tripwire' | 'budget'`: from `globalLimits(cfg).credits.hard`: `'off'`, unset or 0, a number above 0.
  - `linesFor({ global, project, session, launch, creditsOn, creditMode }) → Line[]`. All four `Limits` are optional. It adds a `default` hard line at 95 for `five_hour` and for `seven_day` when `creditsOn !== false`, `creditMode === 'tripwire'` and `global` has no `hard` entry for that meter. It never returns credits or budgets.
  - `budgetsFor({ session, launch }) → { five_hour: number | null, seven_day: number | null }`: the lower of the two.
  - `parseLaunch(env) → { limits: Limits, invalid: [{ name, value }] }`. `USAGE_GUARD_LIMIT` is a comma-separated list of `parseLimitWords` entries. `USAGE_GUARD_SESSION_5H=25` means `5h +25`, and `_WEEK` likewise. Two budgets for one meter keep the lower.
- Produces, from `lib/config.js`:
  - `DEFAULTS.unconfirmed_margin = 10`.
  - `loadConfig(dir)` adds `cfg.limits` (the file's `limits` after `normalizeLimits`, with `legacyLimits` filling slots it doesn't set), `cfg.limitProblems: string[]`, and sets `cfg.credit_cap_usd` to the credit budget in dollars or `null`, so `capMode(cfg)` keeps working. An explicit `near_limit_fail_closed` sets `unconfirmed_margin` to `95 − value`, not below 0.
  - `saveGlobalLimits(dir, mutate: (Limits) → Limits) → Limits`. It reads `config.json`, folds the three legacy keys into `limits`, applies `mutate`, deletes `threshold_five_hour`, `threshold_seven_day` and `credit_cap_usd`, turns `near_limit_fail_closed` into `unconfirmed_margin`, keeps every other key, and writes through a temp file and a rename.

- [ ] **Step 1: Write the failing tests.**

```js
// test/limits.test.js
test('parseLimitWords', () => {
  assert.deepEqual(parseLimitWords(['5h', '80']), { meter: '5h', slot: 'ask', value: 80 });
  assert.deepEqual(parseLimitWords(['5H', '80%', '--hard']), { meter: '5h', slot: 'hard', value: 80 });
  assert.deepEqual(parseLimitWords(['week', '+10']), { meter: 'week', slot: 'budget', value: 10 });
  assert.deepEqual(parseLimitWords(['credits', '$35']), { meter: 'credits', slot: 'hard', value: 35 });
  assert.deepEqual(parseLimitWords(['fable', 'off']), { meter: 'fable', slot: 'ask', value: 'off' });
  for (const bad of [[], ['5h'], ['5h', 'abc'], ['5h', '0'], ['5h', '101'], ['5h', '+25', '--hard'],
    ['fable', '+5'], ['credits', '50%'], ['credits', '-1'], ['5h', '80', '--loud'], ['80', '5h']]) {
    assert.equal(typeof parseLimitWords(bad).error, 'string', bad.join(' '));
  }
});
test('normalizeLimits drops what is invalid and says why (Review Focus 1)', () => {
  const r = normalizeLimits({ '5h': { ask: 500, hard: 90 }, week: 'x', FABLE: { ask: 50 }, credits: { hard: 35 }, '': { ask: 1 } }, 'project');
  assert.deepEqual(r.limits, { '5h': { hard: 90 }, fable: { ask: 50 } });
  assert.equal(r.problems.length, 4); // 5h.ask, week, credits outside global, the empty key
  assert.deepEqual(normalizeLimits(null, 'global'), { limits: {}, problems: [] });
  assert.deepEqual(normalizeLimits([1], 'global').limits, {});
});
test('default lines exist only with credits on or unknown, and a tripwire', () => {
  const d = (creditsOn, creditMode, global = {}) => linesFor({ global, creditsOn, creditMode }).filter((l) => l.scope === 'default').map((l) => l.key);
  assert.deepEqual(d(true, 'tripwire'), ['five_hour', 'seven_day']);
  assert.deepEqual(d(null, 'tripwire'), ['five_hour', 'seven_day']);
  assert.deepEqual(d(false, 'tripwire'), []);
  assert.deepEqual(d(true, 'budget'), []);
  assert.deepEqual(d(true, 'off'), []);
  assert.deepEqual(d(true, 'tripwire', { '5h': { hard: 'off' } }), ['seven_day']);
  assert.deepEqual(d(true, 'tripwire', { '5h': { hard: 90 } }), ['seven_day']);
});
test('lines from every scope are all returned; none replaces another', () => {
  const lines = linesFor({ global: { '5h': { ask: 80 } }, project: { '5h': { ask: 90 }, fable: { ask: 50 } }, session: { '5h': { hard: 60 } }, launch: { week: { ask: 70 } }, creditsOn: false, creditMode: 'tripwire' });
  assert.deepEqual(lines.map((l) => `${l.key} ${l.kind} ${l.value} ${l.scope}`).sort(), [
    'fable ask 50 project', 'five_hour ask 80 global', 'five_hour ask 90 project', 'five_hour hard 60 session', 'seven_day ask 70 launch']);
});
test('parseLaunch: new variable, old variables, bad entries', () => {
  const r = parseLaunch({ USAGE_GUARD_LIMIT: '5h 80, fable 50 --hard, nope', USAGE_GUARD_SESSION_5H: '25', USAGE_GUARD_SESSION_WEEK: 'x' });
  assert.deepEqual(r.limits, { '5h': { ask: 80, budget: 25 }, fable: { hard: 50 } });
  assert.deepEqual(r.invalid.map((x) => x.name), ['USAGE_GUARD_LIMIT', 'USAGE_GUARD_SESSION_WEEK']);
  assert.deepEqual(parseLaunch({ USAGE_GUARD_LIMIT: '5h +30', USAGE_GUARD_SESSION_5H: '25' }).limits, { '5h': { budget: 25 } });
});
test('creditMode', () => {
  assert.equal(creditMode({ limits: {} }), 'tripwire');
  assert.equal(creditMode({ limits: { credits: { hard: 0 } } }), 'tripwire');
  assert.equal(creditMode({ limits: { credits: { hard: 35 } } }), 'budget');
  assert.equal(creditMode({ limits: { credits: { hard: 'off' } } }), 'off');
});
```

```js
// config tests: write a config.json into a temp dir, then
test('loadConfig reads a 0.2.0 file as lines', () => {
  // file: { "threshold_five_hour": 90, "credit_cap_usd": 35, "near_limit_fail_closed": 80 }
  assert.deepEqual(cfg.limits, { '5h': { hard: 90 }, credits: { hard: 35 } });
  assert.equal(cfg.credit_cap_usd, 35);
  assert.equal(cfg.unconfirmed_margin, 15);
});
test('loadConfig: the limits key wins over a legacy key for the same slot', () => {
  // file: { "threshold_five_hour": 90, "limits": { "5h": { "hard": 70, "ask": 50 } } }
  assert.deepEqual(cfg.limits['5h'], { hard: 70, ask: 50 });
});
test('loadConfig reports bad entries instead of failing', () => {
  // file: { "limits": { "5h": { "ask": 500 } } }
  assert.deepEqual(cfg.limits, {});
  assert.equal(cfg.limitProblems.length, 1);
});
test('saveGlobalLimits rewrites a 0.2.0 file once and keeps the other keys', () => {
  // file: { "threshold_five_hour": 90, "credit_cap_usd": 35, "endpoint_ttl_s": 30, "statusline_passthrough": "x" }
  saveGlobalLimits(dir, (l) => setLine(l, 'fable', 'ask', 50));
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), {
    endpoint_ttl_s: 30, statusline_passthrough: 'x',
    limits: { '5h': { hard: 90 }, credits: { hard: 35 }, fable: { ask: 50 } } });
});
```

- [ ] **Step 2: Run** the two test files. Expected: fail, `lib/limits` not found.
- [ ] **Step 3: Implement** `lib/limits.js` and the `lib/config.js` changes.
- [ ] **Step 4: Run** `node --test`. Expected: all pass.
- [ ] **Step 5: Commit** `feat: limits model, launch variables and config migration`.

---

### Task 4: Hard lines, defaults by plan and credit modes

`decide` stops reading thresholds from config and decides from a view. This task moves the existing hard-stop logic onto lines. Ask lines come in Task 5.

**Files:**
- Modify: `lib/decide.js`, `lib/format.js` (only where it calls `capMode`)
- Test: `test/decide.test.js`

**Interfaces:**
- Consumes: `linesFor`, `globalLimits`, `creditMode` (Task 3); `label` (Task 2).
- Produces, from `lib/decide.js`:
  - Type `View = { lines: Line[], budgets: { five_hour, seven_day }, passes: { [key]: Pass }, unknownModelLines: Line[] }`.
  - `defaultView(state, cfg) → View`: the global and default lines only, with empty budgets and passes.
  - `decide(state, cfg, nowMs, fmt, view = defaultView(state, cfg)) → { verdict: 'allow' | 'block', message?, warn?, stop?: 'credits' | 'hard' | 'ask', reached?: [{ key, value, resetsAt }] }`.
  - `needsRefresh(state, cfg, nowMs)` uses `defaultView`.
  - `WHERE = { global: 'set everywhere', project: 'set for this project', session: 'set for this session', launch: 'set at launch' }`.
- Rules:
  - For each window key that has a hard line, the threshold is the lowest hard line's value. The existing logic (stop, reset-pending, last-known, token errors) runs against it. The unconfirmed band is `threshold − cfg.unconfirmed_margin`.
  - A `default` line keeps today's message word for word. Any other hard line uses: `Usage guard: <label> limit at <pct>% (hard stop at <value>%, <where>). Resets <time>. Work stopped. To change it, use the limit command.` The `Resets` sentence is left out when the reset time is unknown.
  - `creditMode` `'off'` skips the tripwire and the budget. `'budget'` and `'tripwire'` behave as today.
  - `thresholdFor` is removed. `capMode` stays exported.

- [ ] **Step 1: Write the failing tests.**

```js
const on = (s) => ({ ...s, creditsOn: true });
const at = (five, seven) => withEndpoint(endpointReading({ five: { pct: five, resetsAt: NOW + 1e6 }, seven: { pct: seven, resetsAt: NOW + 1e6 } }));
const withLimits = (limits) => ({ ...cfg, limits });

test('credits off: no default stops', () => {
  assert.equal(decide({ ...at(96, 99), creditsOn: false }, cfg, NOW, fmt).verdict, 'allow');
});
test('credits unknown: default stops, as in 0.2.0', () => {
  assert.equal(decide(at(96, 10), cfg, NOW, fmt).verdict, 'block');
});
test('a hard line the user set stops with its own message', () => {
  const d = decide({ ...at(60.2, 10), creditsOn: false }, withLimits({ '5h': { hard: 60 } }), NOW, fmt);
  assert.equal(d.stop, 'hard');
  assert.equal(d.message, 'Usage guard: 5-hour limit at 60.2% (hard stop at 60%, set everywhere). Resets T. Work stopped. To change it, use the limit command.');
});
test('the unconfirmed band follows the line: 10 points below it', () => {
  // last known 5-hour 52% with a future reset, no fresh reading, lastError 'timeout', limits 5h hard 60
  assert.match(d.message, /can't confirm 5-hour usage \(last seen 52\.0%, unconfirmed stop at 50%\)/);
});
test('a default turned off stays off; the other default stays', () => {
  const c = withLimits({ '5h': { hard: 'off' } });
  assert.equal(decide(on(at(99, 10)), c, NOW, fmt).verdict, 'allow');
  assert.equal(decide(on(at(10, 96)), c, NOW, fmt).verdict, 'block');
});
test('credits off by the user: no tripwire, no default stops', () => {
  const s = on(at(99, 99)); s.tripwire = { baseline: 100, tripped: true, from: 100, to: 200 };
  assert.equal(decide(s, withLimits({ credits: { hard: 'off' } }), NOW, fmt).verdict, 'allow');
});
test('a hard line on a model meter', () => {
  const s = applyReading(defaultState(), parseEndpoint(limits(), NOW), 'endpoint'); // fable 20.4%
  const view = { ...defaultView(s, cfg), lines: [{ key: 'fable', kind: 'hard', value: 20, scope: 'project' }] };
  assert.match(decide(s, cfg, NOW, fmt, view).message, /^Usage guard: Fable weekly limit at 20\.4% \(hard stop at 20%, set for this project\)/);
});
test('the lowest hard line wins when two scopes set one', () => {
  const s = { ...at(72, 10), creditsOn: false };
  const view = { ...defaultView(s, cfg), lines: [
    { key: 'five_hour', kind: 'hard', value: 90, scope: 'global' }, { key: 'five_hour', kind: 'hard', value: 70, scope: 'project' }] };
  assert.match(decide(s, cfg, NOW, fmt, view).message, /hard stop at 70%, set for this project/);
});
```

- [ ] **Step 2: Run** `node --test test/decide.test.js`. Expected: the new tests fail.
- [ ] **Step 3: Implement** the view-based `decide`, `defaultView` and `needsRefresh`.
- [ ] **Step 4: Run** `node --test`. Expected: all pass. A 0.2.0 test that expects a 95% stop with credits explicitly disabled now changes on purpose (spec §7): update it and name it in the commit message.
- [ ] **Step 5: Commit** `feat: decide from lines; defaults follow the account's credit state`.

---

### Task 5: Ask lines and continue

**Files:**
- Modify: `lib/decide.js`, `lib/session.js`
- Test: `test/decide.test.js`, `test/session.test.js`

**Interfaces:**
- Consumes: `View`, `decide` (Task 4); `isNewWindow`, `RESET_TOLERANCE_MS` (existing, `lib/session.js`).
- Produces:
  - Type `Pass = { upTo: number | null, budget: boolean, resetsAt: number | null }`, stored at `state.sessions[id].passes[key]`.
  - `decide` gains ask stops. After the credit and hard checks, it collects every ask line that is reached and not passed. If there are any: `{ verdict: 'block', stop: 'ask', reached: [{ key, value, resetsAt }], message }`. The message is for the lowest reached line of the first key: `Usage guard: <label> limit at <pct>% (your limit: <value>%, <where>). Resets <time>. Work stopped.` The caller adds how to continue (Task 9).
  - An ask line is **reached** when the window is known, its percent is at or above the value, and its reset time is unknown or in the future. An unknown window never causes an ask stop. A window that has an ask line and can't be read joins the existing "usage data unavailable" warning, without the near-limit stop that hard lines have.
  - An ask line is **passed** when `view.passes[key]` exists, `value <= pass.upTo`, and the window has not reset since (`!isNewWindow(pass, window)`).
  - `session.recordStop(state, id, { reached, budgets: [{ key, resetsAt }] }, nowMs) → state`: sets `sessions[id].stopped = { reached, budgets, at }` and `lastSeenAt`.
  - `session.applyContinue(state, id, nowMs) → { state, passed: [{ key, value, budget }] }`: turns `stopped` into one pass per key and clears `stopped`. `upTo` is the highest reached value for the key, or `null`; `budget` is true when the key is in `budgets`; `resetsAt` is the one recorded. With no `stopped`, `passed` is empty and the state is unchanged.
  - `session.sessionVerdict(...)` skips a budget whose pass has `budget: true` for the current window, and returns `stop: 'ask'` with `budgets: [{ key, resetsAt }]` when it blocks.
  - `session.passesOf(state, id) → { [key]: Pass }`.

- [ ] **Step 1: Write the failing tests.**

```js
// test/decide.test.js
const ask = (key, value, scope = 'global') => ({ key, kind: 'ask', value, scope });
const viewOf = (s, lines, passes = {}) => ({ ...defaultView(s, cfg), lines, passes });
const off = (s) => ({ ...s, creditsOn: false });

test('an ask line stops with stop: ask and lists what was reached', () => {
  const s = off(at(80.4, 10));
  const d = decide(s, cfg, NOW, fmt, viewOf(s, [ask('five_hour', 80, 'project'), ask('five_hour', 90)]));
  assert.equal(d.stop, 'ask');
  assert.deepEqual(d.reached, [{ key: 'five_hour', value: 80, resetsAt: NOW + 1e6 }]);
  assert.equal(d.message, 'Usage guard: 5-hour limit at 80.4% (your limit: 80%, set for this project). Resets T. Work stopped.');
});
test('a passed line is skipped; a higher one still stops', () => {
  const pass = { five_hour: { upTo: 80, budget: false, resetsAt: NOW + 1e6 } };
  let s = off(at(85, 10));
  assert.equal(decide(s, cfg, NOW, fmt, viewOf(s, [ask('five_hour', 80), ask('five_hour', 90)], pass)).verdict, 'allow');
  s = off(at(91, 10));
  assert.deepEqual(decide(s, cfg, NOW, fmt, viewOf(s, [ask('five_hour', 80), ask('five_hour', 90)], pass)).reached.map((r) => r.value), [90]);
});
test('a hard line is never passed', () => {
  const s = off(at(85, 10));
  const view = viewOf(s, [{ key: 'five_hour', kind: 'hard', value: 80, scope: 'global' }], { five_hour: { upTo: 100, budget: false, resetsAt: NOW + 1e6 } });
  assert.equal(decide(s, cfg, NOW, fmt, view).stop, 'hard');
});
test('a pass survives reset-time jitter and ends with a new window (Review Focus 5)', () => {
  const pass = { five_hour: { upTo: 80, budget: false, resetsAt: NOW + 1e6 } };
  const jitter = off(withEndpoint(endpointReading({ five: { pct: 85, resetsAt: NOW + 1e6 + 200000 }, seven: { pct: 10, resetsAt: NOW + 9e8 } })));
  assert.equal(decide(jitter, cfg, NOW, fmt, viewOf(jitter, [ask('five_hour', 80)], pass)).verdict, 'allow');
  const next = off(withEndpoint(endpointReading({ five: { pct: 85, resetsAt: NOW + 1e6 + 18000e3 }, seven: { pct: 10, resetsAt: NOW + 9e8 } })));
  assert.equal(decide(next, cfg, NOW, fmt, viewOf(next, [ask('five_hour', 80)], pass)).stop, 'ask');
});
test('an ask line never stops on missing data', () => {
  const s = off(defaultState()); s.lastError = 'timeout'; s.lastKnown.five_hour = { pct: 99, resetsAt: NOW + 1e6, at: NOW - 9e6 };
  const d = decide(s, cfg, NOW, fmt, viewOf(s, [ask('five_hour', 80)]));
  assert.equal(d.verdict, 'allow');
  assert.match(d.warn, /usage data unavailable/);
});
test('ask lines on two meters are both listed', () => {
  const s = off(applyReading(defaultState(), parseEndpoint(limits(), NOW), 'endpoint')); // 5h 12.3, fable 20.4
  const d = decide(s, cfg, NOW, fmt, viewOf(s, [ask('five_hour', 10), ask('fable', 20)]));
  assert.deepEqual(d.reached.map((r) => r.key).sort(), ['fable', 'five_hour']);
});
```

```js
// test/session.test.js
test('recordStop then applyContinue turns the stop into passes', () => {
  let s = recordStop(defaultState(), 's1', { reached: [{ key: 'five_hour', value: 80, resetsAt: 5 }, { key: 'five_hour', value: 85, resetsAt: 5 }], budgets: [{ key: 'seven_day', resetsAt: 9 }] }, NOW);
  const r = applyContinue(s, 's1', NOW);
  assert.deepEqual(r.state.sessions.s1.passes, {
    five_hour: { upTo: 85, budget: false, resetsAt: 5 },
    seven_day: { upTo: null, budget: true, resetsAt: 9 } });
  assert.equal(r.state.sessions.s1.stopped, undefined);
  assert.equal(r.passed.length, 2);
});
test('applyContinue with nothing stopped changes nothing', () => {
  const s = defaultState();
  assert.deepEqual(applyContinue(s, 's1', NOW), { state: s, passed: [] });
});
test('a continue covers only its own session', () => {
  let s = recordStop(defaultState(), 's1', { reached: [{ key: 'five_hour', value: 80, resetsAt: 5 }], budgets: [] }, NOW);
  s = applyContinue(s, 's1', NOW).state;
  assert.deepEqual(passesOf(s, 's2'), {});
});
test('a passed budget does not stop until the window resets', () => {
  // session s1 with a 5-hour budget of 25, base 40, now at 66: sessionVerdict blocks with budgets [{ key: 'five_hour', resetsAt }].
  // After recordStop + applyContinue, sessionVerdict allows. With a reading in a new window, at base + 25, it blocks again.
});
```

- [ ] **Step 2: Run** `node --test test/decide.test.js test/session.test.js`. Expected: the new tests fail.
- [ ] **Step 3: Implement** the ask stop in `decide`, and `recordStop`, `applyContinue`, `passesOf` and the budget pass in `lib/session.js`. The same `isNewWindow` test that ends an ask pass ends a budget pass.
- [ ] **Step 4: Run** `node --test`. Expected: all pass.
- [ ] **Step 5: Commit** `feat: ask lines and continue`.

---

### Task 6: Scopes: project file, session lines and the view

**Files:**
- Create: `lib/project.js`, `test/project.test.js`
- Modify: `lib/limits.js` (`buildView`), `lib/session.js` (`setSessionLine`, `sessionLimits`)
- Test: `test/project.test.js`, `test/limits.test.js`, `test/session.test.js`

**Interfaces:**
- Consumes: `normalizeLimits`, `linesFor`, `budgetsFor`, `setLine`, `globalLimits`, `creditMode` (Task 3); `modelMatches` (Task 2); `passesOf` (Task 5).
- Produces, from `lib/project.js`:
  - `PROJECT_FILE = '.claude/credit-guard.json'`.
  - `projectDirFor({ env, ev, input, cwd }) → string | null`: `env.CLAUDE_PROJECT_DIR`, else `ev.cwd`, else `input.workspace.project_dir`, else `input.workspace.current_dir`, else `cwd`, else `null`.
  - `readProjectLimits(dir) → { file, limits: Limits, problems: string[] }`. A missing file or a null `dir` gives empty limits and no problems. Invalid JSON gives empty limits and one problem. It never throws.
  - `writeProjectLimits(dir, mutate: (Limits) → Limits) → Limits`: creates `.claude/` when needed, keeps other keys in the file, writes through a temp file and a rename.
- Produces, from `lib/session.js`:
  - `setSessionLine(state, id, meter, slot, value, nowMs) → state`: edits `sessions[id].limits` with `setLine` and sets `lastSeenAt`.
  - `sessionLimits(state, id) → Limits`.
- Produces, from `lib/limits.js`:
  - `buildView({ state, cfg, sessionId, project: Limits, launch: Limits, model: {id, name} | null }) → View`.
    - `lines` come from `linesFor` with `global = globalLimits(cfg)`, `session = sessionLimits(state, sessionId)`, `creditsOn = state.creditsOn`.
    - A line on a model meter is kept only when `model` is known and `modelMatches(line.key, model)`. With `model` null, the line moves to `unknownModelLines`. With another model, it is dropped.
    - `budgets = budgetsFor(...)`, `passes = passesOf(state, sessionId)`.
  - `lib/limits.js` may require `lib/session.js` for the two session readers; keep the require inside the function if a cycle appears.

- [ ] **Step 1: Write the failing tests.**

```js
// test/project.test.js (dir = a fresh temp folder)
test('a missing file means no limits and no problems', () => {
  assert.deepEqual(readProjectLimits(dir), { file: path.join(dir, '.claude', 'credit-guard.json'), limits: {}, problems: [] });
  assert.deepEqual(readProjectLimits(null).limits, {});
});
test('broken or hostile files never throw (Review Focus 1)', () => {
  for (const text of ['{', '[]', '"x"', '{"limits": 5}', '{"limits": {"5h": {"ask": 500}, "week": {"hard": "off"}, "credits": {"hard": 5}}}']) {
    write(text);
    const r = readProjectLimits(dir);
    assert.deepEqual(r.limits, {}, text);
    assert.ok(r.problems.length >= 1, text);
  }
});
test('writeProjectLimits creates the folder and keeps other keys', () => {
  write('{"note": "keep me"}');
  writeProjectLimits(dir, (l) => setLine(l, 'fable', 'ask', 50));
  assert.deepEqual(JSON.parse(read()), { note: 'keep me', limits: { fable: { ask: 50 } } });
});
test('projectDirFor order', () => {
  assert.equal(projectDirFor({ env: { CLAUDE_PROJECT_DIR: '/a' }, ev: { cwd: '/b' } }), '/a');
  assert.equal(projectDirFor({ env: {}, ev: { cwd: '/b' } }), '/b');
  assert.equal(projectDirFor({ env: {}, input: { workspace: { project_dir: '/c', current_dir: '/d' } } }), '/c');
  assert.equal(projectDirFor({ env: {}, cwd: '/e' }), '/e');
  assert.equal(projectDirFor({ env: {} }), null);
});
```

```js
// test/limits.test.js
test('buildView: a looser project line does not lift a global one', () => {
  const state = { ...defaultState(), creditsOn: false };
  const v = buildView({ state, cfg: { ...cfg, limits: { '5h': { ask: 80 } } }, sessionId: 's1', project: { '5h': { ask: 95 } }, launch: {}, model: null });
  assert.deepEqual(v.lines.map((l) => l.value).sort(), [80, 95]);
});
test('buildView: model lines follow the session model', () => {
  const base = { state: { ...defaultState(), creditsOn: false }, cfg: { ...cfg, limits: { fable: { ask: 50 } } }, sessionId: 's1', project: {}, launch: {} };
  assert.equal(buildView({ ...base, model: { id: 'claude-fable-5-2' } }).lines.length, 1);
  const other = buildView({ ...base, model: { id: 'claude-sonnet-5-5' } });
  assert.equal(other.lines.length, 0);
  assert.equal(other.unknownModelLines.length, 0);
  const unknown = buildView({ ...base, model: null });
  assert.equal(unknown.lines.length, 0);
  assert.equal(unknown.unknownModelLines.length, 1);
});
test('buildView: session lines, launch lines, budgets and passes', () => {
  let state = setSessionLine({ ...defaultState(), creditsOn: false }, 's1', '5h', 'hard', 60, NOW);
  state = setSessionLine(state, 's1', 'week', 'budget', 30, NOW);
  const v = buildView({ state, cfg, sessionId: 's1', project: {}, launch: { week: { budget: 10 }, '5h': { ask: 50 } }, model: null });
  assert.deepEqual(v.lines.map((l) => `${l.kind} ${l.value} ${l.scope}`).sort(), ['ask 50 launch', 'hard 60 session']);
  assert.deepEqual(v.budgets, { five_hour: null, seven_day: 10 });
  assert.deepEqual(buildView({ state, cfg, sessionId: 's2', project: {}, launch: {}, model: null }).lines, []);
});
test('setSessionLine off removes only the command line', () => {
  let state = setSessionLine(defaultState(), 's1', '5h', 'ask', 60, NOW);
  state = setSessionLine(state, 's1', '5h', 'ask', 'off', NOW);
  assert.deepEqual(sessionLimits(state, 's1'), {});
});
```

- [ ] **Step 2: Run** the three test files. Expected: fail.
- [ ] **Step 3: Implement** `lib/project.js`, `buildView`, `setSessionLine` and `sessionLimits`.
- [ ] **Step 4: Run** `node --test`. Expected: all pass.
- [ ] **Step 5: Commit** `feat: project, session and launch scopes`.

---

### Task 7: The session's model

**Files:**
- Create: `lib/transcript.js`, `test/transcript.test.js`
- Modify: `lib/session.js`
- Test: `test/transcript.test.js`, `test/session.test.js`

**Interfaces:**
- Consumes: Task 1's results C3 and C4.
- Produces:
  - `transcript.lastModel(file, maxBytes = 65536) → string | null`. It reads at most the last `maxBytes` of the file and returns `message.model` of the last entry with `type: 'assistant'`, skipping entries with `isSidechain: true` and models that start with `<`. Any error returns `null`. It never throws.
  - `session.recordModel(state, id, model: {id, name}, nowMs) → state`: stores `sessions[id].model = { id, name, at }` and sets `lastSeenAt`. An older `nowMs` than the stored `at` changes nothing.
  - `session.modelOf(state, id) → {id, name} | null`.
  - `session.modelFromHook(ev) → {id, name} | null`: for `SessionStart` and `PostModelSwitch`, from the field paths in C3. It accepts a string or an object with `id` and `display_name`.

- [ ] **Step 1: Write the failing tests.**

```js
// test/transcript.test.js (lines = an array of objects written as JSONL to a temp file)
const a = (model, extra = {}) => ({ type: 'assistant', message: { model }, ...extra });
test('the last assistant entry names the model', () => {
  assert.equal(lastModel(file([a('claude-sonnet-5-5'), { type: 'user' }, a('claude-fable-5-2'), { type: 'system' }])), 'claude-fable-5-2');
});
test('subagent and synthetic entries are skipped', () => {
  assert.equal(lastModel(file([a('claude-fable-5-2'), a('claude-haiku-5-5', { isSidechain: true }), a('<synthetic>')])), 'claude-fable-5-2');
});
test('empty, missing, and broken files give null', () => {
  assert.equal(lastModel(file([])), null);
  assert.equal(lastModel(path.join(dir, 'nope.jsonl')), null);
  assert.equal(lastModel(raw('{"type":"assistant","message":{"mod')), null);
  assert.equal(lastModel(undefined), null);
});
test('only the tail is read: a cut first line is ignored', () => {
  const big = [a('claude-fable-5-2'), ...Array.from({ length: 400 }, () => ({ type: 'user', text: 'x'.repeat(500) })), a('claude-sonnet-5-5')];
  assert.equal(lastModel(file(big), 4096), 'claude-sonnet-5-5');
});
```

```js
// test/session.test.js
test('recordModel keeps the newest record', () => {
  let s = recordModel(defaultState(), 's1', { id: 'claude-fable-5-2', name: 'Fable 5.2' }, NOW);
  s = recordModel(s, 's1', { id: 'claude-sonnet-5-5', name: 'Sonnet 5.5' }, NOW - 1000);
  assert.deepEqual(modelOf(s, 's1'), { id: 'claude-fable-5-2', name: 'Fable 5.2' });
  assert.equal(modelOf(s, 's2'), null);
});
test('modelFromHook reads both events and tolerates a missing model', () => {
  // one assertion per event, using the field paths and shapes recorded in C3,
  // plus: assert.equal(modelFromHook({ hook_event_name: 'SessionStart' }), null);
});
```

- [ ] **Step 2: Run** the two test files. Expected: fail.
- [ ] **Step 3: Implement** `lib/transcript.js` and the three session functions.
- [ ] **Step 4: Run** `node --test`. Expected: all pass.
- [ ] **Step 5: Commit** `feat: track each session's model`.

---

### Task 8: Commands

**Files:**
- Create: `lib/commands.js`, `test/commands.test.js`
- Modify: `usage-guard.js` (three new modes, the usage line)
- Test: `test/commands.test.js`, `test/cli.test.js`

**Interfaces:**
- Consumes: everything from Tasks 2 to 7; `withLock`, `refreshIfNeeded` (existing, `usage-guard.js`); `ackCommand` (existing).
- Produces, from `lib/commands.js`:
  - `parseTyped(line: string) → { cmd: 'limit' | 'limits' | 'continue', words: string[] } | null`. It matches `/credit-guard:limit`, `/credit-guard:limits` and `/credit-guard:continue` at the start of the line, after trimming, followed by the end or white space.
  - `parseLimitCommand(words) → { meter, slot, value, scope: 'global' | 'project' | 'session', sessionId?: string } | { error }`. It takes `--project` and `--session [id]` out of the words and gives the rest to `parseLimitWords`. Both flags together, a `budget` outside `session`, and `credits` outside `global` are errors.
  - Type `Ctx = { cfg, p, env, now, fmt, state, sessionId: string | null, projectDir: string | null, model: {id, name} | null, lock: (mutate, waitMs) => state | null, where: 'hook' | 'terminal' }`.
  - `runLimit(ctx, parsed) → { text, exitCode }`, `runLimits(ctx) → { text, exitCode }`, `runContinue(ctx, { sessionId, all }) → { text, exitCode }`.
  - `continueCommand(env, sessionId) → string`: like `ackCommand`, ending in `continue <sessionId>`.
- Produces, from `usage-guard.js`: modes `limit <words…>`, `limits`, `continue <session-id> | --all`.
- Rules:
  - **`runLimit`** writes to the scope's store: `saveGlobalLimits`, `writeProjectLimits`, or `setSessionLine` through `ctx.lock`. `off` on a global `hard` slot of `5h` or `week` stores `'off'`. `--project` with no `projectDir`, and `--session` with no session id, are errors with a hint.
  - **A model meter the account doesn't report** is refused with the list of available meters, when a fresh endpoint reading exists. With no reading, the limit is set and the reply says it couldn't be checked.
  - **A line at or below current usage** is set, and the reply adds that the next prompt will stop and ask (or stop, for a hard line).
  - **Replies** start with `Usage guard:` and name the meter by its label, the value and the scope. An error reply gives the reason and one example.
  - **`runLimits`** prints one row per usage meter the account reports, with its percent, every line set for it here with where it comes from, and its reset time; then a credits row when `state.creditsOn !== false`. Model lines are listed whatever this session's model is. A launch line is shown as "set at launch", with a note that resuming without the variable removes it. Problems from the config and project files are listed at the end.
  - **`runContinue`** refuses when `ctx.where === 'terminal'` and `ctx.env.CLAUDECODE` is set. It applies `applyContinue` under the lock: for the given session, or with `all` for every session that has `stopped`. With nothing to pass it says so and exits 0. It takes an optional `ctx.decision` (the hook's live decision): when that is a hard or credit stop, the reply says this is a hard stop and continue doesn't apply.

- [ ] **Step 1: Write the failing tests.**

```js
// test/commands.test.js
// setup(): temp data dir with config.json, a temp project dir, state with a fresh endpoint reading
// from the limits fixture (5h 12.3, week 33.7, fable 20.4, credits off), and
// ctx = { ..., sessionId: 's1', projectDir, where: 'hook', lock: runs mutate on state and saves it }.
test('parseTyped', () => {
  assert.deepEqual(parseTyped('/credit-guard:limit 5h 80'), { cmd: 'limit', words: ['5h', '80'] });
  assert.deepEqual(parseTyped('  /credit-guard:limit   FABLE   50%  --project '), { cmd: 'limit', words: ['FABLE', '50%', '--project'] });
  assert.deepEqual(parseTyped('/credit-guard:limits'), { cmd: 'limits', words: [] });
  assert.deepEqual(parseTyped('/credit-guard:continue'), { cmd: 'continue', words: [] });
  for (const no of ['/credit-guard:limitless', '/credit-guard:status', 'please /credit-guard:limit 5h 80', '/other:limit 5h 80', '']) assert.equal(parseTyped(no), null);
});
test('parseLimitCommand scopes', () => {
  assert.equal(parseLimitCommand(['5h', '80']).scope, 'global');
  assert.equal(parseLimitCommand(['--project', 'fable', '50']).scope, 'project');
  assert.deepEqual(parseLimitCommand(['5h', '+25', '--session', 'abc']), { meter: '5h', slot: 'budget', value: 25, scope: 'session', sessionId: 'abc' });
  for (const bad of [['5h', '80', '--project', '--session'], ['5h', '+25'], ['credits', '35', '--project'], ['5h', '80', '--everywhere']]) {
    assert.equal(typeof parseLimitCommand(bad).error, 'string', bad.join(' '));
  }
});
test('limit writes each scope to its own store', () => {
  runLimit(ctx, parseLimitCommand(['5h', '80']));
  runLimit(ctx, parseLimitCommand(['fable', '50', '--project']));
  runLimit(ctx, parseLimitCommand(['week', '70', '--hard', '--session']));
  assert.deepEqual(readJson(dataDir, 'config.json').limits, { '5h': { ask: 80 } });
  assert.deepEqual(readJson(projectDir, '.claude', 'credit-guard.json').limits, { fable: { ask: 50 } });
  assert.deepEqual(readState().sessions.s1.limits, { week: { hard: 70 } });
});
test('limit replies name the meter, the number and the scope', () => {
  assert.match(runLimit(ctx, parseLimitCommand(['5h', '80'])).text, /^Usage guard: 5-hour limit set: ask at 80% \(everywhere\)\./);
  assert.match(runLimit(ctx, parseLimitCommand(['credits', '35'])).text, /^Usage guard: credit budget set to \$35\.00 a month\./);
  assert.match(runLimit(ctx, parseLimitCommand(['credits', 'off'])).text, /credit protection is off/);
});
test('a limit below current usage is set and says what happens next (Review Focus 4)', () => {
  const r = runLimit(ctx, parseLimitCommand(['5h', '10']));
  assert.equal(r.exitCode, 0);
  assert.match(r.text, /already at 12\.3%.*next prompt will stop and ask/);
  assert.equal(readJson(dataDir, 'config.json').limits['5h'].ask, 10);
});
test('untidy or wrong input gets one line with an example (Review Focus 2)', () => {
  for (const words of [['5h'], ['5h', 'abc'], ['5h', '80', '--loud'], ['80']]) {
    const p = parseLimitCommand(words);
    const text = p.error || runLimit(ctx, p).text;
    assert.match(text, /^Usage guard: .*Example: /, words.join(' '));
    assert.equal(text.includes('\n'), false);
  }
});
test('a model the account does not report is refused with the list', () => {
  const r = runLimit(ctx, parseLimitCommand(['opus', '50']));
  assert.equal(r.exitCode, 1);
  assert.match(r.text, /no "opus" limit\. Available: 5h, week, fable/);
});
test('turning a default off stores off; off elsewhere deletes', () => {
  runLimit(ctx, parseLimitCommand(['5h', 'off', '--hard']));
  assert.equal(readJson(dataDir, 'config.json').limits['5h'].hard, 'off');
  runLimit(ctx, parseLimitCommand(['5h', '80'])); runLimit(ctx, parseLimitCommand(['5h', 'off']));
  assert.equal(readJson(dataDir, 'config.json').limits['5h'].ask, undefined);
});
test('--project without a project folder, --session without an id', () => {
  assert.equal(runLimit({ ...ctx, projectDir: null }, parseLimitCommand(['5h', '80', '--project'])).exitCode, 1);
  assert.equal(runLimit({ ...ctx, sessionId: null }, parseLimitCommand(['5h', '80', '--session'])).exitCode, 1);
});
test('limits lists every meter with its lines and where they come from', () => {
  runLimit(ctx, parseLimitCommand(['5h', '80'])); runLimit(ctx, parseLimitCommand(['fable', '50', '--project']));
  const t = runLimits(reload(ctx)).text;
  assert.match(t, /5-hour\s+12%.*ask at 80% \(everywhere\)/);
  assert.match(t, /Fable\s+20%.*ask at 50% \(this project\)/);
  assert.equal(/credits/i.test(t), false); // credits are off on this account
});
test('limits shows file problems', () => {
  fs.writeFileSync(path.join(projectDir, '.claude', 'credit-guard.json'), '{');
  assert.match(runLimits(reload(ctx)).text, /credit-guard\.json/);
});
test('continue passes the recorded stop, once', () => {
  save(recordStop(readState(), 's1', { reached: [{ key: 'five_hour', value: 10, resetsAt: R }], budgets: [] }, NOW));
  assert.match(runContinue(reload(ctx), { sessionId: 's1' }).text, /^Usage guard: continuing past the 5-hour limit \(10%\) in this session until /);
  assert.match(runContinue(reload(ctx), { sessionId: 's1' }).text, /nothing to continue/);
});
test('continue from a terminal inside Claude Code is refused', () => {
  const r = runContinue({ ...ctx, where: 'terminal', env: { ...ctx.env, CLAUDECODE: '1' } }, { sessionId: 's1' });
  assert.equal(r.exitCode, 1);
});
test('continue --all covers every stopped session and no other', () => { /* s1 and s2 stopped, s3 not: passes for s1 and s2 only */ });
```

```js
// test/cli.test.js
test('limit, limits and continue run from the command line', async () => {
  const { env } = setup();
  let r = await main(['limit', '5h', '80'], { env, nowMs: NOW, fetchImpl: fakeFetch(fixture), platform: 'linux' });
  assert.equal(r.exitCode, 0);
  r = await main(['limits'], { env, nowMs: NOW, fetchImpl: fakeFetch(fixture), platform: 'linux' });
  assert.match(r.stdout, /ask at 80% \(everywhere\)/);
  r = await main(['continue'], { env, nowMs: NOW, platform: 'linux' });
  assert.equal(r.exitCode, 1); // needs a session id or --all
});
```

- [ ] **Step 2: Run** `node --test test/commands.test.js test/cli.test.js`. Expected: fail.
- [ ] **Step 3: Implement** `lib/commands.js` and the three modes in `usage-guard.js`. `limit` and `limits` refresh usage first, as `status` does. In a terminal `projectDir` is the current folder and `sessionId` comes from `--session <id>`.
- [ ] **Step 4: Run** `node --test`. Expected: all pass.
- [ ] **Step 5: Commit** `feat: limit, limits and continue commands`.

---

### Task 9: Hook and status line wiring

**Files:**
- Modify: `usage-guard.js` (`hookMode`, `statuslineMode`, `statusMode`), `lib/format.js` (`statusLineText`), `lib/settings.js` (`EVENTS`), `hooks/hooks.json`
- Test: `test/cli.test.js`, `test/plugin.test.js`, `test/settings.test.js`

**Interfaces:**
- Consumes: Tasks 2 to 8, and Task 1's results C1 to C3.
- Produces:
  - `EVENTS` gains `{ name: 'SessionStart', matcher: null }` and `{ name: 'PostModelSwitch', matcher: null }`. `hooks/hooks.json` gains the same two, in the existing exec form.
  - `statusLineText(state, cfg, nowMs, decision, session, view)`: `decision` is the object from `decide` (0.2.0 passed the verdict string; accept both).
- Rules for `hookMode`, in this order:
  1. **`SessionStart` and `PostModelSwitch`:** record the model with `recordModel` when `modelFromHook` gives one, and return nothing. These events never block.
  2. **A typed command** (the event and field from C1): when `parseTyped` matches, run it with `ctx.where = 'hook'` and reply. This happens before the `USAGE_GUARD_OFF` check and whether or not work is stopped. For `continue`, first run steps 4 and 5 so the stop is recorded from live data, then `runContinue` with that decision as `ctx.decision`. The reply shape follows C2: `block` returns `{ decision: 'block', reason: text, suppressOriginalPrompt: false }`; `context` returns the text as `additionalContext` and lets the line through. If C1 names `UserPromptExpansion`, add that event to `EVENTS`, `hooks/hooks.json` and `HOOK_EVENTS` too.
  3. `USAGE_GUARD_OFF=1` returns nothing, as today.
  4. **Build the view:** project limits from `readProjectLimits(projectDirFor({ env, ev }))`, launch limits from `parseLaunch(env)`, the model from `modelOf`. When `unknownModelLines` has a line whose meter is at or above its value, read `lastModel(ev.transcript_path)`, record it, and build the view again.
  5. **Decide.** Call `decide` with the view, then the budget check as today, with `view.budgets` in place of `parseSessionCaps(env)` for `updateSession`, `sessionVerdict` and the status line. On an ask stop, or a budget stop, call `recordStop` under the lock and add to the message: ` To use the rest in this session, type /credit-guard:continue (in a terminal: <continueCommand>).` In the manual install (no plugin variables) the sentence is ` To use the rest in this session, run <continueCommand> in a terminal.` For a model meter add ` Or switch model with /model.`
  6. **Warnings,** once per session, joined into the existing warning: invalid launch values; config and project file problems (naming the file); and, when `unknownModelLines` is still not empty after step 4 and one of them is at its value, `Usage guard: can't tell which model this session uses, so the <label> limit isn't applied here.`
  7. **The first-run note,** once per machine (`state.noted`): when `state.creditsOn === false` and the view has no lines and no budgets, return `systemMessage: 'Usage guard: installed, but no limits are set for this account. Run /credit-guard:setup to set one.'`
- Rules for the status line:
  - `statuslineMode` records the model from `parseStatuslineMeta` and builds the view the same way, with the project folder from the input.
  - Text: `5h 41%/80 · wk 52% · fable 27%/50 · credits $12.50/$35.00`. `/N` is the lowest line of that meter in the view that is not a `default` line and not passed. A model meter appears only when it has a line in the view. The credits part is left out when `state.creditsOn === false`. The session budget text stays.
  - Prefix: `⛔ STOPPED · ` for a hard or credit stop, `⏸ PAUSED · ` for an ask stop.
- Rules for `status`: the JSON gains `models` (each model meter's window), `creditsOn`, and `lines` (the default view's lines).
- **If C1 is "neither":** skip rule 2. The skills run the terminal commands (Task 10). The ask-stop message then gives only the terminal sentence, and no tool call is ever let through for `continue`.

- [ ] **Step 1: Write the failing tests** in `test/cli.test.js`. Use the limits fixture; `hookIn` gains optional fields.

```js
const typed = (line, session = 's1') => JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: session, prompt: line, cwd: projectDir });
// (use the event and field recorded in C1 if they differ)

test('a typed limit is answered by the hook and never sent', async () => {
  const r = await run('hook', { env, stdin: typed('/credit-guard:limit 5h 10'), fetchImpl: f });
  const out = JSON.parse(r.stdout);
  assert.equal(out.decision, 'block'); // or additionalContext, per C2
  assert.match(out.reason, /^Usage guard: 5-hour limit set: ask at 10% \(everywhere\)/);
});
test('an ask stop tells you how to continue, and continue lets this session through', async () => {
  await run('hook', { env, stdin: typed('/credit-guard:limit 5h 10'), fetchImpl: f });
  let r = await run('hook', { env, stdin: hookIn('PreToolUse', 's1'), fetchImpl: f });
  assert.match(JSON.parse(r.stdout).stopReason, /your limit: 10%, set everywhere\).*continue s1 in a terminal/);
  // the same call with CLAUDE_PLUGIN_ROOT and CLAUDE_PLUGIN_DATA set: the reason includes 'type /credit-guard:continue (in a terminal: '
  r = await run('hook', { env, stdin: typed('/credit-guard:continue'), fetchImpl: f });
  assert.match(JSON.parse(r.stdout).reason, /continuing past the 5-hour limit \(10%\)/);
  assert.equal((await run('hook', { env, stdin: hookIn('PreToolUse', 's1'), fetchImpl: f })).stdout, '');
  assert.notEqual((await run('hook', { env, stdin: hookIn('PreToolUse', 's2'), fetchImpl: f })).stdout, ''); // another session stays stopped
});
test('typed commands work while a hard stop is in force (Review Focus 2 and 4)', async () => {
  await run('hook', { env, stdin: typed('/credit-guard:limit 5h 10 --hard'), fetchImpl: f });
  let r = await run('hook', { env, stdin: typed('/credit-guard:continue'), fetchImpl: f });
  assert.match(JSON.parse(r.stdout).reason, /hard stop/);
  r = await run('hook', { env, stdin: typed('/credit-guard:limit 5h 50 --hard'), fetchImpl: f });
  assert.match(JSON.parse(r.stdout).reason, /hard stop at 50%/);
  assert.equal((await run('hook', { env, stdin: hookIn('UserPromptSubmit', 's1'), fetchImpl: f })).stdout, '');
});
test('a bad typed command gets its reason and is not sent', async () => {
  const out = JSON.parse((await run('hook', { env, stdin: typed('/credit-guard:limit 5h lots'), fetchImpl: f })).stdout);
  assert.equal(out.decision, 'block');
  assert.match(out.reason, /Example: /);
});
test('a project line applies only in its project', async () => {
  // .claude/credit-guard.json in projectDir: 5h ask 10. A hook with cwd = projectDir stops; one with another cwd does not.
});
test('a launch line applies to that session only and is not stored', async () => {
  // env USAGE_GUARD_LIMIT='5h 10': stops. state.json has no limits for the session. Without the variable: no stop.
});
test('a Fable line stops a Fable session, not a Sonnet one', async () => {
  // global fable ask 20. SessionStart with a Fable model for s1 and a Sonnet model for s2 (shape from C3).
  // PreToolUse s1: ask stop naming "Fable weekly" and "/model". PreToolUse s2: allowed.
});
test('PostModelSwitch away from Fable lifts the stop', async () => { /* s1 stopped as above; after the event with a Sonnet model: allowed */ });
test('unknown model: the first prompt passes, the transcript decides at the first tool call', async () => {
  // s3 has no recorded model. UserPromptSubmit: allowed. PreToolUse with transcript_path to a JSONL naming
  // claude-fable-5-2: ask stop. The same with a transcript naming claude-sonnet-5-5: allowed.
});
test('unknown model and no transcript: allowed, with one warning', async () => {
  // PreToolUse for s4 without transcript_path: systemMessage matches /can't tell which model.*Fable weekly limit isn't applied/. A second call: no output.
});
test('a broken project file warns once and does not stop work (Review Focus 1)', async () => {
  // write '{' to the project file: the first hook returns a systemMessage naming credit-guard.json; the second returns nothing.
});
test('first-run note: once, only with credits off and nothing set', async () => {
  // limits fixture, no limits anywhere: first hook returns the note; the second returns nothing.
  // With the 0.2.0 fixture (credits on): no note.
});
test('SessionStart and PostModelSwitch never block', async () => { /* with a 5h hard 10 line in force: stdout is '' */ });
test('status line text', async () => {
  // global 5h ask 80, project fable ask 50, Fable session, limits fixture:
  assert.equal(r.stdout, '5h 12%/80 · wk 34% · fable 20%/50');
  // 0.2.0 fixture with nothing set: the 0.2.0 text, unchanged
  assert.equal(r2.stdout, '5h 12% · wk 34% · credits $12.50/$40.00');
  // at an ask stop: starts with '⏸ PAUSED · '; at a hard stop: '⛔ STOPPED · '
});
test('status JSON carries models, creditsOn and lines', async () => { /* assert the three keys and one value each */ });
```

In `test/plugin.test.js` the existing "same events as the installer" test covers `hooks.json` once `EVENTS` changes. In `test/settings.test.js` add:

```js
test('a second install over 0.2.0 hooks adds only the two new events', () => {
  // planInstall on settings that already hold the three 0.2.0 guard groups: five events, one guard group each.
});
```

- [ ] **Step 2: Run** `node --test test/cli.test.js test/plugin.test.js test/settings.test.js`. Expected: the new tests fail.
- [ ] **Step 3: Implement** the wiring. Add the two events to `HOOK_EVENTS`. Keep the rule that a guard error never blocks: every new path sits inside the existing `try`.
- [ ] **Step 4: Run** `node --test`. Expected: all pass.
- [ ] **Step 5: Run** `claude plugin validate .` (no usage). Expected: it passes with the two new events in `hooks.json`. If it rejects an event, stop and tell the author.
- [ ] **Step 6: Commit** `feat: wire limits, typed commands and the session model into hooks and the status line`.

---

### Task 10: Skills

**Files:**
- Create: `skills/limit/SKILL.md`, `skills/limits/SKILL.md`, `skills/continue/SKILL.md`, `skills/setup/SKILL.md`
- Modify: `skills/status/SKILL.md`
- Test: `test/plugin.test.js`

**Interfaces:**
- Consumes: the commands of Task 8; C1 and C2.
- Rules:
  - **`limit`** (`argument-hint: "<5h|week|fable|credits> <number|off> [--hard] [--project|--session]"`, `disable-model-invocation: true`), **`limits`**, and **`continue`** (`disable-model-invocation: true`) exist so the commands show in the menu. The hook normally answers them first.
  - The `limit` and `limits` bodies are the fallback: run `node "${CLAUDE_PLUGIN_DATA}/usage-guard.js" limit $ARGUMENTS` (or `limits`) and show the output unchanged. Each allows only that one command in `allowed-tools`.
  - The `continue` body never runs anything. It tells the user that the guard's hook didn't handle the command, and gives the terminal form.
  - If C2 is `context`, each body starts by saying: when the guard's reply is already in context, show it and do nothing else.
  - **`setup`** follows spec §8. It runs `limits` first; asks two to four questions with choices (what to protect against; the numbers, suggesting 80; everywhere or this project); asks about credits only when `limits` shows a credits row; runs one `limit` command per answer; offers `/credit-guard:statusline on`; ends by showing `limits`. It never offers `--session`. `allowed-tools` covers the `limit` and `limits` commands.
  - **`status`** mentions the model meters and points to `/credit-guard:limits` for the readable view.
  - Skill text follows the repo's plain style: short sentences, no jargon.

- [ ] **Step 1: Write the failing test** in `test/plugin.test.js`.

```js
test('the command skills exist, are user-invoked where they change things, and call the stable copy', () => {
  const skill = (n) => fs.readFileSync(path.join(ROOT, 'skills', n, 'SKILL.md'), 'utf8');
  for (const n of ['limit', 'limits', 'continue', 'setup']) assert.match(skill(n), new RegExp(`^---\\r?\\n[\\s\\S]*name: ${n}\\r?\\n`), n);
  for (const n of ['limit', 'continue']) assert.match(skill(n), /disable-model-invocation: true/, n);
  assert.match(skill('limit'), /node "\$\{CLAUDE_PLUGIN_DATA\}\/usage-guard\.js" limit \$ARGUMENTS/);
  assert.match(skill('limits'), /node "\$\{CLAUDE_PLUGIN_DATA\}\/usage-guard\.js" limits/);
  assert.equal(/usage-guard\.js" continue/.test(skill('continue').split('---')[2].replace(/`[^`]*`/g, '')), false); // shown as text only, never as a command to run
  assert.match(skill('setup'), /usage-guard\.js" limits/);
  assert.equal(skill('setup').includes('--session'), false);
});
```

- [ ] **Step 2: Run** `node --test test/plugin.test.js`. Expected: fail, files missing.
- [ ] **Step 3: Write** the four skills and update `status`.
- [ ] **Step 4: Run** `node --test`, then `claude plugin validate .`. Expected: both pass.
- [ ] **Step 5: Commit** `feat: limit, limits, continue and setup skills`.

---

### Task 11: README, detail pages, changelog and version

**Files:**
- Create: `docs/how-it-works.md`, `docs/reference.md`, `docs/manual-install.md`, `test/docs.test.js`
- Modify: `README.md`, `CHANGELOG.md`, `package.json`, `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `.github/CONTRIBUTING.md` (only if it names files that moved)
- Test: `test/docs.test.js`, `test/plugin.test.js` (version match, existing)

**Interfaces:**
- Consumes: the finished behaviour of Tasks 2 to 10.
- Rules (spec §11 and §12):
  - **README:** at most 170 lines. Order: the logo block and badges as today; one sentence for every plan; one example stop message; Install, then `/credit-guard:setup`; Common setups; When a limit is reached; Commands; Plans; FAQ; Uninstall; Contributing and licence. It states the minimum Claude Code version, 2.1.251. The two-command install for versions older than 2.1.275 stays, because 2.1.251 to 2.1.274 still need it.
  - **Common setups,** each one or two lines and one command: a forgotten job (`limit 5h 80`); Fable for the week (`limit fable 50`); never spend credits (the default on a credits-on account); a monthly credit budget (`limit credits 35`); a tighter limit for one repo (`limit 5h 60 --project`, and that the file can be committed or git-ignored); one unattended run (`USAGE_GUARD_LIMIT="5h 80" claude -p …`).
  - **Plans table:** Team: tested. Max: tested on 2026-12-03 (both data sources and the Fable meter). Pro, Ultra, Enterprise: expected to work, not yet tested. Add only what Task 12 confirms.
  - **`docs/how-it-works.md`:** the two data sources, the token, missing data (hard lines stop when unsure, ask lines don't), how the model is found, what the guard can't do, known limitations. It carries over the 0.2.0 README's text on these.
  - **`docs/reference.md`:** every meter, scope and command; the three files (`config.json`, `.claude/credit-guard.json`, `state.json`) with the `limits` shape; every `config.json` setting including `unconfirmed_margin`; every environment variable; how 0.2.0 settings are read.
  - **`docs/manual-install.md`:** the 0.2.0 README's manual install and uninstall text, with the terminal forms of the new commands.
  - **Changelog 0.3.0:** Added, Changed, and a clearly marked note: an account with credits off and no thresholds set loses its 95% stops (spec §7); Claude Code 2.1.251 or newer is needed.
  - **Version 0.3.0** in `package.json` and `plugin.json`. Description in both manifests and `package.json`: `Set your own limits on Claude Code usage: 5-hour, weekly, per-model and credits.` Keywords gain `usage-limits`-style words for the new meters (`fable`, `weekly-limit`, `budget`).
  - If the plugin manifest reference documents a field that requires a minimum Claude Code version, set it to 2.1.251. If it doesn't, the README and changelog are enough.
  - Writing follows the README's existing voice: short sentences, plain words, the reader's question first.

- [ ] **Step 1: Write the failing test** `test/docs.test.js`.

```js
test('the README is short and covers the six setups and every command', () => {
  const readme = read('README.md');
  assert.ok(readme.split(/\r?\n/).length <= 170);
  for (const s of ['/credit-guard:setup', 'limit 5h 80', 'limit fable 50', 'limit credits 35', '--project', 'USAGE_GUARD_LIMIT', '/credit-guard:continue', '/credit-guard:limits', '2.1.251']) assert.ok(readme.includes(s), s);
});
test('the detail pages exist and the README links to them', () => {
  for (const f of ['docs/how-it-works.md', 'docs/reference.md', 'docs/manual-install.md']) {
    assert.ok(fs.existsSync(path.join(ROOT, f)), f);
    assert.ok(read('README.md').includes(f), f);
  }
});
test('the reference names every setting and variable the code reads', () => {
  const ref = read('docs/reference.md');
  for (const k of Object.keys(DEFAULTS)) assert.ok(ref.includes(k), k);
  for (const v of ['USAGE_GUARD_OFF', 'USAGE_GUARD_TZ', 'USAGE_GUARD_LIMIT', 'USAGE_GUARD_SESSION_5H', 'USAGE_GUARD_SESSION_WEEK']) assert.ok(ref.includes(v), v);
});
test('version 0.3.0 everywhere, with a changelog entry', () => {
  assert.equal(readJson('package.json').version, '0.3.0');
  assert.match(read('CHANGELOG.md'), /## \[0\.3\.0\]/);
});
```

- [ ] **Step 2: Run** `node --test test/docs.test.js`. Expected: fail.
- [ ] **Step 3: Write** the README, the three pages, the changelog entry, and bump the version and descriptions.
- [ ] **Step 4: Run** `node --test` and `claude plugin validate .`. Expected: both pass.
- [ ] **Step 5: Commit** `docs: README for every plan, detail pages, 0.3.0`.

---

### Task 12: Live checks

**Files:**
- Modify: `README.md` (the Plans table and a short "Where it was tested" list), only with what was actually run

- [ ] **Step 1: Ask the author** for an OK. Say what it costs: three short `claude -p` runs, two of them blocked before anything is sent, and one that makes a single tool call.
- [ ] **Step 2: Wire the working copy** into a throwaway run: a temp settings file with the five hook events pointing at this repo's `usage-guard.js`, and `USAGE_GUARD_DIR` set to a temp folder so the author's real state and settings are untouched. Never copy credentials.
- [ ] **Step 3: An ask line stops a prompt.** Run `node usage-guard.js limit 5h 1` against the temp folder, then `claude -p "hi" --settings <file>`. Expected: stopped before sending, with the ask message and the continue hint.
- [ ] **Step 4: Continue lets that session through.** Run `node usage-guard.js continue <session-id>` in a plain terminal, then `claude -p --resume <session-id> "say ok" --settings <file>`. Expected: it runs. A fresh `claude -p "hi"` is still stopped.
- [ ] **Step 5: The Fable meter.** `node usage-guard.js limits` lists a Fable row. With `limit fable 1` and `limit 5h off`, a `claude -p --model <a Fable model> "run: echo hi"` run is stopped at its first tool call, and the same run with a Sonnet model is not.
- [ ] **Step 6: Remove** the temp folder and settings file.
- [ ] **Step 7: Update the README** with exactly what passed, dated. If a check failed, say so to the author with the output before changing anything.
- [ ] **Step 8: Run** `node --test`. Expected: all pass.
- [ ] **Step 9: Commit** `docs: record live checks for 0.3.0`.
