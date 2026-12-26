# Stacked pull requests

For when `stacked_prs` is on (and `worktrees` too; without it there is nothing to gain). Commands use GitHub's own extension, [`gh stack`](https://github.github.com/gh-stack/).

## Check first, once per session

```sh
gh stack --version                                  # not found: the extension is missing
gh api 'repos/{owner}/{repo}/stacks?per_page=1'     # HTTP 404: not available in this repository
gh repo view --json visibility --jq .visibility
```

- **Missing or not available**: tell the user why once, and go on as if the setting were off. Never install the extension yourself unless the user agrees (`gh extension install github/gh-stack`).
- **Public repository**: merging a stack has no way to choose the author's email. The squashed commits, and the branches GitHub rebases after a merge, carry the account's own address unless "Keep my email addresses private" is on at github.com/settings/emails. Ask the user whether it is. Without a yes, do not stack here.

## What to stack

- Only a straight line: the issue has **one** unfinished prerequisite, that one has an open pull request which passed your review and CI, and nothing else is stacked on it.
- Independent issues start from main as usual. An issue where several prerequisites meet waits until all but one are merged.
- At most **3** open pull requests high. The next one waits for the bottom to be merged.

## Build

```sh
# From here on, run gh stack in a worktree of the stack, never in the user's original working tree
git worktree add -b issue-13-form ../wt-13 issue-12-model   # start from the branch below, not from main
gh pr create --base issue-12-model ...                      # the subagent opens it, with "Closes #13"

# You register them, once both pull requests are open:
cd ../wt-12 && gh stack init --base main issue-12-model </dev/null
gh stack add issue-13-form </dev/null                       # always from the worktree of the current top
gh stack link 41 42 </dev/null                              # pull requests, bottom to top; prints the stack number
gh stack link STACK_NUMBER 43 </dev/null                    # a third one later (after gh stack add, from ../wt-13)
```

`</dev/null` keeps it from waiting for a key press. With several remotes add `--remote origin` where the command takes it. `init` turns on `rerere` in the repository's Git configuration. Tell the subagent which branch it builds on, and that only its own commits belong in its pull request.

## Fix a lower one

1. **Everything above has to stand still.** Wait until the subagents above have committed and reported, or tell them to commit and stop. `gh stack` refuses while a worktree has uncommitted changes, but it cannot see an agent that is about to write.
2. Fix it in its own worktree and commit. Then, from there:
   ```sh
   gh stack rebase --upstack --no-trunk </dev/null
   gh stack push </dev/null          # force-with-lease, the stack's branches only
   ```
3. Exit code 3 is a conflict; it prints the worktree. Resolve it there, check that no conflict markers are left (`git diff --check`), `git add`, and run `gh stack rebase --continue`, or `--abort` to put everything back. Nothing else works on the stack until then (exit code 7).
4. CI runs again on every pull request from the fixed one up. Review what changed, and tell the agents above that their branch was rewritten.

## Merge, bottom first

Only what you have reviewed and accepted, one at a time, with its CI passed after the last push:

```sh
gh stack merge 41 --yes --squash </dev/null     # gh pr merge refuses a stacked pull request
```

**Naming a higher one also merges everything below it.** GitHub then moves the next one onto main, rebases the rest and runs CI again; until that ends they read as not ready. Bring the worktrees up to date before the next step:

```sh
cd ../wt-13 && gh stack sync </dev/null
```

"Could not update local main" only means that the user's working tree has changes; leave it. "Sync aborted" with exit code 0 means nothing was done.

Then check that the issue has closed (close it if not), remove its worktree and branch (`git worktree remove`, `git branch -D`), and go on. When the last one is merged and its worktree removed, the stack is finished.

With `human_review` on, the user merges. Say in `--look` which pull requests are below this one and are merged with it, and run `gh stack sync` once the watch reports the merge.

## If it gets stuck

Go back to ordinary pull requests; no work is lost:

```sh
gh stack rebase --abort                                                  # if one is in progress
gh api --method POST 'repos/{owner}/{repo}/stacks/STACK_NUMBER/unstack'  # merged ones stay in it
gh stack unstack --local
# For each one left, bottom first, once the one below is merged (OLD_BELOW: where the branch below ended):
git rebase --onto origin/main OLD_BELOW issue-13-form && git push --force-with-lease
gh pr edit 42 --base main
```
