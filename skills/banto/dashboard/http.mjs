// Serving: the page, its files, and the requests.
import { rulesView } from '../rules.mjs';
import { openSettings, change, viewOf } from '../settings.mjs';
import { loadKey, createAccess, ticketFor } from './access.mjs';
import { createOnce, parseAnswer } from './answer.mjs';
import { projectsDirOf, createCollector } from './collect.mjs';
import { IMPORT_MS, PRODUCT, PRODUCT_URL, LAST_SAVE_MS } from './config.mjs';
import { createMainReader } from './pm.mjs';
import { costOf, PRICES_CHECKED } from './prices.mjs';
import { createAgentReader } from './records.mjs';
import { PAGE_FILES } from './served.mjs';
import { createUsageStore } from './usage.mjs';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';

// Only while a page is open: schedule the next run after the last one ends (no overlap).
function poller(task, delay, wanted) {
  let timer = null;
  let running = false;
  let lastRun = 0;
  async function tick() {
    timer = null;
    running = true;
    lastRun = Date.now();
    try { await task(); } finally { running = false; }
    if (wanted()) timer = setTimeout(tick, delay());
  }
  return {
    start() {
      if (!running && !timer) timer = setTimeout(tick, Math.max(0, lastRun + delay() - Date.now()));
    },
    stop() {
      clearTimeout(timer);
      timer = null;
    },
  };
}

// Scripts and styles come only from the files below, so nothing written into the page can run.
export const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const TYPES = { html: 'text/html', css: 'text/css', js: 'text/javascript' };

// The page's files by the address they are served at. A request only looks an address up here.
const loadPage = () => new Map(PAGE_FILES.map((name) => [name === 'index.html' ? '/' : `/${name}`, {
  type: TYPES[name.split('.').at(-1)],
  body: readFileSync(new URL(name, import.meta.url), 'utf8').replace(/\r\n?/g, '\n').replaceAll('{{product}}', PRODUCT).replaceAll('{{productUrl}}', PRODUCT_URL),
}]));

// Where a server saves and what was fixed at launch, without telling the folders.
export const storeKey = ({ saveDir = null, home = null, fixed = {} } = {}) => (saveDir || home
  ? createHash('sha256').update(JSON.stringify([saveDir && resolve(saveDir), home && resolve(home), fixed])).digest('hex').slice(0, 16) : '');

