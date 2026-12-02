# claude-credit-guard: design

Date: 2026-12-02. Status: approved by the author on 2026-12-02.

## Intent

Publish the author's working local guard (`~/.claude/hooks/usage-guard/`, design in `~/.claude/plans/2026-12-02-usage-guard-design.md`) as a public GitHub repo, so other people with the same problem can find it and use it.

**The problem.** A Claude Team or Enterprise seat sits in an org that has turned on usage credits (extra usage). When a member hits their 5-hour or weekly plan limit, Claude Code silently keeps going on paid credits. A member who isn't an org admin can't turn credits off. Some of them want Claude Code to stop at the limit and wait for the reset instead.

**Success** means that person finds the repo by searching for their problem and has the guard working in a few minutes. Stars, features and broad adoption are not the goal.

## Goals

1. A README that leads with the problem in the words such a user would search for ("usage credits", "extra usage", "Team seat", "not admin", "stop at limit"), then gives a quick start of three or four lines.
2. One-command install and uninstall that edit `settings.json` safely: back it up first, keep the user's other hooks, and be safe to run twice.
3. The same behaviour as the local guard:
   - blocks prompts and tool calls, subagents included, at 95% of either window;
   - trips on any rise in this month's credit spend, and stays tripped until `ack`;
   - stops when it can't confirm usage near the limit (the 85% band);
   - shows a status line.
4. **User-set limits** (see "User-set limits" below):
   - a cap for one session, set at launch, such as "this forgotten job may use 25 points of the 5-hour limit";
   - a monthly credit cap, such as "credits are fine, but stop at $35 spent this month".
5. Works on Windows and Linux (tested). On macOS the code is written and CI-tested with a mocked Keychain, but it is labelled "not tested on a real Mac" until someone confirms it.
6. Nothing personal in the repo: no user paths, no real spend figures, no org details.

## Non-goals

- claude.ai web, desktop or mobile.
- Changing org or billing settings.
- An npm package, a Claude Code plugin or a marketplace listing. A plugin manifest may come later (see Approaches).
- Migrating the author's own live guard to this version. That is a separate step after release.

## Anti-goals

- Printing, logging or sending the OAuth token anywhere except the pinned Anthropic endpoint, or refreshing the token.
- An install that loses or mangles the user's existing `settings.json`, hooks or status line.
- Claiming that macOS, Pro/Max seats or any other untested setup works.
- Blocking someone for long because a data source hiccupped (the existing fail-open rule away from the limit stays).

## Constraints

- Node 20 or newer, built-ins only, CommonJS, `node:test`. No dependencies, so there is nothing to `npm install`.
- The usage endpoint `GET https://api.anthropic.com/api/oauth/usage` is undocumented and can change without notice. The README says so and explains what the guard does when it breaks: it falls back to the status line, and credit protection is off.
- Claude Code may keep its config somewhere other than `~/.claude` (`CLAUDE_CONFIG_DIR`); the guard and the installer must honour it.
- The repo is built locally and is not pushed or made public until the author says so.
- The author must confirm their employment terms allow publishing it under their name. This is a gate before publishing, not before building.

## Approaches

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | The author's own small repo, written around the problem, with install and uninstall commands. | They maintain it, but it is ~1,000 lines with no dependencies. Fully under their control; the README can target the exact search terms. |
| B | Contribute the credit tripwire to `eliahuhorwitz/claude-usage-guard`. | Reuses an existing repo, but it has almost no audience, the change may not be accepted, and it loses the status line source and the subagent stop. |
| C | A Claude Code plugin. | Easier install, but plugin support for the status line is unclear and this guard relies on it. A plugin manifest can be added to A later. |

The author picked A.

**Prior art found (2026-12-02)**: at least eight repos named `claude-usage-guard`, all 0–1 stars. The README links the closest ones and states what this one does differently:

