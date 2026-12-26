import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCollector } from './collect.mjs';
import { costOf, costPartsOf, usageOf } from './prices.mjs';
import { bucketsOf, buildTotals, countsArgs, dayIn, median, parseCounts, splitByDay } from './totals.mjs';

const at = (iso) => Date.parse(iso);
const response = (cost) => ({ model: 'claude-sonnet-5-6', input: 100, output: 10, cacheRead: 0, cacheWrite: 0, cost });
const agent = (issue, spans, ...costs) => ({ issue, spans, usage: new Map(costs.map((cost, i) => [`${issue}-${spans[0]?.[0]}-${i}`, response(cost)])) });
const issue = (number, state = 'CLOSED', closedAt = '2026-12-02T03:00:00Z') => ({ number, title: `Issue ${number}`, state, stateReason: state === 'CLOSED' ? 'COMPLETED' : '', closedAt, labels: [] });
const tools = { usageOf, costOf, costPartsOf };

test('a day is the reader\'s calendar day', () => {
  const late = at('2026-12-01T16:00:00Z');
  assert.equal(dayIn('UTC')(late), '2026-12-01');
  assert.equal(dayIn('Asia/Tokyo')(late), '2026-12-02');
  assert.match(dayIn('no/such')(late), /^2026-12-0[12]$/);
});

test('an amount is divided among days by the time spent on each', () => {
  const day = dayIn('UTC');
  assert.deepEqual([...splitByDay(4, [[at('2026-12-01T23:00:00Z'), at('2026-12-02T02:00:00Z')], [at('2026-12-03T10:00:00Z'), at('2026-12-03T11:00:00Z')]], day)],
    [['2026-12-01', 1], ['2026-12-02', 2], ['2026-12-03', 1]]);
  const instant = at('2026-12-01T10:00:00Z');
  assert.deepEqual([...splitByDay(3, [[instant, instant]], day)], [['2026-12-01', 3]]);
  assert.deepEqual([...splitByDay(3, [], day)], []);
});

test('empty days stay as zero, and a long period is shown by week', () => {
  const none = new Map();
  const short = bucketsOf({ done: new Map([['2026-12-01', 2]]), agents: new Map([['2026-12-03', 1]]), pm: none }, '2026-12-04');
  assert.equal(short.unit, 'day');
  assert.deepEqual(short.list.map((b) => [b.start, b.done, b.agents]),
    [['2026-12-01', 2, 0], ['2026-12-02', 0, 0], ['2026-12-03', 0, 1], ['2026-12-04', 0, 0]]);
  const long = bucketsOf({ done: new Map([['2026-10-01', 1], ['2026-10-02', 1]]), agents: none, pm: none }, '2026-12-27');
  assert.equal(long.unit, 'week');
  assert.equal(long.list[0].start, '2026-09-28');
  assert.equal(long.list[0].done, 2);
  assert.equal(long.list.at(-1).start, '2026-12-21');
  assert.deepEqual(bucketsOf({ done: none, agents: none, pm: none }, '2026-12-27'), { unit: 'day', list: [] });
});

test('the middle value', () => {
  assert.equal(median([]), null);
  assert.equal(median([5, 1, 3]), 3);
  assert.equal(median([4, 1, 3, 2]), 2.5);
});

test('totals add agents and the PM for amounts, but never their times', () => {
  const agents = [
    agent(1, [[at('2026-12-01T10:00:00Z'), at('2026-12-01T10:10:00Z')]], 1),
    agent(2, [[at('2026-12-02T10:00:00Z'), at('2026-12-02T10:30:00Z')]], 3),
    agent(3, [[at('2026-12-02T11:00:00Z'), at('2026-12-02T11:05:00Z')]], 9), // still open
  ];
  const pm = [{ spans: [[at('2026-12-01T09:00:00Z'), at('2026-12-01T12:00:00Z')]], usage: new Map([['pm', response(2)]]) }];
  const issues = [issue(1), issue(2), issue(3, 'OPEN'), issue(4)]; // #4 has no record
  const totals = buildTotals({ issues, agents, pm, counts: { done: 3, merged: 7 }, timeZone: 'UTC', now: at('2026-12-02T12:00:00Z') }, tools);
  assert.equal(totals.done, 3);
  assert.equal(totals.merged, 7);
  assert.equal(totals.cost, 15);
  assert.equal(totals.tokens, 440);
  // By kind, the amounts still add up to the total, also where a saved amount differs from today's price.
  assert.deepEqual(totals.kinds.map((k) => [k.kind, k.tokens]), [['cacheRead', 0], ['cacheWrite', 0], ['output', 40], ['input', 400]]);
  assert.ok(Math.abs(totals.kinds.reduce((sum, k) => sum + k.cost, 0) - 15) < 1e-9);
  assert.equal(totals.agents.activeMs, 45 * 60_000);
  assert.equal(totals.agentCount, 3);
  assert.equal(totals.since, at('2026-12-01T09:00:00Z'));
  assert.deepEqual(totals.perIssue, { cost: 2, costCount: 2, time: 20 * 60_000, timeCount: 2 });
  assert.deepEqual(totals.top.map((i) => i.n), [3, 2, 1]);
  assert.deepEqual(totals.days.list, [{ start: '2026-12-01', done: 0, agents: 1, pm: 2 }, { start: '2026-12-02', done: 3, agents: 12, pm: 0 }]);
  assert.equal(totals.days.short, null);
});

