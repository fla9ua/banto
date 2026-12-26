// The summary of the work so far: the form Claude posts it in, and what the dashboard shows of it.

export const SECTIONS = ['done', 'decided', 'left'];
export const SECTION_TITLES = {
  en: { done: 'Done', decided: 'Decided', left: 'Left' },
  // ja:start
  ja: { done: 'できたこと', decided: '決まったこと', left: '残っていること' },
  // ja:end
};
// About a minute of reading. A full-width character counts as two, so the limits fit both languages.
const LINE_MAX = 160;
const TOTAL_MAX = 1000;
const LINES_MAX = 5;
const RECENT_SHOWN = 5;

const titles = SECTIONS.flatMap((key) => Object.values(SECTION_TITLES).map((words) => [words[key].toLowerCase(), key]));
const HEADING = new RegExp(`^(?:#{1,6}\\s*)?(?:\\*\\*)?(${titles.map(([word]) => word).join('|')})(?:\\*\\*)?\\s*[:\uff1a]?$`, 'i');
const ITEM = /^[-*]\s+(\S.*)$/;
const NOTHING = /^(nothing|none|\u306a\u3057)[.\u3002]?$/i;
const REF = /(?<![\w&])#\d+/g;
const widthOf = (text) => [...text.replace(REF, '').trim()].reduce((sum, ch) => sum + (ch.codePointAt(0) > 0x2e7f ? 2 : 1), 0);

// The sections of a body, and the lines that belong to none.
function read(body) {
  const sections = {};
  const stray = [];
  const repeated = [];
  let key = null;
  for (const line of String(body ?? '').split(/\r?\n/)) {
    const text = line.trim();
    if (!text) continue;
    const word = HEADING.exec(text)?.[1].toLowerCase();
    const item = ITEM.exec(line)?.[1].trim();
    if (word) {
      key = titles.find(([w]) => w === word)[1];
      if (sections[key]) repeated.push(key);
      sections[key] ??= [];
    } else if (item && key) sections[key].push(item);
    else stray.push(text);
  }
  return { sections, stray, repeated };
}

// Refuses what cannot be read at a glance, naming every reason at once.
export function summaryBody(body, lang = 'en') {
  const { sections, stray, repeated } = read(body);
  const words = SECTION_TITLES[/^ja\b/i.test(lang ?? '') ? 'ja' : 'en'];
  const problems = [];
  const empty = SECTIONS.filter((key) => !sections[key]?.length);
  if (empty.length) problems.push(`a heading and at least one "- " line for ${empty.map((k) => words[k]).join(', ')}`);
  if (repeated.length) problems.push('each heading only once');
  if (stray.length) problems.push(`every line under a heading to start with "- " (not: "${stray[0].slice(0, 40)}")`);
  let total = 0;
  for (const key of SECTIONS) {
    const lines = sections[key] ?? [];
    if (lines.length > LINES_MAX) problems.push(`at most ${LINES_MAX} lines under ${words[key]}`);
    lines.forEach((line, i) => {
      const at = `${words[key]} line ${i + 1}`;
      const width = widthOf(line);
      total += width;
      if (width > LINE_MAX) problems.push(`${at} to be shorter (${LINE_MAX / 2} Japanese or ${LINE_MAX} English characters)`);
      if (/\u3002(?!$)|[a-z)][.!?]\s+[A-Z]/.test(line)) problems.push(`${at} to be one sentence`);
      if (key === 'done' && !line.match(REF)) problems.push(`an issue number such as #12 in ${at}`);
      else if (!widthOf(line)) problems.push(`words, not only a number, in ${at}`);
    });
  }
  if (total > TOTAL_MAX) problems.push(`less text in all, to be read within a minute (${TOTAL_MAX / 2} Japanese or ${TOTAL_MAX} English characters)`);
  if (problems.length) throw new Error(`Not posted. The summary needs: ${problems.join('; ')}`);
  return SECTIONS.map((key) => [`**${words[key]}**`, ...sections[key].map((line) => `- ${line}`)].join('\n')).join('\n\n');
}

// The lines of a posted summary by section, or null when the three are not all there.
export function summaryParts(body) {
  const { sections } = read(body);
  if (!SECTIONS.every((key) => sections[key]?.length)) return null;
  return Object.fromEntries(SECTIONS.map((key) => [key, sections[key].map((line) => (NOTHING.test(line) ? '' : line)).filter(Boolean)]));
}

// The newest summary on a roadmap issue, and the issues finished after it (without one: the latest finished).
// comments: parsed ones, which carry a kind only when written with the user's own accounts.
// done: the issues that count as finished.
export function storyOf({ comments, roadmaps, done }) {
  const posted = comments.filter((c) => c.kind === 'summary' && roadmaps.includes(c.n))
    .sort((a, b) => b.at.localeCompare(a.at) || b.id - a.id);
  let summary = null;
  for (const c of posted) {
    const sections = summaryParts(c.body);
    if (!sections) continue;
    summary = { at: c.at, url: c.url, sections };
    break;
  }
  const since = done.filter((i) => i.closedAt && (!summary || Date.parse(i.closedAt) > Date.parse(summary.at)))
    .sort((a, b) => b.closedAt.localeCompare(a.closedAt));
  return { summary, issues: since.slice(0, RECENT_SHOWN).map((i) => ({ n: i.number, title: i.title ?? '', at: i.closedAt })), total: since.length };
}
