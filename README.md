<p align="center">
  <img src="assets/logo.svg" alt="credit-guard logo: a shield with a gauge that stops short of the red zone" width="128" height="128">
</p>

<h1 align="center">claude-credit-guard</h1>

<p align="center">
  <strong>Set your own limits on Claude Code usage: 5-hour, weekly, per-model and credits.</strong>
</p>

<p align="center">
  <a href="https://github.com/trungjason/claude-credit-guard/actions/workflows/test.yml"><img src="https://github.com/trungjason/claude-credit-guard/actions/workflows/test.yml/badge.svg?branch=main" alt="Tests"></a>
  <a href="https://github.com/trungjason/claude-credit-guard/releases"><img src="https://img.shields.io/github/v/release/trungjason/claude-credit-guard" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/trungjason/claude-credit-guard" alt="MIT licence"></a>
  <a href="https://github.com/trungjason/claude-credit-guard/stargazers"><img src="https://img.shields.io/github/stars/trungjason/claude-credit-guard?style=flat" alt="GitHub stars"></a>
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#common-setups">Common setups</a> ·
  <a href="#when-a-limit-is-reached">When a limit is reached</a> ·
  <a href="#commands">Commands</a> ·
  <a href="#faq">FAQ</a>
</p>

Pro, Max, Ultra, Team or Enterprise: hand Claude Code a long job, walk away, and keep the rest of your limit for yourself. The guard stops work at the limits you set, and on a seat with usage credits it stops before any credit is spent.

```text
Usage guard: 5-hour limit at 80.4% (your limit: 80%, set everywhere). Resets Thu 3 Dec 11:20. Work stopped.
To use the rest in this session, type /credit-guard:continue
```

## Install

Needs Claude Code 2.1.251 or newer and Node.js 20 or newer. There are no dependencies. In Claude Code, run:

```text
/plugin install credit-guard --marketplace trungjason/claude-credit-guard
```

On Claude Code 2.1.251 to 2.1.274, run these two commands instead:

```text
/plugin marketplace add trungjason/claude-credit-guard
/plugin install credit-guard@trungjason
```

Then run `/reload-plugins` (or restart), and set your limits with a few questions:

```text
/credit-guard:setup
```

To see usage under the prompt, add `/credit-guard:statusline on`. It shows something like `Opus 5.6 │ 5h ███░░░░░ 41%/80 ↻ 14:00 │ wk ████░░░░ 52% ↻ Fri 10:00`, where `/80` is your nearest limit and `↻` the reset time. `/credit-guard:set` hides parts or brings back plain text.

Can't use plugins? See [docs/manual-install.md](docs/manual-install.md).

## Common setups

Each is one command, typed in Claude Code. Change the numbers to taste.

- **Don't let a forgotten job eat my 5 hours.** Stop and ask at 80%: `/credit-guard:limit 5h 80`
- **Make Fable last the week.** Stop and ask at half the weekly Fable limit: `/credit-guard:limit fable 50`. It applies only while a session runs on Fable.
- **Never spend usage credits** (Team and Enterprise seats with credits on). Nothing to do: on such a seat the guard stops at 95% of the 5-hour and weekly limits, and stops at once if a cent is spent.
- **A monthly credit budget.** Allow up to $35 of credits a month: `/credit-guard:limit credits 35`
- **A tighter limit for one repo.** `/credit-guard:limit 5h 60 --project`. It is saved in the repo's `.claude/credit-guard.json`: commit it to share it with your team, or git-ignore it.
- **One unattended run.** Set it when you start: `USAGE_GUARD_LIMIT="5h 80" claude -p "…"`

Limits never override each other. A project or session limit can add an earlier stop, but it can't lift one set elsewhere. Each reply tells you if the next prompt will stop, or if another limit comes first.

## When a limit is reached

The guard blocks the next prompt or tool call and Claude Code ends the turn. Nothing is lost. The message says which limit, where it was set, when it resets, and what to type to go on.

- **Ask limits** (the default) stop and ask. Type `/credit-guard:continue` to use the rest in this session, until that limit resets or you set it again. Other sessions stay stopped. The same works for the default 95% stops. From a terminal: the stop message prints the exact command, `node "…/usage-guard.js" continue <session-id>`.
- **Hard limits** (`--hard`) can't be continued. Raise or remove the limit with `/credit-guard:limit`, or wait for the reset.
- **Credit stops** are always hard. After checking a tripwire stop, type `/credit-guard:ack`.
- **A model limit** also lets you switch model with `/model`.

- **Any stop:** `/credit-guard:off` switches the guard off in this session until `/credit-guard:on` (`--all`: in every session). `/credit-guard:off 30m` ends by itself.

A typed `/credit-guard:limit`, `:limits`, `:continue`, `:off`, `:on`, `:ack`, `:doctor` or `:set` is answered by the guard itself, so it works while work is stopped and uses no usage. After updating the guard, type `/reload-plugins` in sessions that were already open.

