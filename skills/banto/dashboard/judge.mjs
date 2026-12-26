// Judgements (pure functions): issues, acceptance criteria, status, worktrees, briefs.
// ---------- Judgements (pure functions) ----------
import { REQUEST_HEADING, questionParts, nameAndResult } from '../comments.mjs';
import { ISSUE_BRANCH, CRITERION_CHARS, CRITERIA_SHOWN, TODO_SHOWN, BACKGROUND_LINES, BACKGROUND_CHARS, CHOICE_CHARS } from './config.mjs';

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
export const slashes = (s) => s.replace(/\\+/g, '/');

// The ways a brief or a record may spell one path. Drive paths ignore case, and Git Bash writes C:/x as /c/x.
function pathForms(path) {
  const p = slashes(path);
  const drive = /^([a-z]):\//i.exec(p);
  if (!drive) return { fold: false, forms: [...new Set([p, p.replace(/^\/private\//, '/')])] };
  return { fold: true, forms: [p.toLowerCase(), `/${drive[1]}/${p.slice(3)}`.toLowerCase()] };
}

// Position of the first mention of a path in text that already uses slashes, or Infinity.
// A path ending in "/" matches anything below it; others must not continue into a longer name.
export function pathAt(text, path) {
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

export const clip = (s, max = 100) => {
  const line = String(s).split('\n')[0].trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};
