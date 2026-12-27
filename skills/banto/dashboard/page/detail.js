// The detail pane, the exchanges and the history.
import { el, mark, keyed, external, icon, $, swap, statusMark, ciMark, REPO, HISTORY_FIRST } from './base.js';
import { stamp, fullTime, bigFact, duration, costText, workParts, bars, tokens, costNote, time, stepTime } from './format.js';
import { t } from './language.js';
import { noRecords } from './lists.js';
import { state } from './main.js';
import { openQuestion, openReview, drafts, replyNode, mount } from './reply.js';

let selected = null;

let opener = null;

// One line of an exchange. Who spoke is told by name and icon, not by color alone.
// Comment text goes in as text, never as HTML.
export function said(who, kind, text) {
  return text && el('p', `line from-${who}`, mark(who, t.said[kind], ''), ' ', text);
}
const TALK = { asked: ['owner', 's-owner'], answered: ['running', 's-working'], replied: ['done', 's-done'] };
// A short summary of each exchange; the whole of it is read on GitHub.
export function drawRecords(list, records, withIssue) {
  keyed(list, records, (r) => `${r.n}-${r.id}`, () => el('li'), (li, r) => {
    const [name, cls] = TALK[r.state];
    li.dataset.state = r.state;
    const open = withIssue && el('button', 'link', el('span', 'name', `#${r.n} ${r.title}`));
    if (open) {
      open.type = 'button';
      open.dataset.key = `issue-${r.n}`;
      open.addEventListener('click', () => select(r.n));
    }
    const link = external(r.url, stamp(el('span', 'num'), Date.parse(r.at)));
    link.dataset.key = `talk-${r.id}`;
    link.title = t.onGitHub;
    link.setAttribute('aria-label', `${t.onGitHub}: #${r.n}, ${fullTime.format(Date.parse(r.at))}`);
    const label = !r.question && r.state === 'answered' ? t.talk.unread : t.talk[r.state];
    const held = li.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    li.replaceChildren(...[
      el('span', 'row-head', mark(name, label, cls), link),
      open || null,
      said('banto', 'question', r.question),
      said('owner', r.question ? 'answer' : 'comment', r.answer),
      said('banto', 'reply', r.decision),
      withIssue ? null : said('banto', 'next', r.next),
    ].filter(Boolean));
    if (held) li.querySelector(`[data-key="${CSS.escape(held)}"]`)?.focus({ preventScroll: true });
  });
}

// A related issue on one line: its state as an icon (named for screen readers), number, and title.
function relation(issue, n) {
  const b = el('button', 'rel');
  b.type = 'button';
  b.dataset.key = `issue-${n}`;
  if (issue) {
    const state = el('span', `mark s-${issue.status}`, icon(issue.status), el('span', 'sr', t.status[issue.status]));
    b.title = `#${n} ${issue.title}`;
    b.append(state, el('strong', 'num', `#${n}`), el('span', 'title', issue.title));
    b.addEventListener('click', () => select(n));
  } else b.append(el('strong', 'num', `#${n}`));
  return b;
}

// The whole stack an issue is in, from the bottom.
function stackOf(issue) {
  if (!issue.stack) return [];
  const pile = [issue.n];
  const find = (match) => state.issues.find((x) => x.stack && match(x) && !pile.includes(x.n))?.n;
  for (let n; (n = find((x) => state.issues.some((y) => y.n === pile[0] && y.stack.on === x.n)));) pile.unshift(n);
  for (let n; (n = find((x) => x.stack.on === pile.at(-1)));) pile.push(n);
  return pile;
}

