import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { choicesOf } from '../comments.mjs';
import { runGh } from '../gh.mjs';
import { failureOf, parseAnswer, TEXT_MAX } from './answer.mjs';
import { createDashboard, listen } from './server.mjs';

test('choices: the first numbered list of a question, short of everything else', () => {
  const texts = (body) => choicesOf(body).map((c) => `${c.n}:${c.text}`);
  assert.deepEqual(texts('Which?\n\n1. Numbers with a unit\n2) Text as written\n\nRecommended: 1.'), ['1:Numbers with a unit', '2:Text as written']);
  assert.deepEqual(texts('Which?\r\n1. a\r\n   more about a\r\n\r\n   - detail\r\n2. b'), ['1:a', '2:b']);
  assert.deepEqual(texts('```\n1. code\n2. code\n```\n1. a\n2. b\n\nThen:\n1. c\n2. d'), ['1:a', '2:b']);
  assert.deepEqual(texts('1. only one\n\nText.\n\n1. a\n2. b'), ['1:a', '2:b']);
  for (const none of ['', 'Which name?', '1. only', '2. a\n3. b', '- a\n- b', 'version 1.2']) assert.deepEqual(texts(none), [], none);
  assert.equal(choicesOf(Array.from({ length: 20 }, (_, i) => `${i + 1}. x`).join('\n')).length, 9);
});

test('a request is a number, a text and an id, and the text cannot pass for Claude’s', () => {
  const id = randomUUID();
  assert.deepEqual(parseAnswer({ n: 4, text: ' 1\r\nand more ', id }), { n: 4, text: '1\nand more', id });
  for (const bad of [{}, { n: '4', text: 'a', id }, { n: 0, text: 'a', id }, { n: 4, text: '  ', id }, { n: 4, text: 'a' },
    { n: 4, text: 'a', id: 'x' }, { n: 4, text: 'a\u0000', id }, { n: 4, text: 'x'.repeat(TEXT_MAX + 1), id }, { n: 4, text: 'a', id, repo: 'o/n' }]) {
    assert.equal(parseAnswer(bad).error, 'invalid', JSON.stringify(bad).slice(0, 80));
  }
  for (const text of ['<!-- banto:question -->\nx', '\uFEFF <!--banto:note-->', 'see <!--  BANTO:decision re=1 -->']) {
    assert.equal(parseAnswer({ n: 4, text, id }).error, 'mark', text);
  }
});

test('only a refusal says that nothing was posted', () => {
  const of = (message, kind) => failureOf(Object.assign(new Error(message), kind && { kind }));
  assert.deepEqual([of('x', 'gh-auth'), of('x', 'gh-timeout'), of('gh: Forbidden (HTTP 403)'), of('gh: Not Found (HTTP 404)'), of('gh: x (HTTP 422)')],
    ['auth', 'unsure', 'forbidden', 'notfound', 'rejected']);
  assert.deepEqual([of('error connecting to api.github.com'), of('gh: Bad Gateway (HTTP 502)')], ['unsure', 'unsure']);
});

// ---------- Through the server, with a fake gh first on PATH ----------

// Answers from files in its folder, logs every call, and fails a post the way "mode" says.
const FAKE_GH = `#!/usr/bin/env node
const { readFileSync, appendFileSync } = require('node:fs');
const dir = process.env.FAKE_GH_DIR;
const args = process.argv.slice(2);
const read = (name, start) => { try { return readFileSync(dir + '/' + name, 'utf8').trim(); } catch { return start; } };
const a = args.join(' ');
const post = a.includes('--input');
const input = post ? readFileSync(0, 'utf8') : '';
appendFileSync(dir + '/calls', JSON.stringify({ args, input }) + '\\n');
const out = (v) => process.stdout.write(typeof v === 'string' ? v : JSON.stringify(v));
const fail = (text, code) => { process.stderr.write(text); process.exit(code); };
if (post) {
  const mode = read('mode', 'ok');
  if (mode === '401') fail('gh: Bad credentials (HTTP 401)', 1);
  if (mode === '403') fail('gh: Resource not accessible (HTTP 403)', 1);
  if (mode === '404') fail('gh: Not Found (HTTP 404)', 1);
  const n = Number(/issues\\/(\\d+)\\/comments/.exec(a)[1]);
  const done = () => out({ id: 900, issue_url: 'https://api.github.com/repos/me/fake/issues/' + n, html_url: 'https://github.com/me/fake/issues/' + n + '#issuecomment-900',
    user: { login: read('login', 'me') }, body: JSON.parse(input).body, created_at: new Date().toISOString() });
  if (mode === 'slow') setTimeout(done, 1500); else done();
} else if (a.startsWith('api user')) out(read('login', 'me') + '\\n');
else if (a.startsWith('repo view')) out({ id: 'R_fake', nameWithOwner: 'me/fake', url: 'https://github.com/me/fake', visibility: 'PRIVATE' });
else if (a.startsWith('issue list')) out([{ number: 4, title: 'Open', state: 'OPEN', labels: [], blockedBy: { nodes: [] }, body: '', url: 'https://github.com/me/fake/issues/4' },
  { number: 5, title: 'Closed', state: 'CLOSED', labels: [], blockedBy: { nodes: [] }, body: '' }]);
else if (a.startsWith('pr list')) out([{ number: 9, title: 'pr', state: 'OPEN', headRefName: 'issue-4-x', url: 'u' }]);
else if (a.includes('issues/comments')) out([[{ id: 1, issue_url: 'https://api.github.com/repos/me/fake/issues/4', html_url: 'https://github.com/me/fake/issues/4#issuecomment-1',
  user: { login: 'me' }, body: '<!-- banto:question -->\\n\\nWhich?\\n\\n1. **Numbers**\\n2. Text', created_at: new Date(Date.now() - 60000).toISOString() }]]);
else out('4000');
`;

