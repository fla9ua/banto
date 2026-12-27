// Drawing the whole screen, and startup.
import { $, el, external, STATUSES, keyed, statusMark, flash, icon, mark, REPO } from './base.js';
import { CATCH_UP_MS, createCatchUp } from './catchup.js';
import { renderCenter, setUpCenter } from './center.js';
import { renderDetail, markSelection, closeDetail } from './detail.js';
import { shortTime, stamp, fullTime, timeText } from './format.js';
import { showDone, renderGraph, setUpView, toggleDone } from './graph.js';
import { t, LANG, preference } from './language.js';
import { layout } from './layout.js';
import { renderLists, renderSide } from './lists.js';
import { MESSAGES } from './messages.js';
import { switchNotify, renderNotify, notifyNew } from './notify.js';
import { renderQuota } from './quota.js';
import { PRODUCT, STORAGE } from './product.js';
import { checkKey } from './reply.js';
import { setUpSettings, followSettings } from './settings.js';
import { setUpSharing } from './share.js';
import { setUpSummary } from './summary.js';

export let state = null;

let githubAt = null;
const lastStatus = new Map();

function pageTitle() {
  const { done, total } = state.progress;
  const alerts = ['limit', 'owner', 'ci', 'stall']
    .map((kind) => [kind, state.alerts.filter((a) => a.kind === kind).length])
    .filter(([, n]) => n).map(([kind, n]) => t.titleCount[kind](n)).join(LANG === 'en' ? ', ' : ' ');
  return `${alerts ? `(${alerts}) ` : ''}${done}/${total} ${state.repo} - ${PRODUCT}`;
}

function renderRepos() {
  $('repoPicker').hidden = state.repos.length < 2;
  const sig = JSON.stringify([state.repos, state.repoId]);
  if ($('repoSelect').sig === sig) return;
  $('repoSelect').sig = sig;
  $('repoSelect').replaceChildren(...state.repos.map((name, id) => {
    const option = el('option', '', name);
    option.value = id;
    return option;
  }));
  $('repoSelect').value = state.repoId;
}

export function render() {
  const focused = document.activeElement;
  const heading = JSON.stringify([state.repo, state.github?.url]);
  if ($('repo').sig !== heading) {
    $('repo').replaceChildren(state.github?.url ? external(state.github.url, state.repo) : state.repo);
    $('repo').sig = heading;
  }
  $('shareOpen').disabled = !state.ready;
  // Ready: GitHub and the local records have both been read once.
  $('summaryOpen').disabled = !state.ready;
  if (state.roadmap) {
    if ($('roadmap').sig !== state.roadmap.title) $('roadmap').replaceChildren(external(state.roadmap.url, state.roadmap.title));
    $('roadmap').sig = state.roadmap.title;
  } else $('roadmap').textContent = '';
  const { done, total } = state.progress;
  const percent = total ? Math.round((done / total) * 100) : 0;
  // Before GitHub has been read, 0 / 0 would say that there is nothing.
  if (state.loaded) {
    $('progressText').textContent = t.progressText(done, total, percent);
    $('fill').style.width = `${percent}%`;
    $('track').setAttribute('aria-valuemax', total);
    $('track').setAttribute('aria-valuenow', done);
  }
  document.title = state.loaded ? pageTitle() : `${state.repo} - ${PRODUCT}`;
  renderRepos();

  const counts = STATUSES.filter((s) => s !== 'dropped' && s !== 'done')
    .map((s) => ({ s, n: state.issues.filter((i) => i.status === s).length })).filter((c) => c.n);
  keyed($('counts'), counts, (c) => c.s, () => el('li'), (li, c) => li.replaceChildren(statusMark(c.s), el('span', 'num', String(c.n))));

  const errors = [];
  const reason = ({ kind, detail }) => (t.errors[kind] ?? t.errors.other)(detail);
  if (state.githubError) errors.push(t.githubFailed(githubAt ? shortTime(githubAt) : null, reason(state.githubError)));
  if (state.localError) errors.push(t.localFailed(reason(state.localError)));
  showError(errors.join(' '));
  renderQuota();

  const issues = state.issues.filter((i) => i.status !== 'dropped');
  const plan = layout(issues, showDone);
  renderCenter(state);
  renderGraph(plan);
  renderLists(plan, issues);
  renderSide();

  for (const i of issues) {
    if (lastStatus.has(i.n) && lastStatus.get(i.n) !== i.status) {
      for (const b of document.querySelectorAll(`[data-n="${Number(i.n)}"]`)) {
        if (b.matches('button.card')) flash(b.closest('.node'));
        else if (b.matches('.chip, .item')) flash(b);
      }
    }
    lastStatus.set(i.n, i.status);
  }
  renderDetail();
  markSelection();
  if (focused?.isConnected && document.activeElement !== focused && focused !== document.body) focused.focus({ preventScroll: true });
}

