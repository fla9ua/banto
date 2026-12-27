import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { appendFile, mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { createCollector, projectsDirOf } from './collect.mjs';
import { PRODUCT, PRODUCT_URL } from './config.mjs';
import { createDashboard } from './http.mjs';
import { ciState, countChecks, criteriaOf, plainText, totalSpan, issueOfBranch, matchIssue, parseWorktrees, statusOf, todoOf } from './judge.mjs';
import { usageOf, costOf } from './prices.mjs';
import { addRow, createAgentReader, kindOfTool, describeTool, newRecord, promptOf, summarizeTail } from './records.mjs';
import { PAGE_FILES, SERVER_FILES } from './served.mjs';
import { listen, codeVersion, findRunning, MESSAGES as TERMINAL, openCommand, terminalLanguage } from './server.mjs';
import { buildState, recentActivity, nextSteps, recordsOf } from './state.mjs';

const SERVER = fileURLToPath(new URL('./server.mjs', import.meta.url));

const NOW = Date.parse('2026-01-02T00:00:00Z');
const issue = (number, extra = {}) => ({
  number, title: `Issue ${number}`, state: 'OPEN', stateReason: '', labels: [], body: '',
  blockedBy: { nodes: [], totalCount: 0 }, url: `https://example.invalid/${number}`, ...extra,
});
const view = (nameWithOwner, visibility = 'PRIVATE') => JSON.stringify({ nameWithOwner, visibility, url: `https://github.com/${nameWithOwner}` });
const blocked = (...numbers) => ({ nodes: numbers.map((number) => ({ number, state: 'OPEN' })), totalCount: numbers.length });

test('status precedence', () => {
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

test('CI state', () => {
  const run = (conclusion, status = 'COMPLETED') => ({ __typename: 'CheckRun', status, conclusion });
  assert.equal(ciState([]), 'none');
  assert.equal(ciState([run('SUCCESS'), run('SKIPPED')]), 'success');
  assert.equal(ciState([run('SUCCESS'), run('', 'IN_PROGRESS')]), 'running');
  assert.equal(ciState([run('', 'QUEUED'), run('FAILURE')]), 'failure');
  assert.equal(ciState([{ __typename: 'StatusContext', state: 'PENDING' }]), 'running');
});

test('task lists, branch names, and worktrees', () => {
  assert.deepEqual(countChecks('- [x] a\n- [ ] b\n  * [X] c\nplain [x] text'), { done: 2, total: 3 });
  assert.equal(issueOfBranch('issue-12-map'), 12);
  assert.equal(issueOfBranch('fix-issue-12'), null);
  assert.deepEqual(parseWorktrees('worktree /a\nHEAD 1\nbranch refs/heads/issue-1-x\n\nworktree /b\nHEAD 2\ndetached\nprunable gone\n'), [
    { path: '/a', branch: 'issue-1-x', prunable: false }, { path: '/b', branch: null, prunable: true },
  ]);
});

test('assembling the whole state', () => {
  const state = buildState({
    now: NOW,
    issues: [
      issue(1, { labels: [{ name: 'roadmap' }] }),
      issue(2, { state: 'CLOSED', stateReason: 'COMPLETED', closedAt: '2026-01-01T00:00:00Z' }),
      issue(3, { state: 'CLOSED', stateReason: 'NOT_PLANNED', closedAt: '2026-01-01T00:00:00Z' }),
      issue(4, { blockedBy: blocked(2, 3), body: '- [ ] listed criterion\n\nprivate body text' }),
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
  assert.ok(!JSON.stringify(state).includes('private body text'));
  assert.deepEqual(state.issues[2].criteria, [{ done: false, text: 'listed criterion' }]);
});

test('agents are matched to this repository only', () => {
  const context = {
    worktrees: [{ path: '/private/tmp/wt/4-map', branch: 'issue-4-map' }],
    branches: ['issue-2-data', 'issue-4-map'],
    evidence: ['me/app', '/tmp/wt/'],
  };
  assert.equal(matchIssue('issue-2-data is done. Work in the worktree /tmp/wt/4-map', context), 4);
  assert.equal(matchIssue('Work on branch issue-2-data in /tmp/wt/2-data', context), 2);
  assert.equal(matchIssue('Work on branch issue-2-data', context, 'https://github.com/me/app/pull/1'), 2);
  // another repository with a branch of the same name
  assert.equal(matchIssue('Work on branch issue-2-data', context, 'https://github.com/me/app-other/pull/1'), null);
  assert.equal(matchIssue('Work on issue-2-data-extra of me/app', context), null);
  assert.equal(matchIssue('Look at /tmp/other/4-map-old', context), null);
});

test('tool descriptions do not reveal contents', () => {
  assert.equal(describeTool({ name: 'Bash', input: { command: 'echo SECRET' } }), 'Bash');
  assert.equal(describeTool({ name: 'Bash', input: { command: 'echo SECRET', description: 'Run the tests' } }), 'Run the tests');
  assert.equal(describeTool({ name: 'Edit', input: { file_path: '/a/b/c.ts', new_string: 'SECRET' } }), 'Edit c.ts');
  assert.equal(describeTool({ name: 'Grep', input: { pattern: 'SECRET' } }), 'Grep');
});

const line = (o) => `${JSON.stringify(o)}\n`;
const transcript = [
  line({ type: 'attachment', attachment: {} }),
  line({ type: 'user', message: { content: 'PROMPT-SECRET branch issue-4-map of me/fake' } }),
  line({ type: 'assistant', message: { model: 'claude-test', content: [{ type: 'text', text: 'TALK-SECRET' }] } }),
  line({ type: 'assistant', timestamp: '2026-01-01T23:59:00Z', message: { model: 'claude-test', content: [{ type: 'tool_use', name: 'Bash', input: { command: 'COMMAND-SECRET', description: 'Check types' } }] } }),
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

test('reads agent records and skips broken ones', async (t) => {
  const root = await fakeProjects();
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.equal(promptOf('{"type":"user","mess'), null);
  assert.deepEqual(summarizeTail('x"}\n{"type":"assistant"}\n'), { model: null, activity: null });
  const agents = await createAgentReader(root)({ worktrees: [], branches: ['issue-4-map'], evidence: ['me/fake'] });
  assert.equal(agents.length, 1);
  assert.deepEqual([agents[0].issue, agents[0].model, agents[0].activity], [4, 'claude-test', 'Check types']);
  assert.ok(!JSON.stringify(agents).includes('SECRET'));
});

const get = (port, path, headers = {}, method = 'GET') => new Promise((ok, fail) => {
  const req = request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
    let body = '';
    res.on('data', (chunk) => {
      body += chunk;
      if (path.startsWith('/events') && body.includes('Check types')) { req.destroy(); ok({ res, body }); }
    });
    res.on('end', () => ok({ res, body }));
  });
  req.on('error', fail);
  req.end();
});

test('serving: rejects other hosts, GET only, sends no bodies or conversations, moves to the next port', { timeout: 20_000 }, async (t) => {
  const root = await fakeProjects();
  let calls = 0;
  const run = async (cmd, args) => {
    calls++;
    const a = args.join(' ');
    if (cmd === 'git') return a.startsWith('worktree') ? 'worktree /nowhere\nbranch refs/heads/main\n' : 'issue-4-map\nmain\n';
    if (a.startsWith('issue list')) return JSON.stringify([issue(4, { body: '- [ ] listed\n\nBODY-SECRET' })]);
    if (a.startsWith('pr list')) return '[]';
    return a.startsWith('api') ? '4000' : view('me/fake');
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
  assert.match(page.res.headers['content-security-policy'], /^default-src 'none'; script-src 'self'; style-src 'self';/);
  assert.doesNotMatch(page.res.headers['content-security-policy'], /unsafe/);
  assert.equal(page.res.headers['access-control-allow-origin'], undefined);
  for (const host of ['evil.example', `127.0.0.1.evil.example:${port}`, `[::1]:${port}`]) {
    assert.equal((await get(port, '/events', { host })).res.statusCode, 403, host);
  }
  assert.equal((await get(port, '/', {}, 'POST')).res.statusCode, 405);

  const { body } = await get(port, '/events');
  assert.match(body, /event: state/);
  assert.ok(!body.includes('SECRET'));

  // collection stops once no page is open
  const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
  await sleep(200);
  const stopped = calls;
  await sleep(200);
  assert.equal(calls, stopped);
});

test('the page scripts have no syntax errors', () => {
  for (const name of PAGE_FILES.filter((f) => f.endsWith('.js'))) {
    const file = fileURLToPath(new URL(name, import.meta.url));
    assert.doesNotThrow(() => execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' }), name);
  }
});

test('the server hands out the listed files only, each with its type', async (t) => {
  const { server } = createDashboard({ repos: ['/x'] });
  const port = await listen(server, 0);
  t.after(() => server.close());
  for (const name of PAGE_FILES) {
    const { res, body } = await get(port, name === 'index.html' ? '/' : `/${name}`);
    const type = { html: 'text/html', css: 'text/css', js: 'text/javascript' }[name.split('.').at(-1)];
    assert.deepEqual([res.statusCode, res.headers['content-type'], res.headers['x-content-type-options'], res.headers['cache-control']],
      [200, `${type}; charset=utf-8`, 'nosniff', 'no-store'], name);
    assert.doesNotMatch(body, /\{\{\w+\}\}/, name);
  }
  for (const path of ['/index.html', '/page', '/page/', '/page/none.js', '/page/../server.mjs', '/page/%2e%2e/server.mjs', '/server.mjs', '/served.mjs', '/constructor']) {
    assert.equal((await get(port, path)).res.statusCode, 404, path);
  }
  assert.equal((await get(port, '/page/main.js', { host: 'evil.example' })).res.statusCode, 403);
});

test('every file of the dashboard is listed, so none is left out of serving or of codeVersion', async () => {
  const names = async (dir) => (await readdir(new URL(dir, import.meta.url), { withFileTypes: true })).filter((e) => e.isFile()).map((e) => e.name);
  const code = (list) => list.filter((n) => n.endsWith('.mjs') && !n.endsWith('.test.mjs'));
  assert.deepEqual([...SERVER_FILES].sort(), [...code(await names('./')), ...code(await names('../')).map((n) => `../${n}`)].sort());
  assert.deepEqual([...PAGE_FILES].sort(), ['index.html', ...(await names('./page/')).map((n) => `page/${n}`)].sort());
});

test('task lists inside code blocks and comments are not counted', () => {
  const body = [
    '- [x] a', '  - [ ] child', '    - [x] grandchild', '1. [ ] numbered', '```md', '- [ ] example', '```', '~~~~', '```', '- [ ] example', '~~~~',
    '<!--', '- [ ] template', '-->', '', 'text', '', '    - [ ] indented code', '- [x]no-space', '```', '- [ ] unclosed',
  ].join('\r\n');
  assert.deepEqual(countChecks(body), { done: 2, total: 4 });
  assert.deepEqual(countChecks(null), { done: 0, total: 0 });
});

test('criteria are listed by the same rules as they are counted, as plain text, within limits', () => {
  const body = ['- [x] Use `a_b * c` and **bold** *words*', '- [ ] See [the guide](https://example.invalid/(x)) <b>now</b>', '```', '- [ ] example', '```',
    '<!--', '- [ ] template', '-->', '- [ ] keep snake_case_name and 2 * 3 * 4'].join('\n');
  assert.deepEqual(criteriaOf(body), [
    { done: true, text: 'Use a_b * c and bold words' },
    { done: false, text: 'See the guide now' },
    { done: false, text: 'keep snake_case_name and 2 * 3 * 4' },
  ]);
  assert.equal(countChecks(body).total, 3);
  assert.equal(plainText('<img src=x onerror=alert(1)> ![alt](u) <https://example.invalid>'), 'alt https://example.invalid');
  const many = criteriaOf(Array.from({ length: 40 }, () => `- [ ] ${'y'.repeat(1000)}`).join('\n'));
  assert.equal(many.length, 30);
  assert.equal(many[0].text.length, 200);
});

test('history entries carry a kind decided by the tool name', () => {
  assert.deepEqual(['Read', 'Write', 'Bash', 'WebFetch', 'Agent'].map(kindOfTool), ['read', 'edit', 'command', 'search', 'other']);
  const acc = addRow(newRecord(), { type: 'assistant', timestamp: '2026-01-01T00:00:00Z', message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: 'a.ts' } }] } });
  assert.equal(acc.history[0].kind, 'edit');
});

test('MCP calls are named "server: tool", without their arguments', () => {
  const name = (n) => describeTool({ name: n, input: { file_path: '/a/SECRET.ts', query: 'SECRET' } });
  assert.deepEqual([
    'mcp__github__issue_read', 'mcp__plugin_github_github__issue_read', 'mcp__plugin_acme_search__find__all',
    'mcp__claude_ai_Drive__list', 'mcp__github', 'mcp__github__', 'mcp____list',
  ].map(name), [
    'github: issue_read', 'github: issue_read', 'acme_search: find__all',
    'Drive: list', 'mcp__github', 'mcp__github__', 'mcp____list',
  ]);
  assert.equal(kindOfTool('mcp__github__issue_read'), 'mcp');
  assert.equal(name(`mcp__s__${'x'.repeat(500)}`).length, name('y'.repeat(500)).length);
});

test('history says which MCP calls failed and can list them alone, with no contents', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dash-mcp-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, 'p', 's', 'subagents');
  await mkdir(dir, { recursive: true });
  const call = (id, name) => reply(`m-${id}`, id, undefined, [{ type: 'tool_use', id: `t${id}`, name, input: { description: `step ${id}`, q: 'ARG-SECRET' } }]);
  const result = (id, failed) => row('user', id, { content: [{ type: 'tool_result', tool_use_id: `t${id}`, content: 'RESULT-SECRET', ...(failed && { is_error: true }) }] });
  // Two MCP calls, one of them failed, older than more other steps than are sent. A failed command.
  await writeFile(join(dir, 'agent-1.jsonl'), [
    row('user', 0, { content: 'issue-4-map in me/fake' }),
    call(1, 'mcp__github__issue_read'), result(1, true), call(2, 'mcp__github__list_issues'), result(2),
    ...Array.from({ length: 110 }, (_, i) => call(i + 3, 'Bash')), result(3, true),
  ].map(line).join(''));
  const run = async (cmd, args) => {
    const a = args.join(' ');
    if (cmd === 'git') return a.startsWith('worktree') ? 'worktree /nowhere\nbranch refs/heads/main\n' : 'issue-4-map\nmain\n';
    if (a.startsWith('issue list')) return JSON.stringify([issue(4)]);
    if (a.startsWith('pr list')) return '[]';
    return a.startsWith('api') ? '4000' : view('me/fake');
  };
  const collector = createCollector({ repo: '/nowhere', run, projectsDir: root });
  await collector.refreshGithub();
  await collector.refreshLocal();
  const all = collector.history(4);
  assert.deepEqual([all.total, all.mcp, all.entries.length], [112, 2, 100]);
  assert.ok(all.entries.every((e) => e.kind === 'command' && !('failed' in e)));
  const only = collector.history(4, 'mcp');
  assert.deepEqual([only.total, only.mcp], [2, 2]);
  assert.deepEqual(only.entries.map((e) => [e.text, e.kind, e.failed]), [['github: list_issues', 'mcp', undefined], ['github: issue_read', 'mcp', true]]);
  assert.equal(collector.history(4, 'command').total, 112);
  assert.ok(!JSON.stringify([all, only]).includes('SECRET'));
});

test('a history step ends when its result arrives, and says so while it is still running', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dash-steps-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, 'p', 's', 'subagents');
  await mkdir(dir, { recursive: true });
  const path = join(dir, 'agent-1.jsonl');
  const call = (id) => reply(`m-${id}`, id, undefined, [{ type: 'tool_use', id: `t${id}`, name: 'Bash', input: { description: `step ${id}` } }]);
  const result = (id, minute) => row('user', minute, { content: [{ type: 'tool_result', tool_use_id: `t${id}`, content: 'ok' }] });
  // Step 1 finishes after step 2; step 3 has no result yet.
  await writeFile(path, [row('user', 0, { content: 'issue-4-map in me/fake' }), call(1), call(2), result(2, 3)].map(line).join(''));
  const run = async (cmd, args) => {
    const a = args.join(' ');
    if (cmd === 'git') return a.startsWith('worktree') ? 'worktree /nowhere\nbranch refs/heads/main\n' : 'issue-4-map\nmain\n';
    if (a.startsWith('issue list')) return JSON.stringify([issue(4)]);
    if (a.startsWith('pr list')) return '[]';
    return a.startsWith('api') ? '4000' : view('me/fake');
  };
  const collector = createCollector({ repo: '/nowhere', run, projectsDir: root });
  await collector.refreshGithub();
  const steps = async () => {
    await collector.refreshLocal();
    return collector.history(4).entries.map((e) => [e.text, e.end && new Date(e.end).getUTCMinutes(), !!e.running]);
  };
  assert.deepEqual(await steps(), [['step 1', undefined, true], ['step 2', 3, false]].toSorted((a, b) => b[2] - a[2]));
  // The result arrives in a later read than its call.
  await appendFile(path, [result(1, 4), call(5)].map(line).join(''));
  assert.deepEqual(await steps(), [['step 5', undefined, true], ['step 1', 4, false], ['step 2', 3, false]]);
  // Once the agent has ended, an unfinished step shows its start only, in its place by time.
  await appendFile(path, line(reply('m-end', 6, undefined, [], { stop_reason: 'end_turn' })));
  assert.deepEqual(await steps(), [['step 5', undefined, false], ['step 1', 4, false], ['step 2', 3, false]]);
});

