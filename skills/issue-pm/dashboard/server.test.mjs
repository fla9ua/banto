import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  buildState, ciState, countChecks, createAgentReader, createDashboard, describeTool,
  issueOfBranch, listen, matchIssue, parseWorktrees, promptOf, statusOf, summarizeTail,
} from './server.mjs';

const NOW = Date.parse('2026-01-02T00:00:00Z');
const issue = (number, extra = {}) => ({
  number, title: `Issue ${number}`, state: 'OPEN', stateReason: '', labels: [], body: '',
  blockedBy: { nodes: [], totalCount: 0 }, url: `https://example.invalid/${number}`, ...extra,
});
const blocked = (...numbers) => ({ nodes: numbers.map((number) => ({ number, state: 'OPEN' })), totalCount: numbers.length });

test('状態の判定の優先順位', () => {
  const base = { state: 'OPEN' };
  assert.equal(statusOf({ state: 'CLOSED', stateReason: 'COMPLETED', hasOpenPr: true }), 'done');
  assert.equal(statusOf({ state: 'CLOSED', stateReason: 'NOT_PLANNED' }), 'dropped');
  assert.equal(statusOf({ ...base, hasOpenPr: true, hasWorktree: true }), 'review');
  assert.equal(statusOf({ ...base, hasWorktree: true, blocked: true }), 'working');
  assert.equal(statusOf({ ...base, agentActive: true }), 'working');
  assert.equal(statusOf({ ...base, needsOwner: true, blocked: true }), 'waiting');
  assert.equal(statusOf({ ...base, needsOwner: true }), 'owner');
  assert.equal(statusOf(base), 'ready');
});

test('CIの状態', () => {
  const run = (conclusion, status = 'COMPLETED') => ({ __typename: 'CheckRun', status, conclusion });
  assert.equal(ciState([]), 'none');
  assert.equal(ciState([run('SUCCESS'), run('SKIPPED')]), 'success');
  assert.equal(ciState([run('SUCCESS'), run('', 'IN_PROGRESS')]), 'running');
  assert.equal(ciState([run('', 'QUEUED'), run('FAILURE')]), 'failure');
  assert.equal(ciState([{ __typename: 'StatusContext', state: 'PENDING' }]), 'running');
});

test('受け入れ条件とブランチ名と作業ツリー', () => {
  assert.deepEqual(countChecks('- [x] a\n- [ ] b\n  * [X] c\nただの [x] 文'), { done: 2, total: 3 });
  assert.equal(issueOfBranch('issue-12-map'), 12);
  assert.equal(issueOfBranch('fix-issue-12'), null);
  assert.deepEqual(parseWorktrees('worktree /a\nHEAD 1\nbranch refs/heads/issue-1-x\n\nworktree /b\nHEAD 2\ndetached\nprunable gone\n'), [
    { path: '/a', branch: 'issue-1-x', prunable: false }, { path: '/b', branch: null, prunable: true },
  ]);
});

test('全体の組み立て', () => {
  const state = buildState({
    now: NOW,
    issues: [
      issue(1, { labels: [{ name: 'roadmap' }] }),
      issue(2, { state: 'CLOSED', stateReason: 'COMPLETED', closedAt: '2026-01-01T00:00:00Z' }),
      issue(3, { state: 'CLOSED', stateReason: 'NOT_PLANNED', closedAt: '2026-01-01T00:00:00Z' }),
      issue(4, { blockedBy: blocked(2, 3), body: '- [ ] 秘密の本文' }),
      issue(5, { blockedBy: blocked(4) }),
      issue(6),
    ],
    prs: [{ number: 9, title: 'pr', state: 'OPEN', headRefName: 'x', closingIssuesReferences: [{ number: 6 }], createdAt: '2026-01-01T01:00:00Z', url: 'u' }],
  });
  assert.deepEqual(state.progress, { done: 1, total: 4 });
  assert.equal(state.roadmap.n, 1);
  assert.deepEqual(state.issues.map((i) => [i.n, i.status]), [[2, 'done'], [3, 'dropped'], [4, 'ready'], [5, 'waiting'], [6, 'review']]);
  assert.deepEqual(state.issues[3].waitingOn, [4]);
  assert.deepEqual(state.activity.map((a) => a.kind), ['opened', 'done']);
  assert.ok(!JSON.stringify(state).includes('秘密の本文'));
});

test('担当の照合はこのリポジトリのものだけ', () => {
  const context = {
    worktrees: [{ path: '/private/tmp/wt/4-map', branch: 'issue-4-map' }],
    branches: ['issue-2-data', 'issue-4-map'],
    evidence: ['me/app', '/tmp/wt/'],
  };
  assert.equal(matchIssue('issue-2-data は済み。作業ツリー /tmp/wt/4-map で', context), 4);
  assert.equal(matchIssue('/tmp/wt/2-data のブランチ issue-2-data で作業', context), 2);
  assert.equal(matchIssue('ブランチ issue-2-data で作業', context, 'https://github.com/me/app/pull/1'), 2);
  // 同じ名前のブランチを持つ別のリポジトリ
  assert.equal(matchIssue('ブランチ issue-2-data で作業', context, 'https://github.com/me/app-other/pull/1'), null);
  assert.equal(matchIssue('me/app のブランチ issue-2-data-extra で作業', context), null);
  assert.equal(matchIssue('/tmp/other/4-map-old を見て', context), null);
});

