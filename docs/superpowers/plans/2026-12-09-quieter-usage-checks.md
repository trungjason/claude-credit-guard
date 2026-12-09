# Fewer calls to the usage address: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Call `GET /api/oauth/usage` only as often as headroom requires, so HTTP 429 streaks stop blinding credit protection far from the limits.

**Architecture:** A pure `refreshIntervalMs` in `lib/decide.js` picks 900 s, 300 s or `endpoint_ttl_s` from headroom. `needsRefresh` and the model and credit validity rules use it. A `creditsInferred` rule treats the last credit figure as current while plan meters stay at or under 90%. `usage-guard.js` passes the session's view into the refresh and lowers the backoff count by one per success. `lib/format.js` shows the credit figure's age.

**Tech Stack:** Node 20, built-ins only, `node:test` (`npm test`).

**Spec:** `docs/superpowers/specs/2026-12-08-quieter-usage-checks-design.md`

## Global Constraints

- Node 20, built-ins only, `node:test`, no dependencies.
- `test/privacy.test.js` scans every file: no home paths or personal names.
- Nothing is committed or pushed until the author asks. Each task ends with a full `npm test` pass, not a commit.
- `endpoint_ttl_s` keeps its meaning: the near-limit interval (default 60). New key `endpoint_max_s` defaults to 900. Values below `endpoint_ttl_s` are treated as `endpoint_ttl_s`.
- Tiers: headroom ≥ 30 points → `endpoint_max_s`; 10 to < 30 → min(300 s, max); < 10, or a needed figure unknown → `endpoint_ttl_s`. A status-line reading that isn't fresh → `endpoint_ttl_s`.
- Credit inference threshold: 90%. Reading validity for model meters and credits: interval + `stale_s`.
- Release 0.5.0.

## Review Focus

1. **The status line goes stale mid-session (idle window, headless run).** The interval must drop to `endpoint_ttl_s` and the credit inference must switch off. Covered by tests in Tasks 1 and 2.
2. **A model line for a model the account doesn't report** (for example `fable 50` on an account with no Fable meter). It must not pin the interval at 60 s forever. Skip lines whose key is absent from the latest endpoint reading's `models`. Test in Task 1.
3. **A window passes 90%, then resets during a 429 streak.** The inference must stay off until a real credit reading arrives. Test in Task 2.
4. **The endpoint reading has no `credits` field** (shape change) while `state.credits` holds an older figure. The inference may use `state.credits`, but the tripwire baseline must not move. Test in Task 2.
5. **`endpoint_max_s` set below `endpoint_ttl_s`, or to 60.** Timing must match today's exactly. Test in Task 1.

---

### Task 1: Headroom interval and reading validity

**Files:**
- Modify: `lib/config.js` (DEFAULTS)
- Modify: `lib/decide.js` (`needsRefresh`, `effectiveWindow`, `freshCredits`, new helpers, exports)
- Modify: `lib/commands.js` (`reportedMeters`)
- Test: `test/decide.test.js`, `test/config.test.js`

**Interfaces:**
- Produces, all exported from `lib/decide.js`:
  - `statuslineFresh(state, cfg, nowMs) -> boolean`. True when `state.readings.statusline` exists and `nowMs - at <= cfg.statusline_ttl_s * 1000`.
  - `planPct(state, cfg, nowMs) -> number | null`. For each of `five_hour` and `seven_day`, take the higher of the `effectiveWindow(...)` known pct and `state.lastKnown[w].pct` (when its `resetsAt` is null or > now). Return the max over both windows, or null if either window has neither.
  - `refreshIntervalMs(state, cfg, nowMs, view = defaultView(state, cfg)) -> number` (ms).
  - `endpointValidMs(state, cfg, nowMs, view) -> number`, which is `refreshIntervalMs(...) + cfg.stale_s * 1000`.
  - `needsRefresh(state, cfg, nowMs, view = defaultView(state, cfg))`: same signature. The age test uses `refreshIntervalMs` instead of `endpoint_ttl_s`.
  - `effectiveWindow(state, w, cfg, nowMs, view)`: new optional 5th argument. For model keys only (not `five_hour` or `seven_day`), the fallback filter uses `endpointValidMs(state, cfg, nowMs, view)` instead of `stale_s`.
  - `freshCredits(state, cfg, nowMs, view)`: new optional 4th argument. Age limit becomes `endpointValidMs`.

