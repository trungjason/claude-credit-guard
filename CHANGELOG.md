# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [0.2.0] - 2026-12-03

### Added

- **Claude Code plugin.** The repo is now a plugin (`credit-guard`) and its own marketplace (`trungjason`):
  `/plugin install credit-guard --marketplace trungjason/claude-credit-guard`.
- `/credit-guard:status` skill: explains what the guard currently sees.
- `/credit-guard:statusline on|off` skill: adds or removes the status line, wrapping your own one.
- In plugin mode, state and settings live in the plugin's data folder, and a stable copy of the guard is kept there for the status line and the `ack`/`status` commands.
- Logo, contributing guide, security policy, code of conduct, issue forms and changelog.

### Changed

- The README leads with the plugin install. The manual install (`node install.js`) is unchanged.
- CI pins its actions to commit SHAs and runs with read-only permissions.

## [0.1.0] - 2026-12-02

### Added

- First release: hooks that stop Claude Code at 95% of the 5-hour or weekly limit, a credit tripwire, a monthly credit cap, per-session caps, a status line, and `node install.js` install and uninstall.

[0.2.0]: https://github.com/trungjason/claude-credit-guard/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/trungjason/claude-credit-guard/releases/tag/v0.1.0
