# claude-credit-guard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Port the author's working local usage guard into a public-ready repo, with install and uninstall, macOS token support, status line wrapping, a per-session usage cap and a monthly credit cap.

**Architecture:** One Node CLI (`usage-guard.js`) with modes `statusline | hook | ack | status`, wired into Claude Code through `settings.json` hooks and the status line.
- Pure decision logic lives in `lib/decide.js` and `lib/session.js`.
- I/O lives in `lib/sources.js`, `lib/state.js` and `lib/passthrough.js`.
- `install.js` edits `settings.json` through the pure functions in `lib/settings.js`.

**Tech Stack:** Node ≥ 20, built-ins only, CommonJS, `node:test`. No dependencies.

**Spec:** `docs/superpowers/specs/2026-12-02-claude-credit-guard-design.md` (approved 2026-12-02). Read it before any task.

**Source to port:** the author's local guard in `~/.claude/hooks/usage-guard/` (live, 54 tests). Never modify it, and never copy its `state.json`, `usage-guard.log`, `config.json` or `SPIKE.md`.

## Global Constraints

- Node ≥ 20, no dependencies, CommonJS, `node:test`. `package.json` holds only `name`, `version`, `license`, `engines` and `scripts.test` (`node --test`).
- The endpoint is pinned to `https://api.anthropic.com/api/oauth/usage`, and no environment variable may change it.
- The token is never printed, logged, cached in state or refreshed. `lib/sources.js` must keep passing the existing "never prints anything" test.
- The config dir is `CLAUDE_CONFIG_DIR`, or `~/.claude` when unset. The install dir is `<config dir>/claude-credit-guard/`.
- These env names stay: `USAGE_GUARD_OFF`, `USAGE_GUARD_DIR`, `USAGE_GUARD_TZ` and `USAGE_GUARD_CREDENTIALS` (test-only, kept). The new ones are `USAGE_GUARD_SESSION_5H` and `USAGE_GUARD_SESSION_WEEK`. Every message starts with `Usage guard:`.
- No personal data:
  - The public identity is `trungjason`.
  - `test/privacy.test.js` must pass: no author paths, real spend figures or work identity anywhere in the repo, `docs/` included.
  - Use the synthetic fixture values from Task 1.
- Commits are local only. Nothing is pushed and no GitHub repo is created; publishing is a separate step the author starts.
- Every task ends with `node --test` fully green.

## Review Focus

1. **A `settings.json` with an unexpected shape:**
   - `hooks` is not an object, an event value is not an array, or a group has no `hooks` array.
   - Install must refuse with a message naming the problem and leave the file untouched.
   - Test in Task 7.
2. **An install dir with spaces or Windows backslashes.** The hook command must use forward slashes and quote the path, and it must still match on uninstall. Test in Task 7.
3. **A credit cap below what is already spent this month** (cap $10, spent $12.50). It must block at once with the cap message, and `status` must show it. Test in Task 4.
4. **A wrapped status line command that prints several lines or ANSI colour codes.** The guard's segment is appended to the last line, and nothing else changes. Test in Task 6.
5. **The same window with `resetsAt` jitter.** The status line has seconds and the endpoint has microseconds, so a difference under 5 minutes must not count as a new window and must not reset the session baseline. Test in Task 5.

---

### Task 1: Port, scrub and pin

**Files:**
- Create (copy from source): `usage-guard.js`, `lib/{config,state,sources,decide,format}.js`, `test/{cli,decide,sources,state}.test.js`
- Create: `test/fixtures/endpoint-sample.json`, `test/helpers/no-network.js`, `package.json`, `.gitignore`, `LICENSE`
- Modify: `lib/config.js`, `lib/decide.js`, the four test files

