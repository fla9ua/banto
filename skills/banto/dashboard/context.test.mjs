import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCollector } from './collect.mjs';
import { CONTEXT_LARGE, CONTEXT_SHOWN_MS } from './config.mjs';
import { addMainRow, newConversation } from './pm.mjs';
import { addRow, newRecord } from './records.mjs';
import { buildState } from './state.mjs';

const START = Date.parse('2026-01-01T00:00:00Z');
const at = (minute) => new Date(START + minute * 60_000).toISOString();
const reply = (id, minute, usage, content = []) => ({
  type: 'assistant', timestamp: at(minute), message: { id, model: 'claude-sonnet-5-6', usage, content },
});
const usage = (input, read, write) => ({ input_tokens: input, output_tokens: 999, cache_read_input_tokens: read, cache_creation_input_tokens: write });
const compacted = { type: 'system', subtype: 'compact_boundary', timestamp: at(9) };

test('the size of a conversation is what the latest response read, not a sum, and compacting forgets it', () => {
  for (const [add, value, sizeOf] of [[addRow, newRecord(), (c) => c.context], [addMainRow, newConversation(), (c) => c.context?.tokens ?? null]]) {
    assert.equal(sizeOf(value), null);
    add(value, reply('a', 1, usage(10, 1000, 100)));
    add(value, reply('b', 2, usage(20, 2000, 200)));
    // A line without numbers says nothing about the size.
    add(value, reply('c', 3, undefined));
    add(value, reply('d', 3, usage(0, 0, 0)));
    assert.equal(sizeOf(value), 2220);
    add(value, compacted);
    assert.equal(sizeOf(value), null);
  }
});

test('large ones are flagged, and an old main conversation is left out', () => {
  const issues = [{ number: 1, state: 'OPEN', title: 'One', labels: [], body: '', blockedBy: { nodes: [], totalCount: 0 } }];
  const agent = (id, context) => ({ id, issue: 1, lastAt: START, ended: false, context, spans: [], usage: new Map() });
  const state = (pmContext, now = START) => buildState({ issues, agents: [agent('a', CONTEXT_LARGE), agent('b', CONTEXT_LARGE - 1), agent('c', null)], pmContext, now });
  const shown = state({ tokens: CONTEXT_LARGE, at: START });
  assert.deepEqual(shown.agents.map((a) => a.context?.large ?? null), [true, false, null]);
  assert.deepEqual(shown.issues[0].agents.map((a) => a.context?.tokens ?? null), [CONTEXT_LARGE, CONTEXT_LARGE - 1, null]);
  assert.deepEqual(shown.pmContext, { tokens: CONTEXT_LARGE, large: true, at: START });
  assert.equal(state({ tokens: 5, at: START }, START + CONTEXT_SHOWN_MS).pmContext, null);
  assert.equal(state(null).pmContext, null);
});

test('the main conversation\'s size is read only while the main conversation is counted', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dash-context-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'p', 's', 'subagents'), { recursive: true });
  const now = new Date().toISOString();
  const rows = [
    { ...reply('plan', 0, usage(1, 40_000, 9), [{ type: 'tool_use', id: 'l', name: 'Agent', input: { prompt: 'issue-1-work' } }]), timestamp: now },
    { type: 'user', timestamp: now, toolUseResult: { agentId: 'aaa' }, message: { content: [{ type: 'tool_result', tool_use_id: 'l' }] } },
  ];
  await writeFile(join(root, 'p', 's.jsonl'), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
  await writeFile(join(root, 'p', 's', 'subagents', 'agent-aaa.jsonl'), `${JSON.stringify({ type: 'user', message: { content: 'issue-1-work in /nowhere' } })}\n`);
  const run = async (cmd, args) => (cmd === 'git' ? (args.includes('worktree') ? 'worktree /nowhere\nbranch refs/heads/main\n' : 'issue-1-work\n') : '[]');
  let counting = true;
  const collector = createCollector({ repo: '/nowhere', run, projectsDir: root, mainWaitMs: Infinity, countsMain: () => counting });
  await collector.refreshLocal();
  assert.equal(collector.snapshot().pmContext.tokens, 40_010);
  counting = false;
  assert.equal(collector.snapshot().pmContext, null);
});
