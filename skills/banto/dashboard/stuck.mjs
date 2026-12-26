// Whether a running agent looks stuck, from times and counts alone. The thresholds are in config.mjs.
// A command is kept only as a hash, in memory, to tell whether it is the same one again.
import { createHash } from 'node:crypto';
import { ACTIVE_MS, QUIET_MS, QUIET_CALL_MS, REPEATED_FAILURES, FAILURE_RECENT, CI_FAILED_HEADS, COMPARED_ISSUES, OVER_TIMES, OVER_MS, OVER_COST } from './config.mjs';
import { ciState } from './judge.mjs';
import { median } from './totals.mjs';

const KEPT = 100;
const trim = (map) => { if (map.size > KEPT) map.delete(map.keys().next().value); };

export const newCommands = () => ({ calls: new Map(), failed: new Map(), results: 0 });

export function noteCall(commands, id, command) {
  if (typeof command !== 'string') return;
  commands.calls.set(id, createHash('sha256').update(command).digest('base64'));
  trim(commands.calls);
}

// A success clears the command's count; other commands in between do not.
export function noteResult(commands, id, failed) {
  const hash = commands.calls.get(id);
  if (!hash) return;
  commands.calls.delete(id);
  commands.results++;
  const count = commands.failed.get(hash)?.count ?? 0;
  commands.failed.delete(hash);
  if (failed) commands.failed.set(hash, { count: count + 1, last: commands.results });
  trim(commands.failed);
}

// How often the command failing the most has failed, if often enough and lately enough to report; else 0.
export function repeatedFailures({ failed, results }) {
  const most = Math.max(0, ...[...failed.values()].filter((f) => results - f.last < FAILURE_RECENT).map((f) => f.count));
  return most >= REPEATED_FAILURES ? most : 0;
}

// How long this agent's record may stop growing. open: a tool call has no result yet.
export const quietAfter = ({ limit, open }) => (limit ? ACTIVE_MS : open ? QUIET_CALL_MS : QUIET_MS);

// Follows the open pull requests' CI, and returns those that failed on several commits in a row.
// seen is kept by the caller: a running check changes nothing, a passing one starts over.
export function trackCi(seen, prs) {
  const open = new Set();
  for (const p of prs) {
    if (p.state !== 'OPEN') continue;
    open.add(p.number);
    const ci = ciState(p.statusCheckRollup);
    if (ci === 'success') seen.delete(p.number);
    if (ci === 'failure') seen.set(p.number, (seen.get(p.number) ?? new Set()).add(p.headRefOid));
  }
  for (const n of seen.keys()) if (!open.has(n)) seen.delete(n);
  return new Set([...seen].filter(([, heads]) => heads.size >= CI_FAILED_HEADS).map(([n]) => n));
}

// Issues are alike when the same model did most of their work: harder ones are given to a larger model.
const kindOf = (usage) => [...(usage?.models ?? [])].sort((a, b) => (b.cost ?? 0) - (a.cost ?? 0))[0]?.model;

// The usual time and cost of each kind, from finished issues. A kind with too few of them has none.
export function typicalOf(items) {
  const kinds = new Map();
  for (const { status, usage } of items) {
    const kind = status === 'done' && kindOf(usage);
    if (kind) kinds.set(kind, [...(kinds.get(kind) ?? []), usage]);
  }
  return new Map([...kinds].filter(([, list]) => list.length >= COMPARED_ISSUES).map(([kind, list]) => {
    const costs = list.filter((u) => u.cost !== null && !u.unpriced).map((u) => u.cost);
    return [kind, { time: median(list.map((u) => u.activeMs)), cost: costs.length >= COMPARED_ISSUES ? median(costs) : null }];
  }));
}

export function overOf(usage, typical) {
  const usual = typical.get(kindOf(usage));
  if (!usual) return null;
  const over = (why, value, mid, least) => (mid > 0 && value >= OVER_TIMES * mid && value - mid >= least
    ? { why, ratio: Math.round((value / mid) * 10) / 10 } : null);
  return over('time', usage.activeMs, usual.time, OVER_MS) ?? (usage.cost !== null ? over('cost', usage.cost, usual.cost, OVER_COST) : null);
}

// The one reason to give for an agent, the most pressing first.
export function stuckOf({ since = null, failures = 0, ci = false, over = null }) {
  if (since !== null) return { why: 'quiet', since };
  if (failures) return { why: 'fail', count: failures };
  if (ci) return { why: 'ci' };
  return over;
}

const ORDER = ['quiet', 'fail', 'ci', 'time', 'cost'];
export const mostImportant = (reasons) => reasons.filter(Boolean).sort((a, b) => ORDER.indexOf(a.why) - ORDER.indexOf(b.why))[0] ?? null;
