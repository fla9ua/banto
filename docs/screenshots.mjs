// Retakes the README pictures from made-up data. Nothing here is a dependency of Banto:
// run it from any folder where @playwright/test and its Chromium are installed.
//   cd <that folder> && node <this repository>/docs/screenshots.mjs [--port 4790]
// They go to docs/images, which is not committed. CONTRIBUTING.md says how to publish them.
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decisionBody, formatComment, questionBody } from '../skills/banto/comments.mjs';
import { summaryBody } from '../skills/banto/story.mjs';
import { createDashboard } from '../skills/banto/dashboard/http.mjs';
import { listen } from '../skills/banto/dashboard/server.mjs';

const { chromium } = createRequire(join(process.cwd(), 'package.json'))('@playwright/test');
const port = Number(process.argv[process.argv.indexOf('--port') + 1]) || 4790;
const out = fileURLToPath(new URL('./images/', import.meta.url));
await mkdir(out, { recursive: true });
const now = Date.now();
const iso = (min) => new Date(now - min * 60_000).toISOString();
const link = (n) => `https://github.com/example/recipes/issues/${n}`;

// number, English title, Japanese title, state, blocked by, checked of 5
const ISSUES = [
  [1, 'Roadmap: a recipe app for home cooks', 'ロードマップ: 家庭向けレシピアプリ', 'roadmap', [], 0],
  [2, 'Set up continuous integration', 'CIを整える', 'done', [], 5],
  [3, 'Define the recipe data model', 'レシピのデータ構造を決める', 'done', [], 5],
  [4, 'Save recipes on the device', 'レシピを端末に保存する', 'done', [3], 5],
  [5, 'Search recipes by ingredient', '材料からレシピを検索する', 'review', [4], 4],
  [6, 'Import a recipe from a web page', 'Webページからレシピを取り込む', 'working', [4], 2],
  [7, 'Build a shopping list', '買い物リストを作る', 'working', [4], 1],
  [8, 'Save favorites', 'お気に入りに登録する', 'open', [5], 0],
  [9, 'Plan meals for the week', '1週間の献立を組む', 'open', [6, 7], 0],
  [10, 'Choose a domain name', 'ドメイン名を決める', 'owner', [], 0],
  [11, 'Publish a preview site', 'プレビュー版を公開する', 'open', [2, 10], 0],
  [12, 'Print-friendly recipe page', 'レシピを印刷用に整える', 'open', [], 0],
];
const PR_TITLES = {
  en: ['chore: add continuous integration', 'feat: recipe data model', 'feat: save recipes on the device', 'feat: search by ingredient'],
  ja: ['chore: CIを追加', 'feat: レシピのデータ構造', 'feat: レシピを端末に保存', 'feat: 材料で検索'],
};
const BRANCHES = { 2: 'issue-2-ci', 3: 'issue-3-model', 4: 'issue-4-save', 5: 'issue-5-search', 6: 'issue-6-import', 7: 'issue-7-shopping-list' };
const CHECKED_OUT = [5, 6, 7]; // issues with a worktree
// issue, model, minutes from first to last record, minutes ago of the last one, finished, thousands of output tokens, what it does
const AGENTS = [
  [2, 'claude-sonnet-5-6', 14, 260, true, 18, ['Run the CI workflow', 'CIを実行']],
  [3, 'claude-opus-5-6', 22, 225, true, 34, ['Run the model tests', 'データ構造のテストを実行']],
  [4, 'claude-sonnet-5-6', 31, 140, true, 41, ['Test saving and loading', '保存と読み込みを確認']],
  [5, 'claude-sonnet-5-6', 33, 0, false, 38, null], // its steps are SEARCH_STEPS
  [6, 'claude-opus-5-6', 33, 0, false, 46, ['Test importing sample pages', '見本ページの取り込みを確認']],
  [7, 'claude-sonnet-5-6', 18, 1, false, 21, ['Check that quantities add up', '分量の合算を確認']],
];
// The history of issue #5: tool, and a command's description (English, Japanese) or a file name.
const SEARCH_STEPS = [
  ['Bash', ['Read the issue and its criteria', 'Issueと完了条件を読む']],
  ['Read', 'recipe.ts'],
  ['Grep', null],
  ['Write', 'search.ts'],
  ['Write', 'search.test.ts'],
  ['Bash', ['Run tests: 2 failing', 'テストを実行: 2件失敗']],
  ['Read', 'normalize.ts'],
  ['Edit', 'normalize.ts'],
  ['Bash', ['Run tests again: all pass', 'テストを再実行: すべて成功']],
  ['Bash', ['Check the types and lint', '型とlintを確認']],
  ['Bash', ['Commit and push the branch', 'コミットしてブランチをpush']],
  ['Bash', ['Open the pull request', 'プルリクエストを作成']],
  ['Bash', ['Wait for CI to finish', 'CIの完了を待つ']], // still running: it has no result
];
// The acceptance criteria of issue #5 (the others show only their count).
const SEARCH_CRITERIA = [
  ['One ingredient lists the matching recipes', '材料を1つ入れると、合うレシピが並ぶ'],
  ['Other spellings and synonyms also match', '表記ゆれや別の呼び方でも見つかる'],
  ['More ingredients narrow the results', '材料を足すと、結果が絞り込まれる'],
  ['500 recipes are searched within a second', '500件のレシピを1秒以内に検索できる'],
  ['Works with a keyboard and a screen reader', 'キーボードと読み上げで使える'],
];

