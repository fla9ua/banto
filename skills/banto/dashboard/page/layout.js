// Card sizes and the dependency graph layout.
import { GROUP, W, GAP, refs } from './base.js';
import { t } from './language.js';

// ---------- Cards ----------

// The card's bottom row (CI, acceptance criteria, quiet agent). All three take two lines.
const footCount = (i) => [i.pr, i.checks?.total, i.stuck || i.stalled || i.limited].filter(Boolean).length;
const footLines = (i) => Math.ceil(footCount(i) / 2) + (i.stack ? 1 : 0); // the place in a stack has a line of its own
const cardHeight = (i) => (i.status === 'done' ? 52 : 72 + [0, 21, 40, 59][footLines(i)]);
// Only what a card shows, so that changes in times or usage do not redraw it.
export const face = (i) => ({
  n: i.n, title: i.title, status: i.status, group: i.group, stalled: i.stalled, stuck: i.stuck, limited: i.limited,
  pr: i.pr ? { ci: i.pr.ci } : null, checks: i.checks, waitingOn: i.waitingOn, settledBy: i.settledBy, stack: i.stack,
});

// ---------- Graph layout ----------

// implied:start
// Whether "b depends on a" already follows from another prerequisite of b. Judged on the
// issues as they are, not on the collapsed card, which mixes unrelated chains.
function impliedBy(every) {
  const before = new Map(every.map((i) => [i.n, i.blockedBy]));
  return (a, b) => {
    const seen = new Set([b]);
    const queue = (before.get(b) ?? []).filter((n) => n !== a);
    while (queue.length) {
      const n = queue.pop();
      if (seen.has(n)) continue;
      seen.add(n);
      for (const p of before.get(n) ?? []) {
        if (p === a) return true;
        queue.push(p);
      }
    }
    return false;
  };
}
// implied:end

