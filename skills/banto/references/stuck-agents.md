# Stuck agents

The dashboard names a running agent that may be stuck, and why: no new records for 30 minutes (60 while a tool call is running), the same command failing 3 times without succeeding, CI failing on 2 commits of its pull request in a row, or 3 times the usual time or cost of finished issues (once 5 can be compared). An agent waiting on a usage limit is not stuck (`usage-limits.md`).

## Noticing

Look when a subagent reports, when you resume, and when the user mentions a notification. To be called back while you wait, run this in the background with the dashboard's URL (`?repo=1` and so on for further repositories):

```sh
until curl -sN --max-time 5 'http://127.0.0.1:4777/events?repo=0' | grep -q '"stuck":{'; do sleep 120; done
```

`agents[].stuck.why` in that output says which. Start it again only once that agent has been dealt with.

## 1. Look, then ask

- Look at the worktree (`git status`, `git log`) and the pull request first. A long test or build is not a problem, and an agent waiting at a permission prompt needs the user, not a retry.
- Ask the same agent with SendMessage: what is blocking, what it has tried, what it will do next. A plausible new approach gets to go on. More time or money than usual alone is no reason to stop an agent that is getting somewhere.

## 2. Retry once

When the answer does not get it further, or none comes within 10 minutes:

1. Stop the agent (TaskStop) before anyone else touches its worktree.
2. Keep its unfinished work: `git status`, then commit what belongs to the issue on its branch as `wip:` (no secrets or build output). Never `reset`, `checkout --`, `restore`, `clean`, delete the worktree, or force push.
3. Start one new agent on the same worktree and branch. Say what failed, what was already tried and must not be repeated, and what is done. Use `opus` if the difficulty is the cause.
4. Record it: `comments.mjs post note NUMBER` with why it was judged stuck and what you changed.

Sending work back twice without a pass (SKILL.md, step 5) is this same case: the `opus` subagent there is the one retry.

## 3. Then stop and ask

If the retry gets stuck too, do not try again. Stop it, keep the work as above, label the issue `needs-owner`, and post a `question` (SKILL.md, comments) giving what was tried and the choices, such as splitting the issue, narrowing the goal, a step the user does by hand, or dropping it. With `comment_decisions` off, ask in the session and record it with a `note`. Go on with other issues.

When a retry succeeds, add a short `note` saying what fixed it. No command output, secrets or paths in any of these.