function showError(text) {
  const box = $('error');
  box.hidden = !text;
  if (text && box.textContent !== text) box.replaceChildren(icon('alert'), el('span', '', text));
}

function connection(name, text) {
  if ($('conn').dataset.state === name) return;
  $('conn').dataset.state = name;
  $('conn').replaceChildren(mark(name, text, name === 'online' ? 's-ready' : 's-fail'));
}
// Fixed text in the markup.
function localize() {
  document.documentElement.lang = LANG;
  document.title = t.pageName;
  for (const node of document.querySelectorAll('[data-i18n]')) node.textContent = t[node.dataset.i18n];
  for (const node of document.querySelectorAll('[data-i18n-label]')) node.setAttribute('aria-label', t[node.dataset.i18nLabel]);
  $('lang').replaceChildren(...Object.entries(MESSAGES).map(([code, m]) => {
    const option = el('option', '', m.name);
    option.value = code;
    option.lang = code;
    return option;
  }));
  $('lang').value = LANG;
}
function showChecked() {
  if (githubAt) stamp($('checked'), githubAt);
  $('checked').title = githubAt ? fullTime.format(githubAt) : '';
}
// "Today" must not stay on a time once the day has changed.
let today = new Date().toDateString();
function refreshDay() {
  const now = new Date().toDateString();
  if (now === today) return;
  today = now;
  for (const node of document.querySelectorAll('[data-at]')) node.textContent = timeText(node);
}

localize();
$('lang').addEventListener('change', (e) => {
  preference(STORAGE.lang, e.target.value);
  location.reload();
});
$('close').prepend(icon('close'));
$('close').addEventListener('click', closeDetail);
// Escape closes an open dialog by itself, and then leaves the detail pane alone.
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.isComposing && !document.querySelector('dialog[open]')) closeDetail(); });
setUpSharing();
setUpSummary();
setUpView();
setUpSettings();
setUpCenter();
$('toggleDone').addEventListener('click', () => toggleDone(false));
$('notify').addEventListener('click', switchNotify);
$('repoSelect').addEventListener('change', (e) => { location.search = `?repo=${Number(e.target.value)}`; });
renderNotify();

// On narrow screens, put "needs you" and agents above the issue list (same order for keyboard and screen readers).
const narrow = matchMedia('(max-width: 760px)');
function placeNow() {
  const focused = document.activeElement;
  if (narrow.matches) document.querySelector('main').prepend($('now'));
  else document.querySelector('aside').prepend($('now'));
  if ($('now').contains(focused)) focused.focus({ preventScroll: true });
}
narrow.addEventListener('change', placeNow);
placeNow();
setInterval(refreshDay, 30_000);
connection('offline', t.connecting);

const events = new EventSource(`/events?repo=${REPO}`);
events.addEventListener('open', () => {
  connection('online', t.online);
  checkKey();
});
events.addEventListener('error', () => connection('offline', t.offline));
const { show, check } = createCatchUp(`/state?repo=${REPO}`, (next) => {
  state = next;
  githubAt = state.githubAt;
  render();
  notifyNew();
  showChecked();
  followSettings();
});
events.addEventListener('state', (e) => show(e.data));
setInterval(check, CATCH_UP_MS);
events.addEventListener('tick', (e) => {
  githubAt = JSON.parse(e.data).githubAt;
  showChecked();
});
