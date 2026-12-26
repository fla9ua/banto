// What may be shared (pure functions).
// share:start
// The documented address of the post window (X Web Intents).
const X_INTENT = 'https://x.com/intent/tweet';
const TITLE_CHARS = 32;

// Everything the shared picture and text are made from. Nothing else in the state may reach them.
export function shareData(state, choices, productUrl) {
  const issues = state.issues.filter((i) => i.status !== 'dropped');
  const at = new Map(issues.map((i, k) => [i.n, k]));
  // Titles are free text, so what must never be shared is cut out of them too.
  const known = state.issues.flatMap((i) => [i.worktree?.path, i.worktree?.branch]).filter(Boolean)
    .sort((a, b) => b.length - a.length);
  const clean = (title) => known.reduce((text, value) => text.split(value).join('…'), String(title))
    .replace(/[\w.!#$%&'*+=?^`{|}~-]+@[\w-]+(?:\.[\w-]+)+/g, '…') // email addresses
    .replace(/(?:file:\/\/|~[\\/]|(?<![A-Za-z])[A-Za-z]:[\\/]|\\\\)[^\s'"`()]*/g, '…') // home, drive, and network paths
    .replace(/\/(?:Users|home|root|var|private|tmp|opt|etc|usr|mnt|srv|Volumes)\/[^\s'"`()\u300c\u300d\u3001\u3002]*/g, '…') // paths under system folders
    .replace(/(?<![\p{L}\p{N}_.:/-])\/(?:[\p{L}\p{N}_.@+-]+\/)+[\p{L}\p{N}_.@+-]*/gu, '…') // other absolute paths
    .replace(/\bissue-\d+-[\w./-]*/g, '…') // working branches
    .replace(/\s+/g, ' ').trim();
  const cost = choices.cost ? state.totals?.cost : null;
  return {
    done: state.progress.done,
    total: state.progress.total,
    running: state.agents.filter((a) => !a.stalled && !a.limited).length,
    activeMs: state.totals?.activeMs || null,
    nodes: issues.map((i) => (i.status === 'yours' ? 'review' : i.status)), // whose review it is stays here
    edges: issues.flatMap((i, to) => i.blockedBy.filter((n) => at.has(n)).map((n) => [at.get(n), to])),
    repo: (choices.repo && state.github?.name) || null,
    titles: choices.titles ? issues.filter((i) => i.status === 'working').map((i) => clean(i.title)) : [],
    cost: Number.isFinite(cost) ? { amount: cost, partly: !!state.totals.unpriced } : null,
    link: choices.link ? productUrl : null,
  };
}

export const clipText = (text, max) => ([...text].length > max ? `${[...text].slice(0, max - 1).join('')}…` : text);

// The suggested words. The link is not part of them; it is added where they are used.
export function shareText(data, words, money) {
  const titles = data.titles.slice(0, 2).map((title) => clipText(title, TITLE_CHARS));
  if (data.titles.length > 2) titles.push(words.more(data.titles.length - 2));
  return words.join([
    words.progress(data.done, data.total, data.repo),
    data.running ? words.running(data.running) : null,
    titles.length ? words.working(words.list(titles)) : null,
    data.cost ? words.spent(money(data.cost.amount), data.cost.partly) : null,
  ].filter(Boolean));
}

export const postUrl = (text, link) => `${X_INTENT}?text=${encodeURIComponent(text)}${link ? `&url=${encodeURIComponent(link)}` : ''}`;
// X counts most non-Latin characters twice, and any link as 23.
export const postLength = (text, link) => [...text].reduce((n, c) => {
  const p = c.codePointAt(0);
  return n + (p <= 0x10ff || (p >= 0x2000 && p <= 0x200d) || (p >= 0x2010 && p <= 0x201f) || (p >= 0x2032 && p <= 0x2037) ? 1 : 2);
}, 0) + (link ? 24 : 0);
// share:end
