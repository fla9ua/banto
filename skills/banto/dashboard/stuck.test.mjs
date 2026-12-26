import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addRow, newRecord } from './records.mjs';
import { repeatedFailures, quietAfter, trackCi, typicalOf, overOf, stuckOf, mostImportant } from './stuck.mjs';
import { buildState } from './state.mjs';

const NOW = Date.parse('2026-01-02T00:00:00Z');
const MIN = 60_000;
const at = (min) => new Date(NOW - min * MIN).toISOString();

let calls = 0;
// One command and its result.
const run = (command, failed, min = 1) => {
  const id = `c${++calls}`;
  return [
    { type: 'assistant', timestamp: at(min), message: { id: `m${id}`, content: [{ type: 'tool_use', id, name: 'Bash', input: { command, description: 'd' } }] } },
    { type: 'user', timestamp: at(min), message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: failed, content: 'OUTPUT-SECRET' }] } },
  ];
};
const record = (...pairs) => pairs.flat().reduce(addRow, newRecord());

test('the same command failing again and again is noticed, and a success clears it', () => {
  const fail = () => run('npm test', true);
  assert.equal(repeatedFailures(record(fail(), fail()).commands), 0);
  // Other commands in between do not break the run.
  const three = record(fail(), run('git status', false), fail(), run('ls', false), fail());
  assert.equal(repeatedFailures(three.commands), 3);
  assert.equal(repeatedFailures(record(fail(), fail(), run('npm test', false), fail()).commands), 0);
  assert.equal(repeatedFailures(record(run('a', true), run('b', true), run('c', true)).commands), 0);
  // Left behind long ago, it is forgotten.
  const moved = record(fail(), fail(), fail(), Array.from({ length: 10 }, (_, i) => run(`step ${i}`, false)).flat());
  assert.equal(repeatedFailures(moved.commands), 0);
  // Neither the command nor its output is kept in what is counted.
  assert.doesNotMatch(JSON.stringify([...three.commands.failed]), /npm|SECRET/);
});

test('CI counts as failing on and on only after two commits in a row', () => {
  const seen = new Map();
  const pr = (head, conclusion) => [{ number: 5, state: 'OPEN', headRefOid: head, statusCheckRollup: [{ status: conclusion ? 'COMPLETED' : 'IN_PROGRESS', conclusion }] }];
  const now = (head, conclusion) => trackCi(seen, pr(head, conclusion)).has(5);
  assert.deepEqual([now('a', 'FAILURE'), now('a', 'FAILURE'), now('b', null), now('b', 'FAILURE')], [false, false, false, true]);
  assert.deepEqual([now('c', 'SUCCESS'), now('d', 'FAILURE')], [false, false]);
  trackCi(seen, []);
  assert.equal(seen.size, 0);
});

const usage = (minutes, cost, model = 'claude-sonnet-x') => ({ activeMs: minutes * MIN, cost, unpriced: false, models: [{ model, cost }] });
const done = (n, ...args) => Array.from({ length: n }, () => ({ status: 'done', usage: usage(...args) }));

test('time and cost are compared only with enough finished issues of the same model', () => {
  assert.equal(overOf(usage(500, 90), typicalOf(done(4, 20, 2))), null);
  const typical = typicalOf([...done(5, 20, 2), ...done(1, 1, 0.1, 'claude-opus-x')]);
  assert.deepEqual(overOf(usage(70, 2), typical), { why: 'time', ratio: 3.5 });
  assert.deepEqual(overOf(usage(20, 8), typical), { why: 'cost', ratio: 4 });
  // Three times as much, but too little more to matter; and another model is not compared.
  assert.equal(overOf(usage(45, 6), typical), null);
  assert.equal(overOf(usage(500, 90, 'claude-opus-x'), typical), null);
});

test('one reason per agent, the most pressing first', () => {
  const over = { why: 'cost', ratio: 4 };
  assert.deepEqual(stuckOf({ since: 1, failures: 3, ci: true, over }), { why: 'quiet', since: 1 });
  assert.deepEqual(stuckOf({ failures: 3, ci: true, over }), { why: 'fail', count: 3 });
  assert.deepEqual(stuckOf({ ci: true, over }), { why: 'ci' });
  assert.equal(stuckOf({ over }), over);
  assert.equal(stuckOf({}), null);
  assert.equal(mostImportant([null, over, { why: 'ci' }]).why, 'ci');
});

test('a call in flight is waited for longer, and a wait on a usage limit is not being stuck', () => {
  assert.ok(quietAfter({ open: true }) > quietAfter({ open: false }));
  const issue = { number: 1, title: 't', state: 'OPEN', labels: [], body: '', url: 'u' };
  const state = (extra, more = {}) => buildState({ now: NOW, issues: [issue], agents: [{ id: 'a', issue: 1, lastAt: NOW - 40 * MIN, spans: [], ...extra }], ...more });
  assert.deepEqual(state({}).agents[0].stuck, { why: 'quiet', since: NOW - 40 * MIN });
  assert.equal(state({}).issues[0].stuck.why, 'quiet');
  assert.equal(state({ open: true }).agents[0].stuck, null);
  assert.deepEqual(state({ open: true }).alerts, []);
  assert.equal(state({ lastAt: NOW, failures: 3 }).alerts[0].key, 'stall:a:fail');
  const limit = { type: 'five_hour', at: NOW - 40 * MIN, resetsAt: NOW + 60 * MIN };
  // Whether or not the usage limits are shown.
  for (const showLimits of [false, true]) assert.deepEqual(state({ limit, failures: 3 }, { showLimits }).alerts.filter((a) => a.kind === 'stall'), []);
});