// Work finished on earlier days, for the summary picture only: days ago, English title, Japanese title, thousands of output tokens
const RULES = {
  en: '- When a screen changes, attach a phone-width picture to the pull request.\n- Give hard issues to opus.\n- Start no new agents between 22:00 and 07:00.\n',
  ja: '- 画面を変えたら、スマホ幅の画像をPRに付ける\n- 難しいIssueは opus に任せる\n- 22時から7時は、新しい担当を始めない\n',
};
const EARLIER = [
  [11, 'Choose the app framework', 'アプリの土台を選ぶ', 22], [10, 'Show the list of recipes', 'レシピの一覧を表示する', 35],
  [10, 'Add a recipe by hand', 'レシピを手で追加する', 58], [8, 'Edit and delete recipes', 'レシピを編集・削除する', 41],
  [6, 'Add photos to recipes', 'レシピに写真を付ける', 96], [5, 'Scale servings', '人数に合わせて分量を増減する', 27],
  [4, 'Support dark mode', 'ダークモードに対応する', 19], [2, 'Back up recipes to a file', 'レシピをファイルに書き出す', 49],
  [1, 'Cooking timer', '調理タイマー', 63],
];

// issue, comment kind (null is the owner's own), minutes ago, English, Japanese
const COMMENTS = [
  [3, 'question', 290, 'Should quantities be numbers or text?\n\n1. Numbers with a unit\n2. Text as written\n\nRecommended: 1, so that servings can be scaled.',
    '分量は数値と文章のどちらで持ちますか。\n\n1. 数値と単位\n2. 書かれたままの文章\n\nおすすめ: 1。人数に合わせて増減できるためです。'],
  [3, null, 262, '1', '1'],
  [3, 'decision', 258,
    { decided: 'Keep quantities as numbers with a unit.', received: '1 (numbers with a unit)', next: 'define the data model' },
    { decided: '分量は数値と単位で持ちます。', received: '1(数値と単位)', next: 'データ構造を決める' }],
  [5, 'question', 40, 'Should search show recipes you lack an ingredient for?\n\n1. No\n2. Yes, marked as missing', '材料が足りないレシピも、検索に出しますか。\n\n1. 出さない\n2. 不足と分かるように出す'],
  [5, null, 4, '2, but list them last.', '2でお願いします。ただし後ろに並べてください。'],
  [10, 'question', 25,
    { body: 'Which domain name should the site use?\n\nThe preview site needs an address.\n\n1. A short name: easy to type, but says little\n2. A descriptive name: says what the site is, but is long', recommend: '1', why: 'People will type it on a phone.', need: 'Before the preview site (#11) is published' },
    { body: 'サイトのドメイン名はどちらにしますか。\n\nプレビュー版を公開するのに、アドレスが必要です。\n\n1. 短い名前: 入力しやすいが、内容は伝わりにくい\n2. 内容が分かる名前: 何のサイトか分かるが、長い', recommend: '1', why: 'スマートフォンで入力する人が多いためです。', need: 'プレビュー版(#11)を公開するまで' }],
];

