// The one way Banto runs gh. An expiring sign-in is renewed by gh itself while it runs, and stopping gh
// in the middle of that can lose the sign-in. So gh is never stopped: on a time limit Banto only stops
// waiting. Banto never reads the token. Concurrent renewals are serialized by gh with a file lock.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

const OUTPUT_LIMIT = 32 * 1024 * 1024;
const MAX_STUCK = 3; // no more gh is started while this many are past their time limit
const stuck = new Set();

// Errors that only the person can mend.
export const SIGNED_OUT = ['gh-auth', 'gh-store'];

// Windows kills the children of a Node process when it ends, unless they are detached, and a detached gh
// would open a console window for every program it starts. So a detached Node runs gh there, without a window.
const RELAY = `
const { spawn } = require('node:child_process');
const [command, ...args] = process.argv.slice(1);
const child = spawn(command, args, { windowsHide: true });
// Banto may be gone by now: keep reading, so that gh can finish.
for (const stream of [process.stdout, process.stderr, child.stdin]) stream.on('error', () => {});
child.stdout.on('data', (d) => process.stdout.write(d));
child.stderr.on('data', (d) => process.stderr.write(d));
process.stdin.pipe(child.stdin);
child.on('error', (e) => { process.stderr.write('banto-relay: ' + e.code); process.exitCode = 127; });
child.on('close', (code) => { process.exitCode ??= code ?? 1; process.stdin.destroy(); });
`;

// What a failed call means, from gh's exit code and messages. undefined: nothing to do with signing in.
export function ghErrorKind(code, stderr) {
  // gh could not save a renewed token, as inside a sandbox.
  const unsaved = /could not store it|Skipped refreshing the token/.test(stderr);
  if (!unsaved && !/was rejected, so gh/.test(stderr)) {
    // The renewal failed for now, for example on a lost connection.
    if (/Could not (?:refresh|read)\b[^\n]*token of account/.test(stderr)) return 'gh-refresh';
  }
  // Exit code 4: not signed in. A rate limit counted by IP address: the request went out without a token.
  const refused = code === 4 || /HTTP 401|was rejected, so gh|rate limit exceeded for (?:\d+\.\d+\.|[0-9a-f]*:[0-9a-f]*:)/i.test(stderr);
  return refused ? (unsaved ? 'gh-store' : 'gh-auth') : undefined;
}

function failure(message, kind, extra) {
  return Object.assign(new Error(message), kind && { kind }, extra);
}

// Resolves with the standard output. command and relay are for tests.
export function runGh(args, { cwd, input, timeoutMs = 30_000, command = 'gh', relay = process.platform === 'win32' } = {}) {
  return new Promise((ok, fail) => {
    if (stuck.size >= MAX_STUCK) return fail(failure('Earlier gh commands have not finished yet', 'gh-timeout'));
    const env = { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' };
    // Detached: Ctrl+C and the closing of the terminal do not reach it, and it outlives Banto.
    const child = relay
      ? spawn(process.execPath, ['-e', RELAY, '--', command, ...args], { cwd, env, detached: true, windowsHide: true })
      : spawn(command, args, { cwd, env, detached: true });
    const out = { stdout: [], stderr: [] };
    let size = 0;
    for (const name of ['stdout', 'stderr']) {
      // Past the limit the output is dropped, but still read, so that gh can finish.
      child[name]?.on('data', (chunk) => {
        size += chunk.length;
        if (size <= OUTPUT_LIMIT) out[name].push(chunk);
      });
    }
    const timer = setTimeout(() => {
      stuck.add(child);
      for (const handle of [child, child.stdin, child.stdout, child.stderr]) handle?.unref();
      fail(failure('gh did not answer in time and was left to finish', 'gh-timeout'));
    }, timeoutMs);
    const end = () => {
      clearTimeout(timer);
      stuck.delete(child);
    };
    const missing = () => failure('gh was not found', !cwd || existsSync(cwd) ? 'gh-missing' : undefined, { fatal: true });
    child.on('error', (e) => {
      end();
      fail(e.code === 'ENOENT' ? missing() : failure(e.message));
    });
    child.on('close', (code) => {
      end();
      const stderr = Buffer.concat(out.stderr).toString('utf8');
      if (relay && stderr === 'banto-relay: ENOENT') return fail(missing());
      if (size > OUTPUT_LIMIT) return fail(failure('The output of gh was too large'));
      if (code === 0) return ok(Buffer.concat(out.stdout).toString('utf8'));
      const lines = stderr.split('\n').filter((l) => l.trim());
      const kind = ghErrorKind(code, stderr);
      fail(failure((lines.find((l) => !l.startsWith('!')) ?? lines[0] ?? `gh ended with code ${code}`).trim().slice(0, 200), kind, {
        // These do not mend by waiting.
        fatal: SIGNED_OUT.includes(kind) || (!kind && /HTTP 404|not a git repository|no git remotes/i.test(stderr)),
      }));
    });
    child.stdin?.on('error', () => {});
    child.stdin?.end(input ?? '');
  });
}
