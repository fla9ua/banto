import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { createCollector } from './collect.mjs';
import { createDashboard } from './http.mjs';
import { fixedOf, listen, saveDirOf } from './server.mjs';
import { createUsageStore, fromFile } from './usage.mjs';

const REPO = { repo: 'me/fake', repoId: 'R_fake' };
const START = Date.parse('2026-01-01T00:00:00Z');
const at = (minute) => new Date(START + minute * 60_000).toISOString();

async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'dash-usage-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const row = (model, output = 1000) => ({ model, input: 10, output, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, fast: false, us: false, searches: 0 });
const agent = (id, extra = {}) => ({
  id, issue: 4, model: 'claude-sonnet-5-6', lastAt: START + 60_000, ended: false,
  spans: [[START, START + 60_000]], usage: new Map([[`response-${id}`, row('claude-sonnet-5-6')]]), history: [], ...extra,
});
const open = (dir, extra) => createUsageStore(dir, { priceOf: (r) => r.output / 1000, checked: '2026-01-01', ...extra });
const saved = async (dir) => Promise.all((await readdir(dir)).filter((n) => n.endsWith('.json')).map(async (n) => JSON.parse(await readFile(join(dir, n), 'utf8'))));

const fakeRun = (repo = () => ({ id: 'R_fake', nameWithOwner: 'me/fake' })) => async (cmd, args) => {
  const a = args.join(' ');
  if (cmd === 'git') return a.startsWith('worktree') ? 'worktree /nowhere\nbranch refs/heads/main\n' : 'issue-4-map\nmain\n';
  if (a.startsWith('issue list')) {
    return JSON.stringify([{ number: 4, title: 'Map', state: 'OPEN', stateReason: '', labels: [], body: '', blockedBy: { nodes: [], totalCount: 0 }, url: 'https://example.invalid/4' }]);
  }
  if (a.startsWith('pr list')) return '[]';
  return a.startsWith('api') ? '4000' : JSON.stringify({ ...repo(), visibility: 'PRIVATE', url: 'https://github.com/me/fake' });
};

