---
name: set
description: Change a credit guard setting, such as desktop notifications, the early warning or how the status line looks.
disable-model-invocation: true
argument-hint: "[notify|heads-up|style|model] [value]"
allowed-tools: Bash(node "${CLAUDE_PLUGIN_DATA}/usage-guard.js" set *)
---

The guard's hook normally answers `/credit-guard:set` itself, before it reaches you. You are seeing this because it didn't.

Run this command once and show its output to the user exactly as it is:

```sh
node "${CLAUDE_PLUGIN_DATA}/usage-guard.js" set $ARGUMENTS
```

- Don't change the arguments, and don't run anything else.
- If the file doesn't exist, or the command isn't known, the session started before the guard was installed or updated: ask the user to type `/reload-plugins`, then the command again.
