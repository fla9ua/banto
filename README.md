# Banto

The name comes from the Japanese *banto* (番頭), the head clerk who runs a shop, hands out the work, and asks the owner only about the decisions that matter.

A Claude Code plugin: Claude acts as product manager, runs development from a GitHub Issue dependency graph with parallel subagents, and shows progress on a local dashboard.

Requires Claude Code, Git, an authenticated [GitHub CLI](https://cli.github.com/) (`gh`), and Node.js 22.18+ or 24.2+.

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

The skill is `/banto:banto`. Claude also uses it on its own when a request fits.

To try it for one session without installing: `claude --plugin-dir ./banto`
