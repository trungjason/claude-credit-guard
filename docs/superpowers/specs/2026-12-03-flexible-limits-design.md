# Limits you set, for every plan: design

Date: 2026-12-03. Status: approved by the author on 2026-12-03.

## Intent and why

Today the guard solves one problem: a Team or Enterprise seat whose org has turned on usage credits, where the member can't turn them off. The author wants it to become the plugin that anyone on Pro, Max, Ultra or Team installs to control their Claude Code usage.

**The new main story (the author's words).** You hand a task over to Claude Code and forget about it. That task must not eat your whole limit: for example, it should stop at 80% of the 5-hour limit. When you come back and want the rest for yourself, the guard asks. If you confirm, you use the remaining 20%. If not, work stays stopped.

**What is wrong today (the author's words).** Changing a setting is confusing. Limits are set by hand-editing `config.json` in a hidden plugin data folder, or with environment variables at launch. The README is hard to read. The pitch, the name and the defaults all assume the credit problem, which most Pro, Max and Ultra users don't have.

**Success.** A new user on any plan installs the plugin, answers a few questions or types one command, and has a working limit within two minutes, without opening a JSON file. They can read the README's first screen and know what the plugin does for their plan.

## Goals

1. **One idea of a limit** replaces today's three mechanisms (config thresholds, session environment variables, the credit cap). A limit is a meter, a stop-at number, a scope and a strength.
2. **More meters:** the 5-hour limit, the weekly limit, each per-model weekly limit Anthropic reports (Fable today), and credits.
3. **Three scopes:** everywhere, one project (repo), one session.
4. **Two strengths:** "ask" (stop, and a person can choose to continue) and "hard" (stop, with no way past except changing the limit).
5. **Commands, not files.** The same small set of commands works inside Claude Code and in a terminal. A guided setup asks questions for people who don't want to learn commands.
6. **Defaults that fit the plan.** The credit protection applies only when Anthropic reports that credits are on for the account.
7. **A README that is easy to read:** short, led by what the user wants to do, with the details moved to separate pages.
8. **Existing 0.2.0 installs keep working** with no action from the user. There is one stated exception, for accounts with credits off (section 7).

## Non-goals

- A browser page with sliders (approach C below). It may come later if people ask.
- Claude Code's built-in plugin settings dialog (approach B below).
- Measuring one session's own share of usage. Anthropic reports one figure per account, so every meter is account-wide.
- A click-Yes prompt in the middle of a task. See "Later".
- Renaming the plugin or the repo, listing it in Anthropic's plugin directory, demo recordings and other publicity work.
- claude.ai on the web, desktop or phone, and Claude Code on other machines.
- Protecting against Claude deliberately changing the guard's settings before a limit is reached. The guard is a brake, not a sandbox.

## Anti-goals

- A common task that needs the user to open or edit a JSON file.
- A "continue" that an unattended job can give itself.
- A file in a repo that loosens a limit the user set for themselves.
- Two places to set the same thing, so the user has to ask which one wins.
- Blocking someone for long because a data source hiccupped.
- Claiming that an untested plan or platform works.
- Any change to how the login token is handled: it still goes only to the pinned Anthropic address and is never printed, logged, stored or refreshed.
- Breaking a 0.2.0 install, or changing what it does for a Team seat that never touches the new commands.

## Constraints

- Node 20 or newer, built-ins only, CommonJS, `node:test`. No dependencies.
- The usage address `GET https://api.anthropic.com/api/oauth/usage` is undocumented and can change.
- The status line carries only the 5-hour and weekly meters. Per-model meters and credits come only from the usage address, read at most once a minute.
- Plugin hooks get `CLAUDE_PLUGIN_ROOT`, `CLAUDE_PLUGIN_DATA` and `CLAUDE_PROJECT_DIR`. The status line and terminal commands get none of them and run the stable copy in the plugin data folder.
- `test/privacy.test.js` scans the whole repo, this file included. No author paths, real usage figures or work identity.
- Nothing is committed or pushed until the author asks.

## Facts this design rests on

**Seen in a live usage report from a Max account (2026-12-03).** The numbers below are made up; the shape is real.

```json
{
  "five_hour": { "utilization": 12, "utilization_precise": 12.3, "resets_at": "2026-12-03T07:00:00+00:00" },
  "seven_day": { "utilization": 34, "utilization_precise": 33.7, "resets_at": "2026-12-07T09:00:00+00:00" },
  "seven_day_opus": null,
  "seven_day_sonnet": null,
  "extra_usage": { "is_enabled": false, "monthly_limit": null, "used_credits": null },
  "limits": [
    { "kind": "session", "group": "session", "percent": 12, "percent_precise": 12.3,
      "resets_at": "2026-12-03T07:00:00+00:00", "scope": null, "is_active": false },
    { "kind": "weekly_all", "group": "weekly", "percent": 34, "percent_precise": 33.7,
      "resets_at": "2026-12-07T09:00:00+00:00", "scope": null, "is_active": true },
    { "kind": "weekly_scoped", "group": "weekly", "percent": 20, "percent_precise": 20.4,
      "resets_at": "2026-12-07T09:00:00+00:00",
      "scope": { "model": { "id": null, "display_name": "Fable" }, "surface": null }, "is_active": false }
  ]
}
```

- The report has many other keys, most of them null. The guard ignores what it doesn't know.
- On that account credits are off: `extra_usage.is_enabled` is false and `used_credits` is null.
- Both sources (status line and usage address) work on a Max account. The 0.2.0 README said only "probably".

**From the Claude Code docs (hooks, plugins, skills, status line; checked 2026-12-03):**

- A `UserPromptSubmit` hook runs when the user types a skill or custom command. It "receives that line as you typed it rather than the expanded skill content", and blocking it stops the command. The docs point to the `UserPromptExpansion` event for matching on a command's name or arguments. They don't say whether this covers plugin-prefixed commands.
- `decision: "block"` with a `reason` blocks a prompt and shows the reason to the user. `additionalContext` is added to what Claude sees.
- Hook input has `session_id`, `cwd` and `permission_mode` as common fields. Only `SessionStart` documents a `model` field, and it can be missing. `PostModelSwitch` fires after the session's model changes; `PreModelSwitch` input has `from_model` and `to_model`.
- The status line input has `model.id` and `model.display_name`.
- In a `claude -p` run nobody can answer a permission prompt, so a call that would prompt is denied.
- Plugin hooks run in `claude -p` runs unless `--bare` is passed.
- A plugin can't ship a status line; it is still written to `settings.json`.
- Skills supersede commands. `!`command`` in a skill body runs before the content is sent to Claude.

**Not documented, so the builder must check before relying on it** (see "Check first"):

- Whether the hook sees plugin-prefixed command lines such as `/credit-guard:limit 5h 80`.
- How a blocked prompt's reason looks on screen.
- Which hook inputs carry the model.

## Approaches

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | Commands plus a guided setup. One grammar, the same inside Claude Code and in a terminal. Limits are stored in the guard's own files, one per scope. | A few commands to learn; the guided setup covers people who won't. One place per scope. Works for the manual install too. |
| B | Claude Code's built-in plugin settings dialog (`userConfig`). | A real dialog at no cost, shown at install. But it is global only, plugin only, with a fixed set of fields. Project limits would still need commands, so there would be two places to set things. |
| C | A local web page with sliders. | The best looking. The most work, it runs a small server that writes settings, and it takes the user out of Claude Code. |

The author picked A. C can be added on top of A later. A and B are not mixed, because "which setting wins?" is the confusion this change removes.

## The design

### 1. What a limit is

| Part | Values | Notes |
|---|---|---|
| **Meter** | `5h`, `week`, a model name (`fable`, and any other per-model weekly limit Anthropic reports), `credits` | A model meter's key is the first word of the model's display name, in lower case. |
| **Stop-at** | A percentage above 0 and at most 100. For `credits`, dollars. | For one session only, `+25` means "25 more points from now" (today's session cap). |
| **Scope** | everywhere (the default), `--project`, `--session` | See section 3. |
| **Strength** | ask (the default), `--hard` | `credits` is always hard. |

Each meter has two slots per scope, an ask line and a hard line. So one meter can have both: ask at 80%, hard stop at 95%.

### 2. How limits combine

**Every line that applies is checked, and none overrides another.** The first line usage reaches stops the work.

- A project or session line can add an earlier stop. It can never lift a stop set somewhere else.
- So a file in a cloned repo can only make the guard stricter, and the stop message names where the line came from.

For one meter in one session:

1. Collect its lines from all three scopes.
2. If usage is at or above any hard line, it is a hard stop.
3. Otherwise, if usage is at or above an ask line that this session hasn't passed (section 4), it is an ask stop.
4. Otherwise work continues.

**A model line applies only when the guard knows the session is on that model.** A Fable line doesn't stop a session running on Sonnet. This holds for ask and hard lines alike.

- **Where the model comes from.** The guard records each session's model, with the time, from the `SessionStart` and `PostModelSwitch` hooks and from the status line input. The newest record wins.
- **When nothing is recorded,** the guard reads the model named in the last assistant message of the session's transcript (the hook input gives its path). It does this only when a model line is at its stop, so the cost is rare.
- **Matching.** The meter matches when its key appears as a word in the model's id or display name, ignoring case (`fable` matches `claude-fable-5-2`).
- **Still unknown.** The line doesn't apply, and the guard warns once per session that it can't tell the model. At the first prompt of a session the transcript is empty, so the prompt is let through and the first tool call decides.
- **Known limitations.** With the model unknown, a reply that makes no tool calls gets past a model line. A subagent running a different model is judged by its parent session's model.

### 3. Scopes and where they are stored

| Scope | Stored in | Set by |
|---|---|---|
| Everywhere | `config.json` in the guard's data folder, under a `limits` key | `limit …` |
| Project | `<project>/.claude/credit-guard.json`, same `limits` shape | `limit … --project` |
| Session | `state.json`, under that session's entry | `limit … --session` |
| Session, at launch | Not stored: read from the environment on every call | Environment variables |

```json
{ "limits": { "5h": { "ask": 80, "hard": 95 }, "fable": { "ask": 50 }, "credits": { "hard": 35 } } }
```

- **Project folder.** In hooks it is `CLAUDE_PROJECT_DIR`, else the hook input's `cwd`. In the status line it is the project folder from the status line input, else its current folder. In a terminal it is the current folder.
- **The project file** can be committed to share a limit with a team, or git-ignored. The README says both.
- **`credits` is set everywhere only**, not per project or session. Its tripwire state is shared by the whole machine.
- **At launch,** for unattended runs:
  - `USAGE_GUARD_LIMIT="5h 80, fable 50"` sets session lines with the command grammar (`--hard` allowed).
  - `USAGE_GUARD_SESSION_5H=25` and `USAGE_GUARD_SESSION_WEEK=10` keep working and mean `5h +25` and `week +10`.
  - An invalid value is ignored with one warning, as today.
- **Launch lines and command lines are separate lines in the session scope.** Both apply, like any other lines, so no rule is needed for which wins.
  - Launch lines are never written to `state.json`; only their baselines are, as today. Resuming without the variable removes them, as 0.2.0 documents.
  - `limit … off --session` removes only a line set by command. `limits` shows a launch line as "set at launch" and says to resume without the variable.
  - A line set by command stays with the session id, so it survives `--resume` until it is turned off.
- **In a terminal,** `--session` needs the id: `--session <session-id>`. Without one it is an error with a hint.

### 4. Reaching a line

**Hard line.** As today: the guard blocks the prompt or tool call and ends the turn. The message says how to change the limit.

**Ask line.** The guard stops the same way. The message says how to continue:

```text
Usage guard: 5-hour limit at 80.4% (your limit: 80%, set for this project). Resets Thu 3 Dec 11:20.
Work stopped. To use the rest in this session, type /credit-guard:continue
```

**Continue.** `/credit-guard:continue` lets this session past the ask lines it has reached.

- **What it covers.** For each meter at an ask stop, the session records the highest ask line it has reached, with that meter's reset time. Ask lines at or below it are skipped until the meter resets. A higher ask line still stops later. A new window is detected as the session cap does it today (a reset time more than 5 minutes later).
- **Only this session.** A forgotten job in another window stays stopped.
- **Never hard lines, never credits.**
- **A `+N` session budget is an ask line.** Continue passes it for the current window.
- **Only a person can give it.** The guard's hook acts on the typed line itself. An unattended job has no one to type it, and a stopped turn can't run tools.
- **From a terminal:** `continue <session-id>`, with the exact command printed in the stop message as `ack` is today. `continue --all` covers every session on the machine. Run from inside Claude Code's own shell tool, `continue` refuses (best effort, by environment).
- **With nothing stopped,** it says so and changes nothing.

**A model line.** The message also offers the other way out: switch model with `/model`. The session's recorded model then changes and the line no longer applies.

### 5. Reading the meters

- **Usage address.** Read the `limits` list first: `session` is the 5-hour meter, `weekly_all` the weekly meter, and each `weekly_scoped` entry with a model display name is that model's meter. Use `percent_precise`, else `percent`, clamped as today. If `limits` is missing or unusable, fall back to the `five_hour` and `seven_day` keys as today. A non-null `seven_day_opus` or `seven_day_sonnet` fills the `opus` or `sonnet` meter when `limits` didn't.
- **Status line.** Unchanged for the 5-hour and weekly meters. It also records the session's model.
- **Two sources.** The higher of the fresh readings wins, as today.
- **Credits.** Unchanged: `extra_usage.used_credits`, with `is_enabled`.

### 6. When a meter can't be read

- **Hard lines** keep today's rules, generalised. The guard stops when the last known value is within 10 points of the line (today: 85 for a 95 line), with the same exception for a missing or expired login token.
- **Ask lines** let work continue and warn once per session. Their purpose is pacing, so a data gap must not stop work.
- **Model meters** depend on the usage address alone. While it is down, a model's ask line doesn't stop.
- **Credit rules** are unchanged.

### 7. Defaults by plan

| What Anthropic reports | Lines with nothing set |
|---|---|
| Credits on | Hard at 95% on `5h` and `week`, and `credits` hard at $0 (the tripwire). This is today's behaviour. |
| Credits off | None. The guard does nothing until a limit is set. |
| Not known yet | As "credits on", until the first successful read. The last known answer is remembered through an outage. |

- **The two default 95% lines are part of credit protection.** They exist only while credits are on and the `credits` line is $0. A credit budget above $0 drops them, as today. So does `limit credits off`, which turns credit protection off and says so plainly. A 95% line the user set stays in every case.
- **Turning a default off.** `limit 5h off --hard` on a credits-on account stores "off" for that slot, which is different from "not set". `limits` then shows the hard stop as turned off by the user. Setting a number brings it back.
- **First run with no lines** shows one note, once per machine: the guard is installed, no limits are set, run `/credit-guard:setup`.
- **One change for 0.2.0 installs.** An account with credits off, and no thresholds in `config.json`, loses its 95% stops when it updates. Those stops protected nothing there, because Anthropic stops such an account at 100% anyway. The changelog and README say so, and the first-run note tells the user to set a limit. Thresholds that were set in `config.json` carry over (section 10).

### 8. Commands

The same words work after `/credit-guard:` in Claude Code and after `node <install dir>/usage-guard.js` in a terminal.

| Command | What it does |
|---|---|
| `limit <meter> <number> [--hard] [--project \| --session]` | Sets a line. `limit 5h 80`, `limit fable 50 --project`, `limit credits 35`, `limit 5h +25 --session`. |
| `limit <meter> off [--hard] [--project \| --session]` | Removes a line. |
| `limits` | Shows each meter's usage, the lines that apply here, and where each comes from. |
| `continue` | Passes the ask lines this session has reached (section 4). |
| `setup` | Guided setup. Claude Code only. |
| `status`, `ack`, `statusline on\|off` | As today. `status` stays JSON and gains the new fields. |

`limits` would print something like:

```text
5-hour   41%   ask at 80% (everywhere) · hard stop at 95% (default)   resets Thu 11:20
Weekly   52%   hard stop at 95% (default)                             resets Mon 15:59
Fable    27%   ask at 50% (this project)                              resets Mon 15:59
Credits  $12.50 of $40.00   stop on any new spend (default)
```

**How the slash commands run.** The guard's prompt hook recognises `/credit-guard:limit`, `/credit-guard:limits` and `/credit-guard:continue` in the typed line and runs them itself.

- They work while the guard has stopped work.
- They cost no usage when the result can be shown by blocking the prompt with the result as the reason.
- A skill file for each still exists, so the command appears in the menu with its argument hint.

**Guided setup.** `/credit-guard:setup` is a skill that needs Claude, so it isn't available while work is stopped.

1. It reads `limits` to learn which meters the account has and whether credits are on.
2. It asks two to four questions with choices: what to protect against, at what numbers (with a suggestion), and everywhere or this project. The credit questions appear only when credits are on.
3. It runs the matching `limit` commands, offers the status line, and shows `limits`.

**Bad input** gets a one-line reason and an example. A meter the account doesn't report gets a list of the ones it does.

### 9. Status line

```text
5h 41%/80 · wk 52% · fable 27%/50 · credits $12.50/$35.00
```

- `/80` is the nearest line that applies to this session.
- A model meter appears when it has a line.
- The credits part appears only when credits are on, or when their state can't be read.
- The session budget display and the stopped marker stay. An ask stop is marked differently from a hard stop.

### 10. Moving from 0.2.0

- Old `config.json` keys are read as lines when `limits` doesn't set the same thing: `threshold_five_hour` and `threshold_seven_day` become hard lines, `credit_cap_usd` becomes the `credits` line. `near_limit_fail_closed` becomes the 10-point margin of section 6.
- The first `limit` command writes the new shape and removes the old keys it replaced.
- The other settings, `USAGE_GUARD_OFF`, `USAGE_GUARD_TZ`, the session variables, `ack` and the manual install are unchanged. The manual install uses the terminal commands.

### 11. README

The author asked for a README that is easier to read. Target: about 150 lines, no section longer than one screen.

1. **Top.** One sentence for every plan: set your own limits on Claude Code usage (5-hour, weekly, Fable, credits). Then one example stop message.
2. **Install,** then `/credit-guard:setup`.
3. **Common setups,** each one or two lines and a command:
   - Don't let a forgotten job eat my 5 hours.
   - Make Fable last the week.
   - Never spend credits (Team seats).
   - A monthly credit budget.
   - A tighter limit for one repo.
   - Cap one unattended run.
4. **When a limit is reached:** stop, continue, hard stops.
5. **Commands** table.
6. **Plans:** which were tested and when. Team and Max: tested. Pro, Ultra and Enterprise: expected to work, not yet tested.
7. **FAQ,** short.

Details move to `docs/how-it-works.md` (sources, the token, missing data, what it can't do, known limitations), `docs/reference.md` (every setting, variable and file) and `docs/manual-install.md`.

The plugin and marketplace descriptions and keywords change to match the new first sentence. The name `credit-guard` stays.

### 12. Version

0.3.0, in `package.json` and `plugin.json`, with a changelog entry.

## Check first

Each of these is undocumented and could change the build. The builder checks them before building on them.

| Check | If it fails |
|---|---|
| The prompt hook receives plugin-prefixed command lines as typed. | Use the `UserPromptExpansion` event. If neither works: while work is not stopped, the skills run the terminal command; while it is stopped, `limit` and `continue` are terminal-only and the stop message prints the exact commands. The tool-call hook never lets `continue` through. |
| A blocked prompt's reason reads as a normal reply, not an error. | Let the line through to its skill, which shows the hook's result. This costs a little usage. |
| `SessionStart` and `PostModelSwitch` inputs carry the model. | Use the status line and the transcript (section 2). |
| The transcript's assistant messages name the model. | Use the hooks and the status line alone. A session with neither has an unknown model, and model lines don't apply to it. |
| The status line input carries the project folder. | Use its current folder. |
| Claude Code accepts `SessionStart` and `PostModelSwitch` in a plugin's `hooks.json` and in `settings.json`, and which version first knew each. | See "Claude Code version" below. |

Live checks spend a little of the author's usage. The builder asks before running them.

## Claude Code version

0.3.0 adds two hook events, `SessionStart` and `PostModelSwitch`, to the plugin's `hooks.json` and to the manual install's hook list. An older Claude Code may not know `PostModelSwitch`, and how it treats an unknown event is not documented.

- 0.3.0 states a minimum Claude Code version: the first one that knows both events. The builder finds it in Claude Code's changelog, and puts it in the README, the changelog and the plugin manifest if the manifest can require a version.
- The README's install lines for older Claude Code versions are removed if they fall below that minimum.
- If the minimum turns out to be newer than the version the author tested 0.2.0 on (2.1.334), the builder stops and tells the author before going on.

## Verification

- All existing tests pass unchanged, except where this design changes behaviour on purpose.
- New tests cover:
  - parsing the `limits` list, the fallback keys and model meter keys;
  - combining lines across scopes, including a looser project line that must not lift a global one;
  - ask and hard stops, and each rule of continue (covers only reached lines, only this session, ends at the reset, never hard lines or credits);
  - model lines against a matching, a different and an unknown session model, with the model coming from each source;
  - launch lines and command lines in one session, and `off` for each;
  - turning a default off, and `credits off`;
  - missing-data rules for hard, ask and model lines;
  - defaults for credits on, off and unknown;
  - each command, with valid and invalid input, in each scope;
  - the typed-line handling in the hook, including while stopped;
  - reading 0.2.0 config files, and the rewrite on the first `limit` command;
  - the status line text;
  - the launch variables.
- CI stays green on the three operating systems.
- Live checks on the author's machine, with their OK:
  - a low ask line stops a `claude -p` prompt before anything is sent;
  - the typed continue lets the next prompt through in that session only;
  - the Fable meter appears in `limits`, and a Fable line stops a Fable session but not one on another model.
- The README claims only what was run.

## Left to the builder

- Module layout, and the wording of messages, command output and skills.
- The marker for an ask stop in the status line.
- How `limits` lays out its table.
- Which of the two hook events carries the typed commands (see "Check first").
- The setup skill's exact questions and suggested numbers.

## Later (not in this change)

- **A click-Yes prompt mid-task.** Claude Code can show a Yes/No prompt before a tool call. The docs don't say whether "skip all permissions" mode answers it by itself, so it needs a live test first.
- **Pace limits:** ask when weekly usage runs ahead of an even pace, for example 60% used by Tuesday.
- **A heads-up before a line,** for example a note 10 points before it.
- **A desktop notification** when an unattended job is stopped.
- **A usage history** and a weekly report.
- **The web page** of approach C.

## Calls made by Claude, not the author (check these)

- **Lines never override each other.** A project or session line can only add an earlier stop. The alternative was "the most specific scope wins", which would let a repo file loosen a personal limit.
- **A stop asks by message, and you confirm by typing `/credit-guard:continue`.** There is no dialog in this change.
- **Continue covers only the session where it was typed,** until that meter resets.
- **"Ask" is the default strength** for limits the user sets. Credits are always hard.
- **With credits off, the guard has no default limits** and does nothing until one is set. A 0.2.0 install on such an account loses its 95% stops on update, with a note.
- **A model line applies only when the guard knows the session is on that model.** With the model unknown it lets work continue and warns, for hard lines too. The alternative, stopping when unsure, would stop unattended jobs on other models.
- **The session's model is read from the transcript** when no hook or status line has recorded it.
- **Limits set at launch and by command are separate lines** in the session scope, and both apply.
- **The two default 95% stops belong to credit protection.** `limit credits off` drops them too.
- **0.3.0 needs a Claude Code version that knows the two new hook events.** Older versions are not supported.
- **If the hook can't see typed commands, `continue` works from a terminal only.** The guarantee that an unattended job can't continue by itself is kept over convenience.
- **The name `credit-guard` stays.** Renaming would break the install ID and data folder one day after the first release.
- **Project limits live in `.claude/credit-guard.json` in the repo.**
- **`credits` can be set everywhere only.**
- **`USAGE_GUARD_LIMIT`** is added for unattended launches.
- **The README is split** into a short front page and three detail pages.
- **Version 0.3.0,** not 1.0.0.
