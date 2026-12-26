// Comments the user sends from the dashboard: the only thing it writes to GitHub.
import { SIGNED_OUT } from '../gh.mjs';

export const TEXT_MAX = 2000;
const KEPT = 200;
// Text with Banto's mark could pass for a comment of Claude's.
const MARK = /<!--\s*banto:/i;

// The number and the text of a request, and the page's id for it; or { error }.
export function parseAnswer({ n, text, id, ...rest } = {}) {
  if (Object.keys(rest).length || !Number.isSafeInteger(n) || n < 1 || typeof text !== 'string' || !/^[\w-]{16,64}$/.test(id ?? '')) return { error: 'invalid' };
  const body = text.replace(/\r\n?/g, '\n').replace(/^\uFEFF/, '').trim();
  if (!body || body.length > TEXT_MAX || /[\u0000-\u0008\u000b-\u001f]/.test(body)) return { error: 'invalid' };
  return MARK.test(body) ? { error: 'mark' } : { n, text: body, id };
}

// Why a post failed. Only "unsure" leaves open whether the comment is there.
export function failureOf(e) {
  if (SIGNED_OUT.includes(e.kind)) return 'auth';
  if (e.kind === 'gh-missing') return 'missing';
  if (e.kind === 'gh-timeout') return 'unsure';
  const status = /HTTP (4\d\d)/.exec(e.message)?.[1];
  if (!status) return 'unsure';
  return status === '403' ? 'forbidden' : status === '404' ? 'notfound' : 'rejected';
}

// Runs each request once: the same id again gets the first one's result.
export function createOnce() {
  const done = new Map();
  return (key, what, task) => {
    const known = done.get(key);
    if (known) return known.what === what ? known.result : Promise.resolve({ error: 'invalid' });
    const result = task();
    done.set(key, { what, result });
    if (done.size > KEPT) done.delete(done.keys().next().value);
    return result;
  };
}
