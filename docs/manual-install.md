# Manual install

[Back to the README](../README.md)

Use this only if you can't use Claude Code plugins, for example because your org restricts them. Both installs run the same code. **Use one or the other, not both**, or two guards run.

## Install

Needs Node.js 20 or newer and Claude Code 2.1.251 or newer.

```sh
git clone https://github.com/trungjason/claude-credit-guard
node claude-credit-guard/install.js
node ~/.claude/claude-credit-guard/usage-guard.js limits
```

This copies the guard to `~/.claude/claude-credit-guard/` and adds its hooks and status line to your `settings.json`, after backing it up. If you already have a status line, the guard shows it next to its own. Then restart any Claude Code sessions that are already running.

With `CLAUDE_CONFIG_DIR` set, replace `~/.claude` with that folder.

## Setting limits

The slash commands come with the plugin. With the manual install, run the same commands in a terminal:

```sh
node ~/.claude/claude-credit-guard/usage-guard.js limit 5h 80
node ~/.claude/claude-credit-guard/usage-guard.js limit fable 50 --project
node ~/.claude/claude-credit-guard/usage-guard.js limits
```

`--project` uses the folder you run it from. `--session` needs the session id: `limit 5h 80 --session <session-id>`.

## When a limit is reached

The stop message prints the exact command to continue, for example:

```sh
node ~/.claude/claude-credit-guard/usage-guard.js continue <session-id>
```

Run it in your own terminal. `continue --all` covers every stopped session. It also passes the default 95% stops. Hard and credit stops can't be continued; the stop message prints the command that changes the limit, or `ack` after a tripwire stop.

To switch the guard off whatever stopped it, run `off <session-id>` (or `off --all`), and `on <session-id>` (or `on --all`) to switch it back on:

```sh
node ~/.claude/claude-credit-guard/usage-guard.js off --all
node ~/.claude/claude-credit-guard/usage-guard.js on --all
```

## Updating

Pull the repo and run `node claude-credit-guard/install.js` again. Your settings and state are kept.

## Uninstall

```sh
node claude-credit-guard/install.js --uninstall
```

This puts your original status line back, removes the guard's hooks and deletes the installed folder. The `settings.json` backups are kept.
