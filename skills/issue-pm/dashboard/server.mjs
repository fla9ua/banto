#!/usr/bin/env node
// issue-pm の進み具合を見るローカルダッシュボード。GitHubと手元のリポジトリは読むだけ。
// 使い方: node server.mjs [リポジトリのパス...] [--port 4777] [--open]
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { open, readdir, readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const ACTIVE_MS = 10 * 60_000; // これ以上記録が増えない担当は「動きがない」
const RECENT_MS = 24 * 3600_000; // 動きがない担当を知らせるのはここまで
const IDLE_MS = 10 * 60_000; // これ以上の空白は所要時間に数えない
const HEAD_BYTES = 64 * 1024;
const CHUNK_BYTES = 1024 * 1024;
const LINE_LIMIT = 32 * 1024 * 1024;
const RECORD_CHARS = 256 * 1024;
const HISTORY_PER_AGENT = 200;
const HISTORY_SHOWN = 100;
const ISSUE_BRANCH = /^issue-(\d+)(?:-|$)/;

// ---------- 判定(純粋関数) ----------

export const issueOfBranch = (branch) => Number(ISSUE_BRANCH.exec(branch ?? '')?.[1]) || null;

// GitHubが本文のチェックリストとして描くものだけを数える(コードブロックとHTMLコメントは除く)
export function countChecks(body = '') {
  let done = 0;
  let total = 0;
  let fence = null;
  let inList = false;
  for (const line of String(body ?? '').replace(/<!--[\s\S]*?(-->|$)/g, '').split(/\r?\n/)) {
    const mark = /^\s*(?:(?:[-*+]|\d+[.)])\s+)?(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (mark && mark[1].startsWith(fence) && !mark[2].trim()) fence = null;
      continue;
    }
    if (mark) {
      fence = mark[1];
      continue;
    }
    if (!line.trim()) continue;
    const indent = /^[ \t]*/.exec(line)[0].replace(/\t/g, '    ').length;
    // 箇条書きの続きではない4字下げは、字下げのコードブロック
    if (indent >= 4 && !inList) continue;
    const item = /^\s*(?:[-*+]|\d+[.)])\s+(\[[ xX]\](?=\s|$))?/.exec(line);
    if (item) inList = true;
    else if (indent === 0) inList = false;
    if (item?.[1]) {
      total++;
      if (item[1] !== '[ ]') done++;
    }
  }
  return { done, total };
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

// 重なりを1回にまとめた合計時間
export function totalSpan(spans) {
  let sum = 0;
  let end = -Infinity;
  for (const [from, to] of [...spans].sort((a, b) => a[0] - b[0])) {
    if (to > end) sum += to - Math.max(from, end);
    end = Math.max(end, to);
  }
  return sum;
}

