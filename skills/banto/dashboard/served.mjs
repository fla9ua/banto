// Every file of the dashboard, listed by hand: the server hands out PAGE_FILES and nothing else from disk,
// and codeVersion() reads both lists. A test fails when a file is missing here.
export const PAGE_FILES = [
  'index.html', 'page/base.css', 'page/panels.css',
  'page/base.js', 'page/catchup.js', 'page/center.js', 'page/detail.js', 'page/en.js', 'page/en-dialogs.js', 'page/format.js', 'page/graph.js', 'page/header.js', 'page/icons.js', 'page/ja.js', 'page/ja-dialogs.js',
  'page/language.js', 'page/layout.js', 'page/lists.js', 'page/main.js', 'page/messages.js', 'page/notify.js',
  'page/product.js', 'page/quota.js', 'page/reply.js', 'page/screen.js', 'page/settings.js', 'page/share-data.js', 'page/share.js', 'page/story.js', 'page/summary.js',
];
export const SERVER_FILES = [
  'access.mjs', 'answer.mjs', 'collect.mjs', 'config.mjs', 'http.mjs', 'judge.mjs', 'pm.mjs', 'prices.mjs', 'quota.mjs',
  'records.mjs', 'served.mjs', 'server.mjs', 'state.mjs', 'stuck.mjs', 'totals.mjs', 'usage.mjs',
  '../comments.mjs', '../files.mjs', '../gh.mjs', '../rules.mjs', '../settings.mjs', '../story.mjs',
];
