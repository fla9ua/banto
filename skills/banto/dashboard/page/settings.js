// The key for writing, and the settings dialog.
import { REPO, $, el, icon, swap } from './base.js';
import { t, LANG } from './language.js';
import { state, render } from './main.js';
import { PRODUCT } from './product.js';
import { setUnlocked } from './reply.js';

// This page's key for writing (see access.mjs). The browser keeps it so that a script can sign with it but not
// read it, and only for this address and port. Without it the page is view only.
const keyStore = (mode, act) => new Promise((ok, fail) => {
  const opening = indexedDB.open(PRODUCT, 1);
  opening.onupgradeneeded = () => opening.result.createObjectStore('keys');
  opening.onerror = () => fail(opening.error);
  opening.onsuccess = () => {
    const change = opening.result.transaction('keys', mode);
    const asked = act(change.objectStore('keys'));
    change.oncomplete = () => { opening.result.close(); ok(asked.result); };
    change.onabort = () => { opening.result.close(); fail(change.error); };
  };
});
export let pageKey = keyStore('readonly', (keys) => keys.get('page')).catch(() => null);

export async function send(path, body = '') {
  const key = await pageKey;
  const headers = body ? { 'Content-Type': 'application/json' } : {};
  const method = body ? 'POST' : 'GET';
  if (key) {
    const { run } = await (await fetch('/whoami')).json();
    const hex = (bytes) => Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
    const number = hex(crypto.getRandomValues(new Uint8Array(16)));
    const signed = new TextEncoder().encode([run, number, method, path, body].join('\n'));
    headers['X-Banto-Proof'] = `${number}.${hex(await crypto.subtle.sign('HMAC', key, signed))}`;
  }
  const res = await fetch(path, { method, headers, ...(body && { body }) });
  return { ok: res.ok, data: await res.json() };
}

// The printed link ends in #settings&key=(ticket). It leaves the address at once; then the ticket is traded for the key.
async function useLink() {
  const [name, ticket] = location.hash.slice(1).split('&key=');
  if (name !== 'settings') return;
  history.replaceState(null, '', location.pathname + location.search);
  if (ticket) {
    const old = pageKey;
    pageKey = (async () => {
      try {
        const res = await fetch('/unlock', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ticket }) });
        if (!res.ok) return old;
        const text = atob((await res.json()).key.replaceAll('-', '+').replaceAll('_', '/'));
        const key = await crypto.subtle.importKey('raw', Uint8Array.from(text, (c) => c.charCodeAt(0)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
        // Where nothing can be kept, the key lasts as long as the page.
        await keyStore('readwrite', (keys) => keys.put(key, 'page')).catch(() => {});
        return key;
      } catch {
        return old;
      }
    })();
  }
  openSettings();
}

let setup = null; // what the server last said about the settings
let setupStamp;
let sending = 0; // changes on their way
let saves = Promise.resolve(); // one after another
let typing = null; // a number field with an entry that is not saved yet
let pressed = false; // a redraw now would take the control away from under the pointer
export const setupPath = `/settings?repo=${REPO}`;
const settingsScope = () => ($('scopeRepo').checked ? 'repo' : 'all');

