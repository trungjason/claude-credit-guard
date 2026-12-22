# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [0.7.0] - 2026-12-22

> **After updating, type `/reload-plugins` in every session that was open during the update.**

### Changed

- **The reply to a `limit` command now says what the next prompt will really do.** It is worked out by the same code that stops work, so it takes into account a pause, `continue`, other limits, the session's model, Bedrock and the like, and figures that can't be read.
- **A limit you set again after `continue` applies again,** in every session it covers. Before, a lower or equal limit was ignored until the reset.
- **An ask limit now also stops when usage can't be read,** if the last figure of the running window had already reached it. `continue` works as usual.
- The built-in 95% stop is no longer called a hard stop, because `continue` gets past it.
- A session budget says how much is used and left.

### Added

- Notes when a limit can't do what you expect: another limit comes first, a budget is already spent or larger than what is left, credits are off, or the number is very low (`8` instead of `80`).
- `limits` and `doctor` mark each limit that is stopping work now, was passed with `continue`, or is never reached.
- The early warning covers credit budgets and session budgets. For a low limit it starts at half of it.
- More ways to write a limit: `80 %`, `5h=80`, `80 5h`, `5hour 80`, `credits 1,000`. A misspelt name gets a suggestion.
- `off` accepts `30 m`, `45 minutes` and `1.5h`. `set` accepts `yes`, `no` and `5%`.
- In `config.json` and the project file, `"5h": 80` and `"80%"` work.
- A launch variable the guard doesn't know, such as `USAGE_GUARD_LIMIT_5H`, is pointed out.

### Fixed

- **A new session budget set after `continue` never stopped anything** until the reset.
- After a window ended, replies and `limits` still showed its old figure.
- `continue` past two limits gave one reset time for both.
- 49.6% was shown as 50% next to a 50% limit that hadn't been reached.
- The status line showed your 99% limit when the built-in 95% stop came first.
- A credit budget was left out of `limits` while credits are off, or listed above "No limits set".
- Your own status line could disappear for a moment when its command doesn't read its input.
- `off 30` suggested `off --all`, which is more than was asked.
- Amounts under one cent were accepted and shown as $0.00.

## [0.6.0] - 2026-12-22

> **After updating, type `/reload-plugins` in every session that was open during the update.**

### Added

- **`/credit-guard:doctor`** says whether the guard is really protecting this session, and what to fix if not.
- **`/credit-guard:off 30m`** (or `2h`, `1d`): a pause that ends by itself.
- **An early warning** within 10 points of a limit, with the time you'll reach it at the current pace.
- **`/credit-guard:set`** changes settings, including `notify on` for a desktop notification when work stops.
- **A new status line**: the model name, bars and reset times. `/credit-guard:set style plain` brings the old one back.
- The guard reads usage through a company proxy (`HTTPS_PROXY`, `NO_PROXY`).

### Security

- **Claude could loosen the guard.** `limit … off`, a higher limit and `ack` worked from Claude's own shell, and a made-up typed command could be fed to the hook. These are now refused, as are edits to the guard's files and settings that switch it off. This is best effort: see "How the guard works".
- **A cloned repo could switch the guard off** for that repo with a deeply nested `.claude/credit-guard.json`, and could put its own text into messages. The file is now size-limited and its text is never repeated.
- `USAGE_GUARD_OFF` is mentioned once per session, as a repo's settings file can set it too.
- Backups of `settings.json` are readable by their owner only. The usage request never follows a redirect.

### Fixed

- **A `config.json` with a typo, or saved with a byte-order mark, dropped every limit without a word,** and the next `limit` command erased the rest. A byte-order mark is now fine, a broken file is reported, and no command overwrites it. The same goes for the project file.
- **An idle window could hide real usage** by replacing a newer figure with an old one, or cause a false stop after a reset.
- After a limit reset, sessions that had been continued past a limit are stopped by it again.
- A credit budget of $0.50 or less stopped all work before anything was spent.
- One early warning hid every later one in that session.
- A clock moved back, or a very long `Retry-After`, could stop the guard reading usage for that long.
- `limit` commands run at the same moment could lose one.
- A session's own limits or pause could disappear after 50 newer sessions.
- `--session <id>` failed for an id that starts with a digit.
- `--project` from a subfolder now uses the repo root.
- Going from the manual install to the plugin kept a broken status line.
- Sessions on Bedrock, Vertex AI or Foundry are no longer stopped by your plan's limits, and an API key in the environment is pointed out.

