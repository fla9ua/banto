# The user reviews before the merge

For every pull request while `human_review` is on, and for the pull requests of issues labeled `needs-review` whatever the setting says. **You do not merge these**, not even after an approval in a comment, unless the user tells you to in the session.

## Hand over

(`THIS_SKILL` below is the folder that holds `SKILL.md`.)

First do your own review as usual, and have everything fixed. Hand over only what you would merge yourself, with CI passed:

```sh
node "THIS_SKILL/comments.mjs" post review 41 --lang ja \
  --look '(what to look at, in one or two sentences: what changes for them, what you are least sure of)' \
  --checked '(what you verified, and how)' \
  --unchecked '(what you did not verify, or "nothing")'
```

The number is the **pull request's**. The dashboard then lists the issue under "Needs you" with a link. Give the link in the session too.

GitHub does not let people approve their own pull requests, and yours are opened with the user's account. So the signal is never an approval. It is the user **merging** it, or a **comment** on what to change.

## Wait

Start the watch with the pull requests handed over (it also finds open ones by their mark):

```sh
node "THIS_SKILL/comments.mjs" watch --pr 41,42
```

- `reviews`, state `merged`: finish as after any merge: check that the issue has closed, clean up the worktree, bring other branches up to date, start what is unblocked.
- `reviews`, state `closed`: the user does not want it as it is. Do not reopen or replace it. Ask what to do with the issue.
- `owner` has comments: on these pull requests it includes comments on lines of code (`file` and `line`) and the text of a submitted review. Reply with one `decision` on the pull request, naming every id (`--re r123,456`), have it fixed, review it again, then **`post review` again**. Until you do, the dashboard shows it as your turn.
- With `comment_decisions` off there is no watch. The user says in the session what to change; look with `gh pr view` whether it was merged, before each new issue and before you stop.

## Meanwhile

- Go on with issues that do not depend on it. With `stacked_prs` on, also build on top of it, within the limits there.
- Not more than **5** pull requests waiting for the user. At the limit, finish what is running, start nothing new, and tell the user which ones wait.
- With `worktrees` off, take the next independent issue on a new branch from main.
- If only waiting is left, say so and leave the watch running.
- If main moves and one of them conflicts, bring it up to date and say so in a new `post review`.
- `confirm_first_merge` still applies to the first push. The merge is the user's.
