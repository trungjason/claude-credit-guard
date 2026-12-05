# Escape hatch (0.4.0) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Whatever stopped a session, the user can type a command in Claude Code that gets them going, answered by the hook with no model call: `/credit-guard:off|on [--all]`, a `continue` that also passes the built-in 95% stops, a typed `ack`, and a stop message that names the way out.

**Architecture:** Pause flags live in `state.json` (session and global), written under the existing lock. Typed lines are parsed by `parseTyped` and answered in `typedCommand`, as today. `decide` tags every stop with a `cause`, so `wayOut` in usage-guard.js can name the right escape. Default 95% lines can be passed by a `default` flag in the session's pass.

**Tech Stack:** Node 20, CommonJS, built-ins only, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-05-escape-hatch-design.md`

## Global Constraints

- Node 20 or newer, built-ins only, CommonJS, `node:test`. No dependencies.
- `test/privacy.test.js` scans the repo: no author paths, real usage figures or work identity in any file.
- **Nothing is committed or pushed until the author asks.** Tasks end with a green-suite checkpoint, not a commit.
- Only a person lifts a stop:
  - `off` from a terminal with `CLAUDECODE` set is refused (exit 1). `on` is never refused.
  - `continue` never passes a user `--hard` line, the credit tripwire, the credit budget, or a "can't confirm usage" stop.
- Message copy is exact, as given in each task.
- Version 0.4.0 in package.json and .claude-plugin/plugin.json.

## Review Focus

1. **A typed `off` with extra words** (`/credit-guard:off now`): it is an error reply naming the syntax, and the guard is not paused. Task 1 test.
2. **A pause doesn't leak:** `off` in s1 leaves s2 stopped. Task 2 test.
3. **A state file written by 0.3.1** has no `paused` key: it reads as not paused, with no crash. Task 1 test.
4. **`on --all` with nothing paused**, and `off` twice: both are harmless and say the current state. Task 1 test.
5. **A default stop continued and then the window resets:** the pass no longer applies, and the default line stops again in the new window. Task 3 test.

---

### Task 1: Pause state and the off/on commands

**Files:**
- Modify: `lib/state.js` (`defaultState`, `readState` merge)
- Modify: `lib/session.js` (new pause helpers)
- Modify: `lib/commands.js` (`TYPED`, `runOff`, `runOn`)
- Test: `test/commands.test.js`, `test/state.test.js`

**Interfaces:**
- Produces:
  - `defaultState().paused === { all: null }`.
  - `readState` merges `paused` (a missing or bad value gives `{ all: null }`).
  - lib/session.js:
    - `setPaused(state, { sessionId = null, all = false, on }, nowMs) -> state`. `on: true` means paused. It sets or clears `state.paused.all = { at }`, or `sessions[id].paused = { at }` (and bumps `lastSeenAt`).
    - `pausedFor(state, sessionId) -> null | { scope: 'all' | 'session', at }`. `all` wins.
  - lib/commands.js: `runOff(ctx, { sessionId, all }) -> { text, exitCode }` and `runOn(ctx, { sessionId, all }) -> { text, exitCode }`. Both use `ctx.lock(mutate, 3000)`.
  - `parseTyped` recognises `off`, `on` and `ack`.

- [ ] **Step 1: Write failing tests**
  - In commands.test.js, extend `parseTyped`:
    - `parseTyped('/credit-guard:off')` deep-equals `{cmd:'off', words:[]}`.
    - `'/credit-guard:on --all'` gives `{cmd:'on', words:['--all']}`.
    - `'/credit-guard:ack'` gives `{cmd:'ack', words:[]}`.
    - `null` for `/credit-guard:offline`, `/credit-guard:onboard`, `please /credit-guard:off`, and `'<task-notification>/credit-guard:off'`.
  - New tests:
    - `off pauses this session only`:
      - `runOff(ctx,{sessionId:'s1'})` has text `Usage guard: off in this session until you type /credit-guard:on.` When `state.creditsOn !== false`, the text gains ` Credit protection is off too.`
      - `pausedFor(readState(),'s1').scope === 'session'` and `pausedFor(readState(),'s2') === null`.
    - `off --all pauses everywhere`: text `Usage guard: off everywhere until /credit-guard:on --all.`, and `pausedFor(readState(),'any').scope === 'all'`.
    - `on clears the session pause`: text `Usage guard: on in this session.`
    - `on while off everywhere points to --all`: after `runOff({all:true})`, `runOn({sessionId:'s1'})` has text `Usage guard: the guard is off everywhere; type /credit-guard:on --all.` and exitCode 1. `runOn({all:true})` then gives `Usage guard: on everywhere.`
    - `off twice and on with nothing paused are harmless` (Review Focus 4): both exit 0 and the state is unchanged after the second call.
    - `off with extra words is an error` (Review Focus 1): `runOff(ctx,{sessionId:'s1', words:['now']})` exits 1 with text matching `/Example: \/credit-guard:off --all/`, and nothing is paused. Signature: words are passed as a third field `words`; only `--all` is allowed.
    - `off from a terminal inside Claude Code is refused`: `where:'terminal'`, `env.CLAUDECODE='1'` → exitCode 1, text matches `/must come from you/`, and nothing is paused. `on` in the same context succeeds.
    - `off from a terminal without an id or --all is an error`: exitCode 1, `/Example: off <session-id>/`.
  - In state.test.js:
    - `a 0.3.1 state file reads as not paused` (Review Focus 3): write JSON without `paused`, and `readState(...).paused` deep-equals `{all:null}`.
    - `paused: "x"` also reads as `{all:null}`.

- [ ] **Step 2: Run `node --test test/commands.test.js test/state.test.js`.** Expected: FAIL (`runOff` is not a function, and `paused` is undefined).

- [ ] **Step 3: Implement**
  - `TYPED = /^\/credit-guard:(limit|limits|continue|off|on|ack)(?:\s+(.*))?$/s`.
  - `runOff` and `runOn` follow `runContinue`'s shape:
    1. the `CLAUDECODE` refusal (`off` only), copy: `Usage guard: off must come from you, not from Claude. Type /credit-guard:off in Claude Code, or run it in your own terminal.`;
    2. word validation;
    3. `ctx.lock`;
    4. the reply.
  - The state-busy reply reuses `Usage guard: state is busy; try again.`

- [ ] **Step 4: Run the same tests.** Expected: PASS. Then run the full `node --test`: all pass.

---

### Task 2: The hook and status line honour the pause

**Files:**
- Modify: `usage-guard.js` (`hookMode`, `typedCommand`, `commandMode`, `main` usage string, `statuslineMode`)
- Modify: `lib/format.js` (`statusLineText`)
- Test: `test/cli.test.js`

**Interfaces:**
- Consumes: `runOff`, `runOn`, `pausedFor`, `parseTyped` from Task 1.
- Produces:
  - `statusLineText(state, cfg, nowMs, decision, session, view, paused = null)`: when `paused`, it prefixes `guard off · ` (session) or `guard off (all) · ` (all), and no ⏸/⛔ marker.
  - Terminal: `main(['off', '<id>'|'--all'])` and `main(['on', ...])`.
  - `main(['ack'])` is unchanged.

- [ ] **Step 1: Write failing tests** in cli.test.js, next to the 0.3.0 tests (use `setup9`, `typed`, `json`, `allowed`):
  - `off lets a stopped session through, on stops it again`:
    1. `limit 5h 10 --hard`;
    2. a PreToolUse for s1 is blocked;
    3. typed `/credit-guard:off` has `decision:'block'` and reason `^Usage guard: off in this session`;
    4. PreToolUse and UserPromptSubmit for s1 now give `stdout === ''`;
    5. s2 is still blocked (Review Focus 2);
    6. typed `/credit-guard:on`, then s1 is blocked again;
    7. the log file `path.join(dir,'usage-guard.log')` matches `/COMMAND off/` and `/COMMAND on/`.
  - `off --all covers a session that started later`: after typed `/credit-guard:off --all` from s1, the first UserPromptSubmit from s9 gives `{systemMessage}` matching `/^Usage guard is off everywhere since .*\/credit-guard:on --all turns it back on\.$/`. The second gives `''`.
  - `status line shows the pause`: after `off` in s1, `run('statusline', {stdin: JSON.stringify({session_id:'s1'})})` stdout starts with `guard off · 5h`. After `off --all`, it starts with `guard off (all) · `.
  - `off and on from a terminal`:
    - `main(['off','s1'])` exits 0;
    - `main(['off'])` exits 1;
    - with `env.CLAUDECODE='1'`, `main(['off','--all'])` exits 1;
    - `main(['on','--all'])` exits 0.

- [ ] **Step 2: Run `node --test test/cli.test.js`.** Expected: the new tests FAIL.

- [ ] **Step 3: Implement**
  - `typedCommand` dispatches `off` and `on` with `{ sessionId: sid, all: words.includes('--all'), words }`.
  - `hookMode`, after the typed branch and the existing `USAGE_GUARD_OFF` check:
    - read state, then `const p = pausedFor(state, sid)`;
    - if `p.scope === 'session'`, return `out()`;
    - if `p.scope === 'all'`, return the one-time reminder through `warned` with key `paused:<sid>`, else `out()`.
    - The reminder's `<time>` is `ctx.fmt(p.at)`.
  - `statuslineMode` computes `paused` before `decide`. When paused, it skips `decide`, uses `{verdict:'allow'}`, and passes `paused?.scope` to `statusLineText`.
  - `commandMode` handles `off` and `on` like `continue` (`sessionId` = the first word not starting with `--`).
  - Add `off <session-id> | off --all | on <session-id> | on --all` to the usage string.

- [ ] **Step 4: Run `node --test`.** Expected: all pass.

---

### Task 3: `continue` passes the default 95% stops

**Files:**
- Modify: `lib/decide.js` (`hardByKey` caller, `linePassed`, hard verdicts)
- Modify: `lib/session.js` (`applyContinue`)
- Modify: `lib/commands.js` (`passText`, `runContinue` refusal set)
- Modify: `usage-guard.js` (`recordAskStop`)
- Test: `test/decide.test.js`, `test/session.test.js`, `test/cli.test.js`

**Interfaces:**
- Produces:
  - **Hard-line verdicts:** `{ verdict:'block', stop: line.scope==='default' ? 'default' : 'hard', cause: 'line', line:{key,value,scope}, message }`. A default stop also carries `reached: [{ key, value, resetsAt, default: true }]`.
  - **Unconfirmed-band verdicts:** `stop:'hard', cause:'unconfirmed'`.
  - **Credit verdicts:** `stop:'credits'` with `cause:'tripwire'`, `'budget'` (cap reached) or `'unconfirmed'` (spend unknown).
  - **Session-budget verdict:** keeps `stop:'ask'` and gains `cause:'budget-session'`.
  - **Ask verdict:** gains `cause:'ask'`.
  - `linePassed(pass, line, eff)` returns true for `line.scope==='default' && pass.default` in the same window.
  - `applyContinue` sets `passes[key].default = true` for reached entries with `default:true`, keeping `upTo` from any ask entry, else `null`.
  - `runContinue` refuses only `stop` in `{'hard','credits'}` (unchanged set). `default` is now passable.

- [ ] **Step 1: Write failing tests**
  - **decide.test.js**
    - `a default stop carries stop:"default" and reached`: credits on, weekly at 96, no user lines. `d.stop === 'default'`, `d.cause === 'line'`, `d.reached[0]` deep-equals `{key:'seven_day', value:95, resetsAt:<R>, default:true}`.
    - `a default pass lets the default line through`: view with `passes.seven_day = {upTo:null, budget:false, default:true, resetsAt:R}` → `verdict:'allow'`.
    - `a default pass does not cover a user hard line at 95`: also a global `week {hard:95}`. That replaces the default line (existing `linesFor` rule), so the result is `stop:'hard'`.
    - `a default pass from the last window does not apply` (Review Focus 5): the pass `resetsAt` is more than 5 min before the current `resetsAt` → `stop:'default'`.
    - `the unconfirmed band is not passed`: a lastKnown 90, no fresh reading, and a default pass → `stop:'hard'`, `cause:'unconfirmed'`.
    - `credit verdicts carry their cause`: tripwire tripped → `cause:'tripwire'`; cap reached → `'budget'`; spend unknown at 98 → `'unconfirmed'`.
  - **session.test.js:** `applyContinue copies default` → `passes.seven_day.default === true`, `upTo === null`.
  - **cli.test.js:** `continue passes the default 95% stop and says the tripwire still applies`:
    1. a credits-on fixture at 96 weekly (`at96`);
    2. a PreToolUse for s1 is blocked;
    3. typed `/credit-guard:continue` has a reason matching `/continuing past the default weekly stop \(95%\) in this session until it resets .* The credit tripwire still stops at the first cent spent\./`;
    4. the next PreToolUse for s1 gives `''`.

- [ ] **Step 2: Run the targeted tests.** Expected: FAIL.

- [ ] **Step 3: Implement**
  - In `decideCore`, filter `view.lines` before `hardByKey`: drop a default line when `linePassed(view.passes?.[l.key], l, effectiveWindow(...))`. A dropped default line produces no unconfirmed band; the user has passed it.
  - `recordAskStop` records when `d.stop` is `'ask'` or `'default'`.
  - `passText(key, value, budget, isDefault)`: for a default, `the default ${label(key)} stop (${value}%)`.
  - `runContinue` appends ` The credit tripwire still stops at the first cent spent.` when any passed entry is a default and `state.creditsOn !== false`.
  - Update the three existing decide.test.js expectations that end in `To override, start Claude Code with USAGE_GUARD_OFF=1.`: the message now ends at `Work stopped.` (the way out is added in Task 4). Remove the `OVERRIDE` constant.

- [ ] **Step 4: Run `node --test`.** Expected: all pass.

---

### Task 4: Every stop names its way out, and `ack` can be typed

**Files:**
- Modify: `usage-guard.js` (`continueHint` → `wayOut(ctx, e)`, `ackMode` → `runAck(ctx)`, `typedCommand` `ack`)
- Test: `test/cli.test.js`

**Interfaces:**
- Consumes: `d.stop`, `d.cause`, `d.line`, `d.reached` from Task 3.
- Produces:
  - `wayOut(ctx, e) -> string`, starting with a space and appended to every block message.
  - `runAck(ctx) -> Promise<{text, exitCode}>`. `ackMode` prints it (stdout on 0, stderr on 1, text as today). A typed `ack` returns it through `blockOutput`.

**Exact copy:**
- `<cont>` is ` Type /credit-guard:continue to use the rest in this session, or /credit-guard:off to pause the guard.`
  - In plugin mode it is followed by ` (In a terminal: <continueCommand>.)`.
  - Outside plugin mode, `<cont>` is ` To use the rest in this session, run <continueCommand> in a terminal, or type /credit-guard:off.`
  - A reached key other than five_hour/seven_day adds ` Or switch model with /model.`
- Text appended per stop:

| Stop | Text appended |
|---|---|
| `ask`, `default`, `budget-session` | `<cont>` |
| `cause:'line'` with `stop:'hard'` | ` To change it, type /credit-guard:limit <meter> off --hard (or a higher number), or /credit-guard:off.` (`<meter>` is `5h`, `week` or the model key) |
| `tripwire` | ` Check your spend, then type /credit-guard:ack (in a terminal: <ackCommand>). Or /credit-guard:off.` |
| `budget` | ` Raise it with /credit-guard:limit credits <dollars>, or type /credit-guard:off.` |
| `unconfirmed` | ` It clears when usage can be read again. /credit-guard:off pauses the guard.` |

- The tripwire message in decide.js drops its own `Run "<ack>" to resume.` sentence, because `wayOut` now carries it.

- [ ] **Step 1: Write failing tests** in cli.test.js:
  - `each stop names its way out`, one sub-case per row:
    - ask (`limit 5h 10`) → `/Type \/credit-guard:continue .* or \/credit-guard:off/`;
    - user hard (`limit 5h 10 --hard`) → `/\/credit-guard:limit 5h off --hard/`;
    - tripwire (reuse the `tripwire end-to-end` setup) → `/type \/credit-guard:ack/`;
    - credit budget (`limit credits 35` with a fixture over the cap) → `/Raise it with \/credit-guard:limit credits/`;
    - unconfirmed (lastKnown 90, then fetch 500) → `/It clears when usage can be read again/`.
  - `a typed ack clears the tripwire without a model call`: a tripped state, then typed `/credit-guard:ack` → `decision:'block'`, reason `/tripwire cleared/`. The next UserPromptSubmit gives `''`.
  - Update the existing `an ask stop tells you how to continue…` regexes to the new copy.

- [ ] **Step 2: Run `node --test test/cli.test.js`.** Expected: FAIL.

- [ ] **Step 3: Implement** `wayOut` as above, and `runAck` from today's `ackMode` body.

- [ ] **Step 4: Run `node --test`.** Expected: all pass.

---

### Task 5: Version awareness and no runtime downgrade

**Files:**
- Modify: `lib/runtime.js` (`compareVersions`, `syncRuntime`)
- Modify: `usage-guard.js` (`ctx.version`; record `newestVersion`; hint on stops)
- Test: `test/plugin.test.js`, `test/cli.test.js`

**Interfaces:**
- Produces:
  - `compareVersions(a, b) -> -1 | 0 | 1`, numeric per dotted part; a missing or invalid value counts as `0.0.0`.
  - `syncRuntime(srcRoot, dataDir, version)` returns false without copying when the marker exists, `usage-guard.js` exists, and `compareVersions(version, marker) < 0`.
  - `ctx.version` is `io.version || packageVersion(__dirname)`.
  - `state.newestVersion` is a string.

- [ ] **Step 1: Write failing tests**
  - **plugin.test.js**
    - `compareVersions`: `('0.4.0','0.3.1') === 1`, `('0.3.10','0.3.9') === 1`, `('0.4.0','0.4.0') === 0`, `('x', '0.0.1') === -1`.
    - `syncRuntime never downgrades`: sync at '0.5.0', then call with '0.4.0' → returns false, and the marker still reads '0.5.0'. Calling with '0.6.0' → true.
  - **cli.test.js**
    - `an older hook says to reload`:
      1. state has `newestVersion:'9.9.9'`, with `limit 5h 10`;
      2. the stop reason ends with ` This session runs credit-guard <pkg version>, but 9.9.9 is installed: type /reload-plugins first.`;
      3. the hook does not lower `newestVersion`.
    - `a hook records its version when newer`: with an empty state, any PreToolUse leaves `readState(...).newestVersion === <pkg version>`.

- [ ] **Step 2: Run the targeted tests.** Expected: FAIL.

- [ ] **Step 3: Implement**
  - The `newestVersion` write goes in `hookMode` for UserPromptSubmit and PreToolUse only. It goes through `withLock(..., 500)` only when `compareVersions(ctx.version, state.newestVersion) > 0`.
  - The hint is appended after `wayOut`.

- [ ] **Step 4: Run `node --test`.** Expected: all pass.

---

### Task 6: Skills, docs and the 0.4.0 release

**Files:**
- Create: `skills/off/SKILL.md`, `skills/on/SKILL.md`
- Modify: `package.json`, `.claude-plugin/plugin.json` (0.4.0); `CHANGELOG.md`; `README.md`; `docs/reference.md`; `docs/how-it-works.md`
- Test: `test/docs.test.js`, `test/plugin.test.js`

- [ ] **Step 1: Write failing tests**
  - **docs.test.js:** rename the version test to `version 0.4.0 everywhere, with a changelog entry`.
    - It asserts 0.4.0 in both manifests and `## [0.4.0]` in the CHANGELOG.
    - The CHANGELOG 0.4.0 section matches `/\/reload-plugins/`.
    - The README matches `/\/credit-guard:off/` and `/\/credit-guard:on/`.
    - docs/reference.md matches `/newestVersion/` and `/paused/`.
  - **plugin.test.js:** `off and on skills exist and are user-only`. Each SKILL.md has `name: off` (or `on`) and `disable-model-invocation: true`, and its body tells the model not to run any command.

