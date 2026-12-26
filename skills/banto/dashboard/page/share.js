// The share dialog and picture.
// ---------- Sharing ----------
import { $, icon, el } from './base.js';
import { usd } from './format.js';
import { t } from './language.js';
import { state } from './main.js';
import { PRODUCT, PRODUCT_URL } from './product.js';
import { clipText, shareData, shareText, postUrl, postLength } from './share-data.js';

// The dependency graph as colors and shapes only, fitted into a box.
function drawGraph(c, data, box, color) {
  const depth = [];
  const before = data.nodes.map(() => []);
  for (const [from, to] of data.edges) before[to].push(from);
  const depthOf = (k, trail) => {
    if (depth[k] !== undefined) return depth[k];
    if (trail.has(k)) return 0;
    trail.add(k);
    depth[k] = Math.max(0, ...before[k].map((b) => depthOf(b, trail) + 1));
    trail.delete(k);
    return depth[k];
  };
  const levels = [];
  data.nodes.forEach((_, k) => (levels[depthOf(k, new Set())] ??= []).push(k));
  // A tall level wraps into several columns.
  const rows = Math.max(5, Math.ceil(Math.sqrt(data.nodes.length * 1.2)));
  const cols = [];
  const row = [];
  for (const level of levels.filter(Boolean)) {
    const mean = (k) => (before[k].length ? before[k].reduce((sum, b) => sum + (row[b] ?? 0), 0) / before[k].length : 0);
    level.sort((a, b) => mean(a) - mean(b));
    level.forEach((k, i) => (row[k] = i % rows));
    for (let i = 0; i < level.length; i += rows) cols.push(level.slice(i, i + rows));
  }
  if (!cols.length) return;
  const dx = Math.min(130, box.w / cols.length);
  const dy = Math.min(84, box.h / Math.max(...cols.map((col) => col.length)));
  const r = Math.min(24, dx * 0.32, dy * 0.36);
  const points = [];
  cols.forEach((col, x) => col.forEach((k, y) => {
    points[k] = { x: box.x + box.w - dx * (cols.length - x - 0.5), y: box.y + box.h / 2 + (y - (col.length - 1) / 2) * dy };
  }));
  c.lineWidth = Math.max(1, r * 0.14);
  c.strokeStyle = color('--edge');
  for (const [from, to] of data.edges) {
    const [a, b] = [points[from], points[to]];
    c.beginPath();
    c.moveTo(a.x + r, a.y);
    c.bezierCurveTo((a.x + b.x) / 2, a.y, (a.x + b.x) / 2, b.y, b.x - r, b.y);
    c.stroke();
  }
  data.nodes.forEach((status, k) => {
    const { x, y } = points[k];
    c.fillStyle = c.strokeStyle = color(`--${status}`);
    c.lineWidth = r * 0.3;
    c.beginPath();
    if (status === 'review') {
      c.moveTo(x, y - r); c.lineTo(x + r, y); c.lineTo(x, y + r); c.lineTo(x - r, y); c.closePath();
      c.fill();
    } else if (status === 'owner') {
      c.moveTo(x, y - r); c.lineTo(x + r, y + r * 0.8); c.lineTo(x - r, y + r * 0.8); c.closePath();
      c.fill();
    } else if (status === 'done') {
      c.arc(x, y, r, 0, Math.PI * 2);
      c.fill();
    } else {
      c.setLineDash(status === 'waiting' ? [r * 0.55, r * 0.4] : []);
      c.arc(x, y, r * 0.85, 0, Math.PI * 2);
      c.stroke();
      c.setLineDash([]);
      if (status === 'working') {
        c.beginPath();
        c.arc(x, y, r * 0.38, 0, Math.PI * 2);
        c.fill();
      }
    }
  });
}