// Columns by dependency depth; order within a column by neighbors' mean position to cut crossings.
export function layout(every, expanded) {
  const done = new Set(expanded ? [] : every.filter((i) => i.status === 'done').map((i) => i.n));
  let issues = every.filter((i) => !done.has(i.n));
  if (done.size) {
    // Done issues collapse into one card, and lines to open issues start from it.
    issues = issues.map((i) => ({ ...i, blockedBy: [...new Set(i.blockedBy.map((b) => (done.has(b) ? GROUP : b)))], settledBy: i.blockedBy.filter((b) => done.has(b)) }));
    if (issues.some((i) => i.blockedBy.includes(GROUP))) issues.unshift({ n: GROUP, status: 'done', group: done.size, blockedBy: [] });
  }
  const implied = impliedBy(every);
  const byId = new Map(issues.map((i) => [i.n, i]));
  const depth = new Map();
  const depthOf = (n, trail = new Set()) => {
    if (depth.has(n)) return depth.get(n);
    if (trail.has(n)) return 0;
    trail.add(n);
    const d = Math.max(0, ...byId.get(n).blockedBy.filter((b) => byId.has(b)).map((b) => depthOf(b, trail) + 1));
    trail.delete(n);
    depth.set(n, d);
    return d;
  };
  const links = issues.flatMap((i) => i.blockedBy.filter((b) => byId.has(b)).map((b) => [b, i.n]));
  const linked = new Set(links.flat());
  issues.forEach((i) => depthOf(i.n));

  const cols = [];
  const put = (v) => (cols[v.col] ??= []).push(v);
  const verts = new Map();
  for (const i of issues.filter((x) => linked.has(x.n))) {
    const v = { id: i.n, col: depth.get(i.n), h: cardHeight(i), issue: i, in: [], out: [] };
    verts.set(i.n, v);
    put(v);
  }
  // Lines that skip columns get placeholder points to pass through.
  const chains = links.map(([a, b]) => {
    const chain = [verts.get(a)];
    for (let c = chain[0].col + 1; c < verts.get(b).col; c++) {
      const v = { col: c, h: 10, in: [], out: [] };
      put(v);
      chain.push(v);
    }
    chain.push(verts.get(b));
    for (let i = 1; i < chain.length; i++) {
      chain[i - 1].out.push(chain[i]);
      chain[i].in.push(chain[i - 1]);
    }
    return { key: `${a}-${b}`, a, b, chain };
  });

  const index = () => cols.forEach((col) => col.forEach((v, i) => (v.i = i)));
  const crossings = () => {
    let count = 0;
    for (const col of cols) {
      const e = col.flatMap((v) => v.out.map((w) => [v.i, w.i]));
      for (let x = 0; x < e.length; x++) for (let y = x + 1; y < e.length; y++) if ((e[x][0] - e[y][0]) * (e[x][1] - e[y][1]) < 0) count++;
    }
    return count;
  };
  const mean = (list, f, fallback) => (list.length ? list.reduce((s, v) => s + f(v), 0) / list.length : fallback);
  index();
  let best = cols.map((c) => [...c]);
  let bestCount = crossings();
  for (let pass = 0; pass < 12; pass++) {
    const side = pass % 2 ? 'out' : 'in';
    for (const col of pass % 2 ? [...cols].reverse() : cols) {
      col.forEach((v) => (v.bary = mean(v[side], (w) => w.i, v.i)));
      col.sort((a, b) => a.bary - b.bary);
      index();
    }
    const count = crossings();
    if (count < bestCount) [best, bestCount] = [cols.map((c) => [...c]), count];
  }
  best.forEach((col, i) => (cols[i] = col));
  index();

  // Pull each card toward its neighbors while staying within the tallest column.
  for (const col of cols) col.reduce((y, v) => ((v.y = y), y + v.h + 16), 0);
  const limit = Math.max(0, ...cols.map((col) => col.reduce((sum, v) => sum + v.h + 16, -16)));
  for (let pass = 0; pass < 9; pass++) {
    const side = pass % 2 ? 'out' : 'in';
    for (const col of pass % 2 ? [...cols].reverse() : cols) {
      col.forEach((v) => (v.y = mean(v[side], (w) => w.y + w.h / 2, v.y + v.h / 2) - v.h / 2));
      col.forEach((v, i) => (v.y = Math.max(v.y, i ? col[i - 1].y + col[i - 1].h + 16 : 0)));
      for (let i = col.length - 1; i >= 0; i--) col[i].y = Math.min(col[i].y, (col[i + 1]?.y ?? limit + 16) - col[i].h - 16);
    }
  }
  const all = cols.flat();
  all.forEach((v) => {
    v.y += 8;
    v.x = 4 + v.col * (W + GAP);
  });

  return {
    depth,
    nodes: [...verts.values()].sort((a, b) => a.col - b.col || a.y - b.y),
    loose: issues.filter((i) => !linked.has(i.n)),
    edges: chains.map(({ key, a, b, chain }) => {
      let d = `M${chain[0].x + W} ${chain[0].y + chain[0].h / 2}`;
      for (let i = 1; i < chain.length; i++) {
        const [p, q] = [chain[i - 1], chain[i]];
        const x1 = p.x + W;
        const y1 = p.y + p.h / 2;
        const y2 = q.y + q.h / 2;
        d += `C${x1 + GAP / 2} ${y1} ${q.x - GAP / 2} ${y2} ${q.x} ${y2}`;
        if (i < chain.length - 1) d += `H${q.x + W}`;
      }
      const settled = byId.get(a).status === 'done';
      const from = a === GROUP ? byId.get(b).settledBy : [a];
      return { key, a, b, d, settled, implied: from.every((n) => implied(n, b)), label: t.edge(b, settled, refs(from)) };
    }),
    width: !cols.length ? 0 : cols.length * (W + GAP) - GAP + 8,
    height: all.length ? Math.max(...all.map((v) => v.y + v.h)) + 8 : 0,
  };
}