test('recent activity joins an issue closing with the merge of its pull request', () => {
  const closed = (number, closedAt) => issue(number, { state: 'CLOSED', stateReason: 'COMPLETED', closedAt });
  const merged = (number, headRefName, mergedAt) => ({ number, title: 'pr', state: 'MERGED', headRefName, mergedAt, url: 'u' });
  const list = recentActivity(
    [closed(1, '2026-01-01T10:00:05Z'), closed(2, '2026-01-01T08:00:00Z')],
    [merged(8, 'issue-1-x', '2026-01-01T10:00:00Z'), merged(9, 'issue-2-y', '2026-01-01T09:00:00Z')],
  );
  assert.deepEqual(list.map((a) => [a.kind, a.n, a.pr]), [['done', 1, 8], ['merged', 9, undefined], ['done', 2, undefined]]);
});

test('what happens next', () => {
  const item = (n, status, extra = {}) => ({ n, status, waitingOn: [], unlisted: 0, pr: null, ...extra });
  assert.deepEqual(nextSteps([]), []);
  assert.deepEqual(nextSteps([item(1, 'done')]), [{ kind: 'allDone' }]);
  assert.deepEqual(nextSteps([item(8, 'working'), item(9, 'waiting', { waitingOn: [8] })]), [{ kind: 'unblocks', ids: [8], then: [9] }]);
  assert.deepEqual(nextSteps([item(8, 'working'), item(7, 'review', { pr: { ci: 'success' } }), item(9, 'waiting', { waitingOn: [8, 7] })]),
    [{ kind: 'unblocks', ids: [7, 8], then: [9] }]);
  assert.deepEqual(nextSteps([
    item(1, 'review', { pr: { ci: 'failure' } }), item(2, 'owner'), item(3, 'waiting', { waitingOn: [2] }),
    item(4, 'ready'), item(5, 'working'), item(6, 'waiting', { waitingOn: [5] }),
  ]), [{ kind: 'ciFailed', ids: [1] }, { kind: 'owner', ids: [2], then: [3] }, { kind: 'unblocks', ids: [5], then: [6] }]);
  // Nothing is promised for an issue that also waits on one that is not listed.
  assert.deepEqual(nextSteps([item(8, 'working'), item(9, 'waiting', { waitingOn: [8], unlisted: 1 })]), [{ kind: 'running', ids: [8] }]);
});

