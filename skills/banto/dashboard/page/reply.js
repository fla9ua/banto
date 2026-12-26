// Comments sent from the page.
// ---------- Comments sent from here ----------
import { REPO, el, icon, external } from './base.js';
import { t } from './language.js';
import { state, render } from './main.js';
import { pageKey, send, setupPath } from './settings.js';

// What is being written, by issue. Kept in memory only, apart from the elements, so that updates never lose it.
export const drafts = new Map();
const draftOf = (n) => drafts.get(n) ?? drafts.set(n, { text: '', id: null, sending: false, note: null }).get(n);
const replyNodes = new Map();
let unlocked = null; // whether the server accepts this browser's key
export const setUnlocked = (value) => { unlocked = value; };

export const openQuestion = (n) => state.decisions.find((r) => r.n === n && r.state === 'asked' && r.question);
// A pull request that waits for the owner's review takes comments too. An open question comes first.
export const openReview = (n) => (openQuestion(n) ? null : state.issues.find((i) => i.n === n && i.review)?.pr);
export const asksOwner = (n) => !!(openQuestion(n) || openReview(n));
// Where the comment goes, and its page on GitHub.
function targetOf(n) {
  const asked = openQuestion(n);
  const issue = state.issues.find((i) => i.n === n);
  const review = openReview(n);
  return {
    n: asked?.thread ?? review?.n ?? n,
    review: !!review,
    url: asked?.url ?? review?.url ?? state.decisions.find((r) => r.n === n)?.url ?? issue?.url ?? '',
    // What pressing each choice puts in the box.
    choices: (asked?.choices ?? []).map((c) => t.reply.choice(c.n, c.text.replace(/[.\u3002]$/, ''))),
    closed: !issue || issue.status === 'done' || issue.status === 'dropped',
  };
}
// Why nothing can be sent now, or null.
const blockerOf = (target) => state.answer.blocked
  ?? (target.closed ? 'closed' : unlocked === null ? 'loading' : unlocked ? null : 'locked');

export async function checkKey() {
  if (!(await pageKey)) unlocked = false;
  else {
    try {
      const { ok, data } = await send(setupPath);
      if (ok) unlocked = data.unlocked;
    } catch { return; } // asked again when the connection is back
  }
  if (state) render();
}

function drawReplies() {
  for (const node of replyNodes.values()) if (node.isConnected) node.draw();
}

async function sendReply(n) {
  const d = draftOf(n);
  const target = targetOf(n);
  if (d.sending || !d.text.trim() || blockerOf(target)) return;
  d.sending = true;
  d.note = null;
  // The same id until the server has answered, so that a lost answer cannot post twice.
  d.id ??= crypto.randomUUID();
  drawReplies();
  try {
    const { ok, data } = await send(`/answer?repo=${REPO}`, JSON.stringify({ n: target.n, text: d.text, id: d.id }));
    d.id = null;
    if (ok) {
      d.text = '';
      d.note = { sent: true, url: data.url ?? target.url };
    } else {
      if (data.error === 'locked') unlocked = false;
      d.note = { error: data.error, url: target.url };
    }
  } catch {
    d.note = { error: 'offline', url: target.url };
  }
  d.sending = false;
  render();
}

