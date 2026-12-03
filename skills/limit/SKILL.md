---
name: limit
description: Set, change or remove a usage limit for the credit guard (5-hour, weekly, a model such as Fable, or credits), everywhere, for this project or for this session.
disable-model-invocation: true
argument-hint: "<5h|week|fable|credits> <number|off> [--hard] [--project|--session]"
allowed-tools: Bash(node "${CLAUDE_PLUGIN_DATA}/usage-guard.js" limit *)
---

The guard's hook normally answers `/credit-guard:limit` itself, before it reaches you. You are seeing this because it didn't.

Run this command once and show its output to the user exactly as it is:

```sh
node "${CLAUDE_PLUGIN_DATA}/usage-guard.js" limit $ARGUMENTS
```

- Don't change the arguments, and don't run anything else.
- If the file doesn't exist yet, the guard hasn't run a hook in this session. Say so, and ask the user to send any prompt first.
- If the output says the session needs an id, tell the user that a limit for one session only works when typed as `/credit-guard:limit … --session`, and that from a terminal it needs the session id.