**Interfaces:**
- Produces:
  - `paths(env) → {dir, configDir, config, state, lock, log, credentials}`, with no `endpoint` key. `configDir = env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')`.
  - `ackCommand() → string`, exported from `lib/decide.js`. It returns `node "<abs path of usage-guard.js with forward slashes>" ack`.
  - `ENDPOINT` stays exported from `lib/config.js`. `refreshIfNeeded` passes `ENDPOINT` to `fetchUsage` directly.

- [ ] **Step 1: Copy the files.** Copy the listed files from the source into the repo. Then run `node --test`.
  - Expected: 54 pass, because they still use the old fixture and the old env names.
- [ ] **Step 2: Write `test/fixtures/endpoint-sample.json`.**
  ```json
  {"five_hour":{"utilization":13.0,"utilization_precise":12.3,"resets_at":"2026-12-02T07:00:00.000000+00:00"},
   "seven_day":{"utilization":34.0,"utilization_precise":33.7,"resets_at":"2026-12-07T09:00:00.000000+00:00"},
   "extra_usage":{"is_enabled":true,"monthly_limit":4000,"used_credits":1250.0,"utilization":31.25,"currency":"USD","user_disabled":false,"spend_limit_reached":false}}
  ```
  Delete `endpoint-2026-12-02.json`. In all tests:
  - Point the fixture loaders at the new file.
  - Replace every reference to the author's real values:

    | Old value | New value |
    |---|---|
    | the author's real `used_credits` | `1250` |
    | the same value + 0.3 | `1250.3` |
    | `2590` | `1258` |
    | `2600` | `1268` |
    | `5.1` | `12.3` |
    | `40.2` | `33.7` |
    | the author's real spend in dollars | `$12.50` |
    | `$25.90` | `$12.58` |

  - The status line assertion becomes `'5h 12% · wk 34% · credits $12.50/$40.00'`.
  - The tripwire message assertion becomes `` `Usage guard: usage credits rose from $12.50 to $12.58. Work stopped. Run "${ackCommand()}" to resume.` ``.
- [ ] **Step 3: Add the network-pinning tests (failing).** In `test/state.test.js` add:
  - `test('paths has no endpoint override', …)`, asserting `paths({USAGE_GUARD_ENDPOINT:'http://evil/'}).endpoint === undefined`.
  - `test('paths honours CLAUDE_CONFIG_DIR', …)`, asserting that `paths({CLAUDE_CONFIG_DIR:'/x/cfg'}).credentials` equals `path.join('/x/cfg','.credentials.json')` and `.configDir === '/x/cfg'`.

  In `test/decide.test.js` add:
  - `test('ackCommand points at this repo', …)`, asserting `/^node ".*\/usage-guard\.js" ack$/` and no backslash.

  Run `node --test`. Expected: these 3 FAIL.
- [ ] **Step 4: Make them pass.**
  - Change `paths` and add `ackCommand` as described in Interfaces.
  - Remove `USAGE_GUARD_ENDPOINT` from `lib/config.js` and from `setup()` in `test/cli.test.js`.
  - Create `test/helpers/no-network.js`, which sets `globalThis.fetch = async () => { throw new TypeError('network disabled in tests'); }`.
  - Spawned tests (`spawned process works`, `I3`) run `[ '--require', path.join(__dirname,'helpers','no-network.js'), SCRIPT, mode ]`.
  - Add `.gitignore`: `state.json*`, `*.log*`, `*.tmp`, `refresh.lock`, `node_modules/`.
  - Add the MIT `LICENSE` with `Copyright (c) 2026 trungjason` and `package.json`.
- [ ] **Step 5: Verify.** Run `node --test`; expected 57 pass. Run the personal-data grep from Global Constraints; expected no output.
- [ ] **Step 6: Commit.**
  ```bash
  git add -A && git commit -m "feat: port usage guard with pinned endpoint and synthetic fixtures"
  ```
  The repo has no secrets at this point. Confirm `git status` lists only the files above and `docs/`.

### Task 2: Token source per platform and the no-token mode