function openSettings() {
  if (!$('settings').open) $('settings').showModal();
  $('settingsStatus').textContent = setup ? '' : t.setup.loading;
  loadSettings(true);
}
async function loadSettings(clear) {
  try {
    const { ok, data } = await send(setupPath);
    if (!ok) throw new Error();
    if (sending) return; // the answer to the change is newer
    setup = data;
    setUnlocked(data.unlocked);
    if (clear) $('settingsStatus').textContent = '';
    drawSettings();
    if (state) render();
  } catch {
    $('settingsStatus').textContent = t.setup.failed.offline;
  }
}
function saveSetting(item, value) {
  const scope = settingsScope();
  sending++;
  saves = saves.then(() => post(item, value, scope));
}
async function post(item, value, scope) {
  let text;
  try {
    const { ok, data } = await send(setupPath, JSON.stringify({ key: item.key, value, scope }));
    if (ok) {
      setup = data;
      const waiting = data.items.find((i) => i.key === item.key)[scope].waiting;
      text = t.setup[waiting ? 'savedWaiting' : 'saved'](item.words[LANG].name, t.setup.when[item.from]);
    } else text = t.setup.problem[data.error] ?? t.setup.failed[data.error] ?? t.setup.failed.other;
  } catch {
    text = t.setup.failed.offline;
  }
  sending--;
  $('settingsList').sig = null; // a refused choice goes back to what is set
  drawSettings();
  $('settingsStatus').textContent = text;
}
// A whole number typed freely. It is saved on Enter or on leaving the field, not at every key or arrow step.
function numberField(item, saved, disabled) {
  const input = el('input');
  input.type = 'number';
  input.min = item.min;
  input.step = 1;
  input.inputMode = 'numeric';
  input.value = saved;
  input.disabled = disabled;
  input.dataset.key = `${item.key}-number`;
  input.setAttribute('aria-labelledby', `setting-${item.key}`);
  input.setAttribute('aria-describedby', `setting-${item.key}-about`);
  const commit = () => {
    if (typing !== input) return;
    typing = null;
    const value = /^\d+$/.test(input.value) ? Number(input.value) : NaN;
    if (!Number.isSafeInteger(value) || value < item.min) {
      input.value = saved;
      $('settingsStatus').textContent = t.setup.failed.number;
    } else if (value !== saved) return saveSetting(item, value);
    drawSettings(); // what came in while typing
  };
  let stepping = false;
  input.addEventListener('input', () => { typing = input; });
  input.addEventListener('keydown', (e) => {
    stepping = e.key === 'ArrowUp' || e.key === 'ArrowDown';
    if (e.key === 'Enter') commit();
  });
  input.addEventListener('keyup', () => { stepping = false; });
  input.addEventListener('change', () => { if (!stepping) commit(); });
  input.addEventListener('blur', commit);
  return el('span', 'field', input, t.setup.unit);
}
function settingRow(item, scope, writable) {
  const { name, about } = item.words[LANG];
  const { value, waiting } = item[scope];
  const fixed = item.effective.from === 'launch';
  const id = `setting-${item.key}`;
  // For all repositories a setting is on, off or a number; one repository can also follow the others.
  const number = item.min !== null;
  const toggle = scope === 'all' && !number;
  const choice = toggle ? el('button', 'switch', t.setup.value(value)) : number && scope === 'all' ? null : el('select');
  if (toggle) {
    choice.type = 'button';
    choice.setAttribute('role', 'switch');
    choice.setAttribute('aria-checked', value);
    choice.addEventListener('click', () => saveSetting(item, !value));
  } else if (choice) {
    // Its own number starts from the one that is followed now.
    const values = number ? [['own', t.setup.own, value ?? item.all.value]] : [true, false].map((v) => [v, t.setup.value(v), v]);
    values.unshift([null, t.setup.same(t.setup.value(item.all.value)), null]);
    choice.append(...values.map(([v, text]) => {
      const option = el('option', '', text);
      option.value = String(v);
      return option;
    }));
    choice.value = String(number && value !== null ? 'own' : value);
    choice.addEventListener('change', () => saveSetting(item, values[choice.selectedIndex][2]));
  }
  const disabled = !writable || fixed;
  if (choice) {
    choice.disabled = disabled;
    choice.dataset.key = item.key;
    choice.setAttribute('aria-labelledby', id);
    choice.setAttribute('aria-describedby', `${id}-about`);
  }
  const field = number && (scope === 'all' || value !== null) ? numberField(item, value, disabled) : null;
  const control = number ? el('div', 'number', ...[choice, field].filter(Boolean)) : choice;
  const title = el('strong', '', name);
  title.id = id;
  // What is shown is what counts, unless a line says otherwise.
  const now = item.effective.value;
  const other = (key) => setup.items.find((i) => i.key === key);
  const by = item.atOnce?.by && other(item.atOnce.by);
  const notes = [
    fixed ? t.setup.launch(t.setup.value(now)) : now !== (value ?? item.all.value) ? t.setup.differs(t.setup.value(now)) : null,
    item.idle ? t.setup.idle(other(item.needs).words[LANG].name) : null,
    by ? t.setup.lowered(t.setup.value(item.atOnce.value), by.words[LANG].name, t.setup.value(by.effective.value)) : null,
    number && !by && (value ?? item.all.value) > 4 ? t.setup.many : null,
  ].filter(Boolean);
  const text = el('div', '', el('p', 'muted', about), ...notes.map((line) => el('p', 'note s-owner', line)));
  text.id = `${id}-about`;
  const row = el('li', 'setting', el('div', '', title, text), control);
  if (waiting) {
    const keep = el('button', 'btn', t.setup.keep);
    keep.type = 'button';
    keep.disabled = !writable;
    keep.dataset.key = `${item.key}-keep`;
    // Choosing what is set now drops the change that waits.
    keep.addEventListener('click', () => saveSetting(item, value));
    row.append(el('div', 'waiting', el('p', 's-owner', icon('waiting'), t.setup.waiting), keep));
  }
  return row;
}
function drawSettings() {
  if (!setup) return;
  const { repo, problem, usable, unlocked, items, rules } = setup;
  $('scopeRepo').disabled = !repo;
  if (!repo) $('scopeAll').checked = true;
  $('scopeRepoName').textContent = repo ? t.setup.only(repo) : t.setup.noRepo;
  const note = problem ? t.setup.problem[problem] : !usable ? t.setup.noKey : unlocked ? '' : t.setup.locked;
  $('settingsNote').hidden = !note;
  $('settingsNote').textContent = note;
  const scope = settingsScope();
  const writable = unlocked && !problem;
  // Not while an entry is being typed or a control is being pressed: that draws it afterwards.
  if (!pressed && !(typing && typing === document.activeElement)) swap($('settingsList'), [items, scope, writable], () => [...new Set(items.map((i) => i.group))].flatMap((group) => [
    el('h3', '', t.setup.groups[group]),
    el('ul', '', ...items.filter((i) => i.group === group).map((i) => settingRow(i, scope, writable))),
  ]));
  swap($('settingsRules'), [rules], () => rulesBlock(rules));
}
// The user's own rules, to be read only. The files' text is shown as text, never as markup.
function rulesBlock(rules) {
  const own = t.setup.rules;
  return [
    el('h3', '', own.title),
    el('p', 'muted', rules.length ? own.about : own.none),
    ...rules.flatMap(({ from, status, text }) => [
      el('h4', '', own.from[from]),
      status === 'on' ? el('pre', '', text) : el('p', 'note s-owner', own.status[status]),
    ]),
  ];
}
export function setUpSettings() {
  $('settingsOpen').replaceChildren(icon('settings'), t.settings);
  $('settingsClose').prepend(icon('close'));
  $('settingsOpen').addEventListener('click', openSettings);
  $('settingsClose').addEventListener('click', () => $('settings').close());
  $('settingsList').addEventListener('pointerdown', () => { pressed = true; });
  for (const end of ['pointerup', 'pointercancel']) {
    window.addEventListener(end, () => {
      if (!pressed) return;
      pressed = false;
      setTimeout(drawSettings); // after the click
    });
  }
  $('settings').addEventListener('close', () => $('settingsOpen').focus({ preventScroll: true }));
  for (const id of ['scopeAll', 'scopeRepo']) $(id).addEventListener('change', () => { $('settingsStatus').textContent = ''; drawSettings(); });
  window.addEventListener('hashchange', useLink);
  useLink();
}
// Changed by Claude or another dashboard, or the repository has just become known.
export function followSettings() {
  const now = JSON.stringify([state.settings, state.github?.name]);
  if (now !== setupStamp && $('settings').open && !sending) loadSettings(false);
  setupStamp = now;
}