- [ ] **Step 1: Write the failing tests** in `test/decide.test.js`. Use a helper `planState({ five, seven, slAgeMs = 0, models = {}, epAgeMs = 0, credits = { enabled: true, used: 1250, limit: 4000 } })` that builds an endpoint reading (`at: NOW - epAgeMs`) and a status-line reading (`at: NOW - slAgeMs`) with those pcts and `resetsAt: NOW + 1e6`. Use `cfg60 = { ...DEFAULTS }` (ttl 60, max 900).

```js
test('0.5.0: interval follows headroom', () => {
  assert.equal(refreshIntervalMs(planState({ five: 34, seven: 22 }), cfg60, NOW), 900e3);
  assert.equal(refreshIntervalMs(planState({ five: 75, seven: 22 }), cfg60, NOW), 300e3);
  assert.equal(refreshIntervalMs(planState({ five: 92, seven: 22 }), cfg60, NOW), 60e3);
});
test('0.5.0: a stale status line keeps the 60 s cadence', () => {
  assert.equal(refreshIntervalMs(planState({ five: 34, seven: 22, slAgeMs: 61e3 }), cfg60, NOW), 60e3);
  assert.equal(refreshIntervalMs(withEndpoint(endpointReading({ five: { pct: 5, resetsAt: NOW + 1e6 }, seven: { pct: 5, resetsAt: NOW + 1e6 } })), cfg60, NOW), 60e3);
});
test('0.5.0: a model line near its stop shortens the interval', () => {
  const s = planState({ five: 20, seven: 20, models: { fable: { pct: 45, resetsAt: NOW + 1e6, name: 'Fable' } } });
  const fable = { key: 'fable', kind: 'ask', value: 50, scope: 'project' };
  assert.equal(refreshIntervalMs(s, cfg60, NOW, { lines: [fable], unknownModelLines: [] }), 60e3);
  assert.equal(refreshIntervalMs(s, cfg60, NOW, { lines: [], unknownModelLines: [fable] }), 60e3);
});
test('0.5.0: a model line for an unreported model is ignored', () => {
  const s = planState({ five: 20, seven: 20 });
  const fable = { key: 'fable', kind: 'ask', value: 50, scope: 'global' };
  assert.equal(refreshIntervalMs(s, cfg60, NOW, { lines: [fable], unknownModelLines: [] }), 900e3);
});
test('0.5.0: credits off and no model lines still caps at endpoint_max_s', () => {
  const s = planState({ five: 95, seven: 22 }); s.creditsOn = false;
  assert.equal(refreshIntervalMs(s, cfg60, NOW, { lines: [], unknownModelLines: [] }), 900e3);
});
test('0.5.0: endpoint_max_s at or below the TTL restores the old cadence', () => {
  const s = planState({ five: 10, seven: 10 });
  assert.equal(refreshIntervalMs(s, { ...cfg60, endpoint_max_s: 60 }, NOW), 60e3);
  assert.equal(refreshIntervalMs(s, { ...cfg60, endpoint_max_s: 10 }, NOW), 60e3);
  assert.equal(refreshIntervalMs(s, { ...cfg60, endpoint_max_s: 200 }, NOW), 200e3);
});
test('0.5.0: needsRefresh with a 10-minute-old reading', () => {
  assert.equal(needsRefresh(planState({ five: 34, seven: 22, epAgeMs: 600e3 }), cfg60, NOW), false);
  assert.equal(needsRefresh(planState({ five: 92, seven: 22, epAgeMs: 600e3 }), cfg60, NOW), true);
});
test('0.5.0: model readings last interval + stale_s', () => {
  const fable = { pct: 20, resetsAt: NOW + 1e6, name: 'Fable' };
  assert.equal(effectiveWindow(planState({ five: 10, seven: 10, epAgeMs: 720e3, models: { fable } }), 'fable', cfg60, NOW).status, 'known');
  assert.equal(effectiveWindow(planState({ five: 10, seven: 10, epAgeMs: 1500e3, models: { fable } }), 'fable', cfg60, NOW).status, 'unknown');
});
```

