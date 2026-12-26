import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { addMainRow, createMainReader, mainUsageOf, newConversation } from './pm.mjs';
import { openSettings, change } from '../settings.mjs';
import { createCollector } from './collect.mjs';
import { createDashboard } from './http.mjs';
import { agentKey, createUsageStore } from './usage.mjs';

const START = Date.parse('2026-01-01T00:00:00Z');
const at = (minute) => new Date(START + minute * 60_000).toISOString();
const reply = (id, minute, content = [], extra = {}) => ({
  type: 'assistant', timestamp: at(minute), ...extra,
  message: { id, model: 'claude-opus-5-6', usage: { input_tokens: 10, output_tokens: 100 }, content },
});
const call = (id, name, input) => ({ type: 'tool_use', id, name, input });
const launch = (id, issue) => call(id, 'Agent', { prompt: `SECRET-BRIEF issue-${issue}-work` });
const launched = (toolUseId, agentId, minute) => ({
  type: 'user', timestamp: at(minute), toolUseResult: { agentId }, message: { content: [{ type: 'tool_result', tool_use_id: toolUseId, content: 'SECRET-RESULT' }] },
});
const report = (agentId, minute) => ({
  type: 'attachment', timestamp: at(minute),
  attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: `<task-notification>\n<task-id>${agentId}</task-id>\nSECRET-REPORT` },
});

// Two repositories in one conversation: agent "aaa" works in one, "bbb" in the other.
const ROWS = [
  reply('plan', 0),
  reply('start-a', 1, [launch('t1', 1)]),
  launched('t1', 'aaa', 1),
  // A research agent has no issue branch in its brief, so it does not change whose turn it is.
  reply('research', 2, [call('t9', 'Agent', { prompt: 'look around' })]),
  launched('t9', 'zzz', 2),
  reply('start-b', 3, [launch('t2', 2)]),
  launched('t2', 'bbb', 3),
  reply('wait-b', 4),
  report('aaa', 30),
  reply('review-a', 31),
  reply('tell-b', 32, [call('t3', 'SendMessage', { to: 'bbb', message: 'SECRET-MESSAGE' })]),
  { ...reply('side', 33), isSidechain: true },
  reply('last', 34),
];
const conversation = (rows = ROWS) => rows.reduce(addMainRow, newConversation());
const mine = (...ids) => new Set(ids.map((id) => agentKey(`agent-${id}`)));
const ids = (entries) => entries.flatMap((e) => [...e.usage.keys()]);

test('each response goes to one repository, so their sum never passes the conversation', () => {
  const list = [['s', conversation()]];
  const a = mainUsageOf(list, { mine: mine('aaa') });
  const b = mainUsageOf(list, { mine: mine('bbb') });
  // Before the first agent goes to the first one.
  assert.deepEqual(ids(a), ['plan', 'start-a', 'research', 'review-a']);
  assert.deepEqual(ids(b), ['start-b', 'wait-b', 'tell-b', 'last']);
  assert.deepEqual(ids(mainUsageOf(list, { mine: mine('zzz') })), []);
  // Time between two responses belongs to the later one, and a long gap to nobody.
  assert.deepEqual(a[0].spans, [[START, START + 2 * 60_000], [START + 31 * 60_000, START + 31 * 60_000]]);
  assert.deepEqual(b[0].spans, [[START + 2 * 60_000, START + 4 * 60_000], [START + 31 * 60_000, START + 34 * 60_000]]);
});

test('what was given out does not move as the conversation goes on', () => {
  for (let end = 4; end <= ROWS.length; end++) {
    const whole = ids(mainUsageOf([['s', conversation()]], { mine: mine('aaa') }));
    const part = ids(mainUsageOf([['s', conversation(ROWS.slice(0, end))]], { mine: mine('aaa') }));
    assert.deepEqual(part, whole.slice(0, part.length), `after ${end} rows`);
  }
});

