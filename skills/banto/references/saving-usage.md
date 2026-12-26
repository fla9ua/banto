# Saving usage

Read this when choosing a model, grouping issues, or when usage is a concern. It never lowers the bar: the acceptance criteria, tests and CI stay as they are. The `low_usage` setting, when on, goes further and comes first.

## What was measured

One conversation that developed Banto itself (issue #35, 2026-12-27, at standard API prices): the main conversation cost about $50 and its 38 subagents about $65.

- About **74% of the total was reading and writing the conversation** (cache reads and writes); output was about 26%.
- The main conversation reread 250k tokens per response on average, later 360k.
- After a pause the cache expires and the whole conversation is written again (about 300k tokens when resuming after hitting a limit).
- Subagents started at about 40k tokens, and many grew to 150k-360k, mainly by reading large files whole.
- An `opus` subagent sometimes cost several times a `sonnet` one for one issue.

With the briefs below, `sonnet` subagents went from a median of about $1.6 and a largest conversation of 195k tokens (7 issues) to about $1.0 and 160k (3 issues). The issues differ in size, so take it as a direction only.

These are one project's numbers, not a promise for another.

## Briefs

- Give the places you already found (files and line ranges), so they are not searched for again.
- Search first, then read only the part that matters. Do not read a file twice.
- Cut command output to what is needed: counts and failures for tests, `--stat` and the relevant hunks for diffs.
- Open only the images that have to be checked by eye; check overflow and sizes with numbers.
- Ask for a short report: each acceptance criterion's result, decisions taken, what is not verified.
- A new, narrow task goes to a new subagent rather than to one whose conversation is already large.

## Your own conversation

- At a milestone, write what matters into the issues first, then ask the user to shorten the conversation. You cannot do it yourself. `/compact` keeps the session, so running subagents and watches go on; `/clear` starts empty, so use it only when nothing is running.
- In a new conversation read the `roadmap` issue, the open issues and what blocks them (the command is below), `git worktree list`, the open pull requests and the unanswered comments (`comments.mjs watch --once` only reads). Where the graph in the `roadmap` differs from the dependencies on GitHub, trust GitHub and correct the graph.
- A worktree without a pull request may still have a subagent in another conversation: the dashboard shows the ones that are running. If there is none, it is unfinished work: give it to a new subagent, once nothing blocks its issue.
- Do not read closed issues, merged diffs or whole files to "catch up".
- The dashboard shows the current size of your conversation and of each running subagent, and points out large ones.

```bash
gh api graphql -F owner=OWNER -F name=REPO -f query='query($owner:String!,$name:String!){repository(owner:$owner,name:$name){issues(states:OPEN,first:50){nodes{number title labels(first:9){nodes{name}} blockedBy(first:20){nodes{number state}}}}}}' \
  --jq '.data.repository.issues.nodes[]|"#\(.number) \(.title) [\([.labels.nodes[].name]|join(","))] waits on: \([.blockedBy.nodes[]|select(.state=="OPEN").number]|map("#\(.)")|join(" "))"'
```

## Models

- `sonnet` is the default.
- `opus` only for hard issues (calculation logic, large structural changes, security), or after two rounds of fixes that did not pass. Say why.

## Grouping issues

Every subagent starts at tens of thousands of tokens and reads its surroundings again. Give small issues that touch the same files to one subagent, in one worktree and branch named after the first of them, with `Closes` for each in the pull request. Keep them apart when either is large, when they are unrelated, or when one could be merged while the other waits for the user.
