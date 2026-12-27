import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { chmod, mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createAccess, loadKey, ticketFor } from './access.mjs';
import { createDashboard } from './http.mjs';
import { findRunning, listen } from './server.mjs';

const POSIX = process.platform !== 'win32';
async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'banto-access-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return dir;
}

const run = async (cmd, args) => {
  const a = args.join(' ');
  if (cmd === 'git') return a.startsWith('worktree') ? 'worktree /nowhere\nbranch refs/heads/main\n' : 'issue-4-map\nmain\n';
  if (a.startsWith('repo view')) return JSON.stringify({ id: 'R_fake', nameWithOwner: 'me/fake', visibility: 'PRIVATE', url: 'https://github.com/me/fake' });
  return a.startsWith('api') ? '4000' : '[]';
};
async function start(t, options) {
  const dashboard = createDashboard({ repo: '/nowhere', run, projectsDir: join(options.home ?? tmpdir(), 'none'), importMs: 20, ...options });
  const port = await listen(dashboard.server, 0);
  t.after(() => {
    dashboard.server.closeAllConnections();
    dashboard.server.close();
  });
  const ticket = () => /#settings&key=(\S+)$/.exec(dashboard.link(`http://127.0.0.1:${port}/`))[1];
  return { ...dashboard, port, ticket };
}
const ask = (port, path, { method = 'GET', body = '', ...headers } = {}) => new Promise((ok, fail) => {
  const req = request({ port, host: '127.0.0.1', path, method, headers, agent: false }, (res) => {
    let text = '';
    res.on('data', (chunk) => { text += chunk; });
    res.on('end', () => ok({ status: res.statusCode, body: text.startsWith('{') ? JSON.parse(text) : text }));
  });
  req.on('error', fail);
  req.end(body);
});
// What the page sends with a change, and the ways to get it wrong.
const post = (port, path, value, headers = {}) => {
  const body = typeof value === 'string' ? value : JSON.stringify(value);
  return ask(port, path, { method: 'POST', body, origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), ...headers });
};
const proof = async (port, key, path, body, method = 'POST') => {
  const { run: current } = (await ask(port, '/whoami')).body;
  const number = randomBytes(16).toString('hex');
  return `${number}.${createHmac('sha256', Buffer.from(key, 'base64url')).update([current, number, method, path, body].join('\n')).digest('hex')}`;
};
const change = async (port, key, value, headers) => {
  const body = JSON.stringify(value);
  return post(port, '/settings?repo=0', body, { 'x-banto-proof': await proof(port, key, '/settings?repo=0', body), ...headers });
};
const known = async (t, port) => {
  // GitHub is asked while a page is open.
  const page = request({ port, host: '127.0.0.1', path: '/events', agent: false }, (res) => res.resume()).on('error', () => {});
  page.end();
  t.after(() => page.destroy());
  for (let i = 0; i < 200; i++) {
    if ((await ask(port, '/settings')).body.repo) return;
    await new Promise((ok) => setTimeout(ok, 20));
  }
  assert.fail('repository not known');
};
const off = { key: 'worktrees', value: false, scope: 'all' };

test('the key: made once, private, replaced when others could read it', async (t) => {
  const home = join(await temp(t), 'home');
  const key = loadKey(home);
  assert.equal(key.length, 32);
  assert.deepEqual(loadKey(home), key);
  assert.deepEqual(await readdir(home), ['key']);
  if (POSIX) {
    assert.equal((await stat(join(home, 'key'))).mode & 0o777, 0o600);
    await chmod(join(home, 'key'), 0o644);
    assert.notDeepEqual(loadKey(home), key);
  }
  await writeFile(join(home, 'key'), 'short');
  assert.equal(loadKey(home).length, 32);
});

test('a ticket works once, for an hour, for its port and this run', () => {
  const key = randomBytes(32);
  let now = 1_000_000_000_000;
  const early = ticketFor(key, 4777, now - 1);
  const access = createAccess(key, { now: () => now });
  const ticket = ticketFor(key, 4777, now);
  assert.equal(access.redeem(ticket, 4778), null);
  assert.equal(access.redeem(`${ticket.slice(0, -2)}AA`, 4777), null);
  assert.ok(access.redeem(ticket, 4777));
  assert.equal(access.redeem(ticket, 4777), null);
  assert.equal(access.redeem(early, 4777), null, 'made before this start');
  assert.equal(access.redeem(ticketFor(randomBytes(32), 4777, now), 4777), null);
  const late = ticketFor(key, 4777, now);
  now += 3600_001;
  assert.equal(access.redeem(late, 4777), null);
  for (const odd of ['', 'x', 'undefined', '..']) assert.equal(access.redeem(odd, 4777), null);
  assert.equal(createAccess(null).redeem(late, 4777), null);
});

