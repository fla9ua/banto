// Keeps the numbers of each agent (tokens, amounts, time) after Claude Code has deleted its record.
// One small JSON file per agent and repository, and one per main conversation and repository
// ("pm-" in front, so that an older version leaves it alone). Nothing else from a record is ever written.
import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

const VERSION = 1;
const WRITE_EVERY_MS = 30_000; // at most one write per agent in this time, except when it has ended
const MAX_BYTES = 16 * 1024 * 1024;
const STALE_TEMP_MS = 3600_000;
const NAME = /^(?:pm-)?[0-9a-f]{32}-[0-9a-f]{16}\.json$/;
const TEMP = /^\.(?:pm-)?[0-9a-f]{32}-[0-9a-f]{16}\.json\.\d+-[0-9a-f]+\.tmp$/;
const AGENT = /^[0-9a-f]{32}$/;
const RESPONSE = /^[0-9a-f]{20}$/;
const REPO = /^[\w.-]{1,100}\/[\w.-]{1,100}$/;
export const REPO_ID = /^[\w=+/-]{1,100}$/;
const MODEL = /^[\w.[\]-]{1,40}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const COUNTS = ['input', 'output', 'cacheRead', 'cacheWrite', 'cacheWrite1h'];

const hash = (text, length) => createHash('sha256').update(text).digest('hex').slice(0, length);

export const agentKey = (id) => hash(id, 32);

const count = (v) => (Number.isFinite(v) && v > 0 ? v : 0);

// Adds the usage of one line of a record to the responses seen so far.
export function addUsage(responses, message, model) {
  // One response spans several lines, so keep the larger value per id.
  const u = message.usage;
  const old = responses.get(message.id);
  const oneHour = count(u.cache_creation?.ephemeral_1h_input_tokens);
  const written = Math.max(count(u.cache_creation_input_tokens), oneHour + count(u.cache_creation?.ephemeral_5m_input_tokens));
  responses.set(message.id, {
    model,
    input: Math.max(old?.input ?? 0, count(u.input_tokens)),
    output: Math.max(old?.output ?? 0, count(u.output_tokens)),
    cacheRead: Math.max(old?.cacheRead ?? 0, count(u.cache_read_input_tokens)),
    cacheWrite: Math.max(old?.cacheWrite ?? 0, written),
    cacheWrite1h: Math.max(old?.cacheWrite1h ?? 0, oneHour),
    fast: old?.fast || u.speed === 'fast',
    us: old?.us || u.inference_geo === 'us',
    searches: Math.max(old?.searches ?? 0, count(u.server_tool_use?.web_search_requests)),
  });
}