// The posted summary, for the summary picture only.
const SUMMARY = [
  '## Done\n- Recipes can be added, edited and deleted #22 #23\n- Recipes can have photos #24\n- Quantities follow the number of servings #25\n## Decided\n- Quantities are numbers with a unit\n## Left\n- Search by ingredient is not finished\n- The domain name is yours to choose',
  '## できたこと\n- レシピを追加、編集、削除できる #22 #23\n- レシピに写真を付けられる #24\n- 人数に合わせて分量が変わる #25\n## 決まったこと\n- 分量は数値と単位で持つ\n## 残っていること\n- 材料での検索はまだ途中\n- ドメイン名はあなたが決める',
];
const posted = (lang) => [1, 'summary', 1500, ...SUMMARY.map((text) => summaryBody(text, lang))];

function fakeComments(lang, history) {
  return [...COMMENTS, ...(history ? [posted(lang)] : [])].map(([n, kind, ago, en, ja], i) => {
    const said = lang === 'ja' ? ja : en;
    // A question in the form post question writes.
    const text = said?.recommend ? questionBody(said.body, said, lang) : said;
    return {
      id: 100 + i, created_at: iso(ago), updated_at: iso(ago), user: { login: 'cook' },
      issue_url: `https://api.github.com/repos/example/recipes/issues/${n}`, html_url: `${link(n)}#issuecomment-${100 + i}`,
      // A decision follows the answer it replies to.
      body: kind ? formatComment(kind, kind === 'decision' ? decisionBody(text, lang) : text, { lang, re: kind === 'decision' ? [String(99 + i)] : [] }) : text,
    };
  });
}

const earlier = (lang) => EARLIER.map(([days, en, ja, k], i) => ({
  number: 20 + i, title: lang === 'ja' ? ja : en, url: link(20 + i), state: 'CLOSED', stateReason: 'COMPLETED',
  closedAt: iso(days * 1440), labels: [], body: '', blockedBy: { nodes: [], totalCount: 0 }, days, k,
}));

function fakeRun(lang, history = false) {
  const k = lang === 'ja' ? 1 : 0;
  const current = ISSUES.map(([number, en, ja, state, blocked, checked]) => ({
    number,
    title: [en, ja][k],
    url: link(number),
    state: state === 'done' ? 'CLOSED' : 'OPEN',
    stateReason: state === 'done' ? 'COMPLETED' : '',
    closedAt: state === 'done' ? iso(300 - number * 40) : null,
    labels: state === 'roadmap' ? [{ name: 'roadmap' }] : state === 'owner' ? [{ name: 'needs-owner' }] : [],
    body: Array.from({ length: 5 }, (_, i) => `- [${i < checked ? 'x' : ' '}] ${number === 5 ? SEARCH_CRITERIA[i][k] : i}`).join('\n'),
    blockedBy: { nodes: blocked.map((n) => ({ number: n, state: 'OPEN' })), totalCount: blocked.length },
  }));
  const issues = history ? [...current, ...earlier(lang)] : current;
  const merged = [2, 3, 4].map((issue, i) => ({
    number: 13 + i, headRefName: BRANCHES[issue], title: PR_TITLES[lang][i], state: 'MERGED', mergedAt: iso(302 - issue * 40), url: link(13 + i),
  }));
  const open = {
    number: 16, title: PR_TITLES[lang][3], state: 'OPEN', headRefName: BRANCHES[5], headRefOid: 'x', createdAt: iso(9),
    statusCheckRollup: [{ __typename: 'CheckRun', status: 'IN_PROGRESS' }], url: link(16),
  };
  const worktrees = CHECKED_OUT.map((n) => BRANCHES[n]).map((b) => `worktree /work/recipes-${b}\nbranch refs/heads/${b}\n`);
  return async (cmd, args) => {
    const a = args.join(' ');
    if (cmd === 'git') {
      if (a.includes('worktree list')) return ['worktree /work/recipes\nbranch refs/heads/main\n', ...worktrees].join('\n');
      if (a.includes('for-each-ref')) return ['main', ...Object.values(BRANCHES), ...(history ? issues.filter((i) => i.days).map((i) => `issue-${i.number}-work`) : [])].join('\n');
      if (a.includes(' log ')) return `${iso(3)}\nwip`;
      return ' M a\n';
    }
    if (a.startsWith('issue list')) return JSON.stringify(issues);
    if (a.startsWith('pr list')) return JSON.stringify([open, ...merged]);
    if (a.startsWith('api graphql')) {
      const done = issues.filter((i) => i.state === 'CLOSED').length;
      return JSON.stringify({ data: { search: { issueCount: done }, repository: { pullRequests: { totalCount: done } } } });
    }
    if (a.startsWith('api user')) return 'cook\n';
    if (a.includes('issues/comments')) return JSON.stringify([fakeComments(lang, history)]);
    if (a.startsWith('api')) return '4000';
    return JSON.stringify({ id: 'R_example', nameWithOwner: 'example/recipes', url: 'https://github.com/example/recipes', visibility: 'PRIVATE' });
  };
}