const row = (type, minute, message) => ({ type, timestamp: new Date(NOW + minute * 60_000).toISOString(), message });
const reply = (id, minute, usage, content = [], extra = {}) => row('assistant', minute, { id, model: 'claude-a', content, usage, ...extra });

test('tokens count each response once, and time skips long gaps', () => {
  const usage = { input_tokens: 2, output_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 5 };
  const acc = [reply('m1', 0, usage), reply('m1', 1, usage), reply('m2', 5, { ...usage, output_tokens: 1 }), reply('m3', 60, usage), reply('m3', 62, usage)]
    .reduce(addRow, newRecord());
  assert.equal(totalSpan(acc.spans), 7 * 60_000);
  const other = [reply('m1', 3, usage), reply('m4', 8, usage)].reduce(addRow, newRecord());
  const total = usageOf([acc, other]);
  assert.equal(total.activeMs, 10 * 60_000);
  assert.deepEqual(total.models, [{ model: 'claude-a', input: 8, output: 31, cacheRead: 400, cacheWrite: 20, cost: null }]);
  assert.deepEqual([total.cost, total.unpriced], [null, true]);
  assert.equal(usageOf([]), null);
});

test('detecting that an agent has ended', () => {
  const tool = (name) => [{ type: 'tool_use', id: 't', name, input: {} }];
  const result = row('user', 1, { content: [{ type: 'tool_result', content: 'ok' }] });
  const ended = (...rows) => rows.reduce(addRow, newRecord()).ended;
  assert.equal(ended(reply('a', 0, undefined, tool('Bash'))), false);
  assert.equal(ended(reply('a', 0, undefined, tool('Bash')), result), false);
  assert.equal(ended(reply('a', 0, undefined, [], { stop_reason: 'end_turn' })), true);
  assert.equal(ended(reply('a', 0, undefined, tool('SubagentHandback')), result), true);
  assert.equal(ended(row('user', 0, { content: '[Request interrupted by user]' })), true);
  assert.equal(ended(reply('a', 0, undefined, [], { stop_reason: 'end_turn' }), row('user', 2, { content: 'One more thing' })), false);
});

