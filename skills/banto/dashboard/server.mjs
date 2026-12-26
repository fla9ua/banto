#!/usr/bin/env node
// Local dashboard for Banto progress. It reads GitHub and the local repositories. The one thing it writes to
// GitHub is a comment the user sends from the page (answer.mjs). On this computer it writes only to Banto's own
// folder: the numbers of each agent (usage.mjs), the settings (../settings.mjs) and the key that lets the user's
// browser write (access.mjs).
// Usage: node server.mjs [repository-path...] [--port 4777] [--open] [--save-dir DIR | --no-save]
import { homeOf } from '../settings.mjs';
import { loadKey } from './access.mjs';
import { exec } from './collect.mjs';
import { PORT_TRIES, PRODUCT, PROBE_MS } from './config.mjs';
import { storeKey, settingsLink, createDashboard } from './http.mjs';
import { PAGE_FILES, SERVER_FILES } from './served.mjs';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { get } from 'node:http';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import util from 'node:util';

export function listen(server, port) {
  return new Promise((ok, fail) => {
    const attempt = (p) => {
      const onError = (e) => (e.code === 'EADDRINUSE' && p < 65535 && p < port + PORT_TRIES ? attempt(p + 1) : fail(e));
      server.once('error', onError);
      server.listen(p, '127.0.0.1', () => {
        server.off('error', onError);
        ok(server.address().port);
      });
    };
    attempt(port);
  });
}

// ---------- Startup ----------

const MESSAGES = {
  en: {
    started: (url) => `${PRODUCT} dashboard: ${url}`,
    repos: 'Repositories: ',
    stop: 'Press Ctrl+C to stop',
    saving: (dir) => `Time, tokens and amounts are saved in: ${dir}`,
    notSaving: 'Saving is off: no numbers are written',
    link: (url) => `To change settings or send answers on the page, open this link (it works once, within an hour): ${url}`,
    first: 'No settings yet. The starting values are in effect.',
    running: (url) => `${PRODUCT} dashboard is already running: ${url}`,
    older: (url) => `An older version of the dashboard is still running at ${url}. Stop that process.`,
    port: '--port must be a number from 0 to 65535',
    usage: (detail) => `Invalid arguments: ${detail}`,
    notRepo: (path) => `Not a Git repository: ${path}`,
    noGit: 'Git was not found. Install it and make sure it is on your PATH.',
    failed: (detail) => `Could not start the dashboard: ${detail}`,
  },
  // ja:start
  ja: {
    started: (url) => `${PRODUCT} ダッシュボード: ${url}`,
    repos: '対象: ',
    stop: '終了は Ctrl+C',
    saving: (dir) => `所要時間・トークン・金額の保存先: ${dir}`,
    notSaving: '保存はオフです(数字を書き込みません)',
    link: (url) => `画面で設定を変えたり答えを送ったりするには、このリンクを開いてください(1回だけ、1時間以内): ${url}`,
    first: '設定はまだありません。最初の値で動いています。',
    running: (url) => `${PRODUCT} ダッシュボードは起動済みです: ${url}`,
    older: (url) => `古い版のダッシュボードが ${url} で動いています。そのプロセスを終了してください。`,
    port: '--port は 0 から 65535 の数で指定してください',
    usage: (detail) => `引数が正しくありません: ${detail}`,
    notRepo: (path) => `Gitのリポジトリではありません: ${path}`,
    noGit: 'Gitが見つかりません。インストールして、PATHを通してください。',
    failed: (detail) => `ダッシュボードを起動できません: ${detail}`,
  },
  // ja:end
};
export { MESSAGES };

// The terminal language follows the POSIX locale variables; Windows without them uses the system locale.
export function terminalLanguage(env = process.env, platform = process.platform, system = () => Intl.DateTimeFormat().resolvedOptions().locale) {
  const locale = env.LC_ALL || env.LC_MESSAGES || env.LANG || (platform === 'win32' ? system() : '');
  return /^ja(?![a-z])/i.test(locale) ? 'ja' : 'en';
}

// Where the numbers are saved, or null when saving is off. Arguments come before the environment.
export function saveDirOf(values = {}, env = process.env) {
  if (values['no-save'] || (!values['save-dir'] && env.BANTO_NO_SAVE)) return null;
  const dir = values['save-dir'] || env.BANTO_SAVE_DIR || join(homeOf(env), 'usage');
  return resolve(dir.replace(/^~(?=$|[\\/])/, homedir()));
}

// Whether saving was decided at launch. BANTO_SAVE_DIR only names the folder, so the setting still counts.
export function fixedOf(values = {}, env = process.env) {
  if (saveDirOf(values, env) === null) return { save_numbers: false };
  return values['save-dir'] ? { save_numbers: true } : {};
}

export const openCommand = (platform, url) => {
  if (platform === 'darwin') return ['open', [url]];
  // "start" is built into cmd; its first quoted argument is a window title, so pass an empty one.
  if (platform === 'win32') return ['cmd', ['/c', 'start', '', url]];
  return ['xdg-open', [url]];
};