// One box per issue and place, made once and then only updated.
export function replyNode(where, n) {
  const key = `${where}:${n}`;
  if (replyNodes.has(key)) return replyNodes.get(key);
  const say = t.reply;
  const node = el('div', 'reply');
  const choices = el('div', 'choices');
  choices.setAttribute('role', 'group');
  choices.setAttribute('aria-label', say.choices);
  const input = el('textarea');
  input.rows = where === 'list' ? 2 : 3;
  input.maxLength = 2000;
  input.autocomplete = 'off';
  input.dataset.key = `reply-${n}`;
  const to = el('p', 'note');
  to.id = `reply-to-${where}-${n}`;
  const tell = el('p', 'note', say.tell);
  tell.id = `reply-tell-${where}-${n}`;
  const question = el('p', 'question');
  const background = el('p', 'background');
  const rest = el('p', 'note');
  const reasons = el('dl');
  const limit = el('p', 'note muted', say.limit);
  limit.id = `reply-limit-${where}-${n}`;
  input.setAttribute('aria-describedby', `${tell.id} ${to.id} ${limit.id}`);
  const notBegun = el('p', 'note s-owner', say.notBegun);
  const button = el('button', 'btn', icon('send'), say.send);
  button.type = 'submit';
  button.dataset.key = `send-${n}`;
  const form = el('form', '', tell, input, to, limit, notBegun, button);
  const why = el('p', 'note');
  const status = el('p', 'note');
  status.setAttribute('role', 'status');
  const link = el('p', 'note');
  node.append(question, background, rest, choices, reasons, form, why, status, link);

  const edit = (text) => {
    Object.assign(draftOf(n), { text, id: null, note: null });
    drawReplies();
  };
  input.addEventListener('input', () => edit(input.value));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    sendReply(n);
  });
  // A choice replaces the one chosen before and keeps the words added after it.
  const choose = (text) => {
    const d = draftOf(n);
    if (d.sending || blockerOf(targetOf(n))) return;
    const before = targetOf(n).choices.find((c) => d.text.startsWith(c));
    edit((before ? text + d.text.slice(before.length) : d.text ? `${text} ${d.text}` : text).slice(0, input.maxLength));
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  };

  node.draw = () => {
    const d = draftOf(n);
    const target = targetOf(n);
    const blocked = blockerOf(target);
    // In the list, the box goes away once answered; the detail pane always offers a further word.
    const wanted = where === 'detail' || asksOwner(n) || !!d.text || d.sending;
    // What has been written stays in sight even when it cannot be sent.
    form.hidden = !wanted || (!!blocked && !d.text);
    const asked = openQuestion(n);
    // All of it is text from GitHub, so it goes in as text only.
    const sig = JSON.stringify([asked?.question, asked?.background, asked?.more, asked?.url, asked?.choices, asked?.recommend, asked?.why, asked?.need]);
    if (choices.sig !== sig) {
      choices.sig = sig;
      question.hidden = !asked?.question;
      question.textContent = asked?.question ?? '';
      background.hidden = !asked?.background;
      background.textContent = asked?.background ?? '';
      const cut = asked?.more ? external(asked.url, say.rest) : null;
      if (cut) cut.dataset.key = `rest-${n}`;
      rest.hidden = !cut;
      rest.replaceChildren(...(cut ? [cut] : []));
      choices.hidden = !target.choices.length;
      choices.replaceChildren(...target.choices.map((text, k) => {
        const c = asked.choices[k];
        const name = el('b', '', `${c.n}. ${c.text}`, c.n === asked.recommend ? el('span', 'tag', say.recommended) : null);
        const b = el('button', 'btn', name, c.result ? el('span', '', c.result) : null);
        b.type = 'button';
        b.dataset.key = `choice-${n}-${k}`;
        b.addEventListener('click', () => choose(text));
        return b;
      }));
      const said = [[say.reason, asked?.why], [say.need, asked?.need]].filter(([, text]) => text);
      reasons.hidden = !said.length;
      reasons.replaceChildren(...said.flatMap(([name, text]) => [el('dt', '', name), el('dd', '', text)]));
    }
    for (const b of choices.children) b.setAttribute('aria-disabled', !!blocked);
    // Said only where nothing was asked, and only when the comment will be read.
    tell.hidden = !!asked || target.review || !state.answer.begun || !!blocked;
    const label = target.review ? say.change(target.n) : say.label(target.n);
    input.setAttribute('aria-label', label);
    input.placeholder = label;
    if (input.value !== d.text) input.value = d.text;
    input.readOnly = d.sending;
    to.textContent = state.answer.login ? say.to(target.n, state.answer.login) : '';
    notBegun.hidden = state.answer.begun;
    button.setAttribute('aria-disabled', !!blocked || d.sending || !d.text.trim());

    const reason = !wanted || !blocked || blocked === 'loading' ? ''
      : blocked === 'account' ? say.why.account(state.answer.owner, state.answer.login) : say.why[blocked];
    why.hidden = !reason;
    why.textContent = reason;
    const result = d.sending ? say.sending : !d.note ? '' : d.note.sent ? say.sent : say.failed[d.note.error] ?? say.failed.other;
    const resultSig = JSON.stringify([result, d.note?.url]);
    if (status.sig !== resultSig) {
      status.sig = resultSig;
      status.className = d.note && !d.note.sent ? 'note s-owner' : 'note';
      const there = d.note?.url ? external(d.note.url, t.onGitHub) : null;
      if (there) there.dataset.key = `result-${n}`;
      status.replaceChildren(...[result, there && ' ', there].filter(Boolean));
    }
    // The way to GitHub is at hand, unless the result just above already offers it.
    const way = target.review ? t.reviewLink(target.n) : openQuestion(n) && state.answering && blocked && blocked !== 'loading' ? t.answerLink : t.onGitHub;
    link.hidden = !target.url || !!d.note?.url || (where === 'list' && !openQuestion(n));
    const linkSig = JSON.stringify([target.url, way]);
    if (link.sig !== linkSig) {
      link.sig = linkSig;
      const a = external(target.url, way);
      a.dataset.key = `answer-${n}`;
      link.replaceChildren(a);
    }
  };
  replyNodes.set(key, node);
  return node;
}
// Puts a box into its slot without moving one that is already there, which would take the focus away.
export function mount(slot, node) {
  if (slot.firstChild !== node) slot.replaceChildren(...(node ? [node] : []));
}
