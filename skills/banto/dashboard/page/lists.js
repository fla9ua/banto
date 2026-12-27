// The issue list and the right column.
import { $, icon, GROUP, keyed, el, fill, refs, mark, DECIDED_SHOWN, DECIDED_FOR, external, swap, DECISIONS_SHOWN, KIND, RECENT_SHOWN } from './base.js';
import { said, drawRecords } from './detail.js';
import { workParts, split, time, compact } from './format.js';
import { showDone, cardButton, cardContent } from './graph.js';
import { t } from './language.js';
import { renderNeed } from './header.js';
import { face } from './layout.js';
import { state } from './main.js';
import { drafts, asksOwner, openQuestion, mount, replyNode } from './reply.js';

let seenActivity = null;

export function renderLists(plan, issues) {
  const done = issues.filter((i) => i.status === 'done').length;
  const toggle = $('toggleDone');
  // With everything done, the button is in the block in the middle.
  toggle.hidden = !done || done === issues.length;
  toggle.setAttribute('aria-expanded', showDone);
  const label = t.toggleDone(done, showDone);
  if (toggle.textContent !== label) toggle.replaceChildren(icon(showDone ? 'opened' : 'closed'), label);

  const loose = plan.loose.filter((i) => i.n !== GROUP).map(face);
  keyed($('looseList'), loose, (i) => i.n, () => el('li', '', cardButton('chip')), (li, i) => {
    const b = li.firstChild;
    b.dataset.n = i.n;
    b.dataset.status = i.status;
    fill(b, el('span', 'card', ...cardContent(i)));
  });
  $('loose').hidden = !loose.length;

  const order = issues.filter((i) => showDone || i.status !== 'done').sort((a, b) =>
    (a.status === 'done') - (b.status === 'done') || (plan.depth.get(a.n) ?? 0) - (plan.depth.get(b.n) ?? 0) || a.n - b.n).map(face);
  keyed($('list'), order, (i) => i.n, () => el('li', '', cardButton('item')), (li, i) => {
    const b = li.firstChild;
    b.dataset.n = i.n;
    li.dataset.status = i.status;
    const waiting = i.status === 'waiting'
      ? el('span', 'extra muted', t.waitingOn(refs(i.waitingOn) || t.unlisted)) : null;
    fill(b, el('span', 'card', ...cardContent(i, waiting)));
  });
}

// Without readable records, "none yet" would be wrong, so say they are unavailable.
export const noRecords = () => (state.records ? t.unavailable : t.noRecords);

// Until what a section shows has been read, say that, not that there is nothing.
const emptyText = (known, none, reading = t.reading, failed = t.notRead) => (known ? none : state.githubError && !state.loaded ? failed : reading);