async function records(root, names, output = 1000) {
  const dir = join(root, 'p', 's', 'subagents');
  await mkdir(dir, { recursive: true });
  for (const name of names) {
    const rows = [
      { type: 'user', timestamp: at(0), message: { content: 'issue-4-map in me/fake SECRET-BRIEF someone@example.invalid /home/someone/private' } },
      {
        type: 'assistant', timestamp: at(5),
        message: {
          // The same response in two records, as when one agent starts from another's conversation.
          id: 'shared', model: 'claude-sonnet-5-6', usage: { input_tokens: 100, output_tokens: output },
          content: [{ type: 'text', text: 'SECRET-TEXT' }, { type: 'tool_use', name: 'Bash', input: { command: 'cat SECRET-FILE', description: 'SECRET-DESCRIPTION' } }],
        },
      },
      { type: 'assistant', timestamp: at(8), message: { id: name, model: 'claude-opus-5-6', usage: { input_tokens: 10, output_tokens: output }, content: [] } },
    ];
    await writeFile(join(dir, `${name}.jsonl`), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
  }
}

async function collect(options) {
  const collector = createCollector({ repo: '/nowhere', run: fakeRun(), ...options });
  await collector.refreshGithub();
  await collector.refreshLocal();
  return collector;
}
const numbers = (collector) => {
  const { issues, totals } = collector.snapshot();
  const pick = (u) => u && { activeMs: u.activeMs, cost: u.cost, models: u.models };
  return { totals: pick(totals), issue: pick(issues[0].usage) };
};

test('numbers stay the same after the records are deleted, and nothing else is saved', async (t) => {
  const root = await temp(t);
  const dir = join(root, 'saved');
  await records(join(root, 'projects'), ['agent-one', 'agent-two']);
  const options = () => ({ projectsDir: join(root, 'projects'), store: createUsageStore(dir, { priceOf: (r) => r.output / 1000, checked: '2026-01-01' }) });

  const live = await collect(options());
  const before = numbers(live);
  // The shared response counts once: it and one response each.
  assert.equal(before.totals.cost, 3);
  assert.equal(before.totals.activeMs, 8 * 60_000);

  const files = await saved(dir);
  assert.equal(files.length, 2);
  for (const file of files) {
    assert.deepEqual(Object.keys(file), ['v', 'agent', 'repo', 'repoId', 'issue', 'from', 'to', 'spans', 'models']);
    assert.deepEqual(Object.keys(file.models), ['claude-opus-5-6', 'claude-sonnet-5-6']);
  }
  const text = JSON.stringify(files);
  for (const secret of ['SECRET', 'example.invalid', 'someone', 'private', 'issue-4-map', 'nowhere', 'agent-one', 'shared', 'Bash']) {
    assert.ok(!text.includes(secret), secret);
  }
  if (process.platform !== 'win32') {
    assert.equal((await stat(dir)).mode & 0o777, 0o700);
    for (const name of await readdir(dir)) assert.equal((await stat(join(dir, name))).mode & 0o777, 0o600, name);
  }

  // One record gone: saved and live numbers mix without counting the shared response twice.
  await rm(join(root, 'projects', 'p', 's', 'subagents', 'agent-one.jsonl'));
  assert.deepEqual(numbers(await collect(options())), before);
  // All gone, after a restart.
  await rm(join(root, 'projects'), { recursive: true });
  const gone = await collect(options());
  assert.deepEqual(numbers(gone), before);
  assert.deepEqual(gone.history(4), { total: 0, mcp: 0, entries: [], saved: true });
  assert.deepEqual(gone.snapshot().agents, []);
});

test('a saved amount keeps its price, and a record that shrank takes nothing away', async (t) => {
  const dir = await temp(t);
  open(dir).combine(REPO, [agent('a', { ended: true })]);
  const dearer = { priceOf: (r) => r.output / 100, checked: '2027-01-01' };
  const [same] = open(dir, dearer).combine(REPO, [agent('a', { ended: true })]);
  assert.equal([...same.usage.values()][0].cost, 1);

  const [cut] = open(dir, dearer).combine(REPO, [agent('a', { ended: true, spans: [], usage: new Map() })]);
  assert.equal(cut.usage.size, 1);
  assert.deepEqual(cut.spans, [[START, START + 60_000]]);

  // Only a response that grew is priced again.
  const [grown] = open(dir, dearer).combine(REPO, [agent('a', { ended: true, usage: new Map([['response-a', row('claude-sonnet-5-6', 2000)]]) })]);
  assert.deepEqual([...grown.usage.values()].map((r) => [r.cost, r.checked]), [[20, '2027-01-01']]);
  assert.equal((await saved(dir))[0].models['claude-sonnet-5-6'][0][2], 2000);
});

test('writes are spaced out, except for an ended agent and on stopping', async (t) => {
  const dir = await temp(t);
  let now = START;
  const store = open(dir, { now: () => now });
  const grow = (output, extra) => store.combine(REPO, [agent('a', { lastAt: START + output, usage: new Map([['r', row('m', output)]]), ...extra })]);
  const onDisk = async () => (await saved(dir))[0].models.m[0][2];
  grow(1);
  now += 1000;
  grow(2);
  assert.equal(await onDisk(), 1);
  now += 30_000;
  grow(3);
  assert.equal(await onDisk(), 3);
  grow(4);
  store.flush();
  assert.equal(await onDisk(), 4);
  grow(5, { ended: true });
  assert.equal(await onDisk(), 5);
  const { mtimeMs } = await stat(join(dir, (await readdir(dir))[0]));
  grow(5, { ended: true });
  assert.equal((await stat(join(dir, (await readdir(dir))[0]))).mtimeMs, mtimeMs);
});

test('broken files and other versions are skipped and kept', async (t) => {
  const dir = await temp(t);
  open(dir).combine(REPO, [agent('a', { ended: true }), agent('b', { ended: true })]);
  const [first, second] = (await readdir(dir)).sort();
  const newer = JSON.stringify({ v: 2, anything: true });
  await writeFile(join(dir, first), newer);
  await writeFile(join(dir, second), '{"v":1,');
  await writeFile(join(dir, 'notes.txt'), 'mine');
  assert.deepEqual(open(dir).combine(REPO, []), []);

  open(dir).combine(REPO, [agent('a', { ended: true }), agent('b', { ended: true })]);
  assert.equal(await readFile(join(dir, first), 'utf8'), newer);
  const names = await readdir(dir);
  assert.equal(await readFile(join(dir, names.find((n) => n.startsWith(`${second}.broken-`))), 'utf8'), '{"v":1,');
  assert.ok(fromFile(await readFile(join(dir, second), 'utf8')).data);
  assert.equal(await readFile(join(dir, 'notes.txt'), 'utf8'), 'mine');
});

test('a folder that cannot be written is reported, and the rest is still shown', async (t) => {
  const root = await temp(t);
  await records(join(root, 'projects'), ['agent-one']);
  await writeFile(join(root, 'file'), '');
  const collector = await collect({ projectsDir: join(root, 'projects'), store: open(join(root, 'file', 'saved')) });
  const state = collector.snapshot();
  assert.equal(state.saveFailed, true);
  assert.equal(state.issues[0].usage.cost, 2);
  assert.equal(collector.history(4).total, 1);
});

test('a renamed repository keeps its numbers, and another one with the old name gets none', async (t) => {
  const root = await temp(t);
  const dir = join(root, 'saved');
  await records(join(root, 'projects'), ['agent-one']);
  await collect({ projectsDir: join(root, 'projects'), store: open(dir) });
  await rm(join(root, 'projects'), { recursive: true });
  const after = async (repo) => (await collect({ projectsDir: join(root, 'projects'), store: open(dir), run: fakeRun(() => repo) })).snapshot().totals;
  assert.equal((await after({ id: 'R_fake', nameWithOwner: 'me/renamed' })).cost, 2);
  assert.equal(await after({ id: 'R_other', nameWithOwner: 'me/fake' }), null);
  // Without an id, nothing is read or written.
  assert.equal(await after({ nameWithOwner: 'me/fake' }), null);
});

test('records are saved without an open page, and only when a folder is given', async (t) => {
  const root = await temp(t);
  const dir = join(root, 'saved');
  await records(join(root, 'projects'), ['agent-one']);
  const asked = [];
  const run = async (cmd, args) => {
    asked.push(args.join(' '));
    return fakeRun()(cmd, args);
  };
  const options = { repo: '/nowhere', projectsDir: join(root, 'projects'), importMs: 20 };
  const off = createDashboard({ ...options, run: fakeRun() });
  const on = createDashboard({ ...options, run, saveDir: dir });
  await listen(off.server, 0);
  await assert.rejects(readdir(dir));
  await listen(on.server, 0);
  t.after(() => {
    off.server.close();
    on.server.close();
  });
  const until = async (count) => {
    for (let i = 0; i < 200; i++) {
      if ((await readdir(dir).catch(() => [])).filter((n) => n.endsWith('.json')).length === count) return;
      await new Promise((ok) => setTimeout(ok, 20));
    }
    assert.fail(`not ${count} files`);
  };
  await until(1);
  // An agent that appears later is picked up too.
  await records(join(root, 'projects'), ['agent-two']);
  await until(2);
  // GitHub is asked only which repository this is and for its branches, once.
  assert.deepEqual(asked.filter((a) => !/^(worktree|for-each-ref|-C|--no-optional)/.test(a)).map((a) => a.split(' ').slice(0, 2).join(' ')), ['repo view', 'pr list']);

  // The records go while no page is open: a later start still has the totals.
  await rm(join(root, 'projects'), { recursive: true });
  const { totals } = (await collect({ projectsDir: join(root, 'projects'), store: open(dir) })).snapshot();
  assert.equal(totals.models.reduce((sum, m) => sum + m.output, 0), 3000);
});

test('stopping reads the records once more', async (t) => {
  const root = await temp(t);
  const dir = join(root, 'saved');
  const dashboard = createDashboard({ repo: '/nowhere', run: fakeRun(), projectsDir: join(root, 'projects'), saveDir: dir });
  await records(join(root, 'projects'), ['agent-one']);
  await dashboard.finish();
  assert.equal((await saved(dir)).length, 1);
});

test('two writers at once, one killed, leave only whole files', { timeout: 60_000 }, async (t) => {
  const dir = await temp(t);
  const script = `
    import { createUsageStore } from ${JSON.stringify(new URL('./usage.mjs', import.meta.url).href)};
    const [dir, rounds] = process.argv.slice(1);
    const store = createUsageStore(dir, { priceOf: () => 1, checked: '2026-01-01', everyMs: 0 });
    for (let i = 1; i <= Number(rounds); i++) {
      const usage = new Map(Array.from({ length: 200 }, (_, n) => ['r' + n, { model: 'm', input: 1, output: i, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, searches: 0 }]));
      store.combine({ repo: 'me/fake', repoId: 'R_fake' }, ['a', 'b'].map((id) => ({ id, issue: 4, lastAt: i, spans: [[0, i]], usage })));
      if (i === 5) process.stdout.write('going');
    }`;
  const start = (rounds) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script, dir, String(rounds)]);
    return { child, going: new Promise((ok) => child.stdout.once('data', ok)), done: new Promise((ok) => child.once('exit', ok)) };
  };
  const [steady, killed] = [start(60), start(100_000)];
  await killed.going;
  await steady.going;
  killed.child.kill('SIGKILL');
  assert.equal(await steady.done, 0);
  await killed.done;
  const names = (await readdir(dir)).filter((n) => !n.endsWith('.tmp'));
  assert.equal(names.length, 2);
  for (const name of names) assert.ok(fromFile(await readFile(join(dir, name), 'utf8')).data, name);
});