test('ツールの説明に中身を出さない', () => {
  assert.equal(describeTool({ name: 'Bash', input: { command: 'echo SECRET' } }), 'Bash');
  assert.equal(describeTool({ name: 'Bash', input: { command: 'echo SECRET', description: 'テストを実行' } }), 'テストを実行');
  assert.equal(describeTool({ name: 'Edit', input: { file_path: '/a/b/c.ts', new_string: 'SECRET' } }), 'Edit c.ts');
  assert.equal(describeTool({ name: 'Grep', input: { pattern: 'SECRET' } }), 'Grep');
});

const line = (o) => `${JSON.stringify(o)}\n`;
const transcript = [
  line({ type: 'attachment', attachment: {} }),
  line({ type: 'user', message: { content: 'PROMPT-SECRET me/fake のブランチ issue-4-map' } }),
  line({ type: 'assistant', message: { model: 'claude-test', content: [{ type: 'text', text: 'TALK-SECRET' }] } }),
  line({ type: 'assistant', message: { model: 'claude-test', content: [{ type: 'tool_use', name: 'Bash', input: { command: 'COMMAND-SECRET', description: '型を確認' } }] } }),
  line({ type: 'user', message: { content: [{ type: 'tool_result', content: 'RESULT-SECRET' }] } }),
].join('');

async function fakeProjects() {
  const root = await mkdtemp(join(tmpdir(), 'dash-'));
  const dir = join(root, 'p', 's', 'subagents');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'agent-1.jsonl'), transcript);
  await writeFile(join(dir, 'agent-broken.jsonl'), '{not json\n\u0000\n');
  await writeFile(join(dir, 'agent-odd.jsonl'), line(null) + line({ type: 'user' }) + line([1]));
  return root;
}

test('担当の記録を読み、壊れたものは省く', async (t) => {
  const root = await fakeProjects();
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.equal(promptOf('{"type":"user","mess'), null);
  assert.deepEqual(summarizeTail('x"}\n{"type":"assistant"}\n'), { model: null, activity: null });
  const agents = await createAgentReader(root)({ worktrees: [], branches: ['issue-4-map'], evidence: ['me/fake'] });
  assert.equal(agents.length, 1);
  assert.deepEqual([agents[0].issue, agents[0].model, agents[0].activity], [4, 'claude-test', '型を確認']);
  assert.ok(!JSON.stringify(agents).includes('SECRET'));
});

const get = (port, path, headers = {}, method = 'GET') => new Promise((ok, fail) => {
  const req = request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
    let body = '';
    res.on('data', (chunk) => {
      body += chunk;
      if (path === '/events' && body.includes('型を確認')) { req.destroy(); ok({ res, body }); }
    });
    res.on('end', () => ok({ res, body }));
  });
  req.on('error', fail);
  req.end();
});

test('配信: Hostの拒否、GETのみ、本文や会話を送らない、ポートの繰り上げ', { timeout: 20_000 }, async (t) => {
  const root = await fakeProjects();
  let calls = 0;
  const run = async (cmd, args) => {
    calls++;
    const a = args.join(' ');
    if (cmd === 'git') return a.startsWith('worktree') ? 'worktree /nowhere\nbranch refs/heads/main\n' : 'issue-4-map\nmain\n';
    if (a.startsWith('issue list')) return JSON.stringify([issue(4, { body: '- [ ] BODY-SECRET' })]);
    if (a.startsWith('pr list')) return '[]';
    return a.startsWith('api') ? '4000' : 'me/fake';
  };
  const { server } = createDashboard({ repo: '/nowhere', run, projectsDir: root, localMs: 50, githubMs: 50 });
  const port = await listen(server, 0);
  const second = createDashboard({ repo: '/nowhere', run }).server;
  const next = await listen(second, port);
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    second.close();
    await rm(root, { recursive: true, force: true });
  });
  assert.ok(next > port);

  const page = await get(port, '/', { host: `localhost:${port}` });
  assert.equal(page.res.statusCode, 200);
  assert.match(page.res.headers['content-security-policy'], /default-src 'none'; script-src 'sha256-/);
  assert.equal(page.res.headers['access-control-allow-origin'], undefined);
  for (const host of ['evil.example', `127.0.0.1.evil.example:${port}`, `[::1]:${port}`]) {
    assert.equal((await get(port, '/events', { host })).res.statusCode, 403, host);
  }
  assert.equal((await get(port, '/', {}, 'POST')).res.statusCode, 405);

  const { body } = await get(port, '/events');
  assert.match(body, /event: state/);
  assert.ok(!body.includes('SECRET'));

  // 画面がなくなったら収集を止める
  const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
  await sleep(200);
  const stopped = calls;
  await sleep(200);
  assert.equal(calls, stopped);
});
