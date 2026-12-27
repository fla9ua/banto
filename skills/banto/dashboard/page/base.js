// Fixed values and small DOM helpers.
import { ICONS } from './icons.js';
import { t } from './language.js';
import { MESSAGES } from './messages.js';

export const STATUSES = Object.keys(MESSAGES.en.status);
const CI = { running: ['running', 's-working'], success: ['done', 's-ready'], failure: ['fail', 's-fail'], none: ['dropped', 's-waiting'] };
export const KIND = { merged: ['merged', 's-review'], done: ['done', 's-done'], opened: ['review', 's-working'] };
export const RECENT_SHOWN = 6;
export const DECISIONS_SHOWN = 5;
export const DECIDED_SHOWN = 3;
export const DECIDED_FOR = 86_400_000;
export const HISTORY_FIRST = 8;
export const W = 186;
export const GAP = 26;
export const GROUP = 0; // number of the card that stands for collapsed done issues (issues start at 1)
export const REPO = /^\d+$/.exec(new URLSearchParams(location.search).get('repo') ?? '')?.[0] ?? '0';
const SVG = 'http://www.w3.org/2000/svg';
export const $ = (id) => document.getElementById(id);

export function el(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children.filter((c) => c !== null && c !== undefined));
  return node;
}
export function svg(tag, attrs = {}) {
  const node = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}
export function icon(name) {
  const node = svg('svg', { viewBox: '0 0 24 24', class: 'icon', 'aria-hidden': 'true' });
  for (const [tag, attrs] of ICONS[name]) node.append(svg(tag, attrs));
  return node;
}
export const mark = (name, text, cls) => el('span', `mark ${cls}`, icon(name), text);
export const statusMark = (s) => mark(s, t.status[s], `status s-${s}`);
// A button moved into the menu cannot take focus while the menu is closed: the menu's button does.
export const focusBack = (id) => $($(id).closest('#menu') ? 'moreOpen' : id).focus({ preventScroll: true });
export const ciMark = (ci) => mark(CI[ci][0], t.ci[ci], CI[ci][1]);
export const refs = (ids) => t.join(ids.map((n) => `#${n}`));

// Replaces a box's content only when what it shows changed, and puts focus back where it was.
export function swap(box, sig, build) {
  const next = JSON.stringify(sig);
  if (box.sig === next) return;
  box.sig = next;
  const key = box.contains(document.activeElement) ? document.activeElement.dataset.key : undefined;
  box.replaceChildren(...build().filter(Boolean));
  if (key !== undefined) box.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
}
export function external(url, text) {
  const a = el('a', '', text, ' ', icon('external'));
  if (/^https:\/\//.test(url)) a.href = url;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  return a;
}

// ---------- Redraw only what changed ----------

// Rebuild only elements whose content (sig) changed, and move only what must move.
export function keyed(parent, items, key, create, update) {
  const old = parent.keyed ??= new Map();
  const next = new Map();
  items.forEach((item, i) => {
    const k = key(item);
    const isNew = !old.has(k);
    const node = old.get(k) ?? create(item);
    old.set(k, node); // known even if drawing stops below, so that the next time does not add it twice
    const sig = JSON.stringify(item);
    if (node.sig !== sig) {
      update(node, item, isNew);
      node.sig = sig;
    }
    if (parent.children[i] !== node) parent.insertBefore(node, parent.children[i] ?? null);
    next.set(k, node);
  });
  for (const [k, node] of old) if (!next.has(k)) node.remove();
  parent.keyed = next;
}
export function fill(box, ...children) {
  const had = box.contains(document.activeElement);
  box.replaceChildren(...children.filter(Boolean));
  if (had) box.focus({ preventScroll: true });
}
export function flash(node) {
  node.classList.remove('changed');
  node.getBoundingClientRect();
  node.classList.add('changed');
  clearTimeout(node.flashTimer);
  node.flashTimer = setTimeout(() => node.classList.remove('changed'), 1900);
}
