// Cards, the graph, zoom and pan.
import { mark, el, icon, ciMark, statusMark, keyed, $, svg, GROUP, W, refs } from './base.js';
import { select } from './detail.js';
import { t, preference } from './language.js';
import { face } from './layout.js';
import { state, render } from './main.js';
import { PRODUCT } from './product.js';

export let showDone = false;

const stackMark = ({ at, of, on }) => mark('stack', t.stack(at, of, on), 'muted stack');
export const cardContent = (i, extra) => {
  const checks = i.checks.total
    ? el('span', 'mark muted', icon('checks'), el('span', 'sr', t.checksLabel), t.checks(i.checks.done, i.checks.total)) : null;
  const done = i.status === 'done';
  const foot = [
    i.stack ? stackMark(i.stack) : null,
    i.pr ? ciMark(i.pr.ci) : null,
    done ? null : checks,
    i.limited ? mark('alert', t.limit.waiting, 's-owner') : i.stuck ? mark('alert', t.why[i.stuck.why], 's-owner') : i.stalled ? mark('alert', t.quiet, 's-owner') : null,
  ].filter(Boolean);
  return [
    el('span', 'top', el('span', 'ids', el('strong', 'num', `#${i.n}`), statusMark(i.status)), done ? checks : null),
    el('span', 'name', i.title),
    extra,
    foot.length ? el('span', 'foot', ...foot) : null,
  ].filter(Boolean);
};
export function cardButton(cls) {
  const b = el('button', cls);
  b.type = 'button';
  b.addEventListener('click', () => select(Number(b.dataset.n), b));
  return b;
}

export function renderGraph(plan) {
  const flat = plan.nodes.map((v) => ({ id: v.id, x: v.x, y: v.y, h: v.h, issue: face(v.issue) }));
  keyed($('nodes'), flat, (v) => v.id, (v) => {
    const g = svg('g', { class: v.id === GROUP ? 'node group' : 'node' });
    const box = svg('rect', { class: 'box', width: W, rx: 8 });
    const orbit = svg('rect', { class: 'orbit', width: W, rx: 8, pathLength: 100 });
    const fo = svg('foreignObject', { width: W });
    let button;
    if (v.id === GROUP) {
      button = el('button', 'card');
      button.type = 'button';
      button.addEventListener('click', () => toggleDone(true));
    } else button = cardButton('card');
    fo.append(button);
    g.append(box, orbit, fo);
    g.parts = { box, orbit, fo, button };
    return g;
  }, (g, v) => {
    const { box, orbit, fo, button } = g.parts;
    for (const part of [box, orbit, fo]) part.setAttribute('height', v.h);
    g.style.transform = `translate(${v.x}px, ${v.y}px)`;
    g.dataset.status = v.issue.status;
    g.classList.toggle('fail', v.issue.pr?.ci === 'failure');
    if (v.id !== GROUP) {
      button.dataset.n = v.id;
      button.title = v.issue.settledBy?.length ? t.settledBy(refs(v.issue.settledBy)) : '';
    }
    const content = JSON.stringify(v.issue);
    if (button.content !== content) {
      button.replaceChildren(...(v.id === GROUP
        ? [el('span', 'top', mark('done', t.doneCount(v.issue.group), 'status s-done')), el('span', 'muted name', t.openGroup)]
        : cardContent(v.issue)));
      button.content = content;
    }
  });
  keyed($('edges'), plan.edges, (e) => e.key, () => {
    const path = svg('path', { class: 'edge', 'marker-end': 'url(#tip)' });
    path.append(svg('title'));
    return path;
  }, (path, e) => {
    path.setAttribute('d', e.d);
    path.classList.toggle('settled', e.settled);
    path.classList.toggle('implied', e.implied);
    path.firstChild.textContent = e.label;
    path.ends = [e.a, e.b];
  });
  sizeGraph(plan);
}

// ---------- Graph view (zoom and pan) ----------