- trips on any credit spend, or caps credit spend at an amount the user sets;
- caps how much of the 5-hour or weekly limit one session may use;
- reads two sources, the status line and the endpoint;
- stops the main session after a subagent's tool call;
- fails closed near the limit;
- confirmed on a Team seat, where the docs mention status line rate limits only for Pro, Max and Ultra.

## What changes from the local guard

The core logic (`lib/decide.js`, `lib/sources.js`, `lib/state.js`, `lib/format.js`, the CLI modes) and its 54 tests are carried over. Changes:

1. **No hard-coded paths.**
   - The `ack` command shown in block messages is built from the script's real path at run time.
   - The config dir is `CLAUDE_CONFIG_DIR`, or `~/.claude` when that is unset.
2. **The endpoint is pinned (deferred minor M3).** The `USAGE_GUARD_ENDPOINT` override is removed, so the token can only go to `api.anthropic.com`. In-process tests inject `fetchImpl`. Tests that spawn the script preload a fetch stub with `node --require test/helpers/no-network.js`. No environment flag can turn the network off or redirect it.
3. **Where the token comes from.** The token source is chosen by platform:
   - **Windows and Linux:** `<config dir>/.credentials.json`, the same as now.
   - **macOS:** the Keychain item `Claude Code-credentials`, read with `security find-generic-password -s "Claude Code-credentials" -w`.
     - The call uses `execFile`, so no shell is involved, with a 2 s timeout.
     - Its output is parsed in memory and never logged.
     - The file is still tried first when it exists.
   - The `security` call is injected, so tests can mock it.
   - **When no token is available** (`no-credentials` or `bad-credentials`), the guard runs on the status line alone. The status line then shows `credits: off (no token)`, and the guard warns once per session that credit protection is off. This warning is new: today the guard warns only when a window's data is missing. `token-expired` is normal and short-lived, because Claude Code refreshes the token on its next call, so it gets no such warning.
   - **The token-error exception stays.** With a token error the guard blocks only at the real threshold (95%), not at the 85% band, so it can't lock someone out for days. The README states the 85% band with that exception.
4. **The status line wraps an existing one.**
   - If the user already has a `statusLine`, install saves the whole original object (command, padding and any other fields) in `config.json` as `statusline_original`, and its command as `statusline_passthrough`. The guard then sets itself as the status line.
   - At run time the guard pipes the same stdin to the user's command (with a 1 s timeout) and prints that output followed by ` · ` and the guard's own segment.
   - Uninstall puts the original `statusLine` object back, or removes the key if there was none.
5. **Install and uninstall**, run as `node install.js` and `node install.js --uninstall`.
   - **Copying files:** install copies `usage-guard.js`, `lib/` and `README.md` to `<config dir>/claude-credit-guard/`. Running it again over an existing install updates the code and keeps `config.json` and `state.json`. The cloned repo can then be deleted.
   - **Backup:** install backs up `settings.json` to `settings.json.bak-credit-guard-<timestamp>`.
   - **Hooks:**
     - Install adds a separate hook group for each of `UserPromptSubmit`, `PreToolUse` (matcher `*`) and `PostToolUse` (matcher `*`), each with a 10 s timeout.
     - Each group runs `node "<install dir>/usage-guard.js" hook`.
     - Entries are found by that command string. That keeps a second install from adding duplicates and lets uninstall remove exactly the guard's entries.
   - **Status line:** install sets the status line to the guard, wrapping any existing one (item 4).
   - **Bad settings:** install refuses to touch a `settings.json` that isn't valid JSON and says why.
   - **Uninstall:** removes the guard's hook entries, restores the status line, and deletes the install folder. Other entries and the backups stay.
   - **Round trip:** after install then uninstall, `settings.json` is equal as JSON to the original. Groups or event keys that only the guard added are removed. The file is written with the indent and line endings it was read with, but key order and spacing are not kept byte for byte.
   - **Output:** both commands print what they changed, plus the `status` command to check the result.
