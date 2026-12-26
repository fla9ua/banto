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

Pull requests are squashed into one commit that takes the pull request's title.