**Files:**
- Modify: `lib/sources.js`, `lib/decide.js`, `lib/format.js`, `usage-guard.js`
- Test: `test/sources.test.js`, `test/decide.test.js`, `test/cli.test.js`

**Interfaces:**
- Consumes: `paths()` from Task 1.
- Produces:
  - `readToken(credPath, nowMs, opts = {}) → {token} | {error}`, where `opts = {platform = process.platform, keychain = defaultKeychain}`.
  - `defaultKeychain() → string | null` runs `execFileSync('security', ['find-generic-password','-s','Claude Code-credentials','-w'], {encoding:'utf8', timeout:2000, stdio:['ignore','pipe','ignore']})`. It returns `null` on any throw.
  - `main(argv, io)` accepts `io.platform` and `io.keychain` and passes them through `ctx` to `readToken`.
  - `NO_TOKEN_ERRORS = new Set(['no-credentials','bad-credentials'])`, exported from `lib/decide.js`.

- [ ] **Step 1: Failing tests in `sources.test.js`:**
  - `readToken uses the file first on darwin`: a file exists and `keychain` would throw, so the result is the file token and `keychain` is not called.
  - `readToken falls back to the Keychain on darwin`: no file; `keychain: () => JSON.stringify({claudeAiOauth:{accessToken:'kc', expiresAt: NOW+1e6}})` gives `{token:'kc'}`.
  - `readToken Keychain miss`: `keychain: () => null` gives `{error:'no-credentials'}`.
  - `readToken never calls the Keychain on linux or win32`.
- [ ] **Step 2: Failing tests in `decide.test.js`:**
  - `no-token warns that credit protection is off`: `lastError = 'no-credentials'` with fresh status line readings at 40% gives `{verdict:'allow', warn:'Usage guard: no login token found (no-credentials); credit protection is off. Plan limits still apply through the status line.'}`.
  - `token-expired gets no no-token warning`: same input with `'token-expired'` gives `warn === undefined`.
- [ ] **Step 3: Failing test in `cli.test.js`:**
  - `statusline shows credits off with no token`: there is no credentials file, `platform:'linux'`, and the status line stdin has `rate_limits`. stdout ends with `· credits: off (no token)`.
  - All existing `run()` calls pass `platform:'linux'`.
- [ ] **Step 4: Run.** `node --test`; expected: the new tests FAIL.
- [ ] **Step 5: Implement.**
  - `readToken` reads the file first. Only on `darwin`, when the file is missing, it parses the Keychain output with the same `claudeAiOauth` rules.
  - The decide warning applies only when the verdict is allow and no other warning is set. When another warning exists, join the two with a space.
  - `statusLineText` prints `credits: off (no token)` when `NO_TOKEN_ERRORS.has(state.lastError)`.
- [ ] **Step 6: Verify and commit.** `node --test`, all pass. Then `git commit -am "feat: macOS Keychain token source and no-token mode"`.

### Task 3: Lock ownership, log cap and tmp clean-up (M2, M5)

**Files:**
- Modify: `lib/state.js`
- Test: `test/state.test.js`

**Interfaces:**
- Produces:
  - `tryLock(lockFile, staleMs, nowMs)` is unchanged in shape. Its release function now reads the lock file and unlinks it only if the content equals this process's token, `${process.pid}:${random}`.
  - `log(file, line, maxBytes = 262144)`: before appending, if the file is larger than `maxBytes`, rename it to `file + '.1'`, replacing any existing `.1`.
  - `writeState(...)`: after a successful rename, it deletes `${file}.*.tmp` siblings older than 1 hour.

- [ ] **Step 1: Failing tests:**
  - `release does not remove a lock taken over by another process`: take the lock, overwrite its content with `'other'`, call release, and the file still exists.
  - `log rotates past maxBytes`: with `maxBytes = 100`, write 3 lines of 60 bytes. `.1` exists and the main file holds the last line only.
  - `writeState removes old tmp files`: create `state.json.999.tmp` with an mtime 2 hours ago. After `writeState`, it is gone, and a fresh `.tmp` from 1 minute ago is kept.
