# Contributing

Thanks for helping. This is a small project with one maintainer, so small, focused changes are easiest to review.

## Ways to help

- **Report what you see.** The guard has been tested live only on Windows with a Team seat. Reports from macOS, Linux, Pro/Max or Enterprise setups are very welcome, including "it works". Use the [bug report form](https://github.com/trungjason/claude-credit-guard/issues/new/choose).
- **Fix a bug or improve the docs.** For anything bigger than a small fix, open an issue first so we can agree on the approach.

## Development

You need Node.js 20 or newer. There is nothing to install.

```sh
git clone https://github.com/trungjason/claude-credit-guard
cd claude-credit-guard
node --test
```

To try your working copy as a plugin, without touching your installed one:

```sh
claude --plugin-dir .
```

To check the plugin files:

```sh
claude plugin validate .
```

## Layout

| Path | What it is |
|---|---|
| `usage-guard.js` | Entry point: `hook`, `statusline`, `status`, `limit`, `limits`, `continue`, `off`, `on`, `ack`, `doctor` and `set` modes. |
| `lib/` | Decision logic (`decide.js`, pure), limits and scopes (`limits.js`, `project.js`), commands (`commands.js`), data sources, session state, settings edits, the plugin runtime copy. |
| `install.js` | Manual install and uninstall, and the plugin status-line setup. |
| `.claude-plugin/`, `hooks/`, `skills/` | The Claude Code plugin. |
| `test/` | `node:test` tests. They never touch the network (`test/helpers/no-network.js`). |
| `docs/` | User pages (`how-it-works.md`, `reference.md`, `manual-install.md`); `docs/superpowers/` holds the design documents behind the main decisions. |

## Rules for changes

- **No dependencies.** Node built-ins only, CommonJS.
- **Tests with every behaviour change.** Keep `lib/decide.js` free of I/O, so decisions stay easy to test.
- **Fail safe.** Far from the limit, a guard error must allow work. Near the limit, an unconfirmed reading stops it. Don't weaken this without discussing it first.
- **Token handling.** The login token may be sent only to the pinned endpoint (`lib/config.js`). It must never be printed, logged, stored or refreshed.
- **Nothing personal in the repo.** `test/privacy.test.js` checks for home paths.
- **Keep `package.json` and `.claude-plugin/plugin.json` versions equal** (a test checks this), and add a line to `CHANGELOG.md`.

## Pull requests

Fill in the checklist in the PR template. CI runs the tests on Windows, macOS and Linux with several Node versions.

By contributing, you agree that your work is released under the project's [MIT licence](../LICENSE), and you agree to follow the [code of conduct](CODE_OF_CONDUCT.md).
