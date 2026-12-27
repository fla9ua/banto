import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { agentsAtOnce, change, command, effective, homeOf, openSettings, parseSettings, SETTINGS, settle, viewOf } from './settings.mjs';

const POSIX = process.platform !== 'win32';
const REPO = { id: 'R_one', name: 'me/one' };
const OTHER = { id: 'R_two', name: 'me/two' };
async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'banto-settings-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return dir;
}
const saved = async (home) => JSON.parse(await readFile(join(home, 'settings.json'), 'utf8'));

test('each row of the table is complete, in both languages', () => {
  for (const s of SETTINGS) {
    assert.match(s.key, /^[a-z_]+$/);
    assert.ok(['now', 'issue', 'merge'].includes(s.from), s.key);
    assert.ok(s.min !== undefined ? s.start >= s.min && s.safe === undefined : typeof s.start === 'boolean', s.key);
    if (s.needs) assert.ok(SETTINGS.some((other) => other.key === s.needs), s.key);
    if (s.guide) assert.ok(existsSync(new URL(`./references/${s.guide}`, import.meta.url)), s.guide);
    const told = s.min !== undefined ? [s.claude({ value: s.start, by: null }, s.start)] : [s.claude.on, s.claude.off];
    for (const text of [...told, ...['en', 'ja'].flatMap((l) => [s.words[l].name, s.words[l].about])]) assert.ok(text, s.key);
  }
  assert.equal(new Set(SETTINGS.map((s) => s.key)).size, SETTINGS.length);
});

test('a repository comes before all repositories, which come before the starting value', () => {
  const data = { v: 1 };
  assert.deepEqual(effective(data, 'worktrees', 'R_one'), { value: true, from: 'start' });
  change(data, { key: 'worktrees', value: false });
  assert.deepEqual(effective(data, 'worktrees', 'R_one'), { value: false, from: 'all' });
  change(data, { key: 'worktrees', value: true, repo: REPO });
  assert.deepEqual(effective(data, 'worktrees', 'R_one'), { value: true, from: 'repo' });
  assert.deepEqual(effective(data, 'worktrees', 'R_two'), { value: false, from: 'all' });
  change(data, { key: 'worktrees', value: null, repo: REPO });
  assert.deepEqual(effective(data, 'worktrees', 'R_one'), { value: false, from: 'all' });
  assert.throws(() => change(data, { key: 'worktrees', value: null }), { kind: 'invalid' });
  assert.throws(() => change(data, { key: 'worktrees', value: 'on' }), { kind: 'invalid' });
  assert.throws(() => change(data, { key: 'deploy_without_asking', value: true }), { kind: 'invalid' });
});

test('using less starts off, and says what changes for each repository', () => {
  const data = { v: 1 };
  assert.deepEqual(effective(data, 'low_usage', 'R_one'), { value: false, from: 'start' });
  change(data, { key: 'low_usage', value: true, repo: REPO });
  assert.deepEqual([effective(data, 'low_usage', 'R_one').value, effective(data, 'low_usage', 'R_two').value], [true, false]);
  const { claude } = SETTINGS.find((s) => s.key === 'low_usage');
  assert.match(claude.on, /at most 2 subagents.*never opus.*Never skip tests or CI/);
});

test('loosening a safety setting waits for the user, tightening does not', () => {
  const key = 'confirm_first_merge';
  const data = { v: 1 };
  const now = (repo) => effective(data, key, repo?.id).value;
  change(data, { key, value: false });
  assert.equal(now(), true);
  assert.equal(viewOf(data).find((i) => i.key === key).all.waiting, true);
  // Asking for the safe value drops what was waiting.
  change(data, { key, value: true });
  assert.throws(() => settle(data, { key, accept: true }), { kind: 'nothing' });
  change(data, { key, value: false });
  settle(data, { key, accept: false });
  assert.equal(now(), true);

  // The same for one repository, and only there.
  change(data, { key, value: false, repo: REPO });
  assert.equal(now(REPO), true);
  assert.throws(() => settle(data, { key, accept: true }), { kind: 'nothing' });
  assert.throws(() => settle(data, { key, repo: OTHER, accept: true }), { kind: 'nothing' });
  settle(data, { key, repo: REPO, accept: true });
  assert.deepEqual([now(REPO), now(OTHER)], [false, true]);

  // Taking away a repository's own safe value loosens too, when the others are loose.
  change(data, { key, value: true, repo: REPO });
  assert.equal(now(REPO), true);
  change(data, { key, value: false });
  settle(data, { key, accept: true });
  change(data, { key, value: null, repo: REPO });
  assert.equal(now(REPO), true);
  settle(data, { key, repo: REPO, accept: true });
  assert.deepEqual([now(REPO), effective(data, key, 'R_one').from], [false, 'all']);
});

