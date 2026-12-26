// The state the page shows, built from GitHub and the agents.
// "What happens next", from what is running now and the dependencies only (no time estimates).
// Returns kinds and issue numbers; the page turns them into sentences in the chosen language.
import { decisionsOf, decisionLines, reviewsOf } from '../comments.mjs';
import { TOGETHER_MS, ACTIVITY_KEPT, CRITERION_CHARS, DECISIONS_KEPT, ISSUE_LIMIT, ACTIVE_MS, RECENT_MS, CONTEXT_LARGE, CONTEXT_SHOWN_MS } from './config.mjs';
import { issueOfBranch, clip, plainText, askOf, statusOf, countChecks, criteriaOf, todoOf, ciState } from './judge.mjs';
import { usageOf, PRICES_CHECKED } from './prices.mjs';
import { holds, limitHits } from './quota.mjs';
import { quietAfter, typicalOf, overOf, stuckOf, mostImportant } from './stuck.mjs';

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

  // Stopped by a usage limit: not said to be going on.
  const held = running.filter((i) => i.limited);
  if (held.length) say('limited', held);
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
  const going = running.filter((i) => !i.limited);
  if (!lines.length) say(going.length ? 'running' : 'nothing', going);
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
export function shares(issues, agents, main) {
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

export function buildState({ issues = [], prs = [], worktrees = [], agents = [], comments = [], olderMark = null, readsComments = true, main = [], mainReading = false, pmContext = null, mainLimits = [], showLimits = true, ciRepeats = new Set(), now = Date.now() }) {
  const sizeOf = (tokens) => (tokens ? { tokens, large: tokens >= CONTEXT_LARGE } : null);
  const isRoadmap = (i) => i.labels?.some((l) => l.name === 'roadmap');
  const roadmap = issues.find((i) => isRoadmap(i) && i.state === 'OPEN') ?? issues.find(isRoadmap);
  const stateById = new Map(issues.map((i) => [i.number, i.state]));
  // With the display of usage limits off (showLimits false), an agent a limit stopped is told apart from no other.
  const replies = [...agents, ...mainLimits];
  const agentList = agents.map((a) => {
    // A later agent on the same issue has taken over, so the quiet one is not reported.
    const replaced = agents.some((b) => b !== a && b.issue === a.issue && (b.spans?.[0]?.[0] ?? 0) > a.lastAt);
    const open = stateById.get(a.issue) === 'OPEN';
    const limit = showLimits && a.limit;
    const limited = !a.ended && !replaced && open && holds(limit, replies, now);
    // Once the limit is lifted, the wait for it does not count as being quiet.
    const quiet = now - Math.max(a.lastAt, limit?.resetsAt <= now ? limit.resetsAt : 0);
    // Stopped by a limit, it works again only when something is written after that line.
    const wait = quietAfter(a);
    const active = !a.ended && !limited && (!limit || a.lastAt > limit.at + 5000) && now - a.lastAt < wait;
    const stalled = !a.ended && !limited && !active && quiet >= wait && quiet < RECENT_MS && !replaced && open;
    // Waiting on a usage limit is not being stuck, whether or not the limit is shown.
    const held = !a.ended && holds(a.limit, replies, now);
    return { ...a, replaced, active, stalled, limited, held };
  }).sort((a, b) => b.lastAt - a.lastAt);
  const hits = showLimits ? limitHits(agentList, mainLimits, now) : [];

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
      agentActive: mine.some((a) => a.active || a.stalled || a.limited),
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
      stuck: null,
      limited: mine.some((a) => a.limited),
      agents: [],
      usage: usageOf(mine),
    };
  });
  // Why each running agent may be stuck. What is about the whole issue is said of its latest agent only.
  const typical = typicalOf(items);
  for (const i of items) {
    const mine = agentList.filter((a) => a.issue === i.n);
    const latest = mine.find((a) => (a.active || a.stalled) && !a.held);
    const whole = i.status !== 'done' && i.status !== 'dropped';
    for (const a of mine) {
      a.stuck = a.held || !(a.active || a.stalled) || !whole ? null : stuckOf({
        since: a.stalled ? a.lastAt : null,
        failures: a.failures,
        ci: a === latest && !!i.pr && ciRepeats.has(i.pr.n),
        over: a === latest ? overOf(i.usage, typical) : null,
      });
    }
    i.stuck = mostImportant(mine.map((a) => a.stuck));
    i.agents = mine.map(({ model, lastAt, activity, active, stalled, limited, stuck, context }) => ({ model, lastAt, activity, active, stalled, limited, stuck, context: active || stalled ? sizeOf(context) : null }));
  }
  const stacks = stacksOf(items, open);
  for (const i of items) i.stack = stacks.get(i.n) ?? null;

  const shown = agentList.filter((a) => a.active || a.stalled || a.limited);
  const alerts = [
    ...hits.map((h) => ({ key: `limit:${h.type}:${h.resetsAt ?? h.at}`, kind: 'limit', type: h.type, resetsAt: h.resetsAt })),
    ...items.filter((i) => i.status === 'owner').map((i) => ({ key: `owner:${i.n}`, kind: 'owner', n: i.n, title: i.title })),
    ...items.filter((i) => i.review).map((i) => ({ key: `review:${i.review.id}`, kind: 'owner', n: i.n, title: i.title })),
    ...items.filter((i) => i.pr?.ci === 'failure').map((i) => ({ key: `ci:${i.pr.n}:${i.pr.head}`, kind: 'ci', n: i.n, pr: i.pr.n })),
    // Each reason is announced once for an agent.
    ...shown.filter((a) => a.stuck).map((a) => ({ key: `stall:${a.id}:${a.stuck.why}`, kind: 'stall', n: a.issue, stuck: a.stuck })),
  ];

  const counted = items.filter((i) => i.status !== 'dropped');
  const { tied, pm } = shares(issues, agentList, main);
  const activity = recentActivity(issues, prs);

  return {
    roadmap: roadmap ? { n: roadmap.number, title: roadmap.title, url: roadmap.url } : null,
    progress: { done: counted.filter((i) => i.status === 'done').length, total: counted.length },
    issues: items,
    agents: shown.map(({ id, issue, model, lastAt, activity, stalled, limited, stuck, context }) => ({ id, issue, model, lastAt, activity, stalled, limited, stuck, context: sizeOf(context) })),
    limits: hits,
    showLimits,
    next: nextSteps(items),
    alerts,
    pricesChecked: PRICES_CHECKED,
    totals: usageOf(tied),
    // The main conversation's share: an estimate, and apart from the agents' numbers.
    pm: usageOf(pm),
    pmReading: mainReading,
    pmContext: pmContext && now - pmContext.at < CONTEXT_SHOWN_MS ? { ...sizeOf(pmContext.tokens), at: pmContext.at } : null,
    activity,
    decisions: recordsOf(comments, issues, prs, olderMark),
  };
}