test('the newest response waits until it is known what it does', () => {
  const conv = conversation([...ROWS, reply('next', 35)]);
  const of = (now) => ids(mainUsageOf([['s', conv]], { mine: mine('bbb'), now }));
  assert.ok(!of(START + 36 * 60_000).includes('next'));
  assert.ok(of(START + 60 * 60_000).includes('next'));
  // Its next line turns to the other agent, so it was never this one's.
  addMainRow(conv, reply('next', 35, [call('t4', 'SendMessage', { to: 'aaa' })]));
  assert.ok(!of(START + 60 * 60_000).includes('next'));
});

test('a response counts once: not again for a forked conversation or an agent', () => {
  const fork = conversation([...ROWS.slice(0, 1), reply('other-start', 50, [launch('t5', 3)]), launched('t5', 'ccc', 50), reply('other', 51)]);
  const list = [['fork', fork], ['s', conversation()]];
  const a = ids(mainUsageOf(list, { mine: mine('aaa'), counted: new Set(['review-a']) }));
  const c = ids(mainUsageOf(list, { mine: mine('ccc') }));
  assert.deepEqual(a, ['plan', 'start-a', 'research']);
  // The shared beginning went to the conversation that turned to an agent first.
  assert.deepEqual(c, ['other-start', 'other']);
});

const line = (row) => `${JSON.stringify(row)}\n`;

test('records are read as they grow, and only conversations with agents', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dash-pm-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'p', 's', 'subagents'), { recursive: true });
  const record = join(root, 'p', 's.jsonl');
  await writeFile(join(root, 'p', 'no-agents.jsonl'), line(reply('x', 0)));
  const text = ROWS.map(line).join('');
  await writeFile(record, text.slice(0, -20));
  const read = createMainReader(root);
  const all = async () => {
    const found = await read();
    assert.deepEqual(found.map(([id]) => id), ['s']);
    return found[0][1];
  };
  assert.ok(!(await all()).usage.has('last'));
  await appendFile(record, text.slice(-20) + line(reply('more', 40)));
  const conv = await all();
  assert.deepEqual([...conv.usage.keys()].slice(-2), ['last', 'more']);
  // Numbers and ids only: nothing that was said stays in memory.
  const kept = JSON.stringify(conv, (key, value) => (value instanceof Map ? [...value] : value));
  assert.doesNotMatch(kept, /SECRET|work|look around/);
});

const fakeRun = async (cmd, args) => {
  const a = args.join(' ');
  if (cmd === 'git') return a.startsWith('worktree') ? 'worktree /nowhere\nbranch refs/heads/main\n' : 'issue-1-work\nmain\n';
  if (a.startsWith('issue list')) {
    return JSON.stringify([{ number: 1, title: 'One', state: 'OPEN', stateReason: '', labels: [], body: '', blockedBy: { nodes: [], totalCount: 0 }, url: 'https://example.invalid/1' }]);
  }
  if (a.startsWith('pr list')) return '[]';
  return a.startsWith('api') ? '4000' : JSON.stringify({ id: 'R_fake', nameWithOwner: 'me/fake', visibility: 'PRIVATE', url: 'https://github.com/me/fake' });
};