In `test/config.test.js`, assert `DEFAULTS.endpoint_max_s === 900` and that `loadConfig` reads `endpoint_max_s` from `config.json`.

- [ ] **Step 2: Run and see them fail.** Run `node --test test/decide.test.js test/config.test.js`. Expected: FAIL (`refreshIntervalMs is not a function`, missing default).

- [ ] **Step 3: Implement.** Add `endpoint_max_s: 900` to `DEFAULTS`. Add the helpers above to `lib/decide.js`.

  `refreshIntervalMs` algorithm:
  - `min = ttl`, `max = Math.max(endpoint_max_s, ttl)`, `mid = clamp(300 s, min, max)`.
  - If `!statuslineFresh`, return `min`.
  - `headroom = Infinity`.
  - If `state.creditsOn !== false && creditMode(cfg) !== 'off'`: `p = planPct(...)`. If `p === null`, return `min`. Else `headroom = 100 - p`.
  - For each line in `view.lines` and `view.unknownModelLines` whose key isn't `five_hour` or `seven_day`: if the latest endpoint reading's `models` lacks the key, skip it. Otherwise `headroom = min(headroom, line.value - models[key].pct)`.
  - Return `max` if headroom ≥ 30, `mid` if ≥ 10, else `min`.

  `refreshIntervalMs` must not call `effectiveWindow` on model keys, to avoid recursion. Thread `view` through the `effectiveWindow` calls inside `decide`, `decideCore` and `askVerdict`. Update `reportedMeters` in `lib/commands.js` to use `endpointValidMs(ctx.state, ctx.cfg, ctx.now)` instead of `stale_s`.

- [ ] **Step 4: Run the new tests.** Expected: PASS.

- [ ] **Step 5: Run `npm test`.** Expected: all pass. If an existing test fails only because a fresh status line now lengthens the interval, add `endpoint_max_s` equal to that test's `endpoint_ttl_s` to its cfg. Don't change its assertions. The two F3 credit tests are rewritten in Task 2 and Task 4. If they fail here, leave them for those tasks.

---

### Task 2: Credits inferred safe

**Files:**
- Modify: `lib/decide.js` (`applyReading`, `creditsStale`, `capVerdict`, new `creditsInferred`)
- Test: `test/decide.test.js` (new tests; rewrite `F3: tripwire mode warns when credit data is stale`)

**Interfaces:**
- Consumes: `statuslineFresh`, `planPct`, `freshCredits(state, cfg, nowMs, view)` from Task 1.
- Produces:
  - `creditsInferred(state, cfg, nowMs) -> boolean`, exported. True when all of these hold:
    - `state.credits.used` is a number;
    - `statuslineFresh`;
    - `planPct` is not null and ≤ 90;
    - `(state.peakSinceCredits ?? 0) <= 90`.
  - `state.peakSinceCredits` (number), set in `applyReading`:
    - An endpoint reading that carries `credits` resets it to that reading's own max 5h or weekly pct.
    - Any other reading raises it to `max(prev ?? 0, reading's 5h and weekly pcts)`.
  - `creditsStale(state, cfg, nowMs, view)`: false when credits are disabled, when `freshCredits(...)` is truthy, or when `creditsInferred(...)` holds.
  - `capVerdict` uses `freshCredits(...) || (creditsInferred(...) ? state.credits : null)` as its credit figure.

- [ ] **Step 1: Write the failing tests.**
  - Rewrite `F3: tripwire mode warns when credit data is stale`: the same state (status line fresh at 5% and 10%, endpoint 400 s old, `http-429`) now gives `{ verdict: 'allow' }` with no `warn`.
  - Add `0.5.0: no inference near the plan limit`: status line at 95% → today's warning text.
  - Add `0.5.0: no inference on a stale status line`: status line 61 s old → today's warning text.
  - Add `0.5.0: a peak above 90 blocks inference until a credit reading`:
    - Apply a status-line reading at 100%, then a status-line reading at 10% with a later `resetsAt`, with no endpoint credit reading in between.
    - Expect `creditsInferred` false and today's warning.
    - Then apply an endpoint reading with credits. Expect `peakSinceCredits` equal to its plan max, and `creditsInferred` true.
  - Add `0.5.0: budget mode compares the last known spend under inference`:
    - Budget $35 (`limits.credits.hard = 35`), `state.credits.used = 3460`, endpoint 30 minutes old, status line fresh at 50%.
    - Expect `stop: 'credits', cause: 'budget'`.
    - With `used = 1000`, expect allow, not the 98% "can't confirm" stop.
  - Add `0.5.0: an inferred figure never moves the tripwire baseline`: an endpoint reading without `credits` keeps `tripwire.baseline` unchanged and leaves `state.credits` as is.

