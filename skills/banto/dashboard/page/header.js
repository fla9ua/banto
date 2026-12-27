// The row at the top: what fits in it, its menu, and the button for what needs the owner.
import { $, el, external, icon, mark } from './base.js';
import { closeDetail } from './detail.js';
import { t } from './language.js';

const narrow = matchMedia('(max-width: 760px)');
const header = () => document.querySelector('header');

export function renderRepoName(name, url) {
  const text = el('span', '', name);
  $('repo').replaceChildren(url ? external(url, text) : text);
  $('repo').title = name;
}

// The counts go first (the graph shows them), then the row wraps. The name is never broken.
export function fitHeader() {
  const box = header();
  box.classList.remove('tight', 'wrap');
  if (narrow.matches) return;
  const overflows = () => box.scrollWidth > box.clientWidth;
  const name = $('repo').querySelector('span');
  if (overflows() || (name && name.scrollWidth > name.clientWidth)) box.classList.add('tight');
  if (overflows()) box.classList.add('wrap');
}

export function renderNeed(n) {
  const button = $('need');
  const text = n ? t.needYou(n) : '';
  if (button.textContent === text && button.hidden === !n) return;
  button.textContent = text;
  button.hidden = !n;
  fitHeader();
}

// Shown only while disconnected; a screen reader hears every change.
export function connection(name, text) {
  if ($('conn').dataset.state === name) return;
  $('conn').dataset.state = name;
  $('conn').className = name === 'offline' ? '' : 'sr';
  $('conn').replaceChildren(mark(name === 'online' ? 'online' : 'offline', text, name === 'offline' ? 's-fail' : ''));
  fitHeader();
}

// On narrow screens, Share and Settings go into the menu, the buttons move beside the name, and
// "needs you" and agents go above the issue list (same order for keyboard and screen readers).
function place() {
  const focused = document.activeElement;
  const tools = document.querySelector('.tools');
  if (narrow.matches) {
    document.querySelector('.title').after(tools);
    $('menu').prepend($('shareOpen'), $('settingsOpen'));
    document.querySelector('main').prepend($('now'));
  } else {
    header().append(tools);
    $('moreOpen').before($('shareOpen'), $('settingsOpen'));
    document.querySelector('aside').prepend($('now'));
  }
  if ($('now').contains(focused)) focused.focus({ preventScroll: true });
}

export function setUpHeader() {
  $('moreOpen').append(icon('more'));
  $('moreOpen').title = t.more;
  $('menu').addEventListener('beforetoggle', (e) => {
    if (e.newState !== 'open') return;
    const at = $('moreOpen').getBoundingClientRect();
    $('menu').style.top = `${at.bottom + scrollY + 4}px`;
    $('menu').style.right = `${document.documentElement.clientWidth - at.right}px`;
  });
  $('need').addEventListener('click', () => {
    // The detail pane would cover the list.
    closeDetail();
    const item = $('owner').querySelector('li[data-mine]');
    if (!item) return;
    // Beside the graph only the right column scrolls; scrollIntoView would move the whole page too.
    const side = document.querySelector('aside');
    if (narrow.matches) item.scrollIntoView();
    else side.scrollTop += item.getBoundingClientRect().top - side.getBoundingClientRect().top - 44;
    item.firstElementChild.focus({ preventScroll: true });
  });
  narrow.addEventListener('change', () => { place(); $('menu').hidePopover(); fitHeader(); });
  addEventListener('resize', fitHeader);
  place();
}
