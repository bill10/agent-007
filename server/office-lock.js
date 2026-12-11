// The lock an app that hosts the team office puts on itself (docs/office-spec.md 6.6).
//
// Teammates reach the office at the app's own address, and an app with user
// accounts off gives a terminal to whoever reaches it. So while it hosts, a
// request from another machine gets the office's three routes and nothing
// else, unless it is the owner's. A request on this machine, to 127.0.0.1 or
// localhost with nothing a proxy adds, is as before. An app that hosts nothing
// is not locked at all.

import { networkInterfaces } from 'os';

const LOOPBACK_PEERS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
// This machine's own addresses: with HOST on a LAN or tailnet address, the
// owner's own browser and agents arrive from (and ask for) one of these.
let own = { at: 0, set: new Set() };
export function ownAddresses(now = Date.now()) {
  if (now - own.at > 10_000) {
    const set = new Set();
    for (const list of Object.values(networkInterfaces())) for (const a of list || []) { set.add(a.address); if (a.family === 'IPv6' || a.family === 6) set.add(`[${a.address}]`); else set.add(`::ffff:${a.address}`); }
    own = { at: now, set };
  }
  return own.set;
}
// What only a proxy adds. A proxy that adds none of these and rewrites Host
// to 127.0.0.1 (nginx's bare proxy_pass), or a raw TCP forward whose client
// writes Host: localhost, cannot be told from a browser on this machine: the
// lock cannot see such a proxy (docs/REMOTE.md says so).
const PROXY_HEADERS = ['x-forwarded-for', 'x-forwarded-proto', 'x-forwarded-host', 'x-forwarded-port', 'x-forwarded-server', 'forwarded', 'x-real-ip', 'via',
  'cf-connecting-ip', 'true-client-ip', 'cf-access-authenticated-user-email', 'cf-access-jwt-assertion'];
// What the outside may have, with no identity: the join page, its script, the office's socket.
export const OPEN_PATHS = new Set(['/office/join', '/office-join.js']);
export const OPEN_SOCKET = '/office-server';
export const LOCKED = 'This Agent 007 hosts a team office. Only its owner can open the app from another machine; teammates use the join link.';

// The path as sent, not normalised: Express routes the raw path, so `\..\` or
// `%2e` must not make a locked route look like an open one.
export const rawPath = (req) => String(req.url || '').split('?')[0];
const hostname = (req) => { try { return new URL(`http://${req.headers.host}`).hostname; } catch { return ''; } };
const peerIsLoopback = (req) => LOOPBACK_PEERS.has(req.socket?.remoteAddress);
const peerIsLocal = (req) => peerIsLoopback(req) || ownAddresses().has(req.socket?.remoteAddress);

// From another machine: a peer that is not this one, or anything a proxy on
// this one adds (`tailscale serve` keeps the ts.net Host and adds
// Tailscale-User-*; nginx, caddy and cloudflared add X-Forwarded-*).
export function fromOutside(req) {
  if (!peerIsLocal(req)) return true;
  const h = req.headers;
  if (PROXY_HEADERS.some(k => h[k]) || Object.keys(h).some(k => k.startsWith('tailscale-'))) return true;
  const name = hostname(req);
  return !LOOPBACK_HOSTS.has(name) && !ownAddresses().has(name);
}

// Who the proxy on this machine says it let in, or null. One identity source
// for the one front the app declares, never both:
// - PUBLIC_URL set (some proxy is in front): the Access email only, for
//   PUBLIC_URL's host. Tailscale-User-Login is never believed, as nginx or a
//   tunnel passes a client's own copy on.
// - PUBLIC_URL unset (the front is `tailscale serve`): Tailscale-User-Login only,
//   for serve's name for this port (serve removes a caller's copy). The Access
//   header is never believed.
// Either only from a loopback peer: a peer elsewhere reached the app past any
// proxy and writes what it likes (Tailscale's docs say as much).
// `names`: { serve: '<name>.ts.net[:port]' | null, publicUrl: 'https://…' | null }.
export function callerLogin(req, names = {}) {
  if (!peerIsLoopback(req)) return null;
  const host = String(req.headers.host || '').toLowerCase();
  let header = 'tailscale-user-login', served = names.serve;
  if (names.publicUrl) {
    header = 'cf-access-authenticated-user-email';
    try { served = new URL(names.publicUrl).host; } catch { served = null; }
  }
  return served && host === served.toLowerCase() ? String(req.headers[header] || '').trim().toLowerCase() || null : null;
}

// OFFICE_OWNER, as a list.
export const ownerList = (raw) => String(raw || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);

// hosting(): whether the lock is on. owners(): who may pass it from outside.
// names(): the addresses whose proxies' identity headers are believed (callerLogin).
export function createOfficeLock({ hosting, owners, names = () => ({}) }) {
  // null when the request may go on; else why not.
  const refusal = (req) => {
    if (!hosting() || !fromOutside(req)) return null;
    const login = callerLogin(req, names());
    return login && owners().includes(login) ? null : LOCKED;
  };
  const isApi = (path) => /^\/(api|mcp|control)(\/|$)/.test(path || '');
  return {
    refusal,
    // Express, before anything else.
    middleware(req, res, next) {
      const path = rawPath(req);
      if (['GET', 'HEAD'].includes(req.method) && OPEN_PATHS.has(path)) return next();
      const why = refusal(req);
      if (!why) return next();
      res.set('Cache-Control', 'no-store');
      return isApi(path) ? res.status(403).json({ error: why }) : res.status(403).type('text/plain').send(why);
    },
    // An upgrade: true when it may go on; else answered 403 here, before any handshake.
    upgrade(req, socket) {
      if (rawPath(req) === OPEN_SOCKET || !refusal(req)) return true;
      socket.end(`HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(LOCKED)}\r\n\r\n${LOCKED}`);
      return false;
    },
  };
}
