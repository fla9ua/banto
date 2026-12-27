// Reading agent records (an unofficial format: skip what cannot be read, and say when none can).
import { IDLE_MS, RECORD_CHARS, HISTORY_PER_AGENT, CHUNK_BYTES, LINE_LIMIT, HEAD_BYTES } from './config.mjs';
import { clip, issueOfBranch, pathAt, slashes, matchIssue } from './judge.mjs';
import { addUsage, contextOf } from './usage.mjs';
import { limitOfRow, isReply } from './quota.mjs';
import { newCommands, noteCall, noteResult, repeatedFailures } from './stuck.mjs';
import { open, readdir, stat, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const jsonLines = (text) => text.split('\n').flatMap((line) => {
  try { return line ? [JSON.parse(line)] : []; } catch { return []; }
});

// Takes the brief (the first user text) from the head of a record. Used only for matching, inside the server.
export function promptOf(head) {
  for (const row of jsonLines(head)) {
    if (row?.type !== 'user') continue;
    const c = row.message?.content;
    const text = typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b) => b?.type === 'text').map((b) => b.text).join('\n') : '';
    if (text) return text;
  }
  return null;
}

// An MCP tool is named mcp__<server>__<tool>; shown as "server: tool". A plugin's server is
// plugin_<plugin>_<server>, which can be split apart only when the two are the same word.
function mcpTool(name) {
  const [, server = '', tool] = /^mcp__(.+?)__(.+)$/.exec(name) ?? [];
  const short = server.replace(/^plugin_(.+)_\1$/, '$1').replace(/^(plugin_|claude_ai_)/, '');
  return short && tool ? `${short}: ${tool}` : name;
}

export function describeTool({ name, input } = {}) {
  if (typeof name !== 'string') return null;
  if (name.startsWith('mcp__')) return clip(mcpTool(name));
  if (name === 'Bash') return typeof input?.description === 'string' && input.description ? clip(input.description) : 'Bash';
  const file = input?.file_path ?? input?.notebook_path;
  return clip(typeof file === 'string' ? `${name} ${file.split(/[\\/]/).pop()}` : name);
}

// A rough kind of a tool call, from the tool's name alone; the page picks an icon by it.
export function kindOfTool(name) {
  if (String(name).startsWith('mcp__')) return 'mcp';
  if (name === 'Bash') return 'command';
  if (['Read', 'NotebookRead'].includes(name)) return 'read';
  if (['Edit', 'MultiEdit', 'Write', 'NotebookEdit'].includes(name)) return 'edit';
  if (['Grep', 'Glob', 'LS', 'ToolSearch', 'WebSearch', 'WebFetch'].includes(name)) return 'search';
  return 'other';
}

// What is accumulated for one agent as its record grows.
export const newRecord = () => ({
  model: null, activity: null, history: [], open: new Map(), usage: new Map(), spans: [], record: [], recordChars: 0, context: null, ended: false, handback: false, rows: 0, replies: 0, limit: null, repliedAt: 0, commands: newCommands(),
});