// 担当たちの所要時間とモデル別のトークン数。同じ応答(id)は1回だけ数える。
export function usageOf(agents) {
  const seen = new Map();
  for (const a of agents) for (const [id, row] of a.usage ?? []) seen.set(id, row);
  const spans = agents.flatMap((a) => a.spans ?? []);
  if (!seen.size && !spans.length) return null;
  const models = new Map();
  for (const { model, input, output, cacheRead, cacheWrite } of seen.values()) {
    const sum = models.get(model) ?? { model, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    sum.input += input;
    sum.output += output;
    sum.cacheRead += cacheRead;
    sum.cacheWrite += cacheWrite;
    models.set(model, sum);
  }
  return { activeMs: totalSpan(spans), models: [...models.values()].sort((a, b) => a.model.localeCompare(b.model)) };
}

const names = (list) => {
  const n = list.map((i) => `#${i.n}`);
  if (n.length > 4) return `${n.slice(0, 3).join('、')}ほか${n.length - 3}件`;
  return n.length > 1 ? `${n.slice(0, -1).join('、')}と${n.at(-1)}` : n[0];
};

// 「次に起きること」。いま動いているものと依存関係だけから決める(時刻の予想はしない)。
export function nextSteps(items) {
  const known = items.filter((i) => i.status !== 'dropped');
  if (!known.length) return [];
  const open = known.filter((i) => i.status !== 'done');
  if (!open.length) return ['すべてのIssueが完了しています。'];
  const of = (status) => open.filter((i) => i.status === status);
  const running = [...of('working'), ...of('review')];
  const owner = of('owner');
  const waiting = of('waiting').filter((i) => i.waitingOn.length && !i.unlisted);
  const lines = [];
  const spoken = new Set();

  const failed = running.filter((i) => i.pr?.ci === 'failure');
  if (failed.length) lines.push(`${names(failed)}のCIが失敗しています。直して通ると、レビューに進めます。`);
  if (owner.length) {
    const unlocked = waiting.filter((w) => w.waitingOn.every((n) => owner.some((o) => o.n === n)));
    lines.push(`${names(owner)}は、あなたの判断待ちです。${unlocked.length ? `片付くと、${names(unlocked)}を始められます。` : ''}`);
  }

  // 待っている相手がすべて動いているもの。同じ相手を待つものはまとめる
  const groups = new Map();
  for (const w of waiting) {
    const on = w.waitingOn.map((n) => running.find((r) => r.n === n));
    if (on.some((r) => !r)) continue;
    const key = [...w.waitingOn].sort((a, b) => a - b).join();
    const group = groups.get(key) ?? { on: [...on].sort((a, b) => a.n - b.n), next: [] };
    group.next.push(w);
    groups.set(key, group);
  }
  for (const { on, next } of [...groups.values()].sort((a, b) => b.next.length - a.next.length || a.on.length - b.on.length).slice(0, 2)) {
    on.forEach((i) => spoken.add(i.n));
    lines.push(`${names(on)}が終わると、${names(next)}を始められます。`);
  }

  const checking = running.filter((i) => i.pr?.ci === 'running' && !spoken.has(i.n));
  if (checking.length) lines.push(`${names(checking)}は、CIが通るとレビューに進めます。`);
  const reviewing = of('review').filter((i) => !['running', 'failure'].includes(i.pr?.ci) && !spoken.has(i.n));
  if (reviewing.length) lines.push(`${names(reviewing)}は、レビューが通ればマージできます。`);
  const ready = of('ready');
  if (ready.length) lines.push(`${names(ready)}は、すぐに着手できます。`);
  if (!lines.length) lines.push(running.length ? `${names(running)}の作業が進んでいます。` : 'いま着手できるIssueはありません。');
  return lines.slice(0, 3);
}

export function buildState({ issues = [], prs = [], worktrees = [], agents = [], now = Date.now() }) {
  const isRoadmap = (i) => i.labels?.some((l) => l.name === 'roadmap');
  const roadmap = issues.find((i) => isRoadmap(i) && i.state === 'OPEN') ?? issues.find(isRoadmap);
  const stateById = new Map(issues.map((i) => [i.number, i.state]));
  const agentList = agents.map((a) => {
    const quiet = now - a.lastAt;
    const active = !a.ended && quiet < ACTIVE_MS;
    // 同じIssueで後から別の担当が始まっていれば、引き継がれたとみなして知らせない
    const replaced = agents.some((b) => b !== a && b.issue === a.issue && (b.spans?.[0]?.[0] ?? 0) > a.lastAt);
    const stalled = !a.ended && !active && quiet < RECENT_MS && !replaced && stateById.get(a.issue) === 'OPEN';
    return { ...a, active, stalled };
  }).sort((a, b) => b.lastAt - a.lastAt);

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
        agentActive: mine.some((a) => a.active || a.stalled),
        blocked: waitingOn.length + unlisted > 0,
      }),
      pr: pr ? { n: pr.number, title: pr.title, url: pr.url, draft: !!pr.isDraft, ci: ciState(pr.statusCheckRollup), head: pr.headRefOid ?? '' } : null,
      worktree,
      stalled: mine.some((a) => a.stalled),
      agents: mine.map(({ model, lastAt, activity, active, stalled }) => ({ model, lastAt, activity, active, stalled })),
      usage: usageOf(mine),
    };
  });

  const shown = agentList.filter((a) => a.active || a.stalled);
  const alerts = [
    ...items.filter((i) => i.status === 'owner').map((i) => ({ key: `owner:${i.n}`, kind: 'owner', n: i.n, text: `#${i.n} ${i.title}` })),
    ...items.filter((i) => i.pr?.ci === 'failure').map((i) => ({ key: `ci:${i.pr.n}:${i.pr.head}`, kind: 'ci', n: i.n, text: `#${i.n} のPR #${i.pr.n} でCIが失敗しました` })),
    ...shown.filter((a) => a.stalled).map((a) => ({ key: `stall:${a.id}`, kind: 'stall', n: a.issue, text: `#${a.issue} の担当の記録が10分以上増えていません。長いコマンドの実行中かもしれません` })),
  ];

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
    agents: shown.map(({ id, issue, model, lastAt, activity, stalled }) => ({ id, issue, model, lastAt, activity, stalled })),
    next: nextSteps(items),
    alerts,
    totals: usageOf(agentList.filter((a) => items.some((i) => i.n === a.issue))),
    activity,
  };
}