test('values given at launch come first', () => {
  const data = { v: 1, all: { values: { save_numbers: true } } };
  assert.deepEqual(viewOf(data, null, { save_numbers: false }).find((i) => i.key === 'save_numbers').effective, { value: false, from: 'launch' });
});

test('the file: private, unknown items kept, odd values ignored', async (t) => {
  const home = join(await temp(t), 'home');
  const settings = openSettings(home);
  assert.deepEqual([settings.read().exists, settings.value('worktrees')], [false, true]);
  settings.start();
  assert.deepEqual(await saved(home), { v: 1 });
  if (POSIX) assert.deepEqual([(await stat(home)).mode & 0o777, (await stat(join(home, 'settings.json'))).mode & 0o777], [0o700, 0o600]);

  await writeFile(join(home, 'settings.json'), JSON.stringify({
    v: 1, later: { a: 1 }, all: { values: { stacked: 'x', worktrees: 'yes' }, more: 2 }, repos: { R_two: { name: 'me/two', extra: true } },
  }));
  assert.equal(settings.value('worktrees'), true);
  settings.update((data) => change(data, { key: 'comment_decisions', value: false, repo: REPO }));
  const file = await saved(home);
  assert.deepEqual([file.later, file.all, file.repos.R_two], [{ a: 1 }, { values: { stacked: 'x', worktrees: 'yes' }, more: 2 }, { name: 'me/two', extra: true }]);
  assert.deepEqual(file.repos.R_one, { name: 'me/one', values: { comment_decisions: false } });
  assert.deepEqual(await readdir(home), ['settings.json']);
});

test('a file that cannot be understood is left alone, with the starting values in effect', async (t) => {
  const home = await temp(t);
  const settings = openSettings(home);
  for (const [text, problem] of [['{"v":1,', 'broken'], ['[]', 'broken'], ['{}', 'broken'], ['{"v":1,"repos":{"a":3}}', 'broken'], ['{"v":2,"all":{"values":{"worktrees":false}}}', 'newer']]) {
    await writeFile(join(home, 'settings.json'), text);
    assert.equal(parseSettings(text).problem, problem, text);
    assert.deepEqual([settings.read().problem, settings.value('worktrees')], [problem, true], text);
    assert.throws(() => settings.update((data) => change(data, { key: 'worktrees', value: false })), { kind: problem });
    settings.start();
    assert.equal(await readFile(join(home, 'settings.json'), 'utf8'), text);
  }
});

test('a folder that cannot be written gives a reason', { skip: !POSIX || process.getuid() === 0 }, async (t) => {
  const home = await temp(t);
  await chmod(home, 0o500);
  try {
    assert.throws(() => openSettings(home).start(), { kind: 'failed' });
  } finally {
    await chmod(home, 0o700);
  }
});

test('a lock held by another waits and then says so; one left behind is removed', async (t) => {
  const home = await temp(t);
  const lock = join(home, '.settings.lock');
  await writeFile(lock, '');
  const settings = openSettings(home, { lockTries: 2 });
  assert.throws(() => settings.start(), { kind: 'busy' });
  await utimes(lock, 1, 1);
  settings.start();
  assert.ok(settings.read().exists);
});

test('writers at the same time lose nothing', { timeout: 60_000 }, async (t) => {
  const home = await temp(t);
  const script = `
    import { change, openSettings } from ${JSON.stringify(new URL('./settings.mjs', import.meta.url).href)};
    const [home, who] = process.argv.slice(1);
    const settings = openSettings(home, { lockTries: 1000 });
    for (let i = 0; i < 25; i++) settings.update((data) => change(data, { key: 'worktrees', value: false, repo: { id: who + i, name: 'me/x' } }));`;
  await Promise.all(['a', 'b', 'c'].map((who) => new Promise((ok, fail) => {
    spawn(process.execPath, ['--input-type=module', '-e', script, home, who], { stdio: 'inherit' }).once('exit', (code) => (code ? fail(new Error(who)) : ok()));
  })));
  assert.equal(Object.keys((await saved(home)).repos).length, 75);
});

