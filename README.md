<p align="center">
  <img src="assets/logo.svg" alt="credit-guard logo: a shield with a gauge that stops short of the red zone" width="128" height="128">
</p>

<h1 align="center">claude-credit-guard</h1>

<p align="center">
  <strong>Stop Claude Code at your plan limit instead of spending usage credits.</strong>
</p>

<p align="center">
  <a href="https://github.com/trungjason/claude-credit-guard/actions/workflows/test.yml"><img src="https://github.com/trungjason/claude-credit-guard/actions/workflows/test.yml/badge.svg?branch=main" alt="Tests"></a>
  <a href="https://github.com/trungjason/claude-credit-guard/releases"><img src="https://img.shields.io/github/v/release/trungjason/claude-credit-guard" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/trungjason/claude-credit-guard" alt="MIT licence"></a>
  <a href="https://github.com/trungjason/claude-credit-guard/stargazers"><img src="https://img.shields.io/github/stars/trungjason/claude-credit-guard?style=flat" alt="GitHub stars"></a>
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#limits-you-can-set">Limits</a> ·
  <a href="#faq">FAQ</a> ·
  <a href="#contributing">Contributing</a>
</p>

You're on a Claude **Team or Enterprise seat**, and your org has turned on **usage credits** (extra usage). When you hit your 5-hour or weekly limit, Claude Code quietly keeps going and the cost comes out of credits. You're **not an admin**, so you can't turn credits off.

This guard watches your plan usage while Claude Code runs and **stops all work at 95%** of either limit. Your sessions then wait for the reset instead of spending credits. If a single credit is spent anyway, it stops immediately.

You can also set your own limits: a cap for one forgotten long-running job, or a monthly credit budget.

```text
Usage guard: weekly limit at 95.3% (stop at 95%). Resets Mon 7 Dec 15:59. Work stopped to avoid usage credits.
```

## Quick start

Needs Node.js 20 or newer. There are no dependencies.

### As a Claude Code plugin (recommended)

In Claude Code, run:

```text
/plugin install credit-guard --marketplace trungjason/claude-credit-guard
```

On Claude Code versions older than 2.1.275, run these two commands instead:

```text
/plugin marketplace add trungjason/claude-credit-guard
/plugin install credit-guard@trungjason
```

From a terminal (Claude Code 2.1.292 or newer):

```sh
claude plugin install credit-guard --marketplace trungjason/claude-credit-guard
```

Sessions that were already open pick it up after `/reload-plugins` or a restart. To see usage under the prompt, also run:

```text
/credit-guard:statusline on
```

The status line then shows something like:

```text
5h 41% · wk 33% · credits $12.50/$40.00
```

