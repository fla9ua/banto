# Changelog

What changes for people who use Banto. Versions follow [Semantic Versioning](https://semver.org); while the version starts with 0, a new minor version can also change how something works.

## Unreleased

## 0.0.5 - 2026-12-27

- The top of the dashboard is one calmer row, with a **Needs you** button that takes you to what waits on you. Notifications, language, the star link and the last GitHub check are in a new **⋯** menu (with Share and Settings on a narrow screen), and the connection is shown only when it is lost. Status colors are pale labels, and only an issue that needs you keeps a colored border.
- You can choose how many agents work at the same time: any number from 1 up (4 to start with), for all repositories or one, on the settings screen or by asking Claude. More agents reach usage limits sooner.
- While the dashboard is loading, it says what it is reading instead of that there is nothing, and says so when it takes long. With no issues, or with everything done, it says what to do next and offers requests to copy.
- A new logo: the plugin icon, the README and the dashboard's browser tab.
- The dashboard no longer stays on "Loading from GitHub" or another old screen after loading has finished: it catches up by itself within about 15 seconds.
- The dashboard page no longer scrolls into empty space below the graph.

## 0.0.4 - 2026-12-27

- An issue's history shows MCP calls as `server: tool` with their own icon, says which ones failed, and can be narrowed to MCP calls only.

## 0.0.3 - 2026-12-27

- [PRIVACY.md](PRIVACY.md) says in one place what Banto reads, saves and sends.
- More examples of what to ask for in the README.

## 0.0.2 - 2026-12-27

- More space between the two rows of buttons at the top right of the dashboard.
- Installing Banto no longer copies the README's pictures (about 6 MB) to your computer.

## 0.0.1 - 2026-12-27

First public version.

- A skill with which Claude acts as product manager: it splits a request into GitHub issues, has subagents work through them in dependency order, and reviews and merges their pull requests. It asks once before the first push and merge in a repository.
- A dashboard on your own computer, in English and Japanese: the dependency graph, running agents, history, estimated cost, usage limits that stopped work, and agents that may be stuck.
- Decisions in issue comments, answered on GitHub or on the dashboard.
- Settings for all repositories or a single one, such as stacked pull requests, your own review before merging, and low usage.
- Rules of your own for how the work goes, in plain Markdown.
- A summary of the work so far, in words and numbers, and a picture to share.