// ---------- 担当の記録(非公式の形式。読めないものは黙って省く) ----------

const jsonLines = (text) => text.split('\n').flatMap((line) => {
  try { return line ? [JSON.parse(line)] : []; } catch { return []; }
});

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

// 担当1人分の記録を、増えた分だけ積み上げる
export const newRecord = () => ({
  model: null, activity: null, history: [], usage: new Map(), spans: [], record: [], recordChars: 0, ended: false, handback: false,
});

const count = (v) => (Number.isFinite(v) && v > 0 ? v : 0);

export function addRow(acc, row) {
  if (!row || typeof row !== 'object') return acc;
  const at = Date.parse(row.timestamp);
  if (Number.isFinite(at)) {
    const span = acc.spans.at(-1);
    if (span && at - span[1] <= IDLE_MS) span[1] = Math.max(span[1], at);
    else acc.spans.push([at, at]);
  }
  const m = row.message;
  if (!m || (row.type !== 'assistant' && row.type !== 'user')) return acc;
  const blocks = Array.isArray(m.content) ? m.content : [];

  // 照合にだけ使う、担当自身の発言とツールの結果(外には出さない)
  if (blocks.length) {
    const text = JSON.stringify(blocks).slice(-RECORD_CHARS);
    acc.record.push(text);
    acc.recordChars += text.length;
    while (acc.recordChars > RECORD_CHARS && acc.record.length > 1) acc.recordChars -= acc.record.shift().length;
  }

  if (row.type === 'user') {
    const text = typeof m.content === 'string' ? m.content : blocks.find((b) => b?.type === 'text')?.text;
    // 報告を返した後の結果や、中断の印なら終わり。新しい指示が来たら再開
    acc.ended = acc.handback || String(text ?? '').startsWith('[Request interrupted');
    acc.handback = false;
    return acc;
  }

  const model = typeof m.model === 'string' && !m.model.startsWith('<') ? clip(m.model, 40) : null;
  acc.model = model ?? acc.model;
  acc.ended = m.stop_reason === 'end_turn' || m.stop_reason === 'stop_sequence';
  for (const call of blocks) {
    if (call?.type !== 'tool_use') continue;
    const text = describeTool(call);
    if (!text) continue;
    acc.activity = text;
    if (call.name === 'SubagentHandback') acc.handback = true;
    if (Number.isFinite(at)) acc.history.push({ at, text });
  }
  if (acc.history.length > HISTORY_PER_AGENT) acc.history.splice(0, acc.history.length - HISTORY_PER_AGENT);
  const u = m.usage;
  if (model && u && typeof m.id === 'string') {
    // 同じ応答が複数の行に分かれるので、idごとに大きい方を残す
    const old = acc.usage.get(m.id);
    acc.usage.set(m.id, {
      model,
      input: Math.max(old?.input ?? 0, count(u.input_tokens)),
      output: Math.max(old?.output ?? 0, count(u.output_tokens)),
      cacheRead: Math.max(old?.cacheRead ?? 0, count(u.cache_read_input_tokens)),
      cacheWrite: Math.max(old?.cacheWrite ?? 0, count(u.cache_creation_input_tokens)),
    });
  }
  return acc;
}

