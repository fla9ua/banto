// Collection: GitHub, git and the records.
import { fetchComments, parseComment, createReviewReader, needsOlderMark, markBefore, startOf, postComment } from '../comments.mjs';
import { storyOf } from '../story.mjs';
import { runGh, SIGNED_OUT } from '../gh.mjs';
import { failureOf } from './answer.mjs';
import { MAIN_WAIT_MS, COMMENTS_MS, POST_MS, COMMENTS_DAYS, VIEW_MS, ISSUE_LIMIT, ACTIVE_MS, HISTORY_SHOWN, CLOSED_LIMIT, COUNTS_MS, WARM_MS } from './config.mjs';
import { clip, parseWorktrees, issueOfBranch, slashes } from './judge.mjs';
import { createMainReader, mainUsageOf, mainLimitsOf } from './pm.mjs';
import { usageOf, costOf, costPartsOf, PRICES_CHECKED } from './prices.mjs';
import { createAgentReader } from './records.mjs';
import { quietAfter, trackCi } from './stuck.mjs';
import { shares, buildState } from './state.mjs';
import { countsArgs, parseCounts, isDone, buildTotals } from './totals.mjs';
import { REPO_ID, agentKey } from './usage.mjs';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname, basename } from 'node:path';

export const exec = (cmd, args, cwd, options) => (cmd === 'gh' ? runGh(args, { cwd, ...options }) : new Promise((ok, fail) => {
  execFile(cmd, args, { cwd, timeout: 30_000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
    if (!err) return ok(stdout);
    const error = new Error(clip(stderr || err.message, 200));
    if (err.code === 'ENOENT' && (!cwd || existsSync(cwd))) error.kind = `${cmd}-missing`;
    fail(error);
  });
}));

// What the page needs to word an error: a kind, and the tool's own message as the detail.
const errorOf = (e) => ({ kind: e.kind ?? 'other', detail: e.message });

const ISSUE_FIELDS = 'number,title,state,stateReason,labels,blockedBy,body,closedAt,updatedAt,url';
const PR_FIELDS = 'number,title,state,headRefName,headRefOid,isDraft,statusCheckRollup,mergedAt,createdAt,closingIssuesReferences,updatedAt,url,baseRefName';

// Claude Code keeps its records under CLAUDE_CONFIG_DIR when that is set.
export const projectsDirOf = (env = process.env) => join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects');

