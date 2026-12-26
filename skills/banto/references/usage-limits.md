# Usage limits

## After a limit stopped work

The dashboard shows which limit was reached and when it resets. An agent it stopped has not failed: do not count it as a stuck agent or a failed round, and do not start a replacement while the limit holds.

When work resumes (the reset time has passed, or the session continued by itself):

1. For each agent that was stopped, look at its worktree (`git status`, `git log`) and its pull request. Nothing there is discarded.
2. Continue the same agent with SendMessage, saying what is already done. If it cannot be continued, give a new agent that worktree and branch and have it go on from there.