## [0.5.0] - 2026-12-09

> **After updating, type `/reload-plugins` in every session that was open during the update.** Older sessions keep asking the usage address every minute.

### Changed

- **Far fewer calls to the usage address.** It kept answering HTTP 429 (rate limited), which paused credit protection. The guard now asks every 15 minutes while usage is far from every limit, every 5 minutes nearer, and every minute within 10 points, as before. Without a fresh status line it still asks every minute.
- **Credits stay protected while the usage address refuses.** Far from the plan limits (status line fresh, both meters at or under 90%), the last credit figure counts as current, so "can't read credit spend" no longer appears just because of a rate limit.
- **The status line shows the credit figure's age** after a failed refresh, for example `credits $12.50/$40.00 (12m ago)`, instead of `credits ?`. `credits ?` remains when no figure has ever been read.
- **After a 429 the wait eases off one step per success** instead of going straight back to once a minute.

### Added

- `endpoint_max_s` (default 900): the longest wait between calls. `60` restores the old behaviour.
- Log lines `refresh ok after N failures`, and `(retry-after Ns)` on a 429 that names a wait.

## [0.4.2] - 2026-12-07

### Fixed

- **A command that worked looked like a stop.** Claude Code heads every reply to a typed `/credit-guard:` command "UserPromptSubmit operation blocked by hook", because the guard answers it itself so it uses no usage, and the header can't be changed. The reply now ends by saying the command was answered and isn't a stop, and the "Original prompt:" echo is left out. Real stops are unchanged.
- `/credit-guard:limit 5h 10 hard` now works like `--hard`; it said "too many values".

## [0.4.1] - 2026-12-07

> **After updating, type `/reload-plugins` in every session that was open during the update.**

### Fixed

- **A bare `/credit-guard:limit`** (what Enter sends after picking it from the command menu) showed only "say which limit to set". It now shows your limits and how to change one.
- **`/credit-guard:setup`, `:status` and `:statusline` while work is stopped** got only the stop message back, so there seemed to be no way to change a limit. They still can't run while stopped, because they use Claude, but the reply now shows your limits, the exact command to change one, and how to continue or switch the guard off. A test types every skill while stopped, so a new skill can't fall into this.
- Examples in the guard's replies read `/credit-guard:limit 5h 80`, the form you type in Claude Code, instead of the terminal form `limit 5h 80`.

## [0.4.0] - 2026-12-05

> **After updating, type `/reload-plugins` in every session that was open during the update.** A session keeps the guard version it started with, and older versions don't know the new commands.

### Added

- **`/credit-guard:off` and `/credit-guard:on`.** Switch the guard off in this session, whatever stopped it, until you switch it back on. `--all` does the same in every session. The hook answers them itself, so they work while work is stopped and use no usage. The status line shows `guard off`. From a terminal: `off <session-id>`, `off --all`, `on …`; `off` is refused from Claude Code's own shell tool.
- **`/credit-guard:ack`** can be typed in Claude Code after a tripwire stop.
- **Every stop message says what to type to go on:** continue, off, ack, or the `limit` command that changes the limit.
- A session running an older guard version than one already installed says so in its stop message and asks for `/reload-plugins`.

### Changed

- `/credit-guard:continue` now also passes the built-in 95% stops (credits on), for the session and until that meter resets. Limits you set with `--hard`, credit stops and "can't confirm usage" stops still can't be continued.
- Stop messages no longer suggest restarting with `USAGE_GUARD_OFF=1`; `/credit-guard:off` replaces it.

### Fixed

- A session still running an older version no longer overwrites a newer copy of the guard in the plugin data folder (the copy the status line and terminal commands run).

## [0.3.1] - 2026-12-03

### Fixed