export function createCollector({ repo, run = exec, projectsDir = projectsDirOf(), readAgents = createAgentReader(projectsDir), readMain = createMainReader(projectsDir), mainWaitMs = MAIN_WAIT_MS, store = null, saves = () => true, countsMain = () => true, readsComments = () => true, showsLimits = () => true, owner = process.env.BANTO_OWNER, commentsMs = COMMENTS_MS, postMs = POST_MS }) {
  // Comments stay in memory only.
  const comments = new Map();
  let self = null;
  let commentsFrom = null;
  let readReviews = null;
  let commentsWindow = null;
  let olderMark; // not looked for yet
  let commentsAt = 0;
  const matched = new Map();
  const ciFailed = new Map(); // pull request -> the commits CI has failed on in a row
  let ciRepeats = new Set();
  const saving = () => !!store && saves(github.id);
  let ready = false;
  const github = { issues: [], prs: [], at: null, error: null, id: null, name: null, url: null, public: false, remaining: null };
  let viewedAt = 0;
  let local = { worktrees: [], agents: [], error: null, records: null };
  let localBranches = [];
  let main = []; // the main conversations' share, from the last finished read
  let mainScan = null;
  let mainLimits = [];
  let mainContext = null; // the size of the main conversation that answered last; never saved
  let mainReading = true;
  let prHeads = null; // branch names of pull requests, for saving before a page has asked GitHub
  const parents = new Set();

  // A repository counts as private unless GitHub says it is public.
  async function refreshView() {
    const view = await run('gh', ['repo', 'view', '--json', 'id,nameWithOwner,url,visibility'], repo).then(JSON.parse).catch(() => null);
    github.public = view?.visibility === 'PUBLIC';
    if (!view?.nameWithOwner) return;
    github.name = view.nameWithOwner;
    // Unlike the name, the id stays the same when a repository is renamed.
    github.id = REPO_ID.test(view.id ?? '') ? view.id : null;
    github.url = /^https:\/\//.test(view.url) ? view.url : null;
    viewedAt = Date.now();
  }

  // The least that saving needs from GitHub: which repository this is, and its pull requests' branches
  // (an agent's branch may be gone by now). What a page has already fetched is used instead.
  async function identify() {
    if (!github.id) await refreshView();
    if (!github.id || prHeads || github.at !== null) return;
    prHeads = await run('gh', ['pr', 'list', '--state', 'all', '--limit', '50', '--json', 'headRefName'], repo)
      .then((s) => JSON.parse(s).map((p) => p.headRefName)).catch(() => null);
  }

  // Only what changed since the last look is asked for.
  async function refreshComments() {
    if (Date.now() - commentsAt < commentsMs) return;
    const gh = (args) => run('gh', args, repo);
    self ??= await gh(['api', 'user', '--jq', '.login']).then((s) => s.trim());
    commentsFrom ??= commentsWindow = `${new Date(Date.now() - COMMENTS_DAYS * 86_400_000).toISOString().slice(0, 19)}Z`;
    for (const raw of await fetchComments(gh, { since: commentsFrom })) {
      const c = parseComment(raw, { owner: owner || self, self });
      if (c) comments.set(c.id, c);
      else comments.delete(raw?.id);
      if (raw?.updated_at > commentsFrom) commentsFrom = raw.updated_at;
    }
    readReviews ??= createReviewReader({ since: commentsWindow });
    const open = new Map(github.prs.filter((p) => p.state === 'OPEN').map((p) => [p.number, p.updatedAt]));
    await readReviews(gh, { open, known: comments, who: { owner: owner || self, self } });
    if (olderMark === undefined && needsOlderMark([...comments.values()])) {
      olderMark = await markBefore(gh, { before: commentsWindow, who: { owner: owner || self, self } });
    }
    commentsAt = Date.now();
  }

  // Calls that overlap share one reading.
  let githubTurn = null;
  const refreshGithub = () => (githubTurn ??= readGithub().finally(() => { githubTurn = null; }));

  async function readGithub() {
    try {
      if (Date.now() - viewedAt > VIEW_MS) await refreshView();
      // Asking for rate_limit does not use up the quota.
      github.remaining = await run('gh', ['api', 'rate_limit', '--jq', '.resources.graphql.remaining'], repo)
        .then((s) => (s.trim() ? Number(s) : null)).catch(() => null);
      if (github.remaining === 0) {
        // Signed out, this quota reads as zero too.
        await run('gh', ['api', 'user', '--jq', '.login'], repo)
          .catch((e) => { if (SIGNED_OUT.includes(e.kind) || e.kind === 'gh-refresh') throw e; });
        throw Object.assign(new Error('GraphQL rate limit exhausted'), { kind: 'rate' });
      }
      const issues = JSON.parse(await run('gh', ['issue', 'list', '--state', 'all', '--limit', String(ISSUE_LIMIT), '--json', ISSUE_FIELDS], repo));
      const prs = JSON.parse(await run('gh', ['pr', 'list', '--state', 'all', '--limit', '50', '--json', PR_FIELDS], repo));
      Object.assign(github, { issues, prs, at: Date.now() });
      ciRepeats = trackCi(ciFailed, prs);
      await refreshComments();
      github.error = null;
    } catch (e) {
      github.error = errorOf(e);
    }
  }

  async function refreshWorktree(w) {
    const git = (...args) => run('git', ['--no-optional-locks', '-C', w.path, ...args], repo);
    const [log, status] = await Promise.all([git('log', '-1', '--format=%cI%n%s'), git('status', '--porcelain')]);
    const [at, subject = ''] = log.split('\n');
    return { path: w.path, branch: w.branch, at, subject, dirty: status.split('\n').filter(Boolean).length };
  }

  // The first read of long conversations takes a while, so it goes on behind the screen.
  async function refreshMain(agents, waitMs) {
    if (!countsMain(github.id)) {
      main = [];
      mainContext = null;
      mainLimits = [];
      mainReading = true; // for when it is turned on
      return;
    }
    mainScan ??= readMain().catch(() => []).finally(() => { mainScan = null; });
    let timer;
    const conversations = await Promise.race([mainScan, ...(Number.isFinite(waitMs) ? [new Promise((ok) => { timer = setTimeout(ok, waitMs, null); })] : [])]);
    clearTimeout(timer);
    if (!conversations || !countsMain(github.id)) return;
    const mine = new Set(agents.map((a) => (a.saved ? a.id.slice('saved-'.length) : agentKey(a.id))));
    mainLimits = mainLimitsOf(conversations, mine);
    main = mainUsageOf(conversations, { mine, counted: readAgents.responses?.() });
    mainContext = main.map((c) => c.context).filter(Boolean).sort((a, b) => b.at - a.at)[0] ?? null;
    if (saving() && github.id) main = store.combineMain({ repo: github.name, repoId: github.id }, main);
    mainReading = false;
  }

  // wait: how long to wait for the main conversations.
  async function refreshLocal(wait = mainWaitMs) {
    const withGithub = github.at !== null;
    try {
      const all = parseWorktrees(await run('git', ['worktree', 'list', '--porcelain'], repo)).filter((w) => !w.prunable);
      const worktrees = (await Promise.all(all.filter((w) => issueOfBranch(w.branch))
        .map((w) => refreshWorktree(w).catch(() => null)))).filter(Boolean);
      localBranches = (await run('git', ['for-each-ref', '--format=%(refname:short)', 'refs/heads'], repo)).split('\n');
      // Strings that point at this repository. Folders that held worktrees are remembered after cleanup.
      for (const w of all) {
        const parent = dirname(w.path);
        if (issueOfBranch(w.branch) && !`${repo}/`.startsWith(`${parent}/`)) parents.add(`${parent.replace(/^\/private\//, '/')}/`);
      }
      const evidence = [repo, slashes(repo).replace(slashes(homedir()), '~'), github.name].filter(Boolean);
      const branches = [...localBranches, ...all.map((w) => w.branch), ...github.prs.map((p) => p.headRefName), ...(prHeads ?? [])].filter(Boolean);
      const context = { worktrees: all, branches: [...new Set(branches)], evidence: [...evidence, ...parents], matched };
      let agents = await readAgents(context).catch(() => {
        context.records = 'unreadable';
        return [];
      });
      // Until GitHub has said which repository this is, nothing is saved or shown from saved files.
      if (saving() && github.id) agents = store.combine({ repo: github.name, repoId: github.id }, agents);
      local = { worktrees, agents, error: null, records: context.records ?? null };
      await refreshMain(agents, wait);
    } catch (e) {
      local = { ...local, error: errorOf(e) };
    }
    // Once a local check has run with GitHub data in place, notifications have a baseline.
    ready ||= withGithub;
  }

  const name = () => github.name ?? basename(repo);

  // An agent's history: times and tool call descriptions only. A step without a result is running
  // while its agent is; otherwise only its start is known.
  function history(n, kind) {
    const all = local.agents.filter((a) => a.issue === n)
      .flatMap((a) => {
        const running = !a.ended && !a.limit && Date.now() - a.lastAt < quietAfter(a);
        return (a.history ?? []).map(({ at, end, text, kind, failed }) => ({
          at, ...(end !== undefined ? { end } : running && { running }), text, kind, ...(failed && { failed }), model: a.model,
        }));
      })
      // Running steps first, then newest first by when they finished.
      .sort((a, b) => !!b.running - !!a.running || (b.end ?? b.at) - (a.end ?? a.at));
    // MCP calls can be asked for alone: the latest entries of all kinds may hold few of them.
    const mcp = all.filter((e) => e.kind === 'mcp');
    const list = kind === 'mcp' ? mcp : all;
    // saved: some of this issue's agents are known only by their numbers.
    return { total: list.length, mcp: mcp.length, entries: list.slice(0, HISTORY_SHOWN), saved: local.agents.some((a) => a.issue === n && a.saved) };
  }

  // GitHub is asked only when the summary is opened, and what it said is used again for a while.
  let counted = null; // { at, promise }
  async function fetchCounts() {
    if (!github.name) return { counts: null };
    const counts = await run('gh', countsArgs(github.name), repo).then(parseCounts).catch(() => null);
    const listed = github.issues.filter(isDone).length;
    // Days are counted from the list; when it is short of the total, ask for the closed issues alone.
    const closed = counts && counts.done > listed
      ? await run('gh', ['issue', 'list', '--state', 'closed', '--search', 'sort:updated-desc', '--limit', String(CLOSED_LIMIT), '--json', 'number,title,state,stateReason,labels,closedAt'], repo)
        .then(JSON.parse).catch(() => undefined)
      : undefined;
    return { counts, closed };
  }

  // Until the records and the comments have been read once, amounts would come out too small and a summary
  // would seem to be missing. With no page open nothing else may be reading, so this starts it.
  let warmedAt = 0;
  let warming = null;
  function warm() {
    if (warming || Date.now() - warmedAt < WARM_MS) return;
    warmedAt = Date.now();
    warming = (commentsAt ? Promise.resolve() : refreshGithub()).then(() => refreshLocal(Infinity)).finally(() => { warming = null; });
  }

  async function totals(timeZone) {
    const reading = !ready || (mainReading && countsMain(github.id));
    if (reading || !commentsAt) warm();
    if (github.at !== null && (!counted || Date.now() - counted.at > COUNTS_MS)) {
      const asked = counted = { at: Date.now(), promise: fetchCounts() };
      // A failure is asked again next time.
      asked.promise.then(({ counts }) => { if (!counts && counted === asked) counted = null; });
    }
    const { counts, closed } = github.at === null ? { counts: null } : await counted.promise;
    // What a setting has just turned off is left out at once, before the next local read.
    const [countingMain, kept] = [countsMain(github.id), saving()];
    const { tied, pm } = shares(github.issues, local.agents.filter((a) => kept || !a.saved), countingMain ? main : []);
    return {
      ...buildTotals({ issues: github.issues.filter((i) => !i.labels?.some((l) => l.name === 'roadmap')), prs: github.prs, closed, agents: tied, pm, counts, timeZone }, { usageOf, costOf, costPartsOf }),
      reading,
      failed: !!github.error && (reading || !commentsAt),
      repoUrl: github.url,
      story: commentsAt ? storyOf({
        comments: [...comments.values()],
        roadmaps: github.issues.filter((i) => i.labels?.some((l) => l.name === 'roadmap')).map((i) => i.number),
        done: (closed ?? github.issues).filter(isDone),
      }) : null,
      pmReading: mainReading && countingMain,
      countingMain,
      pricesChecked: PRICES_CHECKED,
      saving: kept,
      records: local.records,
    };
  }

  const snapshot = () => ({
    repo: name(),
    github: github.name ? { name: github.name, url: github.url, public: github.public } : null,
    ready,
    loaded: github.at !== null,
    githubError: github.error,
    localError: local.error,
    records: local.records,
    saving: saving(),
    saveFailed: saving() && store.failed(),
    countingMain: countsMain(github.id),
    ...buildState({ issues: github.issues, prs: github.prs, worktrees: local.worktrees, agents: local.agents, ciRepeats, main: countsMain(github.id) ? main : [], mainReading: mainReading && countsMain(github.id), pmContext: countsMain(github.id) ? mainContext : null, comments: [...comments.values()], olderMark, readsComments: readsComments(github.id),
      mainLimits: countsMain(github.id) ? mainLimits : [],
      showLimits: showsLimits(github.id) }),
  });

  // Whose name a comment sent from here would carry, and why one cannot be sent (null: it can).
  function answerer() {
    const other = !!owner && !!self && owner.toLowerCase() !== self.toLowerCase();
    const blocked = SIGNED_OUT.includes(github.error?.kind) ? 'signin' : !self || !github.name || !github.at ? 'loading' : other ? 'account' : null;
    // Until Banto has written here, comments are not taken as instructions (see startOf).
    return { login: self, owner: other ? owner : null, blocked, begun: !!startOf([...comments.values()], olderMark) };
  }

  // Posts the user's comment on an open issue or pull request. Returns { url } or { error }.
  async function post(n, text) {
    if (![...github.issues, ...github.prs].some((i) => i.number === n && i.state === 'OPEN')) return { error: 'closed' };
    const gh = (args, options) => run('gh', args, repo, options);
    // gh may have switched accounts since the page showed one.
    let login;
    try {
      login = (await gh(['api', 'user', '--jq', '.login'])).trim();
    } catch (e) {
      return { error: SIGNED_OUT.includes(e.kind) ? 'auth' : 'unreachable' };
    }
    if (login !== self) {
      self = login;
      return { error: 'account' };
    }
    let made = null;
    try {
      const out = await postComment((args, options) => gh(args, { ...options, timeoutMs: postMs }), { repo: github.name, n, body: text });
      made = JSON.parse(out);
    } catch (e) {
      // Output that cannot be read after a success still means it was posted.
      if (!(e instanceof SyntaxError)) return { error: failureOf(e) };
    }
    // Shown as answered without waiting for the next look at GitHub.
    const c = made && parseComment(made, { owner: owner || self, self });
    if (c) comments.set(c.id, c);
    return { url: c?.url || null };
  }

  // While signed out, keep looking often, so that the page comes back soon after signing in.
  const githubDelay = () => (!SIGNED_OUT.includes(github.error?.kind) && github.remaining !== null && github.remaining < 500 ? 120_000 : 15_000);

  return { refreshGithub, refreshLocal, snapshot, answerer, post, totals, history, name, githubDelay, githubAt: () => github.at, identify, identity: () => (github.id ? { id: github.id, name: github.name } : null) };
}
