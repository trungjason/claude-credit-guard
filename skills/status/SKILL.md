---
name: status
description: Show the credit guard's current view of Claude Code plan usage (5-hour and weekly limits, usage credits) and whether it would stop work. Use when the user asks about their usage, limits, credits, or why the guard stopped them.
allowed-tools: Bash(node "${CLAUDE_PLUGIN_DATA}/usage-guard.js" status)
---

Run this command and read its JSON output:

```sh
node "${CLAUDE_PLUGIN_DATA}/usage-guard.js" status
```

If the file doesn't exist yet, the guard hasn't run a hook in this session. Say so, and ask the user to send any prompt first.

Report it to the user in a few short lines:

- **5-hour and weekly limits:** `five_hour.pct` and `seven_day.pct` (percent used), with their reset times (`resetsAt`, in epoch milliseconds; show it as a local date and time). When `status` is `unknown`, say the guard has no current reading.
- **Usage credits:** `credits.used` and `credits.limit` are in cents, so show them as dollars. If `tripwire.tripped` is true, say work is stopped because credits were spent.
- **Decision:** `decision.verdict` is `allow` or `block`, and `decision.message` gives the reason. Quote the message as it is.
- **Problems:** if `lastError` is set, name it in plain words, for example "the login token has expired" or "Anthropic's usage address didn't answer".

Settings live in `${CLAUDE_PLUGIN_DATA}/config.json`. Don't change them unless the user asks.
