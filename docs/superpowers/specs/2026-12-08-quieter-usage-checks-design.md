# Fewer calls to the usage address: design

Date: 2026-12-08. Status: approved by the author on 2026-12-09. Release: 0.5.0.

## Intent and why

**The problem.** Anthropic's usage address (`GET /api/oauth/usage`) keeps answering HTTP 429. On the author's machine, 64 of 68 log lines on one day were `refresh failed: http-429`, and the endpoint went about 30 minutes between successful reads. No 429 carried `Retry-After`. Even at one call every 5 minutes (the backoff cap) the calls were still refused, so the allowance is small or shared with something else on the same login (Claude Code's own `/usage`, for example).

The guard makes things worse in two ways:

1. It asks every minute whenever it can (`endpoint_ttl_s: 60`), even when usage is far from every limit.
2. After one success it resets the backoff to zero (`usage-guard.js`, `backoffCount = 0`), so it goes straight back to once a minute and is refused again.

**What it costs the user.** The 5-hour and weekly figures keep arriving through the status line, so plan limits still work. Credits are the problem: with no fresh endpoint reading, the credit tripwire pauses ("can't read credit spend (http-429)"), the status line shows `credits ? (stale: http-429)`, and model limits (for example Fable) read as unknown after 5 minutes.

**The author's call.** Credit usage doesn't need checking often. Usage credits are spent only once a plan meter is used up, so while the plan meters are well under 100% a fresh credit figure every minute buys nothing.

**Success.** On a normal working day, far from every limit, the guard makes a few calls an hour instead of up to 60. The "can't read credit spend" warning and `credits ?` don't appear just because the endpoint is rate-limited while usage is far from the limits. Near a limit, protection is exactly as tight as today.

## Goals

1. **Headroom-paced checks.** How often the guard calls the usage address depends on how far usage is from the nearest point where the endpoint matters (see "The interval" below): every 15 minutes when far, every 5 minutes in between, every minute (today's cadence) when close.
2. **Readings last as long as the interval.** A model-meter or credit reading from the endpoint stays usable until the next check is due (plus a grace period), so a 15-minute interval doesn't turn model limits into "unknown" after 5 minutes.
3. **Credits inferred safe far from the plan limits.** When the status line is fresh and both plan meters are at most 90%, credit spend can't have started. The tripwire then treats the last known credit figure as current: no "can't read credit spend" warning and no `credits ?`.
4. **Gentler recovery after 429.** A success lowers the backoff count by one instead of resetting it to zero.
5. **Honest status line.** When the last refresh failed, the credit figure shows the last known value and its age (`credits $12.34 (12m ago)`), not `?`.
6. **A diagnostic log line.** When a refresh succeeds after failures, log `refresh ok after N failures`. Log whether a 429 carried `Retry-After`. Today only failures are logged, so it's impossible to see how often calls succeed.

## Non-goals

- Finding out what else uses the endpoint's allowance, or sharing Claude Code's own usage fetch. Neither is visible to a plugin.
- Changing the 5-hour and weekly logic. Those meters still come from the status line, and when the status line is missing or stale, the 1-minute cadence applies to them as today.
- Removing the "usage data unavailable" warning when the status line *and* the endpoint are both unavailable (for example the first prompt after a long idle). With fewer calls, the endpoint should have allowance left at that moment, but this design doesn't change that path.
- A new user command. The behaviour is automatic.

## Anti-goals

- **Any loss of protection near a limit.** Within 10 points of any line the endpoint is needed for, the guard checks every minute and treats stale data exactly as today.
- **Inferring "no credits spent" from a status line that might be old.** The inference needs a fresh status-line reading and a 10-point margin under 100%, because an idle window can redraw old, lower figures (see "Known limitations" in `docs/how-it-works.md`).
- **Model limits going quiet.** A model limit near its stop gets the 1-minute cadence, like a plan limit.

## Constraints

As in earlier designs: Node 20, built-ins only, `node:test`, no dependencies. `test/privacy.test.js` scans this file. Nothing is committed or pushed until the author asks. Existing tests that pin `endpoint_ttl_s: 30` keep working: `endpoint_ttl_s` stays the near-limit interval.

## Approaches considered

- **A. Headroom-paced checks (picked).** The interval scales with how far usage is from the nearest line the endpoint is needed for. Far fewer calls in normal work, same protection near limits. Costs some logic in the refresh path and the reading-validity rules.
- **B. A longer fixed interval** (10 minutes, backoff cap 30 minutes). A two-number change, but near a limit credit spend could go unseen for 10 minutes: fewer calls in exactly the wrong place.
- **C. Call only near a limit.** The fewest calls, but the credit figure and model limits go stale for hours, and any way of spending credits that doesn't show in the plan meters would never be noticed.

The author picked A.

## The design

Points marked *(builder-check call)* were settled by Claude after a review of this draft, in line with the anti-goals. The author should check them.

### What the endpoint is needed for

The status line gives the 5-hour and weekly figures for free. The endpoint is uniquely needed for:

- **credits**: spend starts when a plan meter reaches 100%;
- **model meters**: the status line doesn't carry them;
- **5-hour and weekly**, but only when the status line isn't fresh (no status line installed, headless `claude -p`, or an idle window).

### The interval

Headroom is the smallest distance, in percentage points, between a meter and a line the endpoint is needed for:

| Meter | Figure used | Line(s) |
|---|---|---|
| Credits (whenever credit mode isn't `off`, even with credits switched off on the account: the user may switch them on at the limit; changed after review) | The higher of the 5-hour and weekly figures (`effectiveWindow`, falling back to `lastKnown` within the window) | 100 |
| Each model meter with a line in the view, including lines in `view.unknownModelLines`; a line the meter has already reached is skipped (changed after review) | That model's last endpoint figure | Each of its ask and hard lines |

Then:

| Headroom | Interval |
|---|---|
| ≥ 30 points | `endpoint_max_s` (new, default 900) |
| 10 to 30 points | min(300, `endpoint_max_s`) |
| < 10 points, or any needed figure unknown | `endpoint_ttl_s` (unchanged, default 60) |
| **Status-line reading not fresh** (older than `statusline_ttl_s`, or none) | `endpoint_ttl_s`, whatever the headroom |

The last row keeps today's behaviour wherever the endpoint is the only source for the 5-hour and weekly meters (no status line installed, headless `claude -p`, an idle window). Headroom pacing applies only while the status line is fresh. *(Builder-check call: pacing those meters on endpoint data alone would leave them unknown for most of each interval.)*

Model lines in `view.unknownModelLines` count because the session's model is resolved from the transcript only after the refresh. Counting them errs toward checking often, never toward missing a stop. *(Builder-check call.)*

The guard refreshes when the endpoint reading is older than the interval, or when the existing "reset passed while at a line" rule in `needsRefresh` fires. A missing endpoint reading still means refresh now. With nothing needing the endpoint (credits off, no model lines, fresh status line), the interval is `endpoint_max_s`, so credits-on/off and the model list still get updated now and then.

`endpoint_max_s: 60` restores today's behaviour. Values below `endpoint_ttl_s` are treated as `endpoint_ttl_s`.

The interval is recomputed on every hook call from current figures. As a meter rises (for example the 5-hour meter passing 90% on the status line), the next hook sees the shorter interval and refreshes at once if the reading is older than that.

### Which lines count

Today `refreshIfNeeded` runs before the session's view is built, and `needsRefresh` only sees the default view (global and default lines). The interval needs the lines that apply to the calling session (global, project, session and launch lines, and the session's model), so a project `fable 50` line counts. In `evaluate` and the status line, the view is built first from the pre-refresh state and passed to the refresh. Commands without a session (terminal `status`, `limits`) use the default view, as today.

### Backoff

- A 429 still sets `backoffUntil` from `Retry-After`, or from `endpoint_ttl_s × 2^(count−1)` capped at 5 minutes, as today.
- A success sets `backoffCount = max(0, backoffCount − 1)` and clears `backoffUntil`.
- After a **success**, the next call waits for the headroom interval since that success.
- After a **failure**, the next call waits only for `backoffUntil` (at most 5 minutes), never the full headroom interval. Waiting 15 minutes after a refused call would let a 20-minute validity window lapse before the retry. *(Builder-check call.)*
- In both cases `endpoint_ttl_s` since the last attempt is the floor, as today.

### How long an endpoint reading counts

- **Model meters and credits:** an endpoint reading counts as current while its age is at most interval + `stale_s`, where interval is the one computed for now (so up to 20 minutes when far, 6 minutes when close). This replaces `stale_s` alone in `effectiveWindow` (model keys only), `freshCredits`, `creditsStale` and `reportedMeters` (`lib/commands.js`).
- **Which view sets that interval:** the caller's view when it has one (`decide`, the status line, `evaluate`), and the default view otherwise. These functions take an optional view argument that defaults to `defaultView`. Call sites that already hold a view pass it, and the rest are left alone. *(Builder-check call: a default-view interval can only be shorter or equal for meters with no project or session line, so it never stretches validity.)*
- **5-hour and weekly:** unchanged. Fresh within their TTL, else usable up to `stale_s`.

### Credits inferred safe

`creditsStale` (and the tripwire warning and status line that use it) count credit spend as known, equal to `state.credits.used`, when all of these hold:

- a credit figure has been read at least once (`state.credits.used` is a number);
- the status-line reading is fresh (within `statusline_ttl_s`);
- both plan meters, taken as the higher of the status line and `lastKnown` in the current window, are at most 90%;
- **no plan meter has gone above 90% since that credit figure was read.** The guard keeps `state.peakSinceCredits` (the highest 5-hour or weekly figure seen from any source since the last endpoint reading that carried credits). It resets on each such reading. If it ever passes 90, the inference is off until a real credit reading arrives. Without this, a window could reach 100%, spend credits, reset to a low figure during a 429 streak, and look safe. *(Builder-check call.)*

Budget mode (`capVerdict`) uses the same rule: with spend inferred unchanged, it compares the last known figure with the budget instead of falling back to the "can't confirm credit spend" stop at 98%. The 98% fallback still applies when the inference doesn't hold.

The tripwire baseline only moves on a real endpoint reading, never on an inferred one.

### Status line and messages

- Credits: when `state.lastError` is set and a credit figure is known, show `credits $X/$Y (Nm ago)` with the age of the endpoint reading in whole minutes (hours past 60: `2h ago`). `credits ?` remains only when no figure was ever read.
- The "can't read credit spend" warning fires only when spend is neither fresh nor inferred safe.

### Logging

- On a successful refresh after one or more failures: `refresh ok after N failures`. Count from `backoffCount` before it is lowered, or from a new `failStreak` counter. The builder picks.
- On a 429: `refresh failed: http-429 (retry-after Ns)` when the header was present.

### Config and docs

- New key `endpoint_max_s` (default 900) in `DEFAULTS`, `docs/reference.md`'s table and `test/config.test.js`.
- `docs/how-it-works.md`: rewrite "Where the numbers come from" ("at most once a minute" becomes headroom-paced), add the credit inference to "When usage can't be read", and adjust the known limitation "Old readings count when nothing newer exists".
- `CHANGELOG.md` entry under 0.5.0. Version bump in `package.json` and `.claude-plugin/plugin.json` (and the marketplace file if it carries a version).

## Tests (behaviour to pin)

- Interval: far (5h 34%, wk 22%, credits on) gives 900 s; 75% gives 300 s; 92% gives 60 s; a model line `fable 50` with Fable at 45% gives 60 s even with plan meters low; a stale status line with a 5h line at 80 and 5h at 75% gives 60 s.
- `needsRefresh` with a reading 10 minutes old: false when far, true when close.
- A project model line affects the interval through the view passed to `refreshIfNeeded`.
- Backoff: three 429s then a success leaves `backoffCount` at 2, not 0.
- Credits inferred: fresh status line at 50% and an endpoint reading 30 minutes old with `lastError: 'http-429'` gives no tripwire warning, and the status line shows `credits $12.34/$40.00 (30m ago)`. The same with the status line at 95%, or the status line stale, gives today's warning.
- Budget mode under the same inference compares the last known spend with the budget.
- A model meter read 12 minutes ago with a 900 s interval is known. Read 25 minutes ago it is unknown.
- A stale status line gives 60 s even when far from every line.
- A 429 when far: the next attempt comes after `backoffUntil`, not after 900 s.
- `peakSinceCredits`: 5h rises to 100%, then a reset brings the status line to 10% with no credit reading in between: the inference is off and today's warning shows.
- A `fable 50` line in `unknownModelLines` with Fable at 45% gives 60 s.
- `endpoint_max_s: 60` reproduces today's refresh timing.

## Left to the builder

- Function names and where the interval helper lives (`lib/decide.js` is the natural home: it's pure).
- Whether the view is passed into `refreshIfNeeded` or the interval is computed by the caller and passed in.
- `failStreak` versus reusing `backoffCount` for the log line.
- The exact age format beyond the examples.
