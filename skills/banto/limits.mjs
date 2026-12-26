#!/usr/bin/env node
// Keeps what is used of the usage limits, from the data Claude Code hands its status line, and runs the user's
// own status line command with the same input. Self-contained on purpose: a copy in ~/.banto outlives plugin updates.
//   node limits.mjs [-- 'COMMAND']
// Only percentages and times are saved, to limits.json. Whatever goes wrong, the command still runs.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { constants, homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FILE = 'limits.json';
export const WINDOWS = ['five_hour', 'seven_day'];
const RESTAMP_MS = 60_000; // an unchanged value gets a new time of receipt only this often
const BEHIND_MS = 10 * 60_000; // for this long, older data (from an idle session) does not replace newer

const windowOf = (used, resetsAt, at) => ([used, resetsAt, at].every(Number.isFinite) && used >= 0 && resetsAt > 0
  ? { used: Math.min(used, 100), resetsAt, at } : null);

// The saved file, or null when it cannot be read.
export function parseStored(text) {
  let data;
  try { data = JSON.parse(text); } catch { return null; }
  if (data?.v !== 1 || !Number.isFinite(data.seenAt)) return null;
  const kept = { v: 1, seenAt: data.seenAt };
  for (const name of WINDOWS) {
    const w = windowOf(data[name]?.used, data[name]?.resetsAt, data[name]?.at);
    if (w) kept[name] = w;
  }
  return kept;
}

// What to save after input (the status line's JSON), or null when there is nothing to write.
export function nextStored(old, input, now) {
  let data;
  try { data = JSON.parse(input); } catch { return null; }
  if (!data || typeof data !== 'object') return null;
  const next = { ...old, v: 1, seenAt: now };
  let changed = !old;
  for (const name of WINDOWS) {
    const raw = data.rate_limits?.[name];
    const got = windowOf(raw?.used_percentage, raw?.resets_at * 1000, now);
    if (!got) continue;
    const had = old?.[name];
    const age = had ? now - had.at : Infinity;
    if (age < BEHIND_MS && (got.resetsAt < had.resetsAt || (got.resetsAt === had.resetsAt && got.used < had.used))) continue;
    if (age < RESTAMP_MS && got.resetsAt === had.resetsAt && got.used === had.used) continue;
    next[name] = got;
    changed = true;
  }
  // With no value yet, seenAt is what tells "set up, nothing received" from "not set up".
  if (!changed && !WINDOWS.some((name) => next[name]) && now - old.seenAt >= RESTAMP_MS) changed = true;
  return changed ? next : null;
}

function save(input, env = process.env, now = Date.now()) {
  let temp;
  try {
    const home = resolve((env.BANTO_HOME || join(homedir(), '.banto')).replace(/^~(?=$|[\\/])/, homedir()));
    const path = join(home, FILE);
    let old = null;
    try { old = parseStored(readFileSync(path, 'utf8')); } catch { /* not there yet */ }
    const next = nextStored(old, input, now);
    if (!next) return;
    mkdirSync(home, { recursive: true, mode: 0o700 });
    temp = join(home, `.${FILE}.${process.pid}.tmp`);
    writeFileSync(temp, `${JSON.stringify(next)}\n`, { mode: 0o600, flag: 'wx' });
    renameSync(temp, path);
  } catch {
    try { if (temp) unlinkSync(temp); } catch { /* never made */ }
  }
}

// One argument is the command as the settings held it; several are quoted and joined.
export function commandOf(args) {
  if (args.length < 2) return args[0] ?? '';
  return args.map((a) => (/^[\w@%+=:,./~-]+$/.test(a) ? a : `'${a.replaceAll("'", "'\\''")}'`)).join(' ');
}

// The shell Claude Code itself uses: sh, and on Windows Git Bash when it runs us, PowerShell otherwise.
export function shellOf(command, platform = process.platform, env = process.env) {
  if (platform !== 'win32') return ['/bin/sh', ['-c', command]];
  // PowerShell's -Command turns any failure into 1, so the command's own code is passed on by hand.
  if (!env.MSYSTEM && !env.SHLVL) return ['powershell', ['-NoProfile', '-NonInteractive', '-Command', `${command}\nexit $LASTEXITCODE`]];
  const bash = [env.CLAUDE_CODE_GIT_BASH_PATH, env.SHELL].find((p) => p && /bash(\.exe)?$/i.test(p) && existsSync(p));
  return [bash ?? 'bash', ['-c', command]];
}

async function main(argv) {
  const chunks = [];
  if (!process.stdin.isTTY) {
    try { for await (const chunk of process.stdin) chunks.push(chunk); } catch { /* what came is passed on */ }
  }
  const input = Buffer.concat(chunks);
  const at = argv.indexOf('--');
  const command = at < 0 ? '' : commandOf(argv.slice(at + 1));
  if (command) {
    const [file, args] = shellOf(command);
    const child = spawn(file, args, { stdio: ['pipe', 'inherit', 'inherit'], windowsHide: true });
    child.on('error', (e) => { console.error(e.message); process.exitCode = 127; });
    child.on('exit', (code, signal) => { process.exitCode = code ?? 128 + (constants.signals[signal] ?? 0); });
    // A command need not read its input.
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    // Claude Code cancels a status line that is still running when the next one is due.
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => child.kill(signal));
  }
  save(input.toString('utf8'));
}

const isEntry = () => {
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
};
if (isEntry()) await main(process.argv.slice(2));
