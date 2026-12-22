# Security policy

The guard reads your Claude Code login token and edits your Claude Code settings, so security reports matter here.

## Supported versions

Only the latest release gets security fixes.

## Reporting a vulnerability

**Please don't open a public issue.** Report privately through GitHub instead: go to [Report a vulnerability](https://github.com/trungjason/claude-credit-guard/security/advisories/new), which is under the repository's Security tab.

Please include what you found, how to reproduce it, and what an attacker could do with it. Never include a real token.

## What to expect

- An acknowledgement within 7 days.
- An assessment and a plan, or questions, within 14 days.
- A fix released as soon as it's ready. You'll be credited in the advisory unless you prefer not to be.
- Please give us 90 days, or until a fix is released if that's sooner, before you disclose publicly.

This is a one-person project maintained in spare time, so these are best-effort targets.

## Scope

These are in scope:

- The token being sent anywhere other than `https://api.anthropic.com/api/oauth/usage`, or being printed, logged, stored or refreshed. Through a proxy, being readable by the proxy counts.
- An install, uninstall or status-line change that loses or corrupts `settings.json` without a backup.
- Running code that isn't part of this repo, for example through the status-line passthrough, other than the command the user configured.
- A way to switch the guard off without the user's knowledge, including by Claude itself or by a cloned repo. The checks on Claude's own tool calls are best effort: a plain command or file edit that gets past them is in scope, a script written to hide what it does is a known limit.

Out of scope: Anthropic's endpoint itself, Claude Code itself, and the guard's documented limits (see "What it can't do" in the README).
