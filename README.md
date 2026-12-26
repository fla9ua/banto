# issue-pm

A Claude Code plugin: Claude acts as product manager, runs development from a GitHub Issue dependency graph with parallel subagents, and shows progress on a local dashboard.

Requires Claude Code, Git, an authenticated [GitHub CLI](https://cli.github.com/) (`gh`), and Node.js 22.18+ or 24.2+.

## Install

From a local clone:

```sh
git clone https://github.com/fla9ua/issue-pm.git
claude plugin marketplace add ./issue-pm
claude plugin install issue-pm@issue-pm
```

The skill is `/issue-pm:issue-pm`. Claude also uses it on its own when a request fits.

To try it for one session without installing: `claude --plugin-dir ./issue-pm`
