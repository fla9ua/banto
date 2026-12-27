import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDashboard } from './http.mjs';
import { createCatchUp } from './page/catchup.js';
import { listen } from './server.mjs';

const ISSUE = { number: 1, title: 'one', state: 'OPEN', stateReason: '', labels: [], body: '', blockedBy: { nodes: [], totalCount: 0 }, url: 'https://example.invalid/1' };

// A dashboard whose first look at GitHub ends when release is called, and a stream of its states.
async function loading(t) {
  let release;
  const held = new Promise((ok) => { release = ok; });
  let calls = 0;
  const run = async (cmd, args) => {
    if (cmd === 'git') return args[0] === 'worktree' ? 'worktree /nowhere\nbranch refs/heads/main\n' : 'main\n';
    calls++;
    await held;
    if (args[0] === 'issue') return JSON.stringify([ISSUE]);
    if (args[0] === 'pr') return '[]';
    if (args[0] === 'repo') return JSON.stringify({ nameWithOwner: 'o/n', url: 'https://github.com/o/n' });
    return args.includes('.login') ? 'me' : args[1] === 'rate_limit' ? '5000' : '[]';
  };
  const { server } = createDashboard({ repo: '/nowhere', run, projectsDir: '/nowhere', localMs: 10, githubMs: 60_000 });
  const url = `http://127.0.0.1:${await listen(server, 0)}`;
  t.after(() => { server.closeAllConnections(); server.close(); });
  const stream = (await fetch(`${url}/events`)).body.pipeThrough(new TextDecoderStream()).getReader();
  let rest = '';
  async function next(wanted) {
    for (;;) {
      const end = rest.indexOf('\n\n');
      if (end < 0) {
        rest += (await stream.read()).value;
        continue;
      }
      const data = /^event: state\ndata: (.*)$/.exec(rest.slice(0, end))?.[1];
      rest = rest.slice(end + 2);
      if (data && wanted(JSON.parse(data))) return data;
    }
  }
  return { url: `${url}/state?repo=0`, next, release, calls: () => calls };
}

test('a page that missed the end of the first load catches up without a reload', { timeout: 20_000 }, async (t) => {
  const { url, next, release } = await loading(t);
  const drawn = [];
  const { show, check } = createCatchUp(url, (state) => drawn.push(state));
  show(await next((s) => !s.loaded));
  await check();
  assert.equal(drawn.at(-1).loaded, false);
  release();
  // The updates reach the browser, but not the screen.
  await next((s) => s.loaded && s.ready);
  await check();
  assert.equal(drawn.at(-1).loaded, true);
  assert.equal(drawn.at(-1).issues.length, 1);
});

test('an update that failed while being drawn is drawn again, and one on the screen is not', { timeout: 20_000 }, async (t) => {
  const { url, next, release, calls } = await loading(t);
  let broken = true;
  const drawn = [];
  const { show, check } = createCatchUp(url, (state) => {
    if (broken) throw new Error('not drawn');
    drawn.push(state);
  });
  release();
  const loaded = await next((s) => s.loaded && s.ready && !s.pmReading);
  assert.throws(() => show(loaded), /not drawn/);
  broken = false;
  const before = calls();
  await check();
  assert.equal(drawn.length, 1);
  await check();
  await check();
  assert.equal(drawn.length, 1);
  assert.equal(calls(), before, 'asking does not reach GitHub');
});

test('an answer that comes after a newer update is dropped, and a server that is away is asked again', async (t) => {
  const asked = [];
  t.mock.method(globalThis, 'fetch', (url) => new Promise((ok, fail) => { asked.push({ url, ok, fail }); }));
  const drawn = [];
  const { show, check } = createCatchUp('/state?repo=0', ({ rev }) => drawn.push(rev));
  show('{"rev":"a"}');
  const late = check();
  show('{"rev":"c"}');
  asked[0].ok(new Response('{"rev":"b"}'));
  await late;
  assert.deepEqual(drawn, ['a', 'c']);
  const away = check();
  asked[1].fail(new TypeError('Failed to fetch'));
  await away;
  const back = check();
  assert.equal(asked[2].url, '/state?repo=0&rev=c');
  asked[2].ok(new Response('{"rev":"d"}'));
  await back;
  assert.deepEqual(drawn, ['a', 'c', 'd']);
});