## Commands

The same words work after `/credit-guard:` in Claude Code, and after `node <install dir>/usage-guard.js` in a terminal.

| Command | What it does |
|---|---|
| `limit <meter> <number> [--hard] [--project \| --session]` | Sets a limit. Meters: `5h`, `week`, a model name such as `fable`, `credits` (in dollars). `limit 5h +25 --session` gives one session 25 more points. |
| `limit <meter> off [--hard] [--project \| --session]` | Removes a limit. `limit 5h off --hard` turns a default 95% stop off. |
| `limits` | Shows each meter's usage, the limits that apply here and where each was set. |
| `continue` | Uses the rest after an ask or default stop, in this session (see above). In a terminal: `continue <session-id>`, or `continue --all`. |
| `off [30m] [--all]`, `on [--all]` | Switches the guard off in this session (or everywhere) for that long, or until `on`. In a terminal: `off <session-id>` or `off --all`. |
| `doctor` | Says whether the guard is really protecting you, and what to fix if not. |
| `set [<name> <value>]` | Settings: `notify on` for a desktop notification at a stop, `heads-up 10` for the early warning, and the status line's look. |
| `setup` | Guided setup, in Claude Code only. |
| `status` | Everything the guard sees, as JSON. |
| `statusline on\|off` | Adds or removes the status line. |
| `ack` | Resumes after a credit-tripwire stop. Works typed as `/credit-guard:ack`. |

Scopes: no flag means everywhere; `--project` means this repo; `--session` means this session only.

Not sure what is set? Type `/credit-guard:limits`. Not sure it works? `/credit-guard:doctor`. Every setting, file and variable is listed in [docs/reference.md](docs/reference.md).

## Plans

| Plan | What the guard does with nothing set | Tested |
|---|---|---|
| Team, Enterprise with credits on | Stops at 95% of the 5-hour and weekly limits, and on any credit spend. | Team: used daily since 0.1.0. Enterprise: not yet. |
| Pro, Max, Ultra, or credits off | Nothing until you set a limit. The first prompt shows a one-line note pointing to `/credit-guard:setup`. | Max: usage data read on 2026-12-03 from both sources, including the Fable meter. Pro and Ultra: expected to work, not yet tested. |

Reports from other plans and systems are welcome. Please open an issue.

## FAQ

**Is my login token safe?**
The guard reads the token Claude Code already keeps on your machine and sends it only to Anthropic's usage address, encrypted end to end even through a company proxy. It never prints, logs, stores or refreshes it. The plugin declares that one host (`api.anthropic.com`) in its manifest. See [SECURITY.md](.github/SECURITY.md).

**What happens when the guard can't read my usage?**
Hard limits stop when the last known figure was within 10 points of the limit. Ask limits stop when the last known figure had already reached them, and otherwise warn once. Details in [docs/how-it-works.md](docs/how-it-works.md).

**Can it stop a reply halfway?**
No. A reply with no tool calls can run past a limit, which is why the default stops are at 95%. More in [docs/how-it-works.md](docs/how-it-works.md).

**I updated from 0.2.0. What changed?**
Your `config.json` settings still apply and become limits. One change: on an account with credits off and no thresholds set, the 95% stops are gone, because they protected nothing there. Set a limit with `/credit-guard:setup`. See [CHANGELOG.md](CHANGELOG.md).

**How do I switch it off for a while?**
Type `/credit-guard:off` (this session) or `/credit-guard:off --all` (everywhere), and `/credit-guard:on` to switch it back. At launch: `USAGE_GUARD_OFF=1 claude`. For the plugin: `claude plugin disable credit-guard@trungjason`, and `enable` to switch it back on.

## Uninstall

Turn the status line off first, because uninstalling deletes the folder it runs from:

```text
/credit-guard:statusline off
/plugin uninstall credit-guard@trungjason
```

The manual install has its own steps in [docs/manual-install.md](docs/manual-install.md).

## Similar projects

- [eliahuhorwitz/claude-usage-guard](https://github.com/eliahuhorwitz/claude-usage-guard): blocks tool calls near the limit using the same endpoint.
- [nyad-dev/claude-usage-guard](https://github.com/nyad-dev/claude-usage-guard) and [ETM-Code/claude-usage-guard](https://github.com/ETM-Code/claude-usage-guard): guards driven by the status line.
- [Maciek-roboblog/Claude-Code-Usage-Monitor](https://github.com/Maciek-roboblog/Claude-Code-Usage-Monitor): shows usage but doesn't stop work.

This one adds limits you choose per meter, project and session, stops you can continue past, per-model limits, and credit protection.

## Contributing

Bug reports, setup reports and fixes are welcome. See [CONTRIBUTING.md](.github/CONTRIBUTING.md). The tests run with plain `node --test` and need no dependencies. Report security problems privately, as described in [SECURITY.md](.github/SECURITY.md). Everyone taking part follows the [code of conduct](.github/CODE_OF_CONDUCT.md).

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
