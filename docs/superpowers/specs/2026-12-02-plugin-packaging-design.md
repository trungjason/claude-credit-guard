# claude-credit-guard as a Claude Code plugin: design

Date: 2026-12-02. Status: written by Claude, who was asked to work on its own after the author picked the approach. The author reviews it with the change.

## Intent and why

Agensi.io invited the author to list the guard as a skill. The author wants the guard **free and community-run**, and wants the repo itself to be the thing people install: one copy, no separate package.

Agensi's docs rule the guard out for now:
- "Anything that must be installed on the buyer's machine, such as Claude Code plugins, hooks, slash commands or MCP server settings, can't be sold yet." (agensi.io/docs/what-you-can-sell)
- "Nothing is downloaded or saved to your device, and agents may not save skill files." (agensi.io/terms, 5.2)
- Their scan fails "network calls combined with reading local data", which is what the guard does.

The guard only works as persistent hooks. So the author chose the format Claude Code built for shipping hooks: **a Claude Code plugin, with the GitHub repo serving as its own marketplace**. The reply to Agensi says it isn't a fit until they support hooks.

**Success:** someone with the problem types one line in Claude Code and is protected, without running an installer or editing `settings.json`.

## Goals

1. The repo root is a valid plugin and a valid marketplace. Install is:
   `/plugin install credit-guard --marketplace trungjason/claude-credit-guard`
   (or `/plugin marketplace add trungjason/claude-credit-guard`, then `/plugin install credit-guard@trungjason`).
2. Plugin hooks give the same protection as the manual install: UserPromptSubmit, PreToolUse `*` and PostToolUse `*`, all running `usage-guard.js hook`.
3. Plugin state and config live in the plugin's persistent data folder (`${CLAUDE_PLUGIN_DATA}`, which is `~/.claude/plugins/data/credit-guard-trungjason/`), so they survive plugin updates.
4. Optional status line: a plugin skill, `/credit-guard:statusline`, adds it to `settings.json` or removes it, wrapping the user's own status line as the manual install does.
5. `/credit-guard:status` shows the guard's status. The `ack` command shown in a tripwire stop message works from a terminal in plugin mode.
6. The manual install (`node install.js`) keeps working unchanged.

## Non-goals

- An Agensi listing, or any other marketplace listing. The official Anthropic plugin directory may come later; the validator's directory checks (an icon, for example) are not addressed now.
- Plugin `userConfig` for settings such as `credit_cap_usd`. Settings stay in `config.json`, in the data folder.
- Migrating someone from the manual install to the plugin automatically.

## Anti-goals

- Two guards running at once without the user being told. The statusline skill warns when it finds the manual install's hooks in `settings.json`, and the README says to use one or the other.
- A plugin update that breaks the status line or loses state.
- Any change to what the token is used for, or to where it is sent.

## Facts this design rests on

From the Claude Code docs (plugins manifest reference, components, hooks), checked 2026-12-02:
- The plugin name may not start with `claude-` (reserved). It is **`credit-guard`**. The repo keeps its name.
- Hooks go in `hooks/hooks.json`, in the same shape as `settings.json` hooks, and merge with the user's hooks. They can block just like settings hooks.
- Every hook process gets `CLAUDE_PLUGIN_ROOT` and `CLAUDE_PLUGIN_DATA` in its environment. `CLAUDE_PLUGIN_ROOT` changes on every update ("don't write state there"). `CLAUDE_PLUGIN_DATA` persists, and is deleted on uninstall unless `--keep-data` is given.
- Plugins can't set `statusLine`. It has to be written to `settings.json`.
- Bash-tool commands don't get the plugin variables in their environment. Skill bodies get them substituted as text.

Proven by a spike (local marketplace, temp `CLAUDE_CONFIG_DIR`, Claude Code 2.1.334):
- `marketplace.json` with `"source": "./"` (the repo root as the plugin) installs, and `claude plugin validate .` passes.
- Exec-form hooks (`"command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/usage-guard.js", "hook"]`) validate. They avoid depending on a shell, which matters on Windows.
- The data folder is `plugins/data/credit-guard-trungjason/`.
- Declaring `network.hosts: ["api.anthropic.com"]` in `plugin.json` satisfies the validator's host check.

## The design

### One problem: the code moves, the state must not

The hooks run the copy in `CLAUDE_PLUGIN_ROOT`, a cache folder that moves with each version. The status line and the terminal `ack`/`status` commands run without the plugin variables, so they need a path that never moves.

**Decision (Claude's call):** keep a **runtime copy** of the guard in the data folder.
- When a hook runs in plugin mode (both plugin variables set), it checks the marker `<data>/.runtime-version`. If the marker differs from the plugin version, the hook copies `usage-guard.js` and `lib/` into `<data>`, one file at a time (write to a temp file, then rename, so a concurrent reader never sees half a file), and then writes the marker. If the copy fails, the guard logs it and carries on.
- `<data>/usage-guard.js` then behaves exactly like a manual install: its own folder is its data folder. The status line, `status` and `ack` all use this stable path.
- The data folder is chosen in this order: `USAGE_GUARD_DIR` (tests), then `CLAUDE_PLUGIN_DATA` when `CLAUDE_PLUGIN_ROOT` is also set, then the script's own folder (manual install and the runtime copy).
- The tripwire message's ack command points at `<data>/usage-guard.js` in plugin mode.

Rejected alternatives:
- Point the status line at `CLAUDE_PLUGIN_ROOT`. It breaks when the old version's cache folder is cleaned up.
- Run ack as a skill. A tripped guard blocks prompts and tool calls, so the skill could never run.

### Files added

- `.claude-plugin/plugin.json`: name `credit-guard`, version (kept equal to `package.json`, tested), description, author, license, homepage/repository, keywords, `network.hosts: ["api.anthropic.com"]`.
- `.claude-plugin/marketplace.json`: name `trungjason` (unique, per the docs' advice; the install ID is `credit-guard@trungjason`), owner, description, and one plugin entry with `"source": "./"`.
- `hooks/hooks.json`: the three events above, in exec form, with a 10 s timeout (the same as the installer).
- `skills/status/SKILL.md`: runs `node "${CLAUDE_PLUGIN_DATA}/usage-guard.js" status` and explains the JSON in plain words.
- `skills/statusline/SKILL.md`: user-invoked only (`disable-model-invocation: true`). It runs `node "${CLAUDE_PLUGIN_ROOT}/install.js" --plugin-statusline "${CLAUDE_PLUGIN_DATA}"`, adding `--uninstall` for "off". Before running, it tells the user that this edits `settings.json` and backs it up first.

### `install.js --plugin-statusline <dataDir>`

- It copies the runtime into `<dataDir>`, so it works even before the first hook has run.
- It sets only `statusLine`, never hooks. It reuses `planInstall` with an option that skips hooks, so the wrapping and restoring of the user's own status line stay the same code.
- It warns when `settings.json` already contains the manual install's guard hooks.
- With `--uninstall`, it restores the original status line and leaves the data folder alone, since the plugin owns it.

### README

- A new quick start leads with the plugin install line. The manual install moves under "Install without the plugin system".
- A plugin section covers: where `config.json` lives, the statusline skill, the `ack` path, and how to uninstall (turn the status line off first, then `/plugin uninstall credit-guard@trungjason`). It warns against running both installs at once.

## Left to the builder

- Test layout, exact skill wording, and the README text.
- Whether `package.json` gets a `files` field. Not needed: the plugin installs the whole repo, and it is small.

## Version

0.2.0 for both `package.json` and `plugin.json`.
