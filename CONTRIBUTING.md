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

## README pictures (maintainer)

The pictures are on the branch `readme-images`, not on main, because installing the plugin copies everything on main. Do not delete that branch. To replace them, take new ones with `docs/screenshots.mjs`, look at them, and add a commit to the branch:

```sh
git fetch origin readme-images
git worktree add --detach ../banto-images origin/readme-images
cp docs/images/*.png ../banto-images/
git -C ../banto-images add -A
git -C ../banto-images commit -m "Retake the pictures"
git -C ../banto-images push origin HEAD:readme-images
git worktree remove ../banto-images
```

## Releases (maintainer)

A change on main reaches nobody until the version goes up: Claude Code offers an update only when `version` in `.claude-plugin/plugin.json` changes.

- **Patch** (0.0.1 to 0.0.2): fixes and small additions that need nothing from people who use Banto. Release soon.
- **Minor** (0.0.2 to 0.1.0): something big is new, or something works differently. Say in the changelog what to do about it.
- **Major**: from 1.0.0 on, changes that break an existing setup or saved data.

1. In a pull request, raise the version and move the lines under `Unreleased` to a new heading such as `## 0.1.0 - 2027-01-10`. A test checks that the two agree.
2. When CI on main has passed, run `.github/release.sh --dry-run`, then `.github/release.sh`. It makes the tag `banto--v0.1.0` and the GitHub release.

A release is not taken back or changed. If one is broken, release a fix.
