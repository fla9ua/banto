import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { screenOf, SLOW_AFTER } from './page/screen.js';
import { en } from './page/en.js';
import { ja } from './page/ja.js';

const state = (statuses, more) => ({ loaded: true, githubError: null, issues: statuses.map((status) => ({ status })), ...more });
const unread = (more) => state([], { loaded: false, ...more });

test('the middle of the page says loading until GitHub has been read, then that it is slow', () => {
  assert.equal(screenOf(null, 0), 'loading');
  assert.equal(screenOf(unread(), SLOW_AFTER - 1), 'loading');
  assert.equal(screenOf(null, SLOW_AFTER), 'slow');
  assert.equal(screenOf(unread(), SLOW_AFTER), 'slow');
});

test('no issues, all done and work to show are told apart', () => {
  assert.equal(screenOf(state([]), 0), 'none');
  assert.equal(screenOf(state(['dropped']), 0), 'none');
  assert.equal(screenOf(state(['done', 'dropped', 'done']), SLOW_AFTER), 'allDone');
  assert.equal(screenOf(state(['done', 'ready']), 0), 'work');
});

test('a failed read shows the reason without data, and keeps the screen with data', () => {
  const githubError = { kind: 'gh-auth' };
  assert.equal(screenOf(unread({ githubError }), 0), 'noData');
  assert.equal(screenOf(unread({ githubError }), SLOW_AFTER), 'noData');
  assert.equal(screenOf(state(['ready'], { githubError }), 0), 'work');
});

test('the requests offered for copying are those of the README', async () => {
  for (const [words, file] of [[en, 'README.md'], [ja, 'README.ja.md']]) {
    const readme = await readFile(new URL(`../../../${file}`, import.meta.url), 'utf8');
    for (const example of words.examples) assert.ok(readme.includes(example), example);
  }
});