test('stalled agents and what gets announced', () => {
  const agent = (id, n, minutesAgo, extra = {}) => ({ id, issue: n, lastAt: NOW - minutesAgo * 60_000, spans: [[NOW - 100 * 60_000, NOW]], ended: false, ...extra });
  const state = buildState({
    now: NOW,
    issues: [
      issue(1), issue(2), issue(3), issue(4, { state: 'CLOSED' }), issue(5, { labels: [{ name: 'needs-owner' }] }),
      issue(6, { labels: [{ name: 'needs-owner' }], blockedBy: blocked(1) }), issue(7),
    ],
    prs: [{ number: 20, title: 'p', state: 'OPEN', headRefName: 'issue-7-x', headRefOid: 'abc', statusCheckRollup: [{ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'FAILURE' }], url: 'u' }],
    agents: [
      agent('stalled', 1, 35), agent('ended', 2, 35, { ended: true }), agent('old', 3, 35, { spans: [[NOW - 90 * 60_000, NOW - 30 * 60_000]] }),
      agent('new', 3, 1, { spans: [[NOW - 5 * 60_000, NOW]] }), agent('closed', 4, 35), agent('ancient', 2, 25 * 60),
    ],
  });
  assert.deepEqual(state.agents.map((a) => [a.id, a.stalled]), [['new', false], ['stalled', true]]);
  assert.equal(state.issues[0].status, 'working'); // stalled work is still not offered as ready
  assert.deepEqual(state.alerts.map((a) => a.key), ['owner:5', 'ci:20:abc', 'stall:stalled:quiet']);
  assert.ok(!JSON.stringify(state).includes('spans'));
});

test('records are read incrementally and half-written lines wait', async (t) => {
  const root = await fakeProjects();
  t.after(() => rm(root, { recursive: true, force: true }));
  const read = createAgentReader(root);
  const context = { worktrees: [], branches: ['issue-4-map'], evidence: ['me/fake'], matched: new Map() };
  const path = join(root, 'p', 's', 'subagents', 'agent-1.jsonl');
  assert.equal((await read(context))[0].history.length, 1);
  const next = line(reply('m-next', 1, { output_tokens: 3 }, [{ type: 'tool_use', name: 'Bash', input: { description: '画面を確認' } }]));
  const bytes = Buffer.from(next);
  const cut = bytes.indexOf(Buffer.from('画面')) + 1; // cut inside a multibyte character
  await appendFile(path, bytes.subarray(0, cut));
  assert.equal((await read(context))[0].activity, 'Check types');
  await appendFile(path, bytes.subarray(cut));
  const [a, b] = await Promise.all([read(context), read(context)]);
  assert.deepEqual([a[0].activity, b[0].history.length, b[0].usage.size], ['画面を確認', 2, 1]);
});

test('only repositories given at startup can be chosen, and history reveals no contents', { timeout: 20_000 }, async (t) => {
  const root = await fakeProjects();
  const asked = new Set();
  const run = async (cmd, args, cwd) => {
    asked.add(cwd);
    const a = args.join(' ');
    if (cmd === 'git') return a.startsWith('worktree') ? 'worktree /nowhere\nbranch refs/heads/main\n' : 'issue-4-map\nmain\n';
    if (a.startsWith('issue list')) return JSON.stringify([issue(4)]);
    if (a.startsWith('pr list')) return '[]';
    return a.startsWith('api') ? '4000' : view(cwd === '/one' ? 'me/fake' : 'me/two');
  };
  const { server } = createDashboard({ repos: ['/one', '/two'], run, projectsDir: root, localMs: 50, githubMs: 50 });
  const port = await listen(server, 0);
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    await rm(root, { recursive: true, force: true });
  });
  const { body } = await get(port, '/events?repo=0');
  assert.match(body, /"repoId":0/);
  assert.deepEqual([...asked], ['/one']);
  for (const id of ['2', '-1', '%2Ftmp', '/etc']) assert.equal((await get(port, `/events?repo=${id}`)).res.statusCode, 404, id);
  const history = await get(port, '/history?repo=0&n=4');
  assert.deepEqual(JSON.parse(history.body).entries.map((e) => e.text), ['Check types']);
  assert.ok(!history.body.includes('SECRET'));
  const filtered = JSON.parse((await get(port, '/history?repo=0&n=4&kind=mcp')).body);
  assert.deepEqual([filtered.total, filtered.mcp], [0, 0]);
  assert.equal((await get(port, '/history?repo=0&n=4', { host: 'evil.example' })).res.statusCode, 403);
  assert.equal(JSON.parse((await get(port, '/history?repo=1&n=4')).body).total, 0);
});

test('Windows paths in briefs and records match worktrees reported with slashes', () => {
  const context = {
    worktrees: [{ path: 'C:/Users/me/wt/4-map', branch: 'issue-4-map' }],
    branches: ['issue-2-data'],
    evidence: ['C:/Users/me/app', 'C:/Users/me/wt/'],
  };
  assert.equal(matchIssue('Work in C:\\Users\\me\\wt\\4-map', context), 4);
  assert.equal(matchIssue('Work in c:\\users\\me\\WT\\4-map\\src', context), 4);
  assert.equal(matchIssue('Work in /c/Users/me/wt/4-map', context), 4); // Git Bash
  assert.equal(matchIssue('Work in C:\\Users\\me\\wt\\4-map-old', context), null);
  assert.equal(matchIssue('Branch issue-2-data', context, JSON.stringify([{ input: { file_path: 'C:\\Users\\me\\app\\a.ts' } }])), 2);
  assert.equal(matchIssue('Branch issue-2-data in C:\\Users\\me\\wt\\2-data', context), 2);
  assert.equal(matchIssue('Branch issue-2-data in C:\\Users\\me\\app-other', context), null);
  assert.equal(describeTool({ name: 'Edit', input: { file_path: 'C:\\a\\b\\c.ts' } }), 'Edit c.ts');
});

test('a brief with a backslash path reaches the reader', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dash-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, 'p', 's', 'subagents');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'agent-w.jsonl'), line({ type: 'user', message: { content: 'Work in C:\\wt\\map' } }));
  const agents = await createAgentReader(root)({ worktrees: [{ path: 'C:/wt/map', branch: 'issue-9-map' }] });
  assert.deepEqual(agents.map((a) => a.issue), [9]);
});

test('unusable records are reported, and are not the same as having no agents', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dash-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const read = async (path) => {
    const context = { worktrees: [], branches: ['issue-4-map'], evidence: ['me/fake'] };
    const agents = await createAgentReader(path)(context);
    return [agents.length, context.records];
  };
  const project = async (name, files) => {
    const dir = join(root, name, 'p', 's', 'subagents');
    await mkdir(dir, { recursive: true });
    for (const [file, text] of Object.entries(files)) await writeFile(join(dir, file), text);
    return join(root, name);
  };
  assert.deepEqual(await read(join(root, 'absent')), [0, 'missing']);
  await writeFile(join(root, 'file'), '');
  assert.equal((await read(join(root, 'file')))[1], 'unreadable');
  assert.deepEqual(await read(await project('none', {})), [0, null]);
  assert.deepEqual(await read(await project('writing', { 'agent-1.jsonl': '{"type":"us' })), [0, null]);
  assert.deepEqual(await read(await project('shape', { 'agent-1.jsonl': line({ kind: 'turn', text: 'issue-4-map' }) })), [0, 'format']);
  assert.deepEqual(await read(await project('renamed', { 'worker-1.jsonl': transcript })), [0, 'format']);
  const replies = line({ type: 'user', message: { content: 'me/fake issue-4-map' } }) + line({ type: 'reply' }).repeat(6);
  assert.equal((await read(await project('silent', { 'agent-1.jsonl': replies })))[1], 'format');
  assert.deepEqual(await read(await project('good', { 'agent-1.jsonl': transcript })), [1, null]);
});

