---
name: limits
description: List the credit guard's usage limits for this session (5-hour, weekly, per model, credits), with current usage and where each limit was set. Use when the user asks what limits are set or why the guard stopped them.
allowed-tools: Bash(node "${CLAUDE_PLUGIN_DATA}/usage-guard.js" limits)
---

The guard's hook normally answers `/credit-guard:limits` itself, before it reaches you. You are seeing this because it didn't, or because the user asked about their limits in other words.

Run this command and show its output to the user exactly as it is, in a code block:

```sh
node "${CLAUDE_PLUGIN_DATA}/usage-guard.js" limits
```

If the file doesn't exist yet, the guard hasn't run a hook in this session. Say so, and ask the user to send any prompt first.

After the output, add one line only if it helps: how to change a limit, for example `/credit-guard:limit 5h 80`.
