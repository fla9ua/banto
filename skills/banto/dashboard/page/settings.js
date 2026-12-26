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
let sending = false;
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
async function saveSetting(item, value) {
  const scope = settingsScope();
  sending = true;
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
  sending = false;
  $('settingsList').sig = null; // a refused choice goes back to what is set
  drawSettings();
  $('settingsStatus').textContent = text;
}
function settingRow(item, scope, writable) {
  const { name, about } = item.words[LANG];
  const { value, waiting } = item[scope];
  const fixed = item.effective.from === 'launch';
  const id = `setting-${item.key}`;
  // For all repositories it is on or off; one repository can also follow the others.
  const choice = scope === 'all' ? el('button', 'switch', t.setup.value(value)) : el('select');
  if (scope === 'all') {
    choice.type = 'button';
    choice.setAttribute('role', 'switch');
    choice.setAttribute('aria-checked', value);
    choice.addEventListener('click', () => { if (!sending) saveSetting(item, !value); });
  } else {
    choice.append(...[[null, t.setup.same(item.all.value)], [true, t.setup.value(true)], [false, t.setup.value(false)]].map(([v, text]) => {
      const option = el('option', '', text);
      option.value = String(v);
      return option;
    }));
    choice.value = String(value);
    choice.addEventListener('change', () => saveSetting(item, { true: true, false: false, null: null }[choice.value]));
  }
  choice.disabled = !writable || fixed;
  choice.dataset.key = item.key;
  choice.setAttribute('aria-labelledby', id);
  choice.setAttribute('aria-describedby', `${id}-about`);
  const title = el('strong', '', name);
  title.id = id;
  // What is shown is what counts, unless a line says otherwise.
  const now = item.effective.value;
  const notes = [
    fixed ? t.setup.launch(now) : now !== (value ?? item.all.value) ? t.setup.differs(now) : null,
    item.idle ? t.setup.idle(setup.items.find((i) => i.key === item.needs).words[LANG].name) : null,
  ].filter(Boolean);
  const text = el('div', '', el('p', 'muted', about), ...notes.map((line) => el('p', 'note s-owner', line)));
  text.id = `${id}-about`;
  const row = el('li', 'setting', el('div', '', title, text), choice);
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
  swap($('settingsList'), [items, scope, writable], () => [...new Set(items.map((i) => i.group))].flatMap((group) => [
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