- [ ] **Step 2: Run them.** Expected: FAIL.

- [ ] **Step 3: Write**
  - **Skills**, modelled on `skills/continue/SKILL.md`. The text: the hook didn't receive the command, so nothing changed. The likely cause is a session started before an update, so suggest `/reload-plugins`. Alternatively, run `node "<guard folder>/usage-guard.js" off --all` in their own terminal. Don't run anything.
  - **README:**
    - "When a limit is reached": add `/credit-guard:off`, and that `continue` now passes the default 95% stops.
    - The commands table: add `off`, `on` and `ack` (now typeable).
    - The FAQ "How do I switch it off for a while?": lead with `/credit-guard:off`.
  - **docs/reference.md:** the commands, and the state fields `paused` and `newestVersion`.
  - **docs/how-it-works.md:** Continue (defaults now passable, what stays hard) and Defaults.
  - **CHANGELOG `## [0.4.0] - 2026-12-05`**
    - Added: off/on, typed ack, way-out messages, the reload hint.
    - Changed: continue passes the default stops; the OVERRIDE text is replaced.
    - Fixed: the runtime copy is no longer downgraded by an older session.
    - Note: "Run /reload-plugins in every session that was open during the update."
  - Bump both versions.

- [ ] **Step 4: Run `node --test`.** Expected: all pass. Then manual check (spec, "Manual check"):
  1. `/reload-plugins`;
  2. `/credit-guard:limit 5h 1`, then a prompt is stopped;
  3. `/credit-guard:off`, then the next prompt goes through;
  4. `/credit-guard:on`, then it is stopped again;
  5. remove the limit with `/credit-guard:limit 5h off`.

  Report the results to the author; they decide when to commit.