6. **Small fixes from the local ledger:**
   - **M2:** a session releases the lock only if it still owns it.
   - **M5:** the log is capped at 256 KB, keeping one `.1` file. Leftover `*.tmp` files older than an hour are removed when state is written.
   - M1, M4 and M6 are listed as known limitations in the README.
   - The ledger with M1–M6 is `~/.claude/plans/2026-12-02-usage-guard-progress.md` ("Deferred minors").
7. **Test data.** The fixture uses made-up numbers: credits `1250` of `4000` cents, 5-hour `12.3%`, weekly `33.7%`. Its dates are moved, and none of the author's real values remain.
8. **Rename.** The repo and folder become `claude-credit-guard`. The environment variables `USAGE_GUARD_OFF`, `USAGE_GUARD_DIR` and `USAGE_GUARD_TZ` keep their names, so the author's habits carry over. The messages still start with "Usage guard:".

## User-set limits

Both limits are optional. With neither set, the guard behaves as described above.

### Session cap

**Why.** The author sometimes starts a long job and forgets it. That job should only be able to use part of the 5-hour limit, say 20–30%, and leave the rest for their own work.

**Setting it.** Use environment variables at launch, for example `USAGE_GUARD_SESSION_5H=25 claude ...`. `USAGE_GUARD_SESSION_WEEK=10` works the same way for the weekly window.
- Each value is a number of percentage points, greater than 0 and at most 100. A value outside that range is ignored, and the guard warns once.
- Hooks and the status line inherit Claude Code's environment, so only that session is capped. The live check confirms the inheritance.

**What it counts (the author picked this).** The budget counts everything the account uses from the moment the session starts, including use by the author's other sessions. Anthropic reports only one percentage per account. This count is exact with the data the guard already has, and it never lets the job use more than allowed. The cost is that the job may stop early when other sessions are busy too. Estimating the job's own share from its token count was the rejected alternative.

**How it works:**
- **Baseline.** The first time a hook runs for a `session_id` with a cap set, the guard records that window's current value (the higher of the fresh readings) and its `resetsAt` under `state.sessions[session_id]`. If no value is known yet, the baseline is set from the first known reading.
- **Stop.** The guard blocks that session when `current − baseline ≥ cap`. The block uses the same block JSON as now. Subagents are expected to carry the parent's `session_id`, so they are stopped too; the live check confirms this.
- **Who records the baseline.** Only hooks do. The status line only reads it and shows `(session: not started)` until a hook has run. Recording waits up to 500 ms for the lock. If the lock is still busy, that call skips the session cap check and allows; the next hook records it.
- **New window.** When a reading shows a `resetsAt` more than 5 minutes later than the baseline's, the window has reset. The baseline becomes the first reading this session sees in the new window, with the new `resetsAt`. The job therefore gets a fresh budget in each window, counted from when it is next active.
  - A job running across the reset sees the new window within seconds, so its baseline is close to 0.
  - A job resumed hours later starts from the value at that point. It is not blocked by what other sessions used before it resumed.
  - Counting across windows, or from 0, was rejected because either would block a job the author resumes the next day.
- **No reset time, or the value falls.** If a reading has no `resetsAt`, or `current < baseline`, the guard rebases to the current value. A negative count never happens.
- **Other limits still apply.** The cap only adds a stop for that session; the global thresholds and the credit rules still apply to it. Other sessions are unaffected.
- **No data.** When the window's value is unknown, the session cap doesn't decide; the existing no-data rules apply.
- **Clean-up.** Session entries not seen for 8 days are dropped, and at most 50 are kept.
- **Getting past a stop.** Resuming without the variable (`claude --continue`) removes the cap. The README says so.

**Status line**, for example `5h 41% (session +18/25)`. The status line input includes `session_id`, so it can show this session's own count.

**Stop message**, for example `Usage guard: this session's 5-hour budget is used up (25.4 of 25 points since it started). Resets Mon 7 Dec 15:59.`

### Monthly credit cap

**Why.** Some users accept spending some credits but want a ceiling.