export function renderSide() {
  const byId = new Map(state.issues.map((i) => [i.n, i]));
  keyed($('agents'), state.agents, (a) => a.id, () => el('li', '', cardButton('link work')), (li, a) => {
    const b = li.firstChild;
    b.dataset.n = a.issue;
    b.classList.toggle('stalled', a.stalled || a.limited || !!a.stuck);
    fill(b, ...workParts(a, a.limited ? mark('alert', t.limit.agent(a.issue), 's-owner') : a.stuck ? mark('alert', t.stuck(a.issue, t.why[a.stuck.why]), 's-owner') : a.stalled ? mark('alert', `#${a.issue} ${t.quiet}`, 's-owner') : mark('working', `#${a.issue}`, 's-working'), byId.get(a.issue)?.title ?? ''));
  });
  $('records').hidden = !state.records;
  $('records').textContent = state.records ? t.records[state.records] : '';
  $('noAgents').textContent = emptyText(state.ready, t.noAgents);
  $('noAgents').hidden = state.agents.length > 0 || !!state.records;

  const context = state.pmContext;
  $('pmContext').hidden = !context;
  swap($('pmContext'), [context], () => (context ? [
    el('p', 'note muted', el('span', 'num', t.pmContext(compact.format(context.tokens))), ' ', time(context.at)),
    context.large ? el('p', 'note s-owner', icon('alert'), t.pmContextLarge) : null,
  ].filter(Boolean) : []));

  // Issues only the owner can do, and open issues with a question or an answer still in the air.
  const talking = new Map();
  // A comment nobody asked for is not the owner's turn, so it stays in the decisions only.
  for (const r of state.decisions) if (r.question && r.state !== 'replied' && !talking.has(r.n)) talking.set(r.n, r);
  // An issue being written to stays listed, so that no update takes the draft away.
  const writing = (n) => !!(drafts.get(n)?.text || drafts.get(n)?.sending);
  // What Claude made of a recent answer stays in this box for a day.
  const decided = new Map();
  for (const r of state.decisions) {
    if (decided.size < DECIDED_SHOWN && r.state === 'replied' && r.question && r.answer && !talking.has(r.n)
      && !decided.has(r.n) && Date.now() - Date.parse(r.at) < DECIDED_FOR) decided.set(r.n, r);
  }
  const asking = (i) => i.status === 'owner' || i.status === 'yours' || writing(i.n) || !!drafts.get(i.n)?.note
    || (talking.has(i.n) && i.status !== 'done' && i.status !== 'dropped');
  const owner = state.issues
    .filter((i) => asking(i) || decided.has(i.n))
    .map((i) => {
      const r = talking.get(i.n);
      const reply = asksOwner(i.n) || writing(i.n) || !!drafts.get(i.n)?.note;
      const past = decided.get(i.n) ?? null;
      // Once answered, it waits for Claude, not for the owner.
      const mine = asking(i) && r?.state !== 'answered';
      if (i.review && !r) return { mine, n: i.n, title: i.title, summary: i.review.look, pr: i.pr.n, url: i.pr.url, reply, past, waits: true };
      // An open question is laid out by the box below it.
      const summary = openQuestion(i.n) ? null : r?.question;
      return { n: i.n, mine, title: i.title, state: r?.state, summary, reply, past, todo: r ? null : i.todo, waits: asking(i) };
    })
    // What still waits for the owner comes first.
    .sort((a, b) => b.waits - a.waits);
  keyed($('owner'), owner, (i) => i.n, () => el('li', '', cardButton('link'), el('div'), el('div')), (li, i) => {
    const [button, more, slot] = li.children;
    li.toggleAttribute('data-mine', i.mine);
    button.dataset.n = i.n;
    fill(button, el('span', 'mark s-owner', icon('owner'), `#${i.n}`), ' ', el('span', 'name', i.title));
    const review = i.pr && external(i.url, t.reviewLink(i.pr));
    if (review) review.dataset.key = `review-${i.n}`;
    fill(more,
      i.summary ? el('p', 'ask clamp', i.summary) : null,
      i.state === 'answered' ? mark('running', t.talk.answered, 's-working') : null,
      i.todo ? el('p', 'ask', t.noQuestion) : null,
      i.todo?.items.length ? el('ul', 'todo', ...i.todo.items.map((text) => el('li', '', text))) : null,
      i.todo?.more ? el('p', 'note muted', t.todoMore(i.todo.more)) : null,
      i.past ? mark('done', t.talk.replied, 's-done') : null,
      said('banto', 'reply', i.past?.decision),
      said('banto', 'next', i.past?.next),
      review || null);
    mount(slot, i.reply ? replyNode('list', i.n) : null);
  });
  for (const i of owner) if (i.reply) replyNode('list', i.n).draw();
  $('noOwner').textContent = emptyText(state.loaded, t.noOwner, t.ownerReading, t.ownerNotRead);
  $('noOwner').hidden = owner.some((i) => i.waits);
  $('ownerBox').toggleAttribute('data-any', owner.length > 0);
  renderNeed(owner.filter((i) => i.mine).length);

  $('next').hidden = !state.next.length;
  keyed($('nextList'), state.next, (line) => JSON.stringify(line), () => el('li'), (li, { kind, ids = [], then }) => {
    li.textContent = t.next[kind](ids.length ? t.refs(ids) : '', ids, then?.length ? t.refs(then) : '');
  });

  $('saveFailed').hidden = !state.saveFailed;
  $('saveFailed').textContent = state.saveFailed ? t.saveFailed : '';
  const { totals: sum, pm } = state;
  // Before the records have been read, an amount would be too small.
  swap($('totals'), [state.ready, sum, pm, state.pmReading, state.records, state.countingMain], () => {
    if (!state.ready) return [el('p', 'muted', t.sum.loading)];
    return sum || pm
      ? [split(sum, pm, state.pmReading), state.countingMain ? null : el('p', 'note muted', t.pmOff)]
      : [el('p', 'muted', noRecords())];
  });

  $('decisionsBox').hidden = !state.decisions.length;
  drawRecords($('decisions'), state.decisions.slice(0, DECISIONS_SHOWN), true);
  drawRecords($('decisionsRest'), state.decisions.slice(DECISIONS_SHOWN), true);
  $('decisionsMore').hidden = state.decisions.length <= DECISIONS_SHOWN;
  $('decisionsMore').firstElementChild.textContent = t.showMore(state.decisions.length - DECISIONS_SHOWN);

  const first = seenActivity === null;
  seenActivity ??= new Set();
  const recent = (list, items) => keyed(list, items, (a) => `${a.kind}-${a.n}`, () => el('li'), (li, a) => {
    const [name, cls] = KIND[a.kind];
    const link = el('a', 'plain', a.title);
    if (/^https:\/\//.test(a.url)) link.href = a.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.title = a.title;
    const held = li.contains(document.activeElement);
    li.replaceChildren(
      el('span', 'row-head', mark(name, `${t.kind[a.kind]} #${a.n}${a.pr ? ` / PR #${a.pr}` : ''}`, cls), time(Date.parse(a.at))),
      link);
    if (held) link.focus({ preventScroll: true });
    const k = `${a.kind}-${a.n}`;
    if (!first && !seenActivity.has(k)) li.classList.add('enter');
    seenActivity.add(k);
  });
  recent($('activity'), state.activity.slice(0, RECENT_SHOWN));
  recent($('activityRest'), state.activity.slice(RECENT_SHOWN));
  $('activityMore').hidden = state.activity.length <= RECENT_SHOWN;
  $('activityMore').firstElementChild.textContent = t.showMore(state.activity.length - RECENT_SHOWN);
  $('noActivity').textContent = emptyText(state.loaded, t.noActivity);
  $('noActivity').hidden = state.activity.length > 0;
}