test('the share is apart from the agents, saved as numbers, and outlives the records', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dash-pm-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const projectsDir = join(root, 'projects');
  const saveDir = join(root, 'saved');
  const subagents = join(projectsDir, 'p', 'SECRET-SESSION', 'subagents');
  await mkdir(subagents, { recursive: true });
  await writeFile(join(projectsDir, 'p', 'SECRET-SESSION.jsonl'), ROWS.map(line).join(''));
  await writeFile(join(subagents, 'agent-aaa.jsonl'), [
    { type: 'user', timestamp: at(1), message: { content: 'issue-1-work in me/fake' } },
    // A record that starts from the conversation repeats its responses.
    reply('plan', 0), reply('own', 2),
  ].map(line).join(''));
  const collect = async () => {
    const store = createUsageStore(saveDir, { priceOf: () => 1, checked: '2026-01-01' });
    const collector = createCollector({ repo: '/nowhere', run: fakeRun, projectsDir, store, mainWaitMs: Infinity });
    await collector.refreshGithub();
    await collector.refreshLocal();
    store.flush();
    return collector.snapshot();
  };
  const first = await collect();
  assert.equal(first.pmReading, false);
  // start-a, research and review-a; "plan" is already in the agent's numbers.
  assert.equal(first.pm.models[0].output, 300);
  assert.equal(first.totals.models[0].output, 200);
  assert.deepEqual(first.issues[0].usage.models, first.totals.models);

  const names = (await readdir(saveDir)).sort();
  assert.equal(names.length, 2);
  const name = names.find((n) => n.startsWith('pm-'));
  const text = await readFile(join(saveDir, name), 'utf8');
  assert.deepEqual(Object.keys(JSON.parse(text)), ['v', 'session', 'repo', 'repoId', 'from', 'to', 'spans', 'models']);
  assert.doesNotMatch(text, /SECRET|work|review-a|start-a/);

  await rm(projectsDir, { recursive: true });
  const gone = await collect();
  assert.deepEqual(gone.pm, first.pm);
  assert.deepEqual(gone.totals, first.totals);
});

test('turned off in the settings: not read, not shown, not written, and files from before stay', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dash-pm-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const projectsDir = join(root, 'projects');
  const saveDir = join(root, 'saved');
  const home = join(root, 'home');
  await mkdir(join(projectsDir, 'p', 's', 'subagents'), { recursive: true });
  await writeFile(join(projectsDir, 'p', 's.jsonl'), ROWS.map(line).join(''));
  await writeFile(join(projectsDir, 'p', 's', 'subagents', 'agent-aaa.jsonl'), line({ type: 'user', timestamp: at(1), message: { content: 'issue-1-work in me/fake' } }));
  const run = async (cmd, args) => {
    const a = args.join(' ');
    if (cmd === 'git') return a.startsWith('worktree') ? 'worktree /nowhere\nbranch refs/heads/main\n' : 'issue-1-work\nmain\n';
    if (a.startsWith('repo view')) return JSON.stringify({ id: 'R_fake', nameWithOwner: 'me/fake', visibility: 'PRIVATE', url: 'https://github.com/me/fake' });
    return a.startsWith('api') ? '4000' : '[]';
  };
  const files = async () => (await readdir(saveDir).catch(() => [])).filter((n) => n.startsWith('pm-')).length;
  const settings = openSettings(home);
  const turn = (value) => settings.update((data) => change(data, { key: 'count_main', value, repo: { id: 'R_fake' } }));
  const save = () => createDashboard({ repo: '/nowhere', run, projectsDir, saveDir, home }).finish();
  turn(false);
  await save();
  assert.equal(await files(), 0);
  turn(true);
  await save();
  assert.equal(await files(), 1);
  turn(false);
  await save();
  assert.equal(await files(), 1);

  let reads = 0;
  const collector = (countsMain) => createCollector({ repo: '/nowhere', run, projectsDir, countsMain, readMain: async () => { reads++; return [['s', conversation()]]; } });
  const off = collector(() => false);
  await off.refreshGithub();
  await off.refreshLocal();
  assert.deepEqual([reads, off.snapshot().pm, off.snapshot().pmReading, off.snapshot().countingMain], [0, null, false, false]);
  // Turned off while it was shown: gone at once.
  let on = true;
  const changing = collector(() => on);
  await changing.refreshGithub();
  await changing.refreshLocal();
  assert.ok(changing.snapshot().pm);
  on = false;
  assert.equal(changing.snapshot().pm, null);
  await changing.refreshLocal();
  assert.deepEqual([reads, changing.snapshot().pm], [1, null]);
});
