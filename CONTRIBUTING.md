# Contributing

Issues and pull requests are welcome, in English or Japanese. For anything larger than a small fix, open an issue first so that we can agree on the direction.

## Set up

You need Node.js 22.18 or later (24.2 or later on the 24 line). There are no dependencies to install.

```sh
node --test                                             # all tests
node skills/banto/dashboard/server.mjs /path/to/repo    # the dashboard; needs gh, logged in
```

If you have Claude Code, also run `claude plugin validate --strict skills`. CI runs it too.

## Guidelines

- Use only what Node.js provides: no packages and no build step.
- The dashboard listens on 127.0.0.1 only, and loads nothing from other sites.
- Text on the screen exists in English and Japanese. Change both. If you can write only one, say so in the pull request.
- Add a test for a change in behavior.
- Use made-up data in tests and pictures, never real repository names or session files.
- If people who use Banto will notice the change, add a line under `Unreleased` in `CHANGELOG.md`, in their words.

Pull requests are squashed into one commit that takes the pull request's title.

## Releases (maintainer)

A change on main reaches nobody until the version goes up: Claude Code offers an update only when `version` in `.claude-plugin/plugin.json` changes.

- **Patch** (0.1.0 to 0.1.1): only fixes. Release soon.
- **Minor** (0.1.0 to 0.2.0): something new, or something works differently. Say in the changelog what to do about it.
- **Major**: from 1.0.0 on, changes that break an existing setup or saved data.

1. In a pull request, raise the version and move the lines under `Unreleased` to a new heading such as `## 0.2.0 - 2027-01-10`. A test checks that the two agree.
2. When CI on main has passed, run `.github/release.sh --dry-run`, then `.github/release.sh`. It makes the tag `banto--v0.2.0` and the GitHub release.

A release is not taken back or changed. If one is broken, release a fix.
