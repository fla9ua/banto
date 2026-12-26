// The summary in words at the top of the summary dialog. Posted text is only ever set as text.
import { el, external } from './base.js';
import { dateTime } from './format.js';
import { t } from './language.js';

const link = (href, text) => {
  const a = el('a', '', text);
  if (/^https:\/\//.test(href)) a.href = href;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  return a;
};
const issueRef = (repoUrl, n) => (repoUrl ? link(`${repoUrl}/issues/${n}`, `#${n}`) : `#${n}`);
// A line with each #number turned into a link to that issue.
const linked = (repoUrl, text) => text.split(/(?<![\w&])#(\d+)/g).map((part, i) => (i % 2 ? issueRef(repoUrl, part) : part));

function finished(repoUrl, issues, more) {
  return [
    issues.length ? el('ul', 'finished', ...issues.map((i) => el('li', '',
      el('span', 'num', issueRef(repoUrl, i.n)), el('span', 'title', i.title), el('span', 'muted num', dateTime(Date.parse(i.at))))))
      : el('p', 'muted', t.story.noneYet),
    more > 0 ? el('p', 'note muted', t.story.more(more)) : null,
  ];
}

export function drawStory({ story, failed, repoUrl, done, reading }) {
  const w = t.story;
  if (!story) return [el('p', failed ? 'note s-owner' : 'muted', failed ? w.unread : t.sum.loading)];
  const { summary, issues, total } = story;
  if (!summary) {
    // GitHub's count of done issues can be higher than what is listed.
    const all = reading ? total : Math.max(total, done);
    return [el('h4', '', w.latest), ...finished(repoUrl, issues, all - issues.length), el('p', 'note muted', w.ask)];
  }
  return [
    el('p', 'note muted', w.at(dateTime(Date.parse(summary.at))), ' ', summary.url ? external(summary.url, w.source) : null),
    ...Object.entries(summary.sections).flatMap(([key, lines]) => [
      el('h4', '', w.sections[key]),
      lines.length ? el('ul', 'lines', ...lines.map((line) => el('li', '', ...linked(repoUrl, line)))) : el('p', 'muted', w.nothing),
    ]),
    el('h4', '', w.after),
    ...finished(repoUrl, issues, total - issues.length),
  ];
}