export function summarizeTail(tail) {
  const { model, activity } = jsonLines(tail).reduce(addRow, newRecord());
  return { model, activity };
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

// offset から size までを読み、行がそろった分だけ積む。書きかけの行は次に回す。
async function readMore(path, entry, size) {
  const file = await open(path, 'r');
  try {
    while (entry.offset < size) {
      const buf = Buffer.alloc(Math.min(CHUNK_BYTES, size - entry.offset));
      const { bytesRead } = await file.read(buf, 0, buf.length, entry.offset);
      if (!bytesRead) break;
      entry.offset += bytesRead;
      const data = Buffer.concat([entry.rest, buf.subarray(0, bytesRead)]);
      const cut = data.lastIndexOf(10);
      for (const row of jsonLines(data.toString('utf8', 0, cut + 1))) {
        try { addRow(entry.acc, row); } catch { /* 形が違う行 */ }
      }
      entry.rest = data.length - cut - 1 > LINE_LIMIT ? Buffer.alloc(0) : Buffer.from(data.subarray(cut + 1));
    }
  } finally {
    await file.close();
  }
}

const dirs = async (path) => (await readdir(path, { withFileTypes: true }).catch(() => []))
  .filter((e) => e.isDirectory()).map((e) => join(path, e.name));

export function createAgentReader(projectsDir) {
  const cache = new Map();

  async function scan(context) {
    const found = [];
    const seen = new Set();
    const paths = (context.worktrees ?? []).filter((w) => issueOfBranch(w.branch)).map((w) => w.path.replace(/^\/private\//, '/'));
    for (const project of await dirs(projectsDir)) {
      for (const session of await dirs(project)) {
        const dir = join(session, 'subagents');
        for (const name of await readdir(dir).catch(() => [])) {
          if (!/^agent-.+\.jsonl$/.test(name)) continue;
          const path = join(dir, name);
          try {
            const info = await stat(path);
            seen.add(path);
            let entry = cache.get(path);
            if (!entry || info.size < entry.offset) {
              entry = { prompt: null, offset: 0, rest: Buffer.alloc(0), acc: newRecord() };
              cache.set(path, entry);
            }
            entry.prompt ??= promptOf(await readRange(path, 0, Math.min(info.size, HEAD_BYTES)));
            if (!entry.prompt) continue;
            // このリポジトリのIssueになりえない記録は、中身を読まない
            const known = context.matched?.get(path);
            if (!known && !/(?<![\w-])issue-\d+/.test(entry.prompt) && !paths.some((p) => entry.prompt.includes(p))) continue;
            if (entry.offset < info.size) await readMore(path, entry, info.size);
            const { acc } = entry;
            const issue = matchIssue(entry.prompt, context, acc.record.join('\n')) ?? known;
            if (!issue) continue;
            context.matched?.set(path, issue);
            // 終了の印があり、その後に書き足されていなければ終わっている
            const metaPath = path.replace(/\.jsonl$/, '.meta.json');
            const meta = await readFile(metaPath, 'utf8').then(JSON.parse).catch(() => null);
            const finished = !!meta?.finished && info.mtimeMs <= (await stat(metaPath)).mtimeMs + 5000;
            found.push({
              id: name.slice(0, -6), issue, model: acc.model ?? meta?.model ?? null, activity: acc.activity,
              lastAt: Math.round(info.mtimeMs), ended: finished || acc.ended,
              spans: acc.spans, usage: acc.usage, history: acc.history,
            });
          } catch {
            // 形が違う、途中で消えた、など
          }
        }
      }
    }
    for (const path of cache.keys()) if (!seen.has(path)) cache.delete(path);
    return found;
  }

  // 同じ記録を同時に読み進めないように、順番に処理する
  let queue = Promise.resolve();
  return (context) => {
    const result = queue.then(() => scan(context));
    queue = result.catch(() => {});
    return result;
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
const PR_FIELDS = 'number,title,state,headRefName,headRefOid,isDraft,statusCheckRollup,mergedAt,createdAt,closingIssuesReferences,updatedAt,url';

const PROJECTS = join(homedir(), '.claude', 'projects');

export function createCollector({ repo, run = exec, projectsDir = PROJECTS, readAgents = createAgentReader(projectsDir) }) {
  const matched = new Map();
  let ready = false;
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
    const withGithub = github.at !== null;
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
      const agents = await readAgents({ worktrees: all, branches: [...new Set(branches)], evidence: [...evidence, ...parents], matched }).catch(() => []);
      local = { worktrees, agents, error: null };
    } catch (e) {
      local = { ...local, error: e.message };
    }
    // GitHubの情報がそろった後の手元の確認まで済んだら、通知の起点にできる
    ready ||= withGithub;
  }

  const name = () => github.name ?? basename(repo);

  // 担当の作業履歴。時刻と、ツール呼び出しの説明だけ
  function history(n) {
    const all = local.agents.filter((a) => a.issue === n)
      .flatMap((a) => (a.history ?? []).map(({ at, text }) => ({ at, text, model: a.model })))
      .sort((a, b) => b.at - a.at);
    return { total: all.length, entries: all.slice(0, HISTORY_SHOWN) };
  }

  const snapshot = () => ({
    repo: name(),
    ready,
    loaded: github.at !== null,
    githubError: github.error,
    localError: local.error,
    ...buildState({ issues: github.issues, prs: github.prs, worktrees: local.worktrees, agents: local.agents }),
  });

  const githubDelay = () => (github.remaining !== null && github.remaining < 500 ? 120_000 : 15_000);

  return { refreshGithub, refreshLocal, snapshot, history, name, githubDelay, githubAt: () => github.at };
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

// repos は起動時に渡したものだけ。画面からは番号でしか選べない。
export function createDashboard({ repo, repos = [repo], ...options }) {
  const readAgents = createAgentReader(options.projectsDir ?? PROJECTS);
  const clients = new Set();
  const send = (res, event, data) => res.write(`event: ${event}\ndata: ${data}\n\n`);

  const targets = repos.map((path, id) => {
    const collector = createCollector({ ...options, repo: path, readAgents });
    const viewers = new Set();
    let last = null;
    const list = () => targets.map((t) => t.collector.name());
    const message = (json) => JSON.stringify({ ...JSON.parse(json), repos: list(), repoId: id, githubAt: collector.githubAt(), updatedAt: Date.now() });
    function publish() {
      const json = JSON.stringify(collector.snapshot());
      if (json === last) return;
      last = json;
      const data = message(json);
      for (const res of viewers) send(res, 'state', data);
    }
    // 画面で選ばれているリポジトリだけを確認する
    const wanted = () => viewers.size > 0;
    const localPoll = poller(async () => { await collector.refreshLocal(); publish(); }, () => options.localMs ?? 3000, wanted);
    const githubPoll = poller(async () => {
      await collector.refreshGithub();
      publish();
      for (const res of viewers) send(res, 'tick', JSON.stringify({ githubAt: collector.githubAt() }));
    }, () => options.githubMs ?? collector.githubDelay(), wanted);

    function watch(res) {
      if (last) send(res, 'state', message(last));
      viewers.add(res);
      clients.add(res);
      localPoll.start();
      githubPoll.start();
      res.on('close', () => {
        viewers.delete(res);
        clients.delete(res);
        if (!wanted()) {
          localPoll.stop();
          githubPoll.stop();
        }
      });
    }
    return { collector, watch };
  });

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
    const [path, query] = req.url.split('?');
    if (path === '/') {
      const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');
      return reply(200, 'text/html', html, { 'Content-Security-Policy': contentSecurityPolicy(html) });
    }
    if (path !== '/events' && path !== '/history') return reply(404, 'text/plain', 'not found');
    const params = new URLSearchParams(query);
    const id = params.get('repo') ?? '0';
    const target = /^\d+$/.test(id) ? targets[Number(id)] : undefined;
    if (!target) return reply(404, 'text/plain', 'not found');
    if (path === '/history') return reply(200, 'application/json', JSON.stringify(target.collector.history(Number(params.get('n')))));

    res.writeHead(200, { ...headers, 'Content-Type': 'text/event-stream; charset=utf-8' });
    res.write('retry: 2000\n\n');
    target.watch(res);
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
  const repos = [];
  for (const arg of positionals.length ? positionals : ['.']) {
    const target = resolve(arg);
    const repo = (await exec('git', ['rev-parse', '--show-toplevel'], target)
      .catch(() => { throw new Error(`Gitのリポジトリではありません: ${target}`); })).trim();
    if (!repos.includes(repo)) repos.push(repo);
  }
  const actual = await listen(createDashboard({ repos }).server, port);
  const url = `http://127.0.0.1:${actual}/`;
  console.log(`issue-pm ダッシュボード: ${url}\n対象: ${repos.join('\n      ')}\n終了は Ctrl+C`);
  if (values.open) execFile(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], () => {});
}

if (import.meta.main) {
  main().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
