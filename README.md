<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/fla9ua/banto/readme-images/logo-dark.png">
  <img width="96" alt="" src="https://raw.githubusercontent.com/fla9ua/banto/readme-images/logo-light.png">
</picture>

# Banto

English | <a href="README.ja.md">日本語</a>

Ask, and Claude splits the work into issues, builds them in parallel, reviews and merges.

<a href="https://github.com/fla9ua/banto/actions/workflows/ci.yml?query=branch%3Amain"><img alt="CI" src="https://github.com/fla9ua/banto/actions/workflows/ci.yml/badge.svg?branch=main"></a> <a href="https://github.com/fla9ua/banto/releases"><img alt="Latest version" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Ffla9ua%2Fbanto%2Fmain%2F.claude-plugin%2Fplugin.json&query=%24.version&prefix=v&label=release&color=00265a"></a> <a href="#requirements"><img alt="Node.js 22.18+ | 24.2+" src="https://img.shields.io/badge/node-22.18%2B%20%7C%2024.2%2B-00265a"></a> <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-00265a"></a> <a href="https://github.com/sponsors/fla9ua"><img alt="Sponsor" src="https://img.shields.io/badge/sponsor-%E2%99%A5-00265a?logo=githubsponsors"></a>

<a href="#requirements">Requirements</a> · <a href="#install">Install</a> · <a href="#use">Use</a> · <a href="#settings">Settings</a> · <a href="#what-it-reads-and-sends">What it reads and sends</a> · <a href="#troubleshooting">Troubleshooting</a>

</div>

