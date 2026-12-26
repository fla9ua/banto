import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ghErrorKind, runGh } from './gh.mjs';

const dir = await mkdtemp(join(tmpdir(), 'banto-gh-'));
after(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

// Stands in for gh: what it does is given by its arguments.
const fake = join(dir, 'fake.cjs');
await writeFile(fake, `
const [what, a, b] = process.argv.slice(2);
if (what === 'echo') process.stdin.pipe(process.stdout);
if (what === 'fail') { process.stderr.write(b); process.exitCode = Number(a); }
if (what === 'slow') setTimeout(() => {
  process.stdout.write('late');
  require('node:fs').writeFileSync(a, 'finished');
}, Number(b));
`);
const run = (args, options) => runGh([fake, ...args], { command: process.execPath, ...options });
const until = async (check) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((ok) => setTimeout(ok, 50));
  return check();
};

for (const relay of [false, true]) {
  test(`output, input and failures come through (relay: ${relay})`, async () => {
    assert.equal(await run(['echo'], { input: 'hello', relay }), 'hello');
    await assert.rejects(run(['fail', '1', 'gh: Bad credentials (HTTP 401)\n'], { relay }), { kind: 'gh-auth', fatal: true, message: 'gh: Bad credentials (HTTP 401)' });
    await assert.rejects(runGh([], { command: join(dir, 'none'), relay }), { kind: 'gh-missing', fatal: true });
  });

  test(`a time limit stops the waiting, not the command (relay: ${relay})`, async () => {
    const done = join(dir, `waited-${relay}`);
    await assert.rejects(run(['slow', done, '1500'], { timeoutMs: 200, relay }), { kind: 'gh-timeout' });
    assert.ok(!existsSync(done));
    assert.ok(await until(() => existsSync(done)));
  });
}

test('no more commands are started while several are past their time limit', async () => {
  const files = [1, 2, 3].map((i) => join(dir, `stuck-${i}`));
  await Promise.all(files.map((f) => assert.rejects(run(['slow', f, '1500'], { timeoutMs: 100 }), { kind: 'gh-timeout' })));
  await assert.rejects(run(['echo'], { input: 'x' }), /have not finished/);
  assert.ok(await until(() => files.every((f) => existsSync(f))));
  await new Promise((ok) => setTimeout(ok, 500));
  assert.equal(await run(['echo'], { input: 'x' }), 'x');
});

// The default way of each system: a Node that ends, by itself or by process.exit, must not take gh with it.
test('a command outlives the process that started it', async () => {
  const done = join(dir, 'orphan');
  const parent = join(dir, 'parent.mjs');
  const module = new URL('./gh.mjs', import.meta.url).href;
  await writeFile(parent, `
    import { runGh } from ${JSON.stringify(module)};
    runGh(${JSON.stringify([fake, 'slow', done, '2000'])}, { command: process.execPath }).catch(() => {});
    setTimeout(() => process.exit(0), 500);
  `);
  await new Promise((ok, fail) => execFile(process.execPath, [parent], (e) => (e ? fail(e) : ok())));
  assert.ok(!existsSync(done));
  assert.ok(await until(() => existsSync(done)));
});

// Signals sent to the terminal's process group, as by Ctrl+C. Windows has no such thing.
test('Ctrl+C on the group of the parent does not reach the command', { skip: process.platform === 'win32' }, async () => {
  const done = join(dir, 'interrupted');
  const parent = join(dir, 'group.mjs');
  const module = new URL('./gh.mjs', import.meta.url).href;
  await writeFile(parent, `
    import { runGh } from ${JSON.stringify(module)};
    runGh(${JSON.stringify([fake, 'slow', done, '1500'])}, { command: process.execPath }).catch(() => {});
    setTimeout(() => process.kill(-process.pid, 'SIGINT'), 500);
  `);
  const { spawn } = await import('node:child_process');
  const signal = await new Promise((ok) => spawn(process.execPath, [parent], { detached: true }).on('close', (code, s) => ok(s)));
  assert.equal(signal, 'SIGINT');
  assert.ok(await until(() => existsSync(done)));
});

// Messages as gh writes them (internal/config/refreshable.go, pkg/cmd/api/api.go, internal/ghcmd/cmd.go).
test('signing in, the network and a missing permission are told apart', () => {
  const warning = (text) => `gh: Bad credentials (HTTP 401)\n! ${text}\n`;
  for (const [code, stderr, kind] of [
    [4, 'To get started with GitHub CLI, please run:  gh auth login\n', 'gh-auth'],
    [1, 'gh: Requires authentication (HTTP 401)\n', 'gh-auth'],
    [1, 'HTTP 401: Bad credentials (https://api.github.com/graphql)\nTry authenticating with:  gh auth refresh -h github.com\n', 'gh-auth'],
    [1, warning('The refresh token of account me on github.com was rejected, so gh removed the stored credential. Run `gh auth login -h github.com` to sign in again.'), 'gh-auth'],
    [1, 'HTTP 403: API rate limit exceeded for 203.0.113.7. (https://api.github.com/graphql)\n', 'gh-auth'],
    [1, warning('Could not refresh the token of account me on github.com: the token refresh request timed out.'), 'gh-refresh'],
    [1, warning('Skipped refreshing the token of account me on github.com because gh could not store credentials (keyring): denied.'), 'gh-store'],
    [1, 'error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com\n', undefined],
    [1, 'gh: Resource not accessible by personal access token (HTTP 403)\n', undefined],
    [1, 'gh: API rate limit exceeded for user ID 1. (HTTP 403)\n', undefined],
    [1, 'gh: Not Found (HTTP 404)\n', undefined],
  ]) assert.equal(ghErrorKind(code, stderr), kind, stderr);
});

test('a watch that finds the sign-in gone says so with its own exit code', { skip: process.platform === 'win32' }, async () => {
  const bin = join(dir, 'bin');
  const { mkdir, chmod } = await import('node:fs/promises');
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, 'gh'), `#!/bin/sh\necho 'gh: Bad credentials (HTTP 401)' >&2\nexit 1\n`);
  await chmod(join(bin, 'gh'), 0o755);
  const script = fileURLToPath(new URL('./comments.mjs', import.meta.url));
  const call = (args, input) => new Promise((ok) => {
    const child = execFile(process.execPath, [script, ...args], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } }, (e, out, err) => ok([e?.code, out, err]));
    child.stdin.end(input ?? '');
  });
  for (const args of [['watch'], ['watch', '--once']]) {
    const [code, out] = await call(args);
    assert.equal(code, 3);
    assert.match(out, /does not mean there is no new comment[\s\S]*After the user has signed in/);
  }
  const [code, , message] = await call(['post', 'note', '1', '--repo', 'o/n'], 'text');
  assert.equal(code, 3);
  assert.match(message, /Not posted[\s\S]*gh auth login/);
});
