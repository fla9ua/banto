#!/usr/bin/env node
// Local dashboard for Banto progress. It reads GitHub and the local repositories. The one thing it writes to
// GitHub is a comment the user sends from the page (answer.mjs). On this computer it writes only to Banto's own
// folder: the numbers of each agent (usage.mjs), the settings (../settings.mjs) and the key that lets the user's
// browser write (access.mjs).
// Usage: node server.mjs [repository-path...] [--port 4777] [--open] [--save-dir DIR | --no-save]
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { open, readdir, readFile, stat } from 'node:fs/promises';
import { createServer, get } from 'node:http';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import util from 'node:util';
import { REQUEST_HEADING, createReviewReader, nameAndResult, questionParts, decisionLines, decisionsOf, fetchComments, markBefore, needsOlderMark, parseComment, postComment, reviewsOf, startOf } from '../comments.mjs';
import { change, homeOf, openSettings, viewOf } from '../settings.mjs';
import { runGh, SIGNED_OUT } from '../gh.mjs';
import { createAccess, loadKey, ticketFor } from './access.mjs';
import { createOnce, failureOf, parseAnswer } from './answer.mjs';
import { createMainReader, mainUsageOf } from './pm.mjs';
import { buildTotals, countsArgs, isDone, parseCounts } from './totals.mjs';
import { addUsage, agentKey, createUsageStore, REPO_ID } from './usage.mjs';

// The product name shown to people. The page gets it from here ({{product}}), so renaming starts at this line.
export const PRODUCT = 'Banto';
// Where Banto itself lives: the page footer and the shared picture and text link here.
export const PRODUCT_URL = 'https://github.com/fla9ua/banto';
const ACTIVE_MS = 10 * 60_000; // an agent whose record stops growing for this long is quiet
const RECENT_MS = 24 * 3600_000; // quiet agents are reported only this long
const IDLE_MS = 10 * 60_000; // longer gaps do not count as time spent
const HEAD_BYTES = 64 * 1024;
const CHUNK_BYTES = 1024 * 1024;
const LINE_LIMIT = 32 * 1024 * 1024;
const RECORD_CHARS = 256 * 1024;
const HISTORY_PER_AGENT = 200;
const HISTORY_SHOWN = 100;
const CRITERIA_SHOWN = 30;
const CRITERION_CHARS = 200;
const ACTIVITY_KEPT = 20;
const DECISIONS_KEPT = 30;
const COMMENTS_DAYS = 90; // older comments are not looked at
const COMMENTS_MS = 30_000; // comments are asked for less often than issues
const POST_MS = 60_000; // how long a comment being sent is waited for
const CHOICE_CHARS = 80;
const BACKGROUND_CHARS = 500;
const BACKGROUND_LINES = 8;
const TODO_SHOWN = 3;
const TOGETHER_MS = 10 * 60_000; // a merge and its issue closing this close together are one event
const ISSUE_BRANCH = /^issue-(\d+)(?:-|$)/;
const PROBE_MS = 1000;
const PORT_TRIES = 50;
const VIEW_MS = 5 * 60_000; // how long the repository's address and visibility are trusted
const IMPORT_MS = 5 * 60_000; // how often records are saved while no page is open
const LAST_SAVE_MS = 5000; // how long stopping may spend reading records once more
const COUNTS_MS = 60_000; // how long GitHub's counts for the summary are used again
const ISSUE_LIMIT = 200;
const CLOSED_LIMIT = 1000; // closed issues asked for, to count days, when the list has too few
const MAIN_WAIT_MS = 200; // the screen does not wait longer than this for main conversations

// ---------- Judgements (pure functions) ----------

export const issueOfBranch = (branch) => Number(ISSUE_BRANCH.exec(branch ?? '')?.[1]) || null;

// Items of what GitHub renders as a task list (not those in code blocks or HTML comments).
function taskItems(body) {
  const items = [];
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
    // Four spaces of indent outside a list is an indented code block.
    if (indent >= 4 && !inList) continue;
    const item = /^\s*(?:[-*+]|\d+[.)])\s+(\[[ xX]\](?=\s|$))?/.exec(line);
    if (item) inList = true;
    else if (indent === 0) inList = false;
    if (item?.[1]) items.push({ done: item[1] !== '[ ]', text: line.slice(item[0].length) });
  }
  return items;
}

export function countChecks(body = '') {
  const items = taskItems(body);
  return { done: items.filter((i) => i.done).length, total: items.length };
}

// Markdown marks are dropped so that the page can show an item as plain text. It is never read as HTML.
// What is inside backticks stays as written.
export function plainText(markdown) {
  const code = [];
  return String(markdown).slice(0, 4 * CRITERION_CHARS)
    .replaceAll('\u0000', '')
    .replace(/(`+)(.+?)\1/g, (_, ticks, inner) => `\u0000${code.push(inner.trim()) - 1}\u0000`)
    .replace(/!?\[([^\]]*)\]\([^()\s]*(?:\([^()\s]*\))?[^()]*\)/g, '$1')
    .replace(/<((?:https?|mailto):[^>\s]+)>/g, '$1')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/(\*\*|__|~~)(?=\S)(.+?)(?<=\S)\1/g, '$2')
    .replace(/(?<![\w*\\])\*(?=[^\s*])([^*]+?)(?<=[^\s\\])\*(?![\w*])/g, '$1')
    .replace(/\\([!-/:-@[-`{-~])/g, '$1')
    .replace(/\u0000(\d+)\u0000/g, (_, i) => code[i])
    .replace(/\s+/g, ' ').trim();
}

// The acceptance criteria as the detail pane lists them. For that pane only: sharing never takes them.
export const criteriaOf = (body) => taskItems(body).slice(0, CRITERIA_SHOWN)
  .map(({ done, text }) => ({ done, text: clip(plainText(text), CRITERION_CHARS) }));

// What the owner is asked to do on an issue without a question: the body's request section,
// or else its unchecked checklist items.
export function todoOf(body) {
  const lines = String(body ?? '').replace(/<!--[\s\S]*?(-->|$)/g, '').split(/\r?\n/);
  const start = lines.findIndex((l) => REQUEST_HEADING.test(l));
  let section = start < 0 ? [] : lines.slice(start + 1);
  const end = section.findIndex((l) => /^#{1,6}\s/.test(l));
  if (end >= 0) section = section.slice(0, end);
  const asked = section.filter((l) => l.trim() && !/^\s*(?:[-*+]\s+)?\[[xX]\]/.test(l))
    .map((l) => l.replace(/^\s*(?:(?:[-*+]|\d+[.)])\s+)?(?:\[ \]\s+)?/, ''));
  const all = asked.length ? asked : taskItems(body).filter((i) => !i.done).map((i) => i.text);
  return { items: all.slice(0, TODO_SHOWN).map((t) => clip(plainText(t), CRITERION_CHARS)), more: Math.max(0, all.length - TODO_SHOWN) };
}

