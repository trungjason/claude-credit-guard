---
name: doctor
description: Check whether the credit guard is really protecting this session, and list what to fix if it isn't. Use when the user asks whether the guard works, or why it didn't stop or warn them.
allowed-tools: Bash(node "${CLAUDE_PLUGIN_DATA}/usage-guard.js" doctor)
---

The guard's hook normally answers `/credit-guard:doctor` itself, before it reaches you. You are seeing this because it didn't, or because the user asked in other words.

Run this command and show its output to the user exactly as it is, in a code block:

```sh
node "${CLAUDE_PLUGIN_DATA}/usage-guard.js" doctor
```

- It exits with 1 when something needs fixing. That isn't an error in the command.
- Run this way it can't see the session's own limits or pause, or whether Claude Code runs the guard at all. For those, the user types `/credit-guard:doctor`.
- If the user did type `/credit-guard:doctor` and it reached you, the guard is **not running in this session**, whatever the command prints. Say so first. They can type `/reload-plugins`, check in `/plugin` that credit-guard is enabled, and check that no settings file sets `disableAllHooks`.
- If the file doesn't exist, or the command isn't known, the session started before the guard was installed or updated: ask the user to type `/reload-plugins`, then `/credit-guard:doctor`.

Don't fix anything yourself. Each line says what the user can do.