test('where to save: arguments, then the environment, then the home folder', () => {
  assert.match(saveDirOf({}, {}), /[\\/]\.banto[\\/]usage$/);
  assert.equal(saveDirOf({}, { BANTO_SAVE_DIR: 'kept' }), resolve('kept'));
  assert.equal(saveDirOf({ 'save-dir': 'given' }, { BANTO_SAVE_DIR: 'kept', BANTO_NO_SAVE: '1' }), resolve('given'));
  assert.equal(saveDirOf({}, { BANTO_NO_SAVE: '1' }), null);
  assert.equal(saveDirOf({ 'no-save': true }, {}), null);
  assert.equal(saveDirOf({}, { BANTO_HOME: 'mine' }), join(resolve('mine'), 'usage'));
  // Naming only the folder leaves the choice to the settings.
  assert.deepEqual([fixedOf({}, {}), fixedOf({}, { BANTO_SAVE_DIR: 'kept' })], [{}, {}]);
  assert.deepEqual(fixedOf({ 'save-dir': 'given' }, { BANTO_NO_SAVE: '1' }), { save_numbers: true });
  assert.deepEqual([fixedOf({ 'no-save': true }, {}), fixedOf({}, { BANTO_NO_SAVE: '1' })], [{ save_numbers: false }, { save_numbers: false }]);
});