Banto is a Claude Code plugin in which Claude acts as product manager: it splits your request into GitHub Issues, has subagents work through them in dependency order, reviews their pull requests and merges them. A dashboard on your own computer shows what is running, what is waiting and what needs you. It is made to carry on **without routine check-ins**, so read [what Claude does without asking](#what-claude-does-without-asking) before you use it.

The name is the Japanese *banto* (番頭), the head clerk who runs a shop, hands out the work, and asks the owner only about the decisions that matter.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/fla9ua/banto/readme-images/dashboard-en-dark.png">
  <img alt="The Banto dashboard with made-up data: a dependency graph of issues, the running agents, and recent activity" src="https://raw.githubusercontent.com/fla9ua/banto/readme-images/dashboard-en-light.png">
</picture>

## Quick start

In a terminal, with [what it needs](#requirements) in place:

```sh
claude plugin marketplace add fla9ua/banto
claude plugin install banto@banto
```

Then start Claude Code in your project and ask:

```
/banto:banto Let people tag recipes and filter the list by tag.
```

```mermaid
flowchart LR
  A["Your request"] --> B["Issues and their order"] --> C["Subagents build in parallel"] --> D["Claude reviews"] --> E["Merge"]
  D -. "Send back" .-> C
```

## What you can see

Click an issue in the graph and its details open beside it: how many acceptance criteria are checked, the time the agents took, the estimated cost, what is being done right now, and each criterion.

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/fla9ua/banto/readme-images/issue-card-en-dark.png">
  <img width="440" alt="The dependency graph with issue 5 selected" src="https://raw.githubusercontent.com/fla9ua/banto/readme-images/issue-card-en-light.png">
</picture>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/fla9ua/banto/readme-images/issue-detail-en-dark.png">
  <img width="312" alt="Details of issue 5: 4 of 5 criteria, 33 minutes, an estimated $1.15, the working agent, CI, and the criteria" src="https://raw.githubusercontent.com/fla9ua/banto/readme-images/issue-detail-en-light.png">
</picture>
</p>

Further down are the agents' steps, newest first, each with the time it finished (or that it is still running), marked as reading, editing, running a command or searching, or as an MCP call (which you can show on its own), and the issues that wait on this one.

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/fla9ua/banto/readme-images/issue-history-en-dark.png">
  <img width="312" alt="Issue 5's history with finishing times: tests passing, the pull request, and waiting for CI, still running" src="https://raw.githubusercontent.com/fla9ua/banto/readme-images/issue-history-en-light.png">
</picture>
</p>

The right column shows the estimated cost and time so far: of the agents, of the main conversation (PM, an estimate, shown apart) and in total. Amounts are estimates at API list prices, not your bill. [How it is estimated](#the-main-conversations-share).

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/fla9ua/banto/readme-images/cost-en-dark.png">
  <img width="312" alt="Estimated cost and time of the agents and of the PM, and their total cost" src="https://raw.githubusercontent.com/fla9ua/banto/readme-images/cost-en-light.png">
</picture>
</p>

**Summary** in the header opens the story so far, then the repository's numbers.

At the top is what Claude last wrote: what got done, what was decided and what is left, in a few short lines with links to the issues, with when it was written and the issues finished since. Claude posts one on the `roadmap` issue at each milestone, or when you ask it to. Posting does not change an earlier one; only the newest is shown, and only one written with your `gh` account (or `--owner`). Summaries older than 90 days are not read. Without one, the recently finished issues are listed instead. The summary is not part of what you share.

Below are the numbers: issues done, pull requests merged, cost, tokens and time, the median per issue, what the cost is made of by kind of token (rereading the conversation, cache writes, output, input), done issues and cost by day or week, the most expensive issues, and cost and tokens per model. They are counted when you open it; right after the dashboard starts, amounts read "Counting" until the records have been read. The counts of done issues and merged pull requests come from GitHub itself.

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/fla9ua/banto/readme-images/summary-en-dark.png">
  <img width="440" alt="The summary with made-up data: what got done, was decided and is left, the issues finished since, totals, cost by kind of token, done issues and cost by day, and the most expensive issues" src="https://raw.githubusercontent.com/fla9ua/banto/readme-images/summary-en-light.png">
</picture>
</p>

## Requirements

- Claude Code (checked with 2.1.358)
- Git, and a repository on github.com
- [GitHub CLI](https://cli.github.com/) (`gh`) 2.94.0 or later, signed in. 2.94.0 is the release that added issue dependencies to `gh issue list`. If your sign-in expires (the default for new sign-ins from 2.108.0), use 2.108.0 or later, which is not interrupted by Ctrl+C while it renews the sign-in.
- Node.js 22.18+ or 24.2+

## Install

From GitHub:

```sh
claude plugin marketplace add fla9ua/banto
claude plugin install banto@banto
```

This makes Banto available in all your projects. To use it in one project only, run both commands there with `--scope local` (only you) or `--scope project` (everyone who works in the repository, once you commit `.claude/settings.json`).

Or from a local clone:

```sh
git clone https://github.com/fla9ua/banto.git
claude plugin marketplace add ./banto
claude plugin install banto@banto
```

To try it for one session without installing, clone it and run `claude --plugin-dir ./banto`.

### Update

```sh
claude plugin marketplace update banto
claude plugin update banto@banto
```

Then restart Claude Code. `claude plugin list` shows your version, and [CHANGELOG.md](CHANGELOG.md) what each one changed. Only released versions reach you, not every change on main. Updates are not automatic unless you turn on auto-update for the marketplace under `/plugin`.

To stay on one version, add the marketplace with its tag (remove the marketplace first if you have it):

```sh
claude plugin marketplace add fla9ua/banto#banto--v0.0.5
```

## Use

Start Claude Code in your project and ask for the work:

```
/banto:banto Let people tag recipes and filter the list by tag.
```

Other things to ask for:

```
/banto:banto Read the open issues, set their order and dependencies, and work through the P1 ones.
```

```
/banto:banto Show me the dashboard and tell me what is waiting for me. Do not start new work.
```

Claude also picks the skill by itself for new features, ongoing improvement and larger work, in any project. Questions and fixes of a few lines are left alone.

It then reads the project, creates the issues and their dependencies, starts the dashboard and gives you its URL, and runs up to four subagents at a time (a [setting](#settings)), each in its own `git worktree`. Issues that only you can do are labeled `needs-owner` and listed under "Needs you".

### What Claude does without asking

The skill tells Claude to create issues, commit, push, open pull requests and **merge them** without asking. It tells Claude to ask first before:

- production deploys, public releases, and changing a repository's visibility
- billing, contracts, money transfers, and sending email or posting to outside services
- anything irreversible, such as deleting data, rewriting history or force pushing (except the branches of a stack, if you turn [stacking](#ways-of-working) on)
- the first push and merge in each repository, once for both (this one is [a setting](#settings))
- the first issue, push or merge in a repository that other people also use (the first one, not each one)
- merging into main when that merge deploys to production

Your `CLAUDE.md` and your earlier instructions (for example "don't merge, I will") take precedence. If there is no GitHub remote, Claude asks whether it may create a private repository.

These are instructions to a model, not a technical barrier. What Claude can actually run is decided by Claude Code's permission settings and by your GitHub settings, such as branch protection.

## Settings

Press **Settings** on the dashboard (on a narrow screen, in the **⋯** menu) to choose what Banto does, for all repositories or only for the one on screen. The first time, Claude gives you a link that opens this screen. The starting values are fine as they are, and Claude does not wait for you to choose. You can also just tell Claude, for example "turn off worktrees for this repository".

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/fla9ua/banto/readme-images/settings-en-dark.png">
  <img width="440" alt="The settings screen: a switch for each setting with a short description; one waits for the user's agreement; below them, the user's own rules" src="https://raw.githubusercontent.com/fla9ua/banto/readme-images/settings-en-light.png">
</picture>

| Setting | Name for `settings.mjs` | Starts as | A change takes effect |
| --- | --- | --- | --- |
| Work in parallel with worktrees | `worktrees` | On | from the next issue |
| Agents at the same time | `max_agents` | 4 | from the next issue |
| Stack pull requests | `stacked_prs` | Off | from the next issue |
| You review before merging | `human_review` | Off | at the next push or merge |
| Ask before the first push and merge | `confirm_first_merge` | On | at the next push or merge |
| Use less | `low_usage` | Off | from the next issue |
| Take decisions in issue comments | `comment_decisions` | On | from the next issue |
| Send answers from the dashboard | `answer_here` | On | right away |
| Save the numbers | `save_numbers` | On | right away |
| Show usage limits | `show_limits` | On | right away |
| Count the main conversation | `count_main` | On | right away |

- **Agents at the same time** can be any whole number from 1 up. More of them finish sooner, but reach usage limits sooner, use more of your computer and make more conflicts between changes. It counts as 1 while worktrees are off, and as 2 at most with Use less on. Lowering it stops no running agent: Claude starts no new one until fewer are running.
- **Use less** runs at most 2 agents at a time, gives them Sonnet or a cheaper model, and keeps Claude's review to the essentials (acceptance criteria, the key parts of the diff, screens whose look changed). Tests and CI still run. The model of your main conversation does not change.
- **Turning off your review, or the question before the first push and merge,** takes effect only after Claude has asked you once in the Claude Code session. Asking before anything irreversible is not a setting and cannot be turned off.
- **Changing settings or sending comments from the page needs that link once per browser and address.** It works once, within an hour. After that the usual URL is enough, also after a restart. Other browsers, and other users of the computer, can only look. If the page says "view only", ask Claude for the link.
- **Launch options come first**: with `--no-save`, `--save-dir` or `BANTO_NO_SAVE`, saving is fixed and the screen says so. `BANTO_SAVE_DIR` only names the folder.
- **Turning saving off** stops it at once and hides the saved numbers; the files stay. When you turn it on again, work whose records still exist is saved too, including work done in between.
- **Turning off the main conversation** leaves its share out of the screen and of what is saved, and its records are not read (unless another repository on the same dashboard counts it). Files saved before stay.
- They are kept in `~/.banto/settings.json`, which only you can read, next to `key`, the file that lets your browser change them. `BANTO_HOME` moves the whole folder. A damaged file is left as it is: Banto then uses the starting values, with your review before merging on, and tells you. The key does not expire. To shut out every browser that has used a link, delete `key` and restart the dashboard.

### Rules of your own

For what the settings do not cover, such as what to ask first or what a pull request must show, write rules in your own words, in plain Markdown. Without them nothing changes.

```markdown
- A person reviews every change to prices or legal pages before it is merged.
- When a screen changes, attach a phone-width picture to the pull request.
- Give hard issues to opus.
- Start no new agents between 22:00 and 07:00.
```

| File | Counts for |
| --- | --- |
| `.banto/rules.md` in the repository | that repository; commit it to share it with a team |
| `~/.banto/rules.md` (in `BANTO_HOME` if set) | all your repositories |

- **Or CLAUDE.md?** CLAUDE.md is for all work, such as how to write the code. These rules are only for how Banto runs it.
- **Order:** what you say now, CLAUDE.md, repository rules, your own rules, settings, then the defaults. When two disagree, Claude takes the stricter one and tells you.
- **No rule removes a safeguard.** The question before anything irreversible, a production deploy, a release, billing or sending outside, the mark on comments and the question before the first merge stay, whatever a rule says.
- **A repository's rules wait for your agreement.** Someone else may have written them, so Claude shows you the whole text before the first use and after every change.
- A file may be up to 8 KB. A larger one is not used, and Claude asks you to shorten it.
- Ask Claude to write rules of your own, and it asks you a few questions and suggests candidates from your past decisions. Only what you agree to is added.
- A change counts from the next issue. The settings screen of the dashboard shows the rules in effect, read only.
- Rules, like the rest, are instructions to a model, not a technical barrier.

### Ways of working

| | Good for | Less so |
| --- | --- | --- |
| **Worktrees** on | Several independent issues; you keep working in your own folder | Projects that cannot run twice at once on one computer (a fixed port, one database). When off, Claude does one issue at a time in your own folder, which must have no uncommitted changes |
| **Stacking** on | Issues that depend on each other in a line, with slow reviews or CI | Independent issues (they run in parallel anyway) and issues that change the same lines, where fixing a lower one means more conflicts |
| **Your review** on | Code that others rely on, or that you want to know well | Small projects where waiting for you is the slow part |

- **Stacking** uses GitHub's [stacked pull requests](https://github.github.com/gh-stack/) through the `gh stack` extension (`gh extension install github/gh-stack`; checked with 0.3.0). Claude checks that it is installed and works in your repository. If not, it says why and goes on as usual; it does not install it without asking. At most 3 pull requests high, merged from the bottom. A fix to a lower one **rewrites the branches above it with a force push**. Without worktrees it does nothing, and the settings screen says so.
- **In a public repository, stacking can show your email address.** Merging a stack has no option for the author's email. In our test GitHub used the account's own address, also when it rebased the branches above. Turning on "Keep my email addresses private" in [GitHub's email settings](https://github.com/settings/emails) should prevent it, but we have not tested that. Claude asks before it stacks in a public repository.
- **Your review**: Claude reviews and fixes first, then leaves a short comment on the pull request: what to look at, what it checked, what it did not. The issue moves to "Needs you" on the dashboard. **Merge it if it is good; if not, write what to change** on the dashboard, in a comment, or on the lines of code. Approving is not a signal, because GitHub does not let you approve pull requests opened with your own account. Meanwhile Claude goes on with other issues, with up to 5 waiting for you.
- With your review off, label an issue `needs-review` to review only that one.

## Answer on GitHub

When Claude needs a decision, it asks in a comment on the issue, with numbered choices and its recommendation. Answer with a new comment, even just `1`. Claude replies with what it understood, what it decided and what it does next, then carries on. You can also comment without being asked, on any open issue or pull request; comments from before Banto first wrote in the repository are left alone. The dashboard sums up each exchange under "Decisions" and on each issue: the question, your answer and the decision in a line each, with a link to read it all on GitHub.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/fla9ua/banto/readme-images/decisions-en-dark.png">
  <img width="312" alt="Decisions: an answer being checked, a question waiting for an answer, and a decided one, each in a few lines" src="https://raw.githubusercontent.com/fla9ua/banto/readme-images/decisions-en-light.png">
</picture>

### Answer from the dashboard

Under "Needs you", a question comes with its background, what each choice leads to, the recommended one with its reason, and when an answer is needed. An issue with no question lists what is left for you to do, and Claude's decision stays there for a day. Press a choice to put it in the box, add a word if you like, and press **Send comment**. A question without numbered choices has the box only, and the details of any open issue let you send a word without being asked. The dashboard posts it with `gh`, as your own comment on the issue (or on the pull request where the question was asked), and Claude receives it like one written on GitHub.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/fla9ua/banto/readme-images/answer-en-dark.png">
  <img width="312" alt="Needs you: a question with its background, two choices and what each leads to, the recommendation and when it is needed, the chosen one in the box, where it will be posted and under which name, and the button to send it" src="https://raw.githubusercontent.com/fla9ua/banto/readme-images/answer-en-light.png">
</picture>

- **This comment is the only thing the dashboard writes to GitHub**, and only when you press the button. It cannot edit issues, merge or add labels, and Banto never reads your token.
- Before sending you see the number and the account. If `gh` is signed out, or signed in to another account than the owner (`BANTO_OWNER`), there is no box, and the reason and a link to GitHub are shown.
- It needs a browser that has opened [the settings link](#settings) once. Other browsers, and other users of the computer, get a link to GitHub instead.
- A failed send keeps your text. If `gh` does not answer in time, the comment may have been posted: look on GitHub before sending again. Nothing is sent again by itself.
- What you write is not stored in the browser; reloading the page clears it.
- In a repository where Banto has not commented yet, a comment may not be taken as an instruction, and the box says so.
- To turn it off, use the setting **Send answers from the dashboard**. It is also off while comment decisions are off.

### How answers are picked up

- **It resumes by itself only while the Claude Code session is open.** Claude waits with a small script in the background (it looks every 30 seconds, for up to 8 hours at a time). If the session is closed, your answer is read when you resume it.
- Claude writes with your GitHub account, so its comments start with a "Banto: ..." heading and a hidden mark. A comment from your account without the mark counts as yours. Comments by other people are never treated as instructions.
- Deploys, releases, billing, deleting and anything else irreversible cannot be approved by comment. Claude asks in the session.
- A comment you delete is checked for before Claude is told of it, but the dashboard may show it until it is restarted.
- Comments on issues and pull requests are read. Comments on lines of code are read only on pull requests that [wait for your review](#ways-of-working). By default GitHub does not notify you of comments written with your own account, so look at the dashboard.

## The dashboard

Claude starts it for you. To start it yourself from a clone:

```sh
node banto/skills/banto/dashboard/server.mjs /path/to/your/project
```

It prints its URL (`http://127.0.0.1:4777/`, or the next free port). `--port N` picks the port, `--open` opens the browser, and several paths can be listed to switch between projects. Ctrl+C stops it.

- **Top row**: the repository, a **Needs you** button while something waits on you (it takes you there), progress, the number of issues in each status, then Summary, Share and Settings. The **⋯** menu has notifications, the language, the star link and when GitHub was last checked. On a narrow screen Share and Settings are in the menu too. A lost connection to the dashboard is said in this row.
- **Graph**: issues from left to right in dependency order, with status, CI result and checked acceptance criteria. Cards open at full size and the graph scrolls when it does not fit. Zoom with the buttons, a trackpad pinch or Ctrl/Cmd + wheel (`+`, `-`, `0` when the graph has focus), and drag the empty space to move; the zoom is remembered per repository. A line that a longer path already implies is faint until you select one of its cards.
- **What happens next**: what can start once something finishes, and what waits on you.
- **Stacked pull requests** show their place, such as "Stack 2/3, on #12", also while the one below is still open. "Claude’s review" and "Your review" are told apart.
- **Right column**: issues that need you or your review, running agents and their latest step, decisions, recent activity, and usage. You can [answer from here](#answer-from-the-dashboard).

- **Stuck agents**: a running agent is marked with one reason when it looks stuck, and you are notified if notifications are on. The reasons are no new records for 30 minutes (60 while a command such as a long test is running; 10 after a usage limit lifts), the same command failing 3 times without succeeding, CI failing on 2 commits of its pull request in a row while the dashboard watches, and 3 times the usual time or estimated cost of finished issues that used the same model (only once 5 can be compared). It is judged from the records on your computer; commands are compared as hashes in memory, and neither they nor their output are saved or shown. Claude is told to ask the agent first, retry once, and then put the issue to you, keeping unfinished work.
- **Conversation size**: running agents and the main conversation show how many tokens their latest response read. Every response reads all of it again, so from 150k tokens a note points it out. Shortening the main conversation at a good stopping point (`/compact`) saves usage; the state is in the issues, so the work goes on from there. The main conversation's size is shown while [Count the main conversation](#settings) is on and it answered within the last hour. Nothing is shown when the records cannot be read.

Extras such as finished prerequisites, the worktree and token counts are folded until you open them.

It is in English or Japanese, follows your light or dark setting, and can send browser notifications if you turn them on in the **⋯** menu.

## Usage limits

When a usage limit stops work, the top of the dashboard says which limit it is and when it resets, and the agents it stopped read "Waiting on limit" instead of looking stuck. It goes away when the limit resets or work goes on. This needs no setup: it comes from Claude Code's records, which are not an official format. If you allow notifications, you also get one when the limit is reached and when it is lifted.

## Sharing

**Share** (on a narrow screen, in the **⋯** menu) makes a picture and a short text about your progress. Nothing is sent until you press one of its buttons yourself.

By default they hold numbers and the shape of the graph only: no names, titles or cost. The picture also shows Banto's name and address, and the link to Banto added after the text can be turned off. The repository name, the titles of issues in progress and the estimated cost are opt-in each time. Paths, email addresses and branch names are cut out of titles, but that is only a safety net: **check the text and the picture yourself before you post**. **Post on X** opens X with the text filled in; save or copy the picture and paste it into the post yourself.

An example with every choice turned on:

![A shared picture: 3 of 11 issues done, agents working, time spent, estimated cost and two issue titles](https://raw.githubusercontent.com/fla9ua/banto/readme-images/share-picture-en.png)

If Banto helps you, a star on GitHub (the link is in the **⋯** menu) or a shared progress picture helps other people find it. You can also support its development on [GitHub Sponsors](https://github.com/sponsors/fla9ua).

## What it reads and sends

[PRIVACY.md](PRIVACY.md) is the short version.

The dashboard reads:

- Claude Code's subagent records (`~/.claude/projects/*/*/subagents/`, or under `CLAUDE_CONFIG_DIR`). It opens the start of every one, including those of other projects, to find the ones about yours. The page gets model names, times, token counts, tool names, file names and the short descriptions of commands, not the conversation.
- The records of main conversations that ran subagents (`<conversation>.jsonl` beside `subagents/`), including those of other projects, to count the [PM's share](#the-main-conversations-share). Only the lines about responses, about agents starting and reporting, and the marks of a compacted conversation are looked at; numbers and ids are kept, and no text of the conversation is kept, shown or saved.
- Issues, pull requests and repository visibility, through `gh`. The page shows the text of each issue's checklist items; shared pictures and text never include it.
- [Your own rules](#rules-of-your-own) (`.banto/rules.md` in the repository and `rules.md` in Banto's folder), when you open the settings screen. Only the text of rules in effect goes to the page, never into shared pictures or text.
- Comments on issues and pull requests (those changed in the last 90 days), through `gh`, to show questions, your answers and the replies. They are kept in memory only, shown as short lines of plain text, and never included in shared pictures or text.
- Worktrees, branches, the latest commits and the number of uncommitted files, through `git`
- From the records above, also the kind and the times of a usage limit that was hit.

It listens on `127.0.0.1` only, writes nothing to GitHub except [the comments you send from it](#answer-from-the-dashboard), writes nothing to your repository, and collects no usage data. It writes only on your computer: [the numbers it saves](#saved-numbers), and [the settings](#settings) with their key. Its only network traffic of its own goes to GitHub through `gh`, which has [its own telemetry and opt-out](https://cli.github.com/telemetry). It has no login, so other users and programs on the same computer can open it. They cannot change settings or send comments, which need a key that only your account can read; programs that run as you can read it.

This is about the dashboard. The work itself runs in Claude Code, which sends what Claude reads to the model as usual.

## The main conversation's share

The main conversation is the PM: it delegates and reviews, and it can cost as much as the agents. The right column shows **Agents**, **PM (estimate)** and **Total**.

- Only conversations that launched an agent for an Issue of this repository count.
- One conversation may work on several repositories. Each response goes to the repository of the Issue agent that the conversation last launched, sent a message to, or got a report from; responses before the first agent go to that one. So each response counts for one repository at most, and past amounts do not move as the conversation goes on.
- An Issue agent is one whose brief names an `issue-NUMBER` branch.
- It is an **estimate**: talk that has nothing to do with the repository may be included, and work on it without an agent may go elsewhere.
- Responses already in an agent's numbers, or repeated in a resumed or forked conversation, count once.
- Its time runs alongside the agents' time, so the two are not added up.
- Amounts on issues, and in the shared picture and text, are **agents only**.
- To leave it out, turn it off in [the settings](#settings).

## Saved numbers

Claude Code [deletes old records](https://code.claude.com/docs/en/claude-directory#cleaned-up-automatically), after 30 days by default. So that time and cost do not disappear with them, the dashboard saves the numbers of every agent tied to an issue, and of the PM's share.

- **What**: one small JSON file per agent and repository, and one (`pm-…`) per main conversation and repository: the repository's name and GitHub id, the issue number (for agents), a hashed identifier of the agent or conversation, the times of work, and for each response a hashed identifier, the model, token counts, the estimated amount and the date of the price list. Never the conversation, prompts, commands, descriptions, file names, paths, branch names or email addresses.
- **Where**: `~/.banto/usage/`. Change it with `--save-dir DIR` or the `BANTO_SAVE_DIR` environment variable. Only you can read the folder and files that Banto creates (modes 0700 and 0600; Windows does not apply these, so there the folder's own permissions count).
- **When**: only while the dashboard runs. Records that still exist are taken in when it starts; after that they are read every few seconds with a page open, about every 5 minutes without one, and once more when you stop it. **Run it once before they are deleted** to keep past work. Work whose record is deleted before the dashboard ever sees it is lost.
- **Amounts** keep the price in the list on the day Banto first saved them; a later price change does not alter saved work. Work imported later is priced on the day of the import.
- **What is not kept**: the work history (the steps of each agent) goes when the record goes. A renamed repository keeps its numbers.
- **Turn it off** in [the settings](#settings), or with `--no-save`, or set `BANTO_NO_SAVE=1` (for example under `env` in Claude Code's settings, so that it also applies when Claude starts the dashboard). Then no numbers are written there or read from there.
- **Delete** them by stopping the dashboard and removing the folder (`rm -r ~/.banto/usage`). While records still exist, a running dashboard saves them again.

## Limitations

- Claude Code's session records are **not an official format**. A Claude Code update can stop the agent view from working, and **no support or fix is promised**. Issues and pull requests keep updating.
- Costs are **estimates** from API list prices (checked 2026-12-26), not your bill and not what a subscription charges. They cover subagents tied to an issue and an estimated [share of the main conversation](#the-main-conversations-share). Models not in the price table show "Price unknown".
- Several subagents run at once, so you **use much more of your plan or API budget** than in a single conversation.
- The screen is built from GitHub, git, Claude Code's records and [the saved numbers](#saved-numbers). Claude Code deletes records after 30 days by default, and the work history goes with them; raise `cleanupPeriodDays` in Claude Code's settings to keep it longer.
- The dashboard loads up to 200 issues and 50 pull requests, and ties an agent to an issue through the branch name `issue-NUMBER-name`.
- Checked: install and removal on macOS; the dashboard in Chromium-based browsers; automated tests on Linux and Windows in CI, and on macOS before each release. Not checked: Safari, Firefox, the dashboard on a real Windows or Linux desktop, the system share menu on a phone, and GitHub Enterprise.

## Troubleshooting

- **"GitHub CLI is not signed in"**: run `gh auth login`. The dashboard keeps what it last showed and comes back without a restart. A watch for comments ends and Claude tells you; it has to be started again.
- **Why sign-ins end**: from `gh` 2.108.0 a new sign-in expires, and `gh` renews it by itself. It ends if it is not used for a long time, if `gh` is killed while renewing, or if the same sign-in is copied to another machine ([cli/cli#15361](https://github.com/cli/cli/issues/15361)). Banto never reads the token, and never kills `gh`: when `gh` is slow, Banto only stops waiting.
- **"could not save its renewed sign-in"**: a sandbox may keep `gh` from writing its settings or the system keyring. Start the dashboard outside it.
- **"GitHub CLI is slow to answer"** that does not go away: a `gh` process is hanging. Banto starts no more than a few at a time; end it yourself once you know it is stuck.

## Uninstall

Stop the dashboard (Ctrl+C, or ask the Claude Code session that started it). Then:

```sh
claude plugin uninstall banto@banto
claude plugin marketplace remove banto
```

The settings, your own rules and the saved numbers stay in `~/.banto/` (or the folder you chose); delete it if you no longer want them. Claude Code may keep a cached copy in `~/.claude/plugins/cache/banto`; you can delete that folder. Issues, pull requests, branches and worktrees made while working stay where they are. To keep the plugin but turn it off, run `claude plugin disable banto@banto`.

## License

[MIT](LICENSE), by fla9ua. The dashboard's icons are from Lucide (ISC) and Feather (MIT).
