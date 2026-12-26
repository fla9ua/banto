import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { commandOf, nextStored, parseStored, shellOf } from './limits.mjs';

const script = fileURLToPath(new URL('limits.mjs', import.meta.url));
const NOW = 1_800_000_000_000;
const input = (five, week) => JSON.stringify({ model: { display_name: 'x' }, rate_limits: {
  ...(five && { five_hour: { used_percentage: five[0], resets_at: five[1] } }),
  ...(week && { seven_day: { used_percentage: week[0], resets_at: week[1] } }),
} });
const RESET = NOW / 1000 + 3600;

test('only percentages and times are kept', () => {
  const next = nextStored(null, input([23.5, RESET], [41, RESET + 90]), NOW);
  assert.deepEqual(next, { v: 1, seenAt: NOW, five_hour: { used: 23.5, resetsAt: RESET * 1000, at: NOW },
    seven_day: { used: 41, resetsAt: (RESET + 90) * 1000, at: NOW } });
  assert.deepEqual(parseStored(JSON.stringify(next)), next);
  assert.equal(parseStored('{'), null);
  assert.equal(nextStored(null, 'not json', NOW), null);
});

test('an unchanged value is written again only after a while, and older data does not replace newer', () => {
  const old = nextStored(null, input([50, RESET]), NOW);
  assert.equal(nextStored(old, input([50, RESET]), NOW + 1000), null);
  assert.equal(nextStored(old, input([50, RESET]), NOW + 61_000).five_hour.at, NOW + 61_000);
  assert.equal(nextStored(old, input([40, RESET]), NOW + 1000), null);
  assert.equal(nextStored(old, input([90, RESET - 18000]), NOW + 1000), null);
  assert.equal(nextStored(old, input([40, RESET]), NOW + 11 * 60_000).five_hour.used, 40);
  assert.equal(nextStored(old, input([1, RESET + 18000]), NOW + 1000).five_hour.used, 1);
});

test('a window or all limits missing keeps what was there', () => {
  const old = nextStored(null, input([50, RESET], [10, RESET]), NOW);
  assert.equal(nextStored(old, input([51, RESET]), NOW + 1000).seven_day.used, 10);
  assert.equal(nextStored(old, '{}', NOW + 3_600_000), null);
  // Never received: the time shows that the status line runs.
  const empty = nextStored(null, '{}', NOW);
  assert.deepEqual(empty, { v: 1, seenAt: NOW });
  assert.equal(nextStored(empty, '{}', NOW + 61_000).seenAt, NOW + 61_000);
});

test('the command runs in the shell of its platform', () => {
  assert.equal(commandOf(['a | b "c"']), 'a | b "c"');
  assert.equal(commandOf(['npx', 'it\'s here']), "npx 'it'\\''s here'");
  assert.deepEqual(shellOf('x', 'linux', {}), ['/bin/sh', ['-c', 'x']]);
  assert.equal(shellOf('x', 'win32', {})[0], 'powershell');
  assert.equal(shellOf('x', 'win32', { MSYSTEM: 'MINGW64' })[0], 'bash');
});

const temp = () => mkdtempSync(join(tmpdir(), 'banto-limits-'));
const run = (home, args, stdin) => spawnSync(process.execPath, [script, ...args], { input: stdin, encoding: 'utf8', env: { ...process.env, BANTO_HOME: home } });
function original(dir) {
  const path = join(dir, 'line.mjs');
  writeFileSync(path, "let s = ''; for await (const c of process.stdin) s += c; process.stdout.write(`line:${s}`); process.exitCode = 3;\n");
  return `node "${path.replaceAll('\\', '/')}"`;
}

test('the status line gets the same input and keeps its output and exit code', () => {
  const home = temp();
  const command = original(home);
  for (const stdin of [input([5, Math.floor(Date.now() / 1000) + 60]), 'broken', '{}']) {
    const result = run(home, ['--', command], stdin);
    assert.deepEqual([result.stdout, result.status], [`line:${stdin}`, 3]);
  }
  const path = join(home, 'limits.json');
  assert.equal(parseStored(readFileSync(path, 'utf8')).five_hour.used, 5);
  assert.deepEqual(readdirSync(home).sort(), ['limits.json', 'line.mjs']);
  if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o777, 0o600);
});

test('the status line still shows when saving fails', () => {
  const dir = temp();
  const file = join(dir, 'not-a-folder');
  writeFileSync(file, '');
  const result = run(file, ['--', original(dir)], input([5, RESET]));
  assert.deepEqual([result.stdout.startsWith('line:'), result.status, result.stderr], [true, 3, '']);
});

test('without a command it only saves', () => {
  const home = temp();
  const result = run(home, [], input([5, RESET]));
  assert.deepEqual([result.stdout, result.status], ['', 0]);
  assert.ok(readFileSync(join(home, 'limits.json'), 'utf8').includes('five_hour'));
});
