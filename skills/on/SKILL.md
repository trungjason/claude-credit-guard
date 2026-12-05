---
name: on
description: Switch the credit guard back on after /credit-guard:off, for this session or with --all everywhere.
disable-model-invocation: true
argument-hint: "[--all]"
---

The guard's hook normally answers `/credit-guard:on` itself, before it reaches you. You are seeing this because it didn't, so nothing changed.

Don't run any command.

Tell the user, in two short lines:

- The guard didn't receive the command. This usually means the session started before the guard was updated: type `/reload-plugins`, then `/credit-guard:on` again.
- Or, from a terminal: `node "<guard folder>/usage-guard.js" on --all`.
