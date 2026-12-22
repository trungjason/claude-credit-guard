---
name: off
description: Switch the credit guard off for this session (or with --all, everywhere) for a while, such as 30m, or until /credit-guard:on. Only the user can do this.
disable-model-invocation: true
argument-hint: "[30m|2h] [--all]"
---

The guard's hook normally answers `/credit-guard:off` itself, before it reaches you. You are seeing this because it didn't, so the guard is still on.

Don't run any command. Switching the guard off must come from the user, not from you.

Tell the user, in two or three short lines:

- The guard didn't receive the command. This usually means the session started before the guard was updated: type `/reload-plugins`, then `/credit-guard:off` again.
- Or, from their own terminal (not through you): `node "<guard folder>/usage-guard.js" off --all`. The stop message shows the guard folder.
