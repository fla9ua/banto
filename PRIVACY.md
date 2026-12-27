# Privacy

Banto collects nothing about you and sends nothing to its author. There are no analytics. This page covers what Banto's own programs do. The work itself runs in Claude Code, so what Claude reads goes to the model as usual, under the terms of your Claude plan.

## What it reads

- Claude Code's session records on your computer, to show running agents, their time and estimated cost. To find those of your project, it also opens records of other projects. The text of conversations is not shown or saved.
- Issues, pull requests and comments of your repository, and your GitHub account name, through your own signed-in GitHub CLI (`gh`). Comments stay in memory only. Banto does not read the token.
- The state of your local git repository, and your own rules for Banto.

## What it saves

Only on your computer, in `~/.banto`:

- Numbers for each agent and conversation: the repository's name and GitHub ID, issue number, hashed identifiers, times, model, token counts and estimated cost. No conversations, prompts, commands, file names or email addresses.
- Your settings, your rules, and the key that lets your browser change settings and send comments.

They stay until you delete them. To stop saving numbers, turn it off under **Settings** or start the dashboard with `--no-save`. To delete the numbers, stop the dashboard and delete `~/.banto/usage`.

## What it sends

- To GitHub, through `gh`: the issues, comments, branches and pull requests of the work you ask for, and the comments you send from the dashboard. [GitHub's privacy statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement) applies, and `gh` has [its own telemetry](https://cli.github.com/telemetry), which you can turn off.
- A picture or text you share leaves your computer only when you post it yourself.

The dashboard listens on `127.0.0.1` only, so other computers cannot open it. Programs and other users on the same computer can.

## Contact

Questions: [open an issue](https://github.com/fla9ua/banto/issues). Problems that should stay private: [SECURITY.md](SECURITY.md).

[日本語での説明](README.ja.md#読むものと送るもの)