- [ ] **Step 2: Run, implement, run.** Expected first FAIL, then all pass.
- [ ] **Step 3: Commit.** `git commit -am "fix: lock ownership, log rotation and tmp clean-up"`.

### Task 4: Explicit config keys and the monthly credit cap

**Files:**
- Modify: `lib/config.js`, `lib/decide.js`, `lib/format.js`, `usage-guard.js` (ack mode)
- Test: `test/state.test.js` (config), `test/decide.test.js`, `test/cli.test.js`

**Interfaces:**
- Consumes: `effectiveWindow`, `TOKEN_ERRORS`, `dollars`.
- Produces:
  - `DEFAULTS` gains `credit_cap_usd: null`, `credit_cap_margin_usd: 0.5` and `credit_unknown_block_pct: 98`.
  - `loadConfig(dir)` accepts `credit_cap_usd` only as a finite number ≥ 0. It returns `cfg` with a non-enumerable `cfg.explicit: Set<string>` of the keys the file set validly. Ignore the non-numeric `statusline_passthrough` and `statusline_original` here; Task 6 reads them.
  - `capMode(cfg) → boolean` is `typeof cfg.credit_cap_usd === 'number'`.
  - `thresholdFor(cfg, w) → number | null`. It returns `null` (the stop is off) when `capMode(cfg)` and `!cfg.explicit.has(THRESHOLD_KEY[w])`.
  - `applyReading(state, reading, source, cfg = null)`. In cap mode the tripwire becomes `{baseline: used, tripped:false, from:null, to:null}` on every endpoint reading with credits.
  - `decide(state, cfg, nowMs, fmt)` keeps its signature. Cap-mode rules come first, then the per-window rules use `thresholdFor`. A `null` threshold skips both the window's stop and its 85% band.