// An open question as the page lays it out: cut to size, and plain text only.
export function askOf(body) {
  const parts = questionParts(body);
  const lines = parts.background.split('\n').filter((l) => !/^\s*(```|~~~)/.test(l))
    .map((l) => plainText(l.replace(/^\s*#{1,6}\s+/, '')));
  const whole = lines.join('\n').trim();
  const head = lines.slice(0, BACKGROUND_LINES).join('\n').trim();
  const background = head.length > BACKGROUND_CHARS ? `${head.slice(0, BACKGROUND_CHARS - 1)}…` : head;
  const short = (text) => (text ? clip(plainText(text), CRITERION_CHARS) : null);
  return {
    background: background || null,
    more: whole.length > BACKGROUND_CHARS || lines.length > BACKGROUND_LINES,
    choices: parts.choices.map(({ n, text }) => {
      const plain = plainText(text);
      const pair = parts.formed ? nameAndResult(plain) : null;
      return { n, text: clip(pair?.name ?? plain, CHOICE_CHARS), ...(pair && { result: clip(pair.result, CRITERION_CHARS) }) };
    }),
    recommend: parts.recommend,
    why: short(parts.why),
    need: short(parts.need),
  };
}

export function ciState(rollup) {
  if (!rollup?.length) return 'none';
  const results = rollup.map((c) =>
    c.__typename === 'StatusContext' ? c.state : c.status === 'COMPLETED' ? c.conclusion : 'PENDING');
  if (results.some((r) => ['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE'].includes(r))) return 'failure';
  if (results.some((r) => ['PENDING', 'EXPECTED'].includes(r))) return 'running';
  return 'success';
}

export function statusOf({ state, stateReason, needsOwner, hasOpenPr, handedOver, hasWorktree, agentActive, blocked }) {
  if (state === 'CLOSED') return ['NOT_PLANNED', 'DUPLICATE'].includes(stateReason) ? 'dropped' : 'done';
  if (hasOpenPr) return handedOver ? 'yours' : 'review';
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
// Windows paths arrive with backslashes (doubled inside JSON), from git with slashes.
const slashes = (s) => s.replace(/\\+/g, '/');

// The ways a brief or a record may spell one path. Drive paths ignore case, and Git Bash writes C:/x as /c/x.
function pathForms(path) {
  const p = slashes(path);
  const drive = /^([a-z]):\//i.exec(p);
  if (!drive) return { fold: false, forms: [...new Set([p, p.replace(/^\/private\//, '/')])] };
  return { fold: true, forms: [p.toLowerCase(), `/${drive[1]}/${p.slice(3)}`.toLowerCase()] };
}

// Position of the first mention of a path in text that already uses slashes, or Infinity.
// A path ending in "/" matches anything below it; others must not continue into a longer name.
function pathAt(text, path) {
  const { fold, forms } = pathForms(path);
  const haystack = fold ? text.toLowerCase() : text;
  return Math.min(...forms.map((f) => new RegExp(`${escapeRe(f)}${f.endsWith('/') ? '' : '(?![\\w-])'}`).exec(haystack)?.index ?? Infinity));
}

// Returns the issue of this repository that a brief is about. A worktree path decides it.
// A branch name alone (say, after the worktree is removed) also needs a string that points at
// this repository (evidence) in the brief or the record, because other repositories reuse names.
export function matchIssue(prompt, { worktrees = [], branches = [], evidence = [] }, record = '') {
  const earliest = (words, position) => {
    let best = null;
    let at = Infinity;
    for (const [word, issue] of words) {
      const i = position(word);
      if (i < at) [best, at] = [issue, i];
    }
    return best;
  };
  const brief = slashes(prompt);
  const paths = worktrees.filter((w) => issueOfBranch(w.branch)).map((w) => [w.path, issueOfBranch(w.branch)]);
  const byPath = earliest(paths, (path) => pathAt(brief, path));
  if (byPath) return byPath;
  const byName = earliest(branches.filter(issueOfBranch).map((b) => [b, issueOfBranch(b)]),
    (name) => new RegExp(`(?<![\\w-])${escapeRe(name)}(?![\\w-])`).exec(prompt)?.index ?? Infinity);
  const text = slashes(`${prompt}\n${record}`);
  return byName && evidence.some((e) => pathAt(text, e) < Infinity) ? byName : null;
}

// Total time, counting overlaps once.
export function totalSpan(spans) {
  let sum = 0;
  let end = -Infinity;
  for (const [from, to] of [...spans].sort((a, b) => a[0] - b[0])) {
    if (to > end) sum += to - Math.max(from, end);
    end = Math.max(end, to);
  }
  return sum;
}

// ---------- Prices ----------

// USD per million tokens: input, 5-minute cache write, 1-hour cache write, cache read, output.
// Source: https://platform.claude.com/docs/en/about-claude/pricing (checked 2026-12-26).
export const PRICES_CHECKED = '2026-12-26';
const OPUS_5 = [5, 6.25, 10, 0.5, 25];
const OPUS_55 = [4, 5, 8, 0.2, 20];
const SONNET_55 = [2, 2.5, 4, 0.1, 10];
const PRICES = {
  'claude-fable-5-2': [8, 10, 16, 0.2, 40],
  'claude-fable-5-1': [10, 12.5, 20, 0.25, 50],
  'claude-fable-5': [10, 12.5, 20, 1, 50],
  'claude-opus-5-6': OPUS_55,
  'claude-opus-5-5': OPUS_55,
  'claude-opus-5': OPUS_5,
  'claude-opus-4-8': OPUS_5,
  'claude-opus-4-7': OPUS_5,
  'claude-opus-4-6': OPUS_5,
  'claude-opus-4-5': OPUS_5,
  'claude-sonnet-5-6': SONNET_55,
  'claude-sonnet-5-5': SONNET_55,
  'claude-sonnet-5': [2, 2.5, 4, 0.2, 10],
  'claude-sonnet-4-6': [3, 3.75, 6, 0.3, 15],
  'claude-haiku-5-5': [0.1, 0.125, 0.2, 0.01, 0.5],
  'claude-haiku-4-5': [1, 1.25, 2, 0.1, 5],
};
// Haiku 5.5 charges more when one request's prompt (input plus cache reads and writes) is over this.
const LONG_PROMPT = 100_000;
const LONG_PRICES = { 'claude-haiku-5-5': [0.5, 0.625, 1, 0.05, 2.5] };
// Fast mode input and output prices. Cache prices rise by the same factor as input.
const FAST_PRICES = {
  'claude-fable-5-2': [16, 80],
  'claude-opus-5-6': [8, 40],
  'claude-opus-5-5': [8, 40],
  'claude-opus-5': [10, 50],
};
const US_FACTOR = 1.1; // inference_geo "us", on Claude 4.6 and later
const NO_US_PRICE = ['claude-opus-4-5', 'claude-haiku-4-5'];
const SEARCH_USD = 10 / 1000; // per web search request

// The prices that apply to one response, or null when they are not known.
function ratesOf({ model, input, cacheRead, cacheWrite, fast, us }) {
  const id = String(model).replace(/\[[^\]]*\]$/, '').replace(/-\d{8}$/, '');
  if (!Object.hasOwn(PRICES, id)) return null;
  const long = LONG_PRICES[id] && input + cacheRead + cacheWrite > LONG_PROMPT;
  let [inPrice, write5m, write1h, read, outPrice] = long ? LONG_PRICES[id] : PRICES[id];
  if (fast) {
    if (!Object.hasOwn(FAST_PRICES, id)) return null;
    const factor = FAST_PRICES[id][0] / inPrice;
    [inPrice, write5m, write1h, read] = [inPrice, write5m, write1h, read].map((p) => p * factor);
    outPrice = FAST_PRICES[id][1];
  }
  return { inPrice, write5m, write1h, read, outPrice, factor: us && !NO_US_PRICE.includes(id) ? US_FACTOR : 1 };
}

// The same cost by kind of token. It adds up to costOf().
export function costPartsOf(response) {
  const rates = ratesOf(response);
  if (!rates) return null;
  const { input, output, cacheRead, cacheWrite, cacheWrite1h = 0, searches = 0 } = response;
  const oneHour = Math.min(cacheWrite1h, cacheWrite);
  const usd = (tokens) => (tokens / 1e6) * rates.factor;
  return {
    cacheRead: usd(cacheRead * rates.read),
    cacheWrite: usd((cacheWrite - oneHour) * rates.write5m + oneHour * rates.write1h),
    output: usd(output * rates.outPrice),
    input: usd(input * rates.inPrice),
    search: searches * SEARCH_USD,
  };
}

// Cost of one response in USD, or null when the price is not known.
export function costOf(response) {
  const parts = costPartsOf(response);
  return parts && Object.values(parts).reduce((sum, part) => sum + part, 0);
}

const tokensOf = (r) => r.input + r.output + r.cacheRead + r.cacheWrite;
// Which copy of one response to count when two records have it: the fuller one, then the one priced first.
const preferred = (a, b) => tokensOf(a) > tokensOf(b) || (tokensOf(a) === tokensOf(b) && (a.checked ?? '') < (b.checked ?? ''));

// Time spent, and tokens and estimated cost per model, for some agents. Each response (id) counts once.
export function usageOf(agents) {
  const seen = new Map();
  for (const a of agents) {
    for (const [id, row] of a.usage ?? []) if (!seen.has(id) || preferred(row, seen.get(id))) seen.set(id, row);
  }
  const spans = agents.flatMap((a) => a.spans ?? []);
  if (!seen.size && !spans.length) return null;
  const models = new Map();
  // Costs are added response by response, because some prices depend on the single request.
  for (const response of seen.values()) {
    const { model, input, output, cacheRead, cacheWrite } = response;
    const sum = models.get(model) ?? { model, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
    // A saved response already has its amount.
    const cost = response.cost ?? costOf(response);
    // A model with any response of unknown price gets no amount at all, rather than a low one.
    sum.cost = cost === null || sum.cost === null ? null : sum.cost + cost;
    sum.input += input;
    sum.output += output;
    sum.cacheRead += cacheRead;
    sum.cacheWrite += cacheWrite;
    models.set(model, sum);
  }
  const list = [...models.values()].sort((a, b) => a.model.localeCompare(b.model));
  const priced = list.filter((m) => m.cost !== null);
  return {
    activeMs: totalSpan(spans),
    models: list,
    cost: priced.length ? priced.reduce((total, m) => total + m.cost, 0) : null,
    unpriced: priced.length < list.length,
  };
}

// "What happens next", from what is running now and the dependencies only (no time estimates).
// Returns kinds and issue numbers; the page turns them into sentences in the chosen language.
export function nextSteps(items) {
  const known = items.filter((i) => i.status !== 'dropped');
  if (!known.length) return [];
  const open = known.filter((i) => i.status !== 'done');
  if (!open.length) return [{ kind: 'allDone' }];
  const of = (status) => open.filter((i) => i.status === status);
  const ids = (list) => list.map((i) => i.n);
  const yours = of('yours');
  const running = [...of('working'), ...of('review'), ...yours];
  const owner = of('owner');
  const waiting = of('waiting').filter((i) => i.waitingOn.length && !i.unlisted);
  const lines = [];
  const spoken = new Set();
  const say = (kind, list, then) => lines.push({ kind, ids: ids(list), ...(then && { then: ids(then) }) });

  const failed = running.filter((i) => i.pr?.ci === 'failure');
  if (failed.length) say('ciFailed', failed);
  if (owner.length) say('owner', owner, waiting.filter((w) => w.waitingOn.every((n) => owner.some((o) => o.n === n))));

  if (yours.length) say('yours', yours);
  yours.forEach((i) => spoken.add(i.n));

  // Issues waiting only on running work, grouped by what they wait on.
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
    say('unblocks', on, next);
  }

  const checking = running.filter((i) => i.pr?.ci === 'running' && !spoken.has(i.n));
  if (checking.length) say('checking', checking);
  const reviewing = of('review').filter((i) => !['running', 'failure'].includes(i.pr?.ci) && !spoken.has(i.n));
  if (reviewing.length) say('reviewing', reviewing);
  const ready = of('ready');
  if (ready.length) say('ready', ready);
  if (!lines.length) say(running.length ? 'running' : 'nothing', running);
  return lines.slice(0, 3);
}

// Newest first. An issue closing and its pull request (found by the branch name) merging are one entry.
export function recentActivity(issues, prs) {
  const done = issues.filter((i) => i.state === 'CLOSED' && i.closedAt && !['NOT_PLANNED', 'DUPLICATE'].includes(i.stateReason))
    .map((i) => ({ kind: 'done', n: i.number, title: i.title, url: i.url, at: i.closedAt }));
  const rest = [];
  for (const p of prs) {
    if (p.mergedAt) {
      const n = issueOfBranch(p.headRefName);
      const same = done.find((d) => d.n === n && !d.pr && Math.abs(Date.parse(d.at) - Date.parse(p.mergedAt)) <= TOGETHER_MS);
      if (same) same.pr = p.number;
      else rest.push({ kind: 'merged', n: p.number, title: p.title, url: p.url, at: p.mergedAt });
    } else if (p.state === 'OPEN' && p.createdAt) {
      rest.push({ kind: 'opened', n: p.number, title: p.title, url: p.url, at: p.createdAt });
    }
  }
  return [...done, ...rest].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, ACTIVITY_KEPT);
}

// What the page shows of each exchange. Comments are free text: the page puts them in as plain text only.
export function recordsOf(comments, issues = [], prs = [], olderMark = null) {
  // A pull request's thread belongs to the issue it is for.
  const issueOf = new Map(prs.map((p) => [p.number, issueOfBranch(p.headRefName) ?? p.closingIssuesReferences?.[0]?.number]));
  const titles = new Map([...prs, ...issues].map((i) => [i.number, i.title]));
  // Only the short lines the page shows are sent: the exchange itself is read on GitHub.
  const short = (text) => clip(plainText(text ?? ''), CRITERION_CHARS) || null;
  const first = (c) => c && short(c.body.split('\n').find((l) => l.trim()));
  const open = new Set([...issues, ...prs].filter((i) => i.state === 'OPEN').map((i) => i.number));
  return decisionsOf(comments, open, olderMark).slice(0, DECISIONS_KEPT).map((r) => {
    const n = issueOf.get(r.n) || r.n;
    const reply = r.reply && decisionLines(r.reply.body);
    // Once replied to, the answer reads as the reply restates it; until then, as the owner wrote it.
    const answer = (r.state === 'replied' && short(reply?.received)) || first(r.answers.at(-1)) || short(reply?.received);
    const latest = [r.question, ...r.answers, r.reply].filter(Boolean).sort((a, b) => a.updated.localeCompare(b.updated)).at(-1);
    return {
      n,
      // Where an answer goes: a question asked on the pull request is answered there.
      thread: r.n,
      id: (r.question ?? r.answers[0] ?? r.reply).id,
      title: titles.get(n) ?? '',
      state: r.state,
      at: r.at,
      url: latest.url,
      question: first(r.question),
      // An open question, laid out to be answered here.
      ...(r.state === 'asked' ? askOf(r.question.body) : { choices: [] }),
      answer,
      decision: r.state === 'replied' ? short(reply?.decided) : null,
      next: r.state === 'replied' ? short(reply?.next) : null,
    };
  });
}

// The agents of the issues shown, and the main conversations' share apart from theirs.
function shares(issues, agents, main) {
  // A full list may have left older issues out, so then every agent of this repository counts.
  const listed = new Set(issues.filter((i) => !i.labels?.some((l) => l.name === 'roadmap')).map((i) => i.number));
  const tied = issues.length >= ISSUE_LIMIT ? agents : agents.filter((a) => listed.has(a.issue));
  // What an agent already counts is not the product manager's.
  const byAgents = new Set(tied.flatMap((a) => [...(a.usage?.keys() ?? [])]));
  return { tied, pm: main.map((c) => ({ spans: c.spans, usage: new Map([...c.usage].filter(([id]) => !byAgents.has(id))) })) };
}

// Pull requests on top of one another: for each issue its place from the bottom, the size of the stack, and the issue below.
// A worktree of an issue whose only prerequisite has an open pull request is taken to be on top of that one.
export function stacksOf(items, prs) {
  const base = new Map(prs.map((p) => [p.number, p.baseRefName]));
  const owner = new Map(prs.flatMap((p) => {
    const item = items.find((i) => i.pr?.n === p.number);
    return item ? [[p.headRefName, item]] : [];
  }));
  const below = new Map();
  for (const i of items) {
    const only = i.status === 'working' && i.worktree && !i.unlisted && i.waitingOn.length === 1 ? i.waitingOn[0] : null;
    const under = i.pr ? owner.get(base.get(i.pr.n)) : items.find((x) => x.n === only && x.pr);
    if (under && under !== i) below.set(i.n, under.n);
  }
  const place = (n, seen = new Set()) => (below.has(n) && !seen.has(n) ? place(below.get(n), seen.add(n)) + 1 : 1);
  const above = (n, seen = new Set()) => (seen.has(n) ? 0
    : Math.max(0, ...[...below].filter(([, b]) => b === n).map(([a]) => above(a, seen.add(n)) + 1)));
  return new Map(items.filter((i) => below.has(i.n) || [...below.values()].includes(i.n))
    .map((i) => [i.n, { at: place(i.n), of: place(i.n) + above(i.n), on: below.get(i.n) ?? null }]));
}

export function buildState({ issues = [], prs = [], worktrees = [], agents = [], comments = [], olderMark = null, readsComments = true, main = [], mainReading = false, now = Date.now() }) {
  const isRoadmap = (i) => i.labels?.some((l) => l.name === 'roadmap');
  const roadmap = issues.find((i) => isRoadmap(i) && i.state === 'OPEN') ?? issues.find(isRoadmap);
  const stateById = new Map(issues.map((i) => [i.number, i.state]));
  const agentList = agents.map((a) => {
    const quiet = now - a.lastAt;
    const active = !a.ended && quiet < ACTIVE_MS;
    // A later agent on the same issue has taken over, so the quiet one is not reported.
    const replaced = agents.some((b) => b !== a && b.issue === a.issue && (b.spans?.[0]?.[0] ?? 0) > a.lastAt);
    const stalled = !a.ended && !active && quiet < RECENT_MS && !replaced && stateById.get(a.issue) === 'OPEN';
    return { ...a, active, stalled };
  }).sort((a, b) => b.lastAt - a.lastAt);

  const open = prs.filter((p) => p.state === 'OPEN');
  const reviews = reviewsOf(comments, { reads: readsComments });
  const items = issues.filter((i) => !isRoadmap(i)).map((i) => {
    const linked = open.filter((p) => (issueOfBranch(p.headRefName) === i.number ||
      p.closingIssuesReferences?.some((r) => r.number === i.number)));
    const pr = linked[0];
    const review = pr && !pr.isDraft ? reviews.get(pr.number) : null;
    const worktree = worktrees.find((w) => issueOfBranch(w.branch) === i.number) ?? null;
    const mine = agentList.filter((a) => a.issue === i.number);
    const blockers = i.blockedBy?.nodes ?? [];
    const waitingOn = blockers.filter((b) => (stateById.get(b.number) ?? b.state) !== 'CLOSED').map((b) => b.number);
    const unlisted = Math.max(0, (i.blockedBy?.totalCount ?? 0) - blockers.length);
    const labels = (i.labels ?? []).map((l) => l.name);
    const status = statusOf({
      state: i.state,
      stateReason: i.stateReason,
      needsOwner: labels.includes('needs-owner'),
      hasOpenPr: !!pr,
      handedOver: !!review?.yours,
      hasWorktree: !!worktree,
      agentActive: mine.some((a) => a.active || a.stalled),
      blocked: waitingOn.length + unlisted > 0,
    });
    return {
      n: i.number,
      title: i.title,
      url: i.url,
      labels,
      checks: countChecks(i.body),
      criteria: criteriaOf(i.body),
      blockedBy: blockers.map((b) => b.number),
      waitingOn: i.state === 'OPEN' ? waitingOn : [],
      unlisted,
      status,
      todo: status === 'owner' ? todoOf(i.body) : null,
      pr: pr ? { n: pr.number, title: pr.title, url: pr.url, draft: !!pr.isDraft, ci: ciState(pr.statusCheckRollup), head: pr.headRefOid ?? '' } : null,
      review: review?.yours ? { id: review.id, look: clip(plainText(review.look), CRITERION_CHARS) } : null,
      worktree,
      stalled: mine.some((a) => a.stalled),
      agents: mine.map(({ model, lastAt, activity, active, stalled }) => ({ model, lastAt, activity, active, stalled })),
      usage: usageOf(mine),
    };
  });
  const stacks = stacksOf(items, open);
  for (const i of items) i.stack = stacks.get(i.n) ?? null;

  const shown = agentList.filter((a) => a.active || a.stalled);
  const alerts = [
    ...items.filter((i) => i.status === 'owner').map((i) => ({ key: `owner:${i.n}`, kind: 'owner', n: i.n, title: i.title })),
    ...items.filter((i) => i.review).map((i) => ({ key: `review:${i.review.id}`, kind: 'owner', n: i.n, title: i.title })),
    ...items.filter((i) => i.pr?.ci === 'failure').map((i) => ({ key: `ci:${i.pr.n}:${i.pr.head}`, kind: 'ci', n: i.n, pr: i.pr.n })),
    ...shown.filter((a) => a.stalled).map((a) => ({ key: `stall:${a.id}`, kind: 'stall', n: a.issue })),
  ];

  const counted = items.filter((i) => i.status !== 'dropped');
  const { tied, pm } = shares(issues, agentList, main);
  const activity = recentActivity(issues, prs);

  return {
    roadmap: roadmap ? { n: roadmap.number, title: roadmap.title, url: roadmap.url } : null,
    progress: { done: counted.filter((i) => i.status === 'done').length, total: counted.length },
    issues: items,
    agents: shown.map(({ id, issue, model, lastAt, activity, stalled }) => ({ id, issue, model, lastAt, activity, stalled })),
    next: nextSteps(items),
    alerts,
    pricesChecked: PRICES_CHECKED,
    totals: usageOf(tied),
    // The main conversation's share: an estimate, and apart from the agents' numbers.
    pm: usageOf(pm),
    pmReading: mainReading,
    activity,
    decisions: recordsOf(comments, issues, prs, olderMark),
  };
}

// ---------- Agent records (an unofficial format: skip what cannot be read, and say when none can) ----------

const jsonLines = (text) => text.split('\n').flatMap((line) => {
  try { return line ? [JSON.parse(line)] : []; } catch { return []; }
});

// Takes the brief (the first user text) from the head of a record. Used only for matching, inside the server.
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

// The page may show only a tool call's description (Bash), or the tool name and a file name.
export function describeTool({ name, input } = {}) {
  if (typeof name !== 'string') return null;
  if (name === 'Bash') return typeof input?.description === 'string' && input.description ? clip(input.description) : 'Bash';
  const file = input?.file_path ?? input?.notebook_path;
  return clip(typeof file === 'string' ? `${name} ${file.split(/[\\/]/).pop()}` : name);
}

// A rough kind of a tool call, from the tool's name alone; the page picks an icon by it.
export function kindOfTool(name) {
  if (name === 'Bash') return 'command';
  if (['Read', 'NotebookRead'].includes(name)) return 'read';
  if (['Edit', 'MultiEdit', 'Write', 'NotebookEdit'].includes(name)) return 'edit';
  if (['Grep', 'Glob', 'LS', 'ToolSearch', 'WebSearch', 'WebFetch'].includes(name)) return 'search';
  return 'other';
}

// What is accumulated for one agent as its record grows.
export const newRecord = () => ({
  model: null, activity: null, history: [], open: new Map(), usage: new Map(), spans: [], record: [], recordChars: 0, ended: false, handback: false, rows: 0, replies: 0,
});

export function addRow(acc, row) {
  if (!row || typeof row !== 'object') return acc;
  acc.rows++;
  const at = Date.parse(row.timestamp);
  if (Number.isFinite(at)) {
    const span = acc.spans.at(-1);
    if (span && at - span[1] <= IDLE_MS) span[1] = Math.max(span[1], at);
    else acc.spans.push([at, at]);
  }
  const m = row.message;
  if (!m || (row.type !== 'assistant' && row.type !== 'user')) return acc;
  const blocks = Array.isArray(m.content) ? m.content : [];

  // The agent's own words and tool results, for matching only (never sent out).
  if (blocks.length) {
    const text = JSON.stringify(blocks).slice(-RECORD_CHARS);
    acc.record.push(text);
    acc.recordChars += text.length;
    while (acc.recordChars > RECORD_CHARS && acc.record.length > 1) acc.recordChars -= acc.record.shift().length;
  }

  if (row.type === 'user') {
    // A result closes its call: that is when the step finished.
    for (const block of blocks) {
      if (block?.type !== 'tool_result') continue;
      const step = acc.open.get(block.tool_use_id);
      if (step && Number.isFinite(at)) step.end = Math.max(at, step.at);
      acc.open.delete(block.tool_use_id);
    }
    const text = typeof m.content === 'string' ? m.content : blocks.find((b) => b?.type === 'text')?.text;
    // The result after a report, or an interruption mark, ends it. A new instruction resumes it.
    acc.ended = acc.handback || String(text ?? '').startsWith('[Request interrupted');
    acc.handback = false;
    return acc;
  }

  const model = typeof m.model === 'string' && !m.model.startsWith('<') ? clip(m.model, 40) : null;
  acc.replies++;
  acc.model = model ?? acc.model;
  acc.ended = m.stop_reason === 'end_turn' || m.stop_reason === 'stop_sequence';
  for (const call of blocks) {
    if (call?.type !== 'tool_use') continue;
    const text = describeTool(call);
    if (!text) continue;
    acc.activity = text;
    if (call.name === 'SubagentHandback') acc.handback = true;
    if (!Number.isFinite(at)) continue;
    const step = { at, text, kind: kindOfTool(call.name) };
    acc.history.push(step);
    if (typeof call.id !== 'string') continue;
    // Calls that never get a result are dropped, oldest first.
    acc.open.set(call.id, step);
    if (acc.open.size > HISTORY_PER_AGENT) acc.open.delete(acc.open.keys().next().value);
  }
  if (acc.history.length > HISTORY_PER_AGENT) acc.history.splice(0, acc.history.length - HISTORY_PER_AGENT);
  if (model && m.usage && typeof m.id === 'string') addUsage(acc.usage, m, model);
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

// Reads from offset to size and adds the complete lines. A half-written line waits for next time.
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
        try { addRow(entry.acc, row); } catch { /* a line of another shape */ }
      }
      entry.rest = data.length - cut - 1 > LINE_LIMIT ? Buffer.alloc(0) : Buffer.from(data.subarray(cut + 1));
    }
  } finally {
    await file.close();
  }
}

export function createAgentReader(projectsDir) {
  const cache = new Map();

  // context.records is set to why agents cannot be shown: 'missing', 'unreadable' or 'format'.
  async function scan(context) {
    const found = [];
    const tally = { files: 0, failed: 0, briefs: 0, unknown: 0, read: 0, silent: 0, dirs: 0 };
    const noteDir = (e) => { if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') tally.dirs++; return []; };
    const subdirs = async (path) => (await readdir(path, { withFileTypes: true }).catch(noteDir))
      .filter((e) => e.isDirectory()).map((e) => join(path, e.name));
    const seen = new Set();
    const paths = (context.worktrees ?? []).filter((w) => issueOfBranch(w.branch)).map((w) => w.path);
    context.records = null;
    const projects = await readdir(projectsDir, { withFileTypes: true }).catch((e) => {
      context.records = e.code === 'ENOENT' ? 'missing' : 'unreadable';
      return [];
    });
    for (const project of projects.filter((e) => e.isDirectory()).map((e) => join(projectsDir, e.name))) {
      for (const session of await subdirs(project)) {
        const dir = join(session, 'subagents');
        for (const name of await readdir(dir).catch(noteDir)) {
          if (!/^agent-.+\.jsonl$/.test(name)) {
            if (name.endsWith('.jsonl')) tally.unknown++;
            continue;
          }
          tally.files++;
          const path = join(dir, name);
          try {
            const info = await stat(path);
            seen.add(path);
            let entry = cache.get(path);
            if (!entry || info.size < entry.offset) {
              entry = { prompt: null, offset: 0, rest: Buffer.alloc(0), acc: newRecord() };
              cache.set(path, entry);
            }
            if (!entry.prompt) {
              const head = await readRange(path, 0, Math.min(info.size, HEAD_BYTES));
              entry.prompt = promptOf(head);
              // A file with no complete line yet is still being written, so it says nothing about the format.
              if (!entry.prompt && head.includes('\n')) tally.unknown++;
            }
            if (!entry.prompt) continue;
            tally.briefs++;
            // A record that cannot be about an issue of this repository is not read further.
            const known = context.matched?.get(path);
            if (!known && !/(?<![\w-])issue-\d+/.test(entry.prompt) && !paths.some((p) => pathAt(slashes(entry.prompt), p) < Infinity)) continue;
            if (entry.offset < info.size) await readMore(path, entry, info.size);
            const { acc } = entry;
            tally.read++;
            if (acc.rows >= 5 && !acc.replies) tally.silent++;
            const issue = matchIssue(entry.prompt, context, acc.record.join('\n')) ?? known;
            if (!issue) continue;
            context.matched?.set(path, issue);
            // Marked finished, with nothing written since, means it has ended.
            const metaPath = path.replace(/\.jsonl$/, '.meta.json');
            const meta = await readFile(metaPath, 'utf8').then(JSON.parse).catch(() => null);
            const finished = !!meta?.finished && info.mtimeMs <= (await stat(metaPath)).mtimeMs + 5000;
            found.push({
              id: name.slice(0, -6), issue, model: acc.model ?? meta?.model ?? null, activity: acc.activity,
              lastAt: Math.round(info.mtimeMs), ended: finished || acc.ended,
              spans: acc.spans, usage: acc.usage, history: acc.history,
            });
          } catch (e) {
            // Another shape, removed while reading, and so on.
            if (e.code !== 'ENOENT') tally.failed++;
          }
        }
      }
    }
    for (const path of cache.keys()) if (!seen.has(path)) cache.delete(path);
    if ((tally.files && tally.failed === tally.files) || (!tally.files && tally.dirs)) context.records = 'unreadable';
    else if ((!tally.briefs && tally.unknown) || (tally.read && tally.silent === tally.read)) context.records = 'format';
    return found;
  }

  // One scan at a time, so that no record is read twice at once.
  let queue = Promise.resolve();
  const read = (context) => {
    const result = queue.then(() => scan(context));
    queue = result.catch(() => {});
    return result;
  };
  // Ids of every response read from an agent's record, whichever repository it was for.
  read.responses = () => new Set([...cache.values()].flatMap((entry) => [...entry.acc.usage.keys()]));
  return read;
}

// ---------- Collection ----------

const exec = (cmd, args, cwd, options) => (cmd === 'gh' ? runGh(args, { cwd, ...options }) : new Promise((ok, fail) => {
  execFile(cmd, args, { cwd, timeout: 30_000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
    if (!err) return ok(stdout);
    const error = new Error(clip(stderr || err.message, 200));
    if (err.code === 'ENOENT' && (!cwd || existsSync(cwd))) error.kind = `${cmd}-missing`;
    fail(error);
  });
}));

// What the page needs to word an error: a kind, and the tool's own message as the detail.
const errorOf = (e) => ({ kind: e.kind ?? 'other', detail: e.message });

const ISSUE_FIELDS = 'number,title,state,stateReason,labels,blockedBy,body,closedAt,updatedAt,url';
const PR_FIELDS = 'number,title,state,headRefName,headRefOid,isDraft,statusCheckRollup,mergedAt,createdAt,closingIssuesReferences,updatedAt,url,baseRefName';

// Claude Code keeps its records under CLAUDE_CONFIG_DIR when that is set.
export const projectsDirOf = (env = process.env) => join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects');

export function createCollector({ repo, run = exec, projectsDir = projectsDirOf(), readAgents = createAgentReader(projectsDir), readMain = createMainReader(projectsDir), mainWaitMs = MAIN_WAIT_MS, store = null, saves = () => true, countsMain = () => true, readsComments = () => true, owner = process.env.BANTO_OWNER, commentsMs = COMMENTS_MS, postMs = POST_MS }) {
  // Comments stay in memory only.
  const comments = new Map();
  let self = null;
  let commentsFrom = null;
  let readReviews = null;
  let commentsWindow = null;
  let olderMark; // not looked for yet
  let commentsAt = 0;
  const matched = new Map();
  const saving = () => !!store && saves(github.id);
  let ready = false;
  const github = { issues: [], prs: [], at: null, error: null, id: null, name: null, url: null, public: false, remaining: null };
  let viewedAt = 0;
  let local = { worktrees: [], agents: [], error: null, records: null };
  let localBranches = [];
  let main = []; // the main conversations' share, from the last finished read
  let mainScan = null;
  let mainReading = true;
  let prHeads = null; // branch names of pull requests, for saving before a page has asked GitHub
  const parents = new Set();

  // A repository counts as private unless GitHub says it is public.
  async function refreshView() {
    const view = await run('gh', ['repo', 'view', '--json', 'id,nameWithOwner,url,visibility'], repo).then(JSON.parse).catch(() => null);
    github.public = view?.visibility === 'PUBLIC';
    if (!view?.nameWithOwner) return;
    github.name = view.nameWithOwner;
    // Unlike the name, the id stays the same when a repository is renamed.
    github.id = REPO_ID.test(view.id ?? '') ? view.id : null;
    github.url = /^https:\/\//.test(view.url) ? view.url : null;
    viewedAt = Date.now();
  }

  // The least that saving needs from GitHub: which repository this is, and its pull requests' branches
  // (an agent's branch may be gone by now). What a page has already fetched is used instead.
  async function identify() {
    if (!github.id) await refreshView();
    if (!github.id || prHeads || github.at !== null) return;
    prHeads = await run('gh', ['pr', 'list', '--state', 'all', '--limit', '50', '--json', 'headRefName'], repo)
      .then((s) => JSON.parse(s).map((p) => p.headRefName)).catch(() => null);
  }

  // Only what changed since the last look is asked for.
  async function refreshComments() {
    if (Date.now() - commentsAt < commentsMs) return;
    const gh = (args) => run('gh', args, repo);
    self ??= await gh(['api', 'user', '--jq', '.login']).then((s) => s.trim());
    commentsFrom ??= commentsWindow = `${new Date(Date.now() - COMMENTS_DAYS * 86_400_000).toISOString().slice(0, 19)}Z`;
    for (const raw of await fetchComments(gh, { since: commentsFrom })) {
      const c = parseComment(raw, { owner: owner || self, self });
      if (c) comments.set(c.id, c);
      else comments.delete(raw?.id);
      if (raw?.updated_at > commentsFrom) commentsFrom = raw.updated_at;
    }
    readReviews ??= createReviewReader({ since: commentsWindow });
    const open = new Map(github.prs.filter((p) => p.state === 'OPEN').map((p) => [p.number, p.updatedAt]));
    await readReviews(gh, { open, known: comments, who: { owner: owner || self, self } });
    if (olderMark === undefined && needsOlderMark([...comments.values()])) {
      olderMark = await markBefore(gh, { before: commentsWindow, who: { owner: owner || self, self } });
    }
    commentsAt = Date.now();
  }

  async function refreshGithub() {
    try {
      if (Date.now() - viewedAt > VIEW_MS) await refreshView();
      // Asking for rate_limit does not use up the quota.
      github.remaining = await run('gh', ['api', 'rate_limit', '--jq', '.resources.graphql.remaining'], repo)
        .then((s) => (s.trim() ? Number(s) : null)).catch(() => null);
      if (github.remaining === 0) {
        // Signed out, this quota reads as zero too.
        await run('gh', ['api', 'user', '--jq', '.login'], repo)
          .catch((e) => { if (SIGNED_OUT.includes(e.kind) || e.kind === 'gh-refresh') throw e; });
        throw Object.assign(new Error('GraphQL rate limit exhausted'), { kind: 'rate' });
      }
      const issues = JSON.parse(await run('gh', ['issue', 'list', '--state', 'all', '--limit', String(ISSUE_LIMIT), '--json', ISSUE_FIELDS], repo));
      const prs = JSON.parse(await run('gh', ['pr', 'list', '--state', 'all', '--limit', '50', '--json', PR_FIELDS], repo));
      Object.assign(github, { issues, prs, at: Date.now() });
      await refreshComments();
      github.error = null;
    } catch (e) {
      github.error = errorOf(e);
    }
  }

  async function refreshWorktree(w) {
    const git = (...args) => run('git', ['--no-optional-locks', '-C', w.path, ...args], repo);
    const [log, status] = await Promise.all([git('log', '-1', '--format=%cI%n%s'), git('status', '--porcelain')]);
    const [at, subject = ''] = log.split('\n');
    return { path: w.path, branch: w.branch, at, subject, dirty: status.split('\n').filter(Boolean).length };
  }

  // The first read of long conversations takes a while, so it goes on behind the screen.
  async function refreshMain(agents, waitMs) {
    if (!countsMain(github.id)) {
      main = [];
      mainReading = true; // for when it is turned on
      return;
    }
    mainScan ??= readMain().catch(() => []).finally(() => { mainScan = null; });
    let timer;
    const conversations = await Promise.race([mainScan, ...(Number.isFinite(waitMs) ? [new Promise((ok) => { timer = setTimeout(ok, waitMs, null); })] : [])]);
    clearTimeout(timer);
    if (!conversations || !countsMain(github.id)) return;
    const mine = new Set(agents.map((a) => (a.saved ? a.id.slice('saved-'.length) : agentKey(a.id))));
    main = mainUsageOf(conversations, { mine, counted: readAgents.responses?.() });
    if (saving() && github.id) main = store.combineMain({ repo: github.name, repoId: github.id }, main);
    mainReading = false;
  }

  // wait: how long to wait for the main conversations.
  async function refreshLocal(wait = mainWaitMs) {
    const withGithub = github.at !== null;
    try {
      const all = parseWorktrees(await run('git', ['worktree', 'list', '--porcelain'], repo)).filter((w) => !w.prunable);
      const worktrees = (await Promise.all(all.filter((w) => issueOfBranch(w.branch))
        .map((w) => refreshWorktree(w).catch(() => null)))).filter(Boolean);
      localBranches = (await run('git', ['for-each-ref', '--format=%(refname:short)', 'refs/heads'], repo)).split('\n');
      // Strings that point at this repository. Folders that held worktrees are remembered after cleanup.
      for (const w of all) {
        const parent = dirname(w.path);
        if (issueOfBranch(w.branch) && !`${repo}/`.startsWith(`${parent}/`)) parents.add(`${parent.replace(/^\/private\//, '/')}/`);
      }
      const evidence = [repo, slashes(repo).replace(slashes(homedir()), '~'), github.name].filter(Boolean);
      const branches = [...localBranches, ...all.map((w) => w.branch), ...github.prs.map((p) => p.headRefName), ...(prHeads ?? [])].filter(Boolean);
      const context = { worktrees: all, branches: [...new Set(branches)], evidence: [...evidence, ...parents], matched };
      let agents = await readAgents(context).catch(() => {
        context.records = 'unreadable';
        return [];
      });
      // Until GitHub has said which repository this is, nothing is saved or shown from saved files.
      if (saving() && github.id) agents = store.combine({ repo: github.name, repoId: github.id }, agents);
      local = { worktrees, agents, error: null, records: context.records ?? null };
      await refreshMain(agents, wait);
    } catch (e) {
      local = { ...local, error: errorOf(e) };
    }
    // Once a local check has run with GitHub data in place, notifications have a baseline.
    ready ||= withGithub;
  }

  const name = () => github.name ?? basename(repo);

  // An agent's history: times and tool call descriptions only. A step without a result is running
  // while its agent is; otherwise only its start is known.
  function history(n) {
    const all = local.agents.filter((a) => a.issue === n)
      .flatMap((a) => {
        const running = !a.ended && Date.now() - a.lastAt < ACTIVE_MS;
        return (a.history ?? []).map(({ at, end, text, kind }) => ({
          at, ...(end !== undefined ? { end } : running && { running }), text, kind, model: a.model,
        }));
      })
      // Running steps first, then newest first by when they finished.
      .sort((a, b) => !!b.running - !!a.running || (b.end ?? b.at) - (a.end ?? a.at));
    // saved: some of this issue's agents are known only by their numbers.
    return { total: all.length, entries: all.slice(0, HISTORY_SHOWN), saved: local.agents.some((a) => a.issue === n && a.saved) };
  }

  // GitHub is asked only when the summary is opened, and what it said is used again for a while.
  let counted = null; // { at, promise }
  async function fetchCounts() {
    if (!github.name) return { counts: null };
    const counts = await run('gh', countsArgs(github.name), repo).then(parseCounts).catch(() => null);
    const listed = github.issues.filter(isDone).length;
    // Days are counted from the list; when it is short of the total, ask for the closed issues alone.
    const closed = counts && counts.done > listed
      ? await run('gh', ['issue', 'list', '--state', 'closed', '--search', 'sort:updated-desc', '--limit', String(CLOSED_LIMIT), '--json', 'number,state,stateReason,labels,closedAt'], repo)
        .then(JSON.parse).catch(() => undefined)
      : undefined;
    return { counts, closed };
  }

  async function totals(timeZone) {
    if (!counted || Date.now() - counted.at > COUNTS_MS) {
      const asked = counted = { at: Date.now(), promise: fetchCounts() };
      // A failure is asked again next time.
      asked.promise.then(({ counts }) => { if (!counts && counted === asked) counted = null; });
    }
    const { counts, closed } = await counted.promise;
    // What a setting has just turned off is left out at once, before the next local read.
    const [countingMain, kept] = [countsMain(github.id), saving()];
    const { tied, pm } = shares(github.issues, local.agents.filter((a) => kept || !a.saved), countingMain ? main : []);
    return {
      ...buildTotals({ issues: github.issues.filter((i) => !i.labels?.some((l) => l.name === 'roadmap')), prs: github.prs, closed, agents: tied, pm, counts, timeZone }, { usageOf, costOf, costPartsOf }),
      pmReading: mainReading && countingMain,
      countingMain,
      pricesChecked: PRICES_CHECKED,
      saving: kept,
      records: local.records,
    };
  }

  const snapshot = () => ({
    repo: name(),
    github: github.name ? { name: github.name, url: github.url, public: github.public } : null,
    ready,
    loaded: github.at !== null,
    githubError: github.error,
    localError: local.error,
    records: local.records,
    saving: saving(),
    saveFailed: saving() && store.failed(),
    countingMain: countsMain(github.id),
    ...buildState({ issues: github.issues, prs: github.prs, worktrees: local.worktrees, agents: local.agents, main: countsMain(github.id) ? main : [], mainReading: mainReading && countsMain(github.id), comments: [...comments.values()], olderMark, readsComments: readsComments(github.id) }),
  });

  // Whose name a comment sent from here would carry, and why one cannot be sent (null: it can).
  function answerer() {
    const other = !!owner && !!self && owner.toLowerCase() !== self.toLowerCase();
    const blocked = SIGNED_OUT.includes(github.error?.kind) ? 'signin' : !self || !github.name || !github.at ? 'loading' : other ? 'account' : null;
    // Until Banto has written here, comments are not taken as instructions (see startOf).
    return { login: self, owner: other ? owner : null, blocked, begun: !!startOf([...comments.values()], olderMark) };
  }

  // Posts the user's comment on an open issue or pull request. Returns { url } or { error }.
  async function post(n, text) {
    if (![...github.issues, ...github.prs].some((i) => i.number === n && i.state === 'OPEN')) return { error: 'closed' };
    const gh = (args, options) => run('gh', args, repo, options);
    // gh may have switched accounts since the page showed one.
    let login;
    try {
      login = (await gh(['api', 'user', '--jq', '.login'])).trim();
    } catch (e) {
      return { error: SIGNED_OUT.includes(e.kind) ? 'auth' : 'unreachable' };
    }
    if (login !== self) {
      self = login;
      return { error: 'account' };
    }
    let made = null;
    try {
      const out = await postComment((args, options) => gh(args, { ...options, timeoutMs: postMs }), { repo: github.name, n, body: text });
      made = JSON.parse(out);
    } catch (e) {
      // Output that cannot be read after a success still means it was posted.
      if (!(e instanceof SyntaxError)) return { error: failureOf(e) };
    }
    // Shown as answered without waiting for the next look at GitHub.
    const c = made && parseComment(made, { owner: owner || self, self });
    if (c) comments.set(c.id, c);
    return { url: c?.url || null };
  }

  // While signed out, keep looking often, so that the page comes back soon after signing in.
  const githubDelay = () => (!SIGNED_OUT.includes(github.error?.kind) && github.remaining !== null && github.remaining < 500 ? 120_000 : 15_000);

  return { refreshGithub, refreshLocal, snapshot, answerer, post, totals, history, name, githubDelay, githubAt: () => github.at, identify, identity: () => (github.id ? { id: github.id, name: github.name } : null) };
}

// ---------- Serving ----------

// Only while a page is open: schedule the next run after the last one ends (no overlap).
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

const lf = (s) => s.replace(/\r\n?/g, '\n');

function contentSecurityPolicy(html) {
  const hash = (tag) => [...html.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g'))]
    .map((m) => `'sha256-${createHash('sha256').update(m[1]).digest('base64')}'`).join(' ');
  return `default-src 'none'; script-src ${hash('script')}; style-src ${hash('style')}; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
}

// Where a server saves and what was fixed at launch, without telling the folders.
const storeKey = ({ saveDir = null, home = null, fixed = {} } = {}) => (saveDir || home
  ? createHash('sha256').update(JSON.stringify([saveDir && resolve(saveDir), home && resolve(home), fixed])).digest('hex').slice(0, 16) : '');

// repos are only those given at startup; the page can choose them by number only.
// ids, version and saveDir let a later start recognize this server (see findRunning).
// Nothing is saved unless saveDir is given. home holds the settings and the key; without it nobody can change settings.
// fixed holds settings given at launch ({ save_numbers: false }), which come before the file.
export function createDashboard({ repo, repos = [repo], ids = repos, version = '', saveDir = null, home = null, fixed = {}, importMs = IMPORT_MS, ...options }) {
  const settings = openSettings(home);
  let key = null;
  try { key = home && loadKey(home); } catch { /* the page is then view only */ }
  const access = createAccess(key);
  const saves = (repoId) => fixed.save_numbers ?? settings.value('save_numbers', repoId);
  // Until the repository is known, one that has it turned off could be this one.
  const countsMain = (repoId) => settings.value('count_main', repoId) && (!!repoId || !settings.anyRepo('count_main', false));
  const readsComments = (repoId) => settings.value('comment_decisions', repoId);
  const store = saveDir ? createUsageStore(saveDir, { priceOf: costOf, checked: PRICES_CHECKED, allowed: ({ repoId, session }) => saves(repoId) && (!session || countsMain(repoId)) }) : null;
  const readAgents = createAgentReader(options.projectsDir ?? projectsDirOf());
  const readMain = createMainReader(options.projectsDir ?? projectsDirOf());
  const clients = new Set();
  const send = (res, event, data) => res.write(`event: ${event}\ndata: ${data}\n\n`);

  const targets = repos.map((path, id) => {
    const collector = createCollector({ ...options, repo: path, readAgents, readMain, store, saves, countsMain, readsComments });
    const viewers = new Set();
    let last = null;
    const list = () => targets.map((t) => t.collector.name());
    const message = (json) => JSON.stringify({ ...JSON.parse(json), repos: list(), repoId: id, githubAt: collector.githubAt() });
    function publish() {
      // The stamp tells an open settings screen that something else has changed the file.
      const json = JSON.stringify({
        ...collector.snapshot(), settings: settings.read().stamp,
        // While it is off, nobody reads an answer written on GitHub, so the page does not ask for one.
        answering: readsComments(collector.identity()?.id),
        answer: answerOf(collector),
      });
      if (json === last) return;
      last = json;
      const data = message(json);
      for (const res of viewers) send(res, 'state', data);
    }
    // Check only the repository a page has selected.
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
    // Records are deleted after a while, so they are saved even when nobody is looking.
    async function collect() {
      await collector.identify();
      await collector.refreshLocal(Infinity);
    }
    return { collector, watch, collect, wanted, publish };
  });

  // The settings come before what the collector knows. A repository not yet known could be one that has it off.
  function answerOf(collector) {
    const id = collector.identity()?.id;
    const on = (name) => settings.value(name, id) && (!!id || !settings.anyRepo(name, false));
    const mine = collector.answerer();
    const off = !on('answer_here') ? 'off' : !on('comment_decisions') ? 'comments' : null;
    return { ...mine, blocked: off ?? mine.blocked };
  }
  const once = createOnce();
  async function sendAnswer(body, target) {
    const { n, text, id, error } = parseAnswer(body);
    if (error) return { error };
    const { blocked } = answerOf(target.collector);
    if (blocked) return { error: blocked };
    const result = await once(id, JSON.stringify([targets.indexOf(target), n, text]), () => target.collector.post(n, text));
    target.publish();
    return result;
  }
  const STATUS = { invalid: 400, mark: 400, off: 409, comments: 409, signin: 409, loading: 409, account: 409, closed: 409 };

  function redeemed(ticket, port) {
    const pageKey = access.redeem(String(ticket), port);
    // The link opens the settings, so the user has now seen them.
    if (pageKey) try { settings.start(); } catch { /* the screen says why it cannot save */ }
    return pageKey;
  }
  // Only a known setting, a value it can have, and the repository the page shows.
  function writeSetting({ key: name, value, scope, ...rest }, repo) {
    const fail = (kind) => { throw Object.assign(new Error(kind), { kind }); };
    if (Object.keys(rest).length || !['all', 'repo'].includes(scope)) fail('invalid');
    if (Object.hasOwn(fixed, name)) fail('fixed');
    if (scope === 'repo' && !repo) fail('repo');
    settings.update((data) => change(data, { key: name, value, repo: scope === 'repo' ? repo : null }));
  }

  const server = createServer(async (req, res) => {
    const headers = {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Resource-Policy': 'same-origin',
    };
    const reply = (code, type, body, extra) => res.writeHead(code, { ...headers, 'Content-Type': `${type}; charset=utf-8`, ...extra }).end(body);
    if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(req.headers.host ?? '')) return reply(403, 'text/plain', 'forbidden host');
    const [path, query] = req.url.split('?');
    const writable = ['/settings', '/unlock', '/answer'].includes(path);
    if (req.method !== 'GET' && !(req.method === 'POST' && writable)) return reply(405, 'text/plain', 'method not allowed', { Allow: writable ? 'GET, POST' : 'GET' });
    if (path === '/') {
      // Browsers hash inline blocks with LF endings, so a CRLF checkout (Windows) must be normalized.
      const html = lf(await readFile(new URL('./index.html', import.meta.url), 'utf8'))
        .replaceAll('{{product}}', PRODUCT).replaceAll('{{productUrl}}', PRODUCT_URL);
      return reply(200, 'text/html', html, { 'Content-Security-Policy': contentSecurityPolicy(html) });
    }
    if (path === '/whoami') return reply(200, 'application/json', JSON.stringify({ app: PRODUCT, version, repos: ids, store: storeKey({ saveDir, home, fixed }), run: access.run }));
    const json = (code, body) => reply(code, 'application/json', JSON.stringify(body), code >= 400 ? { Connection: 'close' } : {});
    if (path === '/unlock' && req.method === 'POST') {
      const { body, refused } = await access.accept(req, { open: true });
      if (refused) return json(refused[0], { error: refused[1] });
      const pageKey = redeemed(body.ticket, req.socket.localPort);
      return pageKey ? json(200, { key: pageKey }) : json(403, { error: 'locked' });
    }
    if (!['/events', '/history', '/settings', '/totals', '/answer'].includes(path)) return reply(404, 'text/plain', 'not found');
    const params = new URLSearchParams(query);
    const id = params.get('repo') ?? '0';
    const target = /^\d+$/.test(id) ? targets[Number(id)] : undefined;
    if (!target) return reply(404, 'text/plain', 'not found');
    if (path === '/settings') {
      const repo = target.collector.identity();
      const view = (proven) => {
        const { data, problem } = settings.read();
        return { repo: repo?.name ?? null, problem, usable: access.usable, unlocked: proven, items: viewOf(data, repo?.id, fixed) };
      };
      if (req.method === 'GET') return json(200, view(access.proven(req)));
      const { body, refused } = await access.accept(req);
      if (refused) return json(refused[0], { error: refused[1] });
      try {
        writeSetting(body, repo);
      } catch (e) {
        return json(e.kind === 'invalid' ? 400 : 409, { error: e.kind ?? 'failed' });
      }
      for (const t of targets) t.publish();
      return json(200, view(true));
    }
    if (path === '/answer') {
      if (req.method !== 'POST') return reply(405, 'text/plain', 'method not allowed', { Allow: 'POST' });
      const { body, refused } = await access.accept(req);
      if (refused) return json(refused[0], { error: refused[1] });
      const result = await sendAnswer(body, target);
      return result.error ? json(STATUS[result.error] ?? 502, { error: result.error }) : json(200, result);
    }
    if (path === '/history') return reply(200, 'application/json', JSON.stringify(target.collector.history(Number(params.get('n')))));

    if (path === '/totals') return reply(200, 'application/json', JSON.stringify(await target.collector.totals(params.get('tz'))));

    res.writeHead(200, { ...headers, 'Content-Type': 'text/event-stream; charset=utf-8' });
    res.write('retry: 2000\n\n');
    target.watch(res);
  });

  const collect = async (list) => {
    for (const target of list) await target.collect().catch(() => {});
  };
  // Once more before stopping: read what is new, then write everything still waiting.
  async function finish() {
    if (!store) return;
    await Promise.race([collect(targets), new Promise((ok) => setTimeout(ok, LAST_SAVE_MS).unref())]);
    store.flush();
  }

  if (store) {
    let timer = null;
    let closed = false;
    // An open page reads the records itself.
    const save = async () => {
      await collect(targets.filter((target) => !target.wanted()));
      if (!closed) timer = setTimeout(save, importMs).unref();
    };
    server.once('listening', save);
    server.once('close', () => {
      closed = true;
      clearTimeout(timer);
      store.flush();
    });
  }

  // The link that lets a browser change settings and send answers, or null when there is no key.
  const link = (url) => key && settingsLink(key, url);
  return { server, clients, finish, link, settings };
}

// The ticket sits behind the #, which browsers do not send, and the page takes it out of the address at once.
export const settingsLink = (key, url) => `${url}#settings&key=${ticketFor(key, Number(new URL(url).port))}`;

export function listen(server, port) {
  return new Promise((ok, fail) => {
    const attempt = (p) => {
      const onError = (e) => (e.code === 'EADDRINUSE' && p < 65535 && p < port + PORT_TRIES ? attempt(p + 1) : fail(e));
      server.once('error', onError);
      server.listen(p, '127.0.0.1', () => {
        server.off('error', onError);
        ok(server.address().port);
      });
    };
    attempt(port);
  });
}

// ---------- Startup ----------

const MESSAGES = {
  en: {
    started: (url) => `${PRODUCT} dashboard: ${url}`,
    repos: 'Repositories: ',
    stop: 'Press Ctrl+C to stop',
    saving: (dir) => `Time, tokens and amounts are saved in: ${dir}`,
    notSaving: 'Saving is off: no numbers are written',
    link: (url) => `To change settings or send answers on the page, open this link (it works once, within an hour): ${url}`,
    first: 'No settings yet. The starting values are in effect.',
    running: (url) => `${PRODUCT} dashboard is already running: ${url}`,
    older: (url) => `An older version of the dashboard is still running at ${url}. Stop that process.`,
    port: '--port must be a number from 0 to 65535',
    usage: (detail) => `Invalid arguments: ${detail}`,
    notRepo: (path) => `Not a Git repository: ${path}`,
    noGit: 'Git was not found. Install it and make sure it is on your PATH.',
    failed: (detail) => `Could not start the dashboard: ${detail}`,
  },
  // ja:start
  ja: {
    started: (url) => `${PRODUCT} ダッシュボード: ${url}`,
    repos: '対象: ',
    stop: '終了は Ctrl+C',
    saving: (dir) => `所要時間・トークン・金額の保存先: ${dir}`,
    notSaving: '保存はオフです(数字を書き込みません)',
    link: (url) => `画面で設定を変えたり答えを送ったりするには、このリンクを開いてください(1回だけ、1時間以内): ${url}`,
    first: '設定はまだありません。最初の値で動いています。',
    running: (url) => `${PRODUCT} ダッシュボードは起動済みです: ${url}`,
    older: (url) => `古い版のダッシュボードが ${url} で動いています。そのプロセスを終了してください。`,
    port: '--port は 0 から 65535 の数で指定してください',
    usage: (detail) => `引数が正しくありません: ${detail}`,
    notRepo: (path) => `Gitのリポジトリではありません: ${path}`,
    noGit: 'Gitが見つかりません。インストールして、PATHを通してください。',
    failed: (detail) => `ダッシュボードを起動できません: ${detail}`,
  },
  // ja:end
};
export { MESSAGES };

// The terminal language follows the POSIX locale variables; Windows without them uses the system locale.
export function terminalLanguage(env = process.env, platform = process.platform, system = () => Intl.DateTimeFormat().resolvedOptions().locale) {
  const locale = env.LC_ALL || env.LC_MESSAGES || env.LANG || (platform === 'win32' ? system() : '');
  return /^ja(?![a-z])/i.test(locale) ? 'ja' : 'en';
}

// Where the numbers are saved, or null when saving is off. Arguments come before the environment.
export function saveDirOf(values = {}, env = process.env) {
  if (values['no-save'] || (!values['save-dir'] && env.BANTO_NO_SAVE)) return null;
  const dir = values['save-dir'] || env.BANTO_SAVE_DIR || join(homeOf(env), 'usage');
  return resolve(dir.replace(/^~(?=$|[\\/])/, homedir()));
}

// Whether saving was decided at launch. BANTO_SAVE_DIR only names the folder, so the setting still counts.
export function fixedOf(values = {}, env = process.env) {
  if (saveDirOf(values, env) === null) return { save_numbers: false };
  return values['save-dir'] ? { save_numbers: true } : {};
}

export const openCommand = (platform, url) => {
  if (platform === 'darwin') return ['open', [url]];
  // "start" is built into cmd; its first quoted argument is a window title, so pass an empty one.
  if (platform === 'win32') return ['cmd', ['/c', 'start', '', url]];
  return ['xdg-open', [url]];
};

// Reads /whoami from a local port. Anything that is not a Banto dashboard gives null.
const probe = (port) => new Promise((ok) => {
  const req = get({ host: '127.0.0.1', port, path: '/whoami' }, (res) => {
    let body = '';
    res.on('data', (chunk) => {
      body += chunk;
      if (body.length > 64 * 1024) req.destroy();
    });
    res.on('end', () => {
      try {
        const info = JSON.parse(body);
        ok(res.statusCode === 200 && info.app === PRODUCT && Array.isArray(info.repos) ? { ...info, port } : null);
      } catch {
        ok(null);
      }
    });
  });
  const timer = setTimeout(() => req.destroy(), PROBE_MS);
  req.on('error', () => {});
  req.on('close', () => {
    clearTimeout(timer);
    ok(null);
  });
});

// Looks where listen() could have put a dashboard for a server that already shows all these repositories.
// Returns { url } for the same version, { older } for another version, or {}.
export async function findRunning(port, ids, version, places) {
  if (!port) return {};
  const ports = Array.from({ length: PORT_TRIES + 1 }, (_, i) => port + i).filter((p) => p <= 65535);
  const found = (await Promise.all(ports.map(probe))).filter((s) => s && ids.every((id) => s.repos.includes(id)));
  const link = (s) => {
    const at = s.repos.indexOf(ids[0]);
    return `http://127.0.0.1:${s.port}/${at ? `?repo=${at}` : ''}`;
  };
  // A server of this version that saves elsewhere (or not at all) is neither reused nor called older.
  const same = found.find((s) => s.version === version && s.store === storeKey(places));
  if (same) return { url: link(same) };
  const older = found.find((s) => s.version !== version);
  return older ? { older: link(older) } : {};
}

// Identifies the code on disk, so that an updated plugin does not defer to the old server.
export const codeVersion = () => createHash('sha256')
  .update(['server.mjs', 'usage.mjs', 'pm.mjs', 'totals.mjs', 'access.mjs', 'answer.mjs', 'index.html', '../comments.mjs', '../settings.mjs', '../files.mjs', '../gh.mjs'].map((f) => lf(readFileSync(new URL(f, import.meta.url), 'utf8'))).join('\0'))
  .digest('hex').slice(0, 16);

// Terminal columns of a label; CJK characters take two.
const columns = (text) => [...text].reduce((n, c) => n + (c.codePointAt(0) > 0x2e7f ? 2 : 1), 0);

async function main(msg) {
  let values;
  let positionals;
  try {
    ({ values, positionals } = util.parseArgs({
      allowPositionals: true,
      options: {
        port: { type: 'string', default: '4777' }, open: { type: 'boolean', default: false },
        'save-dir': { type: 'string' }, 'no-save': { type: 'boolean', default: false },
      },
    }));
  } catch (e) {
    throw new Error(msg.usage(e.message));
  }
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(msg.port);
  const repos = [];
  const ids = [];
  for (const arg of positionals.length ? positionals : ['.']) {
    const target = resolve(arg);
    const git = async (cwd, ...args) => (await exec('git', args, cwd)).trim();
    const repo = await git(target, 'rev-parse', '--show-toplevel')
      .catch((e) => { throw new Error(e.kind === 'git-missing' ? msg.noGit : msg.notRepo(target)); });
    if (repos.includes(repo)) continue;
    repos.push(repo);
    // The shared Git directory is the same from every worktree of a repository.
    ids.push(resolve(repo, await git(repo, 'rev-parse', '--git-common-dir')));
  }
  const open = (url) => {
    if (values.open) execFile(...openCommand(process.platform, url), () => {});
  };
  const version = codeVersion();
  const saveDir = saveDirOf(values);
  const places = { saveDir, home: homeOf(), fixed: fixedOf(values) };
  const running = await findRunning(port, ids, version, places);
  if (running.url) {
    console.log(msg.running(running.url));
    try { console.log(msg.link(settingsLink(loadKey(places.home), running.url))); } catch { /* the page says it is view only */ }
    return open(running.url);
  }
  const dashboard = createDashboard({ repos, ids, version, ...places });
  const actual = await listen(dashboard.server, port)
    .catch((e) => { throw new Error(msg.failed(e.message)); });
  // Write what is still waiting before stopping.
  for (const [signal, number] of [['SIGINT', 2], ['SIGTERM', 15], ['SIGHUP', 1]]) {
    // A second signal ends it at once; writes are atomic, so nothing is left half done.
    process.once(signal, () => dashboard.finish().finally(() => process.exit(128 + number)));
  }
  const url = `http://127.0.0.1:${actual}/`;
  console.log(`${msg.started(url)}\n${msg.repos}${repos.join(`\n${' '.repeat(columns(msg.repos))}`)}\n${saveDir && (places.fixed.save_numbers ?? dashboard.settings.value('save_numbers')) ? msg.saving(saveDir) : msg.notSaving}`);
  if (!dashboard.settings.read().exists) console.log(msg.first);
  const link = dashboard.link(url);
  if (link) console.log(msg.link(link));
  console.log(msg.stop);
  if (running.older) console.log(msg.older(running.older));
  open(url);
}

// Older versions have no import.meta.main; say so instead of doing nothing.
if (import.meta.main === undefined) {
  console.error(`The ${PRODUCT} dashboard needs Node.js 22.18+ or 24.2+ (this is ${process.versions.node}).`);
  process.exitCode = 1;
} else if (import.meta.main) {
  main(MESSAGES[terminalLanguage()]).catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
