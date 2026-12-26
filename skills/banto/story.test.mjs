import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { formatComment, parseComment, pendingOf, decisionsOf } from './comments.mjs';
import { createCollector } from './dashboard/collect.mjs';
import { storyOf, summaryBody, summaryParts } from './story.mjs';

const en = '## Done\n- You can see usage limits #3\n\n## Decided\n- nothing\n\n## Left\n- Publish it';
const ja = '**できたこと**\n- 利用上限で止まった時刻が分かる #3\n**決まったこと**\n- なし\n**残っていること**\n- 公開する';
const COMMENTS = fileURLToPath(new URL('./comments.mjs', import.meta.url));

test('a summary has three headings in either language, and reads back', () => {
  assert.equal(summaryBody(en), '**Done**\n- You can see usage limits #3\n\n**Decided**\n- nothing\n\n**Left**\n- Publish it');
  assert.deepEqual(summaryParts(summaryBody(ja, 'ja')), { done: ['利用上限で止まった時刻が分かる #3'], decided: [], left: ['公開する'] });
  assert.match(summaryBody(en, 'ja'), /^\*\*できたこと\*\*/);
});

test('a summary that cannot be read at a glance is refused with every reason', () => {
  const refused = (body, ...reasons) => assert.throws(() => summaryBody(body), (e) => reasons.every((r) => e.message.includes(r)));
  refused('## Done\n- x #1', 'Decided, Left');
  refused(en.replace(' #3', ''), 'an issue number such as #12 in Done line 1');
  refused(en.replace('Publish it', 'word '.repeat(40)), 'Left line 1 to be shorter');
  refused(en.replace('Publish it', 'Publish it. Then tell people'), 'Left line 1 to be one sentence');
  refused(en.replace('- Publish it', 'Publish it'), 'start with "- "');
  refused(en.replace('- Publish it', '- a\n'.repeat(6)), 'at most 5 lines under Left');
  const long = Array(5).fill(`- ${'あ'.repeat(70)} #1`).join('\n');
  refused(`## Done\n${long}\n## Decided\n${long}\n## Left\n${long}`, 'within a minute');
});

test('a summary is marked, is not an answer, and is refused before anything is sent', async () => {
  const body = formatComment('summary', summaryBody(ja, 'ja'), { lang: 'ja' });
  assert.match(body, /^<!-- banto:summary -->\n> \[!NOTE\]\n> \*\*Banto: これまでのまとめ\*\*/);
  const c = parseComment({ id: 1, issue_url: '/issues/5', body, user: { login: 'me' }, created_at: '2026-01-01T00:00:00Z' }, { owner: 'me' });
  assert.equal(c.kind, 'summary');
  assert.equal(c.author, 'banto');
  assert.deepEqual(pendingOf([c], '2025-01-01T00:00:00Z', new Set([5])).owner, []);
  assert.deepEqual(decisionsOf([c], new Set([5])), []);
  const error = await new Promise((ok) => {
    const child = execFile(process.execPath, [COMMENTS, 'post', 'summary', '5'], { env: { PATH: '' } }, (e, out, err) => ok(err));
    child.stdin.end('## Done\n- x #1');
  });
  assert.match(error, /Not posted\. The summary needs/);
});

const comment = (id, n, login, at, body) => ({
  id, issue_url: `/issues/${n}`, html_url: `https://github.com/me/app/issues/${n}#c${id}`, body, user: { login }, created_at: at,
});
const posted = (text) => formatComment('summary', summaryBody(text));
const closed = (number, at) => ({ number, title: `issue ${number}`, state: 'CLOSED', stateReason: 'COMPLETED', closedAt: at, labels: [] });

test('the newest summary by the user\'s own account on a roadmap issue is shown, with what finished after it', () => {
  const who = { owner: 'me' };
  const comments = [
    comment(1, 5, 'me', '2026-01-01T00:00:00Z', posted(en)),
    comment(2, 5, 'me', '2026-01-03T00:00:00Z', posted(en.replace('Publish it', 'Write docs'))),
    comment(3, 5, 'stranger', '2026-01-09T00:00:00Z', posted(en.replace('Publish it', 'Forged'))),
    comment(4, 7, 'me', '2026-01-09T00:00:00Z', posted(en.replace('Publish it', 'Not the roadmap'))),
  ].map((raw) => parseComment(raw, who));
  const done = [1, 2, 3, 4, 5, 6, 7].map((n) => closed(n, `2026-01-0${n}T00:00:00Z`));
  const story = storyOf({ comments, roadmaps: [5], done });
  assert.deepEqual(story.summary.sections.left, ['Write docs']);
  assert.equal(story.summary.at, '2026-01-03T00:00:00Z');
  assert.deepEqual([story.issues.map((i) => i.n), story.total], [[7, 6, 5, 4], 4]);
  const none = storyOf({ comments: [], roadmaps: [5], done });
  assert.equal(none.summary, null);
  assert.deepEqual([none.issues.map((i) => i.n), none.total], [[7, 6, 5, 4, 3], 7]);
});

test('totals say they are still reading until the records have been read, and start reading themselves', async () => {
  let release;
  const records = new Promise((ok) => { release = ok; });
  const run = async (cmd, args) => {
    const a = args.join(' ');
    if (cmd === 'git') return '';
    if (a.startsWith('repo view')) return JSON.stringify({ nameWithOwner: 'me/app', url: 'https://github.com/me/app' });
    if (a.startsWith('api user')) return 'me\n';
    if (a.startsWith('api graphql')) return '{}';
    if (a.startsWith('issue list')) return JSON.stringify([{ number: 5, title: 'plan', state: 'OPEN', labels: [{ name: 'roadmap' }] }]);
    if (a.includes('issues/comments')) return JSON.stringify([[comment(1, 5, 'me', '2026-01-01T00:00:00Z', posted(en))]]);
    return a.startsWith('api') ? '4000' : '[]';
  };
  const collector = createCollector({ repo: '/nowhere', run, readAgents: () => records.then(() => []), readMain: async () => [] });
  const first = await collector.totals('UTC');
  assert.equal(first.reading, true);
  assert.equal(first.story, null);
  release();
  let last = first;
  while (last.reading || !last.story) {
    await new Promise((ok) => setTimeout(ok, 10));
    last = await collector.totals('UTC');
  }
  assert.deepEqual(last.story.summary.sections.done, ['You can see usage limits #3']);
  assert.equal(last.repoUrl, 'https://github.com/me/app');
});