**Setting it (the author picked this).** One monthly ceiling for all sessions, in `config.json`: `{"credit_cap_usd": 35}`.
- It compares with `extra_usage.used_credits`, which is the member's total spend for the month so far. The cap is therefore a total ("stop at $35 spent this month"), not an extra allowance on top of what's spent. The README gives an example to make this clear.
- When the monthly figure falls, at the start of a new month, work is allowed again.

**How it works:**
- **Stop.** Block when `used_credits ≥ (credit_cap_usd − credit_cap_margin_usd) × 100` (cents). The margin defaults to $0.50 and covers one turn of overshoot plus the 30-second refresh gap.
- **The tripwire is off while a cap is set.** `ack` then reports that there is nothing to clear.
- **The 95% plan stops are off by default while a cap is set**, because credits are only spent past 100% and the cap would otherwise never be reached. The 85% no-data band goes with them. Setting `threshold_five_hour` or `threshold_seven_day` explicitly in `config.json` turns that stop back on. `loadConfig` must tell an explicit value apart from a default.
- **Spend unknown near the limit.**
  - **When it blocks:** credit data is unknown or stale (no endpoint reading newer than `stale_s`, or a token error), and either window's last known value is at least 98%. The message is "can't confirm credit spend".
  - **Below 98%:** allow, and warn as now.
  - **Windows that have reset:** a last known value whose `resetsAt` has passed is ignored, using the same rule the code applies today.
  - **Token errors:** the line moves from 98% to 100%. A blocked prompt makes no API call, so Claude Code never refreshes the token, and blocking earlier could lock the user out until the window resets. At 100% every call is paid from credits, so the guard blocks even then. The message names `USAGE_GUARD_OFF=1` as the way out.
- **Credits off.** When `extra_usage.is_enabled` is false, the cap has no effect, and Anthropic's own limit stops work at 100%.
- **Each window decides alone.** The 95% stop and the 85% no-data band are switched off or back on per window. Setting only `threshold_five_hour` brings back the 5-hour stop and its band; the weekly ones stay off.
- **Tripwire state while a cap is set.** The guard ignores the tripped flag but keeps updating the baseline. Removing the cap later therefore doesn't trip on an old baseline.

**Status line**, for example `credits $27.10/$35 cap`.

**Stop message**, for example `Usage guard: monthly credit cap reached ($34.62 of $35, stop at $34.50). Work stopped until your monthly credits reset.`

### New settings

| Where | Name | Default |
|---|---|---|
| env | `USAGE_GUARD_SESSION_5H`, `USAGE_GUARD_SESSION_WEEK` | unset |
| config.json | `credit_cap_usd` | unset (tripwire mode) |
| config.json | `credit_cap_margin_usd` | 0.5 |
| config.json | `credit_unknown_block_pct` | 98 |

## Repo layout

```text
README.md          problem first, quick start, how it works, limits, known limitations, prior art, uninstall
LICENSE            MIT, copyright trungjason
install.js         install / --uninstall
usage-guard.js     CLI: statusline | hook | ack | status
lib/               config, state, sources, decide, format, settings (the settings.json edits, pure)
test/              node:test suites incl. install/uninstall against a temp config dir
.github/workflows/test.yml   node --test on ubuntu, windows, macos × Node 20, 22
docs/superpowers/specs/      this design
```

## README must say

- **What it can't stop:** a plain-text reply has no tool calls, so the guard can't interrupt it, and one turn can overshoot the limit. That is why it stops at 95%.
- **Scope:** it guards only Claude Code on this machine, not claude.ai or the user's other devices.
- **The endpoint:** the token goes only to Anthropic's own `/api/oauth/usage` endpoint, the same one Claude Code's `/usage` command reads. The endpoint is undocumented and may change.
- **Where it was tested:** Windows on a Team seat. Linux in CI only. macOS untested on a real Mac. Reports from other setups are welcome.
- **Usage commands:** `ack`, `status` and the `USAGE_GUARD_OFF=1` override.
- **The two user-set limits,** with an example of each:
  - The session cap counts all use by the account since the session started, so the job may stop early when other sessions are busy.
  - The credit cap is a monthly total.
  - Setting a credit cap turns off the 95% stops.