- [ ] **Step 2: Run** `node --test test/decide.test.js`. Expected: the new tests FAIL.

- [ ] **Step 3: Implement** as in Interfaces. In `decide()`, pass `view` to `creditsStale`.

- [ ] **Step 4: Run** `node --test test/decide.test.js`. Expected: PASS.

- [ ] **Step 5: Run `npm test`.** Expected: all pass, except the status-line F3 test owned by Task 4.

---

### Task 3: Refresh path (view, backoff decay, logging)

**Files:**
- Modify: `usage-guard.js` (`refreshIfNeeded`, `evaluate`, statusline mode)
- Test: `test/cli.test.js`

**Interfaces:**
- Consumes: `needsRefresh(state, cfg, nowMs, view)` from Task 1.
- Produces:
  - `refreshIfNeeded(state, cfg, p, nowMs, fetchImpl, force = false, tokenOpts = {}, view = undefined)`: `view` goes to both `needsRefresh` calls, and `undefined` means the default view.
  - State field `failStreak`: +1 on any failed attempt, 0 on success.
  - Success sets `backoffCount = Math.max(0, (backoffCount || 0) - 1)`.
  - Log lines:
    - `refresh ok after ${n} failures`, on a success with `failStreak > 0` beforehand;
    - `refresh failed: http-429 (retry-after ${n}s)`, when `retryAfterS` is set; otherwise the existing text.

- [ ] **Step 1: Write the failing tests** in `test/cli.test.js`. Default config means `{}` (TTL 60, max 900). `slIn(pct)` gives status-line stdin with `rate_limits` 5h and weekly at `pct`.
  - `0.5.0: far from limits the endpoint is called every 15 minutes`:
    - Statusline runs with `slIn(30)` at NOW, NOW+61 s, NOW+600 s and NOW+901 s, against a fake fetch returning the fixture.
    - `f.calls` goes 1, 1, 1, 2.
  - `0.5.0: a 429 when far retries on the backoff, not after 15 minutes`:
    - Success at NOW. At NOW+901 s the call is a 429 (calls 2). At NOW+962 s the call succeeds (calls 3).
    - Status line `slIn(30)` throughout.
  - `0.5.0: a success lowers the backoff by one`:
    - Three 429s spaced past each backoff, then a success.
    - State `backoffCount === 2`, `failStreak === 0`.
    - The log contains `refresh ok after 3 failures`.
  - `0.5.0: the log names Retry-After`:
    - The fake fetch returns status 429 with `headers.get('retry-after') === '120'`.
    - The log contains `refresh failed: http-429 (retry-after 120s)`.
  - `0.5.0: a project model line shortens the interval through the hook`:
    - Project `.claude/credit-guard.json` with `fable` ask 50. The session's model is recorded as Fable via a `SessionStart` hook carrying `model`, the same way existing model tests do.
    - The endpoint body is the fixture plus `limits: [{ kind: 'weekly_scoped', scope: { model: { display_name: 'Fable' } }, percent: 45, resets_at: <ISO NOW+1e6> }]` (5h and weekly still come from the old keys). Status line fresh at 20%.
    - A `PreToolUse` at NOW+61 s triggers a second call.
  - The existing `F3: 429 backs off instead of polling every TTL` stays green unchanged (no status line → 60 s cadence).

- [ ] **Step 2: Run** `node --test test/cli.test.js`. Expected: the new tests FAIL.

- [ ] **Step 3: Implement.**
  - In `evaluate`: build `view` from the pre-refresh state and pass it to `refreshIfNeeded`, then rebuild the view from the refreshed state as today.
  - In statusline mode: build the view (`buildView` with `meta.sessionId` and the recorded model) before the refresh and pass it.
  - Keep `throttled()` as is. It already gives "after a failure, wait only for `endpoint_ttl_s` and `backoffUntil`".

