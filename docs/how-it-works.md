# How the guard works

[Back to the README](../README.md)

## When it runs

Claude Code runs the guard at these points:

- before your prompt is sent (`UserPromptSubmit`);
- before and after each tool call (`PreToolUse`, `PostToolUse`), subagents included;
- when a session starts and when you switch model (`SessionStart`, `PostModelSwitch`), only to note which model the session uses. These never block.

**Early warning.** Within 10 points of a limit the guard says so once, with the time you'll reach it at the pace of the last hour. `/credit-guard:set heads-up 5` changes the distance, `off` switches it off. For a low limit the warning starts at half of it. Credit budgets and session budgets get one too.

**What a reply promises.** After a `limit` command the guard makes the same decision the next prompt will get, and says the result: whether that prompt will stop, and if not, what keeps the limit from acting. It shows at most two notes. The next prompt can still differ if usage changes in between.

When a limit is reached, the guard blocks the prompt or tool call and ends the turn. The message says which limit was reached, where it was set and when it resets.

## Where the numbers come from

The guard reads usage from two places and uses the higher figure:

- **The status line.** Claude Code passes its `rate_limits` data (5-hour and weekly) to the status line command, with the session's model and project folder.
- **Anthropic's usage address.** `GET https://api.anthropic.com/api/oauth/usage`, the same data the `/usage` command shows. It also reports per-model weekly limits (for example Fable) and usage credits. The guard calls it using the login token Claude Code already keeps, and only as often as it needs to. On macOS the token comes from the Keychain.

**How often it asks.** The status line already gives the 5-hour and weekly figures, so the usage address is needed for credits (spent only once a plan meter reaches 100%) and for model limits. The guard asks every 15 minutes while usage is 30 points or more from the nearest of those, every 5 minutes from 10 to 30 points, and every minute when closer. Without a fresh status line (none installed, a headless run, an idle window) it asks every minute, as the usage address is then the only source for every figure. `endpoint_max_s` sets the 15 minutes; `60` restores once a minute everywhere.

**When it's refused.** If Anthropic rate-limits a call (HTTP 429), the guard waits longer each time, up to 5 minutes, and after a success it eases back one step at a time rather than straight to the shortest wait. The log notes when a call succeeds after failures.

A wait the server asks for is kept for 30 minutes at most.

**Several windows open.** Every open window writes its status line figures, and an idle one repeats those of its last reply. Usage only rises within a window, so the guard ignores a status line figure lower than one it has already seen in that window, or from a window that has ended. If usage really fell (a limit reset), the usage address confirms it within a minute; when that address can't be read, the guard believes the lower figure after a minute. Sessions that had been continued past a limit are then stopped by it again.

**Behind a proxy.** The guard uses the same `HTTPS_PROXY` and `NO_PROXY` variables as Claude Code. The connection is encrypted between the guard and Anthropic, so the proxy can't read the token. SOCKS proxies aren't supported.

The usage address is undocumented and may change. The guard reads its newer `limits` list first and falls back to the older `five_hour` and `seven_day` keys.

All sessions on the machine share one state file, so they share one view of your account. Anthropic reports usage for the whole account, so other sessions' use counts toward every limit.

## The login token

The token is only ever sent to `api.anthropic.com`, and never along a redirect. It is never printed, logged, stored or refreshed. The plugin declares that one host in its manifest.

**Several profiles.** If you run more than one Claude Code profile (`CLAUDE_CONFIG_DIR`), install the guard in each profile that should have one. Each install reads its own profile's login, from that folder's `.credentials.json` or, on macOS, from that profile's own Keychain entry. It does so even when you run its commands from a terminal without `CLAUDE_CONFIG_DIR` set.

## How limits combine

Every limit that applies is checked, and none overrides another. The first one usage reaches stops the work.

- Limits come from four places: everywhere (`config.json`), the project (`.claude/credit-guard.json`), the session (set with `--session`), and the launch environment (`USAGE_GUARD_LIMIT`).
- A project or session limit can add an earlier stop. It can never lift a stop set elsewhere. So a file in a cloned repo can only make the guard stricter, and the stop message names where the limit came from.
- Each meter can have an ask limit and a hard limit in each place.
- The project file comes with the repo, so it isn't trusted: it must be a regular file of at most 64 KB, and its text is never repeated in messages.
- A `config.json` or project file that can't be read is reported, and a `limit` command won't overwrite it.

## Continue

`/credit-guard:continue` lets one session past the ask limits it has reached, and past the built-in 95% stops, until that meter resets. A higher ask limit still stops later, and an ask limit or session budget you set again applies again. Hard limits you set with `--hard`, credit stops and "can't confirm usage" stops are never passed. A new window is detected when the reset time moves by more than 5 minutes.

