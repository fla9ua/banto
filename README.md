# Banto

English | [日本語](README.ja.md)

Banto is a Claude Code plugin in which Claude acts as product manager: it splits your request into GitHub Issues, has subagents work through them in dependency order, reviews their pull requests and merges them. A dashboard on your own computer shows what is running, what is waiting and what needs you. It is made to carry on **without routine check-ins**, so read [what Claude does without asking](#what-claude-does-without-asking) before you use it.

The name is the Japanese *banto* (番頭), the head clerk who runs a shop, hands out the work, and asks the owner only about the decisions that matter.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/dashboard-en-dark.png">
  <img alt="The Banto dashboard with made-up data: a dependency graph of issues, the running agents, and recent activity" src="docs/images/dashboard-en-light.png">
</picture>

## Requirements

- Claude Code (checked with 2.1.358)
- Git, and a repository on github.com
- [GitHub CLI](https://cli.github.com/) (`gh`) 2.94.0 or later, signed in. 2.94.0 is the release that added issue dependencies to `gh issue list`.
- Node.js 22.18+ or 24.2+

## Install

From GitHub:

```sh
claude plugin marketplace add fla9ua/banto
claude plugin install banto@banto
```

Or from a local clone:

```sh
git clone https://github.com/fla9ua/banto.git
claude plugin marketplace add ./banto
claude plugin install banto@banto
```

To try it for one session without installing, clone it and run `claude --plugin-dir ./banto`.

## Use

Start Claude Code in your project and ask for the work:

```
/banto:banto Let people tag recipes and filter the list by tag.
```

Claude also picks the skill by itself for new features, ongoing improvement and larger work, in any project. Questions and fixes of a few lines are left alone.

It then reads the project, creates the issues and their dependencies, starts the dashboard and gives you its URL, and runs up to four subagents at a time, each in its own `git worktree`. Issues that only you can do are labeled `needs-owner` and listed under "Needs you".

### What Claude does without asking

The skill tells Claude to create issues, commit, push, open pull requests and **merge them** without asking. It tells Claude to ask first before:

- production deploys, public releases, and changing a repository's visibility
- billing, contracts, money transfers, and sending email or posting to outside services
- anything irreversible, such as deleting data, rewriting history or force pushing
- the first issue, push or merge in a repository that other people also use (the first one, not each one)
- merging into main when that merge deploys to production

Your `CLAUDE.md` and your earlier instructions (for example "don't merge, I will") take precedence. If there is no GitHub remote, Claude asks whether it may create a private repository.

These are instructions to a model, not a technical barrier. What Claude can actually run is decided by Claude Code's permission settings and by your GitHub settings, such as branch protection.

## The dashboard

Claude starts it for you. To start it yourself from a clone:

```sh
node banto/skills/banto/dashboard/server.mjs /path/to/your/project
```

It prints its URL (`http://127.0.0.1:4777/`, or the next free port). `--port N` picks the port, `--open` opens the browser, and several paths can be listed to switch between projects. Ctrl+C stops it.

- **Graph**: issues from left to right in dependency order, with status, CI result and checked acceptance criteria. Click one for its details and agent history.
- **What happens next**: what can start once something finishes, and what waits on you.
- **Right column**: issues that need you, running agents and their latest step, recent activity, and the time, tokens and estimated cost of the agents.

It is in English or Japanese, follows your light or dark setting, and can send browser notifications if you turn them on.

## Sharing

**Share** makes a picture and a short text about your progress. Nothing is sent until you press one of its buttons yourself.

By default they hold numbers and the shape of the graph only: no names, titles or cost. The picture also shows Banto's name and address, and the link to Banto added after the text can be turned off. The repository name, the titles of issues in progress and the estimated cost are opt-in each time. Paths, email addresses and branch names are cut out of titles, but that is only a safety net: **check the text and the picture yourself before you post**. **Post on X** opens X with the text filled in; save or copy the picture and paste it into the post yourself.

![The share dialog: a preview of the picture, the choices of what to include, and the text](docs/images/share-dialog-en.png)

An example with every choice turned on:

![A shared picture: 3 of 11 issues done, agents working, time spent, estimated cost and two issue titles](docs/images/share-picture-en.png)

## What it reads and sends

The dashboard reads:

- Claude Code's subagent records (`~/.claude/projects/*/*/subagents/`, or under `CLAUDE_CONFIG_DIR`). It opens the start of every one, including those of other projects, to find the ones about yours. The page gets model names, times, token counts, tool names, file names and the short descriptions of commands, not the conversation.
- Issues, pull requests and repository visibility, through `gh`
- Worktrees, branches, the latest commits and the number of uncommitted files, through `git`

It listens on `127.0.0.1` only, never writes to GitHub or your repository, and collects no usage data. Its only network traffic of its own goes to GitHub through `gh`, which has [its own telemetry and opt-out](https://cli.github.com/telemetry). It has no login, so other users and programs on the same computer can open it.

This is about the dashboard. The work itself runs in Claude Code, which sends what Claude reads to the model as usual.

## Limitations

- Claude Code's session records are **not an official format**. A Claude Code update can stop the agent view from working, and **no support or fix is promised**. Issues and pull requests keep updating.
- Costs are **estimates** from API list prices (checked 2026-12-26), not your bill and not what a subscription charges. They cover only subagents tied to an issue, not the main conversation. Models not in the price table show "Price unknown".
- Several subagents run at once, so you **use much more of your plan or API budget** than in a single conversation.
- The dashboard loads up to 200 issues and 50 pull requests, and ties an agent to an issue through the branch name `issue-NUMBER-name`.
- Checked: install and removal on macOS; the dashboard in Chromium-based browsers; automated tests on Linux, Windows and macOS in CI. Not checked: Safari, Firefox, the dashboard on a real Windows or Linux desktop, the system share menu on a phone, and GitHub Enterprise.

## Similar tools

From each project's README, checked 2026-12-26:

- [CCPM](https://github.com/automazeio/ccpm): an Agent Skill that turns product requirement documents into epics and GitHub Issues and runs agents in parallel in Git worktrees. It works with Claude Code and other tools that support Agent Skills.
- [claude-code-kanban](https://github.com/NikiforovAll/claude-code-kanban): a local board for Claude Code sessions, tasks and subagents, from which you can also answer prompts and use a terminal.
- [Claude Code Agent Monitor](https://github.com/hoangsonww/Claude-Code-Agent-Monitor): a local dashboard for Claude Code, Cursor and Codex sessions that uses hooks and a SQLite database.

Banto is for Claude Code only. Its plan is the GitHub Issue dependency graph, and its dashboard shows that graph; it only reads, and adds no hooks or database.

## Uninstall

Stop the dashboard first (Ctrl+C, or ask the Claude Code session that started it). Then:

```sh
claude plugin uninstall banto@banto
claude plugin marketplace remove banto
```

Claude Code may keep a cached copy in `~/.claude/plugins/cache/banto`; you can delete that folder. Issues, pull requests, branches and worktrees made while working stay where they are. To keep the plugin but turn it off, run `claude plugin disable banto@banto`.

## License

[MIT](LICENSE), by fla9ua. The dashboard's icons are from Lucide (ISC) and Feather (MIT).
