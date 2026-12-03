---
name: continue
description: Continue past a usage limit that stopped this session to ask first. Only the user can do this.
disable-model-invocation: true
---

The guard's hook normally answers `/credit-guard:continue` itself, before it reaches you. You are seeing this because it didn't, so nothing was continued.

Don't run any command. Continuing must come from the user, not from you.

Tell the user, in two or three short lines:

- The guard didn't receive the command, so the stop is still in force.
- They can continue from their own terminal (not through you) with the command shown in the stop message. It looks like `node "<guard folder>/usage-guard.js" continue <session-id>`.
- A hard stop or a credit stop can't be continued. To change one, use `/credit-guard:limit`.