export function addRow(acc, row) {
  if (!row || typeof row !== 'object') return acc;
  acc.rows++;
  const at = Date.parse(row.timestamp);
  if (Number.isFinite(at)) {
    const span = acc.spans.at(-1);
    if (span && at - span[1] <= IDLE_MS) span[1] = Math.max(span[1], at);
    else acc.spans.push([at, at]);
  }
  // What was compacted away is not read again; the next response says the new size.
  if (row.subtype === 'compact_boundary') acc.context = null;
  const m = row.message;
  if (!m || (row.type !== 'assistant' && row.type !== 'user')) return acc;
  const blocks = Array.isArray(m.content) ? m.content : [];

  // The agent's own words and tool results, for matching only (never sent out).
  if (blocks.length) {
    const text = JSON.stringify(blocks).slice(-RECORD_CHARS);
    acc.record.push(text);
    acc.recordChars += text.length;
    while (acc.recordChars > RECORD_CHARS && acc.record.length > 1) acc.recordChars -= acc.record.shift().length;
  }

  if (row.type === 'user') {
    // A result closes its call: that is when the step finished.
    for (const block of blocks) {
      if (block?.type !== 'tool_result') continue;
      const step = acc.open.get(block.tool_use_id);
      if (step && Number.isFinite(at)) step.end = Math.max(at, step.at);
      // Only that it failed, never what the error said.
      if (step?.kind === 'mcp' && block.is_error === true) step.failed = true;
      acc.open.delete(block.tool_use_id);
      noteResult(acc.commands, block.tool_use_id, block.is_error === true);
    }
    const text = typeof m.content === 'string' ? m.content : blocks.find((b) => b?.type === 'text')?.text;
    // The result after a report, or an interruption mark, ends it. A new instruction resumes it.
    acc.ended = acc.handback || String(text ?? '').startsWith('[Request interrupted');
    acc.handback = false;
    return acc;
  }

  const model = typeof m.model === 'string' && !m.model.startsWith('<') ? clip(m.model, 40) : null;
  acc.replies++;
  // Stopped by a usage limit: not the end of the agent. The next real response clears it.
  const limit = limitOfRow(row);
  if (limit) {
    acc.limit = limit;
    acc.ended = false;
    return acc;
  }
  if (isReply(row)) {
    acc.limit = null;
    acc.repliedAt = at || acc.repliedAt;
  }
  acc.model = model ?? acc.model;
  acc.ended = m.stop_reason === 'end_turn' || m.stop_reason === 'stop_sequence';
  for (const call of blocks) {
    if (call?.type !== 'tool_use') continue;
    const text = describeTool(call);
    if (!text) continue;
    acc.activity = text;
    if (call.name === 'SubagentHandback') acc.handback = true;
    if (!Number.isFinite(at)) continue;
    const step = { at, text, kind: kindOfTool(call.name) };
    acc.history.push(step);
    if (typeof call.id !== 'string') continue;
    if (call.name === 'Bash' || call.name === 'PowerShell') noteCall(acc.commands, call.id, call.input?.command);
    // Calls that never get a result are dropped, oldest first.
    acc.open.set(call.id, step);
    if (acc.open.size > HISTORY_PER_AGENT) acc.open.delete(acc.open.keys().next().value);
  }
  if (acc.history.length > HISTORY_PER_AGENT) acc.history.splice(0, acc.history.length - HISTORY_PER_AGENT);
  if (model && m.usage && typeof m.id === 'string') {
    addUsage(acc.usage, m, model);
    acc.context = contextOf(acc.usage.get(m.id)) || acc.context;
  }
  return acc;
}

export function summarizeTail(tail) {
  const { model, activity } = jsonLines(tail).reduce(addRow, newRecord());
  return { model, activity };
}

async function readRange(path, start, length) {
  const file = await open(path, 'r');
  try {
    const buf = Buffer.alloc(length);
    const { bytesRead } = await file.read(buf, 0, length, start);
    return buf.toString('utf8', 0, bytesRead);
  } finally {
    await file.close();
  }
}

// Reads from offset to size and adds the complete lines. A half-written line waits for next time.
async function readMore(path, entry, size) {
  const file = await open(path, 'r');
  try {
    while (entry.offset < size) {
      const buf = Buffer.alloc(Math.min(CHUNK_BYTES, size - entry.offset));
      const { bytesRead } = await file.read(buf, 0, buf.length, entry.offset);
      if (!bytesRead) break;
      entry.offset += bytesRead;
      const data = Buffer.concat([entry.rest, buf.subarray(0, bytesRead)]);
      const cut = data.lastIndexOf(10);
      for (const row of jsonLines(data.toString('utf8', 0, cut + 1))) {
        try { addRow(entry.acc, row); } catch { /* a line of another shape */ }
      }
      entry.rest = data.length - cut - 1 > LINE_LIMIT ? Buffer.alloc(0) : Buffer.from(data.subarray(cut + 1));
    }
  } finally {
    await file.close();
  }
}