- [ ] **Step 4: Run** `node --test test/cli.test.js`. Expected: PASS.

- [ ] **Step 5: Run `npm test`.** Expected: all pass, except the status-line F3 test owned by Task 4.

---

### Task 4: Status line shows the credit figure's age

**Files:**
- Modify: `lib/format.js` (`statusLineText`, new `ageText`)
- Test: `test/cli.test.js` (rewrite `F3: statusline marks stale credits`), plus a unit test in an existing format test or `test/decide.test.js`, whichever already imports `statusLineText`

**Interfaces:**
- Consumes: `creditsStale(state, cfg, nowMs, view)` from Task 2.
- Produces: `ageText(ms) -> string`:
  - under 60 minutes: `${Math.max(1, Math.floor(ms / 60e3))}m ago`;
  - otherwise: `${Math.floor(ms / 3600e3)}h ago`.

- [ ] **Step 1: Write the failing tests.**
  - Rewrite `F3: statusline marks stale credits`: the same flow now ends with `credits $12.50/$40.00 (6m ago)`. The fixture has used 1250, limit 4000, and the reading is 400 s old.
  - Add `0.5.0: credits ? only when never read`: a 429 on the first-ever call shows `credits ? (stale: http-429)`.
  - Add `0.5.0: cap mode shows age`: `credits $12.50/$35.00 cap (6m ago)`.
  - Add `ageText` cases: `ageText(30e3) === '1m ago'`, `ageText(720e3) === '12m ago'`, `ageText(7300e3) === '2h ago'`.

- [ ] **Step 2: Run** `node --test test/cli.test.js`. Expected: FAIL.

- [ ] **Step 3: Implement.** In `statusLineText`'s credit branch:
  - When `state.lastError` is set, not a no-token error, and `state.credits.used` is a number, append ` (${ageText(nowMs - state.readings.endpoint.at)})` to the normal `credits …` text, in both cap and tripwire forms.
  - `credits ? (stale: …)` remains only when no figure exists.
  - Pass `view` to `creditsStale`.

- [ ] **Step 4: Run `npm test`.** Expected: all pass.

---

### Task 5: Docs, changelog, version 0.5.0

**Files:**
- Modify: `docs/how-it-works.md`, `docs/reference.md`, `CHANGELOG.md`, `package.json`, `.claude-plugin/plugin.json` (and `.claude-plugin/marketplace.json` if it carries a version), `test/docs.test.js`

- [ ] **Step 1: Update `test/docs.test.js`.** "version 0.4.2 everywhere" becomes 0.5.0. Run it. Expected: FAIL.
- [ ] **Step 2: Update the versions to 0.5.0.**
- [ ] **Step 3: Update `docs/reference.md`.** Add the row `endpoint_max_s | 900 | How long to wait between calls to the usage address when usage is far from every limit, in seconds. 60 restores the old once-a-minute cadence.` Reword `endpoint_ttl_s` as "How often to ask the usage address near a limit, at most, in seconds." The test "reference names every setting" must pass.
- [ ] **Step 4: Update `docs/how-it-works.md`.**
  - "Where the numbers come from": replace "at most once a minute" with the headroom pacing in plain words (15 minutes, 5 minutes, 1 minute; every minute without a fresh status line). Mention that the wait after a 429 eases off one step per success.
  - "When usage can't be read" → Credits: add the inference rule (fresh status line, plan meters at or under 90%, none above 90% since the last credit reading).
  - "Known limitations": a model limit far from its stop is seen up to 15 minutes late.
- [ ] **Step 5: Add the `CHANGELOG.md` entry `## [0.5.0] - <today>`.**
  - Changed: fewer calls to the usage address; credits shown with their age instead of `?`; the wait after a 429 eases off gradually.
  - Added: `endpoint_max_s`; log lines `refresh ok after N failures` and `retry-after`.
  - Add the compare link `[0.5.0]` in the same style as the others.
- [ ] **Step 6: Run `npm test`.** Expected: all pass. Then stop and tell the author the work is ready to commit.
