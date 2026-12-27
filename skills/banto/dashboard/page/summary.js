// The summary dialog.
import { el, svg, $, REPO, icon } from './base.js';
import { select } from './detail.js';
import { usd, compact, bars, tokens, costText, duration, split, costNote } from './format.js';
import { LOCALE, t } from './language.js';
import { state } from './main.js';
import { drawStory } from './story.js';

// The server counts only when asked, so the numbers are those of the moment the dialog opened.
let summaryTurn = 0;
let jumping = false;
let opener = null; // the button that gets the focus back
let shown = null;

const tile = (label, value, note, full) => {
  const strong = el('strong', /\d/.test(value) ? 'big num' : 'big words', value);
  if (full) strong.title = full;
  return el('div', '', el('dt', '', label), el('dd', '', strong, note ? el('span', 'note muted', note) : null));
};
const dayDate = (day) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d);
};
const fullDate = new Intl.DateTimeFormat(LOCALE, { dateStyle: 'medium' });

// Bars over every day or week; an empty one keeps its place. Each column names its values on hover.
function chart(name, buckets, kinds, text, label) {
  const most = Math.max(...buckets.map((b) => kinds.reduce((sum, k) => sum + b[k], 0)));
  // A few days do not stretch across the whole width.
  const step = 640 / Math.max(buckets.length, 12);
  const node = svg('svg', { viewBox: '0 0 640 72', preserveAspectRatio: 'none', class: 'chart', role: 'img' });
  node.setAttribute('aria-label', t.sum.chartLabel(name, text(most)));
  buckets.forEach((b, i) => {
    const column = svg('g');
    const title = svg('title');
    title.textContent = `${label(b)}: ${kinds.map((k) => (kinds.length > 1 ? `${t.who[k]} ${text(b[k])}` : text(b[k]))).join(', ')}`;
    column.append(title, svg('rect', { class: 'hit', x: i * step, y: 0, width: step, height: 72 }));
    let y = 72;
    for (const k of kinds) {
      if (!b[k]) continue;
      // Something small still shows.
      const height = Math.max(2, (b[k] / most) * 70);
      y -= height;
      column.append(svg('rect', { class: k, x: i * step + step * 0.12, y, width: step * 0.76, height }));
    }
    node.append(column);
  });
  const [from, to] = [label(buckets[0]), label(buckets.at(-1))];
  // The dates sit at the ends only when the bars reach the far end.
  const axis = buckets.length >= 12 ? [from, to] : [buckets.length > 1 ? `${from} - ${to}` : from];
  return [node, el('p', 'axis', ...axis.map((text) => el('span', '', text)))];
}
const chartHead = (name, most, extra) => el('p', 'row-head', el('strong', '', name, ...(extra ?? [])), el('span', 'muted num', t.sum.most(most)));

function table(cls, head, rows) {
  const cell = (tag, value, scope) => {
    const node = el(tag, tag === 'td' ? 'num' : '', value);
    if (scope) node.scope = scope;
    return node;
  };
  return el('table', cls,
    el('thead', '', el('tr', '', ...head.map((h) => cell('th', h, 'col')))),
    el('tbody', '', ...rows.map(([first, ...rest]) => el('tr', '', cell('th', first, 'row'), ...rest.map((v) => cell('td', v))))));
}

function daily({ unit, list }) {
  if (!list.length) return [];
  const label = (b) => (unit === 'week' ? t.sum.weekOf(fullDate.format(dayDate(b.start))) : fullDate.format(dayDate(b.start)));
  const count = (n) => n.toLocaleString(LOCALE);
  const withPm = list.some((b) => b.pm);
  const kinds = withPm ? ['agents', 'pm'] : ['agents'];
  const most = (f) => Math.max(...list.map(f));
  const legend = (k) => el('span', `legend ${k}`, el('span'), t.who[k]);
  return [
    el('h4', '', t.sum.byDay[unit]),
    chartHead(t.sum.doneChart, count(most((b) => b.done))),
    ...chart(t.sum.doneChart, list, ['done'], count, label),
    chartHead(t.sum.costChart, usd(most((b) => b.agents + b.pm)), withPm ? kinds.map(legend) : null),
    ...chart(t.sum.costChart, list, kinds, usd, label),
    el('details', '', el('summary', '', t.sum.table), table('values',
      [t.sum.date, t.sum.doneChart, ...kinds.map((k) => t.who[k])],
      list.map((b) => [label(b), count(b.done), ...kinds.map((k) => usd(b[k]))]))),
  ];
}

// Where the money goes, by kind of token: one bar, and the same as text. Rereading and writing the
// conversation usually make up most of it.
function byKind(kinds) {
  const whole = kinds.reduce((sum, k) => sum + k.cost, 0);
  const share = (k) => (whole ? `${Math.round((k.cost / whole) * 100)}%` : '-');
  const node = svg('svg', { viewBox: '0 0 100 10', preserveAspectRatio: 'none', class: 'kindbar', 'aria-hidden': 'true' });
  let x = 0;
  for (const k of kinds) {
    const width = whole ? (k.cost / whole) * 100 : 0;
    const rect = svg('rect', { class: k.kind, x, y: 0, width, height: 10 });
    const title = svg('title');
    title.textContent = `${t.sum.kind[k.kind]}: ${usd(k.cost)} (${share(k)})`;
    rect.append(title);
    node.append(rect);
    x += width;
  }
  return [
    el('h4', '', t.sum.kindTitle),
    node,
    table('values', [t.sum.tokenKind, t.sum.tokens, t.costRow, t.sum.share], kinds.map((k) => [
      el('span', '', el('span', `swatch ${k.kind}`), t.sum.kind[k.kind]),
      k.kind === 'search' ? '' : compact.format(k.tokens), usd(k.cost), share(k)])),
  ];
}

