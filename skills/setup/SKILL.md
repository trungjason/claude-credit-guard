---
name: setup
description: Guided setup for the credit guard. Asks a few questions and sets usage limits (5-hour, weekly, per model, credits) with the limit command. Use when the user wants to set up the guard or isn't sure which limits to set.
allowed-tools: Bash(node "${CLAUDE_PLUGIN_DATA}/usage-guard.js" limits), Bash(node "${CLAUDE_PLUGIN_DATA}/usage-guard.js" limit *)
---

Help the user set their usage limits in a few questions. Keep every message short.

1. **See what is there.** Run this and read the output:

   ```sh
   node "${CLAUDE_PLUGIN_DATA}/usage-guard.js" limits
   ```

   If the file doesn't exist yet, the guard hasn't run a hook in this session. Say so, ask the user to send any prompt first, and stop.

   If the credits row says "not known yet", the guard hasn't read the plan yet, so the default rows are only temporary. Say so in one line. Then ask about credits only if the user says their seat has usage credits.

2. **Ask two to four questions, each with choices.** Use the meters the output lists. Ask only what you need:

   - **What to protect against.** For example: "A long job eating my 5-hour limit", "Using too much of my week", "Using too much Fable" (only if a Fable row is listed), "Spending usage credits" (only if a credits row is listed).
   - **Where to stop.** Suggest 80% and offer 50%, 70%, 90%. Explain in one line: at that point the guard stops and asks; typing `/credit-guard:continue` uses the rest.
   - **Where it applies.** Everywhere (the default), or only in this project. A project limit is stored in `.claude/credit-guard.json`, which can be committed to share it with the team, or git-ignored.
   - **Credits,** only when the output shows a credits row: stop at the first cent (the default), a monthly budget in dollars, or off.

3. **Set each answer with one command.** One `limit` command per answer, for example:

   ```sh
   node "${CLAUDE_PLUGIN_DATA}/usage-guard.js" limit 5h 80
   node "${CLAUDE_PLUGIN_DATA}/usage-guard.js" limit fable 50 --project
   ```

   Add `--hard` only if the user wants a stop that can't be continued. Show each command's output. If it says the next prompt will stop, or that another limit comes first, tell the user and ask whether that is what they want.

   You can only add or tighten limits. Anything that allows more than now (a higher number, `off`, a monthly credit budget) must come from the user: give them the exact line to type, for example `/credit-guard:limit credits 35`, and wait for them to say it's done. If a command answers that it must come from the user, pass on the line it shows.

4. **Offer the status line.** One line: `/credit-guard:statusline on` shows usage and limits under the prompt.

5. **Finish** by running `limits` again and showing its output, so the user sees the result.

Never change files by hand. Every change goes through the `limit` command.