// The graph opens at 100%. Only the reader changes that; updates keep the zoom and the scroll position.
const ZOOM_STEPS = [0.6, 0.75, 0.9, 1, 1.25, 1.5, 2];
const [ZOOM_MIN, ZOOM_MAX] = [ZOOM_STEPS[0], ZOOM_STEPS.at(-1)];
let plan = null;
let zoom = 1;
let restored = false;
let placed = false;
const zoomKey = () => `${PRODUCT}-zoom:${state.repo}`;

function sizeGraph(next) {
  if (next) plan = next;
  if (!plan) return;
  const box = $('scroller');
  $('zoom').hidden = !plan.nodes.length;
  // The frame is as tall as the graph, up to what is left of the pane below the bar.
  box.style.maxHeight = `${Math.max(240, $('graphPane').clientHeight - $('graphBar').offsetHeight - 12)}px`;
  drawZoom();
  place();
  showOverflow();
}
function drawZoom() {
  const { width: w, height: h } = plan;
  const graph = $('graph');
  graph.setAttribute('viewBox', `0 0 ${w || 1} ${h || 1}`);
  graph.setAttribute('width', h ? w * zoom : 0);
  graph.setAttribute('height', h * zoom);
  $('zoomLevel').textContent = `${Math.round(zoom * 100)}%`;
  $('zoomOut').setAttribute('aria-disabled', zoom <= ZOOM_MIN);
  $('zoomIn').setAttribute('aria-disabled', zoom >= ZOOM_MAX);
}
// Once per page: the zoom chosen for this repository, then the card that waits for someone.
function place() {
  const box = $('scroller');
  if (!state.loaded || !plan.nodes.length || !box.clientWidth) return;
  if (!restored) {
    restored = true;
    const saved = preference(zoomKey());
    if (saved === 'fit') zoom = fitZoom();
    else if (Number(saved) >= ZOOM_MIN && Number(saved) <= ZOOM_MAX) zoom = Number(saved);
    drawZoom();
  }
  // Which cards are working is known only once the local records have been read.
  if (placed || !state.ready) return;
  placed = true;
  const target = ['owner', 'yours', 'working'].map((s) => plan.nodes.find((v) => v.issue.status === s)).find(Boolean);
  // A reader who has already moved is left alone.
  if (!target || box.scrollLeft || box.scrollTop) return;
  // Scroll only along the sides where the card would be out of sight.
  const [x, y] = [target.x * zoom, target.y * zoom];
  if (x + W * zoom > box.clientWidth) box.scrollLeft = x + (W * zoom - box.clientWidth) / 2;
  if (y + target.h * zoom > box.clientHeight) box.scrollTop = y + (target.h * zoom - box.clientHeight) / 2;
}
// The only way below ZOOM_MIN.
function fitZoom() {
  const box = $('scroller');
  const fit = Math.min(1, (box.clientWidth - 1) / plan.width, (parseFloat(box.style.maxHeight) - 5) / plan.height);
  return Math.floor(fit * 1000) / 1000;
}
// Keeps the point at (x, y) of the frame where it is; the middle of the frame if not given.
function setZoom(value, x, y, remember = String(value)) {
  if (!plan?.nodes.length) return;
  const box = $('scroller');
  const next = remember === 'fit' ? value : Math.min(ZOOM_MAX, Math.max(Math.min(ZOOM_MIN, zoom), value));
  const [px, py] = [x ?? box.clientWidth / 2, y ?? box.clientHeight / 2];
  const [left, top, ratio] = [box.scrollLeft, box.scrollTop, next / zoom];
  zoom = next;
  drawZoom();
  box.scrollLeft = (left + px) * ratio - px;
  box.scrollTop = (top + py) * ratio - py;
  showOverflow();
  preference(zoomKey(), remember === 'fit' ? remember : String(Math.max(ZOOM_MIN, next)));
}
const stepZoom = (by) => setZoom((by > 0 ? ZOOM_STEPS.find((z) => z > zoom + 0.001) : ZOOM_STEPS.findLast((z) => z < zoom - 0.001)) ?? zoom);
const fitAll = () => setZoom(fitZoom(), 0, 0, 'fit');

