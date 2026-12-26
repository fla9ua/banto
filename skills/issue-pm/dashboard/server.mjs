#!/usr/bin/env node
// issue-pm の進み具合を見るローカルダッシュボード。GitHubと手元のリポジトリは読むだけ。
// 使い方: node server.mjs [リポジトリのパス] [--port 4777] [--open]
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { open, readdir, readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const ACTIVE_MS = 10 * 60_000;
const RECENT_MS = 24 * 3600_000;
const HEAD_BYTES = 64 * 1024;
const TAIL_BYTES = 256 * 1024;
const ISSUE_BRANCH = /^issue-(\d+)(?:-|$)/;

// ---------- 判定(純粋関数) ----------

export const issueOfBranch = (branch) => Number(ISSUE_BRANCH.exec(branch ?? '')?.[1]) || null;

export function countChecks(body = '') {
  const marks = [...String(body).matchAll(/^\s*[-*+] \[([ xX])\]/gm)];
  return { done: marks.filter((m) => m[1] !== ' ').length, total: marks.length };
}

export function ciState(rollup) {
  if (!rollup?.length) return 'none';
  const results = rollup.map((c) =>
    c.__typename === 'StatusContext' ? c.state : c.status === 'COMPLETED' ? c.conclusion : 'PENDING');
  if (results.some((r) => ['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE'].includes(r))) return 'failure';
  if (results.some((r) => ['PENDING', 'EXPECTED'].includes(r))) return 'running';
  return 'success';
}

export function statusOf({ state, stateReason, needsOwner, hasOpenPr, hasWorktree, agentActive, blocked }) {
  if (state === 'CLOSED') return ['NOT_PLANNED', 'DUPLICATE'].includes(stateReason) ? 'dropped' : 'done';
  if (hasOpenPr) return 'review';
  if (hasWorktree || agentActive) return 'working';
  if (blocked) return 'waiting';
  return needsOwner ? 'owner' : 'ready';
}

export function parseWorktrees(porcelain) {
  return porcelain.split('\n\n').flatMap((block) => {
    const path = /^worktree (.+)$/m.exec(block)?.[1];
    if (!path) return [];
    return [{ path, branch: /^branch refs\/heads\/(.+)$/m.exec(block)?.[1] ?? null, prunable: /^prunable/m.test(block) }];
  });
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// 依頼文がこのリポジトリのどのIssueのものかを返す。作業ツリーのパスがあればそれで決める。
// ブランチ名だけのとき(片付け済みの作業ツリーなど)は、別のリポジトリの同じ名前と
// 区別するため、このリポジトリを指す文字列(evidence)が依頼文か作業の記録に必要。
export function matchIssue(prompt, { worktrees = [], branches = [], evidence = [] }, record = '') {
  const first = (words, lead) => {
    let best = null;
    let at = Infinity;
    for (const [word, issue] of words) {
      const i = new RegExp(`${lead}${escapeRe(word)}(?![\\w-])`).exec(prompt)?.index ?? Infinity;
      if (i < at) [best, at] = [issue, i];
    }
    return best;
  };
  const paths = worktrees.filter((w) => issueOfBranch(w.branch)).flatMap((w) =>
    [w.path, w.path.replace(/^\/private\//, '/')].map((p) => [p, issueOfBranch(w.branch)]));
  const byPath = first(paths, '');
  if (byPath) return byPath;
  const byName = first(branches.filter(issueOfBranch).map((b) => [b, issueOfBranch(b)]), '(?<![\\w-])');
  const text = `${prompt}\n${record}`;
  const found = (e) => (e.endsWith('/') ? text.includes(e) : new RegExp(`${escapeRe(e)}(?![\\w-])`).test(text));
  return byName && evidence.some(found) ? byName : null;
}

export function buildState({ issues = [], prs = [], worktrees = [], agents = [], now = Date.now() }) {
  const isRoadmap = (i) => i.labels?.some((l) => l.name === 'roadmap');
  const roadmap = issues.find((i) => isRoadmap(i) && i.state === 'OPEN') ?? issues.find(isRoadmap);
  const stateById = new Map(issues.map((i) => [i.number, i.state]));
  const agentList = agents.map((a) => ({ ...a, active: !a.ended && now - a.lastAt < ACTIVE_MS }))
    .sort((a, b) => b.lastAt - a.lastAt);

  const items = issues.filter((i) => !isRoadmap(i)).map((i) => {
    const linked = prs.filter((p) => p.state === 'OPEN' && (issueOfBranch(p.headRefName) === i.number ||
      p.closingIssuesReferences?.some((r) => r.number === i.number)));
    const pr = linked[0];
    const worktree = worktrees.find((w) => issueOfBranch(w.branch) === i.number) ?? null;
    const mine = agentList.filter((a) => a.issue === i.number);
    const blockers = i.blockedBy?.nodes ?? [];
    const waitingOn = blockers.filter((b) => (stateById.get(b.number) ?? b.state) !== 'CLOSED').map((b) => b.number);
    const unlisted = Math.max(0, (i.blockedBy?.totalCount ?? 0) - blockers.length);
    const labels = (i.labels ?? []).map((l) => l.name);
    return {
      n: i.number,
      title: i.title,
      url: i.url,
      labels,
      checks: countChecks(i.body),
      blockedBy: blockers.map((b) => b.number),
      waitingOn: i.state === 'OPEN' ? waitingOn : [],
      unlisted,
      status: statusOf({
        state: i.state,
        stateReason: i.stateReason,
        needsOwner: labels.includes('needs-owner'),
        hasOpenPr: !!pr,
        hasWorktree: !!worktree,
        agentActive: mine.some((a) => a.active),
        blocked: waitingOn.length + unlisted > 0,
      }),
      pr: pr ? { n: pr.number, title: pr.title, url: pr.url, draft: !!pr.isDraft, ci: ciState(pr.statusCheckRollup) } : null,
      worktree,
      agents: mine.map(({ model, lastAt, activity, active }) => ({ model, lastAt, activity, active })),
    };
  });

  const counted = items.filter((i) => i.status !== 'dropped');
  const activity = [
    ...prs.filter((p) => p.mergedAt).map((p) => ({ kind: 'merged', n: p.number, title: p.title, url: p.url, at: p.mergedAt })),
    ...prs.filter((p) => p.state === 'OPEN' && p.createdAt).map((p) => ({ kind: 'opened', n: p.number, title: p.title, url: p.url, at: p.createdAt })),
    ...issues.filter((i) => i.state === 'CLOSED' && i.closedAt && !['NOT_PLANNED', 'DUPLICATE'].includes(i.stateReason))
      .map((i) => ({ kind: 'done', n: i.number, title: i.title, url: i.url, at: i.closedAt })),
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 10);

  return {
    roadmap: roadmap ? { n: roadmap.number, title: roadmap.title, url: roadmap.url } : null,
    progress: { done: counted.filter((i) => i.status === 'done').length, total: counted.length },
    issues: items,
    agents: agentList.filter((a) => a.active).map(({ id, issue, model, lastAt, activity }) => ({ id, issue, model, lastAt, activity })),
    activity,
  };
}

// ---------- 担当の記録(非公式の形式。読めないものは黙って省く) ----------

const jsonLines = (text) => text.split('\n').flatMap((line) => {
  try { return line ? [JSON.parse(line)] : []; } catch { return []; }
});

// 作業の記録のうち、担当自身の発言とツールの結果(照合にだけ使い、外には出さない)
const recordOf = (tail) => JSON.stringify(jsonLines(tail)
  .filter((row) => row?.type === 'assistant' || (row?.type === 'user' && Array.isArray(row.message?.content)))
  .map((row) => row.message?.content));

// 先頭部分から依頼文(最初の user の文章)を取り出す。サーバー内の照合にだけ使う。
export function promptOf(head) {
  for (const row of jsonLines(head)) {
    if (row?.type !== 'user') continue;
    const c = row.message?.content;
    const text = typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b) => b?.type === 'text').map((b) => b.text).join('\n') : '';
    if (text) return text;
  }
  return null;
}

const clip = (s, max = 100) => {
  const line = String(s).split('\n')[0].trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

// 画面に出してよいのは、ツール呼び出しの説明(Bash)か、ツール名とファイル名だけ。
export function describeTool({ name, input } = {}) {
  if (typeof name !== 'string') return null;
  if (name === 'Bash') return typeof input?.description === 'string' && input.description ? clip(input.description) : 'Bash';
  const file = input?.file_path ?? input?.notebook_path;
  return clip(typeof file === 'string' ? `${name} ${basename(file)}` : name);
}

export function summarizeTail(tail) {
  const out = { model: null, activity: null };
  for (const row of jsonLines(tail).reverse()) {
    const m = row?.type === 'assistant' ? row.message : null;
    if (!m) continue;
    if (!out.model && typeof m.model === 'string' && !m.model.startsWith('<')) out.model = clip(m.model, 40);
    const call = Array.isArray(m.content) ? m.content.findLast((b) => b?.type === 'tool_use') : null;
    if (call) out.activity = describeTool(call);
    if (out.model && out.activity) break;
  }
  return out;
}

async function readRange(path, start, length) {
  const file = await open(path, 'r');
  try {
    const buf = Buffer.alloc(length);
    const { bytesRead } = await file.read(buf, 0, length, start);
    return buf.toString('utf8', 0, bytesRead);
  } finally {
    await file.close();
  }
}

const dirs = async (path) => (await readdir(path, { withFileTypes: true }).catch(() => []))
  .filter((e) => e.isDirectory()).map((e) => join(path, e.name));

export function createAgentReader(projectsDir) {
  const cache = new Map();
  return async function readAgents(context, now = Date.now()) {
    const found = [];
    const seen = new Set();
    for (const project of await dirs(projectsDir)) {
      for (const session of await dirs(project)) {
        const dir = join(session, 'subagents');
        for (const name of await readdir(dir).catch(() => [])) {
          if (!/^agent-.+\.jsonl$/.test(name)) continue;
          const path = join(dir, name);
          try {
            const info = await stat(path);
            if (now - info.mtimeMs > RECENT_MS) continue;
            seen.add(path);
            const entry = cache.get(path) ?? {};
            cache.set(path, entry);
            entry.prompt ??= promptOf(await readRange(path, 0, Math.min(info.size, HEAD_BYTES)));
            if (!entry.prompt) continue;
            if (entry.size !== info.size) {
              const text = await readRange(path, Math.max(0, info.size - TAIL_BYTES), Math.min(info.size, TAIL_BYTES));
              const tail = summarizeTail(text);
              entry.record = recordOf(text);
              entry.model = tail.model ?? entry.model;
              entry.activity = tail.activity ?? entry.activity;
              entry.size = info.size;
            }
            const issue = matchIssue(entry.prompt, context, entry.record);
            if (!issue) continue;
            // 終了の印があり、その後に書き足されていなければ終わっている
            const metaPath = path.replace(/\.jsonl$/, '.meta.json');
            const meta = await readFile(metaPath, 'utf8').then(JSON.parse).catch(() => null);
            const ended = !!meta?.finished && info.mtimeMs <= (await stat(metaPath)).mtimeMs + 5000;
            found.push({ id: name.slice(0, -6), issue, model: entry.model ?? meta?.model ?? null, activity: entry.activity ?? null, lastAt: Math.round(info.mtimeMs), ended });
          } catch {
            // 形が違う、途中で消えた、など
          }
        }
      }
    }
    for (const path of cache.keys()) if (!seen.has(path)) cache.delete(path);
    return found;
  };
}

// ---------- 収集 ----------

const exec = (cmd, args, cwd) => new Promise((ok, fail) => {
  execFile(cmd, args, {
    cwd, timeout: 30_000, maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' },
  }, (err, stdout, stderr) => {
    if (err) fail(new Error(clip(stderr || err.message, 200)));
    else ok(stdout);
  });
});

const ISSUE_FIELDS = 'number,title,state,stateReason,labels,blockedBy,body,closedAt,updatedAt,url';
const PR_FIELDS = 'number,title,state,headRefName,isDraft,statusCheckRollup,mergedAt,createdAt,closingIssuesReferences,updatedAt,url';

export function createCollector({ repo, run = exec, projectsDir = join(homedir(), '.claude', 'projects') }) {
  const readAgents = createAgentReader(projectsDir);
  const github = { issues: [], prs: [], at: null, error: null, name: null, remaining: null };
  let local = { worktrees: [], agents: [], error: null };
  let localBranches = [];
  const parents = new Set();

  async function refreshGithub() {
    try {
      github.name ??= await run('gh', ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner'], repo)
        .then((s) => s.trim() || null).catch(() => null);
      // rate_limit の問い合わせは残量を消費しない
      github.remaining = await run('gh', ['api', 'rate_limit', '--jq', '.resources.graphql.remaining'], repo)
        .then((s) => (s.trim() ? Number(s) : null)).catch(() => null);
      if (github.remaining === 0) throw new Error('GraphQLの残量がありません');
      const issues = JSON.parse(await run('gh', ['issue', 'list', '--state', 'all', '--limit', '200', '--json', ISSUE_FIELDS], repo));
      const prs = JSON.parse(await run('gh', ['pr', 'list', '--state', 'all', '--limit', '50', '--json', PR_FIELDS], repo));
      Object.assign(github, { issues, prs, at: Date.now(), error: null });
    } catch (e) {
      github.error = e.message;
    }
  }

  async function refreshWorktree(w) {
    const git = (...args) => run('git', ['--no-optional-locks', '-C', w.path, ...args], repo);
    const [log, status] = await Promise.all([git('log', '-1', '--format=%cI%n%s'), git('status', '--porcelain')]);
    const [at, subject = ''] = log.split('\n');
    return { path: w.path, branch: w.branch, at, subject, dirty: status.split('\n').filter(Boolean).length };
  }

  async function refreshLocal() {
    try {
      const all = parseWorktrees(await run('git', ['worktree', 'list', '--porcelain'], repo)).filter((w) => !w.prunable);
      const worktrees = (await Promise.all(all.filter((w) => issueOfBranch(w.branch))
        .map((w) => refreshWorktree(w).catch(() => null)))).filter(Boolean);
      localBranches = (await run('git', ['for-each-ref', '--format=%(refname:short)', 'refs/heads'], repo)).split('\n');
      // このリポジトリを指す文字列。作業ツリーを置くフォルダは、片付けた後も覚えておく
      for (const w of all) {
        const parent = dirname(w.path);
        if (issueOfBranch(w.branch) && !`${repo}/`.startsWith(`${parent}/`)) parents.add(`${parent.replace(/^\/private\//, '/')}/`);
      }
      const evidence = [repo, repo.replace(homedir(), '~'), github.name].filter(Boolean);
      const branches = [...localBranches, ...all.map((w) => w.branch), ...github.prs.map((p) => p.headRefName)].filter(Boolean);
      const agents = await readAgents({ worktrees: all, branches: [...new Set(branches)], evidence: [...evidence, ...parents] }).catch(() => []);
      local = { worktrees, agents, error: null };
    } catch (e) {
      local = { ...local, error: e.message };
    }
  }

  const snapshot = () => ({
    repo: github.name ?? basename(repo),
    loaded: github.at !== null,
    githubError: github.error,
    localError: local.error,
    ...buildState({ issues: github.issues, prs: github.prs, worktrees: local.worktrees, agents: local.agents }),
  });

  const githubDelay = () => (github.remaining !== null && github.remaining < 500 ? 120_000 : 15_000);

  return { refreshGithub, refreshLocal, snapshot, githubDelay, githubAt: () => github.at };
}

// ---------- 配信 ----------

// 画面がある間だけ、前の回が終わってから次を予約する(重ならない)
function poller(task, delay, wanted) {
  let timer = null;
  let running = false;
  let lastRun = 0;
  async function tick() {
    timer = null;
    running = true;
    lastRun = Date.now();
    try { await task(); } finally { running = false; }
    if (wanted()) timer = setTimeout(tick, delay());
  }
  return {
    start() {
      if (!running && !timer) timer = setTimeout(tick, Math.max(0, lastRun + delay() - Date.now()));
    },
    stop() {
      clearTimeout(timer);
      timer = null;
    },
  };
}

function contentSecurityPolicy(html) {
  const hash = (tag) => [...html.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g'))]
    .map((m) => `'sha256-${createHash('sha256').update(m[1]).digest('base64')}'`).join(' ');
  return `default-src 'none'; script-src ${hash('script')}; style-src ${hash('style')}; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
}

export function createDashboard(options) {
  const collector = createCollector(options);
  const clients = new Set();
  let last = null;

  const send = (res, event, data) => res.write(`event: ${event}\ndata: ${data}\n\n`);
  function publish() {
    const json = JSON.stringify(collector.snapshot());
    if (json === last) return;
    last = json;
    const data = JSON.stringify({ ...JSON.parse(json), githubAt: collector.githubAt(), updatedAt: Date.now() });
    for (const res of clients) send(res, 'state', data);
  }
  const wanted = () => clients.size > 0;
  const localPoll = poller(async () => { await collector.refreshLocal(); publish(); }, () => options.localMs ?? 3000, wanted);
  const githubPoll = poller(async () => {
    await collector.refreshGithub();
    publish();
    for (const res of clients) send(res, 'tick', JSON.stringify({ githubAt: collector.githubAt() }));
  }, () => options.githubMs ?? collector.githubDelay(), wanted);

  const server = createServer(async (req, res) => {
    const headers = {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Resource-Policy': 'same-origin',
    };
    const reply = (code, type, body, extra) => res.writeHead(code, { ...headers, 'Content-Type': `${type}; charset=utf-8`, ...extra }).end(body);
    if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(req.headers.host ?? '')) return reply(403, 'text/plain', 'forbidden host');
    if (req.method !== 'GET') return reply(405, 'text/plain', 'method not allowed', { Allow: 'GET' });
    const path = req.url.split('?')[0];
    if (path === '/') {
      const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');
      return reply(200, 'text/html', html, { 'Content-Security-Policy': contentSecurityPolicy(html) });
    }
    if (path !== '/events') return reply(404, 'text/plain', 'not found');

    res.writeHead(200, { ...headers, 'Content-Type': 'text/event-stream; charset=utf-8' });
    res.write('retry: 2000\n\n');
    if (last) send(res, 'state', JSON.stringify({ ...JSON.parse(last), githubAt: collector.githubAt(), updatedAt: Date.now() }));
    clients.add(res);
    localPoll.start();
    githubPoll.start();
    res.on('close', () => {
      clients.delete(res);
      if (!wanted()) {
        localPoll.stop();
        githubPoll.stop();
      }
    });
  });

  return { server, clients };
}

export function listen(server, port) {
  return new Promise((ok, fail) => {
    const attempt = (p) => {
      const onError = (e) => (e.code === 'EADDRINUSE' && p < 65535 && p < port + 50 ? attempt(p + 1) : fail(e));
      server.once('error', onError);
      server.listen(p, '127.0.0.1', () => {
        server.off('error', onError);
        ok(server.address().port);
      });
    };
    attempt(port);
  });
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { port: { type: 'string', default: '4777' }, open: { type: 'boolean', default: false } },
  });
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('--port は 0 から 65535 の数で指定してください');
  const target = resolve(positionals[0] ?? '.');
  const repo = (await exec('git', ['rev-parse', '--show-toplevel'], target)
    .catch(() => { throw new Error(`Gitのリポジトリではありません: ${target}`); })).trim();
  const actual = await listen(createDashboard({ repo }).server, port);
  const url = `http://127.0.0.1:${actual}/`;
  console.log(`issue-pm ダッシュボード: ${url}\n対象: ${repo}\n終了は Ctrl+C`);
  if (values.open) execFile(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], () => {});
}

if (import.meta.main) {
  main().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