test('issues are still shown when records cannot be read', async () => {
  const run = async (cmd, args) => {
    const a = args.join(' ');
    if (cmd === 'git') return a.startsWith('worktree') ? 'worktree /nowhere\nbranch refs/heads/main\n' : 'main\n';
    if (a.startsWith('issue list')) return JSON.stringify([issue(4)]);
    if (a.startsWith('pr list')) return '[]';
    return a.startsWith('api') ? '4000' : view('me/fake');
  };
  for (const readAgents of [createAgentReader(join(tmpdir(), 'dash-absent-records')), async () => { throw new Error('x'); }]) {
    const collector = createCollector({ repo: '/nowhere', run, readAgents });
    await collector.refreshGithub();
    await collector.refreshLocal();
    const state = collector.snapshot();
    assert.equal(state.issues.length, 1);
    assert.match(state.records, /^(missing|unreadable)$/);
  }
});

test('failures are sent as a kind and a detail', async () => {
  const failing = (kind, message) => async () => { throw Object.assign(new Error(message), kind && { kind }); };
  for (const [kind, expected] of [['gh-auth', 'gh-auth'], [undefined, 'other']]) {
    const collector = createCollector({ repo: '/nowhere', run: failing(kind, 'boom'), readAgents: async () => [] });
    await collector.refreshGithub();
    await collector.refreshLocal();
    const state = collector.snapshot();
    assert.deepEqual(state.githubError, { kind: expected, detail: 'boom' });
    assert.deepEqual(state.localError, { kind: expected, detail: 'boom' });
  }
});

test('CLAUDE_CONFIG_DIR moves the records folder', () => {
  assert.equal(projectsDirOf({ CLAUDE_CONFIG_DIR: join('x', 'config') }), join('x', 'config', 'projects'));
  assert.match(projectsDirOf({}), /[\\/]\.claude[\\/]projects$/);
});

test('terminal language follows the locale variables, defaulting to English', () => {
  const of = (env, platform = 'linux', system = () => 'ja-JP') => terminalLanguage(env, platform, system);
  assert.equal(of({ LANG: 'ja_JP.UTF-8' }), 'ja');
  assert.equal(of({ LANG: 'ja_JP.UTF-8', LC_ALL: 'en_US.UTF-8' }), 'en');
  assert.equal(of({ LANG: 'en_US', LC_MESSAGES: 'ja_JP' }), 'ja');
  assert.equal(of({ LANG: 'C' }), 'en');
  assert.equal(of({}), 'en');
  assert.equal(of({}, 'win32'), 'ja');
});

test('--open uses the command of each platform', () => {
  assert.deepEqual(openCommand('darwin', 'u'), ['open', ['u']]);
  assert.deepEqual(openCommand('win32', 'u'), ['cmd', ['/c', 'start', '', 'u']]);
  assert.deepEqual(openCommand('linux', 'u'), ['xdg-open', ['u']]);
});

test('finds a running dashboard only for the same repositories and version', async (t) => {
  const { server } = createDashboard({ repos: ['/one', '/two'], ids: ['one', 'two'], version: 'v1' });
  const port = await listen(server, 0);
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const url = `http://127.0.0.1:${port}/`;
  assert.deepEqual(await findRunning(port, ['one'], 'v1'), { url });
  assert.deepEqual(await findRunning(port, ['two'], 'v1'), { url: `${url}?repo=1` });
  assert.deepEqual(await findRunning(port, ['two', 'one'], 'v1'), { url: `${url}?repo=1` });
  assert.deepEqual(await findRunning(port, ['one'], 'v2'), { older: url });
  assert.deepEqual(await findRunning(port, ['one', 'three'], 'v1'), {});
  assert.deepEqual(await findRunning(0, ['one'], 'v1'), {});
  assert.match(codeVersion(), /^[0-9a-f]{16}$/);
});