// Reads /whoami from a local port. Anything that is not a Banto dashboard gives null.
const probe = (port) => new Promise((ok) => {
  const req = get({ host: '127.0.0.1', port, path: '/whoami' }, (res) => {
    let body = '';
    res.on('data', (chunk) => {
      body += chunk;
      if (body.length > 64 * 1024) req.destroy();
    });
    res.on('end', () => {
      try {
        const info = JSON.parse(body);
        ok(res.statusCode === 200 && info.app === PRODUCT && Array.isArray(info.repos) ? { ...info, port } : null);
      } catch {
        ok(null);
      }
    });
  });
  const timer = setTimeout(() => req.destroy(), PROBE_MS);
  req.on('error', () => {});
  req.on('close', () => {
    clearTimeout(timer);
    ok(null);
  });
});

// Looks where listen() could have put a dashboard for a server that already shows all these repositories.
// Returns { url } for the same version, { older } for another version, or {}.
export async function findRunning(port, ids, version, places) {
  if (!port) return {};
  const ports = Array.from({ length: PORT_TRIES + 1 }, (_, i) => port + i).filter((p) => p <= 65535);
  const found = (await Promise.all(ports.map(probe))).filter((s) => s && ids.every((id) => s.repos.includes(id)));
  const link = (s) => {
    const at = s.repos.indexOf(ids[0]);
    return `http://127.0.0.1:${s.port}/${at ? `?repo=${at}` : ''}`;
  };
  // A server of this version that saves elsewhere (or not at all) is neither reused nor called older.
  const same = found.find((s) => s.version === version && s.store === storeKey(places));
  if (same) return { url: link(same) };
  const older = found.find((s) => s.version !== version);
  return older ? { older: link(older) } : {};
}

const lf = (s) => s.replace(/\r\n?/g, '\n');

// Identifies the code on disk, so that an updated plugin does not defer to the old server.
export const codeVersion = () => createHash('sha256')
  .update([...SERVER_FILES, ...PAGE_FILES].map((f) => lf(readFileSync(new URL(f, import.meta.url), 'utf8'))).join('\0'))
  .digest('hex').slice(0, 16);

// Terminal columns of a label; CJK characters take two.
const columns = (text) => [...text].reduce((n, c) => n + (c.codePointAt(0) > 0x2e7f ? 2 : 1), 0);

async function main(msg) {
  let values;
  let positionals;
  try {
    ({ values, positionals } = util.parseArgs({
      allowPositionals: true,
      options: {
        port: { type: 'string', default: '4777' }, open: { type: 'boolean', default: false },
        'save-dir': { type: 'string' }, 'no-save': { type: 'boolean', default: false },
      },
    }));
  } catch (e) {
    throw new Error(msg.usage(e.message));
  }
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(msg.port);
  const repos = [];
  const ids = [];
  for (const arg of positionals.length ? positionals : ['.']) {
    const target = resolve(arg);
    const git = async (cwd, ...args) => (await exec('git', args, cwd)).trim();
    const repo = await git(target, 'rev-parse', '--show-toplevel')
      .catch((e) => { throw new Error(e.kind === 'git-missing' ? msg.noGit : msg.notRepo(target)); });
    if (repos.includes(repo)) continue;
    repos.push(repo);
    // The shared Git directory is the same from every worktree of a repository.
    ids.push(resolve(repo, await git(repo, 'rev-parse', '--git-common-dir')));
  }
  const open = (url) => {
    if (values.open) execFile(...openCommand(process.platform, url), () => {});
  };
  const version = codeVersion();
  const saveDir = saveDirOf(values);
  const places = { saveDir, home: homeOf(), fixed: fixedOf(values) };
  const running = await findRunning(port, ids, version, places);
  if (running.url) {
    console.log(msg.running(running.url));
    try { console.log(msg.link(settingsLink(loadKey(places.home), running.url))); } catch { /* the page says it is view only */ }
    return open(running.url);
  }
  const dashboard = createDashboard({ repos, ids, version, ...places });
  const actual = await listen(dashboard.server, port)
    .catch((e) => { throw new Error(msg.failed(e.message)); });
  // Write what is still waiting before stopping.
  for (const [signal, number] of [['SIGINT', 2], ['SIGTERM', 15], ['SIGHUP', 1]]) {
    // A second signal ends it at once; writes are atomic, so nothing is left half done.
    process.once(signal, () => dashboard.finish().finally(() => process.exit(128 + number)));
  }
  const url = `http://127.0.0.1:${actual}/`;
  console.log(`${msg.started(url)}\n${msg.repos}${repos.join(`\n${' '.repeat(columns(msg.repos))}`)}\n${saveDir && (places.fixed.save_numbers ?? dashboard.settings.value('save_numbers')) ? msg.saving(saveDir) : msg.notSaving}`);
  if (!dashboard.settings.read().exists) console.log(msg.first);
  const link = dashboard.link(url);
  if (link) console.log(msg.link(link));
  console.log(msg.stop);
  if (running.older) console.log(msg.older(running.older));
  open(url);
}

// Older versions have no import.meta.main; say so instead of doing nothing.
if (import.meta.main === undefined) {
  console.error(`The ${PRODUCT} dashboard needs Node.js 22.18+ or 24.2+ (this is ${process.versions.node}).`);
  process.exitCode = 1;
} else if (import.meta.main) {
  main(MESSAGES[terminalLanguage()]).catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
