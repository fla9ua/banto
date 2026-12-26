import assert from 'node:assert/strict';
import test from 'node:test';
import { addMainRow, mainLimitsOf, newConversation } from './pm.mjs';
import { holds, limitOfRow, remainingOf } from './quota.mjs';
import { addRow, newRecord } from './records.mjs';
import { buildState } from './state.mjs';
import { agentKey } from './usage.mjs';

const NOW = Date.parse('2030-01-01T12:00:00Z');
const at = (ms) => new Date(NOW + ms).toISOString();
const MIN = 60_000;

// The shape seen in records of Claude Code 2.1.348 and 2.1.358 for the 5-hour limit; the text is left out.
const hit = (ms, { type = 'five_hour', resetsAt = (NOW + 60 * MIN) / 1000, ...rest } = {}) => ({
  type: 'assistant', timestamp: at(ms), isApiErrorMessage: true, error: 'rate_limit', apiErrorStatus: 429, apiError: 'usage_limit_reached',
  quotaLimits: { status: 'rejected', rateLimitType: type, resetsAt },
  message: { id: `limit${ms}`, model: '<synthetic>', stop_reason: 'stop_sequence', content: [{ type: 'text', text: 'x' }], usage: { input_tokens: 0, output_tokens: 0 } },
  ...rest,
});
const reply = (ms, model = 'claude-sonnet-x') => ({ type: 'assistant', timestamp: at(ms),
  message: { id: `m${ms}`, model, content: [], usage: { input_tokens: 1, output_tokens: 1 } } });
const record = (...rows) => rows.reduce(addRow, newRecord());
const agent = (id, issue, lastAt, ...rows) => {
  const acc = record(...rows);
  return { id, issue, model: acc.model, lastAt, ended: acc.ended, spans: acc.spans, usage: acc.usage, history: [], limit: acc.limit, repliedAt: acc.repliedAt };
};
const issues = [7, 8].map((number) => ({ number, title: `T${number}`, state: 'OPEN', labels: [] }));
const state = (agents, more = {}) => buildState({ issues, agents, now: NOW, quota: remainingOf(null, NOW), ...more });

test('only a usage limit counts, not other API errors', () => {
  assert.deepEqual(limitOfRow(hit(0)), { type: 'five_hour', resetsAt: NOW + 60 * MIN, at: NOW });
  assert.deepEqual(limitOfRow(hit(0, { quotaLimits: undefined })), { type: null, resetsAt: null, at: NOW });
  for (const error of ['server_error', 'authentication_failed']) assert.equal(limitOfRow(hit(0, { error })), null);
  assert.equal(limitOfRow(hit(0, { apiError: undefined, quotaLimits: undefined })), null);
});

test('a later response clears the limit of a record, and the wait is not time spent', () => {
  const stopped = record(reply(-200 * MIN), hit(-199 * MIN));
  assert.deepEqual([stopped.limit.type, stopped.ended], ['five_hour', false]);
  const resumed = record(reply(-200 * MIN), hit(-199 * MIN), reply(-MIN), reply(0));
  assert.equal(resumed.limit, null);
  assert.equal(resumed.spans.reduce((sum, [a, b]) => sum + b - a, 0), 2 * MIN);
});

test('a limit holds until it resets or work goes on', () => {
  const limit = limitOfRow(hit(-30 * MIN));
  assert.ok(holds(limit, [], NOW));
  assert.ok(!holds(limit, [], NOW + 60 * MIN));
  assert.ok(!holds(limit, [{ repliedAt: NOW, model: 'claude-sonnet-x' }], NOW));
  // Already on its way when the limit was hit.
  assert.ok(holds(limit, [{ repliedAt: limit.at + 5000 }], NOW));
  const opus = { ...limit, type: 'seven_day_opus' };
  assert.ok(holds(opus, [{ repliedAt: NOW, model: 'claude-sonnet-x' }], NOW));
  assert.ok(!holds(opus, [{ repliedAt: NOW, model: 'claude-opus-x' }], NOW));
});

test('a stopped agent waits on the limit instead of counting as stuck, and the notice goes away', () => {
  const agents = [agent('a', 7, NOW - 30 * MIN, hit(-30 * MIN))];
  const s = state(agents);
  assert.deepEqual([s.issues[0].limited, s.issues[0].stalled, s.agents[0].limited], [true, false, true]);
  assert.deepEqual(s.limits, [{ type: 'five_hour', resetsAt: NOW + 60 * MIN, at: NOW - 30 * MIN, issues: [7], pm: false }]);
  assert.deepEqual(s.alerts.map((a) => a.kind), ['limit']);
  assert.deepEqual(s.next.map((line) => line.kind), ['limited', 'ready']);
  // Just reset: neither waiting nor stuck yet. Later, with nothing written since, it is stuck.
  const after = (ms) => state(agents, { now: NOW + ms });
  assert.deepEqual([after(61 * MIN).limits, after(61 * MIN).alerts], [[], []]);
  assert.deepEqual(after(75 * MIN).alerts.map((a) => a.kind), ['stall']);
  // Another agent answering lifts it early.
  assert.deepEqual(state([...agents, agent('b', 8, NOW, reply(0))]).limits, []);
});

test('an unknown reset time, a main conversation alone, and the display turned off', () => {
  const unknown = state([agent('a', 7, NOW - MIN, hit(-MIN, { quotaLimits: undefined }))]);
  assert.deepEqual([unknown.limits[0].type, unknown.limits[0].resetsAt], [null, null]);
  const conv = newConversation();
  conv.agents.set('x', {});
  addMainRow(conv, hit(-MIN, { type: 'seven_day' }));
  const main = mainLimitsOf([['c', conv]], new Set([agentKey('agent-x')]));
  const pm = state([], { mainLimits: main });
  assert.deepEqual([pm.limits[0].type, pm.limits[0].pm], ['seven_day', true]);
  addMainRow(conv, reply(0));
  assert.equal(conv.limit, null);
  const off = state([agent('a', 7, NOW - 30 * MIN, hit(-30 * MIN))], { quota: null });
  assert.deepEqual([off.limits, off.quota, off.issues[0].limited], [[], null, false]);
});

test('what is left: values past their reset are not shown, and the reason for none is told', () => {
  assert.equal(remainingOf(null, NOW).setup, 'none');
  assert.equal(remainingOf({ v: 1, seenAt: NOW }, NOW).setup, 'empty');
  const stored = { v: 1, seenAt: NOW, five_hour: { used: 80.5, resetsAt: NOW + MIN, at: NOW } };
  const some = remainingOf(stored, NOW);
  assert.deepEqual([some.windows[0].left, some.windows[0].low, some.missing], [19, true, ['seven_day']]);
  const later = remainingOf(stored, NOW + 2 * MIN);
  assert.deepEqual([later.windows, later.reset], [[], ['five_hour']]);
});
