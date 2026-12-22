# 0.6.0: review fixes, doctor and a new status line

**Why.** Three review rounds (reliability, security, different users) found ways the guard could fail without saying so. The common thread: a guard that isn't protecting you must say so. The hardest user to serve is a stranger installing from GitHub, so that is who this is for.

**Not goals.** Stopping a determined attacker who runs with the user's own rights. Guessing at undocumented fields of the usage address.

## Choices

| Question | Picked | Instead of |
|---|---|---|
| Unreadable `config.json` | Warn, keep the defaults, never overwrite | Using a saved copy: limits nobody can see in the file |
| Old figures from idle windows | Reject a status line reading that is lower than known in the same window; the usage address settles real drops within a minute (or, when it can't be read, a minute without the higher figure) | Tracking a reading per session: more state, same question of which one is current |
| Claude loosening limits | Refuse in the commands, and refuse tool calls that reach around them | Refusing all `limit` commands: setup would stop working |
| API key in the environment | Warn and keep checking, as Claude Code may not be using it | Switching off: an unused key would remove protection |
| Bedrock, Vertex AI, Foundry | Say so once and don't stop | Stopping on limits that don't apply |
| Proxy | A small CONNECT client on Node's own modules; TLS stays end to end | `NODE_USE_ENV_PROXY`: must be set before Node starts, and only newer versions have it |
| 2x usage and limit resets | Not shown | The usage address reports a reset only to Anthropic's own apps (`ineligible_reason: "surface"`), and posing as one is not acceptable. Published dates can't tell who qualifies |
| Notifications | Off by default; text passed as data | On by default: surprising |

`lib/pace.js` keeps up to an hour of readings per meter in `state.json` for the early warning.
