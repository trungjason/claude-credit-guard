# Reference

[Back to the README](../README.md)

## Meters

| Meter | Words | Number |
|---|---|---|
| 5-hour limit | `5h` (also `5-hour`) | Percent, above 0 and at most 100 (`80` or `80%`). `+N` for one session's budget. |
| Weekly limit | `week` (also `weekly`, `wk`, `7d`) | Percent, or `+N` for one session's budget. |
| A model's weekly limit | its name, for example `fable` | Percent. Only meters your account reports are accepted. |
| Usage credits | `credits` | Dollars a month (`35` or `$35`). `0` means stop at the first cent (the tripwire). Everywhere only, always hard. |

Also accepted: `5h=80`, `80 5h`, `80 %` and `1,000`. Set one limit per command.

`off` removes a limit. On a credits-on account, `limit 5h off --hard` and `limit week off --hard` turn the default 95% stops off, and `limit credits off` turns credit protection off.

## Scopes

| Scope | Set with | Stored in |
|---|---|---|
| Everywhere | `limit …` | `config.json` in the guard's data folder |
| This project | `limit … --project` | `<project>/.claude/credit-guard.json` |
| This session | `limit … --session` (in a terminal, `--session <session-id>`) | `state.json`, under the session |
| At launch | `USAGE_GUARD_LIMIT` | Not stored: read on every call |

Limits never override each other: every one that applies is checked.

## Commands

In Claude Code type `/credit-guard:<command>`. In a terminal run `node <install dir>/usage-guard.js <command>`.

| Command | What it does |
|---|---|
| `limit <meter> <number\|off> [--hard] [--project \| --session [id]]` | Sets or removes a limit. |
| `limits` | Lists each meter, its usage, every limit that applies here and where it was set, and any problems in the files. A limit can be marked `stopping now`, `passed with continue` or `never reached` (a hard stop comes first). |
| `continue` | Uses the rest after an ask stop or a default 95% stop, in this session. In a terminal: `continue <session-id>` or `continue --all`. |
| `off [30m] [--all]` | Switches the guard off in this session (`--all`: in every session) until `on`, or for the length given (`30m`, `2h`, `1h30m`, `1.5h`, `1d`; at most 7 days). In a terminal: `off <session-id>` or `off --all`; refused from Claude Code's own shell tool. |
| `on [--all]` | Switches the guard back on. In a terminal: `on <session-id>` or `on --all`. |
| `doctor` | Says whether the guard is protecting this session, and lists what to fix. In a terminal it exits with 1 when something needs fixing. |
| `set` | Lists the settings. |
| `set <name> <value>` | Changes one: `notify on\|off`, `heads-up <points>\|off`, `style rich\|plain`, `model on\|off`. |
| `setup` | Guided setup (Claude Code only). |
| `status` | Everything the guard sees, as JSON: windows, `models`, `creditsOn`, `lines`, credits, the decision and the last error. |
| `statusline on\|off` | Adds or removes the status line (plugin only; the manual install sets it up itself). |
| `ack` | Resumes after a credit-tripwire stop, using the current spend as the new baseline. Can be typed as `/credit-guard:ack`. Refused from Claude Code's own shell tool, like a `limit` that loosens one. |

`<install dir>` is where the guard keeps its settings and state:

- **Plugin:** `~/.claude/plugins/data/credit-guard-trungjason`.
- **Manual install:** `~/.claude/claude-credit-guard`.

With `CLAUDE_CONFIG_DIR` set, replace `~/.claude` with that folder. Stop messages print the exact command, so you can copy it from there.

## Files

**`config.json`** (in the install dir):

```json
{ "limits": { "5h": { "ask": 80, "hard": 95 }, "fable": { "ask": 50 }, "credits": { "hard": 35 } } }
```

A plain number works too: `"5h": 80` is an ask limit, `"credits": 35` the monthly budget.

**`<project>/.claude/credit-guard.json`:** the same `limits` shape, without `credits` and without `"off"`. Commit it to share a limit with a team, or git-ignore it. A broken file is ignored with one warning naming it, and `limit --project` won't overwrite it. From a subfolder, the file at the repo root is used.

**`state.json`:** the guard's own state (readings, sessions, passes). Don't edit it. Two fields you may see: `paused` (`all` is set while `off --all` is in force; a session's own pause is under `sessions.<id>.paused`) and `newestVersion` (the newest guard version any session has run; an older session's stop message then says to type `/reload-plugins`).

## Settings in `config.json`

Use the `limit` command for limits. The other keys are rarely needed:

| Key | Default | Meaning |
|---|---|---|
| `limits` | none | Limits set everywhere, as above. |
| `unconfirmed_margin` | 10 | When usage can't be confirmed, a hard limit stops if usage was last seen this many points below it, or closer. |
| `credit_cap_margin_usd` | 0.5 | How far below a credit budget to stop, in dollars, and at most half the budget. One reply can overshoot. |
| `credit_unknown_block_pct` | 98 | With a credit budget set, stop at this % of a plan limit when the spend can't be read. |
| `endpoint_ttl_s` | 60 | How often to ask the usage address near a limit, at most, in seconds. |
| `endpoint_max_s` | 900 | How long to wait between calls to the usage address when usage is far from every limit, in seconds. 60 restores the old once-a-minute cadence. |
| `statusline_ttl_s` | 60 | How long a status line reading counts as fresh, in seconds. |
| `stale_s` | 300 | Readings older than this, in seconds, count as missing. |
| `timeout_ms` | 3000 | How long to wait for the usage address. |
| `lock_stale_ms` | 5000 | When a leftover lock file counts as abandoned. |
| `statusline_passthrough` | none | Your own status line command, which the guard's status line shows next to its own. Set by `statusline on`. |
| `statusline_passthrough_timeout_ms` | 1000 | How long to wait for your own status line command. |
| `statusline_style` | `rich` | `plain` brings back the text-only status line (`set style`). |
| `statusline_model` | true | Show the model name (`set model`). |
| `heads_up_points` | 10 | Warn this many points before a limit; 0 is off (`set heads-up`). |
| `notify` | false | Show a desktop notification when work stops (`set notify`). On Linux it needs `notify-send`. |

**Settings from 0.2.0** still work and are read as limits when `limits` doesn't set the same thing:

- `threshold_five_hour` and `threshold_seven_day` become hard limits on `5h` and `week`;
- `credit_cap_usd` becomes the `credits` limit;
- `near_limit_fail_closed` becomes `unconfirmed_margin` (95 minus its value).

The first `limit` command rewrites the file in the new shape and removes those keys.

## Environment variables

| Variable | Meaning |
|---|---|
| `USAGE_GUARD_OFF=1` | Switches the guard off for that session from launch. Typed commands still work. Inside a running session, `/credit-guard:off` does the same. |
| `USAGE_GUARD_LIMIT` | Limits for this session, set at launch, with the command's words: `USAGE_GUARD_LIMIT="5h 80, fable 50 --hard"`. Resume without it to drop them. |
| `USAGE_GUARD_SESSION_5H` | From 0.2.0: `USAGE_GUARD_SESSION_5H=25` means `5h +25` for this session. |
| `USAGE_GUARD_SESSION_WEEK` | From 0.2.0: the same for the weekly limit. |
| `HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY` | The proxy for the usage address, read the way Claude Code reads them. |
| `NO_COLOR` | Set to anything: the status line without colours. |
| `USAGE_GUARD_TZ` | Time zone for messages, for example `Europe/Berlin`. |
| `USAGE_GUARD_DIR` | Data folder override, for tests. |
| `USAGE_GUARD_CREDENTIALS` | Credentials file override, for tests. |
