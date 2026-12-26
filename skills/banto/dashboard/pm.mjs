// The product manager's share: the main conversations that ran agents. Their records are
// <conversation>.jsonl beside <conversation>/subagents/. Only numbers and ids are kept in memory.
import { open, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { addUsage, agentKey, contextOf, mergeSpans } from './usage.mjs';
import { limitOfRow, isReply } from './quota.mjs';

const CHUNK_BYTES = 1024 * 1024;
const LINE_LIMIT = 32 * 1024 * 1024;
const IDLE_MS = 10 * 60_000; // as for agents: longer gaps do not count as time spent
// Only lines holding one of these are parsed: responses, launch results, and reports of agents.
const MARKS = ['"usage"', '"agentId"', 'task-notification', '"compact_boundary"', '"isApiErrorMessage"'].map((m) => Buffer.from(m));
// An agent is an Issue's agent when its brief names an issue branch. This must not depend on the
// repository: every dashboard has to cut a conversation at the same places.
const ISSUE_AGENT = /(?<![\w-])issue-\d+/;

export const newConversation = () => ({
  launches: new Map(), agents: new Map(), first: null, firstAt: 0, current: null,
  usage: new Map(), of: new Map(), open: null, lastAt: null, context: null, limit: null, repliedAt: 0, model: null,
});

// Each response belongs to the agent the conversation turned to last: launched, told something,
// or heard from. `current` is that agent's launch.
export function addMainRow(conv, row) {
  if (!row || typeof row !== 'object' || row.isSidechain) return conv;
  const report = row.type === 'attachment'
    ? row.attachment?.commandMode === 'task-notification' && row.attachment.prompt
    : row.type === 'user' && row.origin?.kind === 'task-notification' && row.message?.content;
  const reported = typeof report === 'string' && /<task-id>([\w-]+)<\/task-id>/.exec(report)?.[1];
  if (reported) conv.current = conv.agents.get(reported) ?? conv.current;

  if (row.subtype === 'compact_boundary') conv.context = null;
  const m = row.message;
  if (!m) return conv;
  const blocks = Array.isArray(m.content) ? m.content : [];
  if (row.type === 'user') {
    conv.open = null;
    const agentId = row.toolUseResult?.agentId;
    const launch = typeof agentId === 'string' && conv.launches.get(blocks.find((b) => b?.type === 'tool_result')?.tool_use_id);
    if (launch) {
      launch.agentId = agentId;
      conv.agents.set(agentId, launch);
      conv.current = launch;
    }
    return conv;
  }
  if (row.type !== 'assistant') return conv;

  const at = Date.parse(row.timestamp);
  const limit = limitOfRow(row);
  if (limit) conv.limit = limit;
  else if (isReply(row)) [conv.limit, conv.repliedAt, conv.model] = [null, at || conv.repliedAt, m.model];
  for (const call of blocks) {
    if (call?.type !== 'tool_use') continue;
    if ((call.name === 'Agent' || call.name === 'Task') && ISSUE_AGENT.test(call.input?.prompt ?? '')) {
      const launch = conv.launches.get(call.id) ?? { agentId: null };
      conv.launches.set(call.id, launch);
      if (!conv.first) [conv.first, conv.firstAt] = [launch, at || 0];
      conv.current = launch;
    } else {
      conv.current = conv.agents.get(call.input?.to ?? call.input?.task_id) ?? conv.current;
    }
  }
  if (!m.usage || typeof m.id !== 'string' || typeof m.model !== 'string' || m.model.startsWith('<') || !Number.isFinite(at)) return conv;
  const seen = conv.of.get(m.id);
  addUsage(conv.usage, m, m.model.split('\n')[0].slice(0, 40));
  const tokens = contextOf(conv.usage.get(m.id));
  if (tokens) conv.context = { tokens, at };
  if (!seen) {
    const from = conv.lastAt !== null && at - conv.lastAt <= IDLE_MS && at >= conv.lastAt ? conv.lastAt : at;
    conv.of.set(m.id, { launch: conv.current, from, at });
    conv.open = m.id;
  } else if (conv.open === m.id) {
    // One response spans several lines; a later line may be the one that turns to an agent.
    seen.launch = conv.current;
    seen.at = Math.max(seen.at, at);
  }
  conv.lastAt = Math.max(conv.lastAt ?? at, at);
  return conv;
}

// What one repository gets of the conversations. A response is looked at once however many records
// hold it, in an order that is the same for every repository, so no two repositories can both get it.
//   mine: agentKey() of this repository's agents. counted: ids already counted as an agent's.
export function mainUsageOf(conversations, { mine, counted = new Set(), now = Date.now() }) {
  const seen = new Set();
  return conversations.filter(([, c]) => c.first)
    .sort(([a, x], [b, y]) => x.firstAt - y.firstAt || (a < b ? -1 : a > b ? 1 : 0))
    .flatMap(([id, conv]) => {
      const usage = new Map();
      const spans = [];
      for (const [response, row] of conv.usage) {
        if (seen.has(response)) continue;
        seen.add(response);
        const { launch, from, at } = conv.of.get(response);
        // The newest response may still be about to launch an agent: it waits until that is known.
        if (counted.has(response) || (conv.open === response && now - at < IDLE_MS)) continue;
        // What came before the first agent led to it.
        const agentId = (launch ?? conv.first).agentId;
        if (!agentId || !mine.has(agentKey(`agent-${agentId}`))) continue;
        usage.set(response, { ...row });
        spans.push([from, at]);
      }
      return usage.size ? [{ id, usage, spans: mergeSpans(spans), context: conv.context }] : [];
    });
}

// Whether a limit stopped the main conversations that ran this repository's agents, and when they last answered.
export const mainLimitsOf = (conversations, mine) => conversations
  .filter(([, c]) => [...c.agents.keys()].some((id) => mine.has(agentKey(`agent-${id}`))))
  .map(([, { limit, repliedAt, model }]) => ({ limit, repliedAt, model }));

// Reads from offset to size. A half-written line waits for next time.
async function readMore(path, entry, size) {
  const file = await open(path, 'r');
  try {
    while (entry.offset < size) {
      const buf = Buffer.alloc(Math.min(CHUNK_BYTES, size - entry.offset));
      const { bytesRead } = await file.read(buf, 0, buf.length, entry.offset);
      if (!bytesRead) break;
      entry.offset += bytesRead;
      const data = Buffer.concat([entry.rest, buf.subarray(0, bytesRead)]);
      let start = 0;
      for (let end; (end = data.indexOf(10, start)) >= 0; start = end + 1) {
        const line = data.subarray(start, end);
        if (!MARKS.some((mark) => line.includes(mark))) continue;
        try { addMainRow(entry.conv, JSON.parse(line.toString('utf8'))); } catch { /* a line of another shape */ }
      }
      entry.rest = data.length - start > LINE_LIMIT ? Buffer.alloc(0) : Buffer.from(data.subarray(start));
    }
  } finally {
    await file.close();
  }
}

// Gives [conversation id, conversation] for every conversation that has agents, reading only what is new.
export function createMainReader(projectsDir) {
  const cache = new Map();
  const folders = async (path) => (await readdir(path, { withFileTypes: true }).catch(() => []))
    .filter((e) => e.isDirectory()).map((e) => e.name);

  async function scan() {
    const found = [];
    const seen = new Set();
    for (const project of await folders(projectsDir)) {
      for (const id of await folders(join(projectsDir, project))) {
        const path = join(projectsDir, project, `${id}.jsonl`);
        try {
          if (!(await stat(join(projectsDir, project, id, 'subagents'))).isDirectory()) continue;
          const info = await stat(path);
          let entry = cache.get(path);
          if (!entry || info.size < entry.offset) {
            entry = { offset: 0, rest: Buffer.alloc(0), conv: newConversation() };
            cache.set(path, entry);
          }
          if (entry.offset < info.size) await readMore(path, entry, info.size);
          seen.add(path);
          found.push([id, entry.conv]);
        } catch { /* no record, or removed while reading */ }
      }
    }
    for (const path of cache.keys()) if (!seen.has(path)) cache.delete(path);
    return found;
  }

  // One scan at a time, so that no record is read twice at once.
  let queue = Promise.resolve();
  return () => {
    const result = queue.then(scan);
    queue = result.catch(() => {});
    return result;
  };
}
