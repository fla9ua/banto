// Who may write through the dashboard. Every request that changes something goes through accept().
//
// Other users of this computer can open the page, and other sites can send requests to it. So a write needs
// proof of a key that only the user has: ~/.banto/key, which nobody else can read.
// - A cookie would not do: browsers send the cookies of 127.0.0.1 to every port, so to other users' servers too.
// - A start of the dashboard prints a link with a ticket: good once, for an hour, for this port and this run.
// - The page trades the ticket for its own key, and keeps that where a script can use it but not read it back.
//   Browsers separate that storage by port, and the key itself is never sent again.
// - Each request is signed together with this run's number and a number used once, so it cannot be sent again.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { linkSync, lstatSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { writeVia } from '../files.mjs';

const TICKET_MS = 3600_000;
const MAX_BYTES = 8192;
const NAME = 'key';

const sign = (key, ...parts) => createHmac('sha256', key).update(parts.join('\n')).digest();
const same = (a, b) => a.length === b.length && timingSafeEqual(a, b);

// The user's key, made on first use. A key that others could read is replaced.
export function loadKey(home) {
  const path = join(home, NAME);
  for (let tries = 0; tries < 3; tries++) {
    try {
      const info = lstatSync(path);
      const text = info.isFile() ? readFileSync(path, 'utf8').trim() : '';
      const open = process.platform !== 'win32' && ((info.mode & 0o077) !== 0 || info.uid !== process.getuid());
      if (/^[0-9a-f]{64}$/.test(text) && !open) return Buffer.from(text, 'hex');
      unlinkSync(path);
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    // Linking fails if another start was faster; then its key is read.
    writeVia(home, NAME, randomBytes(32).toString('hex'), (temp) => {
      try { linkSync(temp, path); } catch (e) { if (e.code !== 'EEXIST') throw e; }
      unlinkSync(temp);
    });
  }
  throw new Error('No usable key');
}

// The part of the printed link that lets a browser in.
export function ticketFor(key, port, now = Date.now()) {
  const head = `${now.toString(36)}.${randomBytes(9).toString('base64url')}`;
  return `${head}.${sign(key, 'ticket', port, head).toString('base64url')}`;
}

// key null: nobody can write.
export function createAccess(key, { now = Date.now } = {}) {
  const run = randomBytes(16).toString('hex');
  const started = now();
  // One key per port: a page that another user serves on this port cannot sign for a dashboard on the next one.
  const pageKey = (port) => sign(key, 'page', port);
  const usedTickets = new Set();
  const usedNumbers = new Set();

  // The page's key for a good ticket, or null.
  function redeem(ticket, port) {
    const [, head, issued, mac] = /^(([0-9a-z]{1,11})\.[\w-]{12})\.([\w-]{43})$/.exec(ticket) ?? [];
    if (!key || !head || !same(Buffer.from(mac, 'base64url'), sign(key, 'ticket', port, head))) return null;
    const at = parseInt(issued, 36);
    if (at < started || now() - at > TICKET_MS || usedTickets.has(head)) return null;
    usedTickets.add(head);
    return pageKey(port).toString('base64url');
  }

  // Whether the page that sent this has the key. Only good proofs are remembered, so nobody else can fill the memory.
  function proven(req, body = '') {
    const [, number, mac] = /^([0-9a-f]{32})\.([0-9a-f]{64})$/.exec(req.headers['x-banto-proof'] ?? '') ?? [];
    if (!key || !number || usedNumbers.has(number)) return false;
    if (!same(Buffer.from(mac, 'hex'), sign(pageKey(req.socket.localPort), run, number, req.method, req.url, body))) return false;
    usedNumbers.add(number);
    return true;
  }

  // The checked JSON object of a write, as { body }, or { refused: [status, kind] }.
  // The Host header has been checked before. open: true is only for trading a ticket.
  async function accept(req, { open = false } = {}) {
    if (req.headers.origin !== `http://${req.headers.host}`) return { refused: [403, 'origin'] };
    if (!/^application\/json(;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? '')) return { refused: [415, 'invalid'] };
    // Node reads no more than the length says; a body without one is not read at all.
    const length = req.headers['content-length'];
    if (!/^\d+$/.test(length ?? '')) return { refused: [411, 'invalid'] };
    if (Number(length) > MAX_BYTES) return { refused: [413, 'invalid'] };
    const text = Buffer.concat(await req.toArray()).toString('utf8');
    if (!open && !proven(req, text)) return { refused: [403, 'locked'] };
    try {
      const body = JSON.parse(text);
      if (body !== null && typeof body === 'object' && !Array.isArray(body)) return { body };
    } catch { /* not JSON */ }
    return { refused: [400, 'invalid'] };
  }

  return { run, usable: !!key, redeem, proven, accept };
}