**Cap-mode rules, in order** (these are the spec's "How it works"):
1. Ignore `tripwire.tripped`.
2. `fresh = readings.endpoint && nowMs - readings.endpoint.at <= stale_s*1000 && credits && typeof credits.used === 'number'`.
3. If `fresh && credits.enabled !== false && credits.used >= (cap - margin)*100`, block with:
   `` `Usage guard: monthly credit cap reached (${dollars(used)} of ${dollars(cap*100)}, stop at ${dollars((cap-margin)*100)}). Work stopped until your monthly credits reset.` ``
4. If `!fresh`:
   - The line is `100` when `TOKEN_ERRORS.has(lastError)`, else `credit_unknown_block_pct`.
   - For each window, take the higher of its `effectiveWindow` value (when known) and its `lastKnown` value (skipping a `lastKnown` whose `resetsAt` is ≤ now).
   - If either is ≥ the line, block with:
     `` `Usage guard: can't confirm credit spend (last seen ${pct.toFixed(1)}% of the ${LABEL[w]} limit, stop at ${line}%): ${lastError || 'no-data'}. Work stopped. ${OVERRIDE}` ``
5. Otherwise continue to the window rules.

- [ ] **Step 1: Failing config tests:**
  - `loadConfig marks explicit keys`: a file with `{"threshold_five_hour":90}` gives `cfg.explicit.has('threshold_five_hour')` true and `has('threshold_seven_day')` false.
  - `loadConfig rejects a negative credit cap`: `credit_cap_usd: -1` gives `null`.
- [ ] **Step 2: Failing decide tests,** with cap $35, margin 0.5 and `used` in cents:
  - `cap: 3449 allows, 3450 blocks` (message exactly as above: `$34.50 of $35.00, stop at $34.50`).
  - `cap below current spend blocks at once` (cap 10, used 1250). This is Review Focus 3.
  - `cap: monthly figure falls, so allow`.
  - `cap: tripwire tripped is ignored and its baseline follows used`.
  - `cap: 99% weekly allows (95% stop off)`.
  - `cap: explicit threshold_five_hour 95 blocks the 5-hour window at 96%, weekly 99% still allowed`.
  - `cap: credits stale and weekly last known 98 blocks; 97.9 allows with the existing warning`.
  - `cap: token-expired with 99 allows, with 100 blocks`.
  - `cap: lastKnown 99 whose window has reset does not block`.
  - `cap: credits disabled, so no cap block`.
- [ ] **Step 3: Failing cli tests:**
  - `ack in cap mode` prints `Usage guard: a credit cap is set, so there is no tripwire to clear.` and exits 0.
  - `statusline in cap mode` ends with `credits $12.50/$35.00 cap`.
  - `status in cap mode` shows the cap block when the cap is below the spend.
- [ ] **Step 4: Run, implement, run.** FAIL first, then all pass. `ackMode` checks `capMode(cfg)` before refreshing.
- [ ] **Step 5: Commit.** `git commit -am "feat: monthly credit cap"`.

### Task 5: Session cap

**Files:**
- Create: `lib/session.js`
- Modify: `usage-guard.js` (hook and statusline modes), `lib/format.js`, `lib/state.js` (`defaultState().sessions = {}`; `readState` merges `sessions` when it is an object, else `{}`)
- Test: `test/session.test.js`, `test/cli.test.js`

**Interfaces:**
- Consumes: `effectiveWindow`, `LABEL` and `WINDOWS` from `lib/decide.js`; `withLock` in `usage-guard.js` (its `waitMs` parameter exists).
- Produces (all pure, in `lib/session.js`):
  - `parseSessionCaps(env) → {caps:{five_hour:number|null, seven_day:number|null}, invalid:[{name, value}]}`. A value counts only if it is a finite number with `0 < v ≤ 100`.
  - `updateSession(state, id, caps, cfg, nowMs) → state`. It sets `state.sessions[id].lastSeenAt = nowMs` and maintains `{base, resetsAt}` per capped window, then prunes.
  - `sessionVerdict(state, id, caps, cfg, nowMs, fmt) → {verdict:'allow'} | {verdict:'block', message}`.
  - `sessionSummary(state, id, caps, cfg, nowMs) → {five_hour, seven_day}`, each `{used, cap} | 'not-started' | null`. The status line uses it.
  - `RESET_TOLERANCE_MS = 300000`, `SESSION_TTL_MS = 8*86400000`, `MAX_SESSIONS = 50`.

**Baseline rules per capped window `w`** (`eff = effectiveWindow(state, w, cfg, nowMs)`):
- If `eff.status !== 'known'`, leave the entry as it is.
- If there is no entry, set `{base: eff.pct, resetsAt: eff.resetsAt}`.
- New window: if both `resetsAt` are non-null and `eff.resetsAt - entry.resetsAt > RESET_TOLERANCE_MS`, or the entry's is null and eff's is not, set `{base: eff.pct, resetsAt: eff.resetsAt}`.
- Falling: if `eff.pct < entry.base`, set `base = eff.pct`, keeping `resetsAt`. A null `resetsAt` alone never rebases. This is a refinement of the spec's "no reset time … rebases", made so that a missing `resetsAt` can't disable the cap.
- Prune: drop entries with `lastSeenAt` older than `SESSION_TTL_MS`, then keep the newest `MAX_SESSIONS`.

**Block message:**

`` `Usage guard: this session's ${LABEL[w]} budget is used up (${used.toFixed(1)} of ${cap} points since it started). Resets ${fmt(eff.resetsAt)}. Work stopped. To continue without the cap, resume without ${w === 'five_hour' ? 'USAGE_GUARD_SESSION_5H' : 'USAGE_GUARD_SESSION_WEEK'}.` ``

It blocks when `used = eff.pct - entry.base` is `>= cap`, and only when the entry's `resetsAt` matches `eff.resetsAt` within the tolerance.

**Hook mode wiring** (after `refreshIfNeeded`, before the warning):
1. Run `parseSessionCaps(ctx.env)`.
2. If any cap is set and there is a `session_id`, run `withLock(ctx, s => updateSession(s, sid, caps, cfg, now), 500)`.
3. If that returns `null`, skip the session check for this call.
4. Run `decide` first; if it blocks, return its block.
5. Otherwise, if the session baseline was recorded, run `sessionVerdict`.
6. If any env value is invalid, add `Usage guard: ignoring ${name}=${value} (must be a number above 0 and at most 100).` to the per-session warning.

**Status line:** for a capped window, append ` (session +${Math.round(used)}/${cap})`, or ` (session: not started)` when the session has no entry yet. Example: `5h 41% (session +18/25) · wk 34% · credits …`. The status line never writes `sessions`.

- [ ] **Step 1: Failing tests in `test/session.test.js`:**
  - `parseSessionCaps accepts 25 and rejects 0, 101, abc, empty`.
  - `baseline set on first sight`.
  - `baseline deferred while unknown, set on first known reading`.
  - `blocks at exactly the cap, allows just under`: base 20, cap 25; 44.9 allows and 45 blocks, with the message exactly as above.
  - `new window rebases to the first reading in it` (`resetsAt` +5h, pct 3, so base 3).
  - `resetsAt jitter under 5 minutes is the same window` (+59 s, so no rebase). This is Review Focus 5.
  - `falling value rebases; null resetsAt alone does not`.
  - `prune drops 8-day-old entries and keeps 50 newest`.
  - `other session ids are never blocked`.
- [ ] **Step 2: Failing cli tests:**
  - `hook blocks only the capped session`: env cap 25, session `s1` base 20, then a reading at 46. `s1` is blocked; `s2`, run without the env cap, is allowed.
  - `lock busy skips the session check and allows`: hold `refresh.lock`.
  - `invalid USAGE_GUARD_SESSION_5H warns once`.
  - `statusline shows session +n/cap and not started`.
- [ ] **Step 3: Run, implement, run.** FAIL first, then all pass.
- [ ] **Step 4: Commit.** `git add lib/session.js test/session.test.js && git commit -am "feat: per-session usage cap"`.

### Task 6: Status line passthrough

**Files:**
- Create: `lib/passthrough.js`
- Modify: `lib/config.js` (`loadConfig` returns `statusline_passthrough` when it is a non-empty string, else `null`), `usage-guard.js` (statusline mode)
- Test: `test/passthrough.test.js`

**Interfaces:**
- Produces:
  - `runPassthrough(command, stdin, timeoutMs = 1000, spawnImpl = spawnSync) → string | null`. It runs `spawnImpl(command, {shell:true, input:stdin, encoding:'utf8', timeout:timeoutMs, windowsHide:true})` and returns trimmed stdout. It returns `null` on error, timeout, a non-zero status or empty output.
  - `combine(userText, guardText) → string`. Without user text it returns the guard text. Otherwise it returns `userText.trimEnd()` with `' · ' + guardText` appended to its last line.

- [ ] **Step 1: Failing tests:**
  - `combine single line`.
  - `combine multi-line and ANSI keeps earlier lines and codes untouched` (Review Focus 4).
  - `runPassthrough returns stdout of a node -e echo command`.
  - `runPassthrough timeout returns null`: `node -e "setTimeout(()=>{},5000)"` with 200 ms.
  - `cli statusline with passthrough prints user text · guard text`.
- [ ] **Step 2: Run, implement, run.** FAIL first, then all pass. The statusline mode calls `runPassthrough` only when `cfg.statusline_passthrough` is set.
- [ ] **Step 3: Commit.** `git add lib/passthrough.js test/passthrough.test.js && git commit -am "feat: wrap an existing status line"`.

### Task 7: Install and uninstall

**Files:**
- Create: `lib/settings.js`, `install.js`
- Test: `test/settings.test.js`, `test/install.test.js`

**Interfaces:**
- Produces (pure, `lib/settings.js`):
  - `guardCommands(installDir) → {hook, statusline}`. They are `node "<installDir with / separators>/usage-guard.js" hook` and `… statusline`.
  - `validateShape(settings) → string | null`. It returns an error message, or `null` when the shape is fine.
  - `planInstall(settings, cmds, existingConfig) → {settings, config}`:
    - It adds one group per event: `UserPromptSubmit: {hooks:[h]}`, `PreToolUse: {matcher:'*', hooks:[h]}` and `PostToolUse: {matcher:'*', hooks:[h]}`, with `h = {type:'command', command: cmds.hook, timeout:10}`. It skips an event that already has a hook whose `command === cmds.hook`.
    - It sets `statusLine = {type:'command', command: cmds.statusline, padding: <original padding if any>}`.
    - If the old `statusLine` exists and is not the guard's, it saves the whole object as `config.statusline_original` and its `command` as `config.statusline_passthrough`. An existing saved original is never overwritten.
  - `planUninstall(settings, cmds, config) → settings`:
    - It removes hooks whose `command === cmds.hook`, then groups left empty, then event keys left empty, then `hooks` if it is empty.
    - It restores `config.statusline_original`, or deletes `statusLine` when there was none.
  - `detectFormat(text) → {indent, eol}` and `serialize(obj, fmt) → string`, which adds a trailing EOL.
- Produces (`install.js`):
  - `install({env, srcDir, nowMs}) → {lines: string[], exitCode}`.
  - `uninstall({env}) → {lines, exitCode}`.
  - The CLI is `node install.js [--uninstall]`.
  - `install` copies `usage-guard.js`, `lib/` and `README.md` with `fs.cpSync`, keeping `config.json` and `state.json`. It backs up to `settings.json.bak-credit-guard-<YYYYMMDD-HHMMSS>`, writes the settings and merges the config.
  - A missing `settings.json` counts as `{}`. Invalid JSON or a bad shape gives exit 1 with `claude-credit-guard: settings.json <reason>; nothing changed.`.
  - Both commands print each change and the check command `node "<installDir>/usage-guard.js" status`.

- [ ] **Step 1: Failing `test/settings.test.js`:**
  - `fresh install adds three groups and statusLine`.
  - `existing statusLine saved whole and wrapped` (with `padding: 2`).
  - `existing hooks are kept, in order`.
  - `second install is a no-op`, deep equal.
  - `round trip deep-equals the original` for three originals: empty, with a status line, and with other hooks in every event.
  - `validateShape rejects hooks:[]`, `PreToolUse:{}` and a group without `hooks` (Review Focus 1).
  - `guardCommands uses forward slashes and quotes a path with spaces` (`D:\\Tools\\A B\\.claude\\claude-credit-guard`), and `planUninstall` removes it (Review Focus 2).
  - `detectFormat keeps 4-space and CRLF`.
- [ ] **Step 2: Failing `test/install.test.js`,** using a temp `CLAUDE_CONFIG_DIR`:
  - `install copies files, backs up, writes settings`.
  - `reinstall keeps config.json and state.json`.
  - `invalid settings.json refused, file unchanged byte for byte`.
  - `uninstall restores settings, removes install dir, keeps backups`.
- [ ] **Step 3: Run, implement, run.** FAIL first, then all pass.
- [ ] **Step 4: Commit.** `git add install.js lib/settings.js test/settings.test.js test/install.test.js && git commit -m "feat: install and uninstall"`.

### Task 8: README and CI

**Files:**
- Create: `README.md`, `.github/workflows/test.yml`

- [ ] **Step 1: Write `README.md`.** Cover every bullet under the spec's "README must say", the two user-set limits with examples, the known limitations M1, M4 and M6, and prior art, in this order:
  1. The problem, using the search words from spec Goal 1.
  2. A quick start: `git clone https://github.com/trungjason/claude-credit-guard`, `node claude-credit-guard/install.js`, then the status check.
  3. How it works.
  4. Limits you can set.
  5. Commands.
  6. Config table, matching the spec's "New settings" plus the existing keys.
  7. What it can't do.
  8. Where it was tested.
  9. Prior art.
  10. Uninstall.
  11. Licence.
- [ ] **Step 2: Write `.github/workflows/test.yml`.**
  - Trigger: `push` and `pull_request`.
  - Matrix: `os: [ubuntu-latest, windows-latest, macos-latest]` × `node: [20, 22]`.
  - Steps: `actions/checkout@v4`, `actions/setup-node@v4`, `node --test`.
- [ ] **Step 3: Verify.** `node --test` all pass. The personal-data grep prints nothing. `node -e "require('./package.json')"` exits 0.
- [ ] **Step 4: Commit.** `git add README.md .github && git commit -m "docs: README and CI"`.

### Task 9: Live check on this machine (manual, run by the main session)

This task leaves the author's real `~/.claude/settings.json` and the live guard untouched. Don't set `USAGE_GUARD_DIR`, because the live guard reads it too.

- [ ] **Step 1: Install into a throwaway config dir.**
  - Set up `T=$(mktemp -d)` with `echo '{"statusLine":{"type":"command","command":"echo mine"}}' > $T/settings.json`.
  - Run `CLAUDE_CONFIG_DIR=$T node install.js`.
  - Expected: install dir created, backup present, `statusline_passthrough` is `echo mine`.
- [ ] **Step 2: Check status and a block.**
  - Run `USAGE_GUARD_CREDENTIALS=~/.claude/.credentials.json node $T/claude-credit-guard/usage-guard.js status`. Expected: real percentages, with `lastError` null.
  - Write `{"threshold_seven_day": 1}` to `$T/claude-credit-guard/config.json`.
  - Pipe `{"hook_event_name":"UserPromptSubmit","session_id":"live"}` to `… hook`. Expected: block JSON.
- [ ] **Step 3: One real `claude -p` run.**
  - Write `$T/wire.json` with the three hook groups pointing at `$T/claude-credit-guard/usage-guard.js`.
  - Run `USAGE_GUARD_CREDENTIALS=~/.claude/.credentials.json claude -p "hi" --settings $T/wire.json`, with the threshold still at 1.
  - Expected: the prompt is blocked with the guard's message, and no reply is generated.
- [ ] **Step 4: Session id checks** (this spends a little usage: one short run with `--model haiku`).
  - Restore `config.json` to `{}`.
  - Run `USAGE_GUARD_SESSION_5H=10 … claude -p "Use the Task tool to run a subagent that lists the current directory with Bash, then reply done." --settings $T/wire.json --model haiku --output-format json`.
  - Expected:
    - `$T/claude-credit-guard/state.json` has a `sessions` entry for that session id.
    - Add a temporary `log` line of `ev.session_id` and `ev.agent_id` in hook mode for this run only, then revert it. That line shows the subagent hook carrying the parent's `session_id`.
  - Then run `claude -p "done?" --resume <session_id> …` and note whether the id stays the same.
  - If hooks didn't receive the env var or the ids differ, stop and report to the author (see the spec, Verification).
- [ ] **Step 5: Uninstall and compare.**
  - Run `CLAUDE_CONFIG_DIR=$T node install.js --uninstall`.
  - Expected: `$T/settings.json` deep-equals the original, the install dir is gone and the backup is kept.
  - Delete `$T`.
- [ ] **Step 6: Record results.**
  - Put the outcomes of Steps 4–5 (env inheritance, subagent `session_id`, resume) in the README's "Where it was tested" section.
  - `git commit -am "docs: record live check results"`.