- **Tuning:** the settings available in `config.json`.

## Verification

- All carried-over tests pass, plus new tests for:
  - token source per platform, with the file and the mocked Keychain;
  - the no-token fallback;
  - status line passthrough, including a user command that times out;
  - install and uninstall against a temp `CLAUDE_CONFIG_DIR`:
    - a fresh install;
    - an existing status line;
    - existing hooks left intact;
    - a second install that doesn't duplicate;
    - an uninstall that restores the original exactly;
    - invalid JSON refused;
  - log rotation;
  - lock ownership;
  - session cap:
    - the baseline is set on first sight, or later when no value is known yet;
    - a block at exactly the cap;
    - a new window resets the baseline to 0, with 5-minute tolerance on `resetsAt`;
    - other sessions are not blocked;
    - an invalid env value is ignored with a warning;
    - pruning;
    - the status line text;
  - credit cap:
    - a block at the cap minus the margin;
    - work allowed again after the monthly figure falls;
    - the tripwire and the 95% stops are off in cap mode, and an explicit threshold turns its stop back on;
    - unknown spend blocks at 98% or above and allows below it;
    - `ack` in cap mode.
- **CI** is green on the three operating systems.
- **A live check on this Windows machine** leaves the author's real setup untouched:
  - Install into a throwaway `CLAUDE_CONFIG_DIR` (it contains only a `settings.json`), run `status`, and feed hook JSON to the installed script with a temporary low threshold to see a block. Then uninstall and compare the settings.
  - Run one `claude -p` with the author's normal login, `--settings` pointing at a temp file that wires the installed guard, and the low threshold. The prompt must be blocked at `UserPromptSubmit`, so it spends no usage.
  - Run one `claude -p` with `USAGE_GUARD_SESSION_5H=10`, wired the same way. `state.json` must show a baseline for that session, which confirms that hooks inherit the variable. If they don't, the session cap needs another way to be set (a `cap` command keyed by session id), and the author is told before building it.
  - In that run, have Claude start one subagent that makes a tool call. The log must show the subagent's hook with the parent's `session_id`.
  - Run `claude -p --resume <id>` with the variable set. Note whether the `session_id` stays the same.
  - If either id changes, the README says what that means: a resumed or forked session starts a new budget.
  - Credentials are never copied into a temp directory.
- **No personal data:** the public identity is the GitHub handle `trungjason` (LICENSE, clone URL). `test/privacy.test.js` checks the whole repo, `docs/` included, for author paths, real spend figures and work identity.

## Left to the builder

- The exact README wording and section order, within "README must say".
- The internal split of `lib/settings.js` and of the install output text.
- Whether `status` gains a short human-readable form next to the JSON.

## Calls made by Claude, not the author (check these)

- Install copies the files into `<config dir>/claude-credit-guard/`; the guard doesn't run from the cloned repo.
- An existing status line is wrapped, not replaced and not skipped.
- macOS reads the token from the Keychain; the item name comes from prior art and hasn't been tested.
- With no token the guard keeps running on the status line alone and warns, rather than refusing to install.
- The endpoint override is removed entirely.
- Node 20 or newer; CI on three operating systems.
- MIT licence. The env var names and the "Usage guard:" message prefix stay as they are.
- This design sits in the repo but is not committed until the author asks.
- Session cap: set through environment variables; percentage points, not a percentage of the remaining limit; a fresh budget each window; a 5-minute tolerance on `resetsAt`; prune after 8 days, keep at most 50; resuming without the variable removes the cap.
- Credit cap: a $0.50 margin; the tripwire and the 95% stops are off while a cap is set unless thresholds are set explicitly, decided per window; unknown spend blocks at 98% or above, and at 100% with a token error.
- Session cap, after the second review:
  - On a new window the baseline is the session's first reading in that window, not 0.
  - A missing reset time or a falling value rebases.
  - Only hooks record the baseline, waiting up to 500 ms for the lock.