export function createAgentReader(projectsDir) {
  const cache = new Map();

  // context.records is set to why agents cannot be shown: 'missing', 'unreadable' or 'format'.
  async function scan(context) {
    const found = [];
    const tally = { files: 0, failed: 0, briefs: 0, unknown: 0, read: 0, silent: 0, dirs: 0 };
    const noteDir = (e) => { if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') tally.dirs++; return []; };
    const subdirs = async (path) => (await readdir(path, { withFileTypes: true }).catch(noteDir))
      .filter((e) => e.isDirectory()).map((e) => join(path, e.name));
    const seen = new Set();
    const paths = (context.worktrees ?? []).filter((w) => issueOfBranch(w.branch)).map((w) => w.path);
    context.records = null;
    const projects = await readdir(projectsDir, { withFileTypes: true }).catch((e) => {
      context.records = e.code === 'ENOENT' ? 'missing' : 'unreadable';
      return [];
    });
    for (const project of projects.filter((e) => e.isDirectory()).map((e) => join(projectsDir, e.name))) {
      for (const session of await subdirs(project)) {
        const dir = join(session, 'subagents');
        for (const name of await readdir(dir).catch(noteDir)) {
          if (!/^agent-.+\.jsonl$/.test(name)) {
            if (name.endsWith('.jsonl')) tally.unknown++;
            continue;
          }
          tally.files++;
          const path = join(dir, name);
          try {
            const info = await stat(path);
            seen.add(path);
            let entry = cache.get(path);
            if (!entry || info.size < entry.offset) {
              entry = { prompt: null, offset: 0, rest: Buffer.alloc(0), acc: newRecord() };
              cache.set(path, entry);
            }
            if (!entry.prompt) {
              const head = await readRange(path, 0, Math.min(info.size, HEAD_BYTES));
              entry.prompt = promptOf(head);
              // A file with no complete line yet is still being written, so it says nothing about the format.
              if (!entry.prompt && head.includes('\n')) tally.unknown++;
            }
            if (!entry.prompt) continue;
            tally.briefs++;
            // A record that cannot be about an issue of this repository is not read further.
            const known = context.matched?.get(path);
            if (!known && !/(?<![\w-])issue-\d+/.test(entry.prompt) && !paths.some((p) => pathAt(slashes(entry.prompt), p) < Infinity)) continue;
            if (entry.offset < info.size) await readMore(path, entry, info.size);
            const { acc } = entry;
            tally.read++;
            if (acc.rows >= 5 && !acc.replies) tally.silent++;
            const issue = matchIssue(entry.prompt, context, acc.record.join('\n')) ?? known;
            if (!issue) continue;
            context.matched?.set(path, issue);
            // Marked finished, with nothing written since, means it has ended.
            const metaPath = path.replace(/\.jsonl$/, '.meta.json');
            const meta = await readFile(metaPath, 'utf8').then(JSON.parse).catch(() => null);
            const finished = !!meta?.finished && info.mtimeMs <= (await stat(metaPath)).mtimeMs + 5000;
            found.push({
              id: name.slice(0, -6), issue, model: acc.model ?? meta?.model ?? null, activity: acc.activity,
              lastAt: Math.round(info.mtimeMs), ended: !acc.limit && (finished || acc.ended),
              limit: acc.limit, repliedAt: acc.repliedAt,
              open: acc.open.size > 0, failures: repeatedFailures(acc.commands),
              spans: acc.spans, usage: acc.usage, history: acc.history, context: acc.context,
            });
          } catch (e) {
            // Another shape, removed while reading, and so on.
            if (e.code !== 'ENOENT') tally.failed++;
          }
        }
      }
    }
    for (const path of cache.keys()) if (!seen.has(path)) cache.delete(path);
    if ((tally.files && tally.failed === tally.files) || (!tally.files && tally.dirs)) context.records = 'unreadable';
    else if ((!tally.briefs && tally.unknown) || (tally.read && tally.silent === tally.read)) context.records = 'format';
    return found;
  }

  // One scan at a time, so that no record is read twice at once.
  let queue = Promise.resolve();
  const read = (context) => {
    const result = queue.then(() => scan(context));
    queue = result.catch(() => {});
    return result;
  };
  // Ids of every response read from an agent's record, whichever repository it was for.
  read.responses = () => new Set([...cache.values()].flatMap((entry) => [...entry.acc.usage.keys()]));
  return read;
}