test('totals of a repository with nothing, and with a list shorter than GitHub\'s counts', () => {
  const nothing = buildTotals({ timeZone: 'UTC' }, tools);
  assert.deepEqual([nothing.done, nothing.cost, nothing.tokens, nothing.since, nothing.days.list, nothing.top], [0, null, 0, null, [], []]);
  assert.equal(nothing.counted, false);
  const short = buildTotals({ issues: [issue(1)], counts: { done: 500, merged: 0 }, timeZone: 'UTC' }, tools);
  assert.equal(short.done, 500);
  assert.equal(short.days.short, 1);
});

test('GitHub\'s counts are asked with the repository and without dropped issues or the roadmap', () => {
  const args = countsArgs('someone/thing');
  assert.ok(args.includes('owner=someone') && args.includes('name=thing'));
  assert.match(args.at(-1), /repo:someone\/thing is:issue is:closed -reason:"not planned" -reason:duplicate -label:roadmap/);
  assert.deepEqual(parseCounts('{"data":{"search":{"issueCount":3},"repository":{"pullRequests":{"totalCount":2}}}}'), { done: 3, merged: 2 });
  assert.equal(parseCounts('{"errors":[]}'), null);
});

test('counts are asked only for the summary, used again for a while, and closed issues only when the list is short', async () => {
  const calls = [];
  let done = 2;
  const run = async (cmd, args) => {
    const a = args.join(' ');
    calls.push(a);
    if (a.startsWith('repo view')) return JSON.stringify({ nameWithOwner: 'someone/thing' });
    if (a.startsWith('api graphql')) return JSON.stringify({ data: { search: { issueCount: done }, repository: { pullRequests: { totalCount: 1 } } } });
    if (a.startsWith('issue list --state closed')) return JSON.stringify([issue(1), issue(2)]);
    if (a.startsWith('issue list')) return JSON.stringify([issue(1)]);
    if (a.startsWith('pr list')) return '[]';
    if (a.startsWith('api user')) return 'someone\n';
    if (a.includes('issues/comments')) return '[[]]';
    return '4000';
  };
  const collector = createCollector({ repo: '/thing', run, readAgents: async () => [], readMain: async () => [] });
  await collector.refreshGithub();
  assert.ok(!calls.some((c) => c.startsWith('api graphql')));
  const first = await collector.totals('UTC');
  await collector.totals('UTC');
  assert.equal(calls.filter((c) => c.startsWith('api graphql')).length, 1);
  assert.equal(calls.filter((c) => c.startsWith('issue list --state closed')).length, 1);
  assert.equal(first.done, 2);
  assert.equal(first.days.short, null);
});

test('what a setting turns off is left out of the totals: the PM, and saved numbers', async () => {
  const run = async (cmd, args) => {
    const a = args.join(' ');
    if (a.startsWith('repo view')) return JSON.stringify({ nameWithOwner: 'someone/thing', id: 'R_1' });
    if (a.startsWith('issue list')) return JSON.stringify([issue(1)]);
    if (a.startsWith('pr list') || a.includes('issues/comments')) return '[]';
    if (cmd === 'git') return '';
    return '4000';
  };
  const spans = [[at('2026-12-01T10:00:00Z'), at('2026-12-01T10:10:00Z')]];
  const agents = [{ ...agent(1, spans, 1), id: 'agent-a', lastAt: spans[0][1] }, { ...agent(1, [[spans[0][0] + 1, spans[0][1]]], 4), id: 'saved-b', saved: true, lastAt: spans[0][1] }];
  const on = { save: true, main: true };
  const store = { combine: () => agents, combineMain: (_, main) => main, failed: () => false };
  const collector = createCollector({
    repo: '/thing', run, store, saves: () => on.save, countsMain: () => on.main,
    readAgents: async () => [], readMain: async () => [],
  });
  await collector.refreshGithub();
  await collector.refreshLocal(Infinity);
  const before = await collector.totals('UTC');
  assert.deepEqual([before.cost, before.saving, before.countingMain], [5, true, true]);
  Object.assign(on, { save: false, main: false });
  const after = await collector.totals('UTC');
  assert.deepEqual([after.cost, after.saving, after.countingMain, after.pm], [1, false, false, null]);
});
