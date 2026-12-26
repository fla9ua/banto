// Retakes the README pictures from made-up data. Nothing here is a dependency of Banto:
// run it from any folder where @playwright/test and its Chromium are installed.
//   cd <that folder> && node <this repository>/docs/screenshots.mjs [--port 4790]
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDashboard, listen } from '../skills/banto/dashboard/server.mjs';

const { chromium } = createRequire(join(process.cwd(), 'package.json'))('@playwright/test');
const port = Number(process.argv[process.argv.indexOf('--port') + 1]) || 4790;
const out = fileURLToPath(new URL('./images/', import.meta.url));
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
  [5, 'claude-sonnet-5-6', 27, 9, true, 38, ['Open the pull request', 'プルリクエストを作成']],
  [6, 'claude-opus-5-6', 33, 0, false, 46, ['Test importing sample pages', '見本ページの取り込みを確認']],
  [7, 'claude-sonnet-5-6', 18, 1, false, 21, ['Check that quantities add up', '分量の合算を確認']],
];

function fakeRun(lang) {
  const k = lang === 'ja' ? 1 : 0;
  const issues = ISSUES.map(([number, en, ja, state, blocked, checked]) => ({
    number,
    title: [en, ja][k],
    url: link(number),
    state: state === 'done' ? 'CLOSED' : 'OPEN',
    stateReason: state === 'done' ? 'COMPLETED' : '',
    closedAt: state === 'done' ? iso(300 - number * 40) : null,
    labels: state === 'roadmap' ? [{ name: 'roadmap' }] : state === 'owner' ? [{ name: 'needs-owner' }] : [],
    body: Array.from({ length: 5 }, (_, i) => `- [${i < checked ? 'x' : ' '}] ${i}`).join('\n'),
    blockedBy: { nodes: blocked.map((n) => ({ number: n, state: 'OPEN' })), totalCount: blocked.length },
  }));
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
      if (a.includes('for-each-ref')) return ['main', ...Object.values(BRANCHES)].join('\n');
      if (a.includes(' log ')) return `${iso(3)}\nwip`;
      return ' M a\n';
    }
    if (a.startsWith('issue list')) return JSON.stringify(issues);
    if (a.startsWith('pr list')) return JSON.stringify([open, ...merged]);
    if (a.startsWith('api')) return '4000';
    return JSON.stringify({ nameWithOwner: 'example/recipes', url: 'https://github.com/example/recipes', visibility: 'PRIVATE' });
  };
}

// Writes subagent records in the shape the dashboard reads.
async function fakeRecords(dir, lang) {
  const subagents = join(dir, 'project', 'session', 'subagents');
  await mkdir(subagents, { recursive: true });
  for (const [issue, model, length, ago, ended, k, activity] of AGENTS) {
    const rows = [{ type: 'user', timestamp: iso(ago + length), message: { content: `${BRANCHES[issue]} in example/recipes` } }];
    for (let m = ago + length; m > ago; m -= 8) rows.push({ type: 'progress', timestamp: iso(m) });
    rows.push({
      type: 'assistant', timestamp: iso(ago),
      message: {
        id: `m${issue}`, model, stop_reason: ended ? 'end_turn' : 'tool_use',
        usage: { input_tokens: k * 90, output_tokens: k * 1000, cache_read_input_tokens: k * 52_000, cache_creation_input_tokens: k * 6000 },
        content: [{ type: 'tool_use', name: 'Bash', input: { description: activity[lang === 'ja' ? 1 : 0] } }],
      },
    });
    await writeFile(join(subagents, `agent-${issue}.jsonl`), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
  }
}

// The full browser, not the headless shell, which always reports notifications as blocked. BROWSER=chrome uses an installed Chrome.
const browser = await chromium.launch({ channel: process.env.BROWSER || 'chromium' });
for (const lang of ['en', 'ja']) {
  const projectsDir = await mkdtemp(join(tmpdir(), 'banto-demo-'));
  await fakeRecords(projectsDir, lang);
  const { server } = createDashboard({ repos: ['/work/recipes'], run: fakeRun(lang), projectsDir, localMs: 500, githubMs: 800 });
  const url = `http://127.0.0.1:${await listen(server, port)}/`;
  for (const scheme of ['light', 'dark']) {
    const context = await browser.newContext({
      locale: lang === 'ja' ? 'ja-JP' : 'en-US', colorScheme: scheme, viewport: { width: 1280, height: 920 },
      deviceScaleFactor: 1.3, reducedMotion: 'reduce',
    });
    // Without this the notification button reads "blocked".
    await context.grantPermissions(['notifications'], { origin: new URL(url).origin });
    const page = await context.newPage();
    page.on('pageerror', (e) => console.error(e.message));
    await page.goto(url);
    await page.waitForSelector('#shareOpen:not([disabled])');
    await page.waitForFunction(() => document.querySelectorAll('#agents li').length >= 2);
    await page.screenshot({ path: `${out}dashboard-${lang}-${scheme}.png` });
    if (scheme === 'light') {
      await page.setViewportSize({ width: 800, height: 1100 });
      await page.click('#shareOpen');
      await page.waitForSelector('#shareSave:not([disabled])');
      await page.locator('#share').screenshot({ path: `${out}share-dialog-${lang}.png` });
      for (const id of ['#shareRepo', '#shareTitles', '#shareCost']) await page.check(id);
      await page.waitForSelector('#shareSave:not([disabled])');
      const data = await page.evaluate(() => document.getElementById('sharePicture').toDataURL());
      await writeFile(`${out}share-picture-${lang}.png`, Buffer.from(data.split(',')[1], 'base64'));
    }
    await context.close();
  }
  server.closeAllConnections();
  server.close();
  await rm(projectsDir, { recursive: true, force: true });
}
await browser.close();
