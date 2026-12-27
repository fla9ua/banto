// The middle of the page while there is no graph to read: loading, no issues, all done.
import { $, el, icon } from './base.js';
import { showDone, toggleDone } from './graph.js';
import { t } from './language.js';
import { screenOf, SLOW_AFTER } from './screen.js';
import { openSummary } from './summary.js';

let state = null;
let waited = 0;
let copyTimer;

// Written only on a change, so that nothing is read aloud again at every update.
const say = (id, text) => { if ($(id).textContent !== text) $(id).textContent = text; };

export function renderCenter(next = state) {
  state = next;
  const screen = screenOf(state, waited);
  $('start').dataset.screen = screen;
  $('empty').hidden = screen !== 'noData';
  $('startSlow').hidden = screen !== 'slow';
  const none = screen === 'none';
  const allDone = screen === 'allDone';
  $('startActions').hidden = !allDone;
  $('startAsk').hidden = !none && !allDone;
  $('start').classList.toggle('above', allDone && showDone);
  if (!none && !allDone) return;
  const { done } = state.progress;
  say('startTitle', none ? t.noneTitle : t.allTitle);
  say('startText', none ? t.noneText : t.allText(done));
  say('startHint', none ? t.noneHint : t.allHint);
  // One example is enough to go on with.
  $('examples').children[1].hidden = allDone;
  if (!allDone) return;
  $('startDone').setAttribute('aria-expanded', showDone);
  const label = t.toggleDone(done, showDone);
  if ($('startDone').textContent !== label) $('startDone').replaceChildren(icon(showDone ? 'opened' : 'closed'), label);
  $('startSummary').disabled = !state.ready;
}

async function copy(text) {
  clearTimeout(copyTimer);
  say('copyStatus', '');
  const done = await navigator.clipboard.writeText(text).then(() => true, () => false);
  say('copyStatus', done ? t.sharing.copied : t.sharing.copyFailed);
  copyTimer = setTimeout(say, 4000, 'copyStatus', '');
}

export function setUpCenter() {
  $('startHead').prepend(icon('running'));
  $('examples').replaceChildren(...t.examples.map((text, i) => {
    const code = el('code', '', text);
    code.id = `example${i}`;
    const button = el('button', 'btn', icon('copy'), t.copy);
    button.type = 'button';
    button.setAttribute('aria-describedby', code.id);
    button.addEventListener('click', () => copy(text));
    return el('li', '', code, button);
  }));
  $('startSummary').append(icon('summary'), t.openSummary);
  $('startSummary').addEventListener('click', () => openSummary($('startSummary')));
  $('startDone').addEventListener('click', () => toggleDone(false));
  renderCenter();
  setTimeout(() => {
    waited = SLOW_AFTER;
    renderCenter();
  }, SLOW_AFTER);
}