function breakdown(data) {
  const sides = ['agents', 'pm'].filter((who) => data[who]);
  if (!sides.length) return [];
  return [
    el('h4', '', t.sum.breakdownTitle),
    ...sides.flatMap((who) => [el('p', 'note muted', t.byModel[who]), bars(data[who].models), el('details', '', el('summary', '', t.sum.tokensByModel), tokens(data[who].models))]),
  ];
}

function topIssues(top) {
  if (!top.length) return [];
  return [el('h4', '', t.sum.topTitle), el('ol', 'top', ...top.map((i) => {
    const b = el('button', 'rel');
    b.type = 'button';
    b.title = `#${i.n} ${i.title}`;
    b.append(el('strong', 'num', `#${i.n}`), el('span', 'title', i.title), el('span', 'num', costText(i.cost, i.unpriced)));
    b.addEventListener('click', () => {
      jumping = true;
      $('summary').close();
      select(i.n, opener);
    });
    return el('li', '', b);
  }))];
}

function drawNumbers(data) {
  const w = t.sum;
  // Amounts from records that are only partly read would look right and be too small.
  if (data.reading) {
    return [
      el('dl', 'tiles main', ...[w.done, w.cost, w.tokens, w.time].map((label) => tile(label, w.counting))),
      el('p', data.failed ? 'note s-owner' : 'note muted', data.failed ? t.story.unread : w.stillReading),
    ];
  }
  const none = data.records ? t.unavailable : t.noRecords;
  const count = (n) => n.toLocaleString(LOCALE);
  const empty = !data.agents && !data.pm;
  const { perIssue } = data;
  return [
    el('dl', 'tiles main',
      tile(w.done, count(data.done)),
      tile(w.cost, empty ? none : costText(data.cost, false), data.unpriced && data.cost !== null ? t.partly : null),
      tile(w.tokens, empty ? none : compact.format(data.tokens), null, empty ? '' : count(data.tokens)),
      tile(w.time, data.agents ? duration(data.agents.activeMs) : none)),
    el('dl', 'tiles',
      tile(w.merged, count(data.merged)),
      tile(w.agents, count(data.agentCount)),
      tile(w.perCost, perIssue.costCount ? usd(perIssue.cost) : none, perIssue.costCount ? w.perNote(perIssue.costCount) : null),
      tile(w.perTime, perIssue.timeCount ? duration(perIssue.time) : none, perIssue.timeCount ? w.perNote(perIssue.timeCount) : null)),
    data.since ? el('p', 'note muted', `${w.since}: ${fullDate.format(data.since)}`) : null,
    empty ? el('p', 'muted', w.empty) : null,
    data.records ? el('p', 'note s-owner', t.records[data.records]) : null,
    data.counted ? null : el('p', 'note s-owner', w.uncounted),
    empty ? null : split(data.agents, data.pm, data.pmReading),
    empty ? null : costNote(data),
    data.countingMain ? null : el('p', 'note muted', t.pmOff),
    data.saving ? null : el('p', 'note muted', w.savingOff),
    ...(empty ? [] : byKind(data.kinds)),
    ...daily(data.days),
    data.days.short === null ? null : el('p', 'note muted', w.short(data.days.short, data.done)),
    ...topIssues(data.top),
    ...breakdown(data),
    ...(empty ? [] : [w.dayNote, t.totalsNote, ...(data.countingMain ? [t.pmNote] : [])].map((text) => el('p', 'note muted', text))),
  ];
}

// Asked again while the server is still reading for the first time.
const AGAIN_MS = 2000;

async function load(turn) {
  const current = () => turn === summaryTurn && $('summary').open;
  const put = (id, children) => $(id).replaceChildren(...children.filter(Boolean));
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? '';
    const res = await fetch(`/totals?repo=${REPO}&tz=${encodeURIComponent(zone)}`);
    if (!res.ok) throw new Error();
    const data = await res.json();
    if (!current()) return;
    const waiting = data.reading || !data.story;
    // Left alone while nothing has changed, so that it is not read out again.
    const sig = JSON.stringify(waiting ? [data.reading, !!data.story, data.failed] : data);
    if (sig !== shown) {
      shown = sig;
      put('story', drawStory(data));
      put('numbers', drawNumbers(data));
    }
    if (waiting) setTimeout(() => { if (current()) load(turn); }, AGAIN_MS);
  } catch {
    if (turn !== summaryTurn) return;
    put('story', []);
    put('numbers', [el('p', 'note s-owner', t.sum.failed)]);
  }
}

export function openSummary(from) {
  if (!state?.ready) return;
  opener = from;
  const turn = ++summaryTurn;
  jumping = false;
  shown = null;
  $('story').replaceChildren(el('p', 'muted', t.sum.loading));
  $('numbers').replaceChildren();
  $('summary').showModal();
  $('summary').scrollTop = 0;
  load(turn);
}

export function setUpSummary() {
  const dialog = $('summary');
  $('summaryOpen').append(icon('summary'), t.summary);
  $('summaryClose').prepend(icon('close'));
  $('summaryOpen').addEventListener('click', () => openSummary($('summaryOpen')));
  $('summaryClose').addEventListener('click', () => dialog.close());
  // A click outside closes it: one that both starts and ends on the backdrop, not a drag from inside.
  const outside = (e) => {
    const r = dialog.getBoundingClientRect();
    return e.target === dialog && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom);
  };
  let startedOutside = false;
  dialog.addEventListener('pointerdown', (e) => { startedOutside = outside(e); });
  dialog.addEventListener('click', (e) => { if (startedOutside && outside(e)) dialog.close(); });
  dialog.addEventListener('close', () => { if (!jumping) opener.focus({ preventScroll: true }); });
}