test('starting the server serves the page, and a second start reuses it', { timeout: 60_000 }, async (t) => {
  const repo = await mkdtemp(join(tmpdir(), 'dash-repo-'));
  execFileSync('git', ['init', '-q', repo]);
  const free = createDashboard({ repos: ['/x'] }).server;
  const port = await listen(free, 0);
  await new Promise((ok) => free.close(ok));
  // Never the real ~/.banto.
  const env = { ...process.env, LANG: 'C', LC_ALL: '', LC_MESSAGES: '', BANTO_HOME: join(repo, 'home'), BANTO_SAVE_DIR: '', BANTO_NO_SAVE: '' };
  const child = spawn(process.execPath, [SERVER, repo, '--port', String(port)], { env });
  t.after(async () => {
    const exited = new Promise((ok) => child.once('exit', ok));
    child.kill();
    await exited;
    // On Windows, a git or gh the server had started can hold the folder a moment longer.
    await rm(repo, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const output = await new Promise((ok, fail) => {
    let text = '';
    child.stdout.on('data', (chunk) => {
      text += chunk;
      if (text.includes('Ctrl+C')) ok(text);
    });
    child.stderr.on('data', (chunk) => fail(new Error(String(chunk))));
    child.on('exit', (code) => fail(new Error(`exited with ${code}`)));
  });
  const url = /dashboard: (http:\S+)/.exec(output)[1];
  const page = await get(Number(new URL(url).port), '/');
  assert.equal(page.res.statusCode, 200);
  assert.ok(!page.body.includes('\r'));
  const script = await get(Number(new URL(url).port), '/page/product.js');
  assert.ok(!page.body.includes('{{') && script.body.includes(`const PRODUCT = '${PRODUCT}';`));
  assert.ok(script.body.includes(`const PRODUCT_URL = '${PRODUCT_URL}';`) && page.body.includes(`href="${PRODUCT_URL}"`));

  const again = await new Promise((ok, fail) => {
    execFile(process.execPath, [SERVER, repo, '--port', String(port)], { env, timeout: 30_000 }, (e, stdout) => (e ? fail(e) : ok(stdout)));
  });
  assert.equal(again.split('\n')[0], `${PRODUCT} dashboard is already running: ${url}`);
  // Each start prints a fresh link for changing settings, also when the dashboard was already there.
  const links = [output, again].map((text) => /http:\S+#settings&key=(\S+)/.exec(text)[1]);
  assert.notEqual(links[0], links[1]);
  assert.match(output, /No settings yet/);
});

// ---------- Costs (expected values are worked out by hand from the price list) ----------

const M = 1_000_000;
const spend = (model, usage) => usageOf([addRow(newRecord(), reply('m', 0, usage, [], { model }))]).cost;
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

test('cost: 5-minute and 1-hour cache writes are priced apart, and no breakdown means 5 minutes', () => {
  near(spend('claude-sonnet-5-5', {
    input_tokens: M, output_tokens: M, cache_read_input_tokens: M, cache_creation_input_tokens: 2 * M,
    cache_creation: { ephemeral_5m_input_tokens: M, ephemeral_1h_input_tokens: M },
  }), 2 + 10 + 0.1 + 2.5 + 4);
  near(spend('claude-sonnet-5-5', { cache_creation_input_tokens: M }), 2.5);
});

test('cost: fast mode, US-only inference, and web searches', () => {
  const million = { input_tokens: M, output_tokens: M, cache_read_input_tokens: M, cache_creation_input_tokens: M };
  near(spend('claude-opus-5-5', { ...million, speed: 'fast' }), 8 + 40 + 0.4 + 10);
  near(spend('claude-fable-5-2', { input_tokens: M, speed: 'fast' }), 16);
  near(spend('claude-opus-5', { output_tokens: M, speed: 'fast' }), 50);
  assert.equal(spend('claude-sonnet-5-5', { input_tokens: M, speed: 'fast' }), null); // no fast price is listed
  near(spend('claude-sonnet-5-5', { input_tokens: M, inference_geo: 'us' }), 2.2);
  near(spend('claude-haiku-4-5', { input_tokens: M, inference_geo: 'us' }), 1); // older than 4.6
  near(spend('claude-sonnet-5-5', { input_tokens: M, server_tool_use: { web_search_requests: 1000 }, inference_geo: 'us' }), 2.2 + 10);
});

test('cost: Haiku 5.5 changes price above 100,000 prompt tokens, request by request', () => {
  const usage = (input) => ({ input_tokens: input, cache_read_input_tokens: 30_000, cache_creation_input_tokens: 30_000 });
  near(spend('claude-haiku-5-5', usage(40_000)), 0.00805); // exactly 100,000
  near(spend('claude-haiku-5-5', usage(40_001)), 0.0402505);
  const two = [reply('a', 0, usage(40_000), [], { model: 'claude-haiku-5-5' }), reply('b', 1, usage(40_000), [], { model: 'claude-haiku-5-5' })];
  near(usageOf([two.reduce(addRow, newRecord())]).cost, 2 * 0.00805);
});

test('cost: repeated rows count once, suffixes are ignored, unknown models are left out', () => {
  near(spend('claude-haiku-4-5-20251001', { input_tokens: M }), 1);
  near(spend('claude-opus-5-6[1m]', { input_tokens: M }), 4);
  assert.equal(costOf({ model: 'claude-next-9', input: M, output: 0, cacheRead: 0, cacheWrite: 0 }), null);
  const row = (id, model) => reply(id, 0, { input_tokens: M }, [], { model });
  const usage = usageOf([[row('a', 'claude-sonnet-5'), row('a', 'claude-sonnet-5'), row('b', 'claude-next-9')].reduce(addRow, newRecord())]);
  assert.deepEqual(usage.models.map((m) => [m.model, m.cost]), [['claude-next-9', null], ['claude-sonnet-5', 2]]);
  assert.deepEqual([usage.cost, usage.unpriced], [2, true]);
});

// ---------- Translations ----------

const source = async (name) => (await readFile(new URL(name, import.meta.url), 'utf8')).replace(/\r\n?/g, '\n');
// The server's own parts, which also hold the terminal messages and the words the page looks up.
const SERVER_PARTS = ['config.mjs', 'judge.mjs', 'prices.mjs', 'state.mjs', 'stuck.mjs', 'records.mjs', 'collect.mjs', 'http.mjs', 'served.mjs', 'server.mjs'];
// The page's files one after another, and the server's.
const sources = async (names) => (await Promise.all(names.map((name) => source(`./${name}`)))).join('\n');
const pageSource = () => sources(PAGE_FILES);
// A block between markers, without the module's "export" words.
const block = async (file, name) => new RegExp(`// ${name}:start\n([\\s\\S]*?)// ${name}:end`).exec(await source(file))[1].replace(/^export /gm, '');
const messageBlocks = async () => `${(await Promise.all(['en-dialogs', 'en', 'ja-dialogs', 'ja'].map((f) => block(`./page/${f}.js`, 'messages')))).join('')}const MESSAGES = { en, ja };\n`;
const pageMessages = async () => new Function('PRODUCT', `${await messageBlocks()}return MESSAGES;`)(PRODUCT);
// Every leaf as "path type", so that a missing or differently shaped entry shows up.
const shape = (value, path = '') => (value !== null && typeof value === 'object'
  ? Object.entries(value).flatMap(([k, v]) => shape(v, `${path}.${k}`)).sort()
  : [`${path} ${typeof value}`]);

test('English and Japanese have the same entries', async () => {
  const page = await pageMessages();
  assert.deepEqual(shape(page.ja), shape(page.en));
  assert.deepEqual(shape(TERMINAL.ja), shape(TERMINAL.en));
});

test('every key the page and the server use has a message', async () => {
  const [html, server, page] = [await pageSource(), await sources(SERVER_PARTS), await pageMessages()];
  const keys = (text, pattern) => [...new Set([...text.matchAll(pattern)].map((m) => m[1]))];
  const has = (table, list, label) => {
    assert.ok(list.length, label);
    for (const key of list) assert.ok(Object.hasOwn(table, key), `${label}: ${key}`);
  };
  has(page.en, keys(html, /data-i18n(?:-label)?="(\w+)"/g), 'markup');
  has(page.en, keys(html, /(?<![\w.])t\.(\w+)/g), 'script');
  has(TERMINAL.en, keys(server, /(?<![\w.])msg\.(\w+)/g), 'terminal');
  has(page.en.next, keys(server, /(?<![\w.])say\((?:[^,']*\? )?'(\w+)'/g).concat(keys(server, /kind: '(allDone)'/g), 'nothing'), 'next');
  has(page.en.errors, keys(server, /kind(?:: | = )'((?:rate|gh-[\w-]+))'/g).concat('git-missing', 'other'), 'errors');
  has(page.en.alert, keys(server, /kind: '(\w+)', n: (?:i\.n\b|a\.issue\b)/g), 'alerts');
  has(page.en.records, keys(server, /'(missing|unreadable|format)'/g), 'records');
});

test('every sharing word the page uses has a message', async () => {
  const [html, page] = [await pageSource(), await pageMessages()];
  const used = [...html.matchAll(/(?<![\w.])(?:words|t\.sharing)\.(\w+)/g)].map((m) => m[1]);
  assert.ok(used.length);
  for (const key of used) assert.ok(Object.hasOwn(page.en.sharing, key), key);
});

test('no text is written into the markup, and Japanese stays in the Japanese tables', async () => {
  for (const name of [...PAGE_FILES, ...SERVER_PARTS, 'access.mjs', '../settings.mjs']) {
    const rest = (await source(name)).replace(/\/\/ ja:start[\s\S]*?\/\/ ja:end/g, '');
    assert.doesNotMatch(rest, /[\u3000-\u30ff\u4e00-\u9fff\uff00-\uffef]/, name);
  }
  const body = /<body>([\s\S]*?)<script /.exec(await source('./index.html'))[1];
  const text = body.replace(/<[^>]*>/g, ' ').split(/\s+/).filter((w) => w && !['{{product}}', '-'].includes(w));
  assert.deepEqual(text, []);
});

// ---------- Sharing ----------

const sharing = async () => {
  const share = await block('./page/share-data.js', 'share');
  return new Function('PRODUCT', `${await messageBlocks()}${share}return { MESSAGES, shareData, shareText, postUrl, postLength };`)(PRODUCT);
};
const money = (value) => `$${value.toFixed(2)}`;
const nothing = { repo: false, titles: false, cost: false, link: false };
const everything = { repo: true, titles: true, cost: true, link: true };
// A state that carries something private everywhere it could.
const privateState = () => ({
  repo: 'folder-SECRET',
  github: { name: 'someone/app', url: 'https://github.com/someone/app', public: false },
  progress: { done: 1, total: 3 },
  githubError: { detail: 'ERROR-SECRET' },
  localError: { detail: 'ERROR-SECRET' },
  totals: { activeMs: 60_000, cost: 1.5, unpriced: false, models: [{ model: 'MODEL-SECRET' }] },
  agents: [{ id: 'agent-SECRET', activity: 'HISTORY-SECRET', stalled: false }, { id: 'b', stalled: true }],
  activity: [{ title: 'RECENT-SECRET' }],
  decisions: [{ n: 2, state: 'asked', title: 'T-SECRET', url: 'URL-SECRET', question: 'QUESTION-SECRET', answer: 'ANSWER-SECRET', decision: 'REPLY-SECRET' }],
  issues: [
    { n: 1, status: 'done', title: 'DONE-SECRET', blockedBy: [], url: 'URL-SECRET' },
    {
      n: 2, status: 'working', blockedBy: [1], labels: ['LABEL-SECRET'],
      title: 'Fix /Users/someone/app/a.ts, C:\\Users\\someone\\b.ts and ~/notes for someone@example.com on issue-2-login (wt-SECRET, feature/SECRET)',
      worktree: { path: 'wt-SECRET', branch: 'feature/SECRET', subject: 'SUBJECT-SECRET' },
      criteria: [{ done: false, text: 'CRITERION-SECRET' }],
      agents: [{ activity: 'HISTORY-SECRET' }], pr: { head: 'HEAD-SECRET' },
    },
    { n: 3, status: 'dropped', title: 'DROPPED-SECRET', blockedBy: [2] },
  ],
});
const PRIVATE = /SECRET|Users|someone@|example\.com|notes|issue-2|a\.ts|b\.ts/;

test('sharing: only numbers are included unless chosen', async () => {
  const { shareData, shareText, MESSAGES } = await sharing();
  const data = shareData(privateState(), nothing, PRODUCT_URL);
  assert.deepEqual(data, {
    done: 1, total: 3, running: 1, activeMs: 60_000, nodes: ['done', 'working'], edges: [[0, 1]],
    repo: null, titles: [], cost: null, link: null,
  });
  for (const lang of ['en', 'ja']) assert.doesNotMatch(shareText(data, MESSAGES[lang].sharing, money), /someone|\$|Fix/);
});

test('sharing: paths, histories, addresses, branches, and errors never get in, whatever is chosen', async () => {
  const { shareData, shareText, MESSAGES } = await sharing();
  const data = shareData(privateState(), everything, PRODUCT_URL);
  assert.deepEqual(Object.keys(data), ['done', 'total', 'running', 'activeMs', 'nodes', 'edges', 'repo', 'titles', 'cost', 'link']);
  assert.equal(data.repo, 'someone/app');
  assert.equal(data.titles.length, 1);
  assert.match(data.titles[0], /^Fix …/);
  assert.deepEqual(data.cost, { amount: 1.5, partly: false });
  assert.equal(data.link, PRODUCT_URL);
  assert.doesNotMatch(JSON.stringify(data), PRIVATE);
  for (const lang of ['en', 'ja']) assert.doesNotMatch(shareText(data, MESSAGES[lang].sharing, money), PRIVATE, lang);
});

test('sharing: paths in titles are cut even without spaces or in other scripts, and ordinary slashes stay', async () => {
  const { shareData } = await sharing();
  const titleOf = (title) => shareData({ ...privateState(), issues: [{ n: 1, status: 'working', title, blockedBy: [] }] }, everything, PRODUCT_URL).titles[0];
  assert.equal(titleOf('設定/Users/someone/秘密/a.ts を直す'), '設定… を直す');
  assert.equal(titleOf('Read /home/太郎/メモ, then /data/顧客/一覧'), 'Read … then …');
  assert.equal(titleOf('公開/非公開/限定 and input/output/cache'), '公開/非公開/限定 and input/output/cache');
});

test('sharing: a repository without a GitHub name is not named after its folder', async () => {
  const { shareData } = await sharing();
  const data = shareData({ ...privateState(), github: null, totals: null }, everything, PRODUCT_URL);
  assert.deepEqual([data.repo, data.cost, data.activeMs], [null, null, null]);
});

test('sharing: the words read naturally for none, one, and all, and state what an amount is', async () => {
  const { shareText, MESSAGES } = await sharing();
  const say = (lang, extra) => shareText({ done: 0, total: 0, running: 0, repo: null, titles: [], cost: null, ...extra }, MESSAGES[lang].sharing, money);
  assert.equal(say('en'), 'Progress with Banto: no issues yet.');
  assert.equal(say('en', { total: 1 }), 'Progress with Banto: 1 issue planned, none done yet.');
  assert.equal(say('en', { done: 1, total: 1 }), 'Progress with Banto: the only issue is done.');
  assert.equal(say('en', { done: 5, total: 5 }), 'Progress with Banto: all 5 issues are done.');
  assert.equal(say('en', { done: 1, total: 4, running: 1, repo: 'a/b' }), 'a/b with Banto: 1 of 4 issues done. 1 agent is working now.');
  assert.equal(say('ja'), 'Bantoでの進み具合: Issueはまだありません。');
  assert.equal(say('ja', { done: 1, total: 1 }), 'Bantoでの進み具合: 1件のIssueが完了しました。');
  assert.equal(say('ja', { done: 1, total: 4, running: 2 }), 'Bantoでの進み具合: Issue 4件中1件が完了。担当2人が作業中です。');
  assert.match(say('en', { cost: { amount: 2, partly: false } }), /\$2\.00 so far \(estimate at API list prices\)/);
  assert.match(say('ja', { cost: { amount: 2, partly: true } }), /\$2\.00\(API標準料金換算の目安、単価が不明な分を除く\)/);
  assert.match(say('en', { titles: ['x'.repeat(50), 'b', 'c'] }), /In progress: x{31}…; b; \+1 more\./);
});

test('sharing: the post window gets the text and the link, and long posts are noticed', async () => {
  const { postUrl, postLength } = await sharing();
  assert.equal(postUrl('a & b\n#1', null), 'https://x.com/intent/tweet?text=a%20%26%20b%0A%231');
  const url = new URL(postUrl('完了 3', PRODUCT_URL));
  assert.deepEqual([url.searchParams.get('text'), url.searchParams.get('url')], ['完了 3', PRODUCT_URL]);
  assert.equal(postLength('abc', null), 3);
  assert.equal(postLength('完了…', PRODUCT_URL), 2 + 2 + 2 + 24);
});

test('a repository is private unless GitHub says it is public', async () => {
  const answers = [[view('me/a', 'PUBLIC'), true], [view('me/a'), false], [view('me/a', 'INTERNAL'), false], [new Error('x'), null]];
  for (const [answer, expected] of answers) {
    const run = async (cmd, args) => {
      if (args.includes('view')) {
        if (answer instanceof Error) throw answer;
        return answer;
      }
      return args[0] === 'api' ? '4000' : '[]';
    };
    const collector = createCollector({ repo: '/nowhere', run, readAgents: async () => [] });
    await collector.refreshGithub();
    assert.deepEqual(collector.snapshot().github,
      expected === null ? null : { name: 'me/a', url: 'https://github.com/me/a', public: expected });
  }
});

// ---------- Comments ----------

const comment = (id, n, login, body, at = '2026-01-01T00:00:00Z', updated = at) => ({
  id, body, created_at: at, updated_at: updated, user: { login, type: 'User' },
  issue_url: `https://api.github.com/repos/me/app/issues/${n}`, html_url: `https://github.com/me/app/issues/${n}#issuecomment-${id}`,
});

test('records on the page come from the comments, asked for by what changed and not too often', async () => {
  const asked = [];
  // Recent times, so that they fall inside what the first look covers.
  const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
  const first = ago(60);
  let answers = [comment(1, 4, 'me', `<!-- banto:question -->\n> [!NOTE]\n> **Banto: question**\n\n**Which** one?\n1. a\n${'x'.repeat(2000)}`, first)];
  const run = async (cmd, args) => {
    const a = args.join(' ');
    if (a.startsWith('api user')) return 'me\n';
    if (a.includes('sort=created')) return JSON.stringify(answers);
    if (a.includes('issues/comments')) {
      asked.push(/since=([^&]+)/.exec(a)[1]);
      return JSON.stringify([answers]);
    }
    if (a.startsWith('issue list')) return JSON.stringify([issue(4)]);
    if (a.startsWith('pr list')) return JSON.stringify([{ number: 9, title: 'pr', state: 'OPEN', headRefName: 'issue-4-x', url: 'u' }]);
    return a.startsWith('api') ? '4000' : view('me/fake');
  };
  const collector = createCollector({ repo: '/nowhere', run, readAgents: async () => [], owner: undefined, commentsMs: 0 });
  await collector.refreshGithub();
  let [record] = collector.snapshot().decisions;
  assert.deepEqual([record.n, record.state, record.title, record.question], [4, 'asked', 'Issue 4', 'Which one?']);
  // Only what the page shows is sent, cut to size, never the whole comment.
  assert.ok(record.background.length <= 500 && record.more);

  // An answer written on the pull request belongs to the issue's record when the question is there too.
  answers = [comment(2, 4, 'me', '1', ago(30)), comment(3, 4, 'stranger', 'STRANGER', ago(20))];
  await collector.refreshGithub();
  [record] = collector.snapshot().decisions;
  assert.deepEqual([record.state, record.answer, record.decision], ['answered', '1', null]);
  assert.ok(!JSON.stringify(collector.snapshot()).includes('STRANGER'));
  assert.equal(asked[1], first);

  answers = [comment(5, 4, 'me', '<!-- banto:decision re=2 -->\n> [!NOTE]\n> **Banto: decision**\n\nUse a.\n\n**Answer received**: 1 (a)\n**Next**: NEXT-LINE', ago(10))];
  await collector.refreshGithub();
  [record] = collector.snapshot().decisions;
  assert.deepEqual([record.state, record.question, record.answer, record.decision], ['replied', 'Which one?', '1 (a)', 'Use a.']);
  assert.match(record.url, /issuecomment-5$/);
  assert.equal(record.next, 'NEXT-LINE');

  const slow = createCollector({ repo: '/nowhere', run, readAgents: async () => [] });
  await slow.refreshGithub();
  await slow.refreshGithub();
  assert.equal(asked.length, 4);
});

test('a thread on a pull request is shown under its issue', () => {
  const parsed = [{ id: 1, n: 9, author: 'banto', kind: 'question', re: [], body: 'ok?', at: 'a', updated: 'a', url: 'u' }];
  const [record] = recordsOf(parsed, [issue(4)], [{ number: 9, title: 'pr', headRefName: 'issue-4-x' }]);
  assert.deepEqual([record.n, record.title], [4, 'Issue 4']);
});

test('a graph line is faint only when a longer path already implies it', async () => {
  const code = await block('./page/layout.js', 'implied');
  const issues = [[1], [2, 1], [3, 2], [4, 1, 3], [5, 6], [6, 5]].map(([n, ...blockedBy]) => ({ n, blockedBy }));
  const implied = new Function(`${code}return impliedBy;`)()(issues);
  assert.equal(implied(1, 4), true);
  assert.equal(implied(3, 4), false);
  assert.equal(implied(1, 2), false);
  // A cycle must end.
  assert.equal(implied(6, 5), false);
});

test('the page shows times of day, not how long ago', async () => {
  assert.doesNotMatch(await pageSource(), /\bago\b|\u79d2\u524d|\u5206\u524d|\u6642\u9593\u524d|\u65e5\u524d(?!\u63d0)/);
});

test('the page puts comment text in as text only', async () => {
  assert.doesNotMatch(await pageSource(), /innerHTML|outerHTML|insertAdjacentHTML/);
});

test('signed out, what was shown stays, and signing in brings it back', async () => {
  let signedIn = true;
  const run = async (cmd, args) => {
    // Signed out, rate_limit still answers, with no quota for GraphQL.
    if (args[1] === 'rate_limit') return signedIn ? '5000' : '0';
    if (!signedIn) throw Object.assign(new Error('gh: Requires authentication (HTTP 401)'), { kind: 'gh-auth' });
    if (args[0] === 'issue') return JSON.stringify([{ number: 1, title: 'one', state: 'OPEN', labels: [], blockedBy: { nodes: [] }, body: '' }]);
    if (args[0] === 'repo') return JSON.stringify({ nameWithOwner: 'o/n', url: 'https://github.com/o/n' });
    return args.includes('.login') ? 'me' : '[]';
  };
  const collector = createCollector({ repo: '/nowhere', run, readAgents: async () => [] });
  await collector.refreshGithub();
  signedIn = false;
  await collector.refreshGithub();
  assert.equal(collector.snapshot().githubError.kind, 'gh-auth');
  assert.equal(collector.snapshot().issues.length, 1);
  assert.equal(collector.githubDelay(), 15_000);
  signedIn = true;
  await collector.refreshGithub();
  assert.equal(collector.snapshot().githubError, null);
});

const pull = (number, headRefName, baseRefName = 'main', extra = {}) => ({ number, title: 'pr', state: 'OPEN', headRefName, baseRefName, url: 'u', ...extra });
const handed = (n, id = 1) => ({ id, n, author: 'banto', kind: 'review', re: [], body: 'Look at **this**.\n\n**Checked**: x', at: `2026-01-01T00:00:0${id}Z`, updated: `2026-01-01T00:00:0${id}Z`, url: 'u' });

test('a review by Claude and one by the user are told apart, and the latter is announced', () => {
  const input = { issues: [issue(1), issue(2)], prs: [pull(11, 'issue-1-a'), pull(12, 'issue-2-b')], comments: [handed(12)] };
  const state = buildState(input);
  assert.deepEqual(state.issues.map((i) => [i.status, i.review?.look ?? null]), [['review', null], ['yours', 'Look at this.']]);
  assert.deepEqual(state.alerts, [{ key: 'review:1', kind: 'owner', n: 2, title: 'Issue 2' }]);
  assert.deepEqual(state.next.map((l) => [l.kind, l.ids]), [['yours', [2]], ['reviewing', [1]]]);
  // It is not a question, so it is not among the decisions.
  assert.deepEqual(state.decisions, []);
  const wrote = { ...handed(12, 2), author: 'owner', kind: null, body: 'Rename it' };
  assert.equal(buildState({ ...input, comments: [handed(12), wrote] }).issues[1].status, 'review');
  assert.equal(buildState({ ...input, comments: [handed(12), wrote], readsComments: false }).issues[1].status, 'yours');
});

test('stacked pull requests have a place, also before the top one is opened', () => {
  const tree = (branch) => ({ path: `/w/${branch}`, branch });
  const state = buildState({
    issues: [issue(1), issue(2, { blockedBy: blocked(1) }), issue(3, { blockedBy: blocked(2) }), issue(4), issue(5, { blockedBy: blocked(1, 4) })],
    prs: [pull(11, 'issue-1-a'), pull(12, 'issue-2-b', 'issue-1-a'), pull(14, 'issue-4-d')],
    worktrees: ['issue-1-a', 'issue-2-b', 'issue-3-c', 'issue-5-e'].map(tree),
  });
  assert.deepEqual(state.issues.map((i) => i.stack), [{ at: 1, of: 3, on: null }, { at: 2, of: 3, on: 1 }, { at: 3, of: 3, on: 2 }, null, null]);
  assert.equal(state.issues[2].status, 'working');
});

test('what the owner has to do is the request section, or else the unchecked items', () => {
  assert.deepEqual(todoOf('## Goal\n- [ ] x\n## What I need from you\n\n1. **Sign** up\n2. b\n- [x] done\n3. c\n4. d\n## Other\nno'), { items: ['Sign up', 'b', 'c'], more: 1 });
  assert.deepEqual(todoOf('- [x] a\n- [ ] b'), { items: ['b'], more: 0 });
  assert.deepEqual(todoOf(''), { items: [], more: 0 });
});