test('only a page with the key can change settings, and only settings', { timeout: 20_000 }, async (t) => {
  const home = await temp(t);
  const { port, ticket } = await start(t, { home });
  await known(t, port);
  const { body: { key } } = await post(port, '/unlock', { ticket: ticket() });
  // Opening the link counts as having seen the settings.
  assert.deepEqual(JSON.parse(await readFile(join(home, 'settings.json'), 'utf8')), { v: 1 });
  const before = await readFile(join(home, 'settings.json'), 'utf8');
  const path = '/settings?repo=0';
  const body = JSON.stringify(off);
  const good = () => proof(port, key, path, body);
  const refusals = {
    'no proof': [403, {}],
    'a made-up key': [403, { 'x-banto-proof': await proof(port, randomBytes(32).toString('base64url'), path, body) }],
    'a proof for another body': [403, { 'x-banto-proof': await proof(port, key, path, '{}') }],
    'a proof for another path': [403, { 'x-banto-proof': await proof(port, key, '/settings?repo=1', body) }],
    'a proof for reading': [403, { 'x-banto-proof': await proof(port, key, path, body, 'GET') }],
    'another site': [403, { origin: 'https://evil.example', 'x-banto-proof': await good() }],
    'another port': [403, { origin: 'http://127.0.0.1:1', 'x-banto-proof': await good() }],
    'no origin': [403, { origin: 'null', 'x-banto-proof': await good() }],
    'another host': [403, { host: 'evil.example', 'x-banto-proof': await good() }],
    'a form': [415, { 'content-type': 'text/plain', 'x-banto-proof': await good() }],
    'too long': [413, { 'content-length': 9000 }],
  };
  for (const [name, [status, headers]] of Object.entries(refusals)) assert.equal((await post(port, path, body, headers)).status, status, name);
  for (const bad of [{ ...off, key: 'unknown' }, { ...off, value: 'off' }, { ...off, value: null }, { ...off, scope: 'R_other' }, { ...off, extra: 1 }, {}, []]) {
    assert.equal((await change(port, key, bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await ask(port, '/history', { method: 'POST' })).status, 405);
  assert.equal((await ask(port, '/settings', { method: 'DELETE' })).status, 405);
  assert.equal(await readFile(join(home, 'settings.json'), 'utf8'), before);

  // A proof is good for one request.
  const once = { 'x-banto-proof': await good() };
  assert.equal((await post(port, path, body, once)).status, 200);
  assert.equal((await post(port, path, body, once)).status, 403);
  assert.equal(JSON.parse(await readFile(join(home, 'settings.json'), 'utf8')).all.values.worktrees, false);
  // Reading needs no key, and says whether this page has it.
  assert.equal((await ask(port, path)).body.unlocked, false);
  assert.equal((await ask(port, path, { 'x-banto-proof': await proof(port, key, path, '', 'GET') })).body.unlocked, true);

  // Loosening from the page only waits; the page cannot give the user's word.
  const loose = await change(port, key, { key: 'confirm_first_merge', value: false, scope: 'repo' });
  const item = loose.body.items.find((i) => i.key === 'confirm_first_merge');
  assert.deepEqual([item.effective.value, item.repo.waiting], [true, true]);
  // A number is checked like the command checks it.
  for (const value of [0, -1, 2.5, '6', true]) assert.equal((await change(port, key, { key: 'max_agents', value, scope: 'all' })).status, 400, String(value));
  const number = await change(port, key, { key: 'max_agents', value: 11, scope: 'all' });
  assert.deepEqual(number.body.items.find((i) => i.key === 'max_agents').effective, { value: 11, from: 'all' });
  for (const word of ['accept', 'firstMergeApproved']) assert.equal((await change(port, key, { key: 'confirm_first_merge', value: false, scope: 'repo', [word]: true })).status, 400);
});

test('the key still works after a restart on the same port, and not for another port', { timeout: 20_000 }, async (t) => {
  const home = await temp(t);
  const first = await start(t, { home });
  const { body: { key } } = await post(first.port, '/unlock', { ticket: first.ticket() });
  const other = await start(t, { home });
  assert.equal((await change(other.port, key, off)).status, 403);
  first.server.closeAllConnections();
  await new Promise((ok) => first.server.close(ok));
  const again = createDashboard({ repo: '/nowhere', run, projectsDir: join(home, 'none'), home });
  assert.equal(await listen(again.server, first.port), first.port);
  t.after(() => { again.server.closeAllConnections(); again.server.close(); });
  assert.equal((await change(first.port, key, off)).status, 200);
});

test('without a folder for the key the page is view only', async (t) => {
  const { port, link } = await start(t, {});
  assert.equal(link('http://127.0.0.1:1/'), null);
  const { body } = await ask(port, '/settings');
  assert.deepEqual([body.usable, body.unlocked], [false, false]);
  assert.equal((await change(port, 'AAAA', off)).status, 403);
});

test('turning saving off stops it at once, and launch options come first', { timeout: 20_000 }, async (t) => {
  const root = await temp(t);
  const record = async (id) => {
    const dir = join(root, 'projects', 'p', 's', 'subagents');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, `agent-${id}.jsonl`), [
      { type: 'user', timestamp: '2026-01-01T00:00:00Z', message: { content: 'issue-4-map in me/fake' } },
      { type: 'assistant', timestamp: '2026-01-01T00:01:00Z', message: { id: `m-${id}`, model: 'claude-opus-5-6', stop_reason: 'end_turn', usage: { output_tokens: 5 }, content: [] } },
    ].map((r) => `${JSON.stringify(r)}\n`).join(''));
  };
  const saveDir = join(root, 'saved');
  const files = async () => (await readdir(saveDir).catch(() => [])).filter((n) => n.endsWith('.json')).length;
  const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
  const until = async (n) => {
    for (let i = 0; i < 200 && await files() !== n; i++) await sleep(20);
    assert.equal(await files(), n);
  };
  const home = join(root, 'home');
  await record('one');
  const on = await start(t, { home, saveDir, projectsDir: join(root, 'projects') });
  await until(1);
  const { body: { key } } = await post(on.port, '/unlock', { ticket: on.ticket() });
  assert.equal((await change(on.port, key, { key: 'save_numbers', value: false, scope: 'repo' })).status, 200);
  await record('two');
  await sleep(200);
  await on.finish();
  assert.equal(await files(), 1);
  // On again: what still has a record is taken in.
  assert.equal((await change(on.port, key, { key: 'save_numbers', value: null, scope: 'repo' })).status, 200);
  await until(2);

  const fixed = await start(t, { home, fixed: { save_numbers: false } });
  const { body: { key: second } } = await post(fixed.port, '/unlock', { ticket: fixed.ticket() });
  const refused = await change(fixed.port, second, { key: 'save_numbers', value: true, scope: 'all' });
  assert.deepEqual([refused.status, refused.body.error], [409, 'fixed']);
  // A start with other options does not reuse this one.
  assert.ok((await findRunning(fixed.port, ['/nowhere'], '', { home, fixed: { save_numbers: false } })).url);
  assert.deepEqual(await findRunning(fixed.port, ['/nowhere'], '', { home }), {});
});