// Draws on this computer only: system fonts and the page's own colors.
function drawPicture(canvas, data) {
  const words = t.sharing;
  const c = canvas.getContext('2d');
  const root = getComputedStyle(document.documentElement);
  const color = (name) => root.getPropertyValue(name).trim();
  const family = getComputedStyle(document.body).fontFamily;
  // Shrinks to fit, then cuts.
  const write = (text, x, y, { size, max, min = size * 0.7, weight = 400, fill = '--text', align = 'left' }) => {
    let px = size;
    const font = () => (c.font = `${weight} ${px}px ${family}`);
    for (font(); px > min && c.measureText(text).width > max; font()) px -= 2;
    let shown = text;
    for (let chars = [...text]; chars.length && c.measureText(shown).width > max;) {
      chars.pop();
      shown = `${chars.join('')}…`;
    }
    c.fillStyle = color(fill);
    c.textAlign = align;
    c.fillText(shown, x, y);
    return c.measureText(shown).width;
  };
  c.textBaseline = 'alphabetic';
  c.fillStyle = color('--surface');
  c.fillRect(0, 0, 1200, 675);

  write(data.repo ?? words.heading, 72, 96, { size: 46, max: 560, weight: 700 });
  const [done, total] = [String(data.done), `/ ${data.total}`];
  let big = 232;
  const width = (text, size) => {
    c.font = `700 ${size}px ${family}`;
    return c.measureText(text).width;
  };
  while (big > 80 && width(done, big) + width(total, big / 2) + 24 > 560) big -= 4;
  const w = write(done, 68, 308, { size: big, max: 560, weight: 700 });
  write(total, 68 + w + 24, 308, { size: big / 2, max: 560, weight: 700, fill: '--muted' });
  write(words.done(data.total), 72, 380, { size: 48, max: 560, weight: 600 });
  c.fillStyle = color('--sunken');
  c.fillRect(72, 402, 540, 16);
  c.fillStyle = color('--done');
  c.fillRect(72, 402, data.total ? (540 * data.done) / data.total : 0, 16);

  drawGraph(c, data, { x: 670, y: 52, w: 458, h: 362 }, color);

  const stats = [[String(data.running), words.agents(data.running), '--working']];
  if (data.activeMs) {
    const minutes = Math.floor(data.activeMs / 60000);
    stats.push([words.duration(Math.floor(minutes / 60), minutes % 60), words.time, '--text']);
  }
  if (data.cost) stats.push([usd(data.cost.amount), words.cost, '--text', data.cost.partly ? words.partly : null]);
  stats.forEach(([value, label, fill, note], k) => {
    const x = 72 + k * 356;
    write(value, x, 503, { size: 80, max: 330, min: 48, weight: 700, fill });
    write(label, x, 544, { size: 34, max: 340, min: 26, fill: '--muted' });
    if (note) write(note, x, 572, { size: 22, max: 340, fill: '--muted' });
  });

  const titles = data.titles.slice(0, 2);
  titles.forEach((title, k) => {
    const rest = k === 1 && data.titles.length > 2 ? `  ${words.more(data.titles.length - 2)}` : '';
    c.fillStyle = color('--working');
    c.fillRect(72, 599 + k * 42, 8, 26);
    write(`${clipText(title, rest ? 30 : 60)}${rest}`, 94, 622 + k * 42, { size: 30, max: 650, min: 28 });
  });

  write(PRODUCT, 1128, 626, { size: 42, max: 340, weight: 700, align: 'right' });
  write(PRODUCT_URL.replace(/^https:\/\//, ''), 1128, 658, { size: 26, max: 360, fill: '--muted', align: 'right' });
  canvas.setAttribute('aria-label', [data.repo, words.alt(data.done, data.total, data.running),
    ...stats.slice(1).map(([value, label]) => `${label} ${value}`), ...data.titles.slice(0, 2)].filter(Boolean).join(', '));
}

// The state as it was when the dialog opened; later updates do not touch what is being checked.
let shared = null;
let picture = null;
let drawn = 0;
const FILE_NAME = `${PRODUCT.toLowerCase()}-progress.png`;
const imageFile = (blob) => new File([blob], FILE_NAME, { type: 'image/png' });
const canCopyImage = !!(navigator.clipboard?.write && window.ClipboardItem);
const canShareImage = !!(navigator.share && navigator.canShare?.({ files: [imageFile('')] }));

function updateShare(rewrite) {
  const data = shareData(shared, {
    repo: $('shareRepo').checked, titles: $('shareTitles').checked, cost: $('shareCost').checked, link: $('shareLink').checked,
  }, PRODUCT_URL);
  if (rewrite) $('shareText').value = shareText(data, t.sharing, usd);
  const exposes = ($('shareRepo').checked || $('shareTitles').checked) && !shared.github?.public;
  $('shareWarning').hidden = !exposes;
  $('shareWarning').textContent = exposes ? (shared.github ? t.sharing.private : t.sharing.unknown) : '';
  drawPicture($('sharePicture'), data);
  const turn = ++drawn;
  picture = null;
  const buttons = ['shareSave', 'shareCopyImage', 'shareMenu'].map($);
  for (const b of buttons) b.disabled = true;
  $('sharePicture').toBlob((blob) => {
    if (turn !== drawn || !blob) return;
    picture = blob;
    for (const b of buttons) b.disabled = false;
  }, 'image/png');
  updatePost();
}
const sharedLink = () => ($('shareLink').checked ? PRODUCT_URL : null);
const sharedText = () => [$('shareText').value, sharedLink()].filter(Boolean).join('\n');
function updatePost() {
  const link = sharedLink();
  $('shareX').href = postUrl($('shareText').value, link);
  $('shareLinkLine').textContent = link ? t.sharing.linkLine(link) : '';
  $('shareLong').hidden = postLength($('shareText').value, link) <= 280;
  $('shareStatus').textContent = '';
}
function openShare() {
  if (!state?.loaded) return;
  shared = state;
  const offer = (id, available, why) => {
    $(id).checked = false;
    $(id).disabled = !available;
    $(`${id}Why`).textContent = available ? '' : why;
  };
  offer('shareRepo', !!shared.github, t.sharing.noRepo);
  offer('shareTitles', shared.issues.some((i) => i.status === 'working'), t.sharing.noTitles);
  offer('shareCost', Number.isFinite(shared.totals?.cost), t.sharing.noCost);
  $('shareLink').checked = true;
  $('share').showModal();
  updateShare(true);
}
async function tell(action, failed, done = '') {
  try {
    await action();
    $('shareStatus').textContent = done;
  } catch (e) {
    // Closing the share menu is not a failure.
    if (e.name !== 'AbortError') $('shareStatus').textContent = failed;
  }
}
export function setUpSharing() {
  const labeled = [['shareOpen', 'share'], ['shareClose', 'close'], ['shareSave', 'save'], ['shareCopyImage', 'copy'], ['shareCopyText', 'copy'], ['shareMenu', 'share'], ['shareX', 'external']];
  $('shareOpen').textContent = t.share;
  $('shareOpen').title = t.shareTitle;
  for (const [id, name] of labeled) $(id).prepend(icon(name));
  $('productLink').replaceChildren(t.footer, ' ', icon('external'));
  $('shareCopyImage').hidden = !canCopyImage;
  $('shareMenu').hidden = !canShareImage;
  $('shareOpen').addEventListener('click', openShare);
  $('shareClose').addEventListener('click', () => $('share').close());
  $('share').addEventListener('close', () => $('shareOpen').focus({ preventScroll: true }));
  for (const id of ['shareRepo', 'shareTitles', 'shareCost']) $(id).addEventListener('change', () => updateShare(true));
  // The link is not part of the text, so edits stay.
  $('shareLink').addEventListener('change', updatePost);
  $('shareText').addEventListener('input', updatePost);
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if ($('share').open) updateShare(false); });
  $('shareSave').addEventListener('click', () => {
    const url = URL.createObjectURL(picture);
    const a = el('a');
    a.href = url;
    a.download = FILE_NAME;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  $('shareCopyImage').addEventListener('click', () => tell(
    () => navigator.clipboard.write([new ClipboardItem({ 'image/png': picture })]), t.sharing.copyFailed, t.sharing.copied));
  $('shareCopyText').addEventListener('click', () => tell(
    () => navigator.clipboard.writeText(sharedText()), t.sharing.copyFailed, t.sharing.copied));
  $('shareMenu').addEventListener('click', () => tell(
    () => navigator.share({ files: [imageFile(picture)], text: sharedText() }), t.sharing.shareFailed));
}