`/credit-guard:off` switches the guard off in this session, whatever stopped it; `/credit-guard:off --all` does so in every session. It lasts until `/credit-guard:on` (or `on --all`). The status line shows `guard off`, and with `--all` every session is reminded once.

Only a person can continue, clear the tripwire, switch the guard off or loosen a limit. The guard's own hook acts on the typed line, so it uses no usage. Run from Claude Code's own shell tool, `continue`, `off`, `ack` and a `limit` that allows more than now all refuse; adding or tightening a limit works. The guard also refuses tool calls that reach around this: running its hook by hand, changing its files or the project limits, or switching it off in a settings file. This is best effort. Claude runs with your own rights, so a script written to hide what it does can still get past it.

Every stop message ends with what to type to go on. A session keeps the hooks of the guard version it started with: after an update, a stop in an older session says to type `/reload-plugins`.

## Which model a session uses

A model limit (for example `fable 50`) applies only when the guard knows the session runs on that model. It learns the model from the `SessionStart` and `PostModelSwitch` hooks and from the status line, newest first. When nothing is recorded and a model limit is at its stop, it reads the model from the last reply in the session's transcript.

If the model is still unknown, the limit isn't applied, and the guard warns once per session.

## Sessions that don't use your plan

The guard's figures are for your subscription login. On Amazon Bedrock, Google Vertex AI or Microsoft Foundry your plan's limits don't apply, so the guard says so once and doesn't stop the session. When `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` or `CLAUDE_CODE_OAUTH_TOKEN` is set, the guard can't tell whether Claude Code uses it: it warns once and keeps checking your limits.


## When usage can't be read

- **Hard limits** stop when the last known figure was within 10 points of the limit (`unconfirmed_margin`), because the guard can't confirm you're still under. If the login token is missing or expired, they stop only at the limit itself: a stopped session never refreshes the token, so stopping earlier could lock you out for days.
- **Ask limits** stop when the last figure of the window that is still running had already reached them: usage only rises within a window. The message gives that figure, and `continue` works. Otherwise they let work continue and warn once per session. If Anthropic resets your limits early while usage can't be read, you may have to type `continue` once.
- **Model limits** depend on the usage address alone. While it is down, an ask limit works as above and a hard one follows the hard-limit rule.
- **Credits.** Credits are spent only once a plan meter is used up. So while the status line is fresh, both plan meters are at or under 90%, and neither has gone above 90% since the last credit reading, the guard keeps using that reading's figure: the tripwire stays on and the status line shows the figure with its age, for example `credits $12.50/$40.00 (12m ago)`. Otherwise, if the credit spend can't be read, the tripwire pauses and the guard warns. With a credit budget set, it stops near the plan limit (98%, or 100% with a token problem) rather than spend blind.

## Defaults

With nothing set:

- **Credits on** (or not known yet): stops at 95% of the 5-hour and weekly limits, and a tripwire that stops at once if a credit is spent. To carry on after a tripwire stop, type `/credit-guard:ack`. `/credit-guard:continue` passes a 95% stop for the session; the tripwire still applies.
- **Credits off:** no stops. The first prompt shows a note pointing to `/credit-guard:setup`.

A credit budget above $0, or `limit credits off`, drops the two default 95% stops. `limit 5h off --hard` drops one of them.

## What it can't do

- **Interrupt a reply in progress.** A plain-text reply has no tool calls, so the guard can't step in, and one turn can go past a limit.
- **Guard claude.ai** on the web, desktop or phone, or Claude Code on your other computers. It only sees Claude Code on this machine.
- **Change your org's billing settings.**

## Known limitations

- **Idle windows can show old numbers.** An idle Claude Code window can redraw its status line with outdated figures. The guard ignores figures it can tell are old (see above). Right after a real drop in usage, it can stop early for up to a minute.
- **Missing reset times.** When the usage address returns no reset time, a stop message leaves the time out or says "can't confirm".
- **Old readings count when nothing newer exists.** A 5-hour or weekly reading up to 5 minutes old is still used. A model or credit reading lasts until the next check is due, plus 5 minutes.
- **Far from a limit, changes show up later.** A model limit 30 points or more from its stop is checked every 15 minutes, so a jump in that meter shows up to 15 minutes late. Weekly model meters move slowly, and the checks speed up as the meter nears the stop.
- **Unknown model.** With the model unknown, a reply that makes no tool calls gets past a model limit. A subagent on a different model is judged by its parent session's model.
- **Session budgets count the whole account.** `limit 5h +25 --session` stops that session once the account's usage has risen 25 points since it started, so other sessions' use counts too.
