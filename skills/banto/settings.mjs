#!/usr/bin/env node
// The settings: which of Banto's features are used, for all repositories and for single ones.
// The dashboard's settings screen and Claude (this command) change the same file.
//   node settings.mjs show                                  what is in effect here, and what to do about it
//   node settings.mjs set KEY on|off|same [--here]          for all repositories, or only this one (same: follow the others)
//                                                         max_agents takes a whole number instead of on|off
//   node settings.mjs accept|keep KEY [--here]              the user's answer about a change that waits for it
//   node settings.mjs first-merge-approved                  the user has agreed to the first push and merge here
// Run it inside the repository, or add --repo OWNER/NAME.
import { closeSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import util from 'node:util';
import { pause, replaceFile } from './files.mjs';
import { runGh } from './gh.mjs';

// To add a setting, add a row. The screen, the command and the checks all follow this table.
//   group  heading on the screen (t.setup.groups in dashboard/page/en.js and ja.js)
//   from   when a change takes effect: now, issue (from the next issue) or merge (at the next push or merge)
//   safe   only for a setting that protects the user: the safe value. Leaving it waits until the user has agreed in the session
//   needs  another setting it does nothing without
//   min    the smallest whole number it can be, for a setting that is a number; one without is on or off
//   guide  a file in references/ that Claude reads before acting on it (while it is on)
//   claude what Claude is told by "show" for each value (a number's: a function of what counts and what was chosen); words is what the screen says, with a note under a value if needed
// Then read it with value(key, repoId) where the dashboard needs it, and list it in the README.
export const SETTINGS = [
  {
    key: 'worktrees', group: 'work', from: 'issue', start: true,
    claude: {
      on: 'Give each issue its own git worktree and run independent issues in parallel.',
      off: 'Work on one issue at a time, in the original working tree, on a branch named issue-NUMBER-name. Before every branch switch, check that it has no uncommitted changes of the user\'s; if it has, stop and tell them. Never stash, commit or discard those. Go back to the branch it was on when you stop.',
    },
    words: {
      en: { name: 'Work in parallel with worktrees', about: 'Several issues move at once, each in its own working tree. Off: one at a time, in yours.' },
      // ja:start
      ja: { name: 'worktreeで並列に作業する', about: 'Issueごとに作業ツリーを分けて、同時に作業します。オフにすると1件ずつ進めます。' },
      // ja:end
    },
  },
  {
    key: 'max_agents', group: 'work', from: 'issue', start: 4, min: 1,
    claude: ({ value, by }, chosen) => `Run at most ${value} subagent${value === 1 ? '' : 's'} at a time${by ? ` because ${by} is ${by === 'worktrees' ? 'off' : 'on'} (chosen: ${chosen})` : ''}. Stop none that is running to get there: start no new one until fewer are running.`,
    words: {
      en: { name: 'Agents at the same time', about: 'More agents finish sooner, but reach usage limits sooner and use more of your computer.' },
      // ja:start
      ja: { name: '同時に動かす担当の上限', about: '増やすと早く終わりますが、利用上限に早く達しやすくなり、コンピュータの負荷も増えます。' },
      // ja:end
    },
  },
  {
    key: 'stacked_prs', group: 'work', from: 'issue', start: false, needs: 'worktrees', guide: 'stacked-prs.md',
    claude: {
      on: 'Do not wait for a merge to start an issue that depends on one other issue only: build it on top as a stacked pull request, at most 3 high. This setting is the user\'s agreement to force pushes of the stack\'s own branches, and of nothing else.',
      off: 'Start an issue only when everything it depends on is merged.',
    },
    words: {
      en: { name: 'Stack pull requests', about: 'Dependent issues start before the one below is merged. Rewrites the working branches with force pushes.' },
      // ja:start
      ja: { name: 'PRを積み上げる(Stacked PR)', about: '前のPRのマージを待たずに、続きのIssueを始めます。作業ブランチは force push で書き換えられます。' },
      // ja:end
    },
  },
  {
    key: 'human_review', group: 'work', from: 'merge', start: false, safe: true, guide: 'human-review.md',
    claude: {
      on: 'Never merge. Once a pull request passes your own review, hand it to the user, who merges it. Meanwhile go on with other issues, with at most 5 pull requests waiting for the user.',
      off: 'Merge what passes your review. Only an issue labeled needs-review waits for the user: read references/human-review.md for it.',
    },
    words: {
      en: { name: 'You review before merging', about: 'Claude reviews first, then you merge. Off: Claude merges, except issues labeled needs-review.' },
      // ja:start
      ja: { name: 'マージ前に自分でレビューする', about: 'Claudeのレビュー後に、自分で確認してマージします。オフでも、needs-review ラベルの付いたIssueは対象です。' },
      // ja:end
    },
  },
  {
    key: 'confirm_first_merge', group: 'work', from: 'merge', start: true, safe: true,
    claude: {
      on: 'Before the first push and merge in this repository, ask the user once in the session.',
      off: 'No question before the first push and merge.',
    },
    words: {
      en: { name: 'Ask before the first push and merge', about: 'Claude asks once per repository, then goes on without asking.' },
      // ja:start
      ja: { name: '最初のpushとマージの前に確認する', about: 'リポジトリごとに1回だけ確認します。その後は確認なしで進めます。' },
      // ja:end
    },
  },
  {
    key: 'low_usage', group: 'work', from: 'issue', start: false,
    claude: {
      on: 'Use less: run at most 2 subagents at a time (fewer if max_agents says so); use sonnet for every one of them and never opus or a costlier model, also for hard issues and after failed rounds; keep your review to the essentials (the acceptance criteria, the key parts of the diff, screenshots only where the look changed). Never skip tests or CI.',
      off: 'Choose which models and how much to check as the procedure says, and how many subagents as max_agents says.',
    },
    words: {
      en: { name: 'Use less', about: 'At most 2 agents at a time, no Opus, and only the key checks. Tests and CI still run.' },
      // ja:start
      ja: { name: '使用量を控えめにする', about: '担当は同時に2人まで、Opusは使いません。確認は要点に絞ります。テストとCIは省きません。' },
      // ja:end
    },
  },
  {
    key: 'comment_decisions', group: 'talk', from: 'issue', start: true,
    claude: {
      on: 'Ask for decisions in issue comments and wait for the answers with comments.mjs watch.',
      off: 'Ask for decisions in the session only: post no question comments, stop any running watch, and do not act on comments. Notes still go through comments.mjs.',
    },
    words: {
      en: { name: 'Take decisions in issue comments', about: 'Claude asks on the issue and goes on from your answer there. Off: it asks only in Claude Code.' },
      // ja:start
      ja: { name: 'Issueのコメントで質問に答える', about: 'ClaudeがIssueのコメントで質問します。オフにすると、Claude Codeの画面でのみ質問します。' },
      // ja:end
    },
  },
  {
    key: 'answer_here', group: 'talk', from: 'now', start: true, needs: 'comment_decisions',
    claude: {
      on: 'The user can also answer from the dashboard. It posts what they send as their own comment, which the watch picks up.',
      off: 'The dashboard does not write to GitHub; the user answers on GitHub or in the session.',
    },
    words: {
      en: { name: 'Send answers from the dashboard', about: 'What you send there is posted as your comment. Off: the dashboard writes nothing to GitHub.' },
      // ja:start
      ja: { name: 'ダッシュボードから回答する', about: '入力した内容を、あなたのコメントとしてGitHubに投稿します。オフにすると、投稿できなくなります。' },
      // ja:end
    },
  },
  {
    key: 'save_numbers', group: 'records', from: 'now', start: true,
    claude: {
      on: 'The dashboard saves time, tokens and amounts on this computer.',
      off: 'The dashboard saves no numbers.',
    },
    words: {
      en: { name: 'Save the numbers', about: 'Keeps time, tokens and amounts on this computer. Off: saved files stay, but are not shown.' },
      // ja:start
      ja: { name: '使用量を保存する', about: '稼働時間、トークン数、推定コストをこのコンピュータに保存します。オフにすると、保存済みの分も表示しません。' },
      // ja:end
    },
  },
  {
    key: 'show_limits', group: 'records', from: 'now', start: true,
    claude: {
      on: 'The dashboard says when a usage limit has stopped work, and when it can resume.',
      off: 'The dashboard says nothing about usage limits.',
    },
    words: {
      en: { name: 'Show usage limits', about: 'When a limit stops work, shows when it can resume.' },
      // ja:start
      ja: { name: '利用上限を表示する', about: '上限で作業が止まったとき、再開できる時刻を出します。' },
      // ja:end
    },
  },
  {
    key: 'count_main', group: 'records', from: 'now', start: true,
    claude: {
      on: 'The dashboard also counts the main conversation (you), as an estimate.',
      off: 'The dashboard counts only the subagents.',
    },
    words: {
      en: { name: 'Count the main conversation', about: 'Adds an estimate for the conversation where Claude is the product manager. Off: its records are not read.' },
      // ja:start
      ja: { name: 'PM本体のコストを含める', about: '全体を管理するメインの会話のコストを推定し、合計に含めます。オフにすると、会話の記録を読み取りません。' },
      // ja:end
    },
  },
];

const VERSION = 1;
const NAME = 'settings.json';
const LOCK = '.settings.lock';
const MAX_BYTES = 1024 * 1024;
const LOCK_TRIES = 50; // 20 ms apart
const STALE_LOCK_MS = 10_000;

// Where Banto keeps its own files on this computer.
export const homeOf = (env = process.env) => resolve((env.BANTO_HOME || join(homedir(), '.banto')).replace(/^~(?=$|[\\/])/, homedir()));

const problemOf = (kind, message = kind) => Object.assign(new Error(message), { kind });
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const rowOf = (key) => SETTINGS.find((s) => s.key === key) ?? (() => { throw problemOf('invalid', `Unknown setting: ${key}`); })();

// { data }, or { problem }: broken, or newer (written by another version). Unknown items are left in data as they are.
export function parseSettings(text) {
  let data;
  try { data = JSON.parse(text); } catch { return { problem: 'broken' }; }
  if (Number.isInteger(data?.v) && data.v !== VERSION) return { problem: 'newer' };
  const scope = (s) => isObject(s) && [s.values, s.pending].every((v) => v === undefined || isObject(v));
  const whole = isObject(data) && data.v === VERSION && (data.all === undefined || scope(data.all)) &&
    (data.repos === undefined || (isObject(data.repos) && Object.values(data.repos).every(scope)));
  return whole ? { data } : { problem: 'broken' };
}

const scopeOf = (data, repoId) => (repoId ? (Object.hasOwn(data.repos ?? {}, repoId) ? data.repos[repoId] : null) : data.all) ?? {};
const fits = ({ min }, value) => (min === undefined ? typeof value === 'boolean' : Number.isSafeInteger(value) && value >= min);
const mustBe = ({ key, min }) => problemOf('invalid', `The value of ${key} must be ${min === undefined ? 'on or off' : `a whole number, ${min} or more`} (or, for one repository, same)`);
// A value of another kind, or a number too small or not whole, counts as not set.
const ownValue = (scope, key) => (Object.hasOwn(scope.values ?? {}, key) && fits(rowOf(key), scope.values[key]) ? scope.values[key] : null);
const waits = (scope, key) => Object.hasOwn(scope.pending ?? {}, key);

// Whether a setting is on but does nothing, because the one it needs is off.
const idle = (needs, on, valueOf) => !!needs && on && !valueOf(needs);

// How many agents may run at once: the number chosen, or fewer while another setting (by) says so.
export function agentsAtOnce(chosen, worktrees, lowUsage) {
  const most = !worktrees ? 1 : lowUsage ? 2 : Infinity;
  return chosen > most ? { value: most, by: worktrees ? 'low_usage' : 'worktrees' } : { value: chosen, by: null };
}

// The value in effect and where it comes from: repo, all or start.
export function effective(data, key, repoId = null) {
  const own = repoId ? ownValue(scopeOf(data, repoId), key) : null;
  if (own !== null) return { value: own, from: 'repo' };
  const all = ownValue(scopeOf(data, null), key);
  return all !== null ? { value: all, from: 'all' } : { value: rowOf(key).start, from: 'start' };
}

function scopeFor(data, repo) {
  if (!repo) return (data.all ??= {});
  data.repos ??= {};
  const scope = Object.hasOwn(data.repos, repo.id) ? data.repos[repo.id] : (data.repos[repo.id] = {});
  // For people reading the file; only the id counts.
  if (repo.name) scope.name = repo.name;
  return scope;
}
function put(scope, key, value) {
  scope.values ??= {};
  if (value === null) delete scope.values[key];
  else scope.values[key] = value;
  if (scope.pending) delete scope.pending[key];
}

// Changes data in place. value null means "same as all repositories". Whatever takes the safe value away only waits
// for the user's word (accept), however it is done; everything else applies at once.
export function change(data, { key, value, repo = null }) {
  const row = rowOf(key);
  const { safe } = row;
  if (!fits(row, value) && !(value === null && repo)) throw mustBe(row);
  const before = effective(data, key, repo?.id).value;
  const after = value ?? effective(data, key).value;
  const scope = scopeFor(data, repo);
  if (safe === undefined || before !== safe || after === safe) return put(scope, key, value);
  scope.pending = { ...scope.pending, [key]: value };
}

// The user's answer in the session: take the waiting change over, or drop it.
export function settle(data, { key, repo = null, accept }) {
  rowOf(key);
  if (!waits(scopeOf(data, repo?.id), key)) throw problemOf('nothing', `No change of ${key} is waiting ${repo ? 'for this repository' : 'for all repositories'}`);
  const scope = scopeFor(data, repo);
  if (accept) put(scope, key, scope.pending[key]);
  else delete scope.pending[key];
}

export const firstMergeApproved = (data, repoId) => !!repoId && typeof scopeOf(data, repoId).firstMergeApproved === 'string';

// What the screen and the command show. fixed holds values given at launch, which come before the file.
export function viewOf(data, repoId = null, fixed = {}) {
  const all = scopeOf(data, null);
  const mine = scopeOf(data, repoId ?? '');
  const now = (key) => (typeof fixed[key] === 'boolean' ? { value: fixed[key], from: 'launch' } : effective(data, key, repoId));
  return SETTINGS.map(({ key, group, from, words, needs, min }) => ({
    key, group, from, words,
    min: min ?? null,
    atOnce: key === 'max_agents' ? agentsAtOnce(now(key).value, now('worktrees').value, now('low_usage').value) : null,
    needs: needs ?? null,
    idle: idle(needs, now(key).value, (k) => now(k).value),
    all: { value: effective(data, key).value, waiting: waits(all, key) },
    repo: { value: ownValue(mine, key), waiting: waits(mine, key) },
    effective: now(key),
  }));
}

// In place of a file that cannot be read: what the user chose is not known, so whatever protects them is on.
const guarded = () => ({ v: VERSION, all: { values: Object.fromEntries(SETTINGS.filter((s) => 'safe' in s).map((s) => [s.key, s.safe])) } });

// home null: nothing is read or written, and the starting values are in effect.
export function openSettings(home, { lockTries = LOCK_TRIES, now = Date.now } = {}) {
  const path = home && join(home, NAME);
  let last = { stamp: null, data: { v: VERSION }, problem: null, exists: false };

  function read() {
    if (!home) return last;
    try {
      const info = statSync(path);
      const stamp = `${info.mtimeMs}:${info.size}:${info.ino}`;
      if (stamp !== last.stamp) {
        const { data = guarded(), problem = null } = info.size > MAX_BYTES ? { problem: 'broken' } : parseSettings(readFileSync(path, 'utf8'));
        last = { stamp, data, problem, exists: true };
      }
    } catch (e) {
      const gone = e.code === 'ENOENT';
      last = { stamp: gone ? null : 'unreadable', data: gone ? { v: VERSION } : guarded(), problem: gone ? null : 'unreadable', exists: !gone };
    }
    return last;
  }

  // One writer at a time, across processes: each reads what the one before it wrote.
  function locked(action) {
    const lock = join(home, LOCK);
    mkdirSync(home, { recursive: true, mode: 0o700 });
    for (let tries = 1; ; tries++) {
      try {
        closeSync(openSync(lock, 'wx', 0o600));
        break;
      } catch (e) {
        // Windows also answers EPERM while the last lock is being removed.
        if (e.code !== 'EEXIST' && e.code !== 'EPERM') throw e;
        // Left behind by a process that was killed.
        try { if (now() - statSync(lock).mtimeMs > STALE_LOCK_MS) unlinkSync(lock); } catch { /* gone */ }
        if (tries >= lockTries) throw problemOf('busy', 'Another program is changing the settings. Try again');
        pause(20);
      }
    }
    try { return action(); } finally {
      try { unlinkSync(lock); } catch { /* gone */ }
    }
  }

  const PROBLEMS = {
    broken: 'settings.json is damaged, so it was left as it is. Repair it or move it away',
    newer: 'settings.json was written by another version of Banto, so it was left as it is',
    unreadable: 'settings.json cannot be read. Check its permissions',
  };
  // Only what action changes is changed; a file that cannot be understood is never written over.
  function update(action) {
    if (!home) throw problemOf('failed', 'No folder for the settings');
    try {
      locked(() => {
        last = { ...last, stamp: null };
        const { data: old, problem } = read();
        if (problem) throw problemOf(problem, PROBLEMS[problem]);
        const data = structuredClone(old);
        action(data);
        replaceFile(home, NAME, `${JSON.stringify(data, null, 2)}\n`);
      });
    } catch (e) {
      throw e.kind ? e : problemOf('failed', `Could not save the settings: ${e.code ?? e.message}`);
    }
  }

  return {
    path,
    read,
    update,
    value: (key, repoId) => effective(read().data, key, repoId).value,
    // Whether any single repository has this value of its own.
    anyRepo: (key, value) => Object.values(read().data.repos ?? {}).some((scope) => ownValue(scope, key) === value),
    // Marks that the user has been shown the settings, so that they are not opened by themselves again.
    start: () => { if (home && !read().exists) update(() => {}); },
  };
}

// ---------- Command line (for Claude; plain English) ----------

const FROM = { repo: 'this repository only', all: 'all repositories', start: 'starting value', launch: 'fixed by an environment variable' };
const onOff = (value) => (value ? 'on' : 'off');

// repo is null when GitHub could not say which repository this is.
export function report({ data, problem, exists }, repo, fixed = {}) {
  const lines = [`Banto settings in effect${repo ? ` for ${repo.name}` : ''}`];
  if (problem) lines.push(`Tell the user: settings.json is ${problem === 'newer' ? 'from another version of Banto' : problem}. It was left as it is, and the starting values are in effect, with everything that protects the user on.`);
  if (!exists) lines.push('No settings file yet: the starting values are in effect, and it is fine to go on with them.');
  if (!repo) lines.push('GitHub did not say which repository this is, so settings for this repository only are not seen, and settings that protect the user stay on their safe value.');
  for (const s of viewOf(data, repo?.id, fixed)) {
    const row = rowOf(s.key);
    if (s.min !== null) {
      lines.push(`- ${s.key}: ${s.effective.value} (${FROM[s.effective.from]}). ${row.claude(s.atOnce, s.effective.value)}`);
      continue;
    }
    // Off as it starts, and on in no repository: then nothing can have been missed.
    const plain = s.effective.from === 'start' && !Object.values(data.repos ?? {}).some((scope) => ownValue(scope, s.key) === row.safe);
    const unsure = !repo && row.safe !== undefined && s.effective.value !== row.safe && !plain;
    const value = unsure ? row.safe : s.effective.value;
    lines.push(`- ${s.key}: ${onOff(value)} (${unsure ? 'repository not known' : FROM[s.effective.from]}). ${s.idle ? `NOT USED while ${row.needs} is off. ` : ''}${row.claude[onOff(value && !s.idle)]}`);
    if (row.guide && value && !s.idle) lines.push(`  Read before acting on it: ${fileURLToPath(new URL(`references/${row.guide}`, import.meta.url))}`);
    if (s.key === 'human_review' && value && !effective(data, 'comment_decisions', repo?.id).value) {
      lines.push('  comment_decisions is off, so do not run the watch: the user says in the session what to change. Look with gh pr view whether it was merged before each new issue and before you stop.');
    }
    if (s.key === 'confirm_first_merge' && value) {
      lines.push(firstMergeApproved(data, repo?.id) ? '  The user has already agreed here. Do not ask again.'
        : '  Not asked here yet. After the user agrees, run: settings.mjs first-merge-approved');
    }
    for (const [scope, flag, where] of [[s.all, '', 'all repositories'], [s.repo, ' --here', 'this repository']]) {
      if (!scope.waiting || (flag && !repo)) continue;
      const wanted = scopeOf(data, flag ? repo.id : null).pending[s.key];
      lines.push(`  WAITING: someone asked to change ${s.key} to ${wanted === null ? 'the same as all repositories' : onOff(wanted)} for ${where}. It is not in effect.`,
        `  Ask the user once in the session. If they agree: settings.mjs accept ${s.key}${flag}. If not: settings.mjs keep ${s.key}${flag}`);
    }
  }
  return lines.join('\n');
}

// BANTO_NO_SAVE is a launch option too. See saveDirOf in dashboard/server.mjs.
export const fixedByEnv = (env = process.env) => (env.BANTO_NO_SAVE ? { save_numbers: false } : {});

export async function command(argv, { settings = openSettings(homeOf()), run = runGh, env = process.env, now = Date.now } = {}) {
  // parseArgs would take "-3" for an option.
  const negative = argv.find((a) => /^-[\d.]/.test(a));
  if (negative) throw problemOf('invalid', `${negative} cannot be set: give a whole number, 1 or more`);
  const { values, positionals: [name, key, word, ...rest] } = util.parseArgs({
    args: argv, allowPositionals: true, options: { here: { type: 'boolean' }, repo: { type: 'string' } },
  });
  const wrong = () => problemOf('invalid', `Usage: settings.mjs show | set KEY on|off|same [--here] | accept|keep KEY [--here] | first-merge-approved\nKEY: ${SETTINGS.map((s) => s.key).join(', ')}\n${SETTINGS.filter((s) => s.min !== undefined).map((s) => `${s.key} takes a whole number instead of on|off, ${s.min} or more`).join('\n')}`);
  const counts = { show: 1, set: 3, accept: 2, keep: 2, 'first-merge-approved': 1 };
  if (!Object.hasOwn(counts, name ?? '') || [name, key, word, ...rest].filter((v) => v !== undefined).length !== counts[name]) throw wrong();
  const repo = await run(['repo', 'view', ...(values.repo ? [values.repo] : []), '--json', 'id,nameWithOwner'])
    .then(JSON.parse).then((v) => (v.id ? { id: v.id, name: v.nameWithOwner } : null)).catch(() => null);
  if ((values.here || name === 'first-merge-approved') && !repo) throw problemOf('repo', 'GitHub did not say which repository this is. Run it inside the repository, or add --repo OWNER/NAME');
  const where = values.here ? repo : null;
  if (name === 'set') {
    // Only plain digits make a number: "1e2", "2.0" and "" are not one.
    const value = word === 'same' ? null : rowOf(key).min === undefined ? { on: true, off: false }[word] : /^\d+$/.test(word) ? Number(word) : NaN;
    if (value === undefined) throw wrong();
    settings.update((data) => change(data, { key, value, repo: where }));
  } else if (name === 'accept' || name === 'keep') {
    settings.update((data) => settle(data, { key, repo: where, accept: name === 'accept' }));
  } else if (name === 'first-merge-approved') {
    settings.update((data) => { scopeFor(data, repo).firstMergeApproved = new Date(now()).toISOString(); });
  }
  return report(settings.read(), repo, fixedByEnv(env));
}

// Older versions have no import.meta.main; say so instead of doing nothing.
if (import.meta.main === undefined && /settings\.mjs$/.test(process.argv[1] ?? '')) {
  console.error(`This needs Node.js 22.18+ or 24.2+ (this is ${process.versions.node}).`);
  process.exitCode = 1;
} else if (import.meta.main) {
  command(process.argv.slice(2)).then(console.log, (e) => {
    console.error(e.message);
    process.exitCode = 2;
  });
}
