// Usage limits: the notice that one was reached, and when work can resume.
import { $, el, icon, swap } from './base.js';
import { dateTime, shortTime } from './format.js';
import { t } from './language.js';
import { state } from './main.js';

const nameOf = (type) => t.limit.name[type] ?? t.limit.name[/opus|sonnet/.exec(type ?? '')?.[0] ?? 'other'];
// A weekly limit's time always has its date.
export const hitText = ({ type, resetsAt }) => t.limit.hit(nameOf(type),
  resetsAt ? (type?.startsWith('seven_day') ? dateTime : shortTime)(resetsAt) : null);

export function renderQuota() {
  const { limits } = state;
  $('limit').hidden = !limits.length;
  // shortTime leaves out today's date, so a change of day draws again.
  const today = new Date().toDateString();
  swap($('limit'), [limits, today], () => (limits.length ? [icon('alert'), el('span', '', ...limits.map((h) => {
    const who = h.issues.length || h.pm ? t.limit.who(h.issues.length ? t.refs(h.issues) : '', h.pm) : '';
    return el('div', '', [hitText(h), who].filter(Boolean).join(' '));
  }))] : []));
}
