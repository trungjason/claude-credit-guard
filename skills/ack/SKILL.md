---
name: ack
description: Resume after the credit guard's tripwire stopped work because usage credits were spent. Only the user can do this.
disable-model-invocation: true
---

The guard's hook normally answers `/credit-guard:ack` itself, before it reaches you. You are seeing this because it didn't, so the tripwire is still tripped.

Don't run any command. Clearing the tripwire must come from the user, not from you.

Tell the user, in two short lines:

- The guard didn't receive the command. This usually means the session started before the guard was updated: type `/reload-plugins`, then `/credit-guard:ack` again.
- Or, from their own terminal (not through you), the `ack` command the stop message shows.
