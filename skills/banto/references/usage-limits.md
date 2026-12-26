# Usage limits

## After a limit stopped work

The dashboard shows which limit was reached and when it resets. An agent it stopped has not failed: do not count it as a stuck agent or a failed round, and do not start a replacement while the limit holds.

When work resumes (the reset time has passed, or the session continued by itself):

1. For each agent that was stopped, look at its worktree (`git status`, `git log`) and its pull request. Nothing there is discarded.
2. Continue the same agent with SendMessage, saying what is already done. If it cannot be continued, give a new agent that worktree and branch and have it go on from there.

## Showing what is left of the limits

Only when the user asks for it. It changes their Claude Code status line settings, so **show them the old and the new `statusLine` and get their yes before editing**. Never do it on your own.

Claude Code hands `rate_limits` only to the status line command, for Pro, Max and Ultra, after the first response of a session. `limits.mjs` saves the percentages and times to `~/.banto/limits.json` and runs the user's own command with the same input, so the status line looks as before.

1. Copy the script to a place that plugin updates do not move: `mkdir -p ~/.banto && cp "${CLAUDE_SKILL_DIR}/limits.mjs" ~/.banto/limits.mjs`
2. Find the `statusLine` in effect (`~/.claude/settings.json`; a project's `.claude/settings.json` or `settings.local.json` comes before it). Note the old value for undoing.
3. Change only `command`, giving the old command as one quoted argument, and keep the other keys:

   ```json
   { "statusLine": { "type": "command", "command": "node ~/.banto/limits.mjs -- 'THE OLD COMMAND'" } }
   ```

   Write a `'` inside the old command as `'\''` (PowerShell, used on Windows without Git Bash: `''`). With no status line before, the command is `node ~/.banto/limits.mjs` alone, which shows an empty line.
4. After the next response, check that the status line looks as before and that `~/.banto/limits.json` exists.

With `BANTO_HOME` set, the script writes there, and the dashboard reads there.

## Undoing it

Put the old `command` back (or remove `statusLine` if there was none), **then** `rm ~/.banto/limits.mjs ~/.banto/limits.json`.