test('the command shows what is in effect and what waits, and changes it', async (t) => {
  const settings = openSettings(join(await temp(t), 'home'));
  const run = async () => JSON.stringify({ id: 'R_one', nameWithOwner: 'me/one' });
  const say = (line, options) => command(line.split(' '), { settings, run, env: {}, now: () => 0, ...options });
  assert.match(await say('show'), /No settings file yet[\s\S]*- worktrees: on \(starting value\)[\s\S]*Not asked here yet/);
  assert.equal(settings.read().exists, false);
  assert.match(await say('set worktrees off --here'), /- worktrees: off \(this repository only\)\. Work on one issue at a time/);
  assert.match(await say('set worktrees same --here'), /- worktrees: on \(starting value\)/);
  assert.match(await say('set confirm_first_merge off'), /- confirm_first_merge: on [\s\S]*WAITING[^\n]*off for all repositories[\s\S]*settings\.mjs accept confirm_first_merge\. If not/);
  assert.match(await say('accept confirm_first_merge'), /- confirm_first_merge: off \(all repositories\)/);
  await say('set confirm_first_merge on');
  assert.match(await say('first-merge-approved'), /already agreed here/);
  assert.equal(settings.read().data.repos.R_one.firstMergeApproved, '1970-01-01T00:00:00.000Z');
  assert.match(await say('show', { env: { BANTO_NO_SAVE: '1' } }), /- save_numbers: off \(fixed by/);
  for (const bad of ['set worktrees maybe', 'set nothing on', 'set worktrees', 'show me', 'set worktrees same']) await assert.rejects(say(bad), { kind: 'invalid' }, bad);

  // Without the repository, its own stricter value would go unseen.
  await say('set confirm_first_merge off');
  await say('accept confirm_first_merge');
  const lost = { run: async () => { throw new Error('offline'); } };
  assert.match(await say('show', lost), /- confirm_first_merge: on \(repository not known\)/);
  await assert.rejects(say('set worktrees off --here', lost), { kind: 'repo' });
});

test('a review by the user: on at once, off only after their word, and on when the file cannot be read', async (t) => {
  const home = await temp(t);
  const settings = openSettings(home);
  const run = async () => JSON.stringify({ id: 'R_one', nameWithOwner: 'me/one' });
  const say = (line, options) => command(line.split(' '), { settings, run, env: {}, ...options });
  const lost = { run: async () => { throw new Error('offline'); } };
  assert.match(await say('show', lost), /- human_review: off \(starting value\)\. Merge what passes[^\n]*needs-review/);
  assert.match(await say('set human_review on --here'), /- human_review: on \(this repository only\)\. Never merge[^\n]*\n  Read before acting on it: [^\n]*human-review\.md/);
  assert.match(await say('show', lost), /- human_review: on \(repository not known\)/);
  assert.match(await say('set human_review off --here'), /- human_review: on [\s\S]*WAITING/);
  assert.match(await say('accept human_review --here'), /- human_review: off \(this repository only\)/);
  await say('set human_review on --here');
  assert.match(await say('set comment_decisions off'), /do not run the watch/);
  await writeFile(join(home, 'settings.json'), 'x');
  assert.deepEqual([settings.value('human_review'), settings.value('stacked_prs'), settings.value('worktrees')], [true, false, true]);
});

test('stacking is not used without worktrees, and says so', async (t) => {
  const settings = openSettings(join(await temp(t), 'home'));
  const say = (line) => command(line.split(' '), { settings, run: async () => JSON.stringify({ id: 'R_one', nameWithOwner: 'me/one' }), env: {} });
  assert.match(await say('set stacked_prs on'), /- stacked_prs: on \(all repositories\)\. Do not wait[^\n]*\n  Read before acting on it: [^\n]*stacked-prs\.md/);
  assert.match(await say('set worktrees off --here'), /- stacked_prs: on \(all repositories\)\. NOT USED while worktrees is off\. Start an issue only when[^\n]*\n- human/);
  const idle = (repoId) => viewOf(settings.read().data, repoId).find((i) => i.key === 'stacked_prs').idle;
  assert.deepEqual([idle('R_one'), idle('R_two')], [true, false]);
});

test('the number of agents: what can be typed, and what other settings leave of it', () => {
  assert.deepEqual(agentsAtOnce(6, true, false), { value: 6, by: null });
  assert.deepEqual(agentsAtOnce(6, true, true), { value: 2, by: 'low_usage' });
  assert.deepEqual(agentsAtOnce(1, true, true), { value: 1, by: null });
  assert.deepEqual(agentsAtOnce(6, false, true), { value: 1, by: 'worktrees' });

  const data = { v: 1 };
  assert.deepEqual(effective(data, 'max_agents', 'R_one'), { value: 4, from: 'start' });
  change(data, { key: 'max_agents', value: 8 });
  change(data, { key: 'max_agents', value: 3, repo: REPO });
  assert.deepEqual([effective(data, 'max_agents', 'R_one'), effective(data, 'max_agents', 'R_two')], [{ value: 3, from: 'repo' }, { value: 8, from: 'all' }]);
  change(data, { key: 'max_agents', value: null, repo: REPO });
  assert.deepEqual(effective(data, 'max_agents', 'R_one'), { value: 8, from: 'all' });
  for (const value of [1, 5, 100]) change(data, { key: 'max_agents', value, repo: OTHER });
  change(data, { key: 'max_agents', value: null, repo: OTHER });
  for (const value of [0, -1, 2.5, '6', true, NaN, Infinity, 2 ** 53, null]) {
    assert.throws(() => change(data, { key: 'max_agents', value }), { kind: 'invalid', message: /a whole number, 1 or more/ }, String(value));
  }
  assert.throws(() => change(data, { key: 'worktrees', value: 1 }), { kind: 'invalid' });
  // What cannot be chosen, written into the file by hand, counts as not set.
  for (const value of [0, -3, 1.5, '6', true, null, 1e300]) {
    assert.deepEqual(effective({ v: 1, all: { values: { max_agents: value } } }, 'max_agents'), { value: 4, from: 'start' }, String(value));
  }

  change(data, { key: 'low_usage', value: true, repo: REPO });
  const item = (repoId) => viewOf(data, repoId).find((i) => i.key === 'max_agents');
  assert.deepEqual([item('R_one').atOnce, item('R_two').atOnce], [{ value: 2, by: 'low_usage' }, { value: 8, by: null }]);
});

test('the command takes a number of agents and tells Claude how many to run', async (t) => {
  const settings = openSettings(join(await temp(t), 'home'));
  const say = (line) => command(line.split(' '), { settings, run: async () => JSON.stringify({ id: 'R_one', nameWithOwner: 'me/one' }), env: {} });
  assert.match(await say('show'), /- max_agents: 4 \(starting value\)\. Run at most 4 subagents at a time\. Stop none/);
  assert.match(await say('set max_agents 6'), /- max_agents: 6 \(all repositories\)\. Run at most 6 subagents at a time\./);
  assert.match(await say('set max_agents 8 --here'), /- max_agents: 8 \(this repository only\)/);
  assert.match(await say('set max_agents same --here'), /- max_agents: 6 \(all repositories\)/);
  assert.match(await say('set low_usage on'), /- max_agents: 6 \(all repositories\)\. Run at most 2 subagents at a time because low_usage is on \(chosen: 6\)/);
  assert.match(await say('set worktrees off'), /Run at most 1 subagent at a time because worktrees is off \(chosen: 6\)/);
  assert.match(await say('set max_agents 25'), /- max_agents: 25 /);
  for (const bad of ['on', 'off', '0', '-3', '2.5', '2.0', '1e2', 'six', '', 'same']) await assert.rejects(say(`set max_agents ${bad}`), { kind: 'invalid', message: /whole number, 1 or more/ }, bad);
  await assert.rejects(say('set worktrees 1'), { kind: 'invalid' });
  await assert.rejects(say('set max_agents'), { message: /max_agents takes a whole number instead of on\|off, 1 or more/ });
});

test('where the folder is', () => {
  assert.match(homeOf({}), /[\\/]\.banto$/);
  assert.equal(homeOf({ BANTO_HOME: 'mine' }), resolve('mine'));
});