export function mergeSpans(spans) {
  const merged = [];
  for (const [from, to] of [...spans].sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  return merged;
}

// The only way anything reaches the disk: each field is picked and checked here.
export function toFile({ agent, session, repo, repoId, issue, spans, usage }) {
  const models = new Map();
  for (const [key, row] of [...usage].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const model = MODEL.test(row.model) ? row.model : 'unknown';
    if (!models.has(model)) models.set(model, []);
    models.get(model).push([key, ...COUNTS.map((c) => row[c]), row.fast ? 1 : 0, row.us ? 1 : 0, row.searches, row.cost, row.checked]);
  }
  const merged = mergeSpans(spans);
  return {
    v: VERSION, ...(session ? { session } : { agent }), repo: REPO.test(repo) ? repo : null, repoId, ...(!session && { issue }),
    from: merged[0]?.[0] ?? null, to: merged.at(-1)?.[1] ?? null, spans: merged,
    models: Object.fromEntries([...models].sort((a, b) => (a[0] < b[0] ? -1 : 1))),
  };
}

const amount = (v) => Number.isFinite(v) && v >= 0;

// { data } for a file of this version, { other: true } for another version (left alone), or { broken: true }.
export function fromFile(text) {
  try {
    const file = JSON.parse(text);
    if (Number.isInteger(file?.v) && file.v !== VERSION) return { other: true };
    const { v, agent, session, repo, repoId, issue, spans, models } = file;
    const whose = session === undefined ? AGENT.test(agent) && Number.isInteger(issue) && issue > 0 : AGENT.test(session);
    const valid = v === VERSION && whose && REPO_ID.test(repoId) &&
      spans.every(([from, to]) => amount(from) && amount(to) && from <= to);
    if (!valid) return { broken: true };
    const usage = new Map();
    for (const [model, rows] of Object.entries(models)) {
      for (const [key, input, output, cacheRead, cacheWrite, cacheWrite1h, fast, us, searches, cost, checked] of rows) {
        const counts = [input, output, cacheRead, cacheWrite, cacheWrite1h, searches];
        if (!MODEL.test(model) || !RESPONSE.test(key) || !counts.every(amount) || !(cost === null || amount(cost)) || !DATE.test(checked)) return { broken: true };
        usage.set(key, { model, input, output, cacheRead, cacheWrite, cacheWrite1h, fast: !!fast, us: !!us, searches, cost, checked });
      }
    }
    return { data: { ...(session === undefined ? { agent, issue } : { session }), repo, repoId, spans, usage } };
  } catch {
    return { broken: true };
  }
}

export function createUsageStore(dir, { priceOf, checked, everyMs = WRITE_EVERY_MS, now = Date.now }) {
  const files = new Map(); // file name -> { stamp, data | other | broken }
  const pending = new Map(); // file name -> data not yet written
  const written = new Map(); // file name -> time of the last attempt
  const combined = new Map(); // file name -> { signature, data }
  let readFailed = false;
  let writeFailed = false;

  // A response that is saved keeps its amount; only one whose tokens have grown (or had no price) is priced again.
  function mergeRow(old, fresh) {
    const row = { ...fresh };
    for (const c of [...COUNTS, 'searches']) row[c] = Math.max(old?.[c] ?? 0, fresh[c] ?? 0);
    row.fast = !!(old?.fast || fresh.fast);
    row.us = !!(old?.us || fresh.us);
    const same = old && old.cost !== null && [...COUNTS, 'searches', 'fast', 'us'].every((c) => row[c] === old[c]);
    row.cost = same ? old.cost : priceOf(row);
    row.checked = same ? old.checked : checked;
    return row;
  }

  // Never smaller than what was there: a record that was cut short does not take anything away.
  function merge(old, fresh) {
    const usage = new Map(old?.usage);
    for (const [key, row] of fresh.usage) usage.set(key, mergeRow(usage.get(key), row));
    return { ...fresh, spans: mergeSpans([...(old?.spans ?? []), ...fresh.spans]), usage };
  }

  function read(name) {
    const path = join(dir, name);
    try {
      const info = statSync(path);
      const stamp = `${info.mtimeMs}:${info.size}:${info.ino}`;
      let file = files.get(name);
      if (file?.stamp !== stamp) {
        file = { stamp, ...(info.size > MAX_BYTES ? { broken: true } : fromFile(readFileSync(path, 'utf8'))) };
        files.set(name, file);
      }
      return file;
    } catch (e) {
      // Unreadable for now (permissions, being replaced): neither used nor overwritten.
      return e.code === 'ENOENT' ? null : { unreadable: true };
    }
  }

  function replace(name, text) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const temp = join(dir, `.${name}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`);
    try {
      const handle = openSync(temp, 'wx', 0o600);
      try {
        writeFileSync(handle, text);
        fsyncSync(handle);
      } finally {
        closeSync(handle);
      }
      for (let tries = 1; ; tries++) {
        try {
          return renameSync(temp, join(dir, name));
        } catch (e) {
          // Windows refuses for a moment while another process has the file open.
          if (tries >= 5 || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e;
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
        }
      }
    } catch (e) {
      try { unlinkSync(temp); } catch { /* never made */ }
      throw e;
    }
  }

  // Everything from reading to renaming is synchronous, so a signal cannot stop it halfway.
  function write(name) {
    const fresh = pending.get(name);
    const file = read(name);
    if (file?.other || file?.unreadable) return void pending.delete(name);
    const text = JSON.stringify(toFile(file?.data ? merge(file.data, fresh) : fresh));
    if (file?.data && text === JSON.stringify(toFile(file.data))) return void pending.delete(name);
    written.set(name, now());
    try {
      // A broken file is moved aside, not deleted.
      if (file?.broken) renameSync(join(dir, name), join(dir, `${name}.broken-${now()}`));
      replace(name, text);
      pending.delete(name);
      writeFailed = false;
    } catch {
      writeFailed = true;
    }
  }

  const fileName = (data, repoId) => `${data.session ? `pm-${data.session}` : data.agent}-${hash(repoId, 16)}.json`;

  // All saved files of one kind for one repository, by file name.
  function load(repoId, kind) {
    let names = [];
    try {
      names = readdirSync(dir);
      readFailed = false;
    } catch (e) {
      readFailed = e.code !== 'ENOENT';
    }
    // A file removed by hand is written again while its record lasts.
    for (const name of files.keys()) if (!names.includes(name)) files.delete(name);
    const saved = new Map();
    for (const name of names) {
      if (TEMP.test(name)) {
        try {
          if (now() - statSync(join(dir, name)).mtimeMs > STALE_TEMP_MS) unlinkSync(join(dir, name));
        } catch { /* gone or not ours to remove */ }
      }
      if (!NAME.test(name) || name.startsWith('pm-') !== (kind === 'session')) continue;
      const data = read(name)?.data;
      if (data?.repoId === repoId && name === fileName(data, repoId)) saved.set(name, data);
    }
    return saved;
  }

  // Merges what was read from records with what was saved, and saves what is new. kind says whose
  // numbers these are: an 'agent', or a main conversation ('session'). Returns the merged items and
  // the saved data that no record stands for any more.
  function sync({ repo, repoId }, kind, items) {
    const saved = load(repoId, kind);
    const found = items.map((item) => {
      const id = agentKey(item.id);
      const name = fileName({ [kind]: id }, repoId);
      const old = saved.get(name);
      saved.delete(name);
      const signature = [item.issue, repo, item.lastAt, item.usage.size, item.spans.length, item.spans.at(-1)?.[1], files.get(name)?.stamp].join();
      let data = combined.get(name)?.signature === signature ? combined.get(name).data : null;
      if (!data) {
        const usage = new Map([...item.usage].map(([response, row]) => [hash(response, 20), row]));
        const base = pending.has(name) ? merge(old, pending.get(name)) : old;
        data = merge(base, { [kind]: id, repo, repoId, issue: item.issue, spans: item.spans, usage });
        combined.set(name, { signature, data });
        if (data.spans.length || data.usage.size) pending.set(name, data);
      }
      if (pending.has(name) && (item.ended || !written.has(name) || now() - written.get(name) >= everyMs)) write(name);
      return { ...item, spans: data.spans, usage: data.usage };
    });
    return { found, gone: [...saved.values()] };
  }

  // An agent with a record keeps its history and activity; one without is made from its file.
  function combine(repo, agents) {
    const { found, gone } = sync(repo, 'agent', agents);
    return [...found, ...gone.map((data) => ({
      id: `saved-${data.agent}`, issue: data.issue, model: null, activity: null, history: [], ended: true, saved: true,
      lastAt: data.spans.at(-1)?.[1] ?? 0, spans: data.spans, usage: data.usage,
    }))];
  }

  function combineMain(repo, conversations) {
    const { found, gone } = sync(repo, 'session', conversations);
    return [...found, ...gone.map((data) => ({ id: `saved-${data.session}`, spans: data.spans, usage: data.usage }))];
  }

  return {
    combine,
    combineMain,
    flush: () => { for (const name of [...pending.keys()]) write(name); },
    failed: () => readFailed || writeFailed,
  };
}
