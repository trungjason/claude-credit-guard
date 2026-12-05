# Getting out of a stop from inside Claude Code: design

Date: 2026-12-05. Status: approved by the author on 2026-12-05. Release: 0.4.0 (milestone 1 of the roadmap at the end).

## Intent and why

**The bug (the author's words, paraphrased).** The guard stopped work. Typing `continue` or trying to switch the guard off did not get the session going again, and it felt as though getting out needed Claude, and so usage.

**What is true today.** The prompt hook already answers a typed `/credit-guard:continue`, `:limit` and `:limits` on the machine and drops the prompt, so no usage is spent (`parseTyped` in `lib/commands.js`, `typedCommand` in `usage-guard.js`). The author still got stuck, for four reasons:

1. There is no `off` or `on` command. Any other typed line is a normal prompt, and the stop blocks it. The only switch is `USAGE_GUARD_OFF=1`, which means restarting Claude Code.
2. `continue` refuses hard stops, and the built-in 95% stops on a credits-on account are hard. The stop the author met was one of these.
3. A session keeps the hooks of the version it started with. A session started on 0.2.0 recognises no typed command at all.
4. `syncRuntime` (`lib/runtime.js`) copies the guard into the data folder whenever the version marker differs from its own version. Old and new sessions overwrite each other's copy, so the status line and terminal commands run whichever was written last.

**Success.** Whatever stopped a session, its stop message names a command the user can type in Claude Code that gets them going, and that command works without a model call.

## Goals

1. Typed `/credit-guard:off` and `/credit-guard:on`, answered by the hook. `off` pauses the guard for this session; `off --all` pauses it in every session. Each lasts until the matching `on`.
2. `continue` also passes the built-in 95% stops, for this session and until that meter resets.
3. Every stop message names its way out.
4. A session running an older version than the newest one seen says so and points to `/reload-plugins`.
5. The runtime copy is never downgraded.

## Non-goals

- Making a 0.3.1 or older session understand the new commands. Its code is already on disk; only `/reload-plugins` or a restart helps. The changelog says so.
- A pause with a timer ("off for 1 hour"). It may come later.
- Any change to what a credit stop protects.

## Anti-goals

- Claude switching the guard off or continuing by itself. Only a person can lift a stop: `off` from Claude Code's own shell tool is refused, like `continue` is today.
- `continue` passing a limit the user set with `--hard`, the credit tripwire, the credit budget or the "can't confirm usage" stop. Those stay hard.
- A pause that is forgotten silently. The status line shows it, and a pause everywhere reminds once per session.

## Constraints

As in the flexible-limits design: Node 20, built-ins only, `node:test`, no dependencies; `test/privacy.test.js` scans this file; nothing is committed or pushed until the author asks.

## Approaches

- **A. More typed commands answered by the hook (chosen).** This extends what already works and keeps the rule that only a person lifts a stop.
- **B. Allow `! node …/usage-guard.js continue` from the prompt.** Rejected. The guard can't tell the user's `!` command apart from Claude's shell tool. Lifting the `CLAUDECODE` refusal would let Claude continue by itself.
- **C. An off-switch file created from a terminal.** Rejected as the main path: it means leaving Claude Code, which is the friction being removed.

## Design

### Commands

- `TYPED` becomes `^/credit-guard:(limit|limits|continue|off|on|ack)(?:\s+(.*))?$`. A typed `ack` gives the tripwire stop an exit inside Claude Code.
- In Claude Code:
  - `off` and `on` act on this session;
  - `off --all` and `on --all` act on every session.
- In a terminal:
  - `off <session-id>` and `on <session-id>`;
  - `off --all` and `on --all`.
  - `off` is refused when `CLAUDECODE` is set. `on` is never refused, because it only makes the guard stricter.

**Replies**
- "Usage guard: off in this session until you type /credit-guard:on." When credits may be spent, it adds "Credit protection is off too."
- "Usage guard: off everywhere until /credit-guard:on --all."
- `on` while the guard is off everywhere: "The guard is off everywhere; type /credit-guard:on --all."

### Where the pause lives

The pause is stored in `state.json`, as `state.paused = { all: { at } | null }` and `sessions[id].paused = { at }`.
- A pause is a switch, like `USAGE_GUARD_OFF`, not a limit, so it doesn't go in `config.json`.
- State is already written under the lock and read by the hook and the status line.
- A corrupt state file resets to "on", which is the safe direction.
- A session pause ends when the session entry is pruned.

### Hook

- Model events are still recorded while paused.
- Typed commands are answered first, as today.
- If `USAGE_GUARD_OFF` is set, or the guard is paused for everywhere or for this session, the call is allowed.
- While the guard is off everywhere, each session gets one reminder through `warned`: "Usage guard is off everywhere since <time>. /credit-guard:on --all turns it back on."

### Status line

It prefixes `guard off ·` for a session pause and `guard off (all) ·` for a pause everywhere.

### `continue` and the default stops

- A hard verdict carries its line. A line with scope `default` gives `stop: 'default'`.
- `recordAskStop` records `ask` and `default` stops.
- `applyContinue` sets `default: true` in the pass for that meter and window.
- `decide` drops default lines covered by such a pass before checking hard lines.
- The "can't confirm usage" band stays `stop: 'hard'`, so continue never passes it.
- The reply: "Usage guard: continuing past the default 5-hour stop (95%) in this session until it resets (<time>)." When the account has credits on, it adds: "The credit tripwire still stops at the first cent spent."

### The way out, per stop

`continueHint` becomes `wayOut`, and `OVERRIDE` ("start Claude Code with USAGE_GUARD_OFF=1") is removed.

| Stop | Text appended |
|---|---|
| ask, budget, default | Type /credit-guard:continue to use the rest in this session, or /credit-guard:off to pause the guard. (In a terminal: the `continue` command.) A model limit also suggests /model. |
| user hard line | To change it: /credit-guard:limit <meter> off --hard, or a higher number. Or /credit-guard:off. |
| tripwire | Check your spend, then type /credit-guard:ack. Or /credit-guard:off. |
| credit budget | Raise it with /credit-guard:limit credits <dollars>, or /credit-guard:off. |
| can't confirm usage | It clears when usage can be read again. /credit-guard:off pauses the guard. |

### Versions

- Each hook writes `state.newestVersion = max(own, stored)` under the lock, only when the value changes.
- A hook older than that adds to its stop message: "This session runs credit-guard <own>, but <newest> is installed: type /reload-plugins first."
- `syncRuntime` copies only when its own version is the same as or newer than the marker (semver compare).

### Skills

- `skills/off/SKILL.md` and `skills/on/SKILL.md`, with `disable-model-invocation: true`, in the style of `skills/continue`.
- If the model sees them, the hook did not get the command. Run nothing. Suggest `/reload-plugins`, or the terminal command.

### Docs

- README: when a limit is reached, the commands table, and the FAQ on switching it off.
- `docs/reference.md`: commands and the state fields.
- `docs/how-it-works.md`: Continue and Defaults.
- CHANGELOG 0.4.0, with "Run /reload-plugins in sessions that were open during the update."

## Tests

- **`commands.test.js`**
  - `parseTyped` accepts `off`, `on`, `off --all` and `ack`, and rejects `/credit-guard:offline`, `/credit-guard:onboard` and `please /credit-guard:off`.
  - `runOff` and `runOn` replies.
  - The `CLAUDECODE` refusal for `off`.
  - `on` while the guard is off everywhere.
- **`decide.test.js`:** a default line is passed by a `default` pass. A user hard line at 95 is not passed, and neither is the "can't confirm usage" band.
- **`session.test.js`:** `applyContinue` sets `default`.
- **`cli.test.js`**
  - Hook flow: stopped, then `off`, the next prompt is allowed, then `on`, and it is stopped again.
  - `off --all` covers a new session id.
  - The status line shows the pause.
  - Each stop's way-out text.
  - The reload hint.
- **`plugin.test.js`:** `syncRuntime` doesn't downgrade, and the new skills exist.
- **`docs.test.js`:** the version is 0.4.0.

**Manual check**
1. Run `limit 5h 1` and send a prompt: it is stopped.
2. Type `/credit-guard:off`: the reply comes with no model call, and the next prompt goes through.
3. Type `/credit-guard:on`: the next prompt is stopped again.
4. The log shows `COMMAND off` and `COMMAND on`.

## Roadmap (each milestone gets its own spec before it is built)

The order and these choices are the author's, from research into Claude Code issues, community threads and similar tools on 2026-12-05.

- **0.4.1 Reliability.**
  - Show the stop reason as a `systemMessage` too, because Desktop and IDE extensions don't show a block's reason.
  - Make sure injected prompts (task notifications, scheduled prompts) can never act as a typed command.
  - Accept a usage report that carries only credits or omits a meter (Enterprise logins).
  - Document that plugin hooks may skip a session's first prompt.
- **0.5.0 Warnings and clean stop.**
  - `limit 5h 70 --warn` notifies the user once per window and never stops.
  - A few points before a stop (`wind_down_points`, default 3), Claude is told to finish the current step, to commit only if it has been committing in this task, and to end with a handoff note. This is sent as `additionalContext`.
- **0.6.0 Pace.**
  - Even-pace projection (`usage / time elapsed`), shown in the status line as a run-out time.
  - An opt-in `limit week pace` ask stop.
  - Skipped early in a window (`pace_min_fraction`, default 0.2).
- **0.7.0 Alerts and check.**
  - A desktop notification once per stop, on by default, turned off with `/credit-guard:notify off` or `USAGE_GUARD_NOTIFY=0`.
  - A `check` command for scripts and CI: exit 0 for ok, 1 for an ask stop, 2 for a hard or credit stop, 3 for unknown.