test('the page never keeps a readable key, and takes the ticket out of its address first', async () => {
  const html = (await readFile(new URL('./page/settings.js', import.meta.url), 'utf8')).replace(/\r\n?/g, '\n');
  assert.match(html, /importKey\('raw', [^;]*, false, \['sign'\]\)/);
  const useLink = /async function useLink\(\) \{([\s\S]*?)\n\}/.exec(html)[1];
  assert.ok(useLink.indexOf('history.replaceState') > 0 && useLink.indexOf('history.replaceState') < useLink.indexOf('fetch('));
});

test('the settings screen gets the user\'s own rules, only when it asks, as they are in the file', async (t) => {
  const home = await temp(t);
  const { port } = await start(t, { home });
  assert.deepEqual((await ask(port, '/settings')).body.rules, []);
  await writeFile(join(home, 'rules.md'), '<b>Ask</b> first.\n');
  const { body } = await ask(port, '/settings');
  assert.deepEqual(body.rules, [{ from: 'user', status: 'on', text: '<b>Ask</b> first.' }]);
});

test('a request that is cut off or fails does not end the server', async (t) => {
  const { port, settings } = await start(t, { home: await temp(t) });
  await new Promise((ok) => {
    const req = request({ port, host: '127.0.0.1', path: '/unlock', method: 'POST', agent: false, headers: { origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json', 'content-length': 50 } });
    req.on('error', () => {}).on('close', ok);
    req.write('{"a"', () => setTimeout(() => req.destroy(), 50));
  });
  await new Promise((ok) => setTimeout(ok, 100));
  assert.equal((await ask(port, '/whoami')).status, 200);
  settings.read = () => { throw new Error('secret path'); };
  assert.deepEqual(await ask(port, '/settings'), { status: 500, body: 'failed' });
  assert.equal((await ask(port, '/whoami')).status, 200);
});