function showOverflow() {
  const box = $('scroller');
  const sides = {
    left: box.scrollLeft > 1,
    right: box.scrollLeft + box.clientWidth < box.scrollWidth - 1,
    up: box.scrollTop > 1,
    down: box.scrollTop + box.clientHeight < box.scrollHeight - 1,
  };
  const over = box.clientWidth > 0 && Object.values(sides).some(Boolean);
  for (const [side, on] of Object.entries(sides)) box.classList.toggle(`more-${side}`, over && on);
  box.classList.toggle('over', over);
  if (over) box.tabIndex = 0;
  else box.removeAttribute('tabindex');
  $('more').hidden = !over;
}

export function setUpView() {
  const box = $('scroller');
  $('zoomOut').append(icon('minus'));
  $('zoomIn').append(icon('plus'));
  $('zoomFit').prepend(icon('fit'));
  $('zoomOut').addEventListener('click', () => stepZoom(-1));
  $('zoomIn').addEventListener('click', () => stepZoom(1));
  $('zoomReset').addEventListener('click', () => setZoom(1));
  $('zoomFit').addEventListener('click', fitAll);
  // Plain keys only, so that the browser's own zoom shortcuts stay.
  const keys = { '+': () => stepZoom(1), '=': () => stepZoom(1), '-': () => stepZoom(-1), 0: () => setZoom(1) };
  for (const area of [box, $('zoom')]) {
    area.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || !Object.hasOwn(keys, e.key)) return;
      e.preventDefault();
      keys[e.key]();
    });
  }
  const at = (e) => {
    const r = box.getBoundingClientRect();
    return [e.clientX - r.left - box.clientLeft, e.clientY - r.top - box.clientTop];
  };
  // A trackpad pinch arrives as a wheel with ctrlKey. Without it, the wheel scrolls as usual.
  box.addEventListener('wheel', (e) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const delta = e.deltaY * (e.deltaMode === 1 ? 16 : 1);
    setZoom(zoom * Math.exp(-Math.max(-25, Math.min(25, delta)) / 100), ...at(e));
  }, { passive: false });
  // Safari reports a pinch as gesture events instead.
  let pinchFrom = 1;
  box.addEventListener('gesturestart', (e) => {
    e.preventDefault();
    pinchFrom = zoom;
  });
  box.addEventListener('gesturechange', (e) => {
    e.preventDefault();
    setZoom(pinchFrom * e.scale, ...at(e));
  });

  // Drag the empty space to move. Cards keep their clicks, and touch scrolls by itself.
  let drag = null;
  box.addEventListener('pointerdown', (e) => {
    const [x, y] = at(e);
    if (e.button !== 0 || e.pointerType === 'touch' || !box.classList.contains('over')) return;
    if (e.target.closest('.node') || x > box.clientWidth || y > box.clientHeight) return;
    e.preventDefault();
    box.focus({ preventScroll: true });
    box.setPointerCapture(e.pointerId);
    drag = { x: e.clientX + box.scrollLeft, y: e.clientY + box.scrollTop };
    box.classList.add('panning');
  });
  box.addEventListener('pointermove', (e) => {
    if (!drag) return;
    box.scrollLeft = drag.x - e.clientX;
    box.scrollTop = drag.y - e.clientY;
  });
  box.addEventListener('lostpointercapture', () => {
    drag = null;
    box.classList.remove('panning');
  });
  box.addEventListener('scroll', showOverflow);
  new ResizeObserver(() => sizeGraph()).observe($('graphPane'));
}

export function toggleDone(fromCard) {
  showDone = !showDone;
  render();
  if (fromCard) $('toggleDone').focus({ preventScroll: true });
}
