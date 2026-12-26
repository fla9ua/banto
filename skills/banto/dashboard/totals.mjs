// The repository's numbers so far, for the summary dialog. Pure functions: the server fetches, these add up.

const DAYS_BY_DAY = 42; // a longer period is shown by week
const TOP_SHOWN = 5;
const DAY_MS = 86_400_000;

export const isDone = (i) => i.state === 'CLOSED' && !['NOT_PLANNED', 'DUPLICATE'].includes(i.stateReason) &&
  !i.labels?.some((l) => l.name === 'roadmap');

// GitHub's own numbers, which no list limit can cut short.
export const COUNTS_QUERY = 'query($done: String!, $owner: String!, $name: String!) { search(query: $done, type: ISSUE) { issueCount } repository(owner: $owner, name: $name) { pullRequests(states: MERGED) { totalCount } } }';
export function countsArgs(nameWithOwner) {
  const [owner, name] = nameWithOwner.split('/');
  const done = `repo:${nameWithOwner} is:issue is:closed -reason:"not planned" -reason:duplicate -label:roadmap`;
  return ['api', 'graphql', '-f', `query=${COUNTS_QUERY}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-f', `done=${done}`];
}
export function parseCounts(json) {
  const { data } = JSON.parse(json);
  const done = data?.search?.issueCount;
  const merged = data?.repository?.pullRequests?.totalCount;
  return Number.isInteger(done) && Number.isInteger(merged) ? { done, merged } : null;
}

// Gives the calendar day ("2026-12-27") of a time in the reader's time zone.
export function dayIn(timeZone) {
  let format;
  try {
    format = new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || undefined, year: 'numeric', month: '2-digit', day: '2-digit' });
  } catch {
    format = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' });
  }
  return (ms) => format.format(ms);
}

const addDays = (day, n) => new Date(Date.parse(day) + n * DAY_MS).toISOString().slice(0, 10);
const mondayOf = (day) => addDays(day, -((new Date(day).getUTCDay() + 6) % 7));

// The share of an amount that falls on each day, by the time spent on it. Without any length, all of it
// goes to the day it happened.
export function splitByDay(value, spans, dayOf) {
  const parts = new Map();
  const total = spans.reduce((sum, [from, to]) => sum + (to - from), 0);
  if (!total) {
    if (spans.length) parts.set(dayOf(spans[0][0]), value);
    return parts;
  }
  for (let [from, to] of spans) {
    while (from < to) {
      const day = dayOf(from);
      let end = to;
      if (dayOf(to) !== day) {
        // The first moment of the next day.
        let [low, high] = [from, Math.min(to, from + 2 * DAY_MS)];
        while (high - low > 1) {
          const middle = Math.floor((low + high) / 2);
          if (dayOf(middle) === day) low = middle;
          else high = middle;
        }
        end = high;
      }
      parts.set(day, (parts.get(day) ?? 0) + (value * (end - from)) / total);
      from = end;
    }
  }
  return parts;
}

export function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
}

// Every day (or week) from the first one to today; those with nothing are zero.
export function bucketsOf({ done, agents, pm }, today) {
  const known = [done, agents, pm].flatMap((m) => [...m.keys()]).sort();
  if (!known.length) return { unit: 'day', list: [] };
  const [first, last] = [known[0], known.at(-1) > today ? known.at(-1) : today];
  const unit = (Date.parse(last) - Date.parse(first)) / DAY_MS >= DAYS_BY_DAY ? 'week' : 'day';
  const [step, startOf] = unit === 'week' ? [7, mondayOf] : [1, (day) => day];
  const list = new Map();
  for (let day = startOf(first); day <= last; day = addDays(day, step)) list.set(day, { start: day, done: 0, agents: 0, pm: 0 });
  for (const [kind, map] of Object.entries({ done, agents, pm })) {
    for (const [day, value] of map) list.get(startOf(day))[kind] += value;
  }
  return { unit, list: [...list.values()] };
}

// Amounts by day of some agents or conversations; each response counts once.
function costByDay(items, costOf, dayOf) {
  const days = new Map();
  const seen = new Set();
  for (const item of items) {
    let cost = 0;
    for (const [id, row] of item.usage ?? []) {
      if (seen.has(id)) continue;
      seen.add(id);
      cost += row.cost ?? costOf(row) ?? 0;
    }
    if (!cost) continue;
    for (const [day, part] of splitByDay(cost, item.spans ?? [], dayOf)) days.set(day, (days.get(day) ?? 0) + part);
  }
  return days;
}

// Tokens and amounts by kind of token. An amount saved at an older price keeps its total and is
// divided in the proportions of today's prices.
function byKind(items, { costOf, costPartsOf }) {
  const kinds = Object.fromEntries(['cacheRead', 'cacheWrite', 'output', 'input', 'search'].map((k) => [k, { tokens: 0, cost: 0 }]));
  const seen = new Set();
  for (const item of items) {
    for (const [id, row] of item.usage ?? []) {
      if (seen.has(id)) continue;
      seen.add(id);
      for (const [kind, sum] of Object.entries(kinds)) sum.tokens += row[kind] ?? 0;
      const cost = row.cost ?? costOf(row);
      const parts = cost && costPartsOf(row);
      const whole = parts ? Object.values(parts).reduce((sum, part) => sum + part, 0) : 0;
      if (whole) for (const [kind, sum] of Object.entries(kinds)) sum.cost += (parts[kind] * cost) / whole;
    }
  }
  return Object.entries(kinds).filter(([kind, sum]) => kind !== 'search' || sum.cost).map(([kind, sum]) => ({ kind, ...sum }));
}

const tokensOf = (usage) => (usage?.models ?? []).reduce((sum, m) => sum + m.input + m.output + m.cacheRead + m.cacheWrite, 0);

// agents: this repository's agents. pm: the main conversations' share of it. closed: the closed issues
// the days are counted from. counts: GitHub's numbers, or null when they could not be had.
export function buildTotals({ issues = [], prs = [], closed = issues, agents = [], pm = [], counts = null, timeZone, now = Date.now() }, { usageOf, costOf, costPartsOf }) {
  const dayOf = dayIn(timeZone);
  const agentsUsage = usageOf(agents);
  const pmUsage = usageOf(pm);
  const known = [agentsUsage, pmUsage].filter((u) => u && u.cost !== null);
  const recorded = [...agents, ...pm].flatMap((a) => (a.spans ?? []).map(([from]) => from));

  // Per issue, from agents alone; issues without a record or an amount are left out, not counted as zero.
  const byIssue = new Map();
  for (const a of agents) byIssue.set(a.issue, [...(byIssue.get(a.issue) ?? []), a]);
  const perIssue = issues.flatMap((i) => {
    const usage = usageOf(byIssue.get(i.number) ?? []);
    return usage ? [{ n: i.number, title: i.title, done: isDone(i), usage }] : [];
  });
  const priced = (i) => i.usage.models.length && !i.usage.unpriced;
  const costs = perIssue.filter((i) => i.done && priced(i)).map((i) => i.usage.cost);
  const times = perIssue.filter((i) => i.done && i.usage.activeMs).map((i) => i.usage.activeMs);

  const listed = closed.filter(isDone);
  const doneDays = new Map();
  for (const i of listed) {
    const at = Date.parse(i.closedAt);
    if (Number.isFinite(at)) doneDays.set(dayOf(at), (doneDays.get(dayOf(at)) ?? 0) + 1);
  }
  const { unit, list } = bucketsOf({ done: doneDays, agents: costByDay(agents, costOf, dayOf), pm: costByDay(pm, costOf, dayOf) }, dayOf(now));
  const done = Math.max(counts?.done ?? 0, listed.length);

  return {
    done,
    merged: counts?.merged ?? prs.filter((p) => p.mergedAt).length,
    counted: !!counts,
    cost: known.length ? known.reduce((sum, u) => sum + u.cost, 0) : null,
    unpriced: [agentsUsage, pmUsage].some((u) => u?.unpriced),
    tokens: tokensOf(agentsUsage) + tokensOf(pmUsage),
    kinds: byKind([...agents, ...pm], { costOf, costPartsOf }),
    agents: agentsUsage,
    pm: pmUsage,
    agentCount: agents.filter((a) => a.usage?.size || a.spans?.length).length,
    since: recorded.length ? Math.min(...recorded) : null,
    perIssue: { cost: median(costs), costCount: costs.length, time: median(times), timeCount: times.length },
    top: perIssue.filter((i) => i.usage.cost !== null).sort((a, b) => b.usage.cost - a.usage.cost).slice(0, TOP_SHOWN)
      .map((i) => ({ n: i.n, title: i.title, cost: i.usage.cost, unpriced: i.usage.unpriced })),
    // short: the days are counted from fewer done issues than there are.
    days: { unit, list, short: listed.length < done ? listed.length : null },
  };
}