// repos are only those given at startup; the page can choose them by number only.
// ids, version and saveDir let a later start recognize this server (see findRunning).
// Nothing is saved unless saveDir is given. home holds the settings and the key; without it nobody can change settings.
// fixed holds settings given at launch ({ save_numbers: false }), which come before the file.
export function createDashboard({ repo, repos = [repo], ids = repos, version = '', saveDir = null, home = null, fixed = {}, importMs = IMPORT_MS, ...options }) {
  const page = loadPage();
  const settings = openSettings(home);
  let key = null;
  try { key = home && loadKey(home); } catch { /* the page is then view only */ }
  const access = createAccess(key);
  const saves = (repoId) => fixed.save_numbers ?? settings.value('save_numbers', repoId);
  // Until the repository is known, one that has it turned off could be this one.
  const countsMain = (repoId) => settings.value('count_main', repoId) && (!!repoId || !settings.anyRepo('count_main', false));
  const readsComments = (repoId) => settings.value('comment_decisions', repoId);
  const showsLimits = (repoId) => settings.value('show_limits', repoId);
  const store = saveDir ? createUsageStore(saveDir, { priceOf: costOf, checked: PRICES_CHECKED, allowed: ({ repoId, session }) => saves(repoId) && (!session || countsMain(repoId)) }) : null;
  const readAgents = createAgentReader(options.projectsDir ?? projectsDirOf());
  const readMain = createMainReader(options.projectsDir ?? projectsDirOf());
  const clients = new Set();
  const send = (res, event, data) => res.write(`event: ${event}\ndata: ${data}\n\n`);

  const targets = repos.map((path, id) => {
    const collector = createCollector({ ...options, repo: path, readAgents, readMain, store, saves, countsMain, readsComments, showsLimits });
    const viewers = new Set();
    let last = null;
    let rev = ''; // names what `last` holds, so that a page can tell whether it shows it
    const list = () => targets.map((t) => t.collector.name());
    const message = (json) => JSON.stringify({ ...JSON.parse(json), repos: list(), repoId: id, rev, githubAt: collector.githubAt() });
    function publish() {
      // The stamp tells an open settings screen that something else has changed the file.
      const json = JSON.stringify({
        ...collector.snapshot(), settings: settings.read().stamp,
        // While it is off, nobody reads an answer written on GitHub, so the page does not ask for one.
        answering: readsComments(collector.identity()?.id),
        answer: answerOf(collector),
      });
      if (json === last) return;
      last = json;
      rev = createHash('sha256').update(json).digest('hex').slice(0, 16);
      const data = message(json);
      for (const res of viewers) send(res, 'state', data);
    }
    // Check only the repository a page has selected.
    const wanted = () => viewers.size > 0;
    const localPoll = poller(async () => { await collector.refreshLocal(); publish(); }, () => options.localMs ?? 3000, wanted);
    const githubPoll = poller(async () => {
      await collector.refreshGithub();
      publish();
      for (const res of viewers) send(res, 'tick', JSON.stringify({ githubAt: collector.githubAt() }));
    }, () => options.githubMs ?? collector.githubDelay(), wanted);

    function watch(res) {
      if (last) send(res, 'state', message(last));
      viewers.add(res);
      clients.add(res);
      localPoll.start();
      githubPoll.start();
      res.on('close', () => {
        viewers.delete(res);
        clients.delete(res);
        if (!wanted()) {
          localPoll.stop();
          githubPoll.stop();
        }
      });
    }
    // The state for a page that shows another one, or null when it shows the latest.
    const missed = (shown) => (last && shown !== rev ? message(last) : null);
    // Records are deleted after a while, so they are saved even when nobody is looking.
    async function collect() {
      await collector.identify();
      await collector.refreshLocal(Infinity);
    }
    return { collector, watch, missed, collect, wanted, publish };
  });

  // The settings come before what the collector knows. A repository not yet known could be one that has it off.
  function answerOf(collector) {
    const id = collector.identity()?.id;
    const on = (name) => settings.value(name, id) && (!!id || !settings.anyRepo(name, false));
    const mine = collector.answerer();
    const off = !on('answer_here') ? 'off' : !on('comment_decisions') ? 'comments' : null;
    return { ...mine, blocked: off ?? mine.blocked };
  }
  const once = createOnce();
  async function sendAnswer(body, target) {
    const { n, text, id, error } = parseAnswer(body);
    if (error) return { error };
    const { blocked } = answerOf(target.collector);
    if (blocked) return { error: blocked };
    const result = await once(id, JSON.stringify([targets.indexOf(target), n, text]), () => target.collector.post(n, text));
    target.publish();
    return result;
  }
  const STATUS = { invalid: 400, mark: 400, off: 409, comments: 409, signin: 409, loading: 409, account: 409, closed: 409 };

  function redeemed(ticket, port) {
    const pageKey = access.redeem(String(ticket), port);
    // The link opens the settings, so the user has now seen them.
    if (pageKey) try { settings.start(); } catch { /* the screen says why it cannot save */ }
    return pageKey;
  }
  // Only a known setting, a value it can have, and the repository the page shows.
  function writeSetting({ key: name, value, scope, ...rest }, repo) {
    const fail = (kind) => { throw Object.assign(new Error(kind), { kind }); };
    if (Object.keys(rest).length || !['all', 'repo'].includes(scope)) fail('invalid');
    if (Object.hasOwn(fixed, name)) fail('fixed');
    if (scope === 'repo' && !repo) fail('repo');
    settings.update((data) => change(data, { key: name, value, repo: scope === 'repo' ? repo : null }));
  }

  async function handle(req, res) {
    const headers = {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Resource-Policy': 'same-origin',
    };
    const reply = (code, type, body, extra) => res.writeHead(code, { ...headers, 'Content-Type': `${type}; charset=utf-8`, ...extra }).end(body);
    if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(req.headers.host ?? '')) return reply(403, 'text/plain', 'forbidden host');
    const [path, query] = req.url.split('?');
    const writable = ['/settings', '/unlock', '/answer'].includes(path);
    if (req.method !== 'GET' && !(req.method === 'POST' && writable)) return reply(405, 'text/plain', 'method not allowed', { Allow: writable ? 'GET, POST' : 'GET' });
    const file = page.get(path);
    if (file) return reply(200, file.type, file.body, { 'Content-Security-Policy': CSP });
    if (path === '/whoami') return reply(200, 'application/json', JSON.stringify({ app: PRODUCT, version, repos: ids, store: storeKey({ saveDir, home, fixed }), run: access.run }));
    const json = (code, body) => reply(code, 'application/json', JSON.stringify(body), code >= 400 ? { Connection: 'close' } : {});
    if (path === '/unlock' && req.method === 'POST') {
      const { body, refused } = await access.accept(req, { open: true });
      if (refused) return json(refused[0], { error: refused[1] });
      const pageKey = redeemed(body.ticket, req.socket.localPort);
      return pageKey ? json(200, { key: pageKey }) : json(403, { error: 'locked' });
    }
    if (!['/events', '/state', '/history', '/settings', '/totals', '/answer'].includes(path)) return reply(404, 'text/plain', 'not found');
    const params = new URLSearchParams(query);
    const id = params.get('repo') ?? '0';
    const target = /^\d+$/.test(id) ? targets[Number(id)] : undefined;
    if (!target) return reply(404, 'text/plain', 'not found');
    if (path === '/settings') {
      const repo = target.collector.identity();
      const view = (proven) => {
        const { data, problem } = settings.read();
        return { repo: repo?.name ?? null, problem, usable: access.usable, unlocked: proven, items: viewOf(data, repo?.id, fixed), rules: rulesView(repos[Number(id)], { home, data }) };
      };
      if (req.method === 'GET') return json(200, view(access.proven(req)));
      const { body, refused } = await access.accept(req);
      if (refused) return json(refused[0], { error: refused[1] });
      try {
        writeSetting(body, repo);
      } catch (e) {
        return json(e.kind === 'invalid' ? 400 : 409, { error: e.kind ?? 'failed' });
      }
      for (const t of targets) t.publish();
      return json(200, view(true));
    }
    if (path === '/answer') {
      if (req.method !== 'POST') return reply(405, 'text/plain', 'method not allowed', { Allow: 'POST' });
      const { body, refused } = await access.accept(req);
      if (refused) return json(refused[0], { error: refused[1] });
      const result = await sendAnswer(body, target);
      return result.error ? json(STATUS[result.error] ?? 502, { error: result.error }) : json(200, result);
    }
    if (path === '/state') {
      const state = target.missed(params.get('rev'));
      return state ? reply(200, 'application/json', state) : res.writeHead(204, headers).end();
    }
    if (path === '/history') return reply(200, 'application/json', JSON.stringify(target.collector.history(Number(params.get('n')), params.get('kind'))));

    if (path === '/totals') return reply(200, 'application/json', JSON.stringify(await target.collector.totals(params.get('tz'))));

    res.writeHead(200, { ...headers, 'Content-Type': 'text/event-stream; charset=utf-8' });
    res.write('retry: 2000\n\n');
    target.watch(res);
  }
  // A failed request, such as one cut off halfway, must not end the server.
  const server = createServer((req, res) => handle(req, res).catch(() => {
    if (res.headersSent) res.destroy();
    else res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'close' }).end('failed');
  }));

  const collect = async (list) => {
    for (const target of list) await target.collect().catch(() => {});
  };
  // Once more before stopping: read what is new, then write everything still waiting.
  async function finish() {
    if (!store) return;
    await Promise.race([collect(targets), new Promise((ok) => setTimeout(ok, LAST_SAVE_MS).unref())]);
    store.flush();
  }

  if (store) {
    let timer = null;
    let closed = false;
    // An open page reads the records itself.
    const save = async () => {
      await collect(targets.filter((target) => !target.wanted()));
      if (!closed) timer = setTimeout(save, importMs).unref();
    };
    server.once('listening', save);
    server.once('close', () => {
      closed = true;
      clearTimeout(timer);
      store.flush();
    });
  }

  // The link that lets a browser change settings and send answers, or null when there is no key.
  const link = (url) => key && settingsLink(key, url);
  return { server, clients, finish, link, settings };
}

// The ticket sits behind the #, which browsers do not send, and the page takes it out of the address at once.
export const settingsLink = (key, url) => `${url}#settings&key=${ticketFor(key, Number(new URL(url).port))}`;
