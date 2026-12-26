// Usage limits: what is left (from the file limits.mjs saves) and which limit has stopped work (from the records).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FILE, parseStored, WINDOWS } from '../limits.mjs';
import { LIFT_MARGIN_MS, LOW_LEFT, RECENT_MS } from './config.mjs';

// ---------- A limit that was hit ----------

// The record's line for a response refused at a usage limit, or null. Other API errors (overload, sign-in,
// network, brief throttling) are not one. Only the kind and the times are taken. The format is unofficial.
export function limitOfRow(row) {
  if (row?.type !== 'assistant' || row.isApiErrorMessage !== true || row.error !== 'rate_limit') return null;
  const q = row.quotaLimits;
  if (row.apiError !== 'usage_limit_reached' && q?.status !== 'rejected') return null;
  return {
    type: typeof q?.rateLimitType === 'string' && /^\w{1,40}$/.test(q.rateLimitType) ? q.rateLimitType : null,
    resetsAt: Number.isFinite(q?.resetsAt) && q.resetsAt > 0 ? q.resetsAt * 1000 : null,
    at: Date.parse(row.timestamp) || 0,
  };
}

// A response that was really given: it shows that work goes on.
export const isReply = (row) => row?.type === 'assistant' && row.isApiErrorMessage !== true &&
  typeof row.message?.model === 'string' && !row.message.model.startsWith('<');

// Whether a limit still stops work. replies: [{ repliedAt, model }] of every record. A later response lifts it
// (one of the same model, for a limit of one model), and so does its reset time.
export function holds(limit, replies, now) {
  if (!limit) return false;
  if (limit.resetsAt ? now >= limit.resetsAt : now - limit.at >= RECENT_MS) return false;
  const family = /opus|sonnet|haiku|fable/.exec(limit.type ?? '')?.[0];
  return !replies.some((r) => r.repliedAt > limit.at + LIFT_MARGIN_MS && (!family || r.model?.includes(family)));
}

// One entry per kind of limit in force. agents: with issue and replaced; main: the main conversations.
export function limitHits(agents, main, now) {
  const all = [...agents, ...main];
  const hits = new Map();
  for (const r of all) {
    if (!holds(r.limit, all, now)) continue;
    const hit = hits.get(r.limit.type) ?? { type: r.limit.type, resetsAt: null, at: 0, issues: [], pm: false };
    hit.resetsAt = Math.max(hit.resetsAt ?? 0, r.limit.resetsAt ?? 0) || null;
    hit.at = Math.max(hit.at, r.limit.at);
    if (main.includes(r)) hit.pm = true;
    else if (!r.replaced && !hit.issues.includes(r.issue)) hit.issues.push(r.issue);
    hits.set(r.limit.type, hit);
  }
  return [...hits.values()];
}

// ---------- What is left ----------

export function readStored(home) {
  if (!home) return null;
  try { return parseStored(readFileSync(join(home, FILE), 'utf8')); } catch { return null; }
}

// setup: 'none' (nothing has ever been saved), 'empty' (the status line runs, but no limits came) or 'ok'.
// A value whose reset time has passed is not shown; missing and reset say why one is not.
export function remainingOf(stored, now) {
  if (!stored) return { setup: 'none', windows: [], missing: [], reset: [] };
  const windows = WINDOWS.filter((name) => stored[name]?.resetsAt > now).map((kind) => {
    const { used, resetsAt, at } = stored[kind];
    const left = Math.floor(100 - used);
    return { kind, left, low: left <= LOW_LEFT, resetsAt, at };
  });
  return {
    setup: WINDOWS.some((name) => stored[name]) ? 'ok' : 'empty',
    windows,
    missing: WINDOWS.filter((name) => !stored[name]),
    reset: WINDOWS.filter((name) => stored[name] && stored[name].resetsAt <= now),
  };
}