- **Several Claude Code profiles on one machine** (`CLAUDE_CONFIG_DIR`). On macOS the guard read the default profile's login from the Keychain, so another profile's limits were checked against the wrong account. It now asks for the profile's own Keychain entry, named the way Claude Code names it.
- A terminal command run without `CLAUDE_CONFIG_DIR` (`limits`, `continue`, `status`) now reads the login of the profile the guard is installed in, not `~/.claude`.
- Before the guard has read your plan (a fresh install, or the usage address refusing calls), `limits` and `/credit-guard:setup` showed the credits-on defaults with no explanation. The credits row now says the plan isn't known yet and that these defaults apply until it is.

## [0.3.0] - 2026-12-03

> **Read before updating.** Claude Code 2.1.251 or newer is needed. On an account with usage credits **off** and no thresholds in `config.json` (most Pro, Max and Ultra accounts), the default 95% stops are gone: they protected nothing there, because Anthropic stops such an account at 100% anyway. Set a limit with `/credit-guard:setup`.

### Added

- **Limits you set with a command,** for every plan: `/credit-guard:limit 5h 80`, `limit week 90`, `limit fable 50`, `limit credits 35`. The same words work in a terminal.
- **Per-model weekly limits,** such as Fable, read from Anthropic's usage report. A model limit applies only while a session runs on that model.
- **Scopes:** everywhere, `--project` (stored in the repo's `.claude/credit-guard.json`, which can be shared with a team) and `--session`. Limits never override each other.
- **Ask limits and `/credit-guard:continue`.** A limit stops and asks by default; typing `/credit-guard:continue` uses the rest in that session until the limit resets. `--hard` limits can't be continued.
- `/credit-guard:limits` lists every meter, its usage and every limit with where it was set.
- `/credit-guard:setup`: a guided setup in a few questions.
- `USAGE_GUARD_LIMIT="5h 80, fable 50"` sets limits for one run at launch.
- The guard notes each session's model from the new `SessionStart` and `PostModelSwitch` hooks, the status line and the transcript.
- The status line shows your nearest limit (`5h 41%/80`), model meters that have a limit, and marks an ask stop with `⏸ PAUSED`.
- `status` JSON gains `models`, `creditsOn` and `lines`.
- A one-time note on the first prompt when nothing is set and credits are off.

### Changed

- **Defaults follow the account.** With credits on (or not known yet) the guard behaves as in 0.2.0: 95% stops and the credit tripwire. With credits off it does nothing until a limit is set.
- `config.json` keeps limits under a `limits` key. 0.2.0 settings (`threshold_five_hour`, `threshold_seven_day`, `credit_cap_usd`, `near_limit_fail_closed`) still work and are rewritten in the new shape by the first `limit` command.
- The "can't confirm usage" stop now sits 10 points below each hard limit (`unconfirmed_margin`), instead of at a fixed 85%.
- A session budget (`USAGE_GUARD_SESSION_5H`, or `limit 5h +25 --session`) is an ask stop: `continue` passes it for the current window.
- The README is shorter. Details moved to `docs/how-it-works.md`, `docs/reference.md` and `docs/manual-install.md`.

## [0.2.0] - 2026-12-03

### Added

- **Claude Code plugin.** The repo is now a plugin (`credit-guard`) and its own marketplace (`trungjason`):
  `/plugin install credit-guard --marketplace trungjason/claude-credit-guard`.
- `/credit-guard:status` skill: explains what the guard currently sees.
- `/credit-guard:statusline on|off` skill: adds or removes the status line, wrapping your own one.
- In plugin mode, state and settings live in the plugin's data folder, and a stable copy of the guard is kept there for the status line and the `ack`/`status` commands.
- Logo, contributing guide, security policy, code of conduct, issue forms and changelog.

### Changed

- The README leads with the plugin install. The manual install (`node install.js`) is unchanged.
- CI pins its actions to commit SHAs and runs with read-only permissions.

## [0.1.0] - 2026-12-02

### Added

- First release: hooks that stop Claude Code at 95% of the 5-hour or weekly limit, a credit tripwire, a monthly credit cap, per-session caps, a status line, and `node install.js` install and uninstall.

[0.3.0]: https://github.com/trungjason/claude-credit-guard/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/trungjason/claude-credit-guard/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/trungjason/claude-credit-guard/releases/tag/v0.1.0
