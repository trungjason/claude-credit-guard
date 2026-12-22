---
name: statusline
description: Turn the credit guard's status line on or off. It shows the model, 5-hour and weekly usage, limits and credit spend under the prompt.
disable-model-invocation: true
argument-hint: "[on|off]"
---

The user wants the credit guard's status line **$ARGUMENTS** (treat an empty value as "on").

Plugins can't add a status line on their own, so this edits the user's Claude Code `settings.json`. Before running anything, tell the user in one or two sentences:
- "on" sets `statusLine` in `settings.json` to the guard. If they already have a status line, the guard shows it next to its own and puts it back when turned off.
- `settings.json` is backed up first, next to the original.

Then run the matching command and show its output:

- **on:**
  ```sh
  node "${CLAUDE_PLUGIN_ROOT}/install.js" --plugin-statusline "${CLAUDE_PLUGIN_DATA}"
  ```
- **off:**
  ```sh
  node "${CLAUDE_PLUGIN_ROOT}/install.js" --plugin-statusline "${CLAUDE_PLUGIN_DATA}" --uninstall
  ```

If the output warns that the manual install is also present, tell the user that two guards are running. They should remove the manual one with `node <repo>/install.js --uninstall`, where `<repo>` is the folder they cloned it into.

Remind the user to turn the status line **off before uninstalling the plugin**. Uninstalling deletes the plugin's data folder, which the status line runs from.
