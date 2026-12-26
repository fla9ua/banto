// Usage limits: the notice that one was reached, and what is left of them at the top of the screen.
import { $, el, icon, swap } from './base.js';
import { dateTime, shortTime } from './format.js';
import { t } from './language.js';
import { state } from './main.js';

const nameOf = (type) => t.limit.name[type] ?? t.limit.name[/opus|sonnet/.exec(type ?? '')?.[0] ?? 'other'];
// A weekly limit's time always has its date.
export const hitText = ({ type, resetsAt }) => t.limit.hit(nameOf(type),
  resetsAt ? (type?.startsWith('seven_day') ? dateTime : shortTime)(resetsAt) : null);

export function renderQuota() {
  const { limits, quota } = state;
  $('limit').hidden = !limits.length;
  // shortTime leaves out today's date, so a change of day draws again.
  const today = new Date().toDateString();
  swap($('limit'), [limits, today], () => (limits.length ? [icon('alert'), el('span', '', ...limits.map((h) => {
    const who = h.issues.length || h.pm ? t.limit.who(h.issues.length ? t.refs(h.issues) : '', h.pm) : '';
    return el('div', '', [hitText(h), who].filter(Boolean).join(' '));
  }))] : []));

  $('quota').hidden = !quota;
  swap($('quota'), [quota, today], () => {
    if (!quota) return [];
    if (quota.setup !== 'ok') return [el('span', 'muted', t.limit[quota.setup])];
    return [
      el('strong', '', t.limit.left),
      ...quota.windows.map((w) => el('span', w.low ? 'window low num' : 'window num', w.low ? icon('alert') : null, w.low ? ` ${t.limit.low} ` : null,
        t.limit.value(t.limit.window[w.kind], w.left, (w.kind === 'seven_day' ? dateTime : shortTime)(w.resetsAt)))),
      ...quota.reset.map((kind) => el('span', 'muted', t.limit.reset(t.limit.window[kind]))),
      ...quota.missing.map((kind) => el('span', 'muted', t.limit.missing(t.limit.window[kind]))),
      quota.windows.length ? el('span', 'muted num', t.limit.received(shortTime(Math.min(...quota.windows.map((w) => w.at))))) : null,
    ].filter(Boolean);
  });
}
