// Times, amounts, costs and one agent at work.
import { el, icon } from './base.js';
import { LOCALE, LANG, t } from './language.js';
import { noRecords } from './lists.js';
import { state } from './main.js';

const monthDay = new Intl.DateTimeFormat(LOCALE, { month: LANG === 'ja' ? 'numeric' : 'short', day: 'numeric' });
const hourMinute = new Intl.DateTimeFormat(LOCALE, { hour: 'numeric', minute: '2-digit' });
export const fullTime = new Intl.DateTimeFormat(LOCALE, { dateStyle: 'medium', timeStyle: 'medium' });
// Hours and minutes, with the date when it is not today.
export const shortTime = (at) => (new Date(at).toDateString() === new Date().toDateString() ? '' : `${monthDay.format(at)} `) + hourMinute.format(at);
// With the date even today, for a time that may be days away.
export const dateTime = (at) => `${monthDay.format(at)} ${hourMinute.format(at)}`;
// A time on screen keeps what it was made from, so that only a change of day rewrites it.
export const timeText = (node) => {
  const text = shortTime(Number(node.dataset.at));
  return 'from' in node.dataset ? t.stepFrom(text) : text;
};
export function stamp(node, at, from) {
  node.dataset.at = at;
  if (from) node.dataset.from = '';
  node.textContent = timeText(node);
  return node;
}
// The short time, with the exact one on hover and for screen readers.
export function time(at) {
  const exact = fullTime.format(at);
  const node = el('span', 'when', stamp(el('span', 'num'), at), el('span', 'sr', ` (${exact})`));
  node.title = exact;
  return node;
}
// What a history entry shows for its time, and the exact times behind it. It does not change as time passes.
export const stepTime = ({ at, end, running }) => {
  if (running) return { label: t.stepRunning, exact: t.stepStarted(fullTime.format(at)) };
  if (end) return { stamp: end, exact: t.stepFinished(fullTime.format(end), fullTime.format(at)) };
  return { stamp: at, from: true, exact: t.stepStarted(fullTime.format(at)) };
};
export function duration(ms) {
  const m = Math.floor(ms / 60000);
  return t.duration(Math.floor(m / 60), m % 60);
}
export const compact = new Intl.NumberFormat(LOCALE, { notation: 'compact', maximumSignificantDigits: 3 });
function amount(n) {
  const dd = el('dd', 'num', compact.format(n));
  dd.title = t.tokensTitle(n, n.toLocaleString(LOCALE));
  return dd;
}
// US dollars in both languages; no currency conversion.
export const usd = (value) => (value > 0 && value < 0.01 ? '<$0.01'
  : `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
export const costText = (cost, unpriced) => (cost === null ? t.unpriced : `${usd(cost)}${unpriced ? ` (${t.partly})` : ''}`);
export const costNote = (from = state) => el('p', 'note muted', (from.saving ? t.savedCostNote : t.costNote)(from.pricesChecked));
export const tokens = (models) => el('ul', 'tokens', ...models.map((m) => el('li', '',
  el('span', 'model', el('span', '', m.model), el('strong', 'num', costText(m.cost))),
  el('dl', '', el('dt', '', t.input), amount(m.input), el('dt', '', t.output), amount(m.output),
    el('dt', '', t.cacheRead), amount(m.cacheRead), el('dt', '', t.cacheWrite), amount(m.cacheWrite)))));
// Cost per model as bars whose length follows the amount.
export function bars(models) {
  const most = Math.max(0, ...models.map((m) => m.cost ?? 0));
  return el('ul', 'bars', ...models.map((m) => {
    const fillBar = el('span');
    fillBar.style.width = `${most ? ((m.cost ?? 0) / most) * 100 : 0}%`;
    const bar = el('span', 'bar', fillBar);
    bar.setAttribute('aria-hidden', 'true');
    return el('li', '', el('span', 'model', el('span', '', m.model), el('strong', 'num', costText(m.cost))), bar);
  }));
}
// Agents, the product manager, and both. Their times overlap, so there is no total time.
export function split(sum, pm, reading) {
  const known = [sum, pm].filter((u) => u && u.cost !== null);
  const all = sum || pm ? { cost: known.length ? known.reduce((total, u) => total + u.cost, 0) : null, unpriced: [sum, pm].some((u) => u?.unpriced) } : null;
  const row = (who, u, time, none) => {
    const head = el('th', '', t.who[who]);
    head.scope = 'row';
    return el('tr', who, head,
      el('td', 'num', u ? costText(u.cost, false) : none, u?.unpriced && u.cost !== null ? el('span', 'note muted', t.partly) : null),
      el('td', 'num', time && u ? duration(u.activeMs) : ''));
  };
  const columns = ['', t.costRow, t.timeSpent].map((label) => {
    const th = el(label ? 'th' : 'td', '', label);
    if (label) th.scope = 'col';
    return th;
  });
  return el('table', 'split', el('thead', '', el('tr', '', ...columns)), el('tbody', '',
    row('agents', sum, true, noRecords()),
    ...(state.countingMain ? [row('pm', pm, true, reading ? t.pmReading : noRecords()), row('all', all, false, noRecords())] : [])));
}
export const bigFact = (label, value, extra) => el('div', '', el('dt', '', label),
  el('dd', '', el('strong', /\d/.test(value) ? 'big num' : 'big words', value), extra));
// One agent at work, for the right column (with the issue) and the detail pane (without).
// Why an agent may be stuck, in a sentence.
export const stuckText = ({ why, since, count, ratio }) => t.whyNote[why](since ? shortTime(since) : count ?? ratio);
export function workParts(a, head, title) {
  return [
    el('span', 'row-head', head, time(a.lastAt)),
    title ? el('span', 'name', title) : null,
    a.activity ? el('span', 'doing', a.activity) : null,
    el('span', 'muted who', a.model ?? t.unknownModel),
    a.context ? el('span', 'muted who num', t.context(compact.format(a.context.tokens))) : null,
    a.context?.large ? el('span', 'who s-owner', icon('alert'), t.contextLarge) : null,
    a.stuck ? el('span', 'who s-owner', stuckText(a.stuck)) : null,
  ].filter(Boolean);
}