export function renderDetail() {
  const i = state?.issues.find((x) => x.n === selected);
  const pane = $('detail');
  pane.hidden = !i;
  if (!i) {
    pane.shown = undefined;
    return;
  }
  // Another issue starts from the top with everything folded; updates leave what the reader opened.
  if (pane.shown !== i.n) {
    pane.shown = i.n;
    for (const d of pane.querySelectorAll('details')) d.open = false;
    pane.scrollTop = 0;
  }
  const byId = new Map(state.issues.map((x) => [x.n, x]));

  swap($('detailStatus'), [i.status, i.n], () => [statusMark(i.status), ` #${i.n}`]);
  const link = $('detailLink');
  swap(link, i.url, () => {
    if (/^https:\/\//.test(i.url)) link.href = i.url;
    else link.removeAttribute('href');
    link.title = t.openIssue(i.n);
    link.setAttribute('aria-label', t.openIssue(i.n));
    return [icon('external')];
  });
  $('detailTitle').textContent = i.title;
  $('detailLabels').textContent = t.join(i.labels);
  $('detailLabels').hidden = !i.labels.length;

  const { done, total } = i.checks;
  swap($('facts'), [i.checks, i.usage && [i.usage.activeMs, i.usage.cost, i.usage.unpriced], state.records], () => {
    const meter = el('span', 'meter', el('span'));
    meter.firstChild.style.width = `${total ? (done / total) * 100 : 0}%`;
    meter.setAttribute('aria-hidden', 'true');
    return [
      bigFact(t.criteriaTitle, total ? `${done}/${total}` : t.none, total ? meter : null),
      bigFact(t.timeSpent, i.usage ? duration(i.usage.activeMs) : noRecords()),
      bigFact(t.costRow, i.usage?.models.length ? costText(i.usage.cost, false) : noRecords(),
        i.usage?.unpriced && i.usage.cost !== null ? el('span', 'note muted', t.partly) : null),
    ];
  });

  const working = i.agents.filter((a) => a.active || a.stalled || a.limited);
  $('current').hidden = !working.length && !i.pr;
  swap($('currentBody'), [working, i.pr], () => {
    const pr = i.pr && external(i.pr.url, `PR #${i.pr.n} ${i.pr.title}`);
    if (pr) pr.dataset.key = 'pr';
    return [
      ...working.map((a) => el('div', a.stalled || a.limited || a.stuck ? 'work stalled' : 'work',
        ...workParts(a, a.limited ? mark('alert', t.limit.waiting, 's-owner') : a.stuck ? mark('alert', t.why[a.stuck.why], 's-owner') : a.stalled ? mark('alert', t.quiet, 's-owner') : statusMark('working')))),
      pr ? el('p', '', ciMark(i.pr.ci), i.pr.draft ? ` ${t.draft}` : null, el('br'), pr) : null,
    ];
  });

  $('criteria').hidden = !i.criteria.length;
  swap($('criteriaList'), i.criteria, () => i.criteria.map((c) => {
    const key = c.done ? 'done' : 'open';
    return el('li', key, icon(c.done ? 'done' : 'unchecked'), el('span', '', el('span', 'sr', `${t.criterion[key]}: `), c.text));
  }));
  $('criteriaNote').hidden = total <= i.criteria.length;
  $('criteriaNote').textContent = t.moreCriteria(total - i.criteria.length);

  const closed = i.status === 'done' || i.status === 'dropped';
  // The open question is shown whole where it is answered, not here as well.
  const talk = state.decisions.filter((r) => r.n === i.n && (closed || r !== openQuestion(i.n)));
  $('talk').hidden = !talk.length;
  drawRecords($('talkList'), talk, false);

  $('replyTitle').textContent = openQuestion(i.n) ? t.askTitle : openReview(i.n) ? t.replyTitle : t.tellTitle;
  $('replyBox').hidden = closed && !drafts.get(i.n)?.text && !drafts.get(i.n)?.note;
  const reply = replyNode('detail', i.n);
  mount($('replySlot'), reply);
  reply.draw();

  const settled = i.blockedBy.filter((n) => byId.get(n)?.status === 'done');
  const next = state.issues.filter((x) => x.blockedBy.includes(i.n) && x.status !== 'done' && x.status !== 'dropped').map((x) => x.n);
  const named = (list) => list.map((n) => [n, byId.get(n)?.title, byId.get(n)?.status]);
  const pile = stackOf(i);
  $('relations').hidden = !(i.waitingOn.length || i.unlisted || next.length || settled.length || pile.length);
  swap($('relationsBody'), [named(pile), named(i.waitingOn), i.unlisted, named(next)], () => [
    pile.length ? el('h3', '', t.stackRow) : null,
    ...pile.map((n) => relation(byId.get(n), n)),
    i.waitingOn.length || i.unlisted ? el('h3', '', t.waitingRow) : null,
    ...i.waitingOn.map((n) => relation(byId.get(n), n)),
    i.unlisted ? el('p', 'note', t.moreIssues(i.unlisted)) : null,
    next.length ? el('h3', '', t.blocksRow) : null,
    ...next.map((n) => relation(byId.get(n), n)),
  ]);
  $('settled').hidden = !settled.length;
  $('settled').firstElementChild.textContent = t.settledCount(settled.length);
  swap($('settledBody'), named(settled), () => settled.map((n) => relation(byId.get(n), n)));

  const models = i.usage?.models ?? [];
  $('usage').hidden = false;
  swap($('usageBody'), [models, state.records], () => [models.length ? bars(models) : el('p', 'muted', noRecords())]);
  $('usageMore').hidden = !models.length;
  swap($('usageDetail'), [models, state.pricesChecked], () => (models.length
    ? [tokens(models), el('p', 'note muted', t.timeNote), costNote()] : []));

  $('tree').hidden = !i.worktree;
  swap($('treeBody'), i.worktree, () => (i.worktree ? [
    el('p', 'note', i.worktree.branch),
    el('p', 'note muted', i.worktree.path),
    el('p', 'note', `${t.lastCommit}${i.worktree.subject} (`, time(Date.parse(i.worktree.at)), ')'),
    el('p', 'note', t.dirty(i.worktree.dirty)),
  ] : []));
  loadHistory(i);
}

let historyFor = '';
let historyIssue = null;
let mcpOnly = false;
async function loadHistory(i) {
  const another = historyIssue?.n !== i.n;
  historyIssue = i;
  if (another) mcpOnly = false;
  // An agent going quiet changes what its unfinished step says.
  const want = `${i.n} ${mcpOnly} ${i.agents.map((a) => `${a.lastAt}:${a.active}`).join()}`;
  if (historyFor === want) return;
  if (another) {
    showFilter(0);
    blankHistory(i.agents.length ? t.historyLoading : noRecords());
  }
  historyFor = want;
  try {
    const res = await fetch(`/history?repo=${REPO}&n=${i.n}${mcpOnly ? '&kind=mcp' : ''}`);
    if (!res.ok) throw new Error();
    const { total, entries, saved, mcp } = await res.json();
    if (historyFor !== want) return;
    // With no MCP call left there is no button to turn the filter off with.
    if (mcpOnly && !mcp) {
      mcpOnly = false;
      return loadHistory(i);
    }
    showFilter(mcp);
    showHistory(total, entries, saved);
  } catch {
    if (historyFor === want) {
      historyFor = '';
      $('historyNote').hidden = false;
      $('historyNote').textContent = t.historyFailed;
    }
  }
}
function showFilter(mcp) {
  const button = $('historyMcp');
  button.hidden = !mcp;
  button.textContent = t.historyMcpOnly(mcp);
  button.setAttribute('aria-pressed', mcpOnly);
}
$('historyMcp').addEventListener('click', () => {
  mcpOnly = !mcpOnly;
  $('historyMcp').setAttribute('aria-pressed', mcpOnly);
  // What is listed belongs to the other choice.
  blankHistory(t.historyLoading);
  loadHistory(historyIssue);
});
function blankHistory(note) {
  showHistory(0, []);
  $('historyNote').hidden = false;
  $('historyNote').textContent = note;
}
// Newest first: the latest few, and the rest behind "show all".
function showHistory(total, entries, saved) {
  $('historyNote').textContent = !total ? (saved ? t.historyNotKept : noRecords()) : total > entries.length ? t.historyLatest(entries.length, total) : '';
  $('historyNote').hidden = !$('historyNote').textContent;
  // Keys count from the oldest, so that entries keep theirs as new ones arrive.
  const seen = new Map();
  const items = [...entries].reverse().map((e) => {
    const k = `${e.at} ${e.text}`;
    seen.set(k, (seen.get(k) ?? 0) + 1);
    return { ...e, ...stepTime(e), key: `${k} ${seen.get(k)}` };
  }).reverse();
  const draw = (list, part) => keyed(list, part, (e) => e.key, () => el('li'), (li, e) => {
    const kind = Object.hasOwn(t.historyKind, e.kind) ? e.kind : 'other';
    const label = el('span', 'num', e.label);
    const when = el('span', 'when', e.stamp ? stamp(label, e.stamp, e.from) : label, el('span', 'sr', ` (${e.exact})`));
    when.title = e.exact;
    const mine = icon(kind);
    li.replaceChildren(mine, el('span', '', el('span', 'sr', `${t.historyKind[kind]}: `), e.text,
      ...(e.failed ? [' ', el('strong', 's-fail', t.stepFailed)] : [])), when);
    li.title = `${t.historyKind[kind]}${e.model ? ` / ${e.model}` : ''}`;
  });
  draw($('history'), items.slice(0, HISTORY_FIRST));
  draw($('historyRest'), items.slice(HISTORY_FIRST));
  $('historyMore').hidden = items.length <= HISTORY_FIRST;
  $('historyMore').firstElementChild.textContent = t.showAll(items.length);
}

export function markSelection() {
  for (const b of document.querySelectorAll('button.card, .chip, .item')) {
    if (!b.dataset.n) continue;
    const on = Number(b.dataset.n) === selected;
    b.setAttribute('aria-pressed', on);
    if (b.classList.contains('card')) b.closest('.node')?.classList.toggle('selected', on);
    else b.classList.toggle('selected', on);
  }
  for (const path of $('edges').children) path.classList.toggle('hot', path.ends.includes(selected));
}

export function select(n, from) {
  if (from) opener = from;
  selected = n;
  renderDetail();
  markSelection();
  $('close').focus({ preventScroll: true });
}
export function closeDetail() {
  if (selected === null) return;
  selected = null;
  renderDetail();
  markSelection();
  if (opener?.isConnected) opener.focus({ preventScroll: true });
}
