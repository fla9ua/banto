# Dashboard files

Node's standard library only, no build step. Open only the file you need.

## Server

| File | What is in it |
| --- | --- |
| `server.mjs` | Entry point: startup, terminal messages, finding a running server, `codeVersion` |
| `served.mjs` | The files handed to the page and the files of the server |
| `http.mjs` | Requests, response headers and CSP, saving while no page is open |
| `collect.mjs` | Collecting from GitHub, git and the records; history, totals, sending a comment |
| `state.mjs` | The state the page shows: next steps, activity, exchanges, stacks |
| `stuck.mjs` | Whether a running agent looks stuck, and why |
| `judge.mjs` | Pure judgements: issues, acceptance criteria, status, worktrees, briefs |
| `records.mjs` | Reading agent records |
| `pm.mjs` | The main conversation's share |
| `prices.mjs` | Token prices and costs |
| `totals.mjs` | Numbers for the summary |
| `../story.mjs` | The summary in words: the form it is posted in and what is shown of it |
| `usage.mjs` | Saved numbers |
| `quota.mjs` | Usage limits that stopped work (from the records) |
| `answer.mjs` | Checking a comment sent from the page |
| `access.mjs` | The browser's key for writing |
| `config.mjs` | Product name and fixed numbers |

## Page (`index.html` is the markup only)

| File in `page/` | What is in it |
| --- | --- |
| `base.css` | Colors, header, graph, cards, lists |
| `panels.css` | Detail pane, summary, share, settings, narrow screens |
| `en.js`, `ja.js`, `messages.js` | Words in English and Japanese |
| `en-dialogs.js`, `ja-dialogs.js` | Words of the summary, sharing and settings dialogs |
| `product.js`, `language.js` | Product name, chosen language |
| `base.js`, `icons.js`, `format.js` | DOM helpers, icons, times and amounts |
| `main.js` | Startup, event stream, drawing the whole screen |
| `graph.js`, `layout.js` | Graph, cards, zoom; dependency layout |
| `lists.js` | Issue list and right column |
| `detail.js` | Detail pane and history |
| `reply.js` | Comments sent from the page |
| `summary.js` | Summary dialog (loading, numbers, charts) |
| `story.js` | The summary in words at its top |
| `share.js`, `share-data.js` | Share dialog and picture; what may be shared |
| `settings.js` | Settings dialog and the key |
| `notify.js` | Browser notifications |
| `quota.js` | Notice of a usage limit at the top of the screen |

The server hands out only the files in `served.mjs`, read when it starts. Add a new file there; a test fails otherwise.
A module may import from one that imports it back, so use such imports only inside functions.