// Writes subagent records in the shape the dashboard reads.
async function fakeRecords(dir, lang, history = false) {
  const subagents = join(dir, 'project', 'session', 'subagents');
  await mkdir(subagents, { recursive: true });
  for (const [issue, model, length, ago, ended, k, activity] of AGENTS) {
    const rows = [{ type: 'user', timestamp: iso(ago + length), message: { content: `${BRANCHES[issue]} in example/recipes` } }];
    const say = (text) => (Array.isArray(text) ? text[lang === 'ja' ? 1 : 0] : text);
    const call = (name, what) => ({ type: 'tool_use', name, input: name === 'Bash' ? { description: say(what) } : what ? { file_path: what } : {} });
    const steps = activity ? [['Bash', activity]] : SEARCH_STEPS;
    if (activity) for (let m = ago + length; m > ago; m -= 8) rows.push({ type: 'progress', timestamp: iso(m) });
    steps.forEach(([name, what], i) => {
      const last = i === steps.length - 1;
      const id = `t${issue}-${i}`;
      const started = last ? ago : ago + length - ((i + 1) * length) / steps.length;
      // The latest response says the conversation's size; the rest of the agent's tokens are on one before it.
      if (last) rows.push({ type: 'assistant', timestamp: iso(started), message: { id: `m${issue}-before`, model, content: [], usage: { input_tokens: k * 90, output_tokens: k * 1000, cache_read_input_tokens: k * 50_000, cache_creation_input_tokens: k * 6000 } } });
      rows.push({
        type: 'assistant', timestamp: iso(started),
        message: {
          id: `m${issue}-${i}`, model, stop_reason: last && ended ? 'end_turn' : 'tool_use',
          // All of the agent's tokens are put on its last response.
          usage: last ? { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: k * 2000, cache_creation_input_tokens: 0 } : undefined,
          content: [{ ...call(name, what), id }],
        },
      });
      // Each step but the last has finished before the next one starts.
      if (!last) rows.push({ type: 'user', timestamp: iso(started - length / steps.length / 2), message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });
    });
    await writeFile(join(subagents, `agent-${issue}.jsonl`), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
  }
  for (const { number, days, k } of history ? earlier(lang) : []) {
    const rows = [
      { type: 'user', timestamp: iso(days * 1440 + 30), message: { content: `issue-${number}-work in example/recipes` } },
      {
        type: 'assistant', timestamp: iso(days * 1440 + 30 - Math.min(9, k / 8)),
        message: {
          id: `old${number}`, model: number % 3 ? 'claude-sonnet-5-6' : 'claude-opus-5-6', stop_reason: 'end_turn', content: [],
          usage: { input_tokens: k * 90, output_tokens: k * 1000, cache_read_input_tokens: k * 52_000, cache_creation_input_tokens: k * 6000 },
        },
      },
    ];
    await writeFile(join(subagents, `agent-${number}.jsonl`), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
  }
  // The main conversation: it launches each agent, and reviews in between.
  const main = AGENTS.flatMap(([issue, , length, ago], i) => {
    const id = `launch-${issue}`;
    const timestamp = iso(ago + length);
    const usage = { input_tokens: 600, output_tokens: 3000, cache_read_input_tokens: 160_000, cache_creation_input_tokens: 7000 };
    const content = [{ type: 'tool_use', id, name: 'Agent', input: { prompt: BRANCHES[issue] } }];
    return [
      { type: 'assistant', timestamp, message: { id: `pm-${i}`, model: 'claude-opus-5-6', usage, content } },
      { type: 'user', timestamp, toolUseResult: { agentId: String(issue) }, message: { content: [{ type: 'tool_result', tool_use_id: id }] } },
      ...[1, 2, 3].map((k) => ({
        type: 'assistant', timestamp: iso(ago + length - k * 3), message: { id: `pm-${i}-${k}`, model: 'claude-opus-5-6', usage, content: [] },
      })),
    ];
  }).sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  await writeFile(join(dir, 'project', 'session.jsonl'), main.map((r) => `${JSON.stringify(r)}\n`).join(''));
}

// The full browser, not the headless shell, which always reports notifications as blocked. BROWSER=chrome uses an installed Chrome.
// Opens the printed link, so that this browser can send.
async function unlock(page, link) {
  await page.goto(link);
  await page.waitForSelector('#scopeRepo:not([disabled])');
  await page.click('#settingsClose');
}

// The parts of the screen about one issue and about cost, cut out as they are.
async function closeUps(page, url, tag, link) {
  await unlock(page, link);
  await page.goto(url);
  await page.waitForFunction(() => document.querySelectorAll('#agents li').length >= 2);
  // The exchanges with the owner.
  await page.locator('#decisionsBox').screenshot({ path: `${out}decisions-${tag}.png` });
  // Answering from here: a choice put in the box, not sent.
  await page.locator('#owner .choices button').first().click();
  await page.evaluate(() => document.activeElement.blur());
  await page.mouse.move(0, 0);
  await page.locator('#ownerBox').screenshot({ path: `${out}answer-${tag}.png` });
  // The usage section on the right: estimated cost and time.
  await page.locator('aside section:has(#totals)').screenshot({ path: `${out}cost-${tag}.png` });
  await page.click('button.card[data-n="5"]');
  await page.waitForFunction((n) => document.querySelectorAll('#history li, #historyRest li').length === n, SEARCH_STEPS.length);
  await page.evaluate(() => document.activeElement.blur());
  await page.mouse.move(0, 0);
  const box = (selector) => page.locator(selector).boundingBox();
  const cut = (name, x, y, width, height) => page.screenshot({ path: `${out}${name}-${tag}.png`, clip: { x, y, width, height } });
  // The clicked card and its neighbors.
  const [card, next, below] = await Promise.all([5, 8, 7].map((n) => box(`button.card[data-n="${n}"]`)));
  await cut('issue-card', card.x - 24, card.y - 16, next.x + next.width - card.x + 40, below.y + below.height - card.y + 28);
  // The pane from its top through the criteria, then its history and related issues.
  const pane = await box('#detail');
  const criteria = await box('#criteria');
  await cut('issue-detail', pane.x, pane.y, pane.width, criteria.y + criteria.height + 12 - pane.y);
  const [history, relations] = [await box('#historyBox'), await box('#relations')];
  await cut('issue-history', pane.x, history.y - 1, pane.width, relations.y + relations.height + 12 - history.y);
}

// The settings, with one change waiting for the user's agreement.
async function settingsPicture(page, link, path) {
  await page.goto(link);
  await page.waitForSelector('#scopeRepo:not([disabled])');
  await page.locator('[data-key="confirm_first_merge"]').click();
  await page.waitForSelector('.setting .waiting');
  await page.evaluate(() => { document.getElementById('settingsStatus').textContent = ''; document.activeElement.blur(); });
  await page.locator('#settings').screenshot({ path });
}

// The summary dialog, over a longer history: its numbers, days and most expensive issues.
async function summary(context, url, tag) {
  const page = await context.newPage();
  await page.goto(url);
  await page.click('#summaryOpen:not([disabled])');
  await page.waitForSelector('#numbers .top');
  await page.waitForSelector('#story ul');
  await page.evaluate(() => document.activeElement.blur());
  const dialog = await page.locator('#summary').boundingBox();
  const last = await page.locator('#numbers .top').boundingBox();
  await page.screenshot({ path: `${out}summary-${tag}.png`, clip: { x: dialog.x, y: dialog.y, width: dialog.width, height: last.y + last.height + 16 - dialog.y } });
}

const browser = await chromium.launch({ channel: process.env.BROWSER || 'chromium' });
for (const lang of ['en', 'ja']) {
  const projectsDir = await mkdtemp(join(tmpdir(), 'banto-demo-'));
  await fakeRecords(projectsDir, lang);
  // The user's own rules, shown on the settings screen.
  await mkdir(join(projectsDir, 'home'), { recursive: true });
  await writeFile(join(projectsDir, 'home', 'rules.md'), RULES[lang]);
  const { server, link: linkTo } = createDashboard({ repos: ['/work/recipes'], run: fakeRun(lang), projectsDir, home: join(projectsDir, 'home'), localMs: 500, githubMs: 800 });
  const url = `http://127.0.0.1:${await listen(server, port)}/`;
  const longDir = await mkdtemp(join(tmpdir(), 'banto-demo-'));
  await fakeRecords(longDir, lang, true);
  const long = createDashboard({ repos: ['/work/recipes'], run: fakeRun(lang, true), projectsDir: longDir, home: join(longDir, 'home'), saveDir: join(longDir, 'saved'), localMs: 500, githubMs: 800 }).server;
  const longUrl = `http://127.0.0.1:${await listen(long, port + 1)}/`;
  for (const scheme of ['light', 'dark']) {
    const context = await browser.newContext({
      locale: lang === 'ja' ? 'ja-JP' : 'en-US', colorScheme: scheme, viewport: { width: 1280, height: 920 },
      deviceScaleFactor: 1.3, reducedMotion: 'reduce',
    });
    // The close-ups are narrow, so they are taken at a higher density to stay sharp on a phone.
    const close = await browser.newContext({
      locale: lang === 'ja' ? 'ja-JP' : 'en-US', colorScheme: scheme, viewport: { width: 1280, height: 2000 },
      deviceScaleFactor: 1.6, reducedMotion: 'reduce',
    });
    await closeUps(await close.newPage(), url, `${lang}-${scheme}`, linkTo(url));
    await settingsPicture(await close.newPage(), linkTo(url), `${out}settings-${lang}-${scheme}.png`);
    await summary(close, longUrl, `${lang}-${scheme}`);
    await close.close();
    // Without this the notification button reads "blocked".
    await context.grantPermissions(['notifications'], { origin: new URL(url).origin });
    const page = await context.newPage();
    page.on('pageerror', (e) => console.error(e.message));
    await unlock(page, linkTo(url));
    await page.goto(url);
    await page.waitForSelector('#shareOpen:not([disabled])');
    await page.waitForFunction(() => document.querySelectorAll('#agents li').length >= 2);
    await page.screenshot({ path: `${out}dashboard-${lang}-${scheme}.png` });
    if (scheme === 'light') {
      await page.click('#shareOpen');
      await page.waitForSelector('#shareSave:not([disabled])');
      for (const id of ['#shareRepo', '#shareTitles', '#shareCost']) await page.check(id);
      await page.waitForSelector('#shareSave:not([disabled])');
      const data = await page.evaluate(() => document.getElementById('sharePicture').toDataURL());
      await writeFile(`${out}share-picture-${lang}.png`, Buffer.from(data.split(',')[1], 'base64'));
    }
    await context.close();
  }
  for (const s of [server, long]) {
    s.closeAllConnections();
    s.close();
  }
  for (const dir of [projectsDir, longDir]) await rm(dir, { recursive: true, force: true });
}
await browser.close();