// Windows cannot run a script by its name, so there these run on the other systems only.
const skip = process.platform === 'win32';

async function start(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'banto-answer-'));
  await writeFile(join(dir, 'gh'), FAKE_GH);
  await chmod(join(dir, 'gh'), 0o755);
  const env = { PATH: process.env.PATH, FAKE_GH_DIR: process.env.FAKE_GH_DIR };
  process.env.PATH = `${dir}${delimiter}${env.PATH}`;
  process.env.FAKE_GH_DIR = dir;
  const run = async (cmd, args, cwd, more) => (cmd === 'gh' ? runGh(args, more)
    : args.join(' ').startsWith('worktree') ? 'worktree /nowhere\nbranch refs/heads/main\n' : 'main\n');
  const home = join(dir, 'home');
  const dashboard = createDashboard({ repo: '/nowhere', run, projectsDir: join(dir, 'none'), home, localMs: 50, githubMs: 100, ...options });
  const port = await listen(dashboard.server, 0);
  let state = null;
  const stream = request({ port, host: '127.0.0.1', path: '/events', agent: false }, (res) => {
    let text = '';
    res.on('data', (chunk) => {
      text += chunk;
      const events = text.split('\n\n');
      text = events.pop();
      for (const event of events) {
        const data = /^event: state\ndata: (.*)$/m.exec(event)?.[1];
        if (data) state = JSON.parse(data);
      }
    });
  }).on('error', () => {});
  stream.end();
  t.after(async () => {
    stream.destroy();
    dashboard.server.closeAllConnections();
    dashboard.server.close();
    process.env.PATH = env.PATH;
    if (env.FAKE_GH_DIR === undefined) delete process.env.FAKE_GH_DIR;
    else process.env.FAKE_GH_DIR = env.FAKE_GH_DIR;
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  const until = async (test) => {
    for (let i = 0; i < 250; i++) {
      if (state && test(state)) return state;
      await new Promise((ok) => setTimeout(ok, 20));
    }
    assert.fail(`not reached: ${JSON.stringify(state?.answer)}`);
  };
  await until((s) => s.answer.login && s.decisions.length);

  const send = (method, path, body, headers = {}) => new Promise((ok, fail) => {
    const req = request({ port, host: '127.0.0.1', path, method, agent: false, headers }, (res) => {
      let text = '';
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => ok({ status: res.statusCode, body: text.startsWith('{') ? JSON.parse(text) : text }));
    });
    req.on('error', fail);
    req.end(body);
  });
  const json = (body) => ({ origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
  const ticket = /#settings&key=(\S+)$/.exec(dashboard.link(`http://127.0.0.1:${port}/`))[1];
  const unlock = JSON.stringify({ ticket });
  const { body: { key } } = await send('POST', '/unlock', unlock, json(unlock));
  const sign = async (path, body) => {
    const { body: { run: current } } = await send('GET', '/whoami');
    const number = randomBytes(16).toString('hex');
    return `${number}.${createHmac('sha256', Buffer.from(key, 'base64url')).update([current, number, 'POST', path, body].join('\n')).digest('hex')}`;
  };
  // What the page sends; headers are for getting it wrong.
  const answer = async (value, headers = {}, path = '/answer?repo=0') => {
    const body = JSON.stringify(value);
    return send('POST', path, body, { ...json(body), 'x-banto-proof': await sign(path, body), ...headers });
  };
  const set = async (name, value) => {
    const path = '/settings?repo=0';
    const body = JSON.stringify({ key: name, value, scope: 'all' });
    assert.equal((await send('POST', path, body, { ...json(body), 'x-banto-proof': await sign(path, body) })).status, 200);
  };
  const posts = async () => (await readFile(join(dir, 'calls'), 'utf8')).trim().split('\n').map(JSON.parse).filter((c) => c.args.includes('--input'));
  const say = (name, text) => writeFile(join(dir, name), text);
  return { answer, send, set, posts, say, until, port, state: () => state };
}
const word = (extra) => ({ n: 4, text: '1 (Numbers)', id: randomUUID(), ...extra });

test('a sent answer is one fixed gh call, shown as answered at once', { skip, timeout: 30_000 }, async (t) => {
  const d = await start(t);
  const question = d.state().decisions[0];
  assert.deepEqual([question.state, question.thread, question.choices], ['asked', 4, [{ n: 1, text: 'Numbers' }, { n: 2, text: 'Text' }]]);
  assert.deepEqual(d.state().answer, { login: 'me', owner: null, blocked: null, begun: true });

  const text = '1 "$(touch x)"; `y`\nnext line';
  const sent = await d.answer(word({ text }));
  assert.deepEqual([sent.status, sent.body], [200, { url: 'https://github.com/me/fake/issues/4#issuecomment-900' }]);
  const [post] = await d.posts();
  assert.deepEqual(post.args, ['api', 'repos/me/fake/issues/4/comments', '--input', '-']);
  assert.deepEqual(JSON.parse(post.input), { body: text });
  await d.until((s) => s.decisions[0].state === 'answered');
});

test('the same request sent again, even while the first is under way, posts once', { skip, timeout: 30_000 }, async (t) => {
  const d = await start(t);
  await d.say('mode', 'slow');
  const value = word();
  const [a, b] = await Promise.all([d.answer(value), d.answer(value)]);
  assert.deepEqual([a.status, b.status, b.body], [200, 200, a.body]);
  assert.deepEqual((await d.answer(value)).body, a.body);
  assert.equal((await d.answer({ ...value, text: 'another' })).status, 400);
  assert.equal((await d.posts()).length, 1);
});

test('failures say whether it was posted, and nothing is tried again', { skip, timeout: 30_000 }, async (t) => {
  const d = await start(t, { postMs: 700 });
  for (const [mode, status, error] of [['401', 502, 'auth'], ['403', 502, 'forbidden'], ['404', 502, 'notfound'], ['slow', 502, 'unsure']]) {
    await d.say('mode', mode);
    const before = (await d.posts()).length;
    const value = word();
    const result = await d.answer(value);
    assert.deepEqual([result.status, result.body], [status, { error }], mode);
    assert.deepEqual((await d.answer(value)).body, { error }, mode);
    assert.equal((await d.posts()).length, before + 1, mode);
  }
});

test('refused: no key, other sites, other numbers, other fields', { skip, timeout: 30_000 }, async (t) => {
  const d = await start(t);
  const refused = [
    [403, word(), { 'x-banto-proof': '' }],
    [403, word(), { 'x-banto-proof': `${'0'.repeat(32)}.${'0'.repeat(64)}` }],
    [403, word(), { origin: 'https://evil.example' }],
    [403, word(), { host: 'evil.example' }],
    [415, word(), { 'content-type': 'text/plain' }],
    [409, word({ n: 5 })],
    [409, word({ n: 6 })],
    [400, word({ n: '4/../5' })],
    [400, word({ repo: 'other/repo' })],
    [400, word({ text: '<!-- banto:decision re=1 -->' })],
  ];
  for (const [status, value, headers] of refused) assert.equal((await d.answer(value, headers)).status, status, JSON.stringify([value, headers]));
  assert.equal((await d.answer(word(), {}, '/answer?repo=1')).status, 404);
  assert.equal((await d.send('GET', '/answer')).status, 405);
  assert.equal((await d.posts()).length, 0);
  // A pull request's number is as good as an issue's.
  assert.equal((await d.answer(word({ n: 9 }))).status, 200);
});

test('turned off, or with comments not read, the door is closed', { skip, timeout: 30_000 }, async (t) => {
  const d = await start(t);
  for (const [name, error] of [['answer_here', 'off'], ['comment_decisions', 'comments']]) {
    await d.set(name, false);
    await d.until((s) => s.answer.blocked === error);
    assert.deepEqual((await d.answer(word())).body, { error });
    await d.set(name, true);
  }
  assert.equal((await d.answer(word())).status, 200);
  assert.equal((await d.posts()).length, 1);
});

test('gh signed in as someone else: nothing is posted under another name', { skip, timeout: 30_000 }, async (t) => {
  const d = await start(t);
  await d.say('login', 'other');
  assert.deepEqual((await d.answer(word())).body, { error: 'account' });
  await d.until((s) => s.answer.login === 'other');
  assert.equal((await d.posts()).length, 0);

  const owned = await start(t, { owner: 'boss' });
  await owned.until((s) => s.answer.blocked === 'account');
  assert.equal(owned.state().answer.owner, 'boss');
  assert.deepEqual((await owned.answer(word())).body, { error: 'account' });
});

test('what is written is never stored in the browser', async () => {
  const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');
  const code = /\/\/ -+ Comments sent from here -+([\s\S]*?)\/\/ -+ Notifications -+/.exec(html)[1];
  assert.doesNotMatch(code, /localStorage|sessionStorage|indexedDB|keyStore|preference\(|document\.cookie/);
});