Ask for `/credit-guard:status` at any time to see what the guard sees. More in [Plugin details](#plugin-details).

### Without the plugin system

```sh
git clone https://github.com/trungjason/claude-credit-guard
node claude-credit-guard/install.js
node ~/.claude/claude-credit-guard/usage-guard.js status
```

This adds the hooks and the status line to your `settings.json`, after backing it up. Then restart any Claude Code sessions that are already running.

**Use one install or the other, not both.** Otherwise two guards run.

## How it works

Claude Code runs the guard at three points: before your prompt is sent, before each tool call and after each tool call. Subagents count too. When a limit is reached, the guard blocks the prompt or tool call and ends the turn. The message tells you which limit was hit and when it resets:

```text
Usage guard: weekly limit at 95.3% (stop at 95%). Resets Mon 7 Dec 15:59. Work stopped to avoid usage credits.
```

It reads your usage from two places and uses the higher figure:

- **The status line.** Claude Code passes its `rate_limits` data to the status line command.
- **Anthropic's usage endpoint.** This is `GET https://api.anthropic.com/api/oauth/usage`, the same data the `/usage` command shows. The guard calls it at most once a minute, using the login token Claude Code already keeps. If Anthropic rate-limits it (HTTP 429), it waits longer each time, up to 5 minutes. On macOS the token comes from the Keychain.
  - The token is only ever sent to that address. It is never printed, logged, stored or refreshed.
  - The endpoint is undocumented and may change. If it stops answering, the plan limits still work from the status line, but the credit check is blind: the status line shows `credits ? (stale: …)` and the guard warns once per session. With a credit budget set, the guard stops near the plan limit rather than spend blind.

**The credit tripwire.** The endpoint also reports this month's credit spend. If that number goes up, the guard stops all work at once. To carry on after you've checked, run `ack` (see Commands).

**When the guard can't get data.** Far from the limit, it lets work continue and warns once per session. Near the limit (85% or more), it stops, because it can't confirm you're still under. There is one exception: if the login token is missing or expired, it stops only at the real 95% limit. A stopped session never refreshes the token, so stopping earlier could lock you out for days.

**Other sessions.** All sessions on the machine share one state file, so they share one view of your account.

## Limits you can set

### Cap one session

You can start a long job and limit how much of your 5-hour window it may use:

```sh
USAGE_GUARD_SESSION_5H=25 claude    # this session may use 25 points of the 5-hour limit
USAGE_GUARD_SESSION_WEEK=10 claude  # and/or 10 points of the weekly limit
```

- **What counts.** The guard notes your usage when the session starts and stops that session once your **account's** usage has risen 25 points. Anthropic reports usage only for the whole account, so your other sessions' use counts too. The job may therefore stop early when you're busy elsewhere, but it can never use more than you allowed.
- **New window.** When a new 5-hour window starts, the job gets a fresh 25 points, counted from when it's next active.
- **Other sessions** keep the normal limits.
- **To continue past the cap,** resume without the variable, for example `claude --continue`.

The status line shows the session's own count, for example `5h 41% (session +18/25)`.

### Monthly credit budget

If you don't mind spending some credits, set a ceiling in `config.json`, next to the installed `usage-guard.js`:

```json
{ "credit_cap_usd": 35 }
```

- **It's a monthly total, not an extra allowance.** If you've already spent $12.50 this month, a $35 cap lets you spend about $22 more.
- **When it stops.** The guard stops at the cap minus a margin of $0.50, because one reply can overshoot. A new month allows spending again.
- **The 95% stops are off while a cap is set,** since credits are only spent past 100% of the plan. To keep one of them, set `threshold_five_hour` or `threshold_seven_day` explicitly in `config.json`.
- **The tripwire is off while a cap is set.**
- **When the spend can't be read** near the plan limit (98%, or 100% when the login token is missing or expired), the guard stops rather than spend blind.

## Commands

| Command | What it does |
|---|---|
| `node <install dir>/usage-guard.js status` | Shows current usage, the decision and any error, as JSON. |
| `node <install dir>/usage-guard.js ack` | Resumes after a credit-tripwire stop, using the current spend as the new baseline. Run it in a terminal: while the guard is stopped, Claude Code can't run it for you. |
| `USAGE_GUARD_OFF=1 claude` | Starts Claude Code with the guard switched off for that session. |
| `node install.js --uninstall` | Removes the manual install. For the plugin, see [Uninstall](#uninstall). |

`<install dir>` is where the guard keeps its settings and state:

- **Plugin:** `~/.claude/plugins/data/credit-guard-trungjason`.
- **Manual install:** `~/.claude/claude-credit-guard`.

With `CLAUDE_CONFIG_DIR` set, replace `~/.claude` with that folder. The stop message always prints the exact `ack` command, so you can copy it from there.

## Plugin details

- **Hooks.** The plugin brings its own hooks, the same three as the manual install. It doesn't edit `settings.json` for them.
- **Settings and state** live in the plugin's data folder, `~/.claude/plugins/data/credit-guard-trungjason/`, so they survive plugin updates. Put `config.json` there (see [Settings](#settings-configjson)).
- **Status line.** Plugins can't add a status line themselves, so `/credit-guard:statusline on` writes it to your `settings.json`, after a backup. If you already have a status line, the guard shows it next to its own. `/credit-guard:statusline off` puts yours back.
- **The stable copy.** Claude Code keeps each plugin version in a new folder. So the guard also keeps a copy of itself in the data folder, and refreshes it when the plugin updates. The status line and the `ack` and `status` commands run that copy.
- **`/credit-guard:status`** asks Claude to run `status` and explain the result. When the guard has stopped work, run `status` in a terminal instead, because the stop blocks prompts too.

## Settings (`config.json`)

| Key | Default | Meaning |
|---|---|---|
| `threshold_five_hour` | 95 | Stop at this % of the 5-hour limit. |
| `threshold_seven_day` | 95 | Stop at this % of the weekly limit. |
| `near_limit_fail_closed` | 85 | When usage can't be confirmed, stop if it was last seen at or above this %. |
| `credit_cap_usd` | unset | Monthly credit budget in dollars (see above). |
| `credit_cap_margin_usd` | 0.5 | How far below the budget to stop. |
| `credit_unknown_block_pct` | 98 | With a budget set, stop at this % when the spend can't be read. |
| `endpoint_ttl_s` | 60 | How often to ask the endpoint, at most. |
| `statusline_passthrough_timeout_ms` | 1000 | How long to wait for your own status line command, which the guard's status line wraps. Raise it if your status line goes missing. |
| `stale_s` | 300 | Readings older than this count as missing. |

Set `USAGE_GUARD_TZ` (for example `Europe/Berlin`) to change the time zone used in messages.

## What it can't do

- **Interrupt a reply in progress.** A plain-text reply has no tool calls, so the guard can't step in, and one turn can go past the limit. That's why it stops at 95%.
- **Guard claude.ai** on the web, desktop or phone, or Claude Code on your other computers. It only sees Claude Code on this machine.
- **Change your org's billing settings.**

**Known limitations:**

- **Idle windows can show old numbers.** An idle Claude Code window can redraw its status line with outdated usage figures. The guard takes the higher of its two sources, so this can only make it stop early, for up to a minute.
- **Missing reset times.** When the endpoint returns no reset time for a window, a stop message says "can't confirm" rather than giving the time.
- **Old readings count when nothing newer exists.** A reading up to 5 minutes old is still used.

## FAQ

**Does it work on Pro or Max plans?**
Probably: those plans report the same 5-hour and weekly windows. It has only been tested on a Team seat, though, so please report how it goes.

**Is my login token safe?**
The guard reads the token Claude Code already keeps on your machine and sends it only to Anthropic's usage address. It never prints, logs, stores or refreshes it. The plugin declares that one host (`api.anthropic.com`) in its manifest. See [SECURITY.md](.github/SECURITY.md).

**What happens to a task that's running when the limit is hit?**
The guard blocks the next tool call and Claude Code ends the turn. Nothing is lost. After the reset, carry on with `claude --continue`.

**How do I switch it off for a while?**
For one session, start Claude Code with `USAGE_GUARD_OFF=1 claude`. For the plugin, run `claude plugin disable credit-guard@trungjason` in a terminal, and `claude plugin enable credit-guard@trungjason` to switch it back on. Then run `/reload-plugins` in open sessions.

**Plugin or manual install?**
Pick the plugin, unless you can't use plugins (for example, your org restricts them). Both run the same code. Don't install both.

## Where it was tested

- **Windows, Team seat:** used daily. Team seats do receive the status line `rate_limits`, although the docs mention only Pro, Max and Ultra. Checked live on 2026-12-02:
  - A `claude -p` prompt over the limit is blocked before anything is sent.
  - Hooks inherit `USAGE_GUARD_SESSION_5H` from the shell.
  - A subagent's tool calls carry its parent's session id, so they count toward the parent's budget.
  - `claude --resume` keeps the same session id, so a resumed session keeps its budget.
  - Install and uninstall round-trip `settings.json` (equal as JSON; spacing may change).
- **Plugin, Windows, Claude Code 2.1.334:** checked on 2026-12-02.
  - `claude plugin validate` passes.
  - Installing from the repo as a marketplace works.
  - In a live `claude -p` session, the plugin's hooks fired, read usage and kept their state in the plugin data folder.
  - Turning the status line on and off round-trips `settings.json`.
- **Linux and macOS:** automated tests only (CI). The macOS Keychain lookup has not been tried on a real Mac yet.

Reports from other setups are welcome. Please open an issue.

## Similar projects

- [eliahuhorwitz/claude-usage-guard](https://github.com/eliahuhorwitz/claude-usage-guard): a plugin that blocks tool calls near the limit using the same endpoint.
- [nyad-dev/claude-usage-guard](https://github.com/nyad-dev/claude-usage-guard) and [ETM-Code/claude-usage-guard](https://github.com/ETM-Code/claude-usage-guard): guards driven by the status line.
- [Maciek-roboblog/Claude-Code-Usage-Monitor](https://github.com/Maciek-roboblog/Claude-Code-Usage-Monitor): a popular monitor that shows usage but doesn't stop work.

**What this one adds:**

- It stops on any credit spend, or caps spending at a budget you set.
- It caps how much one session may use.
- It reads both the status line and the endpoint, so non-interactive `claude -p` runs are covered too.
- It stops the main session after a subagent's tool call.
- It stops when it can't confirm usage near the limit.

## Uninstall

**Plugin:** turn the status line off first, because uninstalling deletes the data folder it runs from:

```text
/credit-guard:statusline off
/plugin uninstall credit-guard@trungjason
```

**Manual install:**

```sh
node claude-credit-guard/install.js --uninstall
```

This puts your original status line back, removes the guard's hooks and deletes the installed folder. The `settings.json` backups are kept.

## Contributing

Bug reports, setup reports ("works on my Mac") and fixes are welcome. See [CONTRIBUTING.md](.github/CONTRIBUTING.md) to get started. The tests run with plain `node --test` and need no dependencies.

Please report security problems privately, as described in [SECURITY.md](.github/SECURITY.md). Everyone taking part agrees to follow the [code of conduct](.github/CODE_OF_CONDUCT.md). Changes are listed in [CHANGELOG.md](CHANGELOG.md).

## Licence

MIT © trungjason

## Star history

<a href="https://star-history.com/#trungjason/claude-credit-guard&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=trungjason/claude-credit-guard&type=Date&theme=dark">
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=trungjason/claude-credit-guard&type=Date">
    <img alt="Star history chart for trungjason/claude-credit-guard" src="https://api.star-history.com/svg?repos=trungjason/claude-credit-guard&type=Date">
  </picture>
</a>
